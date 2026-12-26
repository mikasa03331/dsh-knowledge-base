import { randomBytes } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'

export function nowMs() {
  return Date.now()
}

export function newId(prefix) {
  return `${prefix}_${randomBytes(8).toString('hex')}`
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function clipText(value, max = 300) {
  const s = typeof value === 'string' ? value : String(value ?? '')
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s
}

export function errorMessage(error) {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error)
}

/** A short single-line description that is safe to persist as an error message. */
export function briefError(error, max = 700) {
  return clipText(errorMessage(error).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim(), max)
}

export function normalizeName(value, max = 120) {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!name) throw new Error('名称不能为空')
  return name.slice(0, max)
}

export function cleanDocumentName(value) {
  const base = path.win32.basename(String(value ?? '').replace(/\//g, '\\'))
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) throw new Error('文件名不能为空')
  return cleaned.slice(0, 240)
}

export function normalizedBaseURL(value) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/\/+$/u, '')
}

export function normalizeText(value) {
  return String(value ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim()
}

export function uniqueStrings(values) {
  if (!Array.isArray(values)) return []
  const out = []
  const seen = new Set()
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0 || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

export function decodeBase64Data(input) {
  if (typeof input !== 'string') throw new Error('文件内容缺失')
  let text = input.trim()
  if (text.startsWith('data:')) {
    const comma = text.indexOf(',')
    if (comma >= 0) text = text.slice(comma + 1)
  }
  text = text.replace(/\s+/g, '')
  if (!text) throw new Error('文件内容为空')
  const buffer = Buffer.from(text, 'base64')
  if (buffer.length === 0) throw new Error('文件内容为空')
  return buffer
}

export async function readJsonFile(file) {
  try {
    const raw = await fsp.readFile(file, 'utf8')
    return JSON.parse(raw)
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

export async function atomicWriteJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const json = JSON.stringify(value)
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await fsp.writeFile(temp, json, 'utf8')
  try {
    await fsp.rename(temp, file)
  } catch (error) {
    // Some Windows antivirus/indexer combinations briefly hold the old file.
    // Fall back to a direct write and remove only our own temp file.
    try {
      await fsp.writeFile(file, json, 'utf8')
    } finally {
      await fsp.rm(temp, { force: true }).catch(() => {})
    }
    if (error && error.code !== 'EPERM' && error.code !== 'EACCES' && error.code !== 'EBUSY') throw error
  }
}

export function maskSecrets(text, secrets) {
  let out = String(text ?? '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[REDACTED]')
  }
  return out
}

export function safeFileNamePart(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)
}
