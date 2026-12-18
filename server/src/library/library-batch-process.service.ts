import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'
import { StorageService } from '../storage/storage.service'
import { LibraryService } from './library.service'
import { extractDocContent } from '../ocr/pdf-tool'
import { normalizeImageSource, type NormalizedImage } from '../pdf/image-normalize'
import { parsePageOverrides } from './page-overrides'
import { buildOneImagePerPagePdf } from '../pdf/one-image-per-page'
import { applyPresetPixels, PRESET_SLIDER_DEFAULT } from '../shared/preset-pixels'
import type { LibraryProcessJobParams } from '../jobs/jobs.types'

/**
 * D-261 / P-106：资料库批量图片处理。
 *
 * 两条入口共用一条管线（都只复用既有真源，不另写算法）：
 *   · `kind='images'`：多选图片资料 → 逐张套预设 → 一图一页 A4 PDF → 新入库一条 PDF，
 *     成功后删除所选原图（思傅 1B）；
 *   · `kind='pdf'`：一份 PDF（≤20 页）→ 逐页渲染成图 → 逐页套预设 → 重建 A4 一图一页 PDF
 *     → **原位替换**同一条资料的文件（id/名称/学科/文件夹不变），旧文字层与 OCR 层清空（4A）。
 *
 * 🔴 四条硬约束：
 *   ① 上限 20（`MAX_PROCESS_PAGES`，思傅 3A）：与既有 `MAX_COMBINE_IMAGES` 一致；
 *   ② 默认档 `brighten`（2B），可选 enhance/gray/bw；强度固定 medium + 滑杆 PRESET_SLIDER_DEFAULT，
 *      与图片编辑器默认档逐字节同源（`server/src/shared/preset-pixels.ts` 单一真源，⛔ 不另写像素算法）；
 *   ③ 先全量处理、后一次性写操作（fail-closed）：任一张读不到/解不了/渲染失败都整体失败，
 *      原图原文一个不动；⛔ 不许像 combine 那样跳过坏图，否则「替换原图」会丢页；
 *   ④ 归属：所有资料读取都走 `LibraryService` 带 `user_id` 隔离的方法，绝不信任前端传来的 key。
 *
 * 本服务只由异步任务 `library-process`（`POST /api/jobs`）调用：最多 20 张/页的处理耗时
 * 可能超过微信 60s 硬顶，不能再加同步 HTTP 路由。
 */
export const MAX_PROCESS_PAGES = 20

/**
 * D-263（思傅 2026-12-15）：合成后在弹层内先预览**前 5 页**，
 * 下方再选批量编辑效果、预览/回退；预览只渲染前 5 页（读取前 5 张图）。
 */
export const MAX_PREVIEW_PAGES = 5

export type ProcessPreset = 'brighten' | 'enhance' | 'gray' | 'bw'

/** 可选档位（顺序即前端展示顺序；默认见 DEFAULT_PROCESS_PRESET） */
export const PROCESS_PRESETS: ReadonlyArray<ProcessPreset> = ['brighten', 'enhance', 'gray', 'bw']

/** 思傅 2B：默认增亮 */
export const DEFAULT_PROCESS_PRESET: ProcessPreset = 'brighten'

/** 与图片编辑器默认一致（image-editor.tsx：medium + PRESET_SLIDER_DEFAULT） */
const PROCESS_STRENGTH = 'medium' as const

/** 单张最长边上限：防超大原图 OOM（与 pdf_tool.py MAX_RENDER_EDGE 同口径） */
const MAX_PROCESS_EDGE = 4200

/** PDF 整页渲染倍率：A4 ≈ 1488×2105（约 180dpi，打印可读且 20 页内存可控） */
export const PDF_RENDER_SCALE = Number(process.env.LIBRARY_PROCESS_PDF_SCALE ?? 2.5)

/** 20 页纯 CPU 渲染预算，给足余量（正常几秒） */
const PDF_RENDER_TIMEOUT_MS = Number(process.env.LIBRARY_PROCESS_PDF_TIMEOUT_MS ?? 180_000)

export interface LibraryProcessResult {
  kind: 'images' | 'pdf'
  doc_id: string
  name: string
  pages: number
  images: number
  preset: ProcessPreset
  replaced: number
}

