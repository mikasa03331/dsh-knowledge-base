import { resolveCredential } from './embedding.js'
import { publicCloudPresets } from './cloud-presets.js'
import { publicMinerU, resolveMinerU } from './mineru.js'
import { isRecord, normalizedBaseURL } from './util.js'

export function embeddingId(baseURL, model, dims) {
  return `openai:${Number(dims) || 0}:${normalizedBaseURL(baseURL)}:${String(model).trim()}`
}

export function rerankId(baseURL, model) {
  return `rerank:${normalizedBaseURL(baseURL)}:${String(model).trim()}`
}

export function embeddingCandidate({ baseURL, model, dims, apiKeyEnv, maxBatchItems, source, label }) {
  const url = normalizedBaseURL(baseURL)
  const m = String(model ?? '').trim()
  const d = Number(dims)
  return {
    id: embeddingId(url, m, d),
    label: label || `${m}（${d} 维）`,
    provider: 'openai-compatible',
    baseURL: url,
    model: m,
    dims: Number.isFinite(d) ? d : 0,
    apiKeyEnv: apiKeyEnv ? String(apiKeyEnv) : null,
    maxBatchItems: Number.isInteger(maxBatchItems) ? maxBatchItems : 16,
    source: source || 'configured',
    available: true,
  }
}

export function rerankCandidate({ baseURL, model, apiKeyEnv, source, label }) {
  const url = normalizedBaseURL(baseURL)
  const m = String(model ?? '').trim()
  return {
    id: rerankId(url, m),
    label: label || m,
    provider: 'openai-compatible',
    baseURL: url,
    model: m,
    apiKeyEnv: apiKeyEnv ? String(apiKeyEnv) : null,
    source: source || 'configured',
    available: true,
  }
}

function readSettings(ctx) {
  try {
    const settings = ctx.get?.('settings')
    if (settings && typeof settings.describe === 'function') {
      const rows = settings.describe()
      if (Array.isArray(rows)) return rows
    }
  } catch {}
  return []
}

function validEmbeddingShape(raw) {
  if (!isRecord(raw)) return false
  const provider = String(raw.provider ?? raw.preset ?? '').toLowerCase()
  return (provider === 'openai' || provider === 'openai-compatible')
    && typeof (raw.openaiBaseUrl ?? raw.baseURL) === 'string'
    && typeof (raw.openaiModel ?? raw.model) === 'string'
}

