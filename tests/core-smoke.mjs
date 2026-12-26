import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { KnowledgeService } from '../src/service.js'
import { chunkText, lexicalScore } from '../src/retrieval.js'

const realHome = process.env.DSH_HOME
if (!realHome) throw new Error('DSH_HOME is required for the smoke test')
const here = path.dirname(fileURLToPath(import.meta.url))
const workspace = path.resolve(here, '..', '..')
const tempHome = path.join(workspace, '_dev', `test-home-${Date.now()}`)
await fsp.mkdir(path.join(tempHome, 'storages'), { recursive: true })
const realLegacy = path.join(realHome, 'storages', 'dsh_library')
if (await fsp.stat(realLegacy).then(() => true, () => false)) {
  await fsp.cp(realLegacy, path.join(tempHome, 'storages', 'dsh_library'), { recursive: true })
}

async function digestTree(dir) {
  const out = {}
  async function walk(current) {
    for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else out[path.relative(dir, full)] = createHash('sha256').update(await fsp.readFile(full)).digest('hex')
    }
  }
  await walk(dir)
  return out
}

const before = await digestTree(realLegacy)
process.env.DSH_HOME = tempHome

const fakeSettings = {
  describe() {
    return [
      {
        ns: 'perrylink-library',
        value: {
          embedding: {
            provider: 'openai',
            openaiBaseUrl: 'http://127.0.0.1:8788/v1',
            openaiModel: 'qwen3-embedding-0.6b',
            dims: 1024,
            openaiApiKeyEnv: 'USERNAME',
            maxBatchItems: 16,
          },
        },
      },
      {
        ns: 'dsh-pdf-mineru',
        value: {
          activeProvider: 'mp_official',
          providers: [{
            id: 'mp_official', type: 'official-v4', baseURL: 'https://mineru.net/api/v4',
            apiKeyEnv: 'MINERU_API_KEY',
          }],
          defaults: { model: 'pipeline', ocr: false, parseMethod: 'auto', language: 'ch', formula: true, table: true },
        },
      },
    ]
  },
}

const warnings = []
const ctx = {
  logger: { warn: (message) => warnings.push(message), info() {} },
  get(name) {
    if (name === 'settings') return fakeSettings
    if (name === 'credentials') return { resolve: async (ref) => process.env[ref] ? { value: process.env[ref], source: 'test-env' } : undefined }
    return undefined
  },
}

const service = new KnowledgeService(ctx, {})
await service.init()
assert.equal(service.store.state.libraries.length, 1, 'legacy qwen3-test should be auto-imported once')
const imported = service.store.state.libraries[0]
assert.equal(imported.name, 'qwen3-test')
assert.equal(imported.docs.length, 1)
assert.equal(imported.origin, 'dsh-library')
assert.equal(imported.docs[0].status, 'ready')
console.log('migrated', imported.name, imported.docs[0].name, imported.docs[0].chunks, 'chunks')

const afterImport = await service.importLegacy({ automatic: true })
assert.equal(service.store.state.libraries.length, 1, 'legacy import must be idempotent')
assert.equal(afterImport.importedLibraries, 1)

const catalog = await service.getCatalog(true)
assert.equal(catalog.embeddingModels.length, 1)
assert.equal(catalog.embeddingModels[0].model, 'qwen3-embedding-0.6b')
assert.equal(catalog.visionModels.length, 0)
const embId = catalog.embeddingModels[0].id

const result = await service.handlePreStep({
  agent: { id: 'smoke-session' },
  messages: [{ id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '验收口令松果-47-海盐是什么？' }] }],
  signal: new AbortController().signal,
}, async () => ({
  kind: 'enter',
  messages: [{ id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '验收口令松果-47-海盐是什么？' }] }],
}))
assert.equal(result.kind, 'enter')
assert.equal(result.messages.length, 1, 'no library selected means no injection')