function normalizePreset(raw: unknown): ProcessPreset {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_PROCESS_PRESET
  const p = String(raw) as ProcessPreset
  if (!PROCESS_PRESETS.includes(p)) {
    throw new BadRequestException('不支持的图片处理档位（可选：增亮 / 增强并锐化 / 灰度 / 黑白）')
  }
  return p
}

function defaultProcessedName(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `图片处理_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.pdf`
}

function normalizeTitle(raw: unknown): string {
  const title = String(raw ?? '').replace(/\u0000/g, '').trim() || defaultProcessedName()
  return /\.pdf$/i.test(title) ? title.slice(0, 96) : `${title.slice(0, 92)}.pdf`
}

function isImageMime(mime: string | null | undefined): boolean {
  return String(mime || '').toLowerCase().startsWith('image/')
}

function isPdfDoc(name: string, mime: string | null | undefined): boolean {
  return /\.pdf$/i.test(name || '') || /pdf/i.test(String(mime || ''))
}

/** 逐文件删除再删目录（项目删除守卫：不用 rm -rf / rmSync 递归）；失败只告警不影响成品 */
function cleanupTempDir(dir: string): void {
  try {
    for (const name of fs.readdirSync(dir)) {
      try {
        fs.unlinkSync(path.join(dir, name))
      } catch (e) {
        console.warn('[batch-process] 临时文件删除失败', path.join(dir, name), e)
      }
    }
    fs.rmdirSync(dir)
  } catch (e) {
    console.warn('[batch-process] 临时目录清理失败（不影响成品）', dir, e)
  }
}

/**
 * 单张图片套预设（D-261）。
 *
 * 与前端图片编辑器/后端 `renderPresetShared` 同源：`applyPresetPixels(px, n, w, h, preset, strength, slider)`。
 * 输出：gray/bw 走 PNG（无损，线稿/灰度图更干净），brighten/enhance 走 JPEG q90（彩色照片控体积）。
 * 自动按 EXIF 旋正（`.rotate()`）：手机照片常带 Orientation，浏览器预览会自动转正，服务端必须同样转，
 * 否则 PDF 页会横躺。
 */
async function decodeToRgba(input: Buffer): Promise<{ px: Uint8ClampedArray; w: number; h: number }> {
  const meta = await sharp(input).metadata()
  if (!meta.width || !meta.height) throw new Error('图片尺寸无效')
  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: MAX_PROCESS_EDGE, height: MAX_PROCESS_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const px = new Uint8ClampedArray(info.width * info.height * 4)
  px.set(data.subarray(0, px.length))
  return { px, w: info.width, h: info.height }
}

/** 与 processOneImage 同一编码口径：gray/bw 无损 PNG，brighten/enhance JPEG q90 */
async function encodePresetRgba(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  preset: ProcessPreset,
): Promise<NormalizedImage> {
  const raw = sharp(Buffer.from(px), {
    raw: { width: w, height: h, channels: 4 },
  })
  const lossless = preset === 'gray' || preset === 'bw'
  const buffer = lossless
    ? await raw.removeAlpha().png({ compressionLevel: 6 }).toBuffer()
    : await raw.removeAlpha().jpeg({ quality: 90 }).toBuffer()
  return { buffer, isPng: lossless, width: w, height: h }
}

export async function processOneImage(
  input: Buffer,
  preset: ProcessPreset,
  tag: string,
): Promise<NormalizedImage> {
  try {
    const { px, w, h } = await decodeToRgba(input)
    applyPresetPixels(px, w * h, w, h, preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT)
    return await encodePresetRgba(px, w, h, preset)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(`「${tag}」处理失败：${msg}`)
  }
}

