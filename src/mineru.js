import { readZipEntries } from './extract.js'
import { resolveCredential } from './embedding.js'
import { briefError, clipText, maskSecrets, normalizedBaseURL, nowMs } from './util.js'

function findMinerUDescriptor(ctx) {
  try {
    const settings = ctx.get?.('settings')
    if (!settings || typeof settings.describe !== 'function') return null
    const descriptors = settings.describe()
    return descriptors.find((item) => item.ns === 'dsh-pdf-mineru')
      ?? descriptors.find((item) => item.value && typeof item.value === 'object'
        && typeof item.value.activeProvider === 'string' && Array.isArray(item.value.providers))
      ?? null
  } catch {
    return null
  }
}

function providerTypeOf(provider) {
  return String(provider?.type ?? provider?.protocol ?? provider?.apiType ?? '').toLowerCase()
}

/**
 * Read the installed dsh-pdf-mineru configuration without changing it.
 * Only its official-v4 provider is supported by this adapter.
 */
export async function resolveMinerU(ctx) {
  const descriptor = findMinerUDescriptor(ctx)
  if (!descriptor) {
    return {
      available: false,
      providerId: null,
      label: 'MinerU',
      protocol: null,
      baseURL: null,
      defaultModel: null,
      hasCredential: false,
      message: '未检测到已安装的 dsh-pdf-mineru 配置',
      _raw: null,
    }
  }
  const cfg = descriptor.value && typeof descriptor.value === 'object' ? descriptor.value : {}
  const activeId = typeof cfg.activeProvider === 'string' ? cfg.activeProvider : null
  const providers = Array.isArray(cfg.providers) ? cfg.providers : []
  const provider = providers.find((item) => item && item.id === activeId) ?? null
  if (!provider) {
    return {
      available: false, providerId: activeId, label: 'MinerU', protocol: null, baseURL: null,
      defaultModel: null, hasCredential: false,
      message: 'dsh-pdf-mineru 没有活动的模型提供方配置', _raw: cfg,
    }
  }
  const type = providerTypeOf(provider)
  const protocol = type || 'unknown'
  const label = provider.displayName || provider.name || (type === 'official-v4' ? 'MinerU 官方云 v4' : `MinerU（${provider.id}）`)
  const baseURL = normalizedBaseURL(provider.baseURL || '')
  const defaults = cfg.defaults && typeof cfg.defaults === 'object' ? cfg.defaults : {}
  const apiKeyEnv = typeof provider.apiKeyEnv === 'string' && provider.apiKeyEnv
    ? provider.apiKeyEnv
    : (typeof cfg.apiKeyEnv === 'string' ? cfg.apiKeyEnv : 'MINERU_API_KEY')
  const secret = await resolveCredential(ctx, apiKeyEnv)
  const common = {
    providerId: activeId,
    label,
    protocol,
    baseURL: baseURL || null,
    defaultModel: typeof defaults.model === 'string' ? defaults.model : null,
    hasCredential: Boolean(secret),
    apiKeyEnv,
    _raw: cfg,
    _provider: provider,
  }
  if (type !== 'official-v4') {
    return {
      ...common, available: false,
      message: `dsh-pdf-mineru 当前活动提供方是 ${label}（${protocol}）；此插件目前复用其 official-v4 官方云配置`,
    }
  }
  if (!/^https:\/\//u.test(baseURL || '')) {
    return { ...common, available: false, message: 'MinerU 活动提供方的 baseURL 不是有效的 HTTPS 地址' }
  }
  if (!secret) {
    return { ...common, available: false, message: `MinerU API 凭据 ${apiKeyEnv} 尚未在 DSH 中配置` }
  }
  return { ...common, available: true, message: `复用已安装的 dsh-pdf-mineru 配置：${label}` }
}

export function publicMinerU(info) {
  return {
    available: Boolean(info.available),
    providerId: info.providerId ?? null,
    label: info.label ?? 'MinerU',
    protocol: info.protocol ?? null,
    baseURL: info.baseURL ?? null,
    defaultModel: info.defaultModel ?? null,
    hasCredential: Boolean(info.hasCredential),
    message: info.message ?? '',
  }
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}

async function requestText(url, { method = 'GET', headers = {}, body, signal, timeoutMs = 60000 } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  return await fetch(url, { method, headers, body, signal: combined, redirect: 'error' })
}

function officialErrorText(json, fallback) {
  const code = json && typeof json === 'object' ? json.code : undefined
  const message = json && typeof json === 'object' ? (json.msg ?? json.message) : undefined
  if (code !== undefined && code !== 0) return `${fallback}（code ${String(code)}${message ? `：${clipText(String(message), 240)}` : ''}）`
  return fallback
}

