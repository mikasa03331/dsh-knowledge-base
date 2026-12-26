import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { normalizeText } from './util.js'

function profileDirectory() {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR
  if (process.env.DSH_HOME) return path.join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop')
  throw new Error('无法确定 DSH profile 目录，不能加载文档解析依赖')
}

function profileRequire() {
  return createRequire(path.join(profileDirectory(), 'package.json'))
}

const installedRequire = createRequire(import.meta.url)

function resolveDependency(id) {
  try {
    return installedRequire.resolve(id)
  } catch {
    return profileRequire().resolve(id)
  }
}

function requireDependency(id) {
  try {
    return installedRequire(id)
  } catch {
    return profileRequire()(id)
  }
}

/** Read a ZIP archive through its central directory without extracting to disk. */
export function readZipEntries(input, { maxEntries = 5000, maxEntryBytes = 64 * 1024 * 1024 } = {}) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
  let eocd = -1
  const lower = Math.max(0, buffer.length - 22 - 0xffff)
  for (let at = buffer.length - 22; at >= lower; at -= 1) {
    if (buffer.readUInt32LE(at) === 0x06054b50) {
      eocd = at
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件（找不到中央目录）')
  const entryCount = buffer.readUInt16LE(eocd + 10)
  const cdSize = buffer.readUInt32LE(eocd + 12)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 文档')
  }
  if (entryCount > maxEntries) throw new Error(`ZIP 条目过多（${entryCount}）`)
  if (cdOffset + cdSize > buffer.length) throw new Error('ZIP 中央目录越界')

  const entries = new Map()
  let at = cdOffset
  for (let index = 0; index < entryCount; index += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('ZIP 中央目录损坏')
    const flags = buffer.readUInt16LE(at + 8)
    const method = buffer.readUInt16LE(at + 10)
    const compressedSize = buffer.readUInt32LE(at + 20)
    const uncompressedSize = buffer.readUInt32LE(at + 24)
    const nameLength = buffer.readUInt16LE(at + 28)
    const extraLength = buffer.readUInt16LE(at + 30)
    const commentLength = buffer.readUInt16LE(at + 32)
    const localOffset = buffer.readUInt32LE(at + 42)
    const nameBytes = buffer.subarray(at + 46, at + 46 + nameLength)
    const name = new TextDecoder(flags & 0x800 ? 'utf-8' : 'utf-8').decode(nameBytes).replace(/\\/g, '/')
    at += 46 + nameLength + extraLength + commentLength
    if (flags & 0x1) throw new Error(`ZIP 条目已加密：${name}`)
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 文档条目')
    }
    if (uncompressedSize > maxEntryBytes) throw new Error(`ZIP 条目过大：${name}`)
    if (name.endsWith('/')) continue
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`ZIP 条目头损坏：${name}`)
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.length) throw new Error(`ZIP 条目数据越界：${name}`)
    const compressed = buffer.subarray(dataStart, dataEnd)
    let data
    if (method === 0) data = Buffer.from(compressed)
    else if (method === 8) data = inflateRawSync(compressed)
    else throw new Error(`暂不支持 ZIP 压缩方法 ${method}：${name}`)
    if (data.length > maxEntryBytes) throw new Error(`ZIP 条目解压后过大：${name}`)
    entries.set(name, data)
  }
  return entries
}