/**
 * D-264（2026-12-15）：PDF 渲染页的内容包围盒 + 只对内容区套预设。
 *
 * 根因：`processPdf` / `buildPresetPdfFromSource` / `pdfPageThumbs(preset)` 都是先把 PDF 页
 * 整页渲染成位图（`buildOneImagePerPagePdf` 的 A4 页四周自带 34pt 白边）再交给
 * `processOneImage`。白边被 `normalizeIllumination` 的 `maxFilter/boxBlur` 与全图背景中位数
 * 一并纳入估计 ⇒ 角部阴影的局部增益被压低、D-255 自适应闸门失效，反而残留黑块
 * （同一张图走图片路径直接处理没有该问题）。
 *
 * 方案 A（思傅 2026-12-15 拍板）：**只处理图片内容区域**——按像素找出非空白包围盒
 * （三通道均 ≥ PAGE_BLANK_CHANNEL 视为页面白底；行/列至少命中 PAGE_CONTENT_MIN_PIXELS 个
 * 非空白像素才算内容，防 JPEG 孤立噪点撑大框），仅把包围盒内像素交给同一
 * `applyPresetPixels`，再贴回原页；页边保持原像素，不参与光照估计。
 *
 * ⛔ 不动共享像素引擎 `preset-pixels.ts`（单一真源、双端同步、多轮取证）；⛔ 不改图片路径。
 * 输出尺寸 = 原渲染页尺寸（版式、页序、一图一页 A4 重建逻辑都不变）。
 */
export const PAGE_BLANK_CHANNEL = 250
export const PAGE_CONTENT_MIN_PIXELS = 2

export interface PageContentBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 找出页面内容包围盒（含边界；全空白返回 null） */
export function detectPageContentBox(px: Uint8ClampedArray, w: number, h: number): PageContentBox | null {
  if (w < 1 || h < 1) return null
  const rowHits = new Uint32Array(h)
  const colHits = new Uint32Array(w)
  for (let y = 0; y < h; y++) {
    const base = y * w
    for (let x = 0; x < w; x++) {
      const j = 4 * (base + x)
      if (px[j] < PAGE_BLANK_CHANNEL || px[j + 1] < PAGE_BLANK_CHANNEL || px[j + 2] < PAGE_BLANK_CHANNEL) {
        rowHits[y]++
        colHits[x]++
      }
    }
  }
  const minRowHits = Math.max(PAGE_CONTENT_MIN_PIXELS, Math.round(w * 0.002))
  const minColHits = Math.max(PAGE_CONTENT_MIN_PIXELS, Math.round(h * 0.002))
  let y0 = 0
  while (y0 < h && rowHits[y0] < minRowHits) y0++
  if (y0 >= h) return null
  let y1 = h - 1
  while (y1 > y0 && rowHits[y1] < minRowHits) y1--
  let x0 = 0
  while (x0 < w && colHits[x0] < minColHits) x0++
  if (x0 >= w) return null
  let x1 = w - 1
  while (x1 > x0 && colHits[x1] < minColHits) x1--
  return { x0, y0, x1, y1 }
}

/**
 * PDF 渲染页套预设（D-264 方案 A）：只对内容包围盒内像素套同一 `applyPresetPixels`，
 * 处理结果贴回原页、页边像素原样保留。整页无内容或内容铺满整页时与旧口径（整页处理）一致。
 */
export async function processRenderedPage(
  input: Buffer,
  preset: ProcessPreset,
  tag: string,
): Promise<NormalizedImage> {
  try {
    const { px, w, h } = await decodeToRgba(input)
    const box = detectPageContentBox(px, w, h)
    if (!box) {
      applyPresetPixels(px, w * h, w, h, preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT)
      return await encodePresetRgba(px, w, h, preset)
    }
    const bw = box.x1 - box.x0 + 1
    const bh = box.y1 - box.y0 + 1
    if (bw === w && bh === h) {
      applyPresetPixels(px, w * h, w, h, preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT)
      return await encodePresetRgba(px, w, h, preset)
    }
    const crop = new Uint8ClampedArray(bw * bh * 4)
    for (let y = 0; y < bh; y++) {
      const src = 4 * ((box.y0 + y) * w + box.x0)
      crop.set(px.subarray(src, src + bw * 4), y * bw * 4)
    }
    applyPresetPixels(crop, bw * bh, bw, bh, preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT)
    for (let y = 0; y < bh; y++) {
      const dst = 4 * ((box.y0 + y) * w + box.x0)
      px.set(crop.subarray(y * bw * 4, (y + 1) * bw * 4), dst)
    }
    return await encodePresetRgba(px, w, h, preset)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(`「${tag}」处理失败：${msg}`)
  }
}

@Injectable()
export class LibraryBatchProcessService {
  private readonly logger = new Logger(LibraryBatchProcessService.name)

