import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { StorageService } from '../storage/storage.service'
import { BlobService } from '../storage/blob.service'
import type { Document, CreateDocumentInput, DocumentQuery } from './documents.types'

const TABLE = 'documents'

/**
 * export-archive（导出归档，D-108 正名）：合成产物（PDF/DOCX）的 documents 表记录与 blob 引用 CRUD。
 * 只管「产物记录」，不负责合成（合成在 DocumentService / export-composer）；二者刻意分离，不合并。
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly storageService: StorageService,
    private readonly blobService: BlobService,
  ) {}

  /**
   * P-036 D2：按题目 ids 反查学科归属，供导出归档写 subject_id/subject_scope。
   * - 全部题属同一真实学科 ⇒ single + 该 subject_id；
   * - 跨多个学科 ⇒ mixed（虚拟"综合"，subject_id 置空，不建 subjects 行）；
   * - 无题 / 题无学科 / 查不到 ⇒ none。
   * 只读、带 user_id 隔离；失败降级返回 none（归档不能因归属查询失败而丢记录）。
   */
  async resolveSubjectScopeByQuestionIds(
    userId: string,
    ids: string[],
  ): Promise<{ subject_id: string | null; subject_scope: 'single' | 'mixed' | 'none' }> {
    const valid = (ids || []).filter((x): x is string => typeof x === 'string' && !!x)
    if (!valid.length) return { subject_id: null, subject_scope: 'none' }
    try {
      const { data, error } = await getSupabaseClient()
        .from('timeline_items')
        .select('subject_id')
        .eq('user_id', userId)
        .in('id', valid)
        .is('deleted_at', null)
      if (error) throw new Error(error.message)
      const subjectIds = new Set(
        ((data || []) as Array<{ subject_id: string | null }>)
          .map((r) => r.subject_id)
          .filter((s): s is string => !!s),
      )
      if (subjectIds.size === 1) return { subject_id: [...subjectIds][0], subject_scope: 'single' }
      if (subjectIds.size > 1) return { subject_id: null, subject_scope: 'mixed' }
      return { subject_id: null, subject_scope: 'none' }
    } catch (e) {
      console.warn('[documents] 学科归属反查失败，降级 none', (e as Error)?.message ?? e)
      return { subject_id: null, subject_scope: 'none' }
    }
  }

  async create(userId: string, input: CreateDocumentInput): Promise<Document> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .insert({
        user_id: userId,
        title: input.title,
        type: input.type,
        file_key: input.file_key,
        mime_type: input.mime_type || '',
        size_bytes: input.size_bytes || 0,
        meta: input.meta || {},
        // P-036 D2：成品管理维度。subject_scope 必填（默认 none）；
        // single 必有 subject_id，mixed/none 强制 subject_id=null（与 CHECK 约束一致）。
        subject_id: input.subject_scope === 'single' ? (input.subject_id || null) : null,
        subject_scope: input.subject_scope || 'none',
        folder_id: input.folder_id || null,
      })
      .select('*')
      .single()
    if (error) throw new Error(error.message)
    return data as unknown as Document
  }

  async list(userId: string, query: DocumentQuery = {}): Promise<{ total: number; list: Document[] }> {
    const client = getSupabaseClient()
    const page = query.page || 1
    const pageSize = query.page_size || 30
    const from = (page - 1) * pageSize
    const to = from + pageSize - 1

    let q = client
      .from(TABLE)
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .is('deleted_at', null)
    if (query.type) q = q.eq('type', query.type)
    if (query.keyword) q = q.ilike('title', `%${query.keyword}%`)
    // P-036 D2：学科/文件夹筛选。subject_id='mixed'/'none' 是虚拟值，映射到 subject_scope 列；
    // 真实 uuid 才按 subject_id 列筛。folder_id='root'/'null' 映射到 folder_id is null。
    const sid = (query.subject_id || '').trim()
    if (sid === 'mixed' || sid === 'none') q = q.eq('subject_scope', sid)
    else if (sid) q = q.eq('subject_id', sid)
    const fid = (query.folder_id || '').trim()
    if (fid === 'root' || fid === 'null') q = q.is('folder_id', null)
    else if (fid) q = q.eq('folder_id', fid)
    q = q.order('created_at', { ascending: false }).range(from, to)

    const { data, count, error } = await q
    if (error) throw new Error(error.message)
    const list = await Promise.all(
      ((data || []) as unknown as Document[]).map(async (d) => ({
        ...d,
        url: await this.storageService.getPublicUrl(d.file_key),
      })),
    )
    return { total: count || 0, list }
  }

  /**
   * P-042：导出产物编辑——读单条（user_id 隔离 + 软删过滤）。
   */
  async getForEdit(userId: string, id: string): Promise<{ id: string; title: string; file_key: string; mime_type: string }> {
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .select('id, title, file_key, mime_type')
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data || !data.file_key) throw new NotFoundException('文档不存在')
    return data as { id: string; title: string; file_key: string; mime_type: string }
  }

  /**
   * P-042：导出产物编辑后替换文件内容。user_id 隔离 + 行数校验；旧对象由 GC 回收。
   */
  async updateFile(
    userId: string,
    id: string,
    patch: { file_key: string; size_bytes: number },
  ): Promise<{ id: string }> {
    if (!patch.file_key) throw new BadRequestException('file_key 不能为空')
    if (!Number.isFinite(patch.size_bytes) || patch.size_bytes < 0) throw new BadRequestException('size_bytes 非法')
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .update({ file_key: patch.file_key, size_bytes: Math.round(patch.size_bytes) })
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文档不存在')
    return { id: data.id as string }
  }

  /** 重命名（思傅 2026-10-24：导出文档改名）。同样 user_id 隔离 + 行数校验 */
  async rename(userId: string, id: string, title: string): Promise<{ id: string; title: string }> {
    const trimmed = (title || '').trim()
    if (!trimmed) throw new BadRequestException('名称不能为空')
    if (trimmed.length > 100) throw new BadRequestException('名称过长（最多 100 个字符）')
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .update({ title: trimmed })
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id, title')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文档不存在')
    return data as { id: string; title: string }
  }

  /** 删除单个成品（D-156：物理删除；复用批量删以保证单删也释放 blob 引用） */
  async remove(userId: string, id: string): Promise<{ id: string }> {
    const r = await this.removeMany(userId, [id])
    if (!r.removed) throw new NotFoundException('文档不存在')
    return { id }
  }

  /**
   * 批量**物理删除** + 释放 blob 引用（D-156）。
   * 顺序与语义同 timeline.removeMany：delete 自带 select 拿回 hash，
   * 只对真删掉的行释放 ⇒ 重复删天然幂等，不会多减引用。
   */
  async removeMany(userId: string, ids: string[]): Promise<{ removed: number }> {
    if (!ids.length) return { removed: 0 }
    const client = getSupabaseClient()

    const { data, error } = await client
      .from(TABLE)
      .delete()
      .eq('user_id', userId)
      .in('id', ids)
      .is('deleted_at', null)
      .select('id, file_hash')
    if (error) throw new Error(error.message)

    const deleted = (data || []) as { id: string; file_hash: string | null }[]
    const hashes = Array.from(new Set(deleted.map((r) => r.file_hash).filter(Boolean) as string[]))

    // P2：批量 CAS 减引用，避免逐条 find+update 的 N+1 往返
    if (hashes.length) {
      await this.blobService.releaseMany(hashes).catch((e) =>
        console.warn('[documents] 批量释放 blob 引用失败', e),
      )
    }
    return { removed: deleted.length }
  }
}
