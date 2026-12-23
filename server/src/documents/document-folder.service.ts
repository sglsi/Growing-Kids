import { Injectable } from '@nestjs/common'
import { UgcTextGuard } from '../security/ugc-text-guard.service'
import { FolderServiceCore } from '../shared/folder-service.core'
import type { DocumentFolder } from './document-folder.types'

const TABLE = 'document_folders'
/** 要提升其下成品的 documents 表 */
const DOCS = 'documents'

/**
 * 导出成品文件夹（P-036 D2，无限层级）。
 *
 * 🔴 独立资料系统：本表只服务 documents（成品），与 library_folders/library_docs（原料）
 *    **不共享、不交叉引用**（思傅 2026-11-20 拍板：两套不同资料系统）。
 * 🔴 实现已收口到 `shared/folder-service.core.ts`（D-312 / P0-3）：本类只注入
 *    表名 / 关联成品表 / UGC tag / 日志前缀 / 提示名词；隔离、软删提升、层级上限、
 *    `on delete set null` 提升先于物理删除（D-156）等规则全部在 core 内一份。
 * 🔴 文件夹名是用户主动输入的短文本 ⇒ 过 UgcTextGuard（D-059 第六条入库口）。
 */
@Injectable()
export class DocumentFolderService extends FolderServiceCore<DocumentFolder> {
  constructor(ugc: UgcTextGuard) {
    super(ugc, {
      table: TABLE,
      docsTable: DOCS,
      ugcCreateTag: 'document_folder.create',
      ugcRenameTag: 'document_folder.rename',
      logPrefix: 'document-folders',
      docsNoun: '成品',
      docNotFound: '成品不存在',
    })
  }
}
