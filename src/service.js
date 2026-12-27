import { randomUUID } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { buildCatalog, embeddingCandidate, readDshLibraryEmbedding, rerankCandidate } from './catalog.js'
import { cloudCredentialRef } from './cloud-presets.js'
import { embedTexts, normalizeVector, resolveCredential, rerankTexts } from './embedding.js'
import {
  classifyFile,
  extractDocxImages,
  extractDocxText,
  extractPdfHybrid,
  extractPdfText,
  preparePdfImageForVision,
  sniffMediaType,
} from './extract.js'
import { parseWithMinerU, probeMinerU, resolveMinerU } from './mineru.js'
import {
  buildPageVisionPrompt,
  extractPdfPageVision,
  PAGE_VISION_SYSTEM,
} from './pagevision.js'
import { chunkText, formatKnowledgeContext, searchLibraries } from './retrieval.js'
import { KnowledgeStore } from './store.js'
import {
  briefError,
  cleanDocumentName,
  decodeBase64Data,
  errorMessage,
  isRecord,
  newId,
  normalizeName,
  normalizeText,
  normalizedBaseURL,
  nowMs,
  uniqueStrings,
} from './util.js'

// Slide decks can be large (tens of MB); the DSH RPC transport allows bodies
// up to 300 MiB, so 128 MB of source bytes plus base64 overhead fits safely.
const MAX_DOCUMENT_BYTES = 128 * 1024 * 1024
const DEFAULT_CHUNK_SIZE = 900
const DEFAULT_CHUNK_OVERLAP = 120

export class KbError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'KbError'
    this.code = code
  }
}

function compactEmbedding(candidate) {
  return {
    id: candidate.id,
    label: candidate.label,
    provider: 'openai-compatible',
    baseURL: normalizedBaseURL(candidate.baseURL),
    model: candidate.model,
    dims: Number(candidate.dims),
    apiKeyEnv: candidate.apiKeyEnv ?? null,
    maxBatchItems: Number.isInteger(candidate.maxBatchItems) ? candidate.maxBatchItems : 16,
  }
}

function compactRerank(candidate) {
  return {
    id: candidate.id,
    label: candidate.label,
    provider: 'openai-compatible',
    baseURL: normalizedBaseURL(candidate.baseURL),
    model: candidate.model,
    apiKeyEnv: candidate.apiKeyEnv ?? null,
  }
}

function publicDoc(doc) {
  return {
    id: doc.id,
    name: doc.name,
    size: Number(doc.size) || 0,
    chars: Number(doc.chars) || 0,
    chunks: Number(doc.chunks) || 0,
    status: doc.status,
    stage: doc.stage || (doc.status === 'ready' ? '就绪' : '处理中'),
    error: doc.error ?? null,
    addedAt: Number(doc.addedAt) || 0,
  }
}

function publicVision(vision) {
  if (!vision) return null
  const name = vision.name || vision.model
  return {
    provider: vision.provider,
    providerName: vision.providerName || vision.provider,
    model: vision.model,
    name,
    label: `${vision.providerName || vision.provider} · ${name}`,
  }
}

