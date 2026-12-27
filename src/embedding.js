import { clipText, maskSecrets, normalizedBaseURL } from './util.js'

export async function resolveCredential(ctx, ref) {
  if (typeof ref !== 'string' || ref.trim().length === 0) return undefined
  const key = ref.trim()
  try {
    const credentials = ctx.get?.('credentials')
    if (credentials && typeof credentials.resolve === 'function') {
      const resolved = await credentials.resolve(key)
      if (resolved && typeof resolved.value === 'string' && resolved.value.trim()) return resolved.value.trim()
    }
  } catch {
    // Fall back to the ambient environment below.
  }
  const env = process.env[key]
  return typeof env === 'string' && env.trim() ? env.trim() : undefined
}

function withTimeout(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function responseDetail(text, apiKey) {
  return clipText(maskSecrets(String(text ?? '').replace(/\s+/g, ' ').trim(), [apiKey]), 260)
}

export function normalizeVector(vector, expectedDims = 0) {
  if (!Array.isArray(vector) || vector.length === 0) throw new Error('嵌入服务返回了空向量')
  if (expectedDims > 0 && vector.length !== expectedDims) {
    throw new Error(`嵌入向量维度不匹配：配置为 ${expectedDims}，返回为 ${vector.length}`)
  }
  let norm = 0
  const values = new Array(vector.length)
  for (let i = 0; i < vector.length; i += 1) {
    const n = Number(vector[i])
    if (!Number.isFinite(n)) throw new Error('嵌入向量包含非数值')
    values[i] = n
    norm += n * n
  }
  if (!(norm > 0)) throw new Error('嵌入服务返回了零向量')
  const scale = 1 / Math.sqrt(norm)
  for (let i = 0; i < values.length; i += 1) values[i] *= scale
  return values
}

/**
 * Embed strings with the OpenAI-compatible `/embeddings` endpoint of the
 * chosen library configuration. Vectors are normalized for cosine search.
 */
export async function embedTexts(ctx, embedding, texts, { signal, timeoutMs = 120000, apiKey: apiKeyOverride } = {}) {
  if (!embedding || typeof embedding !== 'object') throw new Error('该知识库未配置可用的嵌入模型')
  const baseURL = normalizedBaseURL(embedding.baseURL)
  const model = typeof embedding.model === 'string' ? embedding.model.trim() : ''
  const dims = Number(embedding.dims) || 0
  if (!/^https?:\/\//u.test(baseURL)) throw new Error('嵌入模型端点必须是 http(s) URL')
  if (!model) throw new Error('嵌入模型名称不能为空')
  if (!Array.isArray(texts) || texts.length === 0) return []
  const apiKey = typeof apiKeyOverride === 'string' ? apiKeyOverride : await resolveCredential(ctx, embedding.apiKeyEnv)
  const headers = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const batchSize = Math.max(1, Math.min(64, Number(embedding.maxBatchItems) || 16))
  const out = []
  for (let start = 0; start < texts.length; start += batchSize) {
    signal?.throwIfAborted?.()
    const batch = texts.slice(start, start + batchSize)
    const controllerSignal = withTimeout(signal, timeoutMs)
    let response
    try {
      response = await fetch(`${baseURL}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, input: batch }),
        signal: controllerSignal,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new Error(`无法连接嵌入模型端点 ${baseURL}：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!response.ok) {
      let detail = ''
      try { detail = responseDetail(await response.text(), apiKey) } catch {}
      throw new Error(`嵌入模型请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
    }
    let payload
    try {
      payload = await response.json()
    } catch {
      throw new Error('嵌入模型返回的不是有效 JSON')
    }
    const data = payload?.data
    if (!Array.isArray(data) || data.length !== batch.length) {
      throw new Error(`嵌入模型返回数量异常：期望 ${batch.length} 个，实际 ${Array.isArray(data) ? data.length : 0} 个`)
    }
    const ordered = data.map((entry, index) => {
      if (!entry || typeof entry !== 'object') throw new Error('嵌入模型返回了格式错误的条目')
      const position = Number.isInteger(entry.index) ? entry.index : index
      return { position, entry }
    }).sort((a, b) => a.position - b.position)
    if (ordered.some((item, index) => item.position !== index)) throw new Error('嵌入模型返回的 index 不连续')
    for (const { entry } of ordered) out.push(normalizeVector(entry.embedding, dims))
  }
  return out
}

/** Call an OpenAI/Cohere-style `/rerank` endpoint and return sorted indices. */
export async function rerankTexts(ctx, rerank, query, documents, { signal, timeoutMs = 90000, topN, apiKey: apiKeyOverride } = {}) {
  if (!rerank || typeof rerank !== 'object') throw new Error('该知识库未配置重排模型')
  const baseURL = normalizedBaseURL(rerank.baseURL)
  const model = typeof rerank.model === 'string' ? rerank.model.trim() : ''
  if (!/^https?:\/\//u.test(baseURL)) throw new Error('重排模型端点必须是 http(s) URL')
  if (!model) throw new Error('重排模型名称不能为空')
  if (!Array.isArray(documents) || documents.length === 0) return []
  const apiKey = typeof apiKeyOverride === 'string' ? apiKeyOverride : await resolveCredential(ctx, rerank.apiKeyEnv)
  const headers = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  let response
  try {
    response = await fetch(`${baseURL}/rerank`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        query,
        documents,
        top_n: Math.min(documents.length, typeof topN === 'number' ? topN : documents.length),
        return_documents: false,
      }),
      signal: withTimeout(signal, timeoutMs),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`无法连接重排模型端点 ${baseURL}：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) {
    let detail = ''
    try { detail = responseDetail(await response.text(), apiKey) } catch {}
    throw new Error(`重排模型请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
  }
  let payload
  try { payload = await response.json() } catch { throw new Error('重排模型返回的不是有效 JSON') }
  const rows = Array.isArray(payload?.results) ? payload.results
    : Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.output?.results) ? payload.output.results : null
  if (!rows || rows.length === 0) throw new Error('重排模型没有返回结果')
  const seen = new Set()
  const scored = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error('重排模型返回了格式错误的条目')
    const index = Number(row.index)
    const score = Number(row.relevance_score ?? row.relevanceScore ?? row.score)
    if (!Number.isInteger(index) || index < 0 || index >= documents.length || seen.has(index)) {
      throw new Error('重排模型返回的结果索引无效')
    }
    if (!Number.isFinite(score)) throw new Error('重排模型返回了无效分数')
    seen.add(index)
    scored.push({ index, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Number.NEGATIVE_INFINITY
  let sum = 0
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i]
  return sum
}
