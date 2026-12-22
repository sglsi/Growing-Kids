import { PDFDocument } from 'pdf-lib'
import type { NormalizedImage } from './image-normalize'
import { A4_PT, PAGE_MARGIN } from './one-image-per-page'

/**
 * P-042：编辑既有 PDF —— 追加图片页 / 删除指定页。
 *
 * 刻意做成零 Nest 依赖的纯函数：pdf-lib 的 load→copy/remove→save 全仓此前零调用，
 * 单测可直接喂 bytes 验证「页数变化 + 顺序不变 + 原页内容保留」，不必起服务。
 *
 * 🔴 与 `buildOneImagePerPagePdf` 的关系：那里是 create 一份新 PDF；这里是 load 既有 PDF
 *    后**只把新图作为追加页画进去**，共用 A4/边距常量与图片嵌入逻辑，但绝不重排原页
 *    （保真是硬约束：编辑不能把人原来的页弄丢或改序）。
 */

/** 最多编辑后页数，超过拒绝（与 D-063 20 张上限同量级，防止超大 PDF 撑爆内存） */
export const MAX_EDIT_PAGES = 200

export interface PdfEditResult {
  bytes: Buffer
  beforePages: number
  afterPages: number
}

/** 把一张归一图作为新页画到「已 load 的 pdf」末尾；抽取以便 append/insert 共用 */
async function drawImagePage(pdf: PDFDocument, s: NormalizedImage): Promise<boolean> {
  let image: any
  try {
    try {
      image = s.isPng ? await pdf.embedPng(s.buffer) : await pdf.embedJpg(s.buffer)
    } catch {
      image = s.isPng ? await pdf.embedJpg(s.buffer) : await pdf.embedPng(s.buffer)
    }
  } catch (e) {
    console.error('[edit-pdf] 追加图解码失败，跳过', e)
    return false
  }
  const iw = image.width || s.width
  const ih = image.height || s.height
  if (!iw || !ih) return false
  const availW = A4_PT.width - PAGE_MARGIN * 2
  const availH = A4_PT.height - PAGE_MARGIN * 2
  const scale = Math.min(availW / iw, availH / ih)
  const w = iw * scale
  const h = ih * scale
  const page = pdf.addPage([A4_PT.width, A4_PT.height])
  page.drawImage(image, {
    x: (A4_PT.width - w) / 2,
    y: (A4_PT.height - h) / 2,
    width: w,
    height: h,
  })
  return true
}

/**
 * 追加图片到末尾。原页顺序与内容完全不动。
 */
export async function appendImagesToPdf(original: Buffer, images: NormalizedImage[]): Promise<PdfEditResult> {
  if (!images.length) throw new Error('没有可追加的图片')
  const pdf = await PDFDocument.load(original)
  const beforePages = pdf.getPageCount()
  let added = 0
  for (const s of images) if (await drawImagePage(pdf, s)) added++
  if (!added) throw new Error('所选图片无法解码')
  const afterPages = pdf.getPageCount()
  if (afterPages > MAX_EDIT_PAGES) throw new Error(`编辑后页数超过上限 ${MAX_EDIT_PAGES}`)
  return { bytes: Buffer.from(await pdf.save()), beforePages, afterPages }
}

/**
 * 删除指定页（0 基索引，去重 + 排序后从后往前删，避免索引前移）。
 * 🔴 至少保留 1 页：删空会让文件打不开。
 */
export async function removePdfPages(original: Buffer, pageIndexes: number[]): Promise<PdfEditResult> {
  const pdf = await PDFDocument.load(original)
  const beforePages = pdf.getPageCount()
  const unique = [...new Set(pageIndexes.map((n) => Math.floor(Number(n))))]
    .filter((n) => Number.isInteger(n) && n >= 0 && n < beforePages)
    .sort((a, b) => b - a)
  if (!unique.length) throw new Error('没有有效的待删页码')
  if (beforePages - unique.length < 1) throw new Error('至少保留 1 页')
  for (const idx of unique) pdf.removePage(idx)
  const afterPages = pdf.getPageCount()
  return { bytes: Buffer.from(await pdf.save()), beforePages, afterPages }
}

/**
 * D-301：按给定顺序重排页面 / 删页 / 插入新图页（一次成型）。
 *
 * items 顺序就是成品页序：
 *   · { page } = 原 PDF 的 0 基页码（每页最多出现一次，越界/重复直接拒绝）；
 *   · { image } = 已归一的新图（按 A4 一图一页版式追加到当前顺序位置）。
 * 用新 PDFDocument 逐项 copyPages / 画图，保证原页内容与顺序严格按 items；
 * 至少保留 1 页、总页数不超过 MAX_EDIT_PAGES；任何非法输入在保存前抛出（fail-closed）。
 */
export async function arrangePdfPages(
  original: Buffer,
  items: Array<{ page?: number; image?: NormalizedImage }>,
): Promise<PdfEditResult> {
  if (!items.length) throw new Error('请至少保留 1 页')
  if (items.length > MAX_EDIT_PAGES) throw new Error(`编辑后页数超过上限 ${MAX_EDIT_PAGES}`)
  const src = await PDFDocument.load(original)
  const beforePages = src.getPageCount()
  if (beforePages < 1) throw new Error('PDF 没有可编辑的页')
  const out = await PDFDocument.create()
  const seen = new Set<number>()
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it?.image) {
      const ok = await drawImagePage(out, it.image)
      if (!ok) throw new Error(`第 ${i + 1} 页图片无法解码`)
      continue
    }
    const p = Math.floor(Number(it?.page))
    if (!Number.isInteger(p) || p < 0 || p >= beforePages) throw new Error(`第 ${i + 1} 页的原页码无效`)
    if (seen.has(p)) throw new Error(`第 ${i + 1} 页的原页重复`)
    seen.add(p)
    const [copied] = await out.copyPages(src, [p])
    out.addPage(copied)
  }
  const afterPages = out.getPageCount()
  if (afterPages < 1) throw new Error('至少保留 1 页')
  return { bytes: Buffer.from(await out.save()), beforePages, afterPages }
}
