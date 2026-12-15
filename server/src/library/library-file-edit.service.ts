import { Injectable, BadRequestException, Logger } from '@nestjs/common'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { StorageService } from '../storage/storage.service'
import { LibraryService } from './library.service'
import { DocumentsService } from '../documents/documents.service'
import { normalizeImageSource, type NormalizedImage } from '../pdf/image-normalize'
import { appendImagesToPdf, removePdfPages } from '../pdf/edit-pdf'
import { extractDocContent } from '../ocr/pdf-tool'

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

  /** PDF 加图（追加末尾）/ 删页。返回新页数与写回后的记录 id；URL 由 controller 统一注入。 */
  async editPdf(
    userId: string,
    body: { source?: Source; doc_id?: string; op?: string; keys?: string[]; page_indexes?: number[] },
  ): Promise<{ id: string; before: number; after: number }> {
    const source: Source = body?.source === 'document' ? 'document' : 'library'
    if (!body?.doc_id) throw new BadRequestException('doc_id 必填')
    const op = body.op
    if (op !== 'append' && op !== 'remove') throw new BadRequestException('op 必须是 append 或 remove')

    const owner = await this.loadOwner(userId, source, body.doc_id)
    if (!/\.pdf$/i.test(owner.name) && !/pdf/.test(owner.mime)) {
      throw new BadRequestException('该资料不是 PDF，不能做页编辑')
    }
    const original = await this.storage.readObject(owner.fileKey)
    if (!original || original.length === 0) throw new BadRequestException('原文件读取失败')

    let result: { bytes: Buffer; beforePages: number; afterPages: number }
    if (op === 'append') {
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
    await this.writeBack(userId, source, body.doc_id, newKey, result.bytes.length)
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
    body: { source?: Source; doc_id?: string; start_page?: number; max_pages?: number },
  ): Promise<{ page_count: number; pages: { page: number; url: string; width: number; height: number }[] }> {
    const source: Source = body?.source === 'document' ? 'document' : 'library'
    if (!body?.doc_id) throw new BadRequestException('doc_id 必填')
    const owner = await this.loadOwner(userId, source, body.doc_id)
    if (!/\.pdf$/i.test(owner.name) && !/pdf/.test(owner.mime)) {
      throw new BadRequestException('该资料不是 PDF，不能查看页面缩略图')
    }
    const original = await this.storage.readObject(owner.fileKey)
    if (!original || original.length === 0) throw new BadRequestException('原文件读取失败')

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
        imageQuality: 82,
        scale: 1.4,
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
        const key = await this.storage.uploadBuffer(buf, `pdf-thumb-${stamp}-${p.index + 1}.jpg`, 'image/jpeg')
        pages.push({
          page: p.index + 1,
          url: await this.storage.getPublicUrl(key),
          width: p.width,
          height: p.height,
        })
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