  constructor(
    private readonly storage: StorageService,
    private readonly library: LibraryService,
  ) {}

  /** 异步任务入口（`jobs.service.ts` → execute('library-process')）。 */
  async process(userId: string, raw: LibraryProcessJobParams): Promise<LibraryProcessResult> {
    const preset = normalizePreset(raw?.preset)
    if (raw?.kind === 'pdf') return this.processPdf(userId, String(raw?.doc_id || ''), preset)
    if (raw?.kind === 'images') return this.processImages(userId, raw?.doc_ids, preset, raw?.name, raw?.folder_id, raw?.page_keys)
    throw new BadRequestException('kind 只支持 images / pdf')
  }

  /**
   * 一份 PDF → 逐页处理并原位替换（1B / 4A）。
   * 先校验页数 ≤ 20 与整份渲染处理全部成功，再上传新文件、替换指针、清旧索引、重新入 OCR 队列。
   */
  private async processPdf(userId: string, docId: string, preset: ProcessPreset): Promise<LibraryProcessResult> {
    if (!docId) throw new BadRequestException('doc_id 必填')
    const owner = await this.library.getForEdit(userId, docId)
    if (!isPdfDoc(owner.name, owner.mime_type)) throw new BadRequestException('该资料不是 PDF，不能批量编辑')

    const source = await this.storage.readObject(owner.file_key)
    if (!source || source.length === 0) throw new BadRequestException('原文件读取失败')

    // 先用 pdf-lib 取页数：超过 20 页直接拒绝，不做任何渲染与写操作
    let totalPages = 0
    try {
      const pdf = await PDFDocument.load(source, { ignoreEncryption: true })
      totalPages = pdf.getPageCount()
    } catch (e) {
      throw new BadRequestException(`PDF 解析失败，无法处理：${e instanceof Error ? e.message : String(e)}`)
    }
    if (totalPages < 1) throw new BadRequestException('PDF 没有可处理的页')
    if (totalPages > MAX_PROCESS_PAGES) {
      throw new BadRequestException(`这份 PDF 共 ${totalPages} 页，超过一次最多处理的 ${MAX_PROCESS_PAGES} 页，请先拆分`)
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-batch-'))
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    try {
      // 整页渲染到临时目录（jpeg q95 输入，避免多页 base64 撑爆内存）
      const rendered = await extractDocContent({
        kind: 'pdf',
        content: source,
        renderAll: true,
        renderDir: tmpDir,
        imageFormat: 'jpeg',
        imageQuality: 95,
        scale: PDF_RENDER_SCALE,
        maxPages: MAX_PROCESS_PAGES,
        timeoutMs: PDF_RENDER_TIMEOUT_MS,
      })
      if (!rendered.ok || !rendered.data) {
        throw new Error(`PDF 页面渲染失败（${rendered.reason || 'unknown'}）${rendered.detail ? `：${rendered.detail}` : ''}`)
      }
      const pageRows = [...rendered.data.pages].sort((a, b) => a.index - b.index)
      const images: NormalizedImage[] = []
      for (const p of pageRows) {
        if (!p.image_path) throw new Error(`第 ${p.index + 1} 页没有渲染出图片`)
        const rawPage = fs.readFileSync(p.image_path)
        images.push(await processRenderedPage(rawPage, preset, `第${p.index + 1}页`))
        await new Promise<void>((r) => setImmediate(r))
      }
      if (images.length !== totalPages) {
        throw new Error(`渲染页数不一致（应为 ${totalPages} 页，实际 ${images.length} 页）`)
      }

      const pdfBytes = await buildOneImagePerPagePdf(images)
      const fileKey = await this.storage.uploadBuffer(
        pdfBytes,
        `library-process-${stamp}.pdf`,
        'application/pdf',
      )
      const thumbKey = await this.makeThumb(images[0], stamp)

      await this.library.replaceProcessedFile(userId, docId, {
        file_key: fileKey,
        size_bytes: pdfBytes.length,
        thumb_key: thumbKey,
      })
      // 4A：成品是图片页，需要按内容搜索时走 OCR 索引（低峰队列；开关未开则为 no-op）
      await this.library.enqueueOcrIfEnabled(userId, docId)

      this.logger.log(`[batch-process] PDF ${docId} ${totalPages} 页 → ${preset}，已原位替换（${pdfBytes.length}B）`)
      return {
        kind: 'pdf',
        doc_id: docId,
        name: owner.name,
        pages: images.length,
        images: images.length,
        preset,
        replaced: 1,
      }
    } finally {
      cleanupTempDir(tmpDir)
    }
  }

  /**
   * 多选图片 → 处理合成一份 PDF 并替换原图（1B）。
   * `docIds` 的数组顺序就是 PDF 页序（由前端按约定顺序排好后传入，服务端绝不重排）。
   */
  private async processImages(
    userId: string,
    rawIds: unknown,
    preset: ProcessPreset,
    rawName: unknown,
    folderId: unknown,
    rawPageKeys?: unknown,
  ): Promise<LibraryProcessResult> {
    const ids = Array.isArray(rawIds) ? rawIds.map((x) => String(x || '').trim()).filter(Boolean) : []
    if (!ids.length) throw new BadRequestException('请先选择要处理的图片')
    if (ids.length > MAX_PROCESS_PAGES) {
      throw new BadRequestException(`一次最多处理 ${MAX_PROCESS_PAGES} 张图片，请分次处理`)
    }
    if (new Set(ids).size !== ids.length) throw new BadRequestException('所选图片有重复，请重新选择')

    const docs = await this.library.getManyForProcess(userId, ids)
    if (docs.length !== ids.length) throw new NotFoundException('部分图片不存在或已删除，请刷新后重试')
    for (const d of docs) {
      if (!isImageMime(d.mime_type)) throw new BadRequestException(`「${d.name}」不是图片，只有图片可以处理并合成 PDF`)
    }

    // D-280 / P-121：预览里手动调整过的单页直接作为该页成品（不套 preset），其余页照旧套预设
    const overrides = requirePageOverrides(rawPageKeys, docs.length)
    const images: NormalizedImage[] = []
    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i]
      const overrideKey = overrides.get(i)
      if (overrideKey) {
        images.push(await readOverrideImage(this.storage, overrideKey, `第${i + 1}页`))
        await new Promise<void>((r) => setImmediate(r))
        continue
      }
      const buf = await this.storage.readObject(doc.file_key)
      if (!buf || buf.length === 0) throw new Error(`第 ${i + 1} 张图片读取失败：${doc.name}`)
      images.push(await processOneImage(buf, preset, doc.name))
      await new Promise<void>((r) => setImmediate(r))
    }