function isAbort(error) {
  return error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

function parseLegacyEmbedderId(value) {
  if (typeof value !== 'string' || !value.startsWith('openai:')) return null
  const first = value.indexOf(':')
  const second = value.indexOf(':', first + 1)
  if (second < 0) return null
  const dims = Number(value.slice(first + 1, second))
  const rest = value.slice(second + 1)
  const split = rest.lastIndexOf(':')
  if (!Number.isFinite(dims) || dims <= 0 || split <= 0) return null
  const baseURL = normalizedBaseURL(rest.slice(0, split))
  const model = rest.slice(split + 1).trim()
  if (!/^https?:\/\//u.test(baseURL) || !model) return null
  return { baseURL, model, dims }
}

export class KnowledgeService {
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.config = isRecord(config) ? config : {}
    if (!process.env.DSH_HOME) throw new Error('DSH_HOME 环境变量缺失，无法确定知识库存储位置')
    this.store = new KnowledgeStore({ dshHome: process.env.DSH_HOME })
    this.catalog = null
    this.catalogExpiresAt = 0
    this.libraryTasks = new Map()
    this.controllers = new Map()
    this.busyLibraries = new Set()
    this.cloudMutationChain = Promise.resolve()
    this.disposed = false
  }

  logWarn(message) {
    try { this.ctx.logger?.warn(`dsh-knowledge-base: ${message}`) } catch {}
  }

  logInfo(message) {
    try { this.ctx.logger?.info?.(`dsh-knowledge-base: ${message}`) } catch {}
  }

  async init() {
    await this.store.init()
    try {
      const report = await this.importLegacy({ automatic: true })
      if (report.importedLibraries > 0) {
        this.logInfo(`已从 dsh-library 只读复制 ${report.importedLibraries} 个知识库、${report.importedDocuments} 篇文档`)
      }
    } catch (error) {
      this.logWarn(`自动读取 dsh-library 数据失败：${briefError(error)}`)
    }
  }

  invalidateCatalog() {
    this.catalog = null
    this.catalogExpiresAt = 0
  }

  async getCatalog(force = false) {
    const now = nowMs()
    if (!force && this.catalog && now < this.catalogExpiresAt) return this.catalog
    const value = await buildCatalog(this.ctx, {
      config: this.config,
      libraries: this.store.listLibraries(),
      cloudModels: this.store.state.cloudModels,
    })
    this.catalog = value
    this.catalogExpiresAt = now + 12000
    return value
  }

  providerNameOf(provider) {
    const fromCatalog = this.catalog?.providers?.find((item) => item.id === provider)?.name
    return fromCatalog || provider || '未配置'
  }

  libraryView(library) {
    // A legacy library is imported during startup, possibly before the llm
    // adapters have published their provider catalog. Fall back to the
    // currently available default provider in the view; the next edit persists
    // the chosen provider explicitly.
    const provider = library.provider || this.catalog?.defaultProvider || ''
    const providerName = provider === library.provider && library.providerName
      ? library.providerName
      : this.providerNameOf(provider)
    const parserType = library.parser?.type === 'mineru' ? 'mineru'
      : library.parser?.type === 'hybrid' ? 'hybrid'
        : library.parser?.type === 'pagevision' ? 'pagevision' : 'default'
    return {
      id: library.id,
      name: library.name,
      provider,
      providerName,
      parser: {
        type: parserType,
        label: parserType === 'mineru'
          ? 'MinerU（复用 dsh-pdf-mineru）'
          : parserType === 'hybrid'
            ? '混合模式（文字层 + 视觉模型）'
            : parserType === 'pagevision'
              ? '整页视觉（逐页 Markdown）'
              : '默认解析（md / txt / pdf / docx）',
      },
      embedding: library.embedding ? compactEmbedding(library.embedding) : null,
      rerank: library.rerank ? compactRerank(library.rerank) : null,
      vision: publicVision(library.vision),
      docs: (library.docs || []).map(publicDoc),
      createdAt: Number(library.createdAt) || 0,
      updatedAt: Number(library.updatedAt) || 0,
      origin: library.origin === 'dsh-library' ? 'dsh-library' : 'manual',
    }
  }

  getLibraryOrThrow(id) {
    if (typeof id !== 'string' || !id) throw new KbError('kb/invalid-argument', '知识库 id 缺失')
    const library = this.store.getLibrary(id)
    if (!library) throw new KbError('kb/not-found', '知识库不存在，可能已被删除')
    return library
  }

  getLibraryView(id) {
    return this.libraryView(this.getLibraryOrThrow(id))
  }

  async listEverything() {
    const catalog = await this.getCatalog()
    return {
      libraries: this.store.listLibraries().map((library) => this.libraryView(library)),
      catalog,
      legacy: await this.legacySummary(),
    }
  }

  async getCatalogView() {
    return { catalog: await this.getCatalog(false) }
  }

  cloudEntries(kind) {
    const cloud = this.store.state.cloudModels
    if (!isRecord(cloud)) this.store.state.cloudModels = { embedding: [], rerank: [] }
    const root = this.store.state.cloudModels
    const key = kind === 'rerank' ? 'rerank' : 'embedding'
    if (!Array.isArray(root[key])) root[key] = []
    return root[key]
  }

  withCloudMutation(operation) {
    const next = this.cloudMutationChain.then(operation, operation)
    this.cloudMutationChain = next.then(() => undefined, () => undefined)
    return next
  }

  normalizeCloudKind(value) {
    if (value === 'embedding' || value === 'rerank') return value
    throw new KbError('kb/invalid-argument', '云端模型类型必须是 embedding 或 rerank')
  }

  normalizeCloudInput(rawKind, raw) {
    const kind = this.normalizeCloudKind(rawKind)
    if (!isRecord(raw)) throw new KbError('kb/invalid-argument', '云端模型配置缺失')
    const baseURL = normalizedBaseURL(raw.baseURL)
    if (!baseURL || baseURL.length > 500) throw new KbError('kb/invalid-argument', 'API 地址缺失或过长')
    let parsed
    try { parsed = new URL(baseURL) } catch { throw new KbError('kb/invalid-argument', 'API 地址不是有效的 URL') }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new KbError('kb/invalid-argument', 'API 地址必须是 http:// 或 https:// 开头')
    }
    if (parsed.username || parsed.password) throw new KbError('kb/invalid-argument', 'API 地址不能包含用户名或密码')
    if (parsed.search || parsed.hash) throw new KbError('kb/invalid-argument', 'API 地址不能包含查询参数或锚点')
    if (parsed.protocol === 'http:') {
      const host = parsed.hostname.replace(/^\[|\]$/gu, '').toLowerCase()
      const local = host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.startsWith('127.')
        || host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.')
        || /^172\.(1[6-9]|2\d|3[01])\./u.test(host)
      if (!local) throw new KbError('kb/invalid-argument', '非本机或局域网 API 地址必须使用 https://，以免 API Key 被明文传输')
    }
    const model = String(raw.model ?? '').trim()
    if (!model || model.length > 200) throw new KbError('kb/invalid-argument', '模型 ID 缺失或过长')
    const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
    if (apiKey.length > 8192) throw new KbError('kb/invalid-argument', 'API Key 过长')
    if (apiKey && !/^[\x21-\x7E]+$/u.test(apiKey)) {
      throw new KbError('kb/invalid-argument', 'API Key 只能包含可见 ASCII 字符，不能有空格或换行')
    }
    const providerName = typeof raw.providerName === 'string'
      ? raw.providerName.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80)
      : ''
    const rawLabel = typeof raw.label === 'string'
      ? raw.label.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 160)
      : ''
    const rawDisplayName = typeof raw.displayName === 'string'
      ? raw.displayName.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 160)
      : ''
    const label = rawDisplayName || rawLabel || (providerName ? `${providerName} · ${model}` : model)
    const presetId = typeof raw.presetId === 'string' ? raw.presetId.trim().slice(0, 100) || null : null
    const out = {
      kind,
      presetId,
      baseURL,
      model,
      label,
      apiKeyEnv: cloudCredentialRef(baseURL),
      apiKey,
    }
    if (kind === 'embedding') {
      const rawDims = raw.dims === '' || raw.dims === null || raw.dims === undefined ? 0 : Number(raw.dims)
      if (!Number.isInteger(rawDims) || rawDims < 0 || rawDims > 65536) {
        throw new KbError('kb/invalid-argument', '向量维度必须是 0–65536 的整数')
      }
      const rawBatch = raw.maxBatchItems === '' || raw.maxBatchItems === null || raw.maxBatchItems === undefined
        ? 16 : Number(raw.maxBatchItems)
      if (!Number.isInteger(rawBatch) || rawBatch < 1 || rawBatch > 64) {
        throw new KbError('kb/invalid-argument', '批大小必须是 1–64 的整数')
      }
      out.dims = rawDims
      out.maxBatchItems = rawBatch
    }
    return out
  }

  cloudCandidate(draft) {
    if (draft.kind === 'embedding') {
      return embeddingCandidate({
        baseURL: draft.baseURL,
        model: draft.model,
        dims: draft.dims,
        apiKeyEnv: draft.apiKeyEnv,
        maxBatchItems: draft.maxBatchItems,
        source: 'cloud',
        label: draft.label,
      })
    }
    return rerankCandidate({
      baseURL: draft.baseURL,
      model: draft.model,
      apiKeyEnv: draft.apiKeyEnv,
      source: 'cloud',
      label: draft.label,
    })
  }

  async runCloudTest(draft, signal) {
    const storedKey = draft.apiKey || await resolveCredential(this.ctx, draft.apiKeyEnv)
    const apiKey = storedKey || undefined
    if (draft.kind === 'embedding') {
      const candidate = embeddingCandidate({
        baseURL: draft.baseURL,
        model: draft.model,
        dims: draft.dims,
        apiKeyEnv: draft.apiKeyEnv,
        maxBatchItems: draft.maxBatchItems,
        source: 'cloud',
        label: draft.label,
      })
      const vectors = await embedTexts(this.ctx, candidate, ['Connection test.'], {
        signal, timeoutMs: 30000, apiKey,
      })
      const dims = Array.isArray(vectors[0]) ? vectors[0].length : 0
      if (!dims) throw new Error('嵌入服务没有返回向量维度')
      return { ok: true, message: `连接成功，返回 ${dims} 维向量`, dims }
    }
    const candidate = rerankCandidate({
      baseURL: draft.baseURL,
      model: draft.model,
      apiKeyEnv: draft.apiKeyEnv,
      source: 'cloud',
      label: draft.label,
    })
    const rows = await rerankTexts(
      this.ctx,
      candidate,
      'connection test',
      ['first test document', 'second test document'],
      { signal, timeoutMs: 30000, apiKey },
    )
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('重排服务没有返回结果')
    return { ok: true, message: '连接成功' }
  }

  async cloudTest(payload, signal) {
    try {
      const draft = this.normalizeCloudInput(payload?.kind, payload)
      return await this.runCloudTest(draft, signal)
    } catch (error) {
      if (isAbort(error) || (signal && signal.aborted)) throw error
      return { ok: false, message: briefError(error, 500) }
    }
  }

  async cloudSave(payload, signal) {
    return await this.withCloudMutation(() => this.cloudSaveNow(payload, signal))
  }

  async cloudSaveNow(payload, signal) {
    const draft = this.normalizeCloudInput(payload?.kind, payload)
    const test = await this.runCloudTest(draft, signal)
    if (draft.kind === 'embedding' && !draft.dims) draft.dims = test.dims
    const credentials = this.ctx.get?.('credentials')
    let previousKey
    let keyWritten = false
    if (draft.apiKey) {
      if (!credentials || typeof credentials.set !== 'function') {
        throw new KbError('kb/credentials-unavailable', '当前 DSH 没有可用的凭据存储，无法保存 API Key')
      }
      previousKey = await resolveCredential(this.ctx, draft.apiKeyEnv)
      try {
        await credentials.set(draft.apiKeyEnv, draft.apiKey)
        keyWritten = true
      } catch (error) {
        throw new KbError('kb/credentials-failed', `无法保存 API Key：${briefError(error, 200)}`)
      }
    }
    const candidate = this.cloudCandidate(draft)
    const list = this.cloudEntries(draft.kind)
    const index = list.findIndex((entry) => entry && entry.id === candidate.id)
    const previousEntry = index >= 0 ? list[index] : null
    const now = nowMs()
    const entry = {
      id: candidate.id,
      kind: draft.kind,
      presetId: draft.presetId,
      baseURL: draft.baseURL,
      model: draft.model,
      label: draft.label,
      apiKeyEnv: draft.apiKeyEnv,
      createdAt: index >= 0 && Number(list[index]?.createdAt) ? list[index].createdAt : now,
      updatedAt: now,
    }
    if (draft.kind === 'embedding') {
      entry.dims = draft.dims
      entry.maxBatchItems = draft.maxBatchItems
    }
    if (index >= 0) list[index] = entry
    else list.push(entry)
    try {
      await this.store.persistState()
    } catch (error) {
      // Persist failed: restore both the previous model record and any previous
      // credential value so a failed save cannot break existing models on the
      // same API URL or leave a phantom entry in memory.
      if (index >= 0) list[index] = previousEntry
      else list.pop()
      if (keyWritten) {
        try {
          if (previousKey !== undefined) await credentials.set(draft.apiKeyEnv, previousKey)
          else if (typeof credentials?.unset === 'function') await credentials.unset(draft.apiKeyEnv)
        } catch {}
      }
      throw error
    }
    this.invalidateCatalog()
    const catalog = await this.getCatalog(true)
    const models = draft.kind === 'embedding' ? catalog.embeddingModels : catalog.rerankModels
    return { model: models.find((item) => item.id === candidate.id) || candidate, catalog, updated: index >= 0 }
  }

  async cloudRemove(payload) {
    return await this.withCloudMutation(() => this.cloudRemoveNow(payload))
  }

  async cloudRemoveNow(payload) {
    const kind = this.normalizeCloudKind(payload?.kind)
    const id = typeof payload?.id === 'string' ? payload.id : ''
    if (!id) throw new KbError('kb/invalid-argument', '要移除的云端模型 id 缺失')
    const list = this.cloudEntries(kind)
    const index = list.findIndex((entry) => entry && entry.id === id)
    if (index < 0) throw new KbError('kb/not-found', '没有找到这个云端模型')
    const usedBy = this.store.listLibraries().find((library) => {
      const selected = kind === 'embedding' ? library.embedding : library.rerank
      return selected && selected.id === id
    })
    if (usedBy) {
      throw new KbError('kb/conflict', `云端模型正被知识库「${usedBy.name || usedBy.id}」使用，请先在该知识库中换用其他模型后再移除`)
    }
    const [removed] = list.splice(index, 1)
    await this.store.persistState()
    const stillUsed = [...this.cloudEntries('embedding'), ...this.cloudEntries('rerank')]
      .some((entry) => entry && entry.apiKeyEnv === removed.apiKeyEnv)
    if (!stillUsed) {
      const credentials = this.ctx.get?.('credentials')
      if (credentials && typeof credentials.unset === 'function') {
        try { await credentials.unset(removed.apiKeyEnv) } catch (error) { this.logWarn(`移除云端模型时未能删除凭据：${briefError(error)}`) }
      }
    }
    this.invalidateCatalog()
    return { removed: true, catalog: await this.getCatalog(true) }
  }

  validateSessionId(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 300 || !/^[A-Za-z0-9_.:-]+$/.test(value)
      || value === '__proto__' || value === 'constructor' || value === 'prototype') {
      throw new KbError('kb/invalid-argument', 'sessionId 缺失或格式无效')
    }
    return value
  }

  sessionView(session) {
    return {
      sessionId: session.sessionId,
      defaultIds: Array.isArray(session.defaultIds) ? session.defaultIds : [],
      pendingIds: Array.isArray(session.pendingIds) ? session.pendingIds : null,
      updatedAt: Number(session.updatedAt) || 0,
      lastApplied: session.lastApplied ?? null,
    }
  }

  async getSession(sessionId) {
    const id = this.validateSessionId(sessionId)
    return { session: this.sessionView(this.store.session(id)) }
  }

  async setSessionDefault(sessionId, ids) {
    const id = this.validateSessionId(sessionId)
    if (!Array.isArray(ids)) throw new KbError('kb/invalid-argument', 'ids 必须是数组')
    const session = await this.store.setSessionDefault(id, ids)
    return { session: this.sessionView(session) }
  }

  async setSessionPending(sessionId, ids) {
    const id = this.validateSessionId(sessionId)
    if (ids !== null && !Array.isArray(ids)) throw new KbError('kb/invalid-argument', 'ids 必须是数组或 null')
    const session = await this.store.setSessionPending(id, ids)
    return { session: this.sessionView(session) }
  }

  resolveDraft(rawDraft, catalog, existing = null) {
    if (!isRecord(rawDraft)) throw new KbError('kb/invalid-argument', '知识库配置缺失')
    let name
    try { name = normalizeName(rawDraft.name) } catch (error) { throw new KbError('kb/invalid-argument', errorMessage(error)) }
    const duplicate = this.store.getLibraryByName(name, existing?.id)
    if (duplicate) throw new KbError('kb/conflict', `已存在同名知识库「${name}」，请换一个名称`)

    const providerId = typeof rawDraft.provider === 'string' ? rawDraft.provider.trim() : ''
    let providerName = '未配置'
    if (catalog.providers.length > 0) {
      const provider = catalog.providers.find((item) => item.id === providerId)
      if (!provider) throw new KbError('kb/invalid-argument', '请选择当前可用的模型提供方')
      providerName = provider.name
    }

    const parserType = rawDraft.parser === 'mineru' ? 'mineru'
      : rawDraft.parser === 'hybrid' ? 'hybrid'
        : rawDraft.parser === 'pagevision' ? 'pagevision'
          : rawDraft.parser === 'default' ? 'default' : null
    if (parserType === null) throw new KbError('kb/invalid-argument', '请选择文档解析器')
    if (parserType === 'mineru' && !catalog.mineru.available) {
      throw new KbError('kb/mineru-unavailable', `MinerU 当前不可用：${catalog.mineru.message}`)
    }

    const embedding = catalog.embeddingModels.find((item) => item.id === rawDraft.embeddingId)
    if (!embedding) throw new KbError('kb/invalid-argument', '请选择一个当前可用的嵌入模型')
    if (!embedding.baseURL || !embedding.model || !(Number(embedding.dims) > 0)) {
      throw new KbError('kb/invalid-argument', '所选嵌入模型配置不完整')
    }

    let rerank = null
    if (rawDraft.rerankId !== null && rawDraft.rerankId !== undefined && rawDraft.rerankId !== '') {
      const candidate = catalog.rerankModels.find((item) => item.id === rawDraft.rerankId)
      if (!candidate) throw new KbError('kb/invalid-argument', '所选重排模型当前不可用，请重新选择')
      rerank = compactRerank(candidate)
    }

    let vision = null
    if (rawDraft.vision !== null && rawDraft.vision !== undefined) {
      if (!isRecord(rawDraft.vision) || typeof rawDraft.vision.provider !== 'string' || typeof rawDraft.vision.model !== 'string') {
        throw new KbError('kb/invalid-argument', '视觉模型格式无效')
      }
      const candidate = catalog.visionModels.find((item) => item.provider === rawDraft.vision.provider && item.model === rawDraft.vision.model)
      if (!candidate) throw new KbError('kb/invalid-argument', '所选视觉模型当前不可用，请重新选择')
      vision = { provider: candidate.provider, providerName: candidate.providerName, model: candidate.model, name: candidate.name }
    }
    if (parserType === 'hybrid' && !vision) {
      throw new KbError('kb/invalid-argument', '混合模式需要选择一个视觉模型，用于识别 PDF 中的图片公式')
    }
    if (parserType === 'pagevision' && !vision) {
      throw new KbError('kb/invalid-argument', '整页视觉模式需要选择一个视觉模型，用于逐页转写 PDF')
    }

    return {
      name,
      provider: providerId,
      providerName,
      parser: { type: parserType },
      embedding: compactEmbedding(embedding),
      rerank,
      vision,
    }
  }

  async createLibrary(draft) {
    const catalog = await this.getCatalog(true)
    const fields = this.resolveDraft(draft, catalog)
    const now = nowMs()
    const library = {
      id: newId('kb'),
      ...fields,
      docs: [],
      createdAt: now,
      updatedAt: now,
      origin: 'manual',
    }
    await this.store.createLibrary(library)
    this.invalidateCatalog()
    return { library: this.libraryView(library) }
  }

  async reembedLibrary(library, newEmbedding) {
    const chunksByDoc = await this.store.loadChunks(library.id)
    const readyDocs = new Set(library.docs.filter((doc) => doc.status === 'ready').map((doc) => doc.id))
    const rows = []
    for (const [docId, chunks] of Object.entries(chunksByDoc)) {
      if (!readyDocs.has(docId) || !Array.isArray(chunks)) continue
      for (const chunk of chunks) {
        if (chunk && typeof chunk.text === 'string') {
          rows.push({ docId, text: chunk.text, seq: Number.isInteger(chunk.seq) ? chunk.seq : 0 })
        }
      }
    }
    if (rows.length === 0) return
    if (rows.length > 1500) throw new KbError('kb/invalid-argument', '文档片段过多（超过 1500 段），暂时无法自动重建嵌入索引')
    const vectors = await embedTexts(this.ctx, newEmbedding, rows.map((row) => row.text))
    const rebuilt = {}
    for (let i = 0; i < rows.length; i += 1) {
      const { docId, text, seq } = rows[i]
      if (!rebuilt[docId]) rebuilt[docId] = []
      rebuilt[docId].push({ id: `${docId}:${seq}`, docId, seq, text, embedding: vectors[i] })
    }
    for (const docId of Object.keys(rebuilt)) rebuilt[docId].sort((a, b) => a.seq - b.seq)
    await this.store.saveChunks(library.id, rebuilt)
  }

  async updateLibrary(id, draft) {
    const library = this.getLibraryOrThrow(id)
    if (this.busyLibraries.has(id)) {
      throw new KbError('kb/busy', '该知识库正在保存配置或重建嵌入索引，请稍后再试')
    }
    if ((library.docs || []).some((doc) => doc.status === 'processing')) {
      throw new KbError('kb/busy', '该知识库有文档正在处理，请等待处理完成后再修改配置')
    }
    // Hold the library across the whole read-embed-write sequence. Document
    // additions and deletions check this guard too, so an import started while
    // vectors are being rebuilt cannot be overwritten or left with the old
    // embedding model.
    this.busyLibraries.add(id)
    try {
      const catalog = await this.getCatalog(true)
      const fields = this.resolveDraft(draft, catalog, library)
      const old = library.embedding || {}
      const embeddingChanged = normalizedBaseURL(old.baseURL) !== normalizedBaseURL(fields.embedding.baseURL)
        || old.model !== fields.embedding.model
        || Number(old.dims) !== Number(fields.embedding.dims)
      if (embeddingChanged) await this.reembedLibrary(library, fields.embedding)
      Object.assign(library, fields)
      library.updatedAt = nowMs()
      await this.store.persistState()
      this.invalidateCatalog()
      return { library: this.libraryView(library) }
    } finally {
      this.busyLibraries.delete(id)
    }
  }

  async deleteLibrary(id) {
    this.getLibraryOrThrow(id)
    if (this.busyLibraries.has(id)) throw new KbError('kb/busy', '该知识库正在保存配置或重建嵌入索引，请稍后再试')
    for (const [key, controller] of this.controllers) {
      if (key.startsWith(`${id}:`)) controller.abort()
    }
    const deleted = await this.store.deleteLibrary(id)
    this.invalidateCatalog()
    return { deleted: Boolean(deleted) }
  }

  docStillExists(libraryId, docId) {
    const library = this.store.getLibrary(libraryId)
    return Boolean(library && library.docs.some((doc) => doc.id === docId))
  }

  findDoc(libraryId, docId) {
    return this.store.getLibrary(libraryId)?.docs.find((doc) => doc.id === docId)
  }

  scheduleIngest(libraryId, docId, buffer) {
    const previous = this.libraryTasks.get(libraryId) ?? Promise.resolve()
    const task = previous.catch(() => {}).then(() => this.ingestDocument(libraryId, docId, buffer))
      .catch((error) => this.logWarn(`文档后台任务异常：${briefError(error)}`))
      .finally(() => {
        if (this.libraryTasks.get(libraryId) === task) this.libraryTasks.delete(libraryId)
      })
    this.libraryTasks.set(libraryId, task)
  }

  async addDocument(libraryId, payload) {
    const library = this.getLibraryOrThrow(libraryId)
    if (this.busyLibraries.has(libraryId)) {
      throw new KbError('kb/busy', '该知识库正在保存配置或重建嵌入索引，请稍后再添加文件')
    }
    if (!isRecord(payload)) throw new KbError('kb/invalid-argument', '文件信息缺失')
    let name
    try { name = cleanDocumentName(payload.name) } catch (error) { throw new KbError('kb/invalid-argument', errorMessage(error)) }
    const mime = typeof payload.mime === 'string' ? payload.mime.slice(0, 120) : ''
    const fileKind = classifyFile(name, mime)
    if (fileKind.kind === 'image' && library.parser?.type !== 'mineru' && !library.vision) {
      throw new KbError('kb/vision-required', '该知识库尚未配置视觉模型，无法解析图片。请先编辑该知识库并选择视觉模型，或选择 MinerU 解析器。')
    }
    let buffer
    try { buffer = decodeBase64Data(payload.dataBase64) } catch (error) { throw new KbError('kb/invalid-argument', errorMessage(error)) }
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      throw new KbError('kb/file-too-large', `文件超过 ${Math.round(MAX_DOCUMENT_BYTES / 1024 / 1024)} MB 上限`)
    }
    if (fileKind.kind === 'image' && !sniffMediaType(buffer)) {
      throw new KbError('kb/invalid-argument', '图片文件损坏或格式不受支持（支持 PNG、JPEG、WebP、GIF）')
    }
    const doc = {
      id: newId('doc'),
      name,
      size: buffer.length,
      chars: 0,
      chunks: 0,
      status: 'processing',
      stage: '等待处理',
      error: null,
      addedAt: nowMs(),
      kind: fileKind.kind,
      mime: mime || null,
    }
    library.docs.push(doc)
    library.updatedAt = nowMs()
    await this.store.persistState()
    this.scheduleIngest(libraryId, doc.id, buffer)
    return { document: publicDoc(doc), library: this.libraryView(library) }
  }

  async deleteDocument(libraryId, documentId) {
    const library = this.getLibraryOrThrow(libraryId)
    if (this.busyLibraries.has(libraryId)) {
      throw new KbError('kb/busy', '该知识库正在保存配置或重建嵌入索引，请稍后再删除文档')
    }
    const index = library.docs.findIndex((doc) => doc.id === documentId)
    if (index < 0) throw new KbError('kb/not-found', '文档不存在，可能已被删除')
    const [removed] = library.docs.splice(index, 1)
    for (const [key, controller] of this.controllers) {
      if (key === `${libraryId}:${documentId}`) controller.abort()
    }
    library.updatedAt = nowMs()
    await this.store.persistState()
    try {
      const chunks = await this.store.loadChunks(libraryId)
      if (Object.hasOwn(chunks, documentId)) {
        const next = { ...chunks }
        delete next[documentId]
        await this.store.saveChunks(libraryId, next)
      }
    } catch (error) {
      this.logWarn(`清理已删除文档「${removed?.name || documentId}」的索引片段失败：${briefError(error)}`)
    }
    return { library: this.libraryView(library) }
  }

  /** Return the actual parsed chunk text stored for a document, without embeddings. */
  async documentPreview(libraryId, documentId) {
    const library = this.getLibraryOrThrow(libraryId)
    const doc = library.docs.find((item) => item.id === documentId)
    if (!doc) throw new KbError('kb/not-found', '文档不存在，可能已被删除')
    const chunksByDocument = await this.store.loadChunks(libraryId)
    const sourceChunks = Array.isArray(chunksByDocument[documentId]) ? chunksByDocument[documentId].slice() : []
    sourceChunks.sort((a, b) => (Number(a?.seq) || 0) - (Number(b?.seq) || 0))
    const MAX_PREVIEW_CHARS = 60000
    let remaining = MAX_PREVIEW_CHARS
    let truncated = false
    const chunks = []
    for (let index = 0; index < sourceChunks.length; index += 1) {
      if (remaining <= 0) { truncated = true; break }
      const chunk = sourceChunks[index]
      const original = String(chunk && chunk.text != null ? chunk.text : '')
      let text = original
      if (text.length > remaining) {
        text = `${text.slice(0, Math.max(0, remaining - 1))}…`
        truncated = true
      }
      chunks.push({
        seq: Number.isInteger(chunk?.seq) ? chunk.seq : index,
        text,
        chars: original.length,
      })
      remaining -= text.length
      if (text.length < original.length) break
    }
    return { document: publicDoc(doc), chunks, totalChunks: sourceChunks.length, truncated }
  }

  async describeImage(vision, data, mediaType, name, signal, options = {}) {
    if (!vision) throw new Error('未配置视觉模型')
    const llm = this.ctx.get?.('llm')
    const attachments = this.ctx.get?.('attachments')
    if (!llm || typeof llm.stream !== 'function') throw new Error('当前 DSH 未提供可用的对话模型服务')
    if (!attachments || typeof attachments.saveImage !== 'function') throw new Error('当前 DSH 未提供图片附件服务')
    let saved
    try {
      saved = await attachments.saveImage({ data: new Uint8Array(data), mediaType, name })
    } catch (error) {
      throw new Error(`保存图片供视觉模型读取失败：${briefError(error, 300)}`)
    }
    const ref = saved?.ref ?? saved
    if (!ref || !ref.attachmentId) throw new Error('图片附件服务没有返回有效引用')
    const prompt = typeof options.prompt === 'string' && options.prompt
      ? options.prompt
      : [
          '请仔细查看这张图片，并用中文输出一段可用于知识检索的客观描述。',
          '请完整保留图片中可见的标题、正文、数字、表格内容、标签和它们之间的关系；如果是示意图，也说明结构。',
          '请只描述能看见或能可靠读出的内容，不要猜测不可辨认的文字，不要添加寒暄或额外解释。',
        ].join('')
    const system = typeof options.system === 'string' && options.system
      ? options.system
      : '你是文档图片解析助手。只输出对图片内容的客观、可检索的文字描述。'
    const maxTokens = Number.isInteger(options.maxTokens) ? options.maxTokens : 1400
    let text = ''
    let finish = null
    try {
      const stream = llm.stream({
        provider: vision.provider,
        model: vision.model,
        system,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image', attachment: ref },
          ],
        }],
        maxTokens,
        signal,
      })
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
        else if (chunk.type === 'finish') finish = chunk.reason
      }
    } catch (error) {
      if (signal?.aborted) throw error
      throw new Error(`视觉模型 ${vision.provider}/${vision.model} 识别图片失败：${briefError(error, 400)}`)
    }
    if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
      throw new Error(`视觉模型 ${vision.provider}/${vision.model} 识别图片失败：${clipError(finish.failure?.message || finish.kind)}`)
    }
    text = normalizeText(text)
    if (!text) throw new Error(`视觉模型 ${vision.provider}/${vision.model} 没有返回图片描述`)
    return text
  }

  async ingestDocument(libraryId, docId, buffer) {
    if (this.disposed) return
    const library = this.store.getLibrary(libraryId)
    const doc = library?.docs.find((item) => item.id === docId)
    if (!library || !doc) return
    const key = `${libraryId}:${docId}`
    const controller = new AbortController()
    this.controllers.set(key, controller)
    const signal = controller.signal
    const stage = async (text) => {
      if (signal.aborted) return
      const currentDoc = this.findDoc(libraryId, docId)
      if (!currentDoc || currentDoc.status !== 'processing') return
      currentDoc.stage = text
      await this.store.persistState()
    }
    try {
      await stage('正在解析文档')
      let text
      let builtChunks = null
      if (library.parser?.type === 'mineru' && doc.kind !== 'text') {
        await stage('MinerU 正在解析（可能需要几分钟）')
        const info = await resolveMinerU(this.ctx)
        if (!info.available) throw new Error(info.message)
        text = (await parseWithMinerU(this.ctx, buffer, doc.name, { signal, info })).text
      } else if (library.parser?.type === 'hybrid' && doc.kind === 'pdf') {
        if (!library.vision) throw new Error('混合模式需要配置视觉模型，请编辑知识库并选择视觉模型后重试')
        await stage('混合模式：正在读取文字层和图片')
        let lastStageAt = 0
        const hybrid = await extractPdfHybrid(buffer, {
          signal,
          maxImages: 240,
          concurrency: 3,
          onProgress: (done, total) => {
            const now = Date.now()
            if (done === total || now - lastStageAt >= 1200) {
              lastStageAt = now
              void stage(`混合模式：正在识别图片 ${done} / ${total}`).catch(() => {})
            }
          },
          describe: async (candidate) => {
            const prepared = preparePdfImageForVision(candidate)
            if (!prepared) throw new Error(`第 ${candidate.page} 页图片过大或无法处理`)
            return this.describeImage(
              library.vision,
              prepared,
              'image/jpeg',
              `page-${candidate.page}-${candidate.hash.slice(0, 8)}.jpg`,
              signal,
              {
                prompt: [
                  `下面是从中文课件第 ${candidate.page} 页中提取出的图片，背景已处理以便看清其中内容。`,
                  '请只转写或描述这张图片本身的可见内容，用于知识库检索：',
                  '1. 数学公式用清晰的 LaTeX 表示，保留图中的中文标注、编号、上下标和运算符；看不清的符号不要猜。',
                  '2. 若图片是图表或示意图，简短描述对象、标签及关系；若只是装饰、按钮、空白或没有可检索信息，只输出 SKIP。',
                  '3. 不要解释，不要编造，不要输出“图片中显示”等套话。',
                ].join('\n'),
                system: '你是数学课件 OCR 与图示转写助手。只输出图片中可见的公式和文字；装饰或无内容图片只输出 SKIP。',
                maxTokens: 1200,
              },
            )
          },
        })
        text = hybrid.text
        this.logInfo(`文档「${doc.name}」混合模式完成：候选图片 ${hybrid.imageCandidates}，使用 ${hybrid.imagesUsed}，跳过 ${hybrid.imagesSkipped}，失败 ${hybrid.imagesFailed}`)
      } else if (library.parser?.type === 'pagevision' && doc.kind === 'pdf') {
        if (!library.vision) throw new Error('整页视觉模式需要配置视觉模型，请编辑知识库并选择视觉模型后重试')
        await stage('整页视觉：正在准备逐页渲染')
        let lastStageAt = 0
        const pagevision = await extractPdfPageVision(buffer, {
          signal,
          maxFileBytes: MAX_DOCUMENT_BYTES,
          concurrency: 3,
          profileDir: process.env.DSH_PROFILE_DIR
            || (process.env.DSH_HOME ? path.join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop') : undefined),
          onProgress: (done, total) => {
            const now = Date.now()
            if (done === total || now - lastStageAt >= 1200) {
              lastStageAt = now
              void stage(`整页视觉转录 ${done} / ${total}`).catch(() => {})
            }
          },
          describe: async (png, pageNumber) => this.describeImage(
            library.vision,
            png,
            'image/png',
            `page-${String(pageNumber).padStart(3, '0')}.png`,
            signal,
            {
              prompt: buildPageVisionPrompt(pageNumber),
              system: PAGE_VISION_SYSTEM,
              maxTokens: 5000,
            },
          ),
        })
        text = pagevision.text
        builtChunks = pagevision.chunks
        this.logInfo(`文档「${doc.name}」整页视觉完成：${pagevision.pageCount} 页，失败 ${pagevision.failedPages.length} 页`)
      } else if (doc.kind === 'text') {
        text = normalizeText(new TextDecoder('utf-8').decode(buffer))
        if (!text) throw new Error('文本文档为空')
      } else if (doc.kind === 'pdf') {
        text = await extractPdfText(buffer)
      } else if (doc.kind === 'docx') {
        text = await extractDocxText(buffer)
        if (library.vision && !signal.aborted) {
          const images = extractDocxImages(buffer)
          if (images.length > 0) {
            await stage('正在用视觉模型识别文档内嵌图片')
            const notes = []
            for (const image of images) {
              signal.throwIfAborted?.()
              try {
                const description = await this.describeImage(library.vision, image.data, image.mediaType, image.name, signal)
                notes.push(`【内嵌图片 ${image.name}】\n${description}`)
              } catch (error) {
                if (signal.aborted) throw error
                notes.push(`【内嵌图片 ${image.name}】识别失败：${briefError(error, 200)}`)
              }
            }
            if (notes.length > 0) text = `${text}\n\n【文档内嵌图片的视觉描述】\n${notes.join('\n\n')}`
          }
        }
      } else if (doc.kind === 'image') {
        if (!library.vision) throw new Error('该知识库未配置视觉模型，无法解析图片')
        await stage('正在用视觉模型识别图片')
        const mediaType = sniffMediaType(buffer)
        if (!mediaType) throw new Error('图片文件损坏或格式不受支持')
        text = await this.describeImage(library.vision, buffer, mediaType, doc.name, signal)
      } else {
        throw new Error('不支持的文件类型')
      }
      if (signal.aborted) return
      text = normalizeText(text)
      if (!text) throw new Error('文档中没有可提取的文本')
      if (text.length > 4_000_000) throw new Error('文档提取文本过长（超过 400 万字符），请拆分后重试')
      await stage('正在分块')
      const chunks = builtChunks || chunkText(text, { size: DEFAULT_CHUNK_SIZE, overlap: DEFAULT_CHUNK_OVERLAP })
      if (chunks.length === 0) throw new Error('文档中没有可索引的文本')
      if (chunks.length > 2500) throw new Error(`文档分块过多（${chunks.length} 段），请拆分后重试`)
      await stage(`正在生成嵌入向量（0 / ${chunks.length}）`)
      const vectors = await embedTexts(this.ctx, library.embedding, chunks, { signal })
      if (signal.aborted || !this.docStillExists(libraryId, docId)) return
      const newChunks = chunks.map((chunk, index) => ({
        id: `${docId}:${index}`,
        docId,
        seq: index,
        text: chunk,
        embedding: vectors[index],
      }))
      const current = await this.store.loadChunks(libraryId)
      await this.store.saveChunks(libraryId, { ...current, [docId]: newChunks })
      if (!this.docStillExists(libraryId, docId)) {
        const after = await this.store.loadChunks(libraryId)
        if (Object.hasOwn(after, docId)) {
          const cleaned = { ...after }
          delete cleaned[docId]
          await this.store.saveChunks(libraryId, cleaned)
        }
        return
      }
      const finishedDoc = this.findDoc(libraryId, docId)
      if (!finishedDoc) return
      finishedDoc.status = 'ready'
      finishedDoc.stage = '就绪'
      finishedDoc.error = null
      finishedDoc.chars = text.length
      finishedDoc.chunks = chunks.length
      const finishedLibrary = this.store.getLibrary(libraryId)
      if (finishedLibrary) finishedLibrary.updatedAt = nowMs()
      await this.store.persistState()
    } catch (error) {
      if (signal.aborted || this.disposed) return
      const failedDoc = this.findDoc(libraryId, docId)
      if (failedDoc) {
        failedDoc.status = 'error'
        failedDoc.stage = '处理失败'
        failedDoc.error = briefError(error, 800)
        try { await this.store.persistState() } catch {}
      }
      this.logWarn(`文档「${doc.name}」导入失败：${briefError(error, 400)}`)
    } finally {
      if (this.controllers.get(key) === controller) this.controllers.delete(key)
    }
  }

  extractUserQuery(messages) {
    return messages
      .filter((message) => message && message.role === 'user' && message.source?.kind === 'user')
      .flatMap((message) => (Array.isArray(message.content) ? message.content : [])
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text))
      .join('\n')
      .trim()
  }

  async handlePreStep(payload, next) {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    try {
      return await this.handleEnterStep(payload, decision)
    } catch (error) {
      if (payload.signal?.aborted) throw error
      this.logWarn(`处理消息前检索失败：${briefError(error, 500)}`)
      return decision
    }
  }

  async handleEnterStep(payload, decision) {
    const messages = Array.isArray(payload.messages) ? payload.messages : []
    const hasUser = messages.some((message) => message && message.role === 'user' && message.source?.kind === 'user')
    if (!hasUser) return decision
    const sessionId = String(payload.agent?.id ?? '')
    if (!sessionId) return decision
    const selection = this.store.takeSessionSelection(sessionId)
    if (selection.temporary) await this.store.persistState()
    if (selection.ids.length === 0) {
      if (selection.temporary) {
        await this.store.recordApplied(sessionId, { at: nowMs(), mode: 'temporary', ids: [], hits: 0, warnings: [] })
      }
      return decision
    }
    const query = this.extractUserQuery(messages)
    if (!query) {
      await this.store.recordApplied(sessionId, {
        at: nowMs(), mode: selection.mode, ids: selection.ids, hits: 0,
        warnings: ['本条消息没有可检索的文本（例如只含图片或附件）；未执行知识库检索'],
      })
      return decision
    }
    let result
    try {
      result = await searchLibraries({
        ctx: this.ctx,
        store: this.store,
        libraryIds: selection.ids,
        query,
        signal: payload.signal,
      })
    } catch (error) {
      if (payload.signal?.aborted) throw error
      result = {
        hits: [],
        searched: selection.ids.map((id) => this.store.getLibrary(id)?.name).filter(Boolean),
        warnings: [`知识库检索失败：${briefError(error, 400)}`],
        query,
      }
    }
    if (result.searched.length === 0) return decision
    const context = formatKnowledgeContext(result)
    const injected = {
      id: randomUUID(),
      role: 'user',
      source: { kind: 'dsh-knowledge-base' },
      content: [{ type: 'text', text: context }],
    }
    const runtimeIndex = decision.messages.findIndex((message) => message?.source?.kind === 'runtime-context')
    let insertAt = runtimeIndex
    if (insertAt < 0) {
      let lastUser = -1
      for (let i = 0; i < decision.messages.length; i += 1) {
        if (decision.messages[i]?.role === 'user' && decision.messages[i]?.source?.kind === 'user') lastUser = i
      }
      insertAt = lastUser >= 0 ? lastUser + 1 : decision.messages.length
    }
    const combined = [...decision.messages.slice(0, insertAt), injected, ...decision.messages.slice(insertAt)]
    try {
      await this.store.recordApplied(sessionId, {
        at: nowMs(),
        mode: selection.mode,
        ids: selection.ids,
        hits: result.hits.length,
        warnings: result.warnings,
      })
    } catch (error) {
      this.logWarn(`记录检索状态失败：${briefError(error)}`)
    }
    return { ...decision, messages: combined }
  }

  async legacySummary() {
    let available = false
    try {
      await fsp.access(this.store.legacyDir)
      available = true
    } catch {}
    const ledger = this.store.state.meta.legacyImported || {}
    const entries = Object.values(ledger).filter((entry) => entry && this.store.getLibrary(entry.libraryId))
    const importedLibraries = entries.length
    const importedDocuments = entries.reduce((sum, entry) => sum + (Number(entry.documents) || 0), 0)
    let message
    if (!available) message = '未发现 dsh-library 数据目录'
    else if (importedLibraries > 0) message = `已从 dsh-library 只读复制 ${importedLibraries} 个知识库、${importedDocuments} 篇文档；原始数据未被修改`
    else message = '发现 dsh-library 数据；当前没有新的可迁移知识库'
    return { available, importedLibraries, importedDocuments, message }
  }

  async scanLegacy() {
    const result = { available: false, documents: [], chunks: new Map(), errors: [] }
    try {
      await fsp.access(this.store.legacyDir)
      result.available = true
    } catch {
      return result
    }
    let entries = []
    try { entries = await fsp.readdir(path.join(this.store.legacyDir, 'documents')) } catch (error) {
      if (error.code !== 'ENOENT') result.errors.push(`读取 documents 失败：${briefError(error, 160)}`)
    }
    for (const name of entries.filter((name) => name.endsWith('.json')).sort()) {
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(this.store.legacyDir, 'documents', name), 'utf8'))
        const record = raw?.record ?? raw
        if (!isRecord(record) || typeof record.library !== 'string' || typeof record.documentId !== 'string') continue
        result.documents.push(record)
      } catch (error) {
        result.errors.push(`读取旧文档记录 ${name} 失败：${briefError(error, 160)}`)
      }
    }
    let chunkFiles = []
    try { chunkFiles = await fsp.readdir(path.join(this.store.legacyDir, 'chunks')) } catch (error) {
      if (error.code !== 'ENOENT') result.errors.push(`读取 chunks 失败：${briefError(error, 160)}`)
    }
    for (const name of chunkFiles.filter((name) => name.endsWith('.json'))) {
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(this.store.legacyDir, 'chunks', name), 'utf8'))
        const record = raw?.record ?? raw
        if (!isRecord(record) || typeof record.library !== 'string' || typeof record.documentId !== 'string') continue
        const key = `${record.library}\u0000${record.documentId}`
        const list = result.chunks.get(key) || []
        if (!list.some((item) => item.chunkId === record.chunkId)) list.push(record)
        result.chunks.set(key, list)
      } catch (error) {
        result.errors.push(`读取旧片段 ${name} 失败：${briefError(error, 160)}`)
      }
    }
    for (const list of result.chunks.values()) list.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
    return result
  }

  uniqueLibraryName(base) {
    if (!this.store.getLibraryByName(base)) return base
    let candidate = `${base}（dsh-library）`
    let counter = 2
    while (this.store.getLibraryByName(candidate)) {
      candidate = `${base}（dsh-library ${counter}）`
      counter += 1
    }
    return candidate
  }

  async importLegacy({ automatic = false } = {}) {
    const scan = await this.scanLegacy()
    if (!scan.available) return { ...(await this.legacySummary()), errors: [] }
    const ledger = this.store.state.meta.legacyImported || (this.store.state.meta.legacyImported = {})
    const groups = new Map()
    for (const record of scan.documents) {
      const key = `${record.library}\u0000${record.documentId}`
      const chunks = scan.chunks.get(key) || []
      if (chunks.length === 0) continue
      if (!groups.has(record.library)) groups.set(record.library, [])
      groups.get(record.library).push({ record, chunks })
    }
    const catalog = await this.getCatalog(true)
    const baseCandidate = catalog.embeddingModels.find((item) => item.source === 'dsh-library') ?? null
    let importedLibraries = 0
    let importedDocuments = 0
    const errors = scan.errors.slice()
    for (const [legacyLibrary, items] of groups) {
      if (Object.prototype.hasOwnProperty.call(ledger, legacyLibrary)) continue
      try {
        let embedding = null
        for (const item of items) {
          const record = item.record
          const first = item.chunks[0]
          const parsed = parseLegacyEmbedderId(record.embedderId)
          const dims = Number(record.embeddingDims) || parsed?.dims || (Array.isArray(first?.embedding) ? first.embedding.length : 0)
          if (baseCandidate && baseCandidate.id === record.embedderId && Number(baseCandidate.dims) === dims) {
            embedding = compactEmbedding(baseCandidate)
          } else if (parsed) {
            let host = ''
            try { host = new URL(parsed.baseURL).hostname.toLowerCase() } catch {}
            const apiKeyEnv = baseCandidate?.apiKeyEnv || (['127.0.0.1', 'localhost', '::1'].includes(host) ? 'USERNAME' : 'OPENAI_API_KEY')
            embedding = compactEmbedding(embeddingCandidate({
              ...parsed,
              apiKeyEnv,
              maxBatchItems: baseCandidate?.maxBatchItems ?? 16,
              source: 'dsh-library',
              label: `dsh-library 迁移 · ${parsed.model}（${parsed.dims} 维）`,
            }))
          }
          if (embedding) break
        }
        if (!embedding) throw new Error('无法从旧文档记录推断嵌入模型配置')
        const defaultProvider = catalog.defaultProvider
        const providerName = catalog.providers.find((item) => item.id === defaultProvider)?.name || '未配置'
        const name = this.uniqueLibraryName(legacyLibrary)
        const libraryId = newId('kb')
        const now = nowMs()
        const docs = []
        const chunksByDoc = {}
        for (const { record, chunks } of items) {
          const docId = newId('doc')
          const namePart = path.win32.basename(String(record.name || record.documentId).replace(/\//g, '\\'))
          const textChunks = []
          for (const rawChunk of chunks) {
            if (!rawChunk || typeof rawChunk.text !== 'string') continue
            let vector
            try { vector = normalizeVector(rawChunk.embedding, embedding.dims) } catch { continue }
            textChunks.push({
              id: `${docId}:${Number.isInteger(rawChunk.seq) ? rawChunk.seq : textChunks.length}`,
              docId,
              seq: Number.isInteger(rawChunk.seq) ? rawChunk.seq : textChunks.length,
              text: rawChunk.text,
              embedding: vector,
            })
          }
          if (textChunks.length === 0) continue
          const chars = Number(record.chars) || textChunks.reduce((sum, chunk) => sum + chunk.text.length, 0)
          docs.push({
            id: docId,
            name: namePart,
            size: Buffer.byteLength(textChunks.map((chunk) => chunk.text).join('\n'), 'utf8'),
            chars,
            chunks: textChunks.length,
            status: 'ready',
            stage: '已就绪（来自 dsh-library）',
            error: null,
            addedAt: Number(record.createdAt) || now,
            kind: 'legacy',
            mime: null,
          })
          chunksByDoc[docId] = textChunks
        }
        if (docs.length === 0) continue
        await this.store.saveChunks(libraryId, chunksByDoc)
        const library = {
          id: libraryId,
          name,
          provider: defaultProvider || '',
          providerName,
          parser: { type: 'default' },
          embedding,
          rerank: null,
          vision: null,
          docs,
          createdAt: now,
          updatedAt: now,
          origin: 'dsh-library',
          legacyLibrary,
        }
        Object.defineProperty(ledger, legacyLibrary, {
          value: { libraryId, documents: docs.length, importedAt: now },
          enumerable: true,
          configurable: true,
          writable: true,
        })
        await this.store.createLibrary(library)
        importedLibraries += 1
        importedDocuments += docs.length
      } catch (error) {
        errors.push(`导入旧知识库「${legacyLibrary}」失败：${briefError(error, 260)}`)
      }
    }
    this.invalidateCatalog()
    const summary = await this.legacySummary()
    if (errors.length > 0) {
      summary.message = `${summary.message}；部分旧数据未能导入：${errors.slice(0, 3).join('；')}`
    }
    return { ...summary, importedNow: { importedLibraries, importedDocuments }, errors }
  }

  async legacyImport() {
    const report = await this.importLegacy()
    return { legacy: report, libraries: this.store.listLibraries().map((library) => this.libraryView(library)) }
  }

  async mineruTest(payload, signal) {
    return await probeMinerU(this.ctx, { signal })
  }

  dispose() {
    this.disposed = true
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
  }
}

function clipError(value) {
  return briefError(value, 300)
}
