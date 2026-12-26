import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { extractDocxImages, extractDocxText, extractPdfText, sniffMediaType } from '../src/extract.js'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const docx = await readFile(path.join(dir, 'mars-handbook.docx'))
const pdf = await readFile(path.join(dir, 'neptune.pdf'))
const image = await readFile(path.join(dir, 'vision-code.png'))
const docxText = await extractDocxText(docx)
console.log('docx:', JSON.stringify(docxText))
const images = extractDocxImages(docx)
console.log('docx images:', images.length, images[0]?.mediaType, images[0]?.data?.length)
const pdfText = await extractPdfText(pdf)
console.log('pdf:', JSON.stringify(pdfText))
console.log('image sniff:', sniffMediaType(image))
if (!docxText.includes('红杉-88-星河')) throw new Error('DOCX text missing')
if (images.length !== 1) throw new Error('DOCX image missing')
if (!pdfText.includes('Pearl-63-Comet')) throw new Error('PDF text missing')
console.log('EXTRACT SMOKE OK')