function decodeXmlEntities(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function fallbackDocxText(buffer) {
  const entries = readZipEntries(buffer)
  const documentXml = entries.get('word/document.xml')
  if (!documentXml) throw new Error('DOCX 中缺少 word/document.xml')
  const xml = documentXml.toString('utf8')
  const paragraphs = xml.split(/<\/w:p>/i).map((part) => {
    let text = part
      .replace(/<w:tab\s*\/>/gi, '\t')
      .replace(/<w:br\s*\/>/gi, '\n')
      .replace(/<[^>]+>/g, '')
    text = decodeXmlEntities(text)
    return text.replace(/[ \t]+\n/g, '\n').trim()
  }).filter(Boolean)
  return paragraphs.join('\n')
}

export async function extractDocxText(buffer) {
  try {
    const resolved = profileRequire().resolve('mammoth')
    const mod = await import(pathToFileURL(resolved).href)
    const mammoth = mod.default && mod.extractRawText === undefined ? mod.default : mod
    const result = await mammoth.extractRawText({ buffer: Buffer.from(buffer) })
    const text = normalizeText(result.value)
    if (text) return text
  } catch {
    // Fall through to the dependency-free OOXML text reader below.
  }
  const text = normalizeText(fallbackDocxText(buffer))
  if (!text) throw new Error('DOCX 中没有可提取的文本')
  return text
}

/** Return embedded raster images from a DOCX, if present. */
export function extractDocxImages(input, { maxImages = 8, maxImageBytes = 5 * 1024 * 1024 } = {}) {
  const out = []
  try {
    const entries = readZipEntries(input, { maxEntryBytes: 80 * 1024 * 1024 })
    for (const [name, data] of entries) {
      if (!name.toLowerCase().startsWith('word/media/')) continue
      if (data.length === 0 || data.length > maxImageBytes) continue
      const mediaType = sniffMediaType(data)
      if (!mediaType) continue
      out.push({ name: path.posix.basename(name), data, mediaType })
      if (out.length >= maxImages) break
    }
  } catch {
    return []
  }
  return out
}

let pdfModulePromise
async function loadPdfJs() {
  if (!pdfModulePromise) {
    pdfModulePromise = (async () => {
      const packageRoot = path.dirname(resolveDependency('pdfjs-dist/package.json'))
      const entry = path.join(packageRoot, 'legacy', 'build', 'pdf.mjs')
      const pdfjs = await import(pathToFileURL(entry).href)
      return { pdfjs, packageRoot }
    })()
  }
  return await pdfModulePromise
}

function normalizePdfOperators(text) {
  // MathType/Equation Editor PDFs often use private-use Symbol-font codes
  // for the delta/nabla operators. Decode the two seen in real course PDFs
  // instead of returning unreadable replacement glyphs.
  return text.replace(/\uF044/g, 'Δ').replace(/\uF0D1/g, '∇')
}

async function readPdfPageText(page) {
  const content = await page.getTextContent()
  const lines = []
  let line = ''
  for (const item of content.items) {
    if (!item || typeof item !== 'object' || !('str' in item)) continue
    line += item.str
    if (item.hasEOL) {
      lines.push(line)
      line = ''
    }
  }
  if (line) lines.push(line)
  return lines.join('\n')
}

export async function extractPdfText(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input)
  let loaded
  try {
    loaded = await loadPdfJs()
  } catch (error) {
    throw new Error(`无法加载 PDF 解析依赖：${error instanceof Error ? error.message : String(error)}`)
  }
  const { pdfjs, packageRoot } = loaded
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${path.join(packageRoot, 'cmaps')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${path.join(packageRoot, 'standard_fonts')}/`,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  })
  try {
    const document = await loadingTask.promise
    const pages = []
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number)
      pages.push(await readPdfPageText(page))
      page.cleanup?.()
    }
    const text = normalizePdfOperators(normalizeText(pages.join('\n\n')))
    if (!text) throw new Error('PDF 没有可提取的文本层（可能是扫描件；可改用 MinerU 解析器）')
    return text
  } catch (error) {
    if (error instanceof Error && error.message.includes('没有可提取的文本层')) throw error
    throw new Error(`PDF 文本提取失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    try { await loadingTask.destroy() } catch {}
  }
}

