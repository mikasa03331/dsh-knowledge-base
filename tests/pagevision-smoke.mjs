import assert from 'node:assert/strict'
import {
  buildPageVisionPrompt,
  chunkVisionPages,
  cleanPageVisionMarkdown,
} from '../src/pagevision.js'

assert.match(buildPageVisionPrompt(8), /第 8 页/)
assert.match(buildPageVisionPrompt(8), /LaTeX/)
assert.match(buildPageVisionPrompt(8), /导航按钮/)

assert.equal(cleanPageVisionMarkdown('```markdown\n# 标题\n\n$$a+b$$\n```'), '# 标题\n\n$$a+b$$')
assert.equal(cleanPageVisionMarkdown('  hello  '), 'hello')

const pages = [
  { number: 1, markdown: '# 一\n\n' + '甲'.repeat(500) },
  { number: 2, markdown: '# 二\n\n' + '乙'.repeat(500) },
  { number: 3, markdown: '# 三\n\n' + '丙'.repeat(500) },
]
const chunks = chunkVisionPages(pages, { target: 1400 })
assert.equal(chunks.length, 2)
assert.match(chunks[0], /^<!-- 第 1 页 -->/)
assert.ok(chunks[0].includes('<!-- 第 2 页 -->'))
assert.ok(chunks[1].includes('<!-- 第 3 页 -->'))
assert.ok(chunks.every((chunk) => chunk.length <= 1400))
// A single oversized page is kept intact rather than splitting its $$ block.
const long = chunkVisionPages([{ number: 7, markdown: '$$' + 'x'.repeat(3000) + '$$' }], { target: 1400 })
assert.equal(long.length, 1)
assert.ok(long[0].startsWith('<!-- 第 7 页 -->'))

console.log('PAGEVISION SMOKE OK')
