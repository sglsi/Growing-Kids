import { BadRequestException, NotFoundException, Logger } from '@nestjs/common'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { UgcTextGuard } from '../security/ugc-text-guard.service'

/**
 * D-312 / P0-3：资料库文件夹与导出成品文件夹的共用实现（无限层级）。
 *
 * 🔴 两套数据**仍不共享**（思傅 2026-11-20 拍板：两套不同资料系统）：
 *    表名 / 关联资料表 / 日志前缀 / UGC tag / 提示名词全部由两个薄入口注入，
 *    本文件只是「同一份实现」，不把 library_folders 与 document_folders 合成一张表。
 * 🔴 本库无 RLS：每条查询链都必须带 `.eq('user_id', userId)`（check-isolation 静态扫描）。
 * 🔴 删除是物理删除（D-156：只删 folders 表自身一行）＋先把资料与子文件夹提升到父级，
 *    **绝不删除任何资料/成品文件**。
 * 🔴 文件夹名是用户主动输入的短文本 ⇒ 过 UgcTextGuard（D-059 第六条入库口）。
 * ⛔ 改隔离条件 / 提升顺序 / 层级上限时改这一份，不要在薄入口里另写一套。
 */

export interface FolderRow {
  id: string
  user_id: string
  parent_id: string | null
  name: string
  created_at: string
}

export interface FolderServiceConfig {
  /** 文件夹表：library_folders / document_folders */
  table: string
  /** 删除时提升其下行的资料表：library_docs / documents */
  docsTable: string
  /** UGC 守卫 tag（新建 / 改名各一条，D-059 第六条入库口） */
  ugcCreateTag: string
  ugcRenameTag: string
  /** 日志前缀：folders / document-folders */
  logPrefix: string
  /** 被提升对象的名词：资料 / 成品 */
  docsNoun: string
  /** 目标资料不存在时的提示语：资料不存在 / 成品不存在 */
  docNotFound: string
}

/** 层级上限：防脏数据把「向上找祖先」变成死循环；正常家长目录远达不到 */
const MAX_DEPTH = 32

/** 文件夹名规范化：trim + 去 NUL + 长度上限（PG text 不收 U+0000，见红线） */
function normalizeName(raw: unknown): string {
  // PG text 不收 U+0000（红线）；与 public-library.ts / question-object-store.ts 同口径
  const name = String(Array.isArray(raw) ? raw[0] : raw ?? '').replace(/\u0000/g, '').trim()
  if (!name) throw new BadRequestException('文件夹名称不能为空')
  if (name.length > 60) throw new BadRequestException('文件夹名称最多 60 个字符')
  return name
}

function normalizeId(raw: unknown): string | null {
  const v = String(Array.isArray(raw) ? raw[0] : raw ?? '').trim()
  return v && v !== 'root' ? v : null
}

export class FolderServiceCore<T extends FolderRow> {
  private readonly logger = new Logger(this.constructor.name)

  constructor(
    protected readonly ugc: UgcTextGuard,
    protected readonly cfg: FolderServiceConfig,
  ) {}

  /** 列出该用户全部未删文件夹（扁平，前端按 parent_id 组树） */
  async list(userId: string): Promise<T[]> {
    const { data, error } = await getSupabaseClient()
      .from(this.cfg.table)
      .select('id, user_id, parent_id, name, created_at')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('created_at', { ascending: true })
    if (error) throw new Error(error.message)
    return (data || []) as unknown as T[]
  }

  private async owned(userId: string, id: string): Promise<T> {
    const { data, error } = await getSupabaseClient()
      .from(this.cfg.table)
      .select('id, user_id, parent_id, name, created_at')
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文件夹不存在')
    return data as unknown as T
  }

  /** 新建：parent_id 存在时必须属于本人且未删；同名同级拒绝（防误建重复目录） */
  async create(userId: string, nameRaw: unknown, parentRaw: unknown): Promise<T> {
    const name = normalizeName(nameRaw)
    await this.ugc.assertAllowed(userId, [name], { scene: 1, tag: this.cfg.ugcCreateTag })
    const parentId = normalizeId(parentRaw)
    if (parentId) await this.owned(userId, parentId)

    const siblings = await this.list(userId)
    if (siblings.some((f) => (f.parent_id ?? null) === parentId && f.name === name)) {
      throw new BadRequestException('同级已有同名文件夹')
    }

    const { data, error } = await getSupabaseClient()
      .from(this.cfg.table)
      .insert({ user_id: userId, parent_id: parentId, name })
      .select('id, user_id, parent_id, name, created_at')
      .single()
    if (error) throw new Error(error.message)
    return data as unknown as T
  }

