import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { StorageService } from '../storage/storage.service'
import { BlobService } from '../storage/blob.service'
import { BaiduNetdiskService } from '../storage/baidu-netdisk.service'
import { extractDocContent } from '../ocr/pdf-tool'
import { gradeSpread, normalizeGrade } from '../shared/grade'
import { buildKeywordOrFilter } from '../shared/search-keyword'
import { LibraryFolderService } from './library-folder.service'
import {
  LIBRARY_SOURCE_PAPER, LIBRARY_SOURCE_PAPER_TAG,
  type LibraryDoc, type CreateLibraryDocDto, type CreateLibrarySourceDto, type LibraryQuery,
} from './library.types'

const TABLE = 'library_docs'

/** 能抽文字层的类型（老 .doc 二进制 pdf_tool 解不了，只按文件名检索） */
const TEXT_EXTS = new Set(['pdf', 'docx', 'txt', 'md'])
/** 单文件抽取上限：再大就不值得为一次检索解包 */
const MAX_TEXT_BYTES = Number(process.env.LIBRARY_TEXT_MAX_BYTES ?? 40 * 1024 * 1024)
/** 正文截断长度（够做关键词匹配即可，不当正文库用） */
const MAX_TEXT_CHARS = Number(process.env.LIBRARY_TEXT_MAX_CHARS ?? 200_000)

/**
 * D-133 / P-046：自有资料的隐藏 OCR 检索层（0039）。
 * 默认关：0039 未迁移的环境不能因为多查一列 `ocr_text` 就让资料库整页 500；
 * 生产在迁移 + 独立侧车就位后置 1。开关只影响「多一路检索 / 入队」，不改判定层。
 */
const OCR_INDEX_ENABLED = process.env.LIBRARY_OCR_INDEX_ENABLED === '1'
const OCR_TEXT_LIMIT = Number(process.env.LIBRARY_OCR_TEXT_MAX_CHARS ?? 200_000)
/**
 * P-065 / D-172：OCR 补索引只在低峰窗口跑（与 `library-ocr-index.service` 同一组 env）。
 * 前端要说「什么时候能好」，必须读同一份配置，不能在前端写死 22:00。
 */
const OCR_WINDOW = (() => {
  const p = (n: number) => String(n).padStart(2, '0')
  const from = p(Number(process.env.LIBRARY_OCR_WINDOW_START ?? 22))
  const to = p(Number(process.env.LIBRARY_OCR_WINDOW_END ?? 6))
  return `${from}:00–${to}:00`
})()