    const pdfBytes = await buildOneImagePerPagePdf(images)
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const fileKey = await this.storage.uploadBuffer(
      pdfBytes,
      `library-process-${stamp}.pdf`,
      'application/pdf',
    )
    const thumbKey = await this.makeThumb(images[0], stamp)

    // 同组图片共有同一学科/年级时继承过去；不一致就不猜（学科留空、年级回落用户当前年级）
    const subjects = docs.map((d) => d.subject_id ?? null)
    const commonSubject = subjects.every((s) => s === subjects[0]) ? subjects[0] : null
    const grades = docs.map((d) => d.grade ?? null)
    const commonGrade = grades.every((g) => g === grades[0]) ? grades[0] : undefined

    const doc = await this.library.create(userId, {
      name: normalizeTitle(rawName),
      file_key: fileKey,
      thumb_key: thumbKey,
      mime_type: 'application/pdf',
      size_bytes: pdfBytes.length,
      source: 'image-process',
      tags: ['图片处理'],
      subject_id: commonSubject,
      ...(commonGrade !== undefined ? { grade: commonGrade } : {}),
      ...(typeof folderId === 'string' && folderId.trim() ? { folder_id: folderId.trim() } : {}),
    })

    // 🔴 新 PDF 已成功入库后才删除原图（1B「替掉原图」）；走既有 removeMany 释放 blob 引用（D-156）
    let removed = 0
    try {
      const r = await this.library.removeMany(userId, ids)
      removed = r.removed
    } catch (e) {
      this.logger.error(`[batch-process] 新 PDF ${doc.id} 已生成，但删除原图失败：${e instanceof Error ? e.message : e}`)
      throw new Error(`已生成新 PDF「${doc.name}」，但原图移除失败，请到列表里手动删除原图`)
    }