function hashImageData(width, height, data) {
  const hash = createHash('sha256')
  hash.update(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
  hash.update(`${width}x${height}`)
  return hash.digest('hex')
}

function analyzeImageForHybrid(image) {
  if (!image || image.kind !== 3 || !image.data) return null
  const { width, height, data } = image
  if (!(width >= 80 && height >= 24 && width * height >= 6000)) return null
  let transparent = 0
  let opaque = 0
  let lumaSum = 0
  const step = Math.max(1, Math.floor((width * height) / 20000))
  let total = 0
  for (let index = 0; index < width * height; index += step) {
    total += 1
    const alpha = data[index * 4 + 3]
    if (alpha < 32) transparent += 1
    else if (alpha > 128) {
      opaque += 1
      lumaSum += 0.299 * data[index * 4] + 0.587 * data[index * 4 + 1] + 0.114 * data[index * 4 + 2]
    }
  }
  if (total === 0 || transparent / total < 0.5 || opaque / total > 0.35 || opaque / total < 0.005) return null
  const meanLuma = opaque > 0 ? lumaSum / opaque : 255
  return {
    hash: hashImageData(width, height, data),
    width,
    height,
    data,
    background: meanLuma >= 150 ? 'dark' : 'light',
  }
}

function looksLikeSkippedImage(text) {
  const value = text.trim()
  if (!value) return true
  return value.length <= 32 && /^(?:skip|\[?无内容\]?|【无内容】|无文字内容|没有可检索内容|空白)$/i.test(value)
}

function loadNapiCanvas() {
  const mod = requireDependency('@napi-rs/canvas')
  if (!mod || typeof mod.createCanvas !== 'function' || typeof mod.ImageData !== 'function') {
    throw new Error('无法加载 PDF 图片渲染依赖 @napi-rs/canvas')
  }
  return mod
}

/**
 * Composite a transparent PDF image on a readable background and encode it
 * as a moderate-size JPEG for the vision model. Returns null for images that
 * are too large to process safely.
 */
export function preparePdfImageForVision(candidate) {
  const { width, height, data, background } = candidate
  if (!(width > 0 && height > 0) || !data || data.length < width * height * 4) return null
  const { createCanvas, ImageData } = loadNapiCanvas()
  const bg = background === 'dark' ? [17, 24, 39] : [255, 255, 255]
  const composed = new Uint8ClampedArray(width * height * 4)
  for (let index = 0; index < width * height; index += 1) {
    const source = index * 4
    const alpha = data[source + 3] / 255
    const inverse = 1 - alpha
    composed[source] = Math.round(data[source] * alpha + bg[0] * inverse)
    composed[source + 1] = Math.round(data[source + 1] * alpha + bg[1] * inverse)
    composed[source + 2] = Math.round(data[source + 2] * alpha + bg[2] * inverse)
    composed[source + 3] = 255
  }
  const maxSide = 2400
  const scale = Math.min(1, maxSide / Math.max(width, height))
  const targetWidth = Math.max(1, Math.round(width * scale))
  const targetHeight = Math.max(1, Math.round(height * scale))
  const source = createCanvas(width, height)
  source.getContext('2d').putImageData(new ImageData(composed, width, height), 0, 0)
  if (scale === 1) return source.toBuffer('image/jpeg', 84)
  const target = createCanvas(targetWidth, targetHeight)
  target.getContext('2d').drawImage(source, 0, 0, targetWidth, targetHeight)
  return target.toBuffer('image/jpeg', 84)
}

/**
 * Hybrid PDF extraction: clean text layer plus vision-model transcription of
 * embedded formula/diagram images. Images are deduplicated by pixel content;
 * repeated decorative images are described once (usually SKIP) and reused.
 */
export async function extractPdfHybrid(input, { describe, signal, onProgress, maxImages = 240, concurrency = 3 } = {}) {
  if (typeof describe !== 'function') throw new Error('混合模式缺少视觉模型')
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input)
  let loaded
  try {
    loaded = await loadPdfJs()
  } catch (error) {
    throw new Error(`无法加载 PDF 解析依赖：${error instanceof Error ? error.message : String(error)}`)
  }
  const { pdfjs, packageRoot } = loaded
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${path.join(packageRoot, 'cmaps')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${path.join(packageRoot, 'standard_fonts')}/`,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  })
  try {
    const document = await loadingTask.promise
    const pages = []
    const candidates = new Map()
    let truncated = false
    for (let number = 1; number <= document.numPages; number += 1) {
      signal?.throwIfAborted?.()
      const page = await document.getPage(number)
      const text = await readPdfPageText(page)
      const imageHashes = []
      try {
        const ops = await page.getOperatorList()
        for (let index = 0; index < ops.fnArray.length; index += 1) {
          if (ops.fnArray[index] !== pdfjs.OPS.paintImageXObject) continue
          const name = ops.argsArray[index][0]
          if (typeof name !== 'string') continue
          const store = name.startsWith('g_') ? page.commonObjs : page.objs
          const image = await new Promise((resolve) => {
            let settled = false
            const timer = setTimeout(() => { if (!settled) resolve(null) }, 5000)
            try {
              store.get(name, (value) => { settled = true; clearTimeout(timer); resolve(value) })
            } catch {
              clearTimeout(timer)
              resolve(null)
            }
          })
          const candidate = analyzeImageForHybrid(image)
          if (!candidate) continue
          imageHashes.push(candidate.hash)
          if (!candidates.has(candidate.hash)) {
            if (candidates.size < maxImages) candidates.set(candidate.hash, { ...candidate, page: number, name })
            else truncated = true
          }
        }
      } catch (error) {
        if (signal?.aborted) throw error
      }
      pages.push({ number, text, imageHashes })
      page.cleanup?.()
    }
    const queue = [...candidates.values()]
    const results = new Map()
    let cursor = 0
    let completed = 0
    let failed = 0
    let lastProgressAt = 0
    const notify = (done, total) => {
      const now = Date.now()
      if (done === total || now - lastProgressAt >= 1000) {
        lastProgressAt = now
        onProgress?.(done, total)
      }
    }
    async function worker() {
      for (;;) {
        if (signal?.aborted) return
        const index = cursor
        cursor += 1
        if (index >= queue.length) return
        const candidate = queue[index]
        let result
        try {
          const value = await describe(candidate)
          const text = normalizeText(value || '')
          result = looksLikeSkippedImage(text) ? { skip: true } : { text }
        } catch (error) {
          if (signal?.aborted) return
          result = { error: error instanceof Error ? error.message : String(error) }
          failed += 1
        }
        results.set(candidate.hash, result)
        completed += 1
        notify(completed, queue.length)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()))
    signal?.throwIfAborted?.()
    const used = new Set()
    const blocks = []
    let usedImages = 0
    for (const page of pages) {
      const additions = []
      for (const hash of page.imageHashes) {
        if (used.has(hash)) continue
        const result = results.get(hash)
        if (!result || result.skip || result.error) continue
        used.add(hash)
        usedImages += 1
        additions.push(`【第 ${page.number} 页 · 图片公式/图示补充】\n${result.text}`)
      }
      if (additions.length > 0) {
        blocks.push((page.text ? `${page.text}\n\n` : '') + additions.join('\n\n'))
      } else {
        blocks.push(page.text)
      }
    }
    if (truncated) blocks.push(`【混合模式提示】图片较多，本次只识别了前 ${maxImages} 张唯一的候选图片，其余图片未补充。`)
    if (failed > 0) blocks.push(`【混合模式提示】有 ${failed} 张图片未成功识别；相应内容未加入知识库，请以文字层和原 PDF 为准。`)
    const raw = normalizePdfOperators(normalizeText(blocks.join('\n\n')))
    if (!raw) throw new Error('PDF 没有可提取的文字层（混合模式需要文字层；扫描件请改用 MinerU 解析器）')
    const described = completed - failed
    const skipped = described - usedImages
    return {
      text: usedImages > 0
        ? `【混合模式】正文来自 PDF 文字层；标注为“图片公式/图示补充”的段落由视觉模型转写。\n\n${raw}`
        : raw,
      imageCandidates: queue.length,
      imagesDescribed: described,
      imagesUsed: usedImages,
      imagesSkipped: skipped,
      imagesFailed: failed,
      truncated,
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('没有可提取的文字层')) throw error
    throw new Error(`混合模式 PDF 解析失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    try { await loadingTask.destroy() } catch {}
  }
}

export function sniffMediaType(buffer) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (b.length >= 6 && b.toString('ascii', 0, 4) === 'GIF8') return 'image/gif'
  return null
}

export function classifyFile(name, mime = '') {
  const ext = path.extname(String(name ?? '')).toLowerCase()
  if (ext === '.md' || ext === '.markdown') return { kind: 'text', ext: '.md' }
  if (ext === '.txt') return { kind: 'text', ext: '.txt' }
  if (ext === '.pdf') return { kind: 'pdf', ext }
  if (ext === '.docx') return { kind: 'docx', ext }
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) return { kind: 'image', ext }
  if (ext === '.doc') throw new Error('不支持旧版 .doc，请另存为 .docx 后重试')
  const lowerMime = String(mime ?? '').toLowerCase()
  if (lowerMime.startsWith('image/')) return { kind: 'image', ext }
  if (lowerMime === 'application/pdf') return { kind: 'pdf', ext: '.pdf' }
  throw new Error('不支持的文件类型；支持 md、txt、pdf、docx，以及在配置视觉模型后的常见图片格式')
}

export const ACCEPTED_EXTENSIONS = ['.md', '.markdown', '.txt', '.pdf', '.docx', '.png', '.jpg', '.jpeg', '.webp', '.gif']
