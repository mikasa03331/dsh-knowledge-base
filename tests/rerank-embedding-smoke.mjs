import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { KnowledgeService } from '../src/service.js'
import { searchLibraries } from '../src/retrieval.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const workspace = path.resolve(here, '..', '..')
const tempHome = await fsp.mkdtemp(path.join(workspace, '_dev', 'rerank-home-'))
process.env.DSH_HOME = tempHome

const baseURL = 'http://127.0.0.1:8788/v1'
const baseEmbeddingId = `openai:1024:${baseURL}:qwen3-embedding-0.6b`
const altEmbeddingId = `openai:1024:${baseURL}:qwen3-embedding-0.6b-alt`
const settings = {
  describe() {
    return [{
      ns: 'perrylink-library',
      value: {
        embedding: {
          provider: 'openai', openaiBaseUrl: baseURL, openaiModel: 'qwen3-embedding-0.6b',
          dims: 1024, openaiApiKeyEnv: 'USERNAME', maxBatchItems: 16,
        },
      },
    }]
  },
}
const ctx = {
  logger: { warn() {}, info() {} },
  get(name) {
    if (name === 'settings') return settings
    if (name === 'credentials') return { resolve: async (ref) => process.env[ref] ? { value: process.env[ref], source: 'env' } : undefined }
    return undefined
  },
}

let rerankRequests = []
let targetDocumentId = null
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/rerank') {
    res.writeHead(404); res.end(); return
  }
  let body = ''
  for await (const chunk of req) body += chunk
  const parsed = JSON.parse(body)
  rerankRequests.push(parsed)
  const rows = parsed.documents.map((text, index) => ({
    index,
    relevance_score: targetDocumentId !== null && parsed.documents.some((_, i) => i === index)
      ? (index === parsed.documents.findIndex((value) => value.includes('RERANK_TARGET')) ? 0.99 : 0.01)
      : 0,
  }))
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ results: rows }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const rerank = {
  baseURL: `http://127.0.0.1:${port}`,
  model: 'mock-reranker',
  apiKeyEnv: 'USERNAME',
  label: 'Mock test reranker',
}

const service = new KnowledgeService(ctx, {
  embeddingModels: [{
    baseURL, model: 'qwen3-embedding-0.6b-alt', dims: 1024, apiKeyEnv: 'USERNAME', label: 'Alternate embedding',
  }],
  rerankModels: [rerank],
})
await service.init()

try {
  const catalog = await service.getCatalog(true)
  assert.ok(catalog.embeddingModels.some((m) => m.id === baseEmbeddingId))
  assert.ok(catalog.embeddingModels.some((m) => m.id === altEmbeddingId))
  const candidate = catalog.rerankModels.find((m) => m.baseURL === rerank.baseURL)
  assert.ok(candidate, 'configured reranker must appear in the selector catalog')
  console.log('selector catalog includes configured reranker:', candidate.id)

  const created = await service.createLibrary({
    name: 'Rerank And Embedding Test',
    provider: '',
    parser: 'default',
    embeddingId: baseEmbeddingId,
    rerankId: null,
    vision: null,
  })
  const id = created.library.id
  const docs = [
    ['fruit.md', '水果营养：苹果、香蕉和橙子都富含维生素，是常见的健康水果。'],
    ['other.md', 'RERANK_TARGET 水果沙拉制作时可加入酸奶，但这里主要记录一个简短的流程说明。'],
  ]
  for (const [name, text] of docs) {
    await service.addDocument(id, { name, mime: 'text/markdown', dataBase64: Buffer.from(text).toString('base64') })
    await service.libraryTasks.get(id)
  }
  assert.equal(service.getLibraryView(id).docs.every((d) => d.status === 'ready'), true)
  console.log('two documents ingested using the real local embedding endpoint')

  // Change to a second embedding candidate: this must re-embed existing chunks.
  const updateEmbeddingPromise = service.updateLibrary(id, {
    name: 'Rerank And Embedding Test', provider: '', parser: 'default',
    embeddingId: altEmbeddingId, rerankId: null, vision: null,
  })
  await assert.rejects(
    service.addDocument(id, { name: 'busy.md', mime: 'text/markdown', dataBase64: Buffer.from('blocked while reembedding').toString('base64') }),
    (error) => error.code === 'kb/busy',
    'adding a document while vectors are being rebuilt must be rejected as busy',
  )
  const updatedEmbedding = await updateEmbeddingPromise
  assert.equal(updatedEmbedding.library.embedding.id, altEmbeddingId)
  assert.equal(service.store.getLibrary(id).embedding.id, altEmbeddingId)
  console.log('embedding model change persisted and rebuilt the index')

  const before = await searchLibraries({ ctx, store: service.store, libraryIds: [id], query: '水果营养', signal: new AbortController().signal })
  assert.ok(before.hits.length >= 2)
  console.log('without reranker top document:', before.hits[0].documentName, before.hits.map((h) => h.documentName).join(','))

  const withRerank = await service.updateLibrary(id, {
    name: 'Rerank And Embedding Test', provider: '', parser: 'default',
    embeddingId: altEmbeddingId, rerankId: candidate.id, vision: null,
  })
  assert.equal(withRerank.library.rerank.id, candidate.id)
  targetDocumentId = service.store.getLibrary(id).docs.find((d) => d.name === 'other.md').id
  const after = await searchLibraries({ ctx, store: service.store, libraryIds: [id], query: '水果营养', signal: new AbortController().signal })
  assert.ok(rerankRequests.length >= 1, 'reranker endpoint must be called')
  assert.ok(rerankRequests[0].documents.some((d) => d.includes('RERANK_TARGET')))
  assert.equal(after.hits[0].documentName, 'other.md', 'reranker score must determine the final ordering')
  assert.equal(after.hits[0].reranked, true)
  assert.equal(after.hits[0].rerankScore, 0.99)
  console.log('with reranker active top document:', after.hits[0].documentName, 'score', after.hits[0].hybrid)
  console.log('RERANK/EMBEDDING SMOKE OK', tempHome)
} finally {
  await new Promise((resolve) => server.close(resolve))
}
