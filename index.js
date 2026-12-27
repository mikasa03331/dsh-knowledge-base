import { KnowledgeService, KbError } from './src/service.js'
import { briefError, isRecord } from './src/util.js'

export const name = 'dsh-knowledge-base'

const RPC_CHANNEL = '/dsh-knowledge-base-api'

function ok(value) {
  return { ok: true, value }
}

function fail(error, fallbackCode = 'kb/error') {
  const code = error && typeof error.code === 'string' && error.code.startsWith('kb/') ? error.code : fallbackCode
  return {
    ok: false,
    error: {
      code,
      message: briefError(error, 2000),
      details: {},
    },
  }
}

function makeRpcHandler(service) {
  const handlers = {
    'kb/list': async () => service.listEverything(),
    'kb/catalog': async () => service.getCatalogView(),
    'kb/session.get': async (payload) => service.getSession(payload.sessionId),
    'kb/session.setDefault': async (payload) => service.setSessionDefault(payload.sessionId, payload.ids),
    'kb/session.setPending': async (payload) => service.setSessionPending(payload.sessionId, payload.ids),
    'kb/library.get': async (payload) => ({ library: service.getLibraryView(payload.id) }),
    'kb/library.create': async (payload) => service.createLibrary(payload.draft),
    'kb/library.update': async (payload) => service.updateLibrary(payload.id, payload.draft),
    'kb/library.delete': async (payload) => service.deleteLibrary(payload.id),
    'kb/cloud.test': async (payload, signal) => service.cloudTest(payload, signal),
    'kb/cloud.save': async (payload, signal) => service.cloudSave(payload, signal),
    'kb/cloud.remove': async (payload) => service.cloudRemove(payload),
    'kb/document.add': async (payload) => service.addDocument(payload.libraryId, payload),
    'kb/document.delete': async (payload) => service.deleteDocument(payload.libraryId, payload.documentId),
    'kb/document.preview': async (payload) => service.documentPreview(payload.libraryId, payload.documentId),
    'kb/mineru.test': async (payload, signal) => service.mineruTest(payload, signal),
    'kb/legacy.import': async () => service.legacyImport(),
  }
  return async (endpoint, payload, signal, peer) => {
    if (!peer || peer.principal?.kind !== 'owner') {
      return {
        ok: false,
        error: { code: 'kb/forbidden', message: '只允许本机 DSH 所有者访问知识库操作', details: {} },
      }
    }
    if (typeof endpoint !== 'string' || !Object.hasOwn(handlers, endpoint)) {
      return fail(new KbError('kb/not-found', `未知的知识库接口：${String(endpoint).slice(0, 80)}`))
    }
    const input = isRecord(payload) ? payload : {}
    try {
      return ok(await handlers[endpoint](input, signal))
    } catch (error) {
      return fail(error)
    }
  }
}

/**
 * Host half of the knowledge-base bundle: persistence, imports, embedding
 * search, reranking, and per-message prompt injection. The Client half only
 * renders controls and calls the authenticated RPC channel above.
 */
export async function apply(ctx, config) {
  const service = new KnowledgeService(ctx, config || {})
  await service.init()

  const dispose = () => service.dispose()
  ctx.effect(() => dispose, 'dsh-knowledge-base lifecycle')

  ctx.on('agent/pre-step', async (payload, next) => await service.handlePreStep(payload, next))

  ctx.inject(['connection'], (connectionCtx) => {
    const handler = makeRpcHandler(service)
    connectionCtx.logger?.info?.('dsh-knowledge-base: registering RPC channel ' + RPC_CHANNEL)
    return connectionCtx.connection.rpc.handle(RPC_CHANNEL, handler)
  })

  // Model catalogues and the installed MinerU configuration can change while
  // the app stays open. Drop the short cache on the relevant notifications.
  ctx.on('llm/models-updated', () => service.invalidateCatalog())
  ctx.on('llm/adapters-updated', () => service.invalidateCatalog())
  ctx.on('settings/document-updated', () => service.invalidateCatalog())
  ctx.on('credentials/reference-updated', () => service.invalidateCatalog())

  return dispose
}
