import { createHash } from 'node:crypto'
import { normalizedBaseURL } from './util.js'

/**
 * Ready-to-use OpenAI-compatible cloud endpoints. Each preset fills the
 * technical fields (host, path prefix, model and embedding width) so a user
 * only has to paste an API key. Keep provider-specific hosts here, not in the
 * UI defaults.
 *
 * Do not add a preset for Alibaba Cloud Bailian here: the maintainer asked
 * that it not be preselected. It can still be used through the custom option
 * with its own Base URL.
 */
export const CLOUD_PRESETS = {
  embedding: [
    {
      id: 'siliconflow-bge-m3',
      providerName: '硅基流动',
      label: '硅基流动 · BAAI/bge-m3',
      baseURL: 'https://api.siliconflow.cn/v1',
      model: 'BAAI/bge-m3',
      dims: 1024,
      maxBatchItems: 16,
      consoleUrl: 'https://cloud.siliconflow.cn/account/ak',
    },
    {
      id: 'openai-text-embedding-3-small',
      providerName: 'OpenAI',
      label: 'OpenAI · text-embedding-3-small',
      baseURL: 'https://api.openai.com/v1',
      model: 'text-embedding-3-small',
      dims: 1536,
      maxBatchItems: 16,
      consoleUrl: 'https://platform.openai.com/api-keys',
    },
  ],
  rerank: [
    {
      id: 'siliconflow-reranker-v2-m3',
      providerName: '硅基流动',
      label: '硅基流动 · BAAI/bge-reranker-v2-m3',
      baseURL: 'https://api.siliconflow.cn/v1',
      model: 'BAAI/bge-reranker-v2-m3',
      consoleUrl: 'https://cloud.siliconflow.cn/account/ak',
    },
    {
      id: 'cohere-rerank-v3-5',
      providerName: 'Cohere',
      label: 'Cohere · rerank-v3.5',
      baseURL: 'https://api.cohere.com/v2',
      model: 'rerank-v3.5',
      consoleUrl: 'https://dashboard.cohere.com/api-keys',
    },
  ],
}

export function publicCloudPresets() {
  return {
    embedding: CLOUD_PRESETS.embedding.map((preset) => ({ ...preset })),
    rerank: CLOUD_PRESETS.rerank.map((preset) => ({ ...preset })),
  }
}

/**
 * API keys are stored under a credential reference (a POSIX shell identifier)
 * derived from the API base. Embedding and rerank entries for the same base
 * therefore share one stored key. The reference contains no secret.
 */
export function cloudCredentialRef(baseURL) {
  const hash = createHash('sha256').update(normalizedBaseURL(baseURL)).digest('hex').slice(0, 16).toUpperCase()
  return `DSH_KB_CLOUD_KEY_${hash}`
}
