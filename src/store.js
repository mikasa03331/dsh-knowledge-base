import { promises as fsp } from 'node:fs'
import path from 'node:path'
import {
  atomicWriteJson,
  isRecord,
  newId,
  nowMs,
  readJsonFile,
  safeFileNamePart,
  uniqueStrings,
} from './util.js'

const ROOT_DIR = 'dsh_knowledge_base'

function emptyState() {
  return {
    version: 1,
    createdAt: nowMs(),
    libraries: [],
    sessions: {},
    cloudModels: { embedding: [], rerank: [] },
    meta: { legacyImported: {} },
  }
}

function normalizeLoadedState(raw) {
  if (!isRecord(raw)) return null
  if (!Array.isArray(raw.libraries) || !isRecord(raw.sessions)) return null
  const state = {
    version: 1,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : nowMs(),
    libraries: raw.libraries,
    sessions: raw.sessions,
    cloudModels: {
      embedding: Array.isArray(raw.cloudModels?.embedding) ? raw.cloudModels.embedding : [],
      rerank: Array.isArray(raw.cloudModels?.rerank) ? raw.cloudModels.rerank : [],
    },
    meta: isRecord(raw.meta) ? raw.meta : { legacyImported: {} },
  }
  if (!isRecord(state.meta.legacyImported)) state.meta.legacyImported = {}
  for (const library of state.libraries) {
    if (!isRecord(library) || typeof library.id !== 'string') return null
    if (!Array.isArray(library.docs)) library.docs = []
  }
  return state
}

/**
 * Durable state for this plugin only. It is physically separate from
 * dsh-library's storage domain and never writes into it.
 */
export class KnowledgeStore {
  constructor({ dshHome }) {
    if (typeof dshHome !== 'string' || !dshHome) throw new Error('无法确定 DSH_HOME，知识库存储不可用')
    this.dshHome = dshHome
    this.rootDir = path.join(dshHome, 'storages', ROOT_DIR)
    this.chunksDir = path.join(this.rootDir, 'chunks')
    this.stateFile = path.join(this.rootDir, 'state.json')
    this.legacyDir = path.join(dshHome, 'storages', 'dsh_library')
    this.state = null
    this.chunks = new Map()
    this._writeQueue = Promise.resolve()
  }

  async init() {
    await fsp.mkdir(this.chunksDir, { recursive: true })
    const raw = await readJsonFile(this.stateFile)
    if (raw === null) {
      this.state = emptyState()
      await this.persistState()
    } else {
      const normalized = normalizeLoadedState(raw)
      if (normalized === null) throw new Error('知识库存储文件格式无效，已保留原文件；请检查 state.json')
      this.state = normalized
    }
    let changed = false
    // An in-flight import cannot survive a restart. Never leave the UI waiting
    // forever on a document that has no worker behind it.
    for (const library of this.state.libraries) {
      for (const doc of library.docs) {
        if (doc.status === 'processing') {
          doc.status = 'error'
          doc.stage = '处理失败（已中断）'
          doc.error = '上次文档处理在 DSH 重启或插件重载时被中断，请删除该文档后重新添加。'
          changed = true
        }
      }
    }
    if (changed) await this.persistState()
  }

  async persistState() {
    const run = this._writeQueue.then(() => atomicWriteJson(this.stateFile, this.state))
    this._writeQueue = run.catch(() => {})
    return await run
  }

  async flush() {
    await this._writeQueue
  }

  listLibraries() {
    return this.state.libraries
  }

  getLibrary(id) {
    return this.state.libraries.find((library) => library.id === id)
  }

  getLibraryByName(name, exceptId = undefined) {
    const folded = String(name).trim().toLocaleLowerCase()
    return this.state.libraries.find((library) => library.id !== exceptId
      && String(library.name).trim().toLocaleLowerCase() === folded)
  }

  async createLibrary(library) {
    this.state.libraries.push(library)
    await this.persistState()
    return library
  }

  chunksFile(libraryId) {
    return path.join(this.chunksDir, `${safeFileNamePart(libraryId)}.json`)
  }