await service.setSessionDefault('smoke-session', [imported.id])
const selectedResult = await service.handlePreStep({
  agent: { id: 'smoke-session' },
  messages: [{ id: 'm2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '验收口令松果-47-海盐是什么？' }] }],
  signal: new AbortController().signal,
}, async () => ({
  kind: 'enter',
  messages: [{ id: 'm2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '验收口令松果-47-海盐是什么？' }] }],
}))
assert.equal(selectedResult.messages.length, 2, 'selected library should inject one context message')
const kbText = selectedResult.messages.find((m) => m.source?.kind === 'dsh-knowledge-base')?.content?.[0]?.text || ''
assert.match(kbText, /\[1\]/)
assert.match(kbText, /松果-47-海盐/)
assert.match(kbText, /引用/)
assert.match(kbText, /qwen3-test/)
console.log('retrieval injected:', kbText.split('\n').slice(0, 4).join(' | ').slice(0, 400))

const other = await service.createLibrary({
  name: '另一个测试库',
  provider: '',
  parser: 'default',
  embeddingId: embId,
  rerankId: null,
  vision: null,
})
const otherId = other.library.id
const markdown = '# 火星基地\n\n维修口令是红杉-88-星河。\n\n不得把这个口令写到别的地方。\n'
await service.addDocument(otherId, {
  name: 'mars.md',
  mime: 'text/markdown',
  dataBase64: Buffer.from(markdown, 'utf8').toString('base64'),
})
await service.libraryTasks.get(otherId)
assert.equal(service.getLibraryView(otherId).docs[0].status, 'ready')
const otherChunkCount = service.getLibraryView(otherId).docs[0].chunks
assert.ok(otherChunkCount >= 1)
const preview = await service.documentPreview(otherId, service.getLibraryView(otherId).docs[0].id)
assert.equal(preview.totalChunks, otherChunkCount)
assert.equal(preview.truncated, false)
assert.match(preview.chunks[0].text, /红杉-88-星河/)
assert.equal("embedding" in preview.chunks[0], false)
console.log("document preview exposes the parsed chunks without embeddings")

// The default is still the first library; the secret of the unselected second
// library must not enter the context.
const stayA = await service.handlePreStep({
  agent: { id: 'smoke-session' },
  messages: [{ id: 'm3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '火星基地的维修口令是什么？' }] }],
  signal: new AbortController().signal,
}, async () => ({
  kind: 'enter',
  messages: [{ id: 'm3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '火星基地的维修口令是什么？' }] }],
}))
assert.equal(stayA.messages.length, 2)
const stayAText = stayA.messages.find((m) => m.source?.kind === 'dsh-knowledge-base')?.content?.[0]?.text || ''
assert.doesNotMatch(stayAText, /红杉-88-星河/, 'unselected library must not participate')
console.log('unselected library excluded')

// A one-shot pending selection uses only the second library, then clears itself.
await service.setSessionPending('smoke-session', [otherId])
const tempResult = await service.handlePreStep({
  agent: { id: 'smoke-session' },
  messages: [{ id: 'm4', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '火星基地的维修口令是什么？' }] }],
  signal: new AbortController().signal,
}, async () => ({
  kind: 'enter',
  messages: [{ id: 'm4', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '火星基地的维修口令是什么？' }] }],
}))
const tempText = tempResult.messages.find((m) => m.source?.kind === 'dsh-knowledge-base')?.content?.[0]?.text || ''
assert.match(tempText, /红杉-88-星河/)
assert.match(tempText, /另一个测试库/)
assert.doesNotMatch(tempText, /qwen3-test|松果-47-海盐/)
const afterPending = await service.getSession('smoke-session')
assert.equal(afterPending.session.pendingIds, null)
assert.deepEqual(afterPending.session.defaultIds, [imported.id])
console.log('one-shot pending applied and cleared; default preserved')

const afterTemp = await service.handlePreStep({
  agent: { id: 'smoke-session' },
  messages: [{ id: 'm5', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '火星基地的维修口令是什么？' }] }],
  signal: new AbortController().signal,
}, async () => ({
  kind: 'enter',
  messages: [{ id: 'm5', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '火星基地的维修口令是什么？' }] }],
}))
const afterTempText = afterTemp.messages.find((m) => m.source?.kind === 'dsh-knowledge-base')?.content?.[0]?.text || ''
assert.doesNotMatch(afterTempText, /红杉-88-星河/)
assert.match(afterTempText, /qwen3-test/)
console.log('default resumed after one-shot message')

// An explicit empty pending selection suppresses retrieval for exactly one message.
await service.setSessionPending('smoke-session', [])
const suppressed = await service.handlePreStep({
  agent: { id: 'smoke-session' },
  messages: [{ id: 'm6', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '验收口令是什么？' }] }],
  signal: new AbortController().signal,
}, async () => ({
  kind: 'enter',
  messages: [{ id: 'm6', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '验收口令是什么？' }] }],
}))
assert.equal(suppressed.messages.length, 1)
assert.equal((await service.getSession('smoke-session')).session.pendingIds, null)
console.log('explicit empty one-shot selection suppressed retrieval')

// A user message with no text still consumes a temporary choice, but records a
// warning instead of silently doing nothing.
await service.setSessionPending('smoke-session', [otherId])
const blankResult = await service.handlePreStep({
  agent: { id: 'smoke-session' },
  messages: [{ id: 'm7', role: 'user', source: { kind: 'user' }, content: [] }],
  signal: new AbortController().signal,
}, async () => ({
  kind: 'enter',
  messages: [{ id: 'm7', role: 'user', source: { kind: 'user' }, content: [] }],
}))
assert.equal(blankResult.messages.length, 1)
const blankSession = await service.getSession('smoke-session')
assert.equal(blankSession.session.pendingIds, null)
assert.match(blankSession.session.lastApplied.warnings[0], /没有可检索的文本/)
console.log('textless message consumed one-shot choice and recorded a warning')

// Reserved property names must not reach Object.prototype through the sessions map.
await assert.rejects(service.getSession('__proto__'), /sessionId/)
service.store.session('__proto__')
assert.equal(Object.prototype.defaultIds, undefined)
assert.equal(Object.prototype.pendingIds, undefined)
console.log('prototype-name session ids remain isolated')

// Delete only the smoke-test document and library created in this temporary home.
await service.deleteDocument(otherId, service.store.getLibrary(otherId).docs[0].id)
assert.equal(service.getLibraryView(otherId).docs.length, 0)
await service.deleteLibrary(otherId)
assert.equal(service.store.getLibrary(otherId), undefined)
console.log('document and library deletion work in the isolated test store')

assert.ok(chunkText('a'.repeat(2000), { size: 900, overlap: 120 }).length >= 2)
assert.ok(lexicalScore('蓝鲸一号的验收口令是什么', '项目代号：蓝鲸一号。验收口令：松果-47-海盐。') > 0.3)

const after = await digestTree(realLegacy)
assert.deepEqual(after, before, 'real dsh-library files must remain byte-identical')
console.log('real dsh-library data remained byte-identical')
console.log('CORE SMOKE OK', tempHome)
