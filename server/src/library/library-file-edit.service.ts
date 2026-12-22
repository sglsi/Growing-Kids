import { Injectable, BadRequestException, Logger } from '@nestjs/common'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { PDFDocument } from 'pdf-lib'
import { StorageService } from '../storage/storage.service'
import { LibraryService } from './library.service'
import { DocumentsService } from '../documents/documents.service'
import { normalizeImageSource, type NormalizedImage } from '../pdf/image-normalize'
import { appendImagesToPdf, removePdfPages, arrangePdfPages, MAX_EDIT_PAGES } from '../pdf/edit-pdf'
import { extractDocContent } from '../ocr/pdf-tool'
import {
  PROCESS_PRESETS,
  MAX_PROCESS_PAGES,
  PDF_RENDER_SCALE,
  buildPresetPdfFromSource,
  processRenderedPage,
  readOverrideImage,
  type ProcessPreset,
} from './library-batch-process.service'
import { parsePageOverrides } from './page-overrides'

/**
 * P-042：资料库 / 导出产物的文件内容编辑写回（PDF 加删页）。
 *
 * 🔴 归属边界：先按 user_id 取记录拿到 file_key（getForEdit 已隔离），
 *    再读该 key 的对象、改写、上传新 key、写回同一条记录。全程不信任前端传的 file_key。
 * 🔴 fail-closed：任何一步失败都不写回，原文件保持可打开；旧对象不立即删，由孤儿 GC 回收。
 */

/** 与 D-063 一致的对象 key 白名单（内容寻址 hash，不可枚举） */
const OBJECT_KEY_RE = /^(?:tmp|blobs|raw)\/[A-Za-z0-9._/-]+$/

type Source = 'library' | 'document'

/** D-263：批量编辑档位校验（与 D-261 四档白名单同源；⛔ 不接受 original） */
function requireBatchPreset(raw: unknown): ProcessPreset {
  if (typeof raw !== 'string' || !(PROCESS_PRESETS as readonly string[]).includes(raw)) {
    throw new BadRequestException('不支持的批量编辑效果（可选：增强并锐化 / 增亮 / 灰度 / 黑白）')
  }
  return raw as ProcessPreset
}

@Injectable()
export class LibraryFileEditService {
  private readonly logger = new Logger(LibraryFileEditService.name)

  constructor(
    private readonly storage: StorageService,
    private readonly library: LibraryService,
    private readonly documents: DocumentsService,
  ) {}

  private async loadOwner(userId: string, source: Source, id: string) {
    if (source === 'document') {
      const d = await this.documents.getForEdit(userId, id)
      return { fileKey: d.file_key, name: d.title, mime: d.mime_type }
    }
    const d = await this.library.getForEdit(userId, id)
    return { fileKey: d.file_key, name: d.name, mime: d.mime_type }
  }

  private async writeBack(userId: string, source: Source, id: string, fileKey: string, size: number) {
    if (source === 'document') return this.documents.updateFile(userId, id, { file_key: fileKey, size_bytes: size })
    return this.library.updateFile(userId, id, { file_key: fileKey, size_bytes: size })
  }

