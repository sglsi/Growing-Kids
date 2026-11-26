import { Injectable, BadRequestException, Logger } from '@nestjs/common'
import { StorageService } from '../storage/storage.service'
import { LibraryService } from './library.service'
import { DocumentsService } from '../documents/documents.service'
import { parseDocxStructure, editDocx, type DocEditOp, type DocStructure } from '../document/ooxml-docx-edit'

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
