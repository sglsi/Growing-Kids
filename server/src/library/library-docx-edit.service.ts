import { Injectable, BadRequestException, Logger } from '@nestjs/common'
import sharp from 'sharp'
import { StorageService } from '../storage/storage.service'
import { LibraryService } from './library.service'
import { DocumentsService } from '../documents/documents.service'
import {
  parseDocxStructure, extractDocxImageBytes, editDocx,
  type DocEditOp, type DocStructure,
} from '../document/ooxml-docx-edit'

/**
 * P-042：docx 保真编辑写回（解析 + OOXML 改写）。
 * 🔴 归属：file_key 只能从 getForEdit(user_id 隔离) 拿到，绝不信任前端传的 key。
 * 🔴 fail-closed：改写任一步失败都不写回；旧对象由孤儿 GC 回收。
 */
const OBJECT_KEY_RE = /^(?:tmp|blobs|raw)\/[A-Za-z0-9._/-]+$/
type Source = 'library' | 'document'

@Injectable()
export class LibraryDocxEditService {
  private readonly logger = new Logger(LibraryDocxEditService.name)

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

  /** 只读解析段落与图片，供前端渲染编辑界面 */
  async structure(userId: string, source: Source, id: string): Promise<DocStructure> {
    const owner = await this.loadOwner(userId, source, id)
    if (!/\.docx$/i.test(owner.name) && !/wordprocessingml|docx/.test(owner.mime)) {
      throw new BadRequestException('该资料不是 Word(docx)，不能编辑')
    }
    const buf = await this.storage.readObject(owner.fileKey)
    if (!buf?.length) throw new BadRequestException('原文件读取失败')
    return parseDocxStructure(buf)
  }

  /**
   * P-067：把 Word 里嵌的图片变成「题答分传」的来源页。
   * 🔴 只读：不改写原 docx；图片按文档出现序上传为独立对象，file_key 只从
   *    getForEdit(user_id) 拿（不信任前端 key）。WMF/EMF 等 sharp 读不了的跳过，
   *    不拿相邻图顶替（D-020）。
   */
  async imagePages(
    userId: string,
    source: Source,
    id: string,
    maxPages = 9,
    offset = 0,
  ): Promise<{ total: number; pages: Array<{ index: number; url: string; width: number; height: number; ext: string }> }> {
    const owner = await this.loadOwner(userId, source, id)
    if (!/\.docx$/i.test(owner.name) && !/wordprocessingml|docx/.test(owner.mime)) {
      throw new BadRequestException('该资料不是 Word(docx)，不能提取图片页')
    }
    const buf = await this.storage.readObject(owner.fileKey)
    if (!buf?.length) throw new BadRequestException('原文件读取失败')
    const images = await extractDocxImageBytes(buf, 100)
    if (!images.length) {
      throw new BadRequestException('这份 Word 里没有可裁剪的图片，请改用「导入文档」识别文字，或另存为 PDF')
    }
    const start = Math.max(0, Math.min(Math.floor(Number(offset) || 0), images.length))
    if (start >= images.length) throw new BadRequestException('没有更多图片了')
    const limit = Math.max(1, Math.min(Math.floor(Number(maxPages) || 9), 9, images.length - start))
    const pages: Array<{ index: number; url: string; width: number; height: number; ext: string }> = []
    for (const [i, img] of images.slice(start, start + limit).entries()) {
      let meta: sharp.Metadata | null = null
      try { meta = await sharp(img.data).metadata() } catch { meta = null }
      if (!meta?.width || !meta?.height) continue
      const ext = meta.format === 'jpeg' ? 'jpg' : (meta.format || img.ext || 'png')
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      const key = await this.storage.uploadBuffer(img.data, `docx-image-${Date.now()}-${start + i}.${ext}`, mime)
      pages.push({
        index: start + i,
        url: await this.storage.getPublicUrl(key),
        width: meta.width,
        height: meta.height,
        ext,
      })
    }
    if (!pages.length) {
      throw new BadRequestException('Word 里的图片无法解析（可能是不支持的旧式图片），请另存为 PDF 后再选')
    }
    this.logger.log(`[docx-image-pages] ${source}/${id} 提取 ${images.length} 张，返回第 ${start + 1}-${start + pages.length} 张（共 ${pages.length} 页）`)
    return { total: images.length, pages }
  }

  /** 保真改写并写回。前端传 ops，服务端按序执行；图片 data 从 temp key 现读。 */
  async edit(
    userId: string,
    body: { source?: Source; doc_id?: string; ops?: DocEditOp[] & Array<{ key?: string }> },
  ): Promise<{ id: string; applied: number; paragraphs: number; images: number }> {
    const source: Source = body?.source === 'document' ? 'document' : 'library'
    if (!body?.doc_id) throw new BadRequestException('doc_id 必填')
    const ops = body?.ops
    if (!Array.isArray(ops) || !ops.length) throw new BadRequestException('ops 必须是非空数组')
    if (ops.length > 100) throw new BadRequestException('一次最多 100 个编辑操作')

    const owner = await this.loadOwner(userId, source, body.doc_id)
    if (!/\.docx$/i.test(owner.name) && !/wordprocessingml|docx/.test(owner.mime)) {
      throw new BadRequestException('该资料不是 Word(docx)，不能编辑')
    }
    const buf = await this.storage.readObject(owner.fileKey)
    if (!buf?.length) throw new BadRequestException('原文件读取失败')

    // 把前端的 add_image{key} 换成含 data 的 op（服务端现读对象，不信前端传 bytes）
    const resolved: DocEditOp[] = []
    for (const raw of ops) {
      if (raw.op === 'add_image') {
        const key = (raw as { key?: string }).key || ''
        if (!OBJECT_KEY_RE.test(key)) throw new BadRequestException('图片 key 非法')
        const data = await this.storage.readObject(key)
        if (!data?.length) throw new BadRequestException('图片读取失败')
        const ext = (data[0] === 0x89 ? 'png' : 'jpg')
        resolved.push({ op: 'add_image', key, data, ext })
      } else {
        resolved.push(raw as DocEditOp)
      }
    }

    const result = await editDocx(buf, resolved)
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const newKey = await this.storage.uploadBuffer(result.bytes, `docx-edit-${stamp}.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    await this.writeBack(userId, source, body.doc_id, newKey, result.bytes.length)
    this.logger.log(`[docx-edit] ${source}/${body.doc_id} 应用 ${result.applied} 个操作`)

    return {
      id: body.doc_id,
      applied: result.applied,
      paragraphs: result.after.paragraphs.length,
      images: result.after.images.length,
    }
  }
}