  /** PDF 加图（追加末尾）/ 删页 / D-263 批量编辑（整份套预设）。返回新页数与写回后的记录 id。 */
  async editPdf(
    userId: string,
    body: {
      source?: Source
      doc_id?: string
      op?: string
      keys?: string[]
      page_indexes?: number[]
      preset?: string
      /** D-280：预览里手动调整过的单页（0 基页序 → 已上传成品页 key） */
      page_keys?: Array<{ index: number; key: string }>
      /** D-301：页面管理（整份页序）——按顺序列出成品页，原页用 0 基 page，新加图片用 key */
      pages?: Array<{ page?: number; key?: string }>
    },
  ): Promise<{ id: string; before: number; after: number }> {
    const source: Source = body?.source === 'document' ? 'document' : 'library'
    if (!body?.doc_id) throw new BadRequestException('doc_id 必填')
    const op = body.op
    if (op !== 'append' && op !== 'remove' && op !== 'preset' && op !== 'arrange') {
      throw new BadRequestException('op 必须是 append、remove、preset 或 arrange')
    }

    const owner = await this.loadOwner(userId, source, body.doc_id)
    if (!/\.pdf$/i.test(owner.name) && !/pdf/.test(owner.mime)) {
      throw new BadRequestException('该资料不是 PDF，不能做页编辑')
    }
    const original = await this.storage.readObject(owner.fileKey)
    if (!original || original.length === 0) throw new BadRequestException('原文件读取失败')

    let result: { bytes: Buffer; beforePages: number; afterPages: number }
    if (op === 'arrange') {
      // D-301：页面管理保存——按前端最终页面顺序重建 PDF（删页/调序/在任意位置插入新图）
      const rawPages = Array.isArray(body.pages) ? body.pages : []
      if (!rawPages.length) throw new BadRequestException('请至少保留 1 页')
      if (rawPages.length > MAX_EDIT_PAGES) {
        throw new BadRequestException(`编辑后页数超过上限 ${MAX_EDIT_PAGES}`)
      }
      let totalOriginal = 0
      try {
        const pdf = await PDFDocument.load(original, { ignoreEncryption: true })
        totalOriginal = pdf.getPageCount()
      } catch (e) {
        throw new BadRequestException(`PDF 解析失败：${e instanceof Error ? e.message : String(e)}`)
      }
      if (totalOriginal < 1) throw new BadRequestException('PDF 没有可编辑的页')
      const items: Array<{ page?: number; image?: NormalizedImage }> = []
      let addedImages = 0
      for (let i = 0; i < rawPages.length; i++) {
        const raw = rawPages[i]
        if (raw && typeof raw.key === 'string' && raw.key) {
          addedImages++
          if (addedImages > 20) throw new BadRequestException('一次最多添加 20 张图片')
          if (!OBJECT_KEY_RE.test(raw.key)) throw new BadRequestException('图片 key 非法')
          const buf = await this.storage.readObject(raw.key)
          if (!buf?.length) throw new BadRequestException(`第 ${i + 1} 页添加的图片读取失败，请重试`)
          const norm = await normalizeImageSource(buf, `第${i + 1}页`)
          if (!norm) throw new BadRequestException(`第 ${i + 1} 页添加的图片无法解码，请换一张`)
          items.push({ image: norm })
        } else if (raw && typeof raw.page === 'number' && Number.isInteger(raw.page) && raw.page >= 0 && raw.page < totalOriginal) {
          items.push({ page: raw.page })
        } else {
          throw new BadRequestException(`第 ${i + 1} 页的页面参数无效`)
        }
      }
      try {
        result = await arrangePdfPages(original, items)
      } catch (e) {
        throw new BadRequestException(e instanceof Error ? e.message : '页面调整失败，请重试')
      }
    } else if (op === 'preset') {
      // D-263：编辑页「批量编辑」保存——整份 PDF 逐页套同一预设，上限 20 页（D-261 3A 同口径）
      const preset = requireBatchPreset(body.preset)
      let totalPages = 0
      try {
        const pdf = await PDFDocument.load(original, { ignoreEncryption: true })
        totalPages = pdf.getPageCount()
      } catch (e) {
        throw new BadRequestException(`PDF 解析失败，无法批量编辑：${e instanceof Error ? e.message : String(e)}`)
      }
      if (totalPages < 1) throw new BadRequestException('PDF 没有可编辑的页')
      if (totalPages > MAX_PROCESS_PAGES) {
        throw new BadRequestException(
          `这份 PDF 共 ${totalPages} 页，超过批量编辑一次最多处理的 ${MAX_PROCESS_PAGES} 页，请先减少页数`,
        )
      }
      // D-280：预览里手动调整过的单页（覆盖该页，不再套预设）；其余页仍按预设生成
      const parsed = parsePageOverrides(body.page_keys, totalPages, MAX_PROCESS_PAGES)
      if (!parsed.ok) throw new BadRequestException(parsed.error)
      const overrides = new Map<number, NormalizedImage>()
      for (const [idx, key] of parsed.keys) {
        try {
          overrides.set(idx, await readOverrideImage(this.storage, key, `第${idx + 1}页`))
        } catch (e) {
          throw new BadRequestException(e instanceof Error ? e.message : `第${idx + 1}页手动调整图读取失败，请重新调整`)
        }
      }
      const bytes = overrides.size
        ? await buildPresetPdfFromSource(original, preset, totalPages, overrides)
        : await buildPresetPdfFromSource(original, preset, totalPages)
      result = { bytes, beforePages: totalPages, afterPages: totalPages }
    } else if (op === 'append') {
      const keys = Array.isArray(body.keys) ? body.keys : []
      if (!keys.length) throw new BadRequestException('请至少选择一张图片')
      if (keys.length > 20) throw new BadRequestException('一次最多追加 20 张')
      const images: NormalizedImage[] = []
      for (const key of keys) {
        if (typeof key !== 'string' || !OBJECT_KEY_RE.test(key)) throw new BadRequestException('图片 key 非法')
        const buf = await this.storage.readObject(key)
        if (!buf?.length) continue
        const norm = await normalizeImageSource(buf, '追加页')
        if (norm) images.push(norm)
      }
      if (!images.length) throw new BadRequestException('所选图片无法解码')
      result = await appendImagesToPdf(original, images)
    } else {
      const idxs = Array.isArray(body.page_indexes) ? body.page_indexes : []
      if (!idxs.length) throw new BadRequestException('请选择要删除的页')
      result = await removePdfPages(original, idxs)
    }

    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const newKey = await this.storage.uploadBuffer(result.bytes, `pdf-edit-${stamp}.pdf`, 'application/pdf')
    if (op === 'preset' && source === 'library') {
      // D-263 / 4A：成品是图片页，旧文字层与旧 OCR 层必须清空，再重新入低峰 OCR 索引队列
      await this.library.replaceProcessedFile(userId, body.doc_id, {
        file_key: newKey,
        size_bytes: result.bytes.length,
      })
      await this.library.enqueueOcrIfEnabled(userId, body.doc_id)
    } else {
      await this.writeBack(userId, source, body.doc_id, newKey, result.bytes.length)
    }
    this.logger.log(`[pdf-edit] ${source}/${body.doc_id} ${op}: ${result.beforePages}→${result.afterPages} 页`)

    return { id: body.doc_id, before: result.beforePages, after: result.afterPages }
  }

