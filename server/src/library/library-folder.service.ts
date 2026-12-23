import { Injectable } from '@nestjs/common'
import { UgcTextGuard } from '../security/ugc-text-guard.service'
import { FolderServiceCore } from '../shared/folder-service.core'
import type { LibraryFolder } from './library.types'

const TABLE = 'library_folders'
const DOCS = 'library_docs'

/**
 * 资料库文件夹（D-068 / P-030，无限层级）。
 *
 * 🔴 实现已收口到 `shared/folder-service.core.ts`（D-312 / P0-3）：本类只注入
 *    表名 / 关联资料表 / UGC tag / 日志前缀 / 提示名词，不再复制 CRUD 逻辑。
 * 🔴 资料库文件夹与导出成品文件夹是**两套独立数据**（思傅 2026-11-20 拍板），
 *    不共享表、不交叉引用；共用同一份实现只代表代码同构，不代表数据互通。
 * 🔴 本库无 RLS ⇒ 每条查询 `.eq('user_id', userId)`、删除提升顺序（D-156）、
 *    文件夹名过 UgcTextGuard 全部在 core 内保留，改规则改 core 一份即可。
 */
@Injectable()
export class LibraryFolderService extends FolderServiceCore<LibraryFolder> {
  constructor(ugc: UgcTextGuard) {
    super(ugc, {
      table: TABLE,
      docsTable: DOCS,
      ugcCreateTag: 'library_folder.create',
      ugcRenameTag: 'library_folder.rename',
      logPrefix: 'folders',
      docsNoun: '资料',
      docNotFound: '资料不存在',
    })
  }
}