  /** 改名：同级重名拒绝 */
  async rename(userId: string, id: string, nameRaw: unknown): Promise<T> {
    const folder = await this.owned(userId, id)
    const name = normalizeName(nameRaw)
    if (name === folder.name) return folder
    await this.ugc.assertAllowed(userId, [name], { scene: 1, tag: this.cfg.ugcRenameTag })

    const siblings = await this.list(userId)
    if (siblings.some((f) => f.id !== id && (f.parent_id ?? null) === (folder.parent_id ?? null) && f.name === name)) {
      throw new BadRequestException('同级已有同名文件夹')
    }
    const { data, error } = await getSupabaseClient()
      .from(this.cfg.table)
      .update({ name })
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id, user_id, parent_id, name, created_at')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文件夹不存在')
    return data as unknown as T
  }

  /**
   * 移动文件夹（换父级）。
   * 🔴 循环引用：沿新父级的 parent 链向上走，若遇到自己 ⇒ 拒绝；
   *    链长超过 MAX_DEPTH 也拒绝（脏数据保护，不当成正常层级限制）。
   */
  async move(userId: string, id: string, parentRaw: unknown): Promise<T> {
    const folder = await this.owned(userId, id)
    const parentId = normalizeId(parentRaw)
    if (parentId === id) throw new BadRequestException('不能把文件夹放到自己下面')
    if (parentId) {
      const all = await this.list(userId)
      const byId = new Map(all.map((f) => [f.id, f]))
      let cursor: string | null = parentId
      for (let depth = 0; cursor && depth <= MAX_DEPTH; depth++) {
        if (cursor === id) throw new BadRequestException('不能把文件夹放到它自己的子目录下')
        const p: T | undefined = byId.get(cursor)
        if (!p) throw new BadRequestException('目标文件夹不存在')
        cursor = p.parent_id ?? null
      }
      if (cursor) throw new BadRequestException('目录层级异常，请检查后重试')
    }
    const { data, error } = await getSupabaseClient()
      .from(this.cfg.table)
      .update({ parent_id: parentId })
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id, user_id, parent_id, name, created_at')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文件夹不存在')
    return data as unknown as T
  }

  /**
   * 删除文件夹（D-156：物理删除）：其下资料与子文件夹一律**提升到被删文件夹的父级**，
   * 不删除任何文件、不递归删除子树（家长整理目录时最容易误删的就是这里）。
   *
   * 提升必须在 DELETE 之前做完：表上 `parent_id` / `folder_id` 都是
   * `on delete set null`，直接删会让子级掉到根目录、孙级关系错乱。
   */
  async remove(userId: string, id: string): Promise<{ id: string; promoted_docs: number; promoted_folders: number }> {
    const folder = await this.owned(userId, id)
    const parentId = folder.parent_id ?? null
    const client = getSupabaseClient()

    // 子文件夹提升（只改直接子级，孙级仍挂在子文件夹下，树不塌）
    const { data: children, error: ce } = await client
      .from(this.cfg.table)
      .select('id')
      .eq('user_id', userId)
      .eq('parent_id', id)
      .is('deleted_at', null)
    if (ce) throw new Error(ce.message)
    if (children?.length) {
      const { error } = await client
        .from(this.cfg.table)
        .update({ parent_id: parentId })
        .eq('user_id', userId)
        .eq('parent_id', id)
        .is('deleted_at', null)
      if (error) throw new Error(error.message)
    }

    // 资料提升到父级（folder_id=NULL 即根目录/未归类）
    const { data: docs, error: de } = await client
      .from(this.cfg.docsTable)
      .select('id')
      .eq('user_id', userId)
      .eq('folder_id', id)
      .is('deleted_at', null)
    if (de) throw new Error(de.message)
    if (docs?.length) {
      const { error } = await client
        .from(this.cfg.docsTable)
        .update({ folder_id: parentId })
        .eq('user_id', userId)
        .eq('folder_id', id)
        .is('deleted_at', null)
      if (error) throw new Error(error.message)
    }

    const { data, error } = await client
      .from(this.cfg.table)
      .delete()
      .eq('user_id', userId)
      .eq('id', id)
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文件夹不存在')
    this.logger.log(`[${this.cfg.logPrefix}] 删除 ${id}：提升 ${docs?.length || 0} 份${this.cfg.docsNoun} / ${children?.length || 0} 个子文件夹`)
    return { id, promoted_docs: docs?.length || 0, promoted_folders: children?.length || 0 }
  }

  /** 把资料移入/移出文件夹：校验目标文件夹属于本人 */
  async moveDoc(userId: string, docId: string, folderRaw: unknown): Promise<{ id: string; folder_id: string | null }> {
    const folderId = normalizeId(folderRaw)
    if (folderId) await this.owned(userId, folderId)
    const { data, error } = await getSupabaseClient()
      .from(this.cfg.docsTable)
      .update({ folder_id: folderId })
      .eq('user_id', userId)
      .eq('id', docId)
      .is('deleted_at', null)
      .select('id, folder_id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException(this.cfg.docNotFound)
    return data as { id: string; folder_id: string | null }
  }

  /** 给上传/合成链路用：folder_id 合法才回传，非法直接 400（不静默丢到根目录） */
  async assertFolder(userId: string, folderRaw: unknown): Promise<string | null> {
    const id = normalizeId(folderRaw)
    if (!id) return null
    await this.owned(userId, id)
    return id
  }
}