  /**
   * D-262：PDF 删除页用的页面缩略图（只读，不改文件）。
   *
   * 旧流程要先保存一次追加才知道页数、再用纯文字页码勾选，用户看不到页面内容。
   * 这里按 source + doc_id + user_id 取原文件，渲染指定页范围（默认前 6 页，单次最多 10 页），
   * 上传为 JPEG 缩略图并返回 1 基页码 + 公网 URL；后续页由前端带 start_page 增量拉取。
   * 仅读文件、写派生缩略图对象，绝不改原 PDF（fail-closed：失败不产生任何写回）。
   */
  async pdfPageThumbs(
    userId: string,
    body: { source?: Source; doc_id?: string; start_page?: number; max_pages?: number; preset?: string },
  ): Promise<{ page_count: number; pages: { page: number; url: string; width: number; height: number }[] }> {
    const source: Source = body?.source === 'document' ? 'document' : 'library'
    if (!body?.doc_id) throw new BadRequestException('doc_id 必填')
    const owner = await this.loadOwner(userId, source, body.doc_id)
    if (!/\.pdf$/i.test(owner.name) && !/pdf/.test(owner.mime)) {
      throw new BadRequestException('该资料不是 PDF，不能查看页面缩略图')
    }
    const original = await this.storage.readObject(owner.fileKey)
    if (!original || original.length === 0) throw new BadRequestException('原文件读取失败')

    // D-263：带 preset 时作为「批量编辑」预览——对渲染出的页套同一预设再返回缩略图（仍只读）
    const preset = body.preset === undefined || body.preset === null || body.preset === ''
      ? null
      : requireBatchPreset(body.preset)
    const startPage = Math.max(0, Math.floor(Number(body.start_page ?? 0) || 0))
    // 单次最多 10 页（与 /api/ocr/doc-pages 同口径）；缩略图只需看清版式，scale 1.4 足够
    const maxPages = Math.min(Math.max(Math.floor(Number(body.max_pages ?? 6) || 6), 1), 10)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-pdf-thumb-'))
    try {
      const rendered = await extractDocContent({
        kind: 'pdf',
        content: original,
        renderAll: true,
        renderDir: tmpDir,
        imageFormat: 'jpeg',
        // D-280：带 preset 的「预览效果」与成品同尺度渲染（手动调整的预览页可直接进成品 PDF）
        imageQuality: preset ? 92 : 82,
        scale: preset ? PDF_RENDER_SCALE : 1.4,
        maxPages,
        startPage,
        timeoutMs: 120_000,
      })
      if (!rendered.ok || !rendered.data) {
        throw new BadRequestException(
          `PDF 页面缩略图生成失败${rendered.detail ? `：${rendered.detail}` : ''}`,
        )
      }
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const pages: { page: number; url: string; width: number; height: number }[] = []
      for (const p of [...rendered.data.pages].sort((a, b) => a.index - b.index)) {
        if (!p.image_path) continue
        const buf = fs.readFileSync(p.image_path)
        if (preset) {
          const norm = await processRenderedPage(buf, preset, `第${p.index + 1}页`)
          const key = await this.storage.uploadBuffer(
            norm.buffer,
            `pdf-thumb-${stamp}-${p.index + 1}.${norm.isPng ? 'png' : 'jpg'}`,
            norm.isPng ? 'image/png' : 'image/jpeg',
          )
          pages.push({
            page: p.index + 1,
            url: await this.storage.getPublicUrl(key),
            width: norm.width,
            height: norm.height,
          })
        } else {
          const key = await this.storage.uploadBuffer(buf, `pdf-thumb-${stamp}-${p.index + 1}.jpg`, 'image/jpeg')
          pages.push({
            page: p.index + 1,
            url: await this.storage.getPublicUrl(key),
            width: p.width,
            height: p.height,
          })
        }
      }
      if (!pages.length) throw new BadRequestException('未能渲染出任何页图，请确认 PDF 未损坏')
      return { page_count: rendered.data.page_count, pages }
    } finally {
      cleanupTempDir(tmpDir)
    }
  }
}

/** 逐文件删除 + 移除空目录（删除守卫禁递归 rmSync） */
function cleanupTempDir(dir: string): void {
  try {
    for (const name of fs.readdirSync(dir)) {
      try {
        fs.unlinkSync(path.join(dir, name))
      } catch (e) {
        console.warn('[pdf-thumb] 临时文件删除失败', path.join(dir, name), e)
      }
    }
    fs.rmdirSync(dir)
  } catch (e) {
    console.warn('[pdf-thumb] 临时目录清理失败', dir, e)
  }
}