    this.logger.log(`[batch-process] ${images.length} 张图片 → ${preset} → PDF ${doc.id}，替换原图 ${removed} 张`)
    return {
      kind: 'images',
      doc_id: doc.id,
      name: doc.name,
      pages: images.length,
      images: images.length,
      preset,
      replaced: removed,
    }
  }

  /**
   * D-263：多选图片 → 合成预览（只读，不落库、不改原图）。
   *
   * 只处理并渲染**前 5 张**图片（`MAX_PREVIEW_PAGES`），返回合成后的前 5 页缩略图
   * 与总页数（=选中张数，一图一页）。每次预览都是一次独立请求，不保存中间状态；
   * 「回退」由前端切换自己缓存的预览快照，不需要服务端写任何东西。
   *
   * 归属隔离与 `processImages` 同口径：`getManyForProcess` 带 user_id；
   * 缺条不补位（返回条数不符即失败），避免预览页序/张数和最终结果不一致。
   */
  async previewImages(
    userId: string,
    rawIds: unknown,
    rawPreset: unknown,
  ): Promise<{ page_count: number; pages: Array<{ page: number; url: string; width: number; height: number }> }> {
    const preset = normalizePreset(rawPreset)
    const ids = Array.isArray(rawIds) ? rawIds.map((x) => String(x || '').trim()).filter(Boolean) : []
    if (!ids.length) throw new BadRequestException('请先选择要预览的图片')
    if (ids.length > MAX_PROCESS_PAGES) {
      throw new BadRequestException(`一次最多处理 ${MAX_PROCESS_PAGES} 张图片，请分次选择`)
    }
    if (new Set(ids).size !== ids.length) throw new BadRequestException('所选图片有重复，请重新选择')

    const docs = await this.library.getManyForProcess(userId, ids)
    if (docs.length !== ids.length) throw new NotFoundException('部分图片不存在或已删除，请刷新后重试')
    for (const d of docs) {
      if (!isImageMime(d.mime_type)) {
        throw new BadRequestException(`「${d.name}」不是图片，只有图片可以处理并合成 PDF`)
      }
    }

    // 预览只看前 5 页：只读前 5 张图并处理，避免 20 张白等；最终提交仍会处理全部
    const head = docs.slice(0, MAX_PREVIEW_PAGES)
    const previewImagesList: NormalizedImage[] = []
    for (let i = 0; i < head.length; i++) {
      const buf = await this.storage.readObject(head[i].file_key)
      if (!buf || buf.length === 0) throw new Error(`第 ${i + 1} 张图片读取失败：${head[i].name}`)
      previewImagesList.push(await processOneImage(buf, preset, head[i].name))
      await new Promise<void>((r) => setImmediate(r))
    }

    const previewPdf = await buildOneImagePerPagePdf(previewImagesList)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-batch-preview-'))
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    try {
      const rendered = await extractDocContent({
        kind: 'pdf',
        content: previewPdf,
        renderAll: true,
        renderDir: tmpDir,
        imageFormat: 'jpeg',
        imageQuality: 92,
        // D-280：预览页与成品页同尺度（PDF_RENDER_SCALE）——手动调整过的页会直接进成品 PDF
        scale: PDF_RENDER_SCALE,
        maxPages: MAX_PREVIEW_PAGES,
        timeoutMs: 90_000,
      })
      if (!rendered.ok || !rendered.data) {
        throw new Error(
          `合成预览渲染失败（${rendered.reason || 'unknown'}）${rendered.detail ? `：${rendered.detail}` : ''}`,
        )
      }
      const pages: Array<{ page: number; url: string; width: number; height: number }> = []
      for (const p of [...rendered.data.pages].sort((a, b) => a.index - b.index)) {
        if (!p.image_path) continue
        const thumbBuf = fs.readFileSync(p.image_path)
        const key = await this.storage.uploadBuffer(
          thumbBuf,
          `batch-preview-${stamp}-${p.index + 1}.jpg`,
          'image/jpeg',
        )
        pages.push({
          page: p.index + 1,
          url: await this.storage.getPublicUrl(key),
          width: p.width,
          height: p.height,
        })
      }
      if (!pages.length) throw new Error('合成预览没有渲染出任何页面')
      return { page_count: docs.length, pages }
    } finally {
      cleanupTempDir(tmpDir)
    }
  }

  /** 封面缩略图（取第一页成品图）；失败不影响成品入库 */
  private async makeThumb(first: NormalizedImage | undefined, stamp: string): Promise<string | undefined> {
    if (!first) return undefined
    try {
      const thumb = await sharp(first.buffer)
        .resize({ width: 320, height: 320, fit: 'inside' })
        .jpeg({ quality: 80 })
        .toBuffer()
      return await this.storage.uploadBuffer(thumb, `library-process-thumb-${stamp}.jpg`, 'image/jpeg')
    } catch (e) {
      this.logger.warn(`[batch-process] 封面缩略图生成失败（不影响成品）：${e instanceof Error ? e.message : e}`)
      return undefined
    }
  }
}

