import JSZip from 'jszip'

/**
 * P-042：docx 保真改写（OOXML 级）。
 *
 * 🔴 为什么不复用 docx 库：它是「生成库」，没有 load 重载 API；整份重建会丢样式/批注。
 *    这里直接解 zip → 只改目标 XML 节点 → 原样写回其余条目，做到保真。
 *
 *  guid 规则：
 *   - 段落 id = 出现序 `p0,p1…`（渲染顺序稳定）；
 *   - 图片 id = 其 `r:embed` 的 rId（如 `rId7`，来自 rels 且全局唯一），前端勾选删除就传它。
 *
 *  最小改动原则：正则只匹配 `<w:p…>…</w:p>`、`<w:t…>…</w:t>`、`<w:drawing>…</w:drawing>`，
 *  不重排属性、不美化 XML、不碰 sectPr/样式/批注节点 —— 这些都是保真的关键。
 */

const DOC_XML = 'word/document.xml'
const RELS_XML = 'word/_rels/document.xml.rels'
const CT_XML = '[Content_Types].xml'
const IMAGE_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'

export interface DocImage {
  id: string
  rId: string
  target: string
  ext: string
}
export interface DocParagraph {
  id: string
  text: string
  imageIds: string[]
}
export interface DocStructure {
  paragraphs: DocParagraph[]
  images: DocImage[]
}

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const encodeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** 从 buffer 解析出段落与图片（只读，不改动） */
export async function parseDocxStructure(buf: Buffer): Promise<DocStructure> {
  const zip = await JSZip.loadAsync(buf)
  const xml = await readZipText(zip, DOC_XML)
  const relsXml = await readZipText(zip, RELS_XML)

  const relMap = new Map<string, { target: string; ext: string }>()
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/>/g)) {
    const attrs = m[1]
    const id = attrOf(attrs, 'Id')
    const type = attrOf(attrs, 'Type')
    const target = attrOf(attrs, 'Target')
    if (id && type === IMAGE_REL_TYPE && target) {
      relMap.set(id, { target, ext: (target.split('.').pop() || 'png').toLowerCase() })
    }
  }

  const paragraphs: DocParagraph[] = []
  const imageIds: string[] = []
  let pIdx = 0
  const pRe = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g
  for (const pm of xml.matchAll(pRe)) {
    const block = pm[0]
    const texts = [...block.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((t) => decodeXml(t[1]))
    const rIds = [...block.matchAll(/<a:blip\b[^>]*\br:embed="([^"]+)"/g)].map((b) => b[1])
    for (const r of rIds) if (!imageIds.includes(r)) imageIds.push(r)
    paragraphs.push({ id: `p${pIdx++}`, text: texts.join(''), imageIds: rIds })
  }

  const images: DocImage[] = imageIds.map((rId) => {
    const rel = relMap.get(rId)
    return { id: rId, rId, target: rel?.target || '', ext: rel?.ext || 'png' }
  })
  return { paragraphs, images }
}

export interface DocImageBytes {
  rId: string
  ext: string
  data: Buffer
}

