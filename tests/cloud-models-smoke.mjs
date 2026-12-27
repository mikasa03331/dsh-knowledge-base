import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { KnowledgeService } from '../src/service.js'
import { cloudCredentialRef } from '../src/cloud-presets.js'

const tempHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'kb-cloud-smoke-'))
const oldHome = process.env.DSH_HOME
process.env.DSH_HOME = tempHome

const secrets = new Map()
const credentials = {
  async resolve(ref) {
    return secrets.has(ref) ? { value: secrets.get(ref), source: 'test' } : undefined
  },
  async set(ref, value) { secrets.set(ref, value) },
  async unset(ref) { secrets.delete(ref) },
}
const ctx = {
  logger: { info() {}, warn() {} },
  get(name) {
    if (name === 'credentials') return credentials
    if (name === 'settings') return { describe: () => [] }
    return undefined
  },
}

let embeddingsAccepted = 0
let reranksAccepted = 0
const server = http.createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const json = JSON.parse(body || '{}')
  const auth = req.headers.authorization
  if (auth !== 'Bearer test-cloud-key' && auth !== 'Bearer updated-cloud-key') {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'invalid api key' } }))
    return
  }
  if (req.url === '/v1/embeddings') {
    embeddingsAccepted += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      data: json.input.map((_, index) => ({ index, embedding: [1, 0, 0, 0] })),
    }))
    return
  }
  if (req.url === '/v1/rerank') {
    reranksAccepted += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseURL = `http://127.0.0.1:${server.address().port}/v1`
const service = new KnowledgeService(ctx, {})
await service.init()

try {
  const catalog0 = await service.getCatalog(true)
  assert.equal(catalog0.cloudPresets.embedding.some((p) => /dashscope|百炼|bailian/i.test(JSON.stringify(p))), false,
    'Bailian must not be a built-in preset')
  assert.ok(catalog0.cloudPresets.embedding.some((p) => p.id === 'siliconflow-bge-m3'))
  assert.ok(catalog0.cloudPresets.rerank.some((p) => p.id === 'siliconflow-reranker-v2-m3'))

  const tested = await service.cloudTest({
    kind: 'embedding', baseURL, model: 'mock-embed', dims: '', apiKey: 'test-cloud-key',
  })
  assert.deepEqual({ ok: tested.ok, dims: tested.dims }, { ok: true, dims: 4 })
  const badKey = await service.cloudTest({
    kind: 'embedding', baseURL, model: 'mock-embed', dims: 4, apiKey: 'wrong-key',
  })
  assert.equal(badKey.ok, false)
  assert.match(badKey.message, /401/)

  const savedEmbedding = await service.cloudSave({
    kind: 'embedding', baseURL, model: 'mock-embed', dims: '', maxBatchItems: 7,
    displayName: '我的嵌入展示名', presetId: 'mock-embed', apiKey: 'test-cloud-key',
  })
  const embeddingId = savedEmbedding.model.id
  assert.equal(savedEmbedding.model.dims, 4)
  assert.equal(savedEmbedding.model.source, 'cloud')
  assert.equal(savedEmbedding.model.maxBatchItems, 7)
  assert.equal(savedEmbedding.model.label, '我的嵌入展示名')
  assert.equal(secrets.get(cloudCredentialRef(baseURL)), 'test-cloud-key')

  const savedRerank = await service.cloudSave({
    kind: 'rerank', baseURL, model: 'mock-rerank', label: '本地模拟重排', apiKey: '',
  })
  assert.equal(savedRerank.model.source, 'cloud')
  assert.ok(reranksAccepted >= 1, 'rerank should reuse the credential stored for this base URL')
  const rerankId = savedRerank.model.id

  const stateRaw = await fsp.readFile(path.join(tempHome, 'storages', 'dsh_knowledge_base', 'state.json'), 'utf8')
  assert.equal(stateRaw.includes('test-cloud-key'), false, 'API key must not enter state.json')
  assert.equal(Array.isArray(JSON.parse(stateRaw).cloudModels.embedding), true)

  const catalog1 = await service.getCatalog(true)
  assert.equal(catalog1.embeddingModels.filter((m) => m.source === 'cloud').length, 1)
  assert.equal(catalog1.rerankModels.filter((m) => m.source === 'cloud').length, 1)
  assert.equal(catalog1.cloudPresets.embedding.some((p) => p.baseURL.includes('dashscope')), false)

  const created = await service.createLibrary({
    name: `Cloud smoke ${Date.now()}`,
    provider: '',
    parser: 'default',
    embeddingId,
    rerankId,
    vision: null,
  })
  assert.equal(created.library.embedding.dims, 4)
  assert.equal(created.library.rerank.id, rerankId)
  await assert.rejects(
    () => service.cloudRemove({ kind: 'embedding', id: embeddingId }),
    (error) => error.code === 'kb/conflict' && /正被知识库/.test(error.message),
  )

  await service.deleteLibrary(created.library.id)

  // A failed state write must restore both the model list and the previous key.
  const beforeFailedSave = service.store.state.cloudModels.embedding.length
  const originalPersist = service.store.persistState
  service.store.persistState = async () => { throw new Error('simulated persist failure') }
  let failedSave = false
  try {
    await service.cloudSave({ kind: 'embedding', baseURL, model: 'mock-embed', dims: 4, apiKey: 'updated-cloud-key' })
  } catch {
    failedSave = true
  } finally {
    service.store.persistState = originalPersist
  }
  assert.equal(failedSave, true)
  assert.equal(secrets.get(cloudCredentialRef(baseURL)), 'test-cloud-key')
  assert.equal(service.store.state.cloudModels.embedding.length, beforeFailedSave)

  // cloudSave and cloudRemove are serialized: removal must wait until an
  // in-flight save has observed the current shared credential.
  const originalRunCloudTest = service.runCloudTest
  let releaseSave
  const saveGate = new Promise((resolve) => { releaseSave = resolve })
  let gatePending = true
  service.runCloudTest = async function gatedCloudTest(...args) {
    if (gatePending) {
      gatePending = false
      await saveGate
    }
    return await originalRunCloudTest.apply(this, args)
  }
  const pendingSave = service.cloudSave({ kind: 'rerank', baseURL, model: 'mock-rerank-2', label: '第二个重排', apiKey: '' })
  const pendingRemove = service.cloudRemove({ kind: 'embedding', id: embeddingId })
  await new Promise((resolve) => setTimeout(resolve, 20))
  releaseSave()
  const savedRerank2 = await pendingSave
  service.runCloudTest = originalRunCloudTest
  const removedEmbedding = await pendingRemove
  assert.equal(removedEmbedding.removed, true)
  assert.equal(secrets.has(cloudCredentialRef(baseURL)), true, 'rerank still uses the shared key')
  await service.cloudRemove({ kind: 'rerank', id: rerankId })
  assert.equal(secrets.has(cloudCredentialRef(baseURL)), true, 'the second rerank still uses the shared key')
  assert.ok(savedRerank2.model.id)
  await service.cloudRemove({ kind: 'rerank', id: savedRerank2.model.id })
  assert.equal(secrets.has(cloudCredentialRef(baseURL)), false, 'key is removed with its last cloud model')

  const afterRemove = await service.getCatalog(true)
  assert.equal(afterRemove.embeddingModels.filter((m) => m.source === 'cloud').length, 0)
  assert.equal(afterRemove.rerankModels.filter((m) => m.source === 'cloud').length, 0)

  const invalidUrl = await service.cloudTest({
    kind: 'embedding', baseURL: 'ftp://example.com/v1', model: 'x', dims: 4,
  })
  assert.equal(invalidUrl.ok, false)
  const insecureUrl = await service.cloudTest({
    kind: 'embedding', baseURL: 'http://example.com/v1', model: 'mock-embed', dims: 4,
  })
  assert.equal(insecureUrl.ok, false)
  assert.match(insecureUrl.message, /https/)
  const invalidKey = await service.cloudTest({
    kind: 'embedding', baseURL, model: 'mock-embed', dims: 4, apiKey: 'bad key',
  })
  assert.equal(invalidKey.ok, false)
  assert.match(invalidKey.message, /API Key/)

  await service.store.flush()
  console.log('cloud models: embedding test', tested.message)
  console.log('cloud models: rerank test', savedRerank.model.label)
  console.log('CLOUD MODELS SMOKE OK')
} finally {
  server.close()
  await service.store.flush().catch(() => {})
  await fsp.rm(tempHome, { recursive: true, force: true })
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
}