/** D-280：解析 page_keys（非法直接 400，fail-closed） */
function requirePageOverrides(raw: unknown, pageCount: number): Map<number, string> {
  const r = parsePageOverrides(raw, pageCount, MAX_PROCESS_PAGES)
  if (!r.ok) throw new BadRequestException(r.error)
  return r.keys
}

/**
 * D-280：读取一张「手动调整页」成品图并归一为可嵌 PDF 的 NormalizedImage（fullBleed：铺满 A4）。
 * 读取/解码失败一律抛错（调用方整体失败、不写回）。
 */
export async function readOverrideImage(
  storage: StorageService,
  key: string,
  tag: string,
): Promise<NormalizedImage> {
  const buf = await storage.readObject(key)
  const norm = buf && buf.length ? await normalizeImageSource(buf, tag) : null
  if (!norm) throw new Error(`「${tag}」手动调整图读取失败，请重新调整该页`)
  return { ...norm, fullBleed: true }
}

/**
 * D-263：把一份 ≤20 页 PDF 逐页渲染 → 逐页套预设 → 重建 A4 一图一页 PDF。
 * 供编辑页的「批量编辑」保存使用（`editPdf({op:'preset'})`）：
 * 由调用方先校验页数（≤ MAX_PROCESS_PAGES）再调用；失败整体抛错，不产生任何写回。
 *
 * 与 processPdf 共用 `extractDocContent({renderAll})` + `processRenderedPage`（D-264 只处理内容区）+ `buildOneImagePerPagePdf`，
 * 不另写像素算法或拼版逻辑。
 */
export async function buildPresetPdfFromSource(
  source: Buffer,
  preset: ProcessPreset,
  totalPages: number,
  /** D-280：预览里手动调整过的单页（0 基页序 → 已处理好的整页成品）；不传 = 全部按预设处理 */
  overrides?: Map<number, NormalizedImage>,
): Promise<Buffer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-pdf-preset-'))
  try {
    const rendered = await extractDocContent({
      kind: 'pdf',
      content: source,
      renderAll: true,
      renderDir: tmpDir,
      imageFormat: 'jpeg',
      imageQuality: 95,
      scale: PDF_RENDER_SCALE,
      maxPages: MAX_PROCESS_PAGES,
      timeoutMs: PDF_RENDER_TIMEOUT_MS,
    })
    if (!rendered.ok || !rendered.data) {
      throw new Error(
        `PDF 页面渲染失败（${rendered.reason || 'unknown'}）${rendered.detail ? `：${rendered.detail}` : ''}`,
      )
    }
    const pageRows = [...rendered.data.pages].sort((a, b) => a.index - b.index)
    const images: NormalizedImage[] = []
    for (const p of pageRows) {
      const override = overrides?.get(p.index)
      if (override) {
        images.push({ ...override, fullBleed: true })
        await new Promise<void>((r) => setImmediate(r))
        continue
      }
      if (!p.image_path) throw new Error(`第 ${p.index + 1} 页没有渲染出图片`)
      const rawPage = fs.readFileSync(p.image_path)
      images.push(await processRenderedPage(rawPage, preset, `第${p.index + 1}页`))
      await new Promise<void>((r) => setImmediate(r))
    }
    if (images.length !== totalPages) {
      throw new Error(`渲染页数不一致（应为 ${totalPages} 页，实际 ${images.length} 页）`)
    }
    return await buildOneImagePerPagePdf(images)
  } finally {
    cleanupTempDir(tmpDir)
  }
}