/** 网盘文件名非法字符（百度网盘不接受，且 Windows 端同步时也会炸） */
function sanitizeFileName(name: string): string {
  const base = (name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim()
  return (base || '未命名资料').slice(0, 100)
}

/** 资料库：外部文档（上传的 PDF/Word/TXT 等） */
@Injectable()
export class LibraryService {
  private readonly logger = new Logger(LibraryService.name)

  constructor(
    private readonly storageService: StorageService,
    private readonly blobService: BlobService,
    private readonly netdisk: BaiduNetdiskService,
    private readonly folders: LibraryFolderService,
  ) {}

  /**
   * 资料库列表（`P-005` 起支持按年级检索）。
   *
   * 年级语义与题目完全一致（见 `timeline.service.ts` 同名注释）：
   *   本年级精确命中 > 0 ⇒ 只给本年级（+ 存量未标注兜底），**不扩散**；
   *   本年级 0 命中 ⇒ 按 `gradeSpread()` 依次 ±1 → ±2；
   *   未传 grade ⇒ 不加任何年级条件，全量返回（绝不拦截）。
   */
  async list(userId: string, query: LibraryQuery): Promise<{
    list: LibraryDoc[]
    total: number
    page: number
    page_size: number
    grade_scope?: { requested: number; used: number[]; spread: boolean }
  }> {
    const client = getSupabaseClient()
    const page = Math.max(1, query.page || 1)
    const pageSize = Math.min(100, query.page_size || 20)
    const from = (page - 1) * pageSize
    const to = from + pageSize - 1

    // D-068：按文件夹过滤。
    // 🔴 0033 未执行时 library_docs 还没有 folder_id 列 ⇒ **只有显式传了才加条件**，
    //    不传时保持与旧客户端/检索链路完全一致的「全量」口径，绝不静默改默认行为。
    //    'root' / 'null' = 未归类（folder_id is null）；具体 id = 该文件夹直属资料。
    const folderFilter = (() => {
      const raw = (query.folder_id ?? '').trim()
      if (!raw) return undefined
      return raw === 'root' || raw === 'null' ? '__root__' : raw
    })()

    // 与年级无关的公共条件（取数据与数命中共用同一份，避免两处漂移）
    const applyCommon = (q: any): any => {
      let out = q.eq('user_id', userId).is('deleted_at', null)
      if (folderFilter === '__root__') out = out.is('folder_id', null)
      else if (folderFilter) out = out.eq('folder_id', folderFilter)
      if (query.subject_id) out = out.eq('subject_id', query.subject_id)
      // 关键词同时搜文件名与正文（思傅 2026-11-03：资料库也要能搜内容）。
      // 正文是入库时抽好的 text_content，命中后前端照常打开原文件。
      if (query.keyword) {
        // D-334：与复习本共用同一套关键词归一化（形近字变体 + PostgREST 语法字符安全化），
        // 避免搜「一次函数」错过 OCR 存成「—次函数」的正文。
        // D-133：ocr_text 是**本用户自有资料的隐藏检索文本**，只在这里参与「资料库搜索」；
        // 不进 answer-search / question-match（判定层一行未动），公共库 netdisk_files 也不参与。
        const fields = OCR_INDEX_ENABLED
          ? ['name', 'text_content', 'ocr_text']
          : ['name', 'text_content']
        const orFilter = buildKeywordOrFilter(fields, query.keyword)
        if (orFilter) out = out.or(orFilter)
      }
      return out
    }

    const runList = async (gradeFilter: number[] | null): Promise<{ rows: LibraryDoc[]; total: number }> => {
      // check-isolation-ignore: 隔离在 applyCommon 首句 .eq('user_id', userId)，静态扫描看不出间接链
      let q: any = applyCommon(client.from(TABLE).select('*, subjects:subject_id(id, name, color)', { count: 'exact' }))
      if (gradeFilter && gradeFilter.length) {
        q = q.or(`grade.in.(${gradeFilter.join(',')}),grade.is.null`)
      }
      const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to)
      if (error) throw new Error(error.message)
      return { rows: (data || []) as unknown as LibraryDoc[], total: count || 0 }
    }

    /** 本年级精确命中数（不含 NULL 兜底）—— 扩散判据；失败按 0 处理（宁可多扩一档） */
    const countOwnGrade = async (grade: number): Promise<number> => {
      // check-isolation-ignore: 隔离在 applyCommon 首句 .eq('user_id', userId)，静态扫描看不出间接链
      const q: any = applyCommon(client.from(TABLE).select('id', { count: 'exact', head: true }))
      const { count, error } = await q.eq('grade', grade)
      if (error) {
        this.logger.warn(`[library] 年级命中数查询失败，按 0 处理：${error.message}`)
        return 0
      }
      return count || 0
    }

    const wantGrade = normalizeGrade(query.grade)
    if (wantGrade === null) {
      const outcome = await runList(null)
      return { list: outcome.rows, total: outcome.total, page, page_size: pageSize }
    }
    const own = await countOwnGrade(wantGrade)
    const used = own > 0 ? [wantGrade] : gradeSpread(wantGrade)
    const outcome = await runList(used)
    return {
      list: outcome.rows,
      total: outcome.total,
      page,
      page_size: pageSize,
      grade_scope: { requested: wantGrade, used, spread: used.length > 1 },
    }
  }

  /**
   * #121：按内容指纹查该用户**已存在**的文档条目（同文件去重）。
   * 语义与 timeline.findByHash 一致，见其注释；查重失败同样 best-effort 退化为「没存过」。
   * D-156：只查活行，回收站概念已取消。
   */
  async findByHash(
    userId: string,
    fileHash: string,
  ): Promise<{ item: LibraryDoc; inTrash: boolean } | null> {
    if (!fileHash) return null
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select('*, subjects:subject_id(id, name, color)')
      .eq('user_id', userId)
      .eq('file_hash', fileHash)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) {
      console.error('[library] 按指纹查重失败（按未存过处理）:', fileHash.slice(0, 12), error.message)
      return null
    }
    if (!data) return null
    // D-156：恒为 false，保留字段只为不动上传接口的对外契约
    return { item: data as unknown as LibraryDoc, inTrash: false }
  }

  /**
   * 用户当前年级（仅供新建资料的快照）。失败返回 null，不抛错——
   * 年级是归档标签，取不到不该让「保存资料」失败（与 timeline.ownerGrade 同口径）。
   */
  private async ownerGrade(userId: string): Promise<number | null> {
    try {
      const { data, error } = await getSupabaseClient()
        .from('users')
        .select('grade')
        .eq('id', userId)
        .maybeSingle()
      if (error) return null
      return normalizeGrade((data as { grade?: number | null } | null)?.grade ?? null)
    } catch {
      /* 取不到按未标注处理 */
      return null
    }
  }

  /**
   * D-286：整图登记为「母卷/来源图」（思傅 2026-12-19 按 Option A）。
   * 只落资料库（source=paper_source、tag=母卷），⛔ 不建 timeline 条目 ⇒
   * 不进最近题目/复习本计数/汇总打印；拆分出的题目只引用它作来源/裁图源。
   * 幂等：同一用户同一 file_key 已有母卷直接复用（同一张卷反复保存不会刷多条）。
   */
  async createSource(userId: string, dto: CreateLibrarySourceDto): Promise<LibraryDoc> {
    const fileKey = String(dto?.file_key ?? '').trim()
    if (!fileKey) throw new BadRequestException('母卷缺少 file_key')
    const client = getSupabaseClient()
    const { data: hit } = await client
      .from(TABLE)
      .select('*, subjects:subject_id(id, name, color)')
      .eq('user_id', userId)
      .eq('file_key', fileKey)
      .eq('source', LIBRARY_SOURCE_PAPER)
      .is('deleted_at', null)
      .maybeSingle()
    if (hit) return hit as unknown as LibraryDoc
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
    return this.create(userId, {
      name: (typeof dto.name === 'string' && dto.name.trim()) || `母卷 · ${stamp}`,
      file_key: fileKey,
      thumb_key: dto.thumb_key,
      mime_type: dto.mime_type ?? '',
      width: dto.width,
      height: dto.height,
      size_bytes: dto.size_bytes,
      file_hash: dto.file_hash,
      source: LIBRARY_SOURCE_PAPER,
      tags: [LIBRARY_SOURCE_PAPER_TAG],
      folder_id: dto.folder_id ?? null,
    })
  }

  async create(userId: string, dto: CreateLibraryDocDto): Promise<LibraryDoc> {
    if (!dto.file_key) throw new BadRequestException('文档缺少 file_key')
    // 年级：显式给值以它为准（含 null），未给则取用户当前年级做**快照**（P-005 决策 4）
    if (dto.grade !== undefined && dto.grade !== null && normalizeGrade(dto.grade) === null) {
      throw new BadRequestException('grade 必须是 1-12 的整数或 null')
    }
    const grade = dto.grade !== undefined ? normalizeGrade(dto.grade) : await this.ownerGrade(userId)
    const client = getSupabaseClient()
    // D-068：只在显式给了 folder_id 时才写该列 —— 0033 未执行的库不能因为新代码而入库失败。
    // 传 null 表示「根目录」，此时也不写（列默认 NULL），保持旧行为。
    // 归属必须校验：无 RLS，不能让任何人往别人的文件夹里塞资料。
    const folderId = await this.folders.assertFolder(userId, dto.folder_id)
    const { data, error } = await client
      .from(TABLE)
      .insert({
        user_id: userId,
        ...(folderId ? { folder_id: folderId } : {}),
        name: dto.name || '未命名文档',
        file_key: dto.file_key,
        thumb_key: dto.thumb_key ?? null,
        subject_id: dto.subject_id ?? null,
        mime_type: dto.mime_type ?? '',
        width: dto.width ?? null,
        height: dto.height ?? null,
        size_bytes: dto.size_bytes ?? 0,
        file_hash: dto.file_hash ?? null,
        source: dto.source ?? 'upload',
        tags: dto.tags ?? [],
        grade,
      })
      .select('*, subjects:subject_id(id, name, color)')
      .single()
    if (error) throw new Error(error.message)
    const doc = data as unknown as LibraryDoc

    // 网盘归档（思傅 2026-10-24：资料库归到百度网盘 /学生/GrowingKids资料库）
    // best-effort + 不 await：网盘慢/不可用绝不拖慢「保存资料」的响应，更不许让保存失败。
    void this.syncToNetdisk(userId, doc.id, dto.file_key, doc.name)

    // 正文抽取（思傅 2026-11-03：资料库要能搜内容，不能只按文件名搜）
    // 同样 best-effort + 不 await：抽正文可能要几秒，不该让「保存」等它。
    // 抽不到就保持 pending/none，列表仍可按文件名搜到这条。
    void this.indexText(userId, doc.id, dto.file_key, doc.name, doc.mime_type ?? undefined)

    // D-133 / P-046：自有图片/扫描件进低峰 OCR 队列（best-effort，绝不影响「保存成功」）。
    // 只入队本用户刚建的 library_docs；公共库 netdisk_files 没有任何入口走这里。
    if (OCR_INDEX_ENABLED) void this.enqueueOcr(userId, doc.id)

    return doc
  }

  /**
   * 入队一份自有资料的低峰 OCR 补索引；唯一索引保证同一份资料不会重复排队。
   * 返回「队列里确实有一条」——重复入队（已有 pending/running）也算 true。
   */
  async enqueueOcr(userId: string, docId: string): Promise<boolean> {
    const client = getSupabaseClient()
    const { error } = await client.from('library_ocr_jobs').insert({
      user_id: userId,
      library_doc_id: docId,
      status: 'pending',
      attempts: 0,
      error: null,
      updated_at: new Date().toISOString(),
    })
    // 唯一索引 pending/running 去重；重复入队报错即「已有任务」，不是故障。
    if (!error) return true
    if (/duplicate key|unique constraint/i.test(error.message)) return true
    this.logger.warn(`[library] OCR 补索引入队失败：${docId} — ${error.message}`)
    return false
  }

  /**
   * Q4①：用户在识别功能里校对并接受后，把校对文本回写为可信检索层。
   * 🔴 这里写的是**用户确认过的文本**，不是机器 OCR；前端展示的也是这份，机器层永不展示。
   */
  async markOcrReviewed(userId: string, docId: string, text: string): Promise<void> {
    const clean = String(text ?? '').replace(/\0/g, '').trim().slice(0, OCR_TEXT_LIMIT)
    if (!clean) throw new BadRequestException('校对后的内容不能为空')
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .update({
        ocr_text: clean,
        ocr_status: 'indexed',
        ocr_source: 'reviewed',
        ocr_updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .eq('id', docId)
      .is('deleted_at', null)
      .select('id')
    if (error) throw new Error(error.message)
    if (!data?.length) throw new NotFoundException('资料不存在或已删除')
    // 已校对 ⇒ 队列里若还挂着机器任务，标记 done，避免后来又用 machine 覆盖。
    await client
      .from('library_ocr_jobs')
      .update({ status: 'done', updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('library_doc_id', docId)
      .in('status', ['pending', 'running'])
  }

  /**
   * 抽正文并落 `text_content`（best-effort，失败绝不影响入库）。
   *
   * 口径与网盘侧一致（`netdisk-search` 的 ensureText）：
   *   · 只抽文字层（`textOnly`），扫描页不渲染——那是 OCR 的活，26s/页 不适合放在入库路径；
   *   · 全篇几乎没字 ⇒ 标 `none`（扫描版），列表不把它当成「空文档」；
   *   · 类型不支持 ⇒ `skipped`，超大 ⇒ `too_big`，都不再重试。
   */
  private async indexText(
    userId: string,
    id: string,
    fileKey: string,
    name: string,
    mimeType?: string,
  ): Promise<string> {
    const client = getSupabaseClient()
    const ext = ((name.match(/\.([A-Za-z0-9]{1,8})$/) || [, ''])[1] || '').toLowerCase()
    const update = (patch: Record<string, unknown>) =>
      client
        .from(TABLE)
        .update({ ...patch, text_updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('id', id)

    try {
      if (!TEXT_EXTS.has(ext)) {
        await update({ text_status: 'skipped', text_content: null })
        return 'skipped'
      }
      const buf = await this.storageService.readObject(fileKey)
      if (!buf || buf.length === 0) {
        await update({ text_status: 'none', text_content: null })
        return 'none'
      }
      if (buf.length > MAX_TEXT_BYTES) {
        await update({ text_status: 'too_big', text_content: null })
        return 'too_big'
      }

      let text = ''
      if (ext === 'txt' || ext === 'md') {
        text = buf.toString('utf8')
      } else {
        const out = await extractDocContent({
          kind: ext === 'pdf' ? 'pdf' : 'docx',
          content: buf,
          textOnly: true,
          maxPages: 200,
          timeoutMs: 60_000,
        })
        if (!out.ok || !out.data) {
          this.logger.warn(`[library] 抽正文失败（${out.reason}）：${name} ${out.detail || ''}`)
          // 🔴 环境类失败（没装 python / 脚本缺失 / 超时）**不许**记 none：
          //    none 的意思是「确认这份文档没有文字层」，记错了就再也不会重试，
          //    等于把一份好文档永久判成没法搜。这类失败保持 pending，下次重试。
          if (out.reason === 'no-python' || out.reason === 'no-script' || out.reason === 'timeout') {
            await update({ text_status: 'pending' })
            return 'pending'
          }
          await update({ text_status: 'none', text_content: null })
          return 'none'
        }
        text = out.data.pages.map((p) => p.text).filter(Boolean).join('\n')
      }

      const meaningful = text.replace(/\s+/g, '').length
      if (meaningful < 20) {
        // 扫描版 PDF / 空文档：记 none，避免以后反复抽
        await update({ text_status: 'none', text_content: null })
        return 'none'
      }
      await update({ text_status: 'ok', text_content: text.slice(0, MAX_TEXT_CHARS) })
      return 'ok'
    } catch (e) {
      // best-effort 但不许静默：抽不到正文要留痕，否则「搜不到」永远查不出原因。
      // 状态保持 pending（可重试），不要记 none —— 异常多半是环境问题，不是文档没字。
      this.logger.warn(`[library] 抽正文异常：${name} — ${e instanceof Error ? e.message : e}`)
      try {
        await update({ text_status: 'pending' })
      } catch { /* 状态回写失败不影响入库结果 */ }
      return 'pending'
    }
  }

  /**
   * 补抽历史资料的正文（`POST /api/library/index-text`）。
   *
   * 存在的理由：`indexText` 只在入库时跑一次，迁移 0023 之前的存量文档
   * `text_status` 全是默认值 `pending`，不补就永远搜不到内容。
   * 也用于「抽失败想重来」——`force=true` 连 ok/none 一起重抽。
   *
   * 一次只处理 `limit` 条（默认 50），避免一个请求跑十几分钟；
   * 返回剩余条数，前端/运维按需再调。
   */
  async reindexText(
    userId: string,
    opts: { force?: boolean; limit?: number } = {},
  ): Promise<{ processed: number; ok: number; none: number; skipped: number; remaining: number }> {
    const client = getSupabaseClient()
    const limit = Math.max(1, Math.min(200, opts.limit ?? 50))
    let q = client
      .from(TABLE)
      .select('id, name, file_key, mime_type')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(limit)
    // force 时不看状态；否则只补「还没抽过」的
    if (!opts.force) q = q.eq('text_status', 'pending')
    const { data, error } = await q
    if (error) throw new Error(error.message)

    const rows = (data || []) as { id: string; name: string; file_key: string; mime_type: string | null }[]
    let ok = 0
    let none = 0
    let skipped = 0
    // P2 N+1 修复（2026-11-24）：原实现每条额外查 2 次 textStatusOf（before/after），
    // 50 条 = 100 次往返，且两个 none 分支结果完全一样（冗余）。
    // 现在 indexText 直接返回本条最终状态，批量补抽从 3N 次往返降到 N 次。
    for (const r of rows) {
      const status = await this.indexText(userId, r.id, r.file_key, r.name, r.mime_type ?? undefined)
      if (status === 'ok') ok++
      else if (status === 'skipped') skipped++
      else none++
    }

    const { count } = await client
      .from(TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('deleted_at', null)
      .eq('text_status', 'pending')

    return { processed: rows.length, ok, none, skipped, remaining: count ?? 0 }
  }

  /**
   * 单条资料「现在就给我建索引」（P-065 / D-172）。
   *
   * 为什么要有：`indexText` 只在入库时跑一次。用户上传完看到「内容还没有文字索引」
   * 却没有任何按钮能推动它，只能等工程侧手工调批量接口——把「补索引」做成用户能力。
   *
   * 两条路分工（差别是耗时，不能混）：
   *   · 文字层（PDF/Word/TXT）：同步抽，几秒出结果，抽到当场能搜；
   *   · 图片 / 没有文字层的扫描件：26s/页，**绝不能挂在 HTTP 请求里**，转夜间 OCR 队列。
   *
   * 返回结构化状态，文案由前端决定（不在后端拼中文，免得同一件事两处维护）。
   */
  async reindexOne(userId: string, docId: string): Promise<{
    status: 'already' | 'ok' | 'queued' | 'none' | 'skipped' | 'too_big' | 'pending'
    ocr_queued: boolean
    window: string
  }> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select('id, name, file_key, mime_type, text_status, ocr_status, ocr_source')
      .eq('user_id', userId)
      .eq('id', docId)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('资料不存在或已删除')
    const doc = data as {
      id: string; name: string; file_key: string; mime_type: string | null
      text_status: string | null; ocr_status: string | null; ocr_source: string | null
    }

    // OCR 文本已经落库（reviewed 是用户校对的可信层，machine 也能搜）⇒ 没有可做的，
    // 重跑只会覆盖已有文本、白烧一夜的识别配额
    if (doc.ocr_status === 'indexed') {
      return { status: 'already', ocr_queued: false, window: OCR_WINDOW }
    }

    const mime = String(doc.mime_type || '').toLowerCase()
    const ext = ((doc.name.match(/\.([A-Za-z0-9]{1,8})$/) || [, ''])[1] || '').toLowerCase()
    const isImage = mime.startsWith('image/')
    const isPdf = mime.includes('pdf') || ext === 'pdf'

    // 图片没有文字层可抽，直接排队
    if (isImage) {
      const queued = await this.enqueueOcrIfEnabled(userId, docId)
      return { status: queued ? 'queued' : 'none', ocr_queued: queued, window: OCR_WINDOW }
    }
    if (!TEXT_EXTS.has(ext)) {
      return { status: 'skipped', ocr_queued: false, window: OCR_WINDOW }
    }

    // 用户按下这个按钮 = 「不管上次什么状态，再来一次」，所以 force
    const st = await this.indexText(userId, docId, doc.file_key, doc.name, doc.mime_type ?? undefined)
    if (st === 'ok') return { status: 'ok', ocr_queued: false, window: OCR_WINDOW }
    if (st === 'too_big' || st === 'skipped') {
      return { status: st as 'too_big' | 'skipped', ocr_queued: false, window: OCR_WINDOW }
    }
    // none = 已确认没有文字层（扫描件）⇒ 只有 PDF 值得再走 OCR
    if (st === 'none') {
      const queued = isPdf ? await this.enqueueOcrIfEnabled(userId, docId) : false
      return { status: queued ? 'queued' : 'none', ocr_queued: queued, window: OCR_WINDOW }
    }
    // pending = 抽取环境出问题（没装 python / 超时），排队也没用，让用户稍后重试
    return { status: 'pending', ocr_queued: false, window: OCR_WINDOW }
  }

  /** 队列开关关掉时不要给出「已排队」的假承诺——那会让用户白等一夜。 */
  async enqueueOcrIfEnabled(userId: string, docId: string): Promise<boolean> {
    if (!OCR_INDEX_ENABLED) return false
    try {
      return await this.enqueueOcr(userId, docId)
    } catch (e) {
      this.logger.warn(`[library] OCR 入队异常：${docId} — ${e instanceof Error ? e.message : e}`)
      return false
    }
  }

  /**
   * 把资料库文件同步一份到百度网盘（异步、best-effort）。
   *
   * ⚠️ 只写副本：主存储仍是本地/Supabase（file_key 不变），网盘只做归档，
   *    原因见 migrations/0015_library_netdisk_path.sql 的表注释（网盘读取要换 dlink、限速、8h 有效期）。
   * ⚠️ 任何一步失败都必须 console.error 打全错（best-effort 的 catch 静默吞错是本项目反复踩过的坑）。
   */
  private async syncToNetdisk(
    userId: string,
    id: string,
    fileKey: string,
    name: string,
  ): Promise<void> {
    try {
      if ((process.env.LIBRARY_NETDISK_SYNC || 'false') !== 'true') return
      if (!this.netdisk.enabled()) {
        this.logger.debug(`[library] 网盘同步未启用（缺 ${this.netdisk.missingKeys().join(' / ')}）`)
        return
      }
      if (!fileKey) return
      const buf = await this.storageService.readObject(fileKey)
      if (!buf || buf.length === 0) {
        console.error('[library] 网盘同步跳过：读取源对象为空', { id, fileKey })
        return
      }
      const path = await this.netdisk.upload(sanitizeFileName(name), buf)
      const { error } = await getSupabaseClient()
        .from(TABLE)
        .update({ netdisk_path: path })
        .eq('user_id', userId)
        .eq('id', id)
      if (error) throw new Error(error.message)
      this.logger.log(`[library] 已归档到网盘：${path}`)
    } catch (e) {
      console.error('[library] 网盘归档失败（不影响资料库本身）', { id, fileKey }, e)
    }
  }

  /**
   * 更新资料库条目（重命名 + 归属学科，思傅 2026-10-24）。
   * 同样 user_id 隔离 + 行数校验；subject_id 传 null/'' = 未分类，
   * 传 id 时校验该学科存在且属于本人（防越权绑定到别人学科）。
   */
  async update(
    userId: string,
    id: string,
    patch: { name?: string; subject_id?: string | null; grade?: number | null; folder_id?: string | null },
  ): Promise<{ id: string; name: string; subject_id: string | null; grade: number | null; folder_id?: string | null }> {
    const client = getSupabaseClient()
    const upd: Record<string, unknown> = {}
    if (patch.name !== undefined) {
      const trimmed = (patch.name || '').trim()
      if (!trimmed) throw new BadRequestException('名称不能为空')
      if (trimmed.length > 100) throw new BadRequestException('名称过长（最多 100 个字符）')
      upd.name = trimmed
    }
    if (patch.subject_id !== undefined) {
      const sid = patch.subject_id === '' ? null : patch.subject_id
      if (sid !== null) {
        const { data: subj, error: se } = await client
          .from('subjects')
          .select('id')
          .eq('user_id', userId)
          .eq('id', sid)
          .maybeSingle()
        if (se) throw new Error(se.message)
        if (!subj) throw new BadRequestException('学科不存在或不属于本人')
      }
      upd.subject_id = sid
    }
    // 年级可手改（标错了能修）；null = 取消标注，非法值 400
    if (patch.grade !== undefined) {
      if (patch.grade !== null && normalizeGrade(patch.grade) === null) {
        throw new BadRequestException('grade 必须是 1-12 的整数或 null')
      }
      upd.grade = normalizeGrade(patch.grade)
    }
    // D-068：移动资料到文件夹。null / 'root' = 移回根目录（未归类）。
    // 只在显式传了才写该列（0033 未执行的库保持旧行为）；目标文件夹必须属于本人。
    if (patch.folder_id !== undefined) {
      upd.folder_id = await this.folders.assertFolder(userId, patch.folder_id)
    }
    if (Object.keys(upd).length === 0) throw new BadRequestException('没有需要更新的字段')

    const { data, error } = await client
      .from(TABLE)
      .update(upd)
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id, name, subject_id, grade')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文档不存在')
    return data as { id: string; name: string; subject_id: string | null; grade: number | null }
  }

  /**
   * P-042：读单条供编辑用（必须带 user_id 隔离 + deleted_at 过滤）。
   * 只取编辑链路需要的字段，不返回整行。
   */
  async getForEdit(userId: string, id: string): Promise<{ id: string; name: string; file_key: string; mime_type: string }> {
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .select('id, name, file_key, mime_type')
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data || !data.file_key) throw new NotFoundException('文档不存在')
    return data as { id: string; name: string; file_key: string; mime_type: string }
  }

  /**
   * P-042：编辑后替换文件内容（file_key / size_bytes / thumb_key）。
   * 🔴 与 update() 分开：update 只改元数据，这里改的是内容指针，必须 user_id 隔离 + 行数校验。
   * 旧对象不立即删（fail-closed），由孤儿 GC 回收（沿用 D-063 口径）。
   */
  async updateFile(
    userId: string,
    id: string,
    patch: { file_key: string; size_bytes: number; thumb_key?: string | null },
  ): Promise<{ id: string }> {
    if (!patch.file_key) throw new BadRequestException('file_key 不能为空')
    if (!Number.isFinite(patch.size_bytes) || patch.size_bytes < 0) throw new BadRequestException('size_bytes 非法')
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .update({
        file_key: patch.file_key,
        size_bytes: Math.round(patch.size_bytes),
        ...(patch.thumb_key !== undefined ? { thumb_key: patch.thumb_key } : {}),
      })
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文档不存在')
    // 编辑后正文变了：重置索引状态，让 reindexText 下次重抽（不在这里同步抽，避免拖慢响应）
    await getSupabaseClient()
      .from(TABLE)
      .update({ text_status: 'pending' })
      .eq('user_id', userId)
      .eq('id', id)
    return { id: data.id as string }
  }

  /**
   * D-261：批量处理读取多条图片资料（严格按入参 id 顺序返回；缺失的 id 不补位，
   * 调用方以「返回条数 ≠ 入参条数」判失败——不静默跳图，否则替换原图会丢页）。
   */
  async getManyForProcess(userId: string, ids: string[]): Promise<Array<{
    id: string
    name: string
    file_key: string
    mime_type: string | null
    subject_id: string | null
    grade: number | null
  }>> {
    if (!ids.length) return []
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .select('id, name, file_key, mime_type, subject_id, grade')
      .eq('user_id', userId)
      .in('id', ids)
      .is('deleted_at', null)
    if (error) throw new Error(error.message)
    const byId = new Map<string, {
      id: string; name: string; file_key: string; mime_type: string | null
      subject_id: string | null; grade: number | null
    }>()
    for (const row of (data || []) as Array<Record<string, unknown>>) {
      if (row.file_key) {
        byId.set(String(row.id), row as unknown as {
          id: string; name: string; file_key: string; mime_type: string | null
          subject_id: string | null; grade: number | null
        })
      }
    }
    return ids.map((id) => byId.get(id)).filter(Boolean) as Array<{
      id: string; name: string; file_key: string; mime_type: string | null
      subject_id: string | null; grade: number | null
    }>
  }

  /**
   * D-261：PDF 逐页处理后的原位替换（文件指针替换 + 索引层复位）。
   *
   * 🔴 内容变成纯图片 PDF：原文字层与旧 OCR 层全部失效，必须清空 text_content 与 ocr_*，
   *    否则「按内容搜」还会命中替换前的旧文字（误导）。text_status 直接记 `none`
   *    （已确认纯图片页无文字层），前端据此显示「扫描件」并给出建立索引入口（4A）。
   * 旧对象不立即删（fail-closed，与 updateFile 同口径），交给孤儿 GC。
   */
  async replaceProcessedFile(
    userId: string,
    id: string,
    patch: { file_key: string; size_bytes: number; thumb_key?: string | null },
  ): Promise<{ id: string }> {
    if (!patch.file_key) throw new BadRequestException('file_key 不能为空')
    if (!Number.isFinite(patch.size_bytes) || patch.size_bytes < 0) throw new BadRequestException('size_bytes 非法')
    const now = new Date().toISOString()
    // check-isolation-ignore: user_id 过滤在长 update payload 之后（.eq('user_id', userId) 距 .from 超过静态 12 行窗口）
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .update({
        file_key: patch.file_key,
        size_bytes: Math.round(patch.size_bytes),
        ...(patch.thumb_key !== undefined ? { thumb_key: patch.thumb_key } : {}),
        text_status: 'none',
        text_content: null,
        text_updated_at: now,
        ocr_status: 'pending',
        ocr_text: null,
        ocr_source: null,
        ocr_updated_at: null,
      })
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('文档不存在或已删除')
    return { id: data.id as string }
  }

  /** 重命名（兼容旧调用；等价于 update({ name })） */
  async rename(userId: string, id: string, name: string): Promise<{ id: string; name: string }> {
    const r = await this.update(userId, id, { name })
    return { id: r.id, name: r.name }
  }

  /**
   * 删除单份资料（D-156：物理删除）。
   *
   * 直接复用 removeMany ⇒ 单删也一定释放 blob 引用。此前单条删除**不释放引用**，
   * 靠批量删除兜着；改真删后行一并消失，漏释放就再也对不上账，必须在这里收口。
   */
  async remove(userId: string, id: string): Promise<{ id: string }> {
    const r = await this.removeMany(userId, [id])
    if (!r.removed) throw new NotFoundException('文档不存在')
    return { id }
  }

  /**
   * 批量**物理删除** + 释放 blob 引用（D-156）。
   *
   * 顺序：`delete … select('id, file_hash, netdisk_path')` 一次往返把「删了什么」带回来，
   * 再只对真删掉的行释放引用 ⇒ 重复删命中 0 行，天然幂等，
   * 不会把 ref_count 多减一次连累别人共享的图。详见 timeline.removeMany 的注释。
   *
   * 网盘副本联动删除仍默认关：误删网盘文件不可逆，代价比残留大。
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
      .select('id, file_hash, netdisk_path')
    if (error) throw new Error(error.message)

    const deleted = (data || []) as { id: string; file_hash: string | null; netdisk_path?: string | null }[]
    const hashes = Array.from(new Set(deleted.map((r) => r.file_hash).filter(Boolean) as string[]))

    // P2：批量 CAS 减引用，避免逐条 find+update 的 N+1 往返
    if (hashes.length) {
      await this.blobService.releaseMany(hashes).catch((e) =>
        console.warn('[library] 批量释放 blob 引用失败', e),
      )
    }

    // 网盘副本联动删除（默认关：误删代价比残留大，需显式开 LIBRARY_NETDISK_DELETE_ON_REMOVE=true）
    if ((process.env.LIBRARY_NETDISK_DELETE_ON_REMOVE || 'false') === 'true') {
      const paths = deleted.map((r) => r.netdisk_path).filter(Boolean) as string[]
      for (const p of paths) {
        await this.netdisk.remove(p).catch((e) => console.error('[library] 删除网盘副本失败', p, e))
      }
    }
    return { removed: deleted.length }
  }

  /** 给资料库条目补签名 URL（列表用）；缩略图优先，无则回落原图 */
  async withUrls(docs: LibraryDoc[]): Promise<LibraryDoc[]> {
    return Promise.all(
      docs.map(async (d) => {
        const enriched: LibraryDoc = { ...d }
        // 🔴 D-133：ocr_text 是隐藏检索层，不能以任何接口字段回到前端（前端不渲染≠接口不返回）。
        delete (enriched as unknown as Record<string, unknown>).ocr_text
        if (d.file_key) enriched.url = await this.storageService.getPublicUrl(d.file_key)
        if (d.thumb_key) enriched.thumb_url = await this.storageService.getPublicUrl(d.thumb_key)
        return enriched
      }),
    )
  }
}