/**
 * A read-only probe mirroring dsh-pdf-mineru's official-v4 sentinel request.
 * An authenticated "batch not found" response is a success for this probe.
 */
export async function probeMinerU(ctx, { signal } = {}) {
  let info
  try {
    info = await resolveMinerU(ctx)
  } catch (error) {
    return { ok: false, message: `无法读取 dsh-pdf-mineru 配置：${briefError(error)}` }
  }
  if (!info.available) return { ok: false, message: info.message }
  const apiKey = await resolveCredential(ctx, info.apiKeyEnv)
  if (!apiKey) return { ok: false, message: `MinerU API 凭据 ${info.apiKeyEnv} 尚未配置` }
  const url = `${info.baseURL}/extract-results/batch/__dsh_probe__`
  try {
    const response = await requestText(url, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal,
      timeoutMs: 25000,
    })
    let text = ''
    try { text = await response.text() } catch {}
    let json = null
    try { json = JSON.parse(text) } catch {}
    const code = json && typeof json === 'object' ? String(json.code ?? '').toUpperCase() : ''
    if (response.status === 401 || response.status === 403 || code === 'A0202' || code === 'A0211' || code === '401') {
      return { ok: false, message: 'MinerU 凭据无效、已过期或没有 API 权限' }
    }
    if (response.status === 429 || code === '429') return { ok: false, message: 'MinerU 当前触发限流，请稍后重试' }
    if (response.status >= 500) {
      return { ok: false, message: `MinerU 服务暂时不可用（HTTP ${response.status}）`, detail: clipText(maskSecrets(text, [apiKey]), 300) }
    }
    if (response.status === 200 || response.status === 404 || code === 'BATCH_NOT_FOUND' || code === '-500' || code === '-60012') {
      return { ok: true, message: `${info.label} 可访问，凭据可用` }
    }
    return { ok: false, message: `MinerU 连接测试未通过（HTTP ${response.status}）`, detail: clipText(maskSecrets(text, [apiKey]), 300) }
  } catch (error) {
    if (signal?.aborted) return { ok: false, message: '连接测试已取消' }
    return { ok: false, message: `无法连接 MinerU：${briefError(error, 300)}` }
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    const onAbort = () => { cleanup(); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')) }
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function chooseMarkdown(entries) {
  const names = [...entries.keys()].filter((name) => name.toLowerCase().endsWith('.md'))
  if (names.length === 0) return null
  names.sort((a, b) => {
    const af = /(^|\/)full\.md$/i.test(a) ? 0 : 1
    const bf = /(^|\/)full\.md$/i.test(b) ? 0 : 1
    return af - bf || a.length - b.length
  })
  return names[0]
}

/**
 * Upload one document through MinerU official v4 using the currently active
 * dsh-pdf-mineru provider, poll until parsed, and return its Markdown text.
 */
export async function parseWithMinerU(ctx, buffer, filename, { signal, info: providedInfo } = {}) {
  const info = providedInfo ?? await resolveMinerU(ctx)
  if (!info.available) throw new Error(info.message)
  const apiKey = await resolveCredential(ctx, info.apiKeyEnv)
  if (!apiKey) throw new Error(`MinerU API 凭据 ${info.apiKeyEnv} 尚未配置`)
  const cfg = info._raw ?? {}
  const defaults = cfg.defaults && typeof cfg.defaults === 'object' ? cfg.defaults : {}
  const polling = cfg.polling && typeof cfg.polling === 'object' ? cfg.polling : {}
  const baseURL = info.baseURL
  const auth = { authorization: `Bearer ${apiKey}`, accept: 'application/json' }
  const dataId = `kb_${nowMs().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  const submitBody = {
    files: [{
      name: filename,
      data_id: dataId,
      is_ocr: defaults.ocr === true || defaults.parseMethod === 'ocr',
      enable_formula: defaults.formula !== false,
      enable_table: defaults.table !== false,
      language: typeof defaults.language === 'string' && defaults.language ? defaults.language : 'ch',
    }],
    model_version: info.defaultModel || defaults.model || 'pipeline',
  }
  let response
  try {
    response = await requestText(`${baseURL}/file-urls/batch`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify(submitBody),
      signal,
      timeoutMs: 60000,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`MinerU 提交失败：${briefError(error, 300)}`)
  }
  let submitJson = null
  let submitText = ''
  try { submitText = await response.text() } catch {}
  try { submitJson = JSON.parse(submitText) } catch {}
  if (!response.ok) {
    throw new Error(officialErrorText(submitJson, `MinerU 提交失败（HTTP ${response.status}）`))
  }
  if (!submitJson || submitJson.code !== 0) {
    throw new Error(officialErrorText(submitJson, 'MinerU 提交失败'))
  }
  const batchId = submitJson?.data?.batch_id
  const uploadUrls = submitJson?.data?.file_urls
  if (typeof batchId !== 'string' || !batchId || !Array.isArray(uploadUrls) || typeof uploadUrls[0] !== 'string') {
    throw new Error('MinerU 提交响应缺少 batch_id 或上传地址')
  }
  let uploadURL
  try { uploadURL = new URL(uploadUrls[0]) } catch { throw new Error('MinerU 返回的上传地址无效') }
  if (uploadURL.protocol !== 'https:') throw new Error('MinerU 返回的上传地址不是 HTTPS')
  let uploadResponse
  try {
    uploadResponse = await fetch(uploadURL, {
      method: 'PUT',
      body: buffer,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000),
      redirect: 'error',
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`MinerU 上传失败：${briefError(error, 300)}`)
  }
  if (uploadResponse.status !== 200 && uploadResponse.status !== 204) {
    throw new Error(`MinerU 文件上传失败（HTTP ${uploadResponse.status}）`)
  }
  try { await uploadResponse.body?.cancel() } catch {}

  const pollEvery = Math.max(1000, Math.min(10000, Number(polling.pollIntervalMs) || 2000))
  const deadline = Date.now() + Math.max(60000, Number(polling.pollTimeoutMs) || 600000)
  let resultItem = null
  while (Date.now() < deadline) {
    signal?.throwIfAborted?.()
    await sleep(pollEvery, signal)
    let pollResponse
    try {
      pollResponse = await requestText(`${baseURL}/extract-results/batch/${encodeURIComponent(batchId)}`, {
        headers: auth, signal, timeoutMs: 60000,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      continue // Transient network error while polling.
    }
    let pollJson = null
    let pollText = ''
    try { pollText = await pollResponse.text() } catch {}
    try { pollJson = JSON.parse(pollText) } catch {}
    if (!pollResponse.ok) {
      if (pollResponse.status === 401 || pollResponse.status === 403) throw new Error('MinerU 凭据在解析过程中失效')
      if (pollResponse.status === 429 || pollResponse.status >= 500) continue
      throw new Error(officialErrorText(pollJson, `MinerU 查询解析状态失败（HTTP ${pollResponse.status}）`))
    }
    if (!pollJson || pollJson.code !== 0) throw new Error(officialErrorText(pollJson, 'MinerU 查询解析状态失败'))
    const items = Array.isArray(pollJson?.data?.extract_result) ? pollJson.data.extract_result : []
    const item = items.find((entry) => entry && entry.data_id === dataId)
    if (!item) continue
    const state = String(item.state ?? '').toLowerCase()
    if (['done', 'completed', 'success'].includes(state)) { resultItem = item; break }
    if (['failed', 'error'].includes(state)) {
      throw new Error(`MinerU 解析失败：${clipText(String(item.err_msg || '远端解析返回失败'), 300)}`)
    }
  }
  if (!resultItem) throw new Error('MinerU 解析超时，请稍后在 dsh-pdf-mineru 中检查任务状态')
  if (typeof resultItem.full_zip_url !== 'string' || !resultItem.full_zip_url) throw new Error('MinerU 结果缺少 full_zip_url')
  let zipURL
  try { zipURL = new URL(resultItem.full_zip_url) } catch { throw new Error('MinerU 结果地址无效') }
  if (zipURL.protocol !== 'https:') throw new Error('MinerU 结果地址不是 HTTPS')
  let zipResponse
  try {
    zipResponse = await fetch(zipURL, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000),
      redirect: 'error',
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`MinerU 解析结果下载失败：${briefError(error, 300)}`)
  }
  if (!zipResponse.ok) throw new Error(`MinerU 解析结果下载失败（HTTP ${zipResponse.status}）`)
  const zipBytes = Buffer.from(await zipResponse.arrayBuffer())
  if (zipBytes.length > 150 * 1024 * 1024) throw new Error('MinerU 解析结果压缩包过大')
  let entries
  try {
    entries = readZipEntries(zipBytes, { maxEntries: 2000, maxEntryBytes: 64 * 1024 * 1024 })
  } catch (error) {
    throw new Error(`MinerU 解析结果不是有效的 ZIP：${briefError(error, 300)}`)
  }
  const markdownName = chooseMarkdown(entries)
  if (!markdownName) throw new Error('MinerU 解析结果中没有 Markdown 文件')
  const text = entries.get(markdownName).toString('utf8').trim()
  if (!text) throw new Error('MinerU 返回的 Markdown 为空')
  return { text, batchId, markdownName }
}