/** Read the active dsh-library embedding settings without modifying them. */
export function readDshLibraryEmbedding(ctx) {
  const rows = readSettings(ctx)
  const descriptor = rows.find((row) => row.ns === 'perrylink-library' || row.ns === 'dsh-library')
    ?? rows.find((row) => isRecord(row.value) && validEmbeddingShape(row.value.embedding))
  if (!descriptor || !isRecord(descriptor.value) || !validEmbeddingShape(descriptor.value.embedding)) return null
  const raw = descriptor.value.embedding
  const baseURL = normalizedBaseURL(raw.openaiBaseUrl ?? raw.baseURL)
  const model = String(raw.openaiModel ?? raw.model ?? '').trim()
  const dims = Number(raw.dims)
  if (!/^https?:\/\//u.test(baseURL) || !model || !Number.isFinite(dims) || dims <= 0) return null
  return embeddingCandidate({
    baseURL, model, dims,
    apiKeyEnv: raw.openaiApiKeyEnv ?? raw.apiKeyEnv ?? 'OPENAI_API_KEY',
    maxBatchItems: raw.maxBatchItems ?? 16,
    source: 'dsh-library',
    label: `dsh-library 当前嵌入 · ${model}（${dims} 维）`,
  })
}

function addCandidate(map, candidate) {
  if (!candidate || !candidate.id || !candidate.baseURL || !candidate.model || !candidate.dims) return
  if (!map.has(candidate.id)) map.set(candidate.id, candidate)
}

function normalizeConfiguredEmbedding(raw, index) {
  if (!isRecord(raw)) return null
  const baseURL = normalizedBaseURL(raw.baseURL ?? raw.openaiBaseUrl ?? raw.endpoint)
  const model = String(raw.model ?? raw.openaiModel ?? '').trim()
  const dims = Number(raw.dims ?? raw.dimensions ?? raw.dim)
  if (!/^https?:\/\//u.test(baseURL) || !model || !Number.isFinite(dims) || dims <= 0) return null
  return embeddingCandidate({
    baseURL, model, dims,
    apiKeyEnv: raw.apiKeyEnv ?? raw.openaiApiKeyEnv ?? 'OPENAI_API_KEY',
    maxBatchItems: raw.maxBatchItems,
    source: 'config',
    label: raw.label || `${model}（${dims} 维）`,
  })
}

function normalizeConfiguredRerank(raw) {
  if (!isRecord(raw)) return null
  const baseURL = normalizedBaseURL(raw.baseURL ?? raw.endpoint ?? raw.baseUrl)
  const model = String(raw.model ?? '').trim()
  if (!/^https?:\/\//u.test(baseURL) || !model) return null
  return rerankCandidate({
    baseURL, model,
    apiKeyEnv: raw.apiKeyEnv ?? 'OPENAI_API_KEY',
    source: 'config',
    label: raw.label || model,
  })
}

/**
 * Discover selectable models from live DSH services. Nothing about the
 * available vision models is hardcoded: every configured provider is queried.
 */
export async function buildCatalog(ctx, { config = {}, libraries = [], cloudModels = {} } = {}) {
  const embeddings = new Map()
  const fromDshLibrary = readDshLibraryEmbedding(ctx)
  addCandidate(embeddings, fromDshLibrary)

  const cloudEmbeddings = Array.isArray(cloudModels?.embedding) ? cloudModels.embedding : []
  for (const entry of cloudEmbeddings) {
    if (!isRecord(entry)) continue
    const candidate = embeddingCandidate({
      baseURL: entry.baseURL,
      model: entry.model,
      dims: entry.dims,
      apiKeyEnv: entry.apiKeyEnv,
      maxBatchItems: entry.maxBatchItems,
      source: 'cloud',
      label: entry.label || `${entry.model}（${entry.dims} 维）`,
    })
    if (candidate?.baseURL && candidate.model && candidate.dims) embeddings.set(candidate.id, candidate)
  }

  for (const library of libraries) {
    if (!library?.embedding) continue
    const e = library.embedding
    addCandidate(embeddings, embeddingCandidate({
      baseURL: e.baseURL, model: e.model, dims: e.dims,
      apiKeyEnv: e.apiKeyEnv, maxBatchItems: e.maxBatchItems,
      source: e.source || 'library', label: e.label || `${e.model}（${e.dims} 维）`,
    }))
  }
  if (Array.isArray(config.embeddingModels)) {
    for (const raw of config.embeddingModels) addCandidate(embeddings, normalizeConfiguredEmbedding(raw))
  }

  const reranks = new Map()
  if (Array.isArray(config.rerankModels)) {
    for (const raw of config.rerankModels) {
      const candidate = normalizeConfiguredRerank(raw)
      if (candidate) reranks.set(candidate.id, candidate)
    }
  }
  const cloudReranks = Array.isArray(cloudModels?.rerank) ? cloudModels.rerank : []
  for (const entry of cloudReranks) {
    if (!isRecord(entry)) continue
    const candidate = rerankCandidate({
      baseURL: entry.baseURL,
      model: entry.model,
      apiKeyEnv: entry.apiKeyEnv,
      source: 'cloud',
      label: entry.label || entry.model,
    })
    if (candidate?.baseURL && candidate.model) reranks.set(candidate.id, candidate)
  }

  const llm = ctx.get?.('llm')
  const providers = []
  const visionModels = []
  if (llm && typeof llm.listProviders === 'function' && typeof llm.listModels === 'function') {
    let list = []
    try { list = llm.listProviders() } catch { list = [] }
    if (Array.isArray(list)) {
      for (const provider of list) {
        if (!provider || typeof provider.id !== 'string') continue
        const label = provider.name || provider.id
        let models = []
        try { models = await llm.listModels(provider.id) } catch { models = [] }
        const images = []
        for (const model of Array.isArray(models) ? models : []) {
          if (!model || typeof model.id !== 'string') continue
          const modalities = Array.isArray(model.inputModalities) ? model.inputModalities : []
          if (!modalities.includes('image')) continue
          const item = {
            id: `${provider.id}/${model.id}`,
            provider: provider.id,
            providerName: label,
            model: model.id,
            name: model.name || model.id,
          }
          images.push(item)
          visionModels.push(item)
        }
        providers.push({ id: provider.id, name: label, visionModelCount: images.length })
      }
    }
  }
  const preferredVision = visionModels.find((item) => item.model.toLowerCase() === 'qwen4-max')
    ?? visionModels[0] ?? null
  const defaultVision = preferredVision ? { provider: preferredVision.provider, model: preferredVision.model } : null
  const defaultProvider = preferredVision?.provider ?? providers[0]?.id ?? null

  const embeddingModels = [...embeddings.values()]
  for (const candidate of embeddingModels) {
    const secret = await resolveCredential(ctx, candidate.apiKeyEnv)
    if (!secret) candidate.warning = `未在 DSH 凭据或环境变量中找到 ${candidate.apiKeyEnv ?? 'API_KEY'}；无需鉴权的本地端点仍可使用`
  }
  const rerankModels = [...reranks.values()]
  for (const candidate of rerankModels) {
    const secret = await resolveCredential(ctx, candidate.apiKeyEnv)
    if (!secret) candidate.warning = `未在 DSH 凭据或环境变量中找到 ${candidate.apiKeyEnv ?? 'API_KEY'}`
  }

  const mineru = publicMinerU(await resolveMinerU(ctx))
  return {
    embeddingModels,
    rerankModels,
    visionModels,
    providers,
    defaultVision,
    defaultProvider,
    mineru,
    cloudPresets: publicCloudPresets(),
  }
}