/** rels 里的 Target 相对 word/document.xml；兼容 /word/…、word/…、media/…、../media/… */
function resolveDocxImagePath(target: string): string {
  let p = String(target || '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (p.startsWith('../')) p = p.replace(/^(\.\.\/)+/, '')
  if (p.startsWith('word/')) return p
  if (p.startsWith('media/')) return `word/${p}`
  return `word/${p}`
}

/**
 * P-067：按文档出现序取出 docx 内嵌图片原始 bytes（只读）。
 * 与 `parseDocxStructure` 共用同一份 rels 映射，图片 id/顺序完全一致；
 * 只做 zip 读取，不用 LibreOffice 渲染整页（生产 soffice 红线）。
 */
export async function extractDocxImageBytes(buf: Buffer, maxImages = 30): Promise<DocImageBytes[]> {
  const struct = await parseDocxStructure(buf)
  const zip = await JSZip.loadAsync(buf)
  const out: DocImageBytes[] = []
  for (const img of struct.images.slice(0, Math.max(0, Math.min(maxImages, 100)))) {
    const entry = zip.file(resolveDocxImagePath(img.target))
    if (!entry) continue
    const data = await entry.async('nodebuffer')
    if (data?.length) out.push({ rId: img.rId, ext: img.ext, data })
  }
  return out
}

export type DocEditOp =
  | { op: 'replace_text'; paragraph_id: string; text: string }
  | { op: 'add_text'; text: string }
  | { op: 'remove_image'; image_id: string }
  | { op: 'add_image'; key: string; data: Buffer; ext: string; width_px?: number; height_px?: number }

export interface DocEditResult {
  bytes: Buffer
  applied: number
  before: DocStructure
  after: DocStructure
}

/**
 * 保真改写。ops 顺序执行；每个 op 只动必要的 XML 片段。
 *
 * add_image 的 data 是新图 bytes、key 是 storage key（用于生成 media 文件名），
 * ext 为 png/jpg；图片插入为**新段落追加到 body 末尾**（思傅拍板：段落+图片分栏、
 * 粘贴插光标处；加图作为独立图段落，不打乱原有文字段落结构）。
 */
export async function editDocx(buf: Buffer, ops: DocEditOp[]): Promise<DocEditResult> {
  if (!ops.length) throw new Error('没有编辑操作')
  const before = await parseDocxStructure(buf)
  const zip = await JSZip.loadAsync(buf)
  let xml = await readZipText(zip, DOC_XML)
  let rels = await readZipText(zip, RELS_XML)
  let ct = await readZipText(zip, CT_XML)
  let applied = 0

  for (const o of ops) {
    if (o.op === 'replace_text') {
      const idx = Number(String(o.paragraph_id).replace(/^p/, ''))
      if (!Number.isInteger(idx) || idx < 0 || idx >= before.paragraphs.length) throw new Error(`段落不存在：${o.paragraph_id}`)
      xml = replaceParagraphText(xml, idx, o.text)
      applied++
    } else if (o.op === 'add_text') {
      xml = xml.replace('</w:body>', `<w:p><w:r><w:t xml:space="preserve">${encodeXml(o.text)}</w:t></w:r></w:p></w:body>`)
      applied++
    } else if (o.op === 'remove_image') {
      const img = before.images.find((x) => x.id === o.image_id)
      if (!img) throw new Error(`图片不存在：${o.image_id}`)
      xml = removeDrawingByRId(xml, img.rId)
      rels = removeRelById(rels, img.rId)
      const mediaName = `word/${img.target.replace(/^\/?word\//, '')}`
      zip.remove(mediaName)
      applied++
    } else if (o.op === 'add_image') {
      const ext = (o.ext || 'png').toLowerCase()
      if (!['png', 'jpg', 'jpeg'].includes(ext)) throw new Error(`不支持的图片格式：${ext}`)
      const rId = nextRId(rels)
      const mediaName = `word/media/${sanitizeKey(o.key)}.${ext === 'jpeg' ? 'jpg' : ext}`
      zip.file(mediaName, o.data)
      rels = rels.replace('</Relationships>', `<Relationship Id="${rId}" Type="${IMAGE_REL_TYPE}" Target="media/${mediaName.split('/').pop()}"/></Relationships>`)
      ct = ensureContentType(ct, ext)
      const wPx = Math.max(1, Math.min(1200, o.width_px || 400))
      const hPx = Math.max(1, Math.min(1200, o.height_px || 400))
      const cx = Math.round(wPx * 9525)
      const cy = Math.round(hPx * 9525)
      xml = xml.replace('</w:body>', `${drawingXml(rId, cx, cy)}</w:body>`)
      applied++
    }
  }

  zip.file(DOC_XML, xml)
  zip.file(RELS_XML, rels)
  zip.file(CT_XML, ct)
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  const after = await parseDocxStructure(bytes)
  return { bytes, applied, before, after }
}

async function readZipText(zip: JSZip, name: string): Promise<string> {
  const f = zip.file(name)
  if (!f) throw new Error(`docx 缺少 ${name}`)
  return f.async('string')
}
function attrOf(attrs: string, key: string): string {
  const m = attrs.match(new RegExp(`${key}="([^"]*)"`))
  return m ? m[1] : ''
}
function sanitizeKey(key: string): string {
  return (key || 'img').replace(/[^A-Za-z0-9_-]/g, '').slice(-40) || 'img'
}

/** 替换第 idx 个段落的所有 w:t：第一个承载新全文，其余清空（保留 run/样式节点） */
function replaceParagraphText(xml: string, idx: number, text: string): string {
  let seen = -1
  return xml.replace(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g, (block) => {
    seen++
    if (seen !== idx) return block
    let first = true
    return block.replace(/<w:t(\s[^>]*)?>[\s\S]*?<\/w:t>/g, (_m, attrs: string) => {
      const value = first ? encodeXml(text) : ''
      first = false
      return `<w:t${attrs || ''}>${value}</w:t>`
    })
  })
}

function removeDrawingByRId(xml: string, rId: string): string {
  const re = /<w:drawing>[\s\S]*?<\/w:drawing>/g
  return xml.replace(re, (block) => (block.includes(`r:embed="${rId}"`) ? '' : block))
}
function removeRelById(rels: string, rId: string): string {
  const re = new RegExp(`<Relationship\\b[^>]*Id="${rId}"[^>]*\\/>`)
  return rels.replace(re, '')
}
function nextRId(rels: string): string {
  const ids = [...rels.matchAll(/<Relationship\b[^>]*Id="rId(\d+)"[^>]*\/>/g)].map((m) => Number(m[1]))
  return `rId${(ids.length ? Math.max(...ids) : 0) + 1}`
}
function ensureContentType(ct: string, ext: string): string {
  const mime = ext === 'png' ? 'image/png' : 'image/jpeg'
  if (ct.includes(`Extension="${ext}"`)) return ct
  return ct.replace('</Types>', `<Default ContentType="${mime}" Extension="${ext}"/></Types>`)
}

/** 一段只含一张图的 w:p（追加到 body 末尾）；用 wp:inline + a:blip 引用 rId */
function drawingXml(rId: string, cx: number, cy: number): string {
  const id = Math.floor(Math.random() * 1e8)
  return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent t="0" r="0" b="0" l="0"/><wp:docPr id="${id}" name="编辑插入"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="编辑插入"/><pic:cNvPicPr><a:picLocks noChangeAspect="1"/></pic:cNvPicPr></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
}

export function stripNulForXml(s: string): string {
  return (s || '').replace(/\u0000/g, '')
}
