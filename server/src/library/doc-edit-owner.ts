import type { LibraryService } from './library.service'
import type { DocumentsService } from '../documents/documents.service'

/**
 * D-312 / P0-3：资料库 / 导出成品两套内容的「编辑归属读取 + 写回」共用段。
 *
 * `library-docx-edit.service.ts` 与 `library-file-edit.service.ts` 原各写一份
 * `loadOwner` / `writeBack` / `OBJECT_KEY_RE` / `Source`（逐字相同）。
 * 🔴 两表物理隔离（library_docs / documents）由注入的 service 保留：
 *    读取只走 `getForEdit(user_id 隔离)`，写回只走 `updateFile(user_id 隔离)`，
 *    ⛔ 不信任前端传的 file_key，⛔ 不在这里合并两张表的查询。
 */

/** 与 D-063 一致的对象 key 白名单（内容寻址 hash，不可枚举） */
export const OBJECT_KEY_RE = /^(?:tmp|blobs|raw)\/[A-Za-z0-9._/-]+$/

export type EditSource = 'library' | 'document'

export interface EditOwner {
  fileKey: string
  name: string
  mime: string
}

/** 只要求用到的两个方法，两个 service 均满足（structural typing） */
export interface EditOwnerDeps {
  library: Pick<LibraryService, 'getForEdit' | 'updateFile'>
  documents: Pick<DocumentsService, 'getForEdit' | 'updateFile'>
}

/** 按 source 取归属记录（library 取 name，document 取 title） */
export async function loadEditOwner(
  deps: EditOwnerDeps,
  userId: string,
  source: EditSource,
  id: string,
): Promise<EditOwner> {
  if (source === 'document') {
    const d = await deps.documents.getForEdit(userId, id)
    return { fileKey: d.file_key, name: d.title, mime: d.mime_type }
  }
  const d = await deps.library.getForEdit(userId, id)
  return { fileKey: d.file_key, name: d.name, mime: d.mime_type }
}

/** 把新对象 key / 字节数写回同一条记录（按 source 落 library_docs 或 documents） */
export async function writeBackEditOwner(
  deps: EditOwnerDeps,
  userId: string,
  source: EditSource,
  id: string,
  fileKey: string,
  size: number,
): Promise<void> {
  if (source === 'document') {
    await deps.documents.updateFile(userId, id, { file_key: fileKey, size_bytes: size })
    return
  }
  await deps.library.updateFile(userId, id, { file_key: fileKey, size_bytes: size })
}
