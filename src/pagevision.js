import { execFile } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { briefError, normalizeText } from './util.js'

const execFileAsync = promisify(execFile)
const workerPath = fileURLToPath(new URL('./pagevision-worker.mjs', import.meta.url))

function resolveProfileDir(profileDir) {
  if (profileDir) return profileDir
  if (process.env.DSH_KB_PROFILE_DIR) return process.env.DSH_KB_PROFILE_DIR
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR
  if (process.env.DSH_HOME) return path.join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop')
  throw new Error('无法确定 DSH profile 目录，不能加载本页渲染器')
}

/**
 * Render one PDF page to a PNG with the plugin's bounded PDF.js worker.
 * This worker is adapted from dsh-pdf-mineru's local page renderer, with
 * larger per-image canvas limits so image-heavy slide pages render.
 */
export async function renderPdfPage({ pdfPath, outputPath, pageNumber, maxFileBytes, signal, profileDir, timeoutMs = 120000 }) {
  const profile = resolveProfileDir(profileDir)
  const env = { ...process.env, DSH_KB_PROFILE_DIR: profile, DSH_PROFILE_DIR: profile }
  env.ELECTRON_RUN_AS_NODE = '1'
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [workerPath, pdfPath, outputPath, String(pageNumber), String(maxFileBytes)],
      { encoding: 'utf8', env, signal, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    )
    let parsed
    try { parsed = JSON.parse(stdout.trim()) } catch { throw new Error('页面渲染器返回了无法解析的结果') }
    const pageCount = Number(parsed && parsed.page_count)
    if (!Number.isInteger(pageCount) || pageCount < 1) throw new Error('页面渲染器没有返回有效页数')
    return { pageCount }
  } catch (error) {
    if (signal?.aborted) throw error
    const exit = error && typeof error === 'object' ? error.code : undefined
    if (exit === 22) throw new Error(`第 ${pageNumber} 页包含过大的嵌入图片，PDF.js 无法渲染`)
    throw new Error(`渲染第 ${pageNumber} 页失败：${briefError(error, 300)}`)
  }
}

export const PAGE_VISION_SYSTEM = '你是课件转写助手。只输出这一页的 Markdown 内容；忠实于图片，不添加图片中没有的内容。'

const COMMON_TERMS = '信号与系统、连续系统、离散系统、微分方程、差分方程、冲激响应、阶跃响应、卷积积分、卷积和、齐次解、特解、特征根、单位序列响应'

export function buildPageVisionPrompt(pageNumber) {
  return [
    `下面是一页中文《信号与系统》课件（第 ${pageNumber} 页）的整页图片。请把这一页忠实转写为 Markdown，供知识库检索。`,
    '',
    '要求：',
    '1. 只输出这一页的内容，不要解释、总结或添加开场白；不要使用代码围栏。',
    '2. 标题、小标题、列表、表格和段落按页面层级保留；标题用 #、##、###。',
    '3. 数学公式必须完整保留，使用 LaTeX：行内用 $...$，独立公式用 $$...$$（多行用 aligned 或 cases）。',
    '4. 图表用 [图：...] 描述：包括坐标轴、曲线/杆状图、箭头、关键数值和文字标签。',
    '5. 忽略 PPT 上的导航按钮、翻页图标、工具栏、装饰性 logo 等非教学内容；页脚页码要保留，例如「第 N 页」。',
    '6. 看不清或无法确认的符号不要猜；不要编造页面中没有的内容。',
    `课程常用术语（仅用于辨认，不要凭它补写页面没有的内容）：${COMMON_TERMS}。`,
  ].join('\n')
}

export function cleanPageVisionMarkdown(value) {
  let text = normalizeText(value)
  // Some models wrap the answer in a single fenced block despite the prompt.
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:markdown|md)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
  }
  return text
}

/**
 * Group whole-page Markdown blocks into page-aligned chunks. This keeps every
 * page (and its formulas) intact instead of cutting through a $$ block.
 */