  getChunks(libraryId) {
    if (this.chunks.has(libraryId)) return this.chunks.get(libraryId)
    return null
  }

  async loadChunks(libraryId) {
    const cached = this.chunks.get(libraryId)
    if (cached !== undefined) return cached
    const raw = await readJsonFile(this.chunksFile(libraryId))
    const value = isRecord(raw) ? raw : {}
    this.chunks.set(libraryId, value)
    return value
  }

  async saveChunks(libraryId, chunksByDocument) {
    this.chunks.set(libraryId, chunksByDocument)
    const file = this.chunksFile(libraryId)
    const run = this._writeQueue.then(() => atomicWriteJson(file, chunksByDocument))
    this._writeQueue = run.catch(() => {})
    await run
  }

  async removeChunks(libraryId) {
    this.chunks.delete(libraryId)
    const file = this.chunksFile(libraryId)
    const run = this._writeQueue.then(() => fsp.rm(file, { force: true }))
    this._writeQueue = run.catch(() => {})
    await run
  }

  session(sessionId) {
    let session = Object.prototype.hasOwnProperty.call(this.state.sessions, sessionId)
      ? this.state.sessions[sessionId]
      : undefined
    if (!isRecord(session)) {
      session = {
        sessionId,
        defaultIds: [],
        pendingIds: null,
        updatedAt: nowMs(),
        lastApplied: null,
      }
      // Define an own data property even for names such as "__proto__";
      // remote input must never reach the prototype of the sessions map.
      Object.defineProperty(this.state.sessions, sessionId, {
        value: session,
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    if (!Array.isArray(session.defaultIds)) session.defaultIds = []
    if (session.pendingIds !== null && !Array.isArray(session.pendingIds)) session.pendingIds = null
    if (!Number.isFinite(session.updatedAt)) session.updatedAt = nowMs()
    if (session.lastApplied === undefined) session.lastApplied = null
    return session
  }

  validIds(ids) {
    const valid = new Set(this.state.libraries.map((library) => library.id))
    return uniqueStrings(ids).filter((id) => valid.has(id))
  }

  async setSessionDefault(sessionId, ids) {
    const session = this.session(sessionId)
    session.defaultIds = this.validIds(ids)
    session.updatedAt = nowMs()
    await this.persistState()
    return session
  }

  async setSessionPending(sessionId, ids) {
    const session = this.session(sessionId)
    session.pendingIds = ids === null ? null : this.validIds(ids)
    session.updatedAt = nowMs()
    await this.persistState()
    return session
  }

  /**
   * Take the selection for one newly claimed user message. A temporary choice
   * is consumed atomically here; the conversation default remains untouched.
   */
  takeSessionSelection(sessionId) {
    const session = this.session(sessionId)
    const temporary = session.pendingIds !== null
    const ids = temporary ? session.pendingIds.slice() : session.defaultIds.slice()
    if (temporary) {
      session.pendingIds = null
      session.updatedAt = nowMs()
    }
    return { ids: this.validIds(ids), mode: temporary ? 'temporary' : 'default', temporary }
  }

  async recordApplied(sessionId, info) {
    const session = this.session(sessionId)
    session.lastApplied = info
    await this.persistState()
    return session
  }

  async deleteLibrary(id) {
    const index = this.state.libraries.findIndex((library) => library.id === id)
    if (index < 0) return false
    this.state.libraries.splice(index, 1)
    for (const session of Object.values(this.state.sessions)) {
      if (!isRecord(session)) continue
      if (Array.isArray(session.defaultIds)) session.defaultIds = session.defaultIds.filter((x) => x !== id)
      if (Array.isArray(session.pendingIds)) {
        const wasExplicitEmpty = session.pendingIds.length === 0
        const filtered = session.pendingIds.filter((x) => x !== id)
        session.pendingIds = wasExplicitEmpty ? [] : (filtered.length > 0 ? filtered : null)
      }
    }
    await this.persistState()
    await this.removeChunks(id)
    return true
  }

  newSessionId() {
    return newId('kbs')
  }
}
