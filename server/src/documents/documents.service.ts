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

  async remove(userId: string, id: string): Promise<{ id: string }> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .update({ deleted_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('id', id)
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文档不存在')
    return { id }
  }

  async removeMany(userId: string, ids: string[]): Promise<{ removed: number }> {
    if (!ids.length) return { removed: 0 }
    const client = getSupabaseClient()

    // 先查 hash（软删前），再软删，最后释放引用 —— 归零的 blob 才进待回收队列
    const { data: pending } = await client
      .from(TABLE)
      .select('id, file_hash')
      .eq('user_id', userId)
      .in('id', ids)
      .is('deleted_at', null)
    const hashes = Array.from(
      new Set(((pending || []) as { file_hash: string | null }[]).map((r) => r.file_hash).filter(Boolean) as string[]),
    )

    const { data, error } = await client
      .from(TABLE)
      .update({ deleted_at: new Date().toISOString() })
      .eq('user_id', userId)
      .in('id', ids)
      .is('deleted_at', null)
      .select('id')
    if (error) throw new Error(error.message)

    for (const h of hashes) {
      await this.blobService.release(h).catch((e) =>
        console.warn('[documents] 释放 blob 引用失败', h, e),
      )
    }
    return { removed: (data || []).length }
  }
}