export function chunkVisionPages(pages, { target = 1400 } = {}) {
  const chunks = []
  let current = ''
  for (const page of pages) {
    if (!page || typeof page.markdown !== 'string' || !page.markdown) continue
    const block = `<!-- 第 ${page.number} 页 -->\n${page.markdown.trim()}`
    if (current && current.length + block.length + 2 > target) {
      chunks.push(current)
      current = ''
    }
    current += (current ? '\n\n' : '') + block
  }
  if (current) chunks.push(current)
  return chunks
}

/**
 * Render and transcribe every page of a PDF. Per-page failures are retried;
 * a page that still fails is recorded and the remaining pages still complete.
 */
export async function extractPdfPageVision(buffer, {
  describe, onProgress, signal, profileDir, maxFileBytes = 128 * 1024 * 1024, concurrency = 3, retries = 1,
}) {
  if (typeof describe !== 'function') throw new Error('整页视觉模式缺少视觉模型')
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-kb-pagevision-'))
  const pdfPath = path.join(tempDir, 'source.pdf')
  await fsp.writeFile(pdfPath, buffer)
  try {
    const work = async (pageNumber) => {
      let lastError = null
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        signal?.throwIfAborted?.()
        const pngPath = path.join(tempDir, `page-${pageNumber}-${attempt}.png`)
        try {
          await fsp.rm(pngPath, { force: true })
          const info = await renderPdfPage({
            pdfPath, outputPath: pngPath, pageNumber, maxFileBytes, signal, profileDir,
          })
          const png = await fsp.readFile(pngPath)
          const markdown = cleanPageVisionMarkdown(await describe(png, pageNumber, info.pageCount))
          if (!markdown) throw new Error('视觉模型没有返回本页内容')
          return { number: pageNumber, markdown, pageCount: info.pageCount }
        } catch (error) {
          if (signal?.aborted) throw error
          lastError = error
          await fsp.rm(pngPath, { force: true }).catch(() => {})
        }
      }
      return { number: pageNumber, error: briefError(lastError, 400) }
    }

    const first = await work(1)
    const pageCount = first.pageCount
    if (!pageCount) throw new Error(first.error || '无法取得 PDF 页数')
    const pageMap = new Map([[1, first]])
    let next = 2
    let done = 1
    onProgress?.(done, pageCount)
    const workers = Array.from({ length: Math.min(concurrency, Math.max(0, pageCount - 1)) }, async () => {
      for (;;) {
        if (signal?.aborted) return
        const pageNumber = next
        next += 1
        if (pageNumber > pageCount) return
        const result = await work(pageNumber)
        pageMap.set(pageNumber, result)
        done += 1
        onProgress?.(done, pageCount)
      }
    })
    await Promise.all(workers)
    signal?.throwIfAborted?.()
    const pages = [...pageMap.values()].sort((a, b) => a.number - b.number)
    const failedPages = pages.filter((page) => page.error).map((page) => page.number)
    const failedDetails = pages.filter((page) => page.error).map((page) => ({ page: page.number, error: page.error }))
    const goodPages = pages.filter((page) => !page.error && page.markdown)
    const raw = goodPages.map((page) => `<!-- 第 ${page.number} 页 -->\n${page.markdown.trim()}`).join('\n\n')
    const text = failedPages.length > 0
      ? `${raw}\n\n【整页视觉提示】第 ${failedPages.join('、')} 页未能转写；请对照原 PDF 查看。`
      : raw
    if (!text || goodPages.length === 0) throw new Error('整页视觉没有转写出任何页面')
    const chunks = chunkVisionPages(goodPages)
    if (failedPages.length > 0) chunks.push(`【整页视觉提示】第 ${failedPages.join('、')} 页未能转写；请对照原 PDF 查看。`)
    return { text, pages: goodPages, pageCount, failedPages, failedDetails, chunks }
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}
