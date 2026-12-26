import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { mirrorInsert, mirrorUpdate } from '../storage/database/dual-write'
import { findSimilarQuestions } from '../ocr/ocr-similar'
import { buildReviewPlan, advanceReview, firstReviewAt, endOfLocalDay, localDayKey, REVIEW_STAGES, normalizeGraduateStages, type GraduateStages, type ReviewState, type ReviewResult } from './review'
import { gradeSpread, normalizeGrade } from '../shared/grade'
import { buildKeywordOrFilter } from '../shared/search-keyword'
import { StorageService } from '../storage/storage.service'
import { BlobService } from '../storage/blob.service'
import { IngestService } from '../storage/ingest.service'
import { UgcTextGuard, questionTexts } from '../security/ugc-text-guard.service'
import {
  cacheGet, cacheSet, invalidateUserTimeline, stableQuery,
  TL_LIST_PREFIX, TL_ITEM_PREFIX, TL_OV_KEY, TL_REVIEW_SUM_KEY,
} from '../shared/mem-cache'
import type {
  TimelineItem, TimelineListQuery, CreateTimelineDto, UpdateTimelineDto, TimelineItemWithUrl, QuestionContent,
} from './timeline.types'

const TABLE = 'timeline_items'

/**
 * D-334：复习本关键词检索覆盖的字段。
 * 除原有标题/题干/答案/题号标签/隐藏 OCR 外，补上解析、错答、原始 OCR、错因与旧 stem：
 * 用户照屏幕看到的任何正文都应能搜到，而不是只有题干命中。
 * ⚠️ `content->>ocr_text` 是隐藏检索层（D-285）：只用于本检索，不下发前端、不进判定层。
 */
const KEYWORD_SEARCH_FIELDS: ReadonlyArray<string> = [
  'title',
  'content->>question',
  'content->>answer',
  'content->>solution',
  'content->>wrong_answer',
  'content->>question_label',
  'content->>ocr_text',
  'content->>raw_ocr_text',
  'content->>error_analysis',
  'content->>stem',
]

/**
 * P-033（A）：批量录入时的首档错峰窗口（天）。
 *
 * 一页卷子几十题若全部「明天到期」，待办一次雪崩——这是把「漏加入导致机制不发生」
 * 换成「一次涌入导致机制被放弃」，同样失效。故同批内按序号分摊到 1~7 天。
 * ⚠️ 只影响**入本后第一次到期是哪天**，不改 `review.ts` 的 1/3/7/14/28 档位表（M8 不动）。
 */
const REVIEW_ENTRY_STAGGER_DAYS = 7

/**
 * 从对象 key 取出内容哈希段：`blobs/ab/<hash>/display.webp` → `<hash>`。
 * 非 blobs/ 内容寻址路径（如历史 `tmp/...`）返回 ''。
 */
function hashOfKey(key?: string | null): string {
  if (!key) return ''
  const m = /^blobs\/[0-9a-f]{2}\/([^/]+)\//i.exec(key)
  return m ? m[1] : ''
}

/**
 * 缩略图是否与主图同源（同一份内容的 thumb 变体）。
 * 主图 key 与缩略图 key 的哈希段必须一致；任一方取不到哈希时不作判断（视为不一致，回退主图）。
 */
function isThumbConsistent(fileKey?: string | null, thumbKey?: string | null): boolean {
  const fh = hashOfKey(fileKey)
  if (!fh) return false
  return hashOfKey(thumbKey) === fh
}
const SELECT_COLS = '*, subjects:subject_id(id, name, color)'
const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 100

/**
 * 东八区自然日的 `YYYY-MM-DD`（标题命名用）。
 *
 * ⚠️ 不能用 `getFullYear()` 那一套：服务器可能是 UTC，中国用户在晚上 8 点之后
 * 录入的题会被算成「昨天」，序号也跟着落到昨天那一档。
 */
function localDateString(at: Date = new Date()): string {
  const t = new Date(at.getTime() + 8 * 60 * 60 * 1000)
  const p = (n: number) => (n < 10 ? `0${n}` : String(n))
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`
}

/**
 * 学科外键的**唯一**落库口径（create / createBatch / update 共用）。
 *
 * 为什么必须有这一层（思傅 2026-10-29 报「保存失败 … violates foreign key
 * constraint "timeline_items_subject_id_fkey"」）：
 *   详情页把 `item.subject_id`（可能是 null = 未分类）铺进 state 时用的是
 *   `it.subject_id || ''`，保存时又原样发回 `subject_id: ''`。
 *   `''` 既不是 null 也不是任何学科 id ⇒ Postgres 直接抛外键约束 500，
 *   用户改的题干/答案全丢。
 *
 * 现在的口径：
 *   - `''` / 空白 / 非字符串 ⇒ null（= 未分类，这本来就是合法状态）
 *   - 学科已删除 / 不属于当前用户 ⇒ 也降级为 null（宁可归到「未分类」，
 *     也不能因为一个陈旧 id 把整次保存打回）
 *
 * ⚠️ 这里**故意不抛错**：学科是「归档标签」，丢了标签可以让用户再选，
 *    丢了题干/答案就是真丢数据。
 */
function normalizeSubjectId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  return s ? s : null
}
/**
 * 排程汇总一次最多扫多少条复习本记录。
 * 复习本是用户级小集合（几十到几百条），一次取回后本地分组比多次 count 更快也更一致；
 * Supabase/PostgREST 默认单次上限 1000 行，故取 1000 ——**超出时计数会低估**，
 * 届时应改为「DB 侧 count + 本地 due 判定」的混合方案（届时也不必再怕不一致：
 * 到期判定已收敛到 review.ts 的 endOfLocalDay）。
 */
const SUMMARY_SCAN_LIMIT = 1000

/** overview 返回结构（显式声明，供缓存泛型用） */
export interface OverviewResult {
  total: number
  week_total: number
  pending: number
  review_total: number
  subject_stats: { subject_id: string; name: string; color: string; count: number; week_count: number }[]
  recent: TimelineItem[]
  /** 今日该复习（含逾期）——首页「复习本」卡片上的待办数 */
  review_due: number
}

/** 复习排程汇总（「今日该复习 N 题」入口的数据源） */
export interface ReviewSummary {
  /** 复习本总量 */
  in_book: number
  /** 今天该复习（含逾期） */
  due_today: number
  /** 在复习本但没排程（异常信号：多为历史数据） */
  unscheduled: number
  /** 走完所选档数 */
  graduated: number
  /** P-034 §3.1 家长暂停的题数 */
  paused: number
  /** P-034 §3.3 到期后挂起超过 N 天仍未记结果的题数（采纳层信号，不进效果结论） */
  stale: number
  /** 最近的未来到期时间（没有则为 null） */
  next_due_at: string | null
}

/** P-034 §3.3：到期后多少天仍未记结果算「挂起」 */
const REVIEW_STALE_DAYS = 7

/**
 * 统一收件箱服务（最近题目 / 复习本）
 * ⚠️ service_role 绕过 RLS ⇒ 每个查询都必须 .eq('user_id', userId)
 */
@Injectable()
export class TimelineService {
  private readonly logger = new Logger(TimelineService.name)

  constructor(
    private readonly storageService: StorageService,
    private readonly blobService: BlobService,
    private readonly ingestService: IngestService,
    private readonly ugc: UgcTextGuard,
  ) {}

  /**
   * 把「临时对象」固化为常驻资产（思傅 2026-10-22 真机反馈的根因之一）。
   *
   * 背景：`tmp/<hash前2>/<hash>.ext` 是**中间态**对象 —— ref_count=0，24h 后会被
   * maintenance 的孤儿 GC **真删**。若某条 timeline 的 file_key 落在 tmp/ 上，
   * 用户会在一天后发现「图片凭空消失」。老版本前端换图时用 purpose='temp' 上传，
   * 正是这样把 tmp key 写进了 file_key（线上已实测到 2 条）。
   *
   * 兜底策略（**放在服务端，不依赖前端版本**）：写路径上只要看到 tmp/ 前缀，
   * 就重新 ingest 成 `blobs/<hash前2>/<hash>/display.webp` 常驻资产，
   * 并顺带拿到配套缩略图，一次解决「临时对象被回收」+「缩略图过期」两个隐患。
   *
   * @returns 固化后的 { file_key, thumb_key }；非 tmp/ 或固化失败时返回 null（调用方沿用原值，不阻断业务）
   */
  private async promoteTempFileKey(
    key?: string | null,
  ): Promise<{ file_key: string; thumb_key: string } | null> {
    if (!key || !key.startsWith('tmp/')) return null
    try {
      const buf = await this.storageService.readObject(key)
      if (!buf || !buf.length) return null
      const ext = (key.split('.').pop() || '').toLowerCase()
      const mime = ext === 'png' ? 'image/png'
        : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg'
          : 'image/webp'
      const res = await this.ingestService.ingest(buf, mime)
      if (!res?.key) return null
      this.logger.log(`[timeline] 临时对象已固化：${key} → ${res.key}`)
      return { file_key: res.key, thumb_key: res.thumbKey || res.key }
    } catch (e) {
      this.logger.warn(`[timeline] 临时对象固化失败，沿用原 key: ${key} ${e}`)
      return null
    }
  }

  /**
   * D-282 / P-123（R8）：把保存内容里来自「临时裁图」的 tmp/ 开头 key 固化。
   *  - 背景：自动分题页「看大图 / 裁出题图」走 `POST /api/image/crop-box` temp=true
   *    ⇒ 落 tmp/（ref_count=0，24h 未保存由既有孤儿 GC 回收），不再永久占引用计数；
   *  - 若这份内容随后真的被保存（存入收件箱 / 编辑保存），写路径必须把 tmp/ 转正成
   *    常驻资产（blobs/），否则 24h 后对象被 GC 真删 ⇒ 已保存题目图裂开；
   *  - 只在确有 tmp/ key 时才读对象 + ingest，没有则原样返回（零额外 IO）。
   */
  private async promoteTempKeys(keys?: string[]): Promise<string[]> {
    if (!Array.isArray(keys) || !keys.length) return keys || []
    let hasTmp = false
    for (const k of keys) {
      if (typeof k === 'string' && k.startsWith('tmp/')) { hasTmp = true; break }
    }
    if (!hasTmp) return keys
    const out: string[] = []
    for (const k of keys) {
      if (typeof k === 'string' && k.startsWith('tmp/')) {
        const p = await this.promoteTempFileKey(k)
        out.push(p?.file_key || k)
      } else out.push(k)
    }
    return out
  }

  private async promoteTempContent(c: QuestionContent): Promise<QuestionContent> {
    if (!c || typeof c !== 'object') return c
    const inline = Array.isArray(c.question_inline_figures) ? c.question_inline_figures : []
    const atts = Array.isArray(c.answer_attachments) ? c.answer_attachments : []
    const hasTmp = (v?: string[]) => Array.isArray(v) && v.some((k) => typeof k === 'string' && k.startsWith('tmp/'))
    const anyTmp = hasTmp(c.images) || hasTmp(c.question_images) || hasTmp(c.answer_images)
      || inline.some((f) => typeof f?.file_key === 'string' && f.file_key.startsWith('tmp/'))
      || atts.some((a) => typeof a?.file_key === 'string' && a.file_key.startsWith('tmp/'))
    if (!anyTmp) return c
    const promoteOne = async (key: string): Promise<string> => {
      if (typeof key !== 'string' || !key.startsWith('tmp/')) return key
      const p = await this.promoteTempFileKey(key)
      return p?.file_key || key
    }
    const next: QuestionContent = { ...c }
    if (hasTmp(c.images)) next.images = await this.promoteTempKeys(c.images)
    if (hasTmp(c.question_images)) next.question_images = await this.promoteTempKeys(c.question_images)
    if (hasTmp(c.answer_images)) next.answer_images = await this.promoteTempKeys(c.answer_images)
    if (inline.length) {
      const figs: NonNullable<QuestionContent['question_inline_figures']> = []
      for (const f of inline) {
        const fk = await promoteOne(f.file_key)
        figs.push(fk === f.file_key ? f : { ...f, file_key: fk })
      }
      next.question_inline_figures = figs
    }
    if (atts.length) {
      const arr: NonNullable<QuestionContent['answer_attachments']> = []
      for (const a of atts) {
        if (typeof a?.file_key === 'string') {
          const fk = await promoteOne(a.file_key)
          arr.push(fk === a.file_key ? a : { ...a, file_key: fk })
        } else arr.push(a)
      }
      next.answer_attachments = arr
    }
    return next
  }

  /** 给条目补签名 URL（图片 file_key / 题目内 images） */
  async withUrls(items: TimelineItem[]): Promise<TimelineItem[]> {
    return Promise.all(
      items.map(async (it) => {
        const enriched: TimelineItemWithUrl = { ...it }
        // D-285：ocr_text 是隐藏检索层（只作后端搜索 / 详情页「识别」按需取），不随列表/详情下发
        if (enriched.content && 'ocr_text' in enriched.content) {
          const visibleContent = { ...(enriched.content as Record<string, unknown>) }
          delete visibleContent.ocr_text
          enriched.content = visibleContent as typeof enriched.content
        }
        if (it.file_key) enriched.url = await this.storageService.getPublicUrl(it.file_key)
        // ⭐ 缩略图一致性自愈（思傅 2026-10-22 反馈「列表是老图、详情是新图」）：
        //    对象 key 形如 `blobs/<hash前2位>/<内容哈希>/<variant>.ext`，
        //    主图(display) 与缩略图(thumb) **内嵌同一内容哈希**。历史 bug 换主图时
        //    没同步换 thumb_key ⇒ 两者哈希段不同 ⇒ 缩略图仍指向旧图。
        //    这里按哈希段比对，不一致就丢掉过期缩略图、回退用主图 —— 纯读路径自愈，
        //    不改数据、无需迁移，对所有历史损坏记录**立即生效**。
        if (it.thumb_key && isThumbConsistent(it.file_key, it.thumb_key)) {
          enriched.thumb_url = await this.storageService.getPublicUrl(it.thumb_key)
        } else if (it.file_key) {
          enriched.thumb_url = enriched.url
        }
        const imgs = it.content?.images
        if (Array.isArray(imgs) && imgs.length) {
          enriched.image_urls = await Promise.all(imgs.map((k) => this.storageService.getPublicUrl(k)))
        }
        const qImgs = it.content?.question_images
        if (Array.isArray(qImgs) && qImgs.length) {
          enriched.question_image_urls = await Promise.all(qImgs.map((k) => this.storageService.getPublicUrl(k)))
        }
        // P-034（图文混排）：题干内嵌图逐个补签名 URL，顺序与 content.question_inline_figures 一致。
        // 单张失败不让整条题目挂掉：该槽位留 undefined，前端把 [图N] 退化成可见文字（fail-closed）。
        const inlineFigs = it.content?.question_inline_figures
        if (Array.isArray(inlineFigs) && inlineFigs.length) {
          enriched.question_inline_figure_urls = await Promise.all(
            inlineFigs.map(async (f) => {
              if (!f?.file_key) return undefined
              try {
                return await this.storageService.getPublicUrl(f.file_key)
              } catch (e) {
                this.logger?.warn?.(`inline figure 签名失败 slot=${f.slot}: ${String(e)}`)
                return undefined
              }
            }),
          )
        }
        const aImgs = it.content?.answer_images
        if (Array.isArray(aImgs) && aImgs.length) {
          enriched.answer_image_urls = await Promise.all(aImgs.map((k) => this.storageService.getPublicUrl(k)))
        }
        // D-300：母卷随题——来源页 key 逐个签成 URL（详情页「核对原卷」）；老数据仅有 source_image_key 也兼容
        const rawSrcKeys = Array.isArray(it.content?.source_image_keys) && it.content.source_image_keys.length
          ? it.content.source_image_keys
          : (it.content?.source_image_key ? [it.content.source_image_key] : [])
        const srcKeys = Array.from(new Set(rawSrcKeys.filter((k): k is string => typeof k === 'string' && !!k)))
        if (srcKeys.length) {
          enriched.source_image_urls = await Promise.all(srcKeys.map((k) => this.storageService.getPublicUrl(k)))
        }
        // 答案附件（图片 / 文档 / 文本）：逐个补签名 URL，前端直接渲染即可
        const atts = it.content?.answer_attachments
        if (Array.isArray(atts) && atts.length) {
          enriched.answer_attachments = await Promise.all(
            atts.map(async (a) => ({
              ...a,
              url: a.file_key ? await this.storageService.getPublicUrl(a.file_key) : undefined,
              thumb_url: a.thumb_key ? await this.storageService.getPublicUrl(a.thumb_key) : undefined,
            })),
          )
        }
        return enriched as TimelineItem
      }),
    )
  }

  // ---------- 列表：recent / review，按时间倒序，页大小 20 ----------
  /**
   * 按年级检索（`P-005` / `D-008`）的落地位置。
   *
   * 顺序是硬约束，被 `verify/modules/26-grade.mjs` 锁住：
   *   ① 本年级**精确命中**（不含 NULL 兜底）> 0 ⇒ 只用本年级，**不扩散**；
   *   ② 本年级 0 命中 ⇒ 按 `gradeSpread()` 依次 ±1 → ±2（最多 2 级）；
   *   ③ 两种情况都**附带 `grade is null` 的存量题**（决策 5：老题兜底可见）。
   *
   * ⚠️ 为什么「是否扩散」只看本年级精确命中数，而不看含 NULL 的总数：
   *   存量 NULL 题数量很大，若把它算进「有结果」，扩散将**永远不会发生**
   *   （模型：随便搜什么都命中老题），功能等于没做。故 NULL 只做可见兜底，不参与判定。
   *
   * ⚠️ 未传 `grade` 时完全不加年级条件 —— 未选年级的用户照常全量返回，
   *    **绝不拦截**（`GK-SRS-20a M11`：提醒只能是引导，不能成门槛）。
   */
  async list(
    userId: string,
    query: TimelineListQuery,
  ): Promise<{
    list: TimelineItem[]
    total: number
    page: number
    page_size: number
    /**
     * 年级检索的落地情况（`P-005`）。未按年级检索时**不返回该字段**
     * （而不是返回 null），避免前端把「没筛」误判成「筛了但没命中」。
     */
    grade_scope?: { requested: number; used: number[]; spread: boolean }
  }> {
    type ListResult = {
      list: TimelineItem[]
      total: number
      page: number
      page_size: number
      grade_scope?: { requested: number; used: number[]; spread: boolean }
    }
    // 读缓存 30s（思傅 2026-10-21：后端读缓存，与前端 SWR 双管齐下；后端见 cache-store.ts）；
    // 写操作全部走 invalidateUserTimeline 失效，最坏 30s 旧值。
    // ⚠️ query 里带 grade，不同年级自然是不同 key，不会互相污染。
    const cacheKey = `${TL_LIST_PREFIX}${userId}:${stableQuery(query as Record<string, unknown>)}`
    const cached = await cacheGet<ListResult>(cacheKey)
    if (cached) return cached

    const client = getSupabaseClient()
    const page = Math.max(1, query.page || 1)
    const pageSize = Math.min(MAX_PAGE_SIZE, query.page_size || DEFAULT_PAGE_SIZE)
    const from = (page - 1) * pageSize
    const to = from + pageSize - 1

    // due=1 时强制走复习语义（前端即便只传 due 不传 scope 也不会查错）
    const scope: 'recent' | 'review' = query.due ? 'review' : (query.scope || 'recent')

    /**
     * 与年级无关的公共过滤。抽出来是为了让「取数据」和「数命中」用**同一份条件**——
     * 两处各写一遍的话，某天改了 keyword 却忘了改计数，扩散判定就会永远偏。
     * ⚠️ `q: any`：PostgREST 链式 builder 在条件分支下无法保持同一泛型，
     *    强类型只会逼出一堆断言，反而更难读。
     */
    const applyCommon = (q: any): any => {
      let out = q.eq('user_id', userId).is('deleted_at', null) // 强制用户隔离 + 软删过滤
      if (scope === 'review') out = out.eq('in_review_book', true)
      if (query.due) {
        // 到期 = next_review_at 落在今天或更早。
        // 上界取**本地日末**而非 now：排程是日历语义，晚上才到期的题在当天上午也该算
        // 「今天该复习」，否则家长早上打开看不到任何待办，会以为功能没生效。
        out = out.lte('next_review_at', endOfLocalDay().toISOString())
      }
      // ⚠️ 哨兵值（思傅 2026-10-21「点未分类筛不出题」）：
      //   overview 的 subject_stats 把「无学科」的题目汇总为 subject_id='none'
      //   （真实值是 NULL）。列表若直接 .eq('subject_id','none') 必然查 0 条
      //   ⇒ 首页点「未分类」显示空列表。「语数英正常」正是因为它们是真实 id。
      //   'none'（以及前端可能传的 'null'/'uncategorized'）一律按 IS NULL 过滤。
      if (query.subject_id) {
        const sid = String(query.subject_id)
        if (sid === 'none' || sid === 'null' || sid === 'uncategorized') {
          out = out.is('subject_id', null)
        } else {
          out = out.eq('subject_id', sid)
        }
      }
      if (query.tag) out = out.contains('tags', [query.tag])
      if (query.keyword) {
        // D-334：OCR 形近字（—/一、十/+、1/l、0/O、×/x）展开为多候选 + PostgREST 语法字符安全化。
        // 根因（2026-12-26 生产实证）：题目 4f7cc397… 正文是「—次函数」，用户输入「一次函数」
        // 字面 ilike 不命中 ⇒ 显示已存题目却搜不到。此处由纯函数 search-keyword 生成 or 过滤串。
        const orFilter = buildKeywordOrFilter(KEYWORD_SEARCH_FIELDS, query.keyword)
        if (orFilter) out = out.or(orFilter)
      }
      if (query.since) {
        if (scope === 'review') {
          // review 模式按加入复习本的时间过滤。
          // 兼容历史数据：早期加入复习本的记录 added_to_review_at 可能为 NULL，
          // 直接 gte 会因 NULL 比较为假而被整条排除（表现为"筛选后列表变空"），
          // 故对空值回退到 created_at 参与过滤。
          out = out.or(
            `added_to_review_at.gte.${query.since},and(added_to_review_at.is.null,created_at.gte.${query.since})`,
          )
        } else {
          out = out.gte('created_at', query.since)
        }
      }
      return out
    }

    /** 执行一次分页查询；`includeNullGrade` 控制是否把存量未标注题一并带回 */
    const runList = async (
      gradeFilter: number[] | null,
      includeNullGrade = true,
    ): Promise<{ rows: TimelineItem[]; total: number }> => {
      // check-isolation-ignore: 隔离在 applyCommon 首句 .eq('user_id', userId)，静态扫描看不出间接链
      let q: any = applyCommon(client.from(TABLE).select(SELECT_COLS, { count: 'exact' }))
      if (gradeFilter && gradeFilter.length) {
        const inClause = `grade.in.(${gradeFilter.join(',')})`
        q = q.or(includeNullGrade ? `${inClause},grade.is.null` : inClause)
      }
      // 排序：
      //   复习本默认按「到期先后」——按加入时间倒序等于「谁最近进本谁排前」，
      //   与「该复习谁」毫无关系，天然形成块状 + 集中，与间隔/交错都相反（GK-SRS-20b C5）。
      //   ASC 在 Postgres 里 NULL 自然垫底（已毕业/未排程排最后），正是想要的顺序。
      // 🔴 D-271：所有排序末尾必须补 `id desc` 稳定 tie-break。
      //   created_at 大量同值（批量导入/脚本回填同一毫秒）、next_review_at 也大量同一天；
      //   只按带并列值的列排序时，PostgREST 对每一页是独立查询，并列行顺序可变
      //   ⇒ 翻页时同一行在相邻页重复出现、另一行整条丢掉（真机 46/47「最后一道加载不出来」）。
      if (scope === 'review' && query.sort !== 'added') {
        q = q
          .order('next_review_at', { ascending: true })
          .order('added_to_review_at', { ascending: false })
          .order('id', { ascending: false })
      } else {
        const orderField = scope === 'review' ? 'added_to_review_at' : 'created_at'
        q = q
          .order(orderField, { ascending: false })
          .order('id', { ascending: false })
      }
      const { data, error, count } = await q.range(from, to)
      if (error) {
        // 🔴 D-271：PostgREST 在 offset 超出总行数时返回 416/PGRST103
        //   （message: Requested range not satisfiable）。旧实现一律 throw ⇒ HTTP 500
        //   ⇒ 前端只看到「加载更多失败，请重试」并停在 (n/total) 死循环重试。
        //   这里返回「空页 + 真实总数」：客户端即可正常收尾到「已经到底啦」。
        const msg = String(error.message || '')
        if ((error as { code?: string }).code === 'PGRST103' || /range not satisfiable/i.test(msg)) {
          // check-isolation-ignore: 隔离在 applyCommon 首句 .eq('user_id', userId)，静态扫描看不出间接链
          let cq: any = applyCommon(client.from(TABLE).select('id', { count: 'exact', head: true }))
          if (gradeFilter && gradeFilter.length) {
            const inClause = `grade.in.(${gradeFilter.join(',')})`
            cq = cq.or(includeNullGrade ? `${inClause},grade.is.null` : inClause)
          }
          const { count: realCount, error: countErr } = await cq
          if (countErr) throw new Error(countErr.message)
          return { rows: [], total: realCount || 0 }
        }
        throw new Error(msg)
      }
      return { rows: (data || []) as unknown as TimelineItem[], total: count || 0 }
    }

    /**
     * 本年级**精确**命中数（不含 NULL 兜底）——决定要不要扩散的唯一判据。
     * 查询失败时返回 0（= 触发扩散）：宁可在多一档范围里找，也不要让用户看到空列表。
     */
    const countOwnGrade = async (grade: number): Promise<number> => {
      // check-isolation-ignore: 隔离在 applyCommon 首句 .eq('user_id', userId)，静态扫描看不出间接链
      const q: any = applyCommon(client.from(TABLE).select('id', { count: 'exact', head: true }))
      const { count, error } = await q.eq('grade', grade)
      if (error) {
        console.warn('[timeline] 年级命中数查询失败，按 0 处理（将触发扩散）：', error.message)
        return 0
      }
      return count || 0
    }

    const wantGrade = normalizeGrade(query.grade)
    let gradeScope: { requested: number; used: number[]; spread: boolean } | undefined
    let outcome: { rows: TimelineItem[]; total: number }

    if (wantGrade !== null) {
      const own = await countOwnGrade(wantGrade)
      const used = own > 0 ? [wantGrade] : gradeSpread(wantGrade)
      outcome = await runList(used)
      gradeScope = { requested: wantGrade, used, spread: used.length > 1 }
    } else {
      outcome = await runList(null)
    }

    const result: ListResult = {
      list: outcome.rows,
      total: outcome.total,
      page,
      page_size: pageSize,
      ...(gradeScope ? { grade_scope: gradeScope } : {}),
    }
    await cacheSet(cacheKey, result)
    return result
  }

  // ---------- 单条 ----------
  /** D-285：取题目隐藏 OCR 文本（详情页点「识别」直接展示；不随正常列表/详情返回） */
  async getHiddenOcrText(userId: string, id: string): Promise<string> {
    const item = await this.findOne(userId, id)
    const text = item?.content?.ocr_text
    return typeof text === 'string' ? text : ''
  }

  async findOne(userId: string, id: string): Promise<TimelineItem> {
    // 读缓存 30s（详情页重复进入/编辑后回显都不再打 Supabase）
    const cacheKey = `${TL_ITEM_PREFIX}${userId}:${id}`
    const cached = await cacheGet<TimelineItem>(cacheKey)
    if (cached) return cached

    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('user_id', userId)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new NotFoundException('内容不存在')
    const item = data as unknown as TimelineItem
    await cacheSet(cacheKey, item)
    return item
  }

  // ---------- 新增（图片归档 / 题目） ----------
  /**
   * #121：按内容指纹查该用户**已存在**的条目（同文件去重）。
   *
   * 物理层早已去重（blob_objects 引用计数），但业务条目此前照建不误 ——
   * 同一份文件反复上传时，用户在列表里看到的是「同一张图好几行」。
   * 这里给出「是否已经存过这份内容」的判据，由上传入口决定是复用还是新建。
   *
   * D-156 变更：只查 `deleted_at is null` 的活行。项目已无回收站，
   * 不再有「命中软删条目 ⇒ 恢复它」这条分支（恢复会让「行存在但引用已释放」，
   * 引用计数从此错位）。历史软删行由每日备份前的 purge 物理清掉。
   */
  async findByHash(
    userId: string,
    fileHash: string,
  ): Promise<{ item: TimelineItem; inTrash: boolean } | null> {
    if (!fileHash) return null
    const client = getSupabaseClient()
    // SELECT_COLS 含 '*' ⇒ deleted_at 已在结果里，无需额外指定
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('user_id', userId)
      .eq('file_hash', fileHash)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) {
      // best-effort：查重失败不能阻断上传 —— 退化为「当作没存过」，照常新建
      console.error('[timeline] 按指纹查重失败（按未存过处理）:', fileHash.slice(0, 12), error.message)
      return null
    }
    if (!data) return null
    // D-156：恒为 false，保留字段只为不动上传接口的对外契约（前端读 restored）
    return { item: data as unknown as TimelineItem, inTrash: false }
  }

  async create(userId: string, dto: CreateTimelineDto): Promise<TimelineItem> {
    if (dto.kind !== 'image' && dto.kind !== 'question') {
      throw new BadRequestException('kind 仅支持 image / question')
    }
    if (dto.kind === 'image' && !dto.file_key) {
      throw new BadRequestException('图片条目缺少 file_key')
    }
    // P-031（Q2=A「只存图片」）：题干文本与题面图**至少要有一个**。
    // 放宽原因：错题提取按题号裁出题目区后，题干就是图，不该被迫编一串假文字；
    // 而 `recognize/index.tsx` 自 2026-10-21 起本就允许「只裁剪、不识别（图片题）」，
    // 是这里的校验没跟上。双空条目仍然拒绝——否则复习本会出现无法作答的空白卡片。
    const hasQuestionText = String(dto.content?.question ?? '').trim().length > 0
    const hasQuestionImage = (dto.content?.question_images?.length ?? 0) > 0
    if (dto.kind === 'question' && !hasQuestionText && !hasQuestionImage) {
      throw new BadRequestException('题目条目缺少 content.question（也没有题面图）')
    }

    // D-059：题干 / 答案 / 解题过程 / 题目名称 / 标签都是用户可编辑文本，
    // 入库前过微信内容安全检测，命中违规整条拒绝（不落库、不生成图片引用）。
    await this.ugc.assertAllowed(
      userId,
      [dto.title, ...questionTexts(dto.content), ...(dto.tags ?? [])],
      { tag: 'timeline.create' },
    )

    const client = getSupabaseClient()
    // 未显式指定年级时才查用户表（省一次 RTT）
    const userGrade = dto.grade === undefined ? await this.ownerGrade(userId) : undefined
    // D-112：首档间隔按用户档数取（精简 7 天 / 标准 1 天），与排程卡片显示同源
    const stages = await this.graduateStages(userId)
    const payload = await this.buildPayload(userId, dto, undefined, undefined, userGrade, 0, stages)

    const { data, error } = await client.from(TABLE).insert(payload).select(SELECT_COLS).single()
    if (error) throw new Error(error.message)
    // 迁移双写：DB_PROVIDER=dual 时把同一行镜像到腾讯云 PG（best-effort，失败不影响主库）
    await mirrorInsert(TABLE, payload)
    // 新建条目 ⇒ 列表/概览缓存失效（详情缓存按 id 失效，防旧详情残留）
    await invalidateUserTimeline(userId)
    return data as unknown as TimelineItem
  }

  /**
   * 用户当前年级（仅供**新建条目的快照**使用，`P-005` 决策 4）。
   *
   * 失败一律返回 null，不抛错：年级是归档标签，取不到（迁移未执行 / 网络抖动）
   * 不该让「保存题目」这件事失败 —— 与 `normalizeSubjectId` 同一条取舍。
   */
  private async ownerGrade(userId: string): Promise<number | null> {
    try {
      const { data, error } = await getSupabaseClient()
        .from('users')
        .select('grade')
        .eq('id', userId)
        .maybeSingle()
      if (error) {
        // 0025 未执行时这里会报 column 不存在：静默降级为「未标注」，不打扰用户
        return null
      }
      return normalizeGrade((data as { grade?: number | null } | null)?.grade ?? null)
    } catch {
      /* 取不到按未标注处理（见方法注释） */
      return null
    }
  }

  /**
   * P-034 §3.2：读/写用户的毕业档数设置。
   * 写只接受 2 或 5，非法值 BadRequest——不是静默回退，因为这是用户主动选择，
   * 不明不白存成 5 会让「我选了快节奏却没生效」变成又一个静默失败。
   */
  async getGraduateStages(userId: string): Promise<GraduateStages> {
    return this.graduateStages(userId)
  }

  async setGraduateStages(userId: string, value: unknown): Promise<GraduateStages> {
    if (value !== 2 && value !== 5) {
      throw new BadRequestException('毕业档数只能是 2（快节奏）或 5（标准）')
    }
    const { error } = await getSupabaseClient()
      .from('users')
      .update({ review_graduate_stages: value })
      .eq('id', userId)
    if (error) throw new Error(error.message)
    await invalidateUserTimeline(userId)
    return value
  }

  /**
   * P-034 §3.2：为单题构造复习计划（带用户档数）。
   * controller 的 GET :id 走这里，避免它自己读库取档数、也保证列表/详情/review 回包
   * 三处的 total_stages 口径一致（快节奏用户不能详情页显示 5 档）。
   */
  async reviewPlanFor(userId: string, item: ReviewState): Promise<ReturnType<typeof buildReviewPlan>> {
    const stages = await this.graduateStages(userId)
    return buildReviewPlan(item, new Date(), stages)
  }

  /**
   * P-034 §3.2：读用户的毕业档数设置（2 快节奏 / 5 标准）。
   * 与 ownerGrade 同款降级：列未迁移（0035 未执行）/ 查询失败一律回退默认档，
   * 不打扰用户，也不让一个展示性设置把整条复习链路拖挂。
   * P-035（D-105）：回退默认由 5 改 2（与 normalizeGraduateStages / 0036 库默认一致）。
   */
  private async graduateStages(userId: string): Promise<GraduateStages> {
    try {
      const { data } = await getSupabaseClient()
        .from('users')
        .select('review_graduate_stages')
        .eq('id', userId)
        .maybeSingle()
      return normalizeGraduateStages((data as { review_graduate_stages?: number | null } | null)?.review_graduate_stages)
    } catch {
      return 2
    }
  }

  /**
   * 批量取「确实属于该用户」的学科：id → 名称。
   * 批量创建时先一次性查好，避免每题一次跨境查询（一页卷子 30 题就是 30 次 RTT）；
   * 名称顺带给标题命名用（见 nextTitle）。
   */
  private async ownedSubjects(userId: string, ids: unknown[]): Promise<Map<string, string>> {
    const uniq = Array.from(new Set(ids.map(normalizeSubjectId).filter((v): v is string => !!v)))
    if (!uniq.length) return new Map()
    const client = getSupabaseClient()
    const { data, error } = await client
      .from('subjects')
      .select('id, name')
      .eq('user_id', userId)
      .in('id', uniq)
    if (error) throw new Error(error.message)
    return new Map(((data || []) as { id: string; name: string }[]).map((r) => [r.id, r.name]))
  }

  /**
   * 学科落地值（id + 名称）：'' / 无效 / 越权 / 已删除 ⇒ id=null（详见 normalizeSubjectId 注释）。
   * `owned` 传入时不再单查（批量创建已一次性查好）。
   */
  private async resolveSubject(
    userId: string,
    raw: unknown,
    owned?: Map<string, string>,
  ): Promise<{ id: string | null; name: string }> {
    const sid = normalizeSubjectId(raw)
    if (!sid) return { id: null, name: '' }
    const map = owned ?? (await this.ownedSubjects(userId, [sid]))
    const name = map.get(sid)
    if (name === undefined) {
      // 陈旧/越权 id：降级为「未分类」，绝不让整次保存失败（见 normalizeSubjectId 注释）
      this.logger.warn(`[timeline] 学科 id 不可用，降级为未分类：user=${userId} subject=${sid}`)
      return { id: null, name: '' }
    }
    return { id: sid, name }
  }

  /** 只要外键值时的薄封装（update 等不需要学科名的地方用） */
  private async resolveSubjectId(
    userId: string,
    raw: unknown,
    owned?: Map<string, string>,
  ): Promise<string | null> {
    return (await this.resolveSubject(userId, raw, owned)).id
  }

  /**
   * 标题命名（D-113，思傅 2026-11-20）：`日期 第N题`，例如「2026-11-20 第3题」。
   *
   * 🔴 学科前缀已去掉：学科由卡片上的「数学 ›」徽章实时表达，标题不再重复一遍。
   *    旧口径「数学 2026-11-03 第3题」是入库时的**快照**，改学科后不刷新 ⇒
   *    同一张卡出现「数学 ›」+「未分类 2026-11-20 第1题」两个口径，家长困惑（思傅截图）。
   *    去掉前缀后标题与学科彻底解耦，改学科永不再自相矛盾。
   *
   * 序号 = 当天**该用户全部条目**已有数 + 1（不再按学科分组）。理由：标题既然不带学科，
   *    若仍按学科编号，同一天数学/语文各出一条「第1题」就撞号、失去指认作用。
   *    **软删的也计数**（不过滤 deleted_at），否则删掉一条再存一条就会撞号。
   * `seqCache` 是同一请求内的分配器：批量入库的这几条此时都还没落库，
   *    只能靠内存递增，否则一页卷子 20 题会全叫「第1题」。
   */
  private async nextTitle(
    userId: string,
    seqCache?: Map<string, number>,
  ): Promise<string> {
    const day = localDateString()
    const key = day
    let used = seqCache?.get(key)
    if (used === undefined) {
      used = await this.countItemsOn(userId, day)
    }
    const seq = used + 1
    seqCache?.set(key, seq)
    return `${day} 第${seq}题`
  }

  /** 当天（东八区自然日）该用户已落库条目数（不分学科）；含软删条目，理由见 nextTitle */
  private async countItemsOn(
    userId: string,
    day: string,
  ): Promise<number> {
    try {
      const client = getSupabaseClient()
      const { count, error } = await client
        .from(TABLE)
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .gte('created_at', `${day}T00:00:00+08:00`)
      if (error) throw new Error(error.message)
      return count || 0
    } catch (e) {
      // 数不出来就按 0 处理：宁可出现重号，也不能因为一个「好不好看」的问题把保存打回去
      console.error('[timeline] 标题序号统计失败，按第 1 题处理:', e)
      return 0
    }
  }

  /** 组装单条插入 payload（create 与 createBatch 共用）；async：含 tmp/ 临时对象固化 */
  private async buildPayload(
    userId: string,
    dto: CreateTimelineDto,
    ownedSubjects?: Map<string, string>,
    seqCache?: Map<string, number>,
    userGrade?: number | null,
    /** P-033（A）：批量录入时的首档错峰天数（0 = 不错峰，单条录入即 0） */
    reviewOffsetDays = 0,
    /** D-112：用户毕业档数（首档间隔按它取，精简=7 天）；由调用方查一次整批共用 */
    graduateStages?: GraduateStages,
  ): Promise<Record<string, unknown>> {
    // 年级合法性前置校验：显式传了非法值就 400，别静默存成 null
    // （静默降级会让客户端 bug 一直不暴露：用户以为标了三年级，其实什么都没标）
    if (dto.grade !== undefined && dto.grade !== null && normalizeGrade(dto.grade) === null) {
      throw new BadRequestException('grade 必须是 1-12 的整数或 null')
    }
    // ⚠️ 绝不能直接写 dto.subject_id：空串会撞外键约束（见 normalizeSubjectId）
    const subject = await this.resolveSubject(userId, dto.subject_id, ownedSubjects)

    // 年级快照（P-005 决策 4）：
    //   · `dto.grade` 显式给了值（含 null）⇒ 以它为准，**不回退**用户年级
    //     （null 是「这条不标年级」的合法意图，不能被用户默认值覆盖）
    //   · 没给 ⇒ 取用户当前年级
    // ⚠️ 快照写入后**不随升学改写**：历史归属必须稳定，否则去年那道五年级题
    //    会跟着用户升入六年级，检索口径年年漂移。
    const grade = dto.grade !== undefined
      ? normalizeGrade(dto.grade)
      : normalizeGrade(userGrade ?? null)

    const payload: Record<string, unknown> = {
      user_id: userId,               // 强制写入，禁止信任前端
      kind: dto.kind,
      subject_id: subject.id,
      grade,
      // 标题口径（D-113，思傅 2026-11-20）：`日期 第N题`，不再拿题干前 40 字当标题，
      //    也不再带学科前缀（学科由卡片「数学 ›」徽章实时表达，标题带学科是过期快照）。
      //    —— 同一张卷子十道题若只写题干前 40 字看起来全一样，列表里根本分不清。
      // ⚠️ kind=image（整页照片）**同样走这个口径**：它在复习本里也是一条目，
      //    原来那个「文件名当标题」会显示成一长串试卷原文（如「要求：1.应包含思维导图…」），
      //    在多条之间完全没法区分。缩略图已说明它是照片，标题只负责「哪天第几张」。
      title: dto.title ?? (await this.nextTitle(userId, seqCache)),
      source: dto.source ?? '',
      tags: dto.tags ?? [],
      /**
       * P-033（A）录入即入本 —— 见 `props/P-033` §2。
       *
       * 为什么默认入本：录入错题/要掌握的知识这个动作**本身**就是「我要记住它」的声明，
       * 再问一次「要不要加入复习本」等于把用户的意图丢掉又捡回来。而漏加入是**静默失败**
       * （题目永不到期 ⇒ `review_events` 永无该题的行 ⇒ 机制完全不发生），
       * 误加入只是**可见噪音**（多一条能一键移出的待办）。两者代价不对称，故默认为入本。
       *
       * 首档排程与 `addToReviewBook()` 完全一致（+1 天）：入本却不排程会停在
       * `unscheduled` 状态，既不进待办也不推进，等于半个入本。
       *
       * `reviewOffsetDays` 只用于**批量录入错峰**：一页卷子 30 题若全部明天到期，
       * 待办立即雪崩，家长第一周就会放弃（0019 迁移对历史条目做过同样的分摊）。
       * 单条录入 offset=0，首档仍是第二天，与 M8 的 1/3/7/14/28 档位表不冲突
       * ——错峰只改「入本后第一次见面是哪天」，不改任何档位间隔。
       */
      in_review_book: true,
      added_to_review_at: new Date().toISOString(),
      next_review_at: firstReviewAt(
        reviewOffsetDays > 0 ? new Date(Date.now() + reviewOffsetDays * 24 * 60 * 60 * 1000) : undefined,
        graduateStages,
      ),
    }
    if (dto.kind === 'image') {
      // tmp/ 临时对象兜底固化（详见 promoteTempFileKey 注释）
      const promoted = await this.promoteTempFileKey(dto.file_key)
      const fileKey = promoted?.file_key || dto.file_key
      payload.file_key = fileKey
      // 缩略图必须与主图**同源**（内容哈希一致），否则宁可留空 —— 读路径会回退用主图，
      // 绝不让列表渲染出指向旧内容的过期缩略图。
      payload.thumb_key = (dto.thumb_key && isThumbConsistent(fileKey, dto.thumb_key))
        ? dto.thumb_key
        : (promoted?.thumb_key || null)
      payload.mime_type = dto.mime_type ?? ''
      payload.width = dto.width ?? null
      payload.height = dto.height ?? null
      payload.size_bytes = dto.size_bytes ?? 0
      payload.file_hash = dto.file_hash ?? null
      payload.content = {}
    } else {
      // D-282（R8）：保存写路径把临时裁图（tmp/）转正为常驻资产
      const c = await this.promoteTempContent(dto.content || {})
      payload.content = {
        question: c.question || '',
        answer: c.answer || '',
        solution: c.solution || '',
        wrong_answer: c.wrong_answer || '',
        images: c.images || [],
        status: c.status || (c.answer ? 'answered' : 'pending'),
        // 题面图 / 答题卡图区分存储（避免混在 images[] 里分不清哪张是答案）
        question_images: c.question_images || [],
        answer_images: c.answer_images || [],
        // D-155 / P1：图文定档与元素级内嵌图（jsonb 浅合并，老数据无此字段按旧逻辑推断）
        figure_mode: c.figure_mode ?? null,
        question_inline_figures: Array.isArray(c.question_inline_figures) ? c.question_inline_figures : [],
        // P2：原始识别快照只写一次；后续 update 的 content 浅合并不带此字段 ⇒ 不会被编辑覆盖。
        ...(typeof c.raw_ocr_text === 'string' && c.raw_ocr_text ? { raw_ocr_text: c.raw_ocr_text } : {}),
        // D-285：自动分题按框入库时随题保存的隐藏 OCR 文本（供检索 + 详情页「识别」直接取回）
        ...(typeof c.ocr_text === 'string' && c.ocr_text ? { ocr_text: c.ocr_text } : {}),
        // D-286：来源母卷引用（母卷不算题，拆出的题只引用它作来源/裁图源）
        // D-300：新数据母卷随题（只写 source_image_key / source_image_keys，不再建资料库条目）；
        //        source_doc_id 仅兼容旧数据读取，新保存路径不传。
        ...(typeof c.source_doc_id === 'string' && c.source_doc_id ? { source_doc_id: c.source_doc_id } : {}),
        ...(typeof c.source_image_key === 'string' && c.source_image_key ? { source_image_key: c.source_image_key } : {}),
        ...(Array.isArray(c.source_image_keys)
          ? (() => {
            const keys = Array.from(new Set(c.source_image_keys.filter((k): k is string => typeof k === 'string' && !!k)))
            return keys.length ? { source_image_keys: keys } : {}
          })()
          : {}),
        level: typeof c.level === 'number' ? c.level : null,
        parent_index: c.parent_index ?? null,
        stem: c.stem || '',
        // P2-16 / P2-18：错因分析结论与艾宾浩斯复习阶段计数（jsonb 免迁移，直接存）
        error_analysis: c.error_analysis ?? null,
        review_count: typeof c.review_count === 'number' ? c.review_count : 0,
        // P3：规范题号标签（错题库唯一指认「节·小类 题号」）
        question_label: c.question_label ?? null,
        // 答案（思傅 2026-10-21）：附件 / 来源 / 参考链接与题目同记录存储
        answer_attachments: Array.isArray(c.answer_attachments) ? c.answer_attachments : [],
        answer_source: c.answer_source ?? null,
        answer_refs: Array.isArray(c.answer_refs) ? c.answer_refs : [],
        answer_searched_at: c.answer_searched_at ?? null,
      }
    }
    return payload
  }

  /**
   * 批量创建：一次提取多道题时替代「循环单条 create」，一次 insert 落库，减少往返。
   * 每条复用 buildPayload；逐条轻量校验，避免脏数据进库。
   */
  async createBatch(userId: string, dtos: CreateTimelineDto[]): Promise<TimelineItem[]> {
    if (!Array.isArray(dtos) || !dtos.length) return []
    const client = getSupabaseClient()
    // 学科归属一次性查好（整批共用），避免逐题跨境查询；也供标题命名取学科名
    const ownedSubjects = await this.ownedSubjects(userId, dtos.map((d) => d.subject_id))
    // 标题序号分配器（同一批内递增，见 nextTitle）
    const seqCache = new Map<string, number>()
    // 整批是同一时刻录入的，用户年级只查一次（逐题查会白跑 N 次跨境 RTT）；
    // 全批都显式给了 grade 时连这一次都不必查。
    const userGrade = dtos.some((d) => d.grade === undefined) ? await this.ownerGrade(userId) : undefined
    // D-112：首档间隔按用户档数取，整批查一次共用（逐题查会白跑 N 次跨境 RTT）
    const stages = await this.graduateStages(userId)
    const payloads: Record<string, unknown>[] = []
    for (let i = 0; i < dtos.length; i++) {
      const dto = dtos[i]
      if (dto.kind !== 'image' && dto.kind !== 'question') {
        throw new BadRequestException('kind 仅支持 image / question')
      }
      if (dto.kind === 'image' && !dto.file_key) {
        throw new BadRequestException('图片条目缺少 file_key')
      }
      // ⚠️ 判据放宽为「有题干 **或** 有题面图/答案图」（思傅 2026-10-21）：
      //    错题提取允许「只裁剪、不识别」，这类条目只有图没有文字。
      //    若仍要求必须有 question，批量插入会整批 400 失败（表现：点了保存什么都没进库）。
      if (dto.kind === 'question') {
        const c2 = dto.content || {}
        const hasAny = !!c2.question
          || !!((c2.question_images || []).length)
          || !!((c2.answer_images || []).length)
          || !!((c2.images || []).length)
        if (!hasAny) throw new BadRequestException('题目条目缺少 content.question 或题面图')
      }
      // P-033（A）：同批错峰——第 i 题首档顺延 i%7 天，避免一页卷子全部明天到期
      payloads.push(await this.buildPayload(
        userId, dto, ownedSubjects, seqCache, userGrade, i % REVIEW_ENTRY_STAGGER_DAYS, stages,
      ))
    }
    // D-059：整批合并成一次检测调用，避免逐题往返把保存链路拖过前端 60s 超时。
    await this.ugc.assertAllowed(
      userId,
      dtos.flatMap((d) => [d.title, ...questionTexts(d.content), ...(d.tags ?? [])]),
      { tag: 'timeline.batch' },
    )
    const { data, error } = await client.from(TABLE).insert(payloads).select(SELECT_COLS)
    if (error) throw new Error(error.message)
    // 迁移双写：DB_PROVIDER=dual 时把这批行镜像到腾讯云 PG（best-effort，失败不影响主库）
    await mirrorInsert(TABLE, payloads)
    // 批量入库（错题提取保存）⇒ 失效列表/概览缓存
    await invalidateUserTimeline(userId)
    return (data || []) as unknown as TimelineItem[]
  }

  // ---------- 更新 ----------
  /**
   * 更新条目。
   *
   * ⚠️ 根因修复（「更新失败，请重试」）：
   * 之前写成 `.update(payload).select('*, subjects:subject_id(...)').maybeSingle()`。
   * PostgREST 在 **UPDATE + 嵌入关联资源** 时，返回体经常会丢掉嵌入对象，
   * 导致 `.maybeSingle()` 拿不到行（data=null）→ 这里误抛 NotFoundException('内容不存在')，
   * 前端就显示「更新失败，请重试」；而由于写入其实已发生/或部分发生的语义不一致，
   * 用户刷新后看到的又可能是旧值，体验为「改了没生效」。
   *
   * 修复策略：先把更新写下去（**不带** select，只看是否报错、是否命中行），
   * 再用带嵌入的 findOne 单独查一遍返回完整记录。两次都是最朴素、最稳的调用。
   */
  async update(userId: string, id: string, dto: UpdateTimelineDto): Promise<TimelineItem> {
    // D-059：只送本次实际改动的用户文本，不重送已入库的旧内容
    // （否则每次换图片 / 切学科都会把整篇题干重新发一遍）。
    await this.ugc.assertAllowed(
      userId,
      [dto.title, ...questionTexts(dto.content), ...(dto.tags ?? [])],
      { tag: 'timeline.update' },
    )
    const client = getSupabaseClient()
    // 内容局部更新合并（P3 链路复核发现的数据丢失）：content 为局部 patch 时
    // 先读现价再合并——详情页等调用方只传题干/答案/解答/状态，全量替换会把
    // question_images/question_label/level/stem/error_analysis/review_count 清空。
    // 显式传值（含空串/null）照常覆盖；未传的字段保留原值。
    let mergedContent: QuestionContent | undefined
    if (dto.content !== undefined) {
      const { data: cur } = await client
        .from(TABLE)
        .select('content')
        .eq('user_id', userId)
        .eq('id', id)
        .maybeSingle()
      const curContent = (cur as { content?: QuestionContent } | null)?.content ?? {}
      mergedContent = { ...curContent, ...dto.content }
    }
    // D-282（R8）：编辑保存同样把 content 内 tmp/ 临时对象转正（无 tmp/ 时零开销）
    if (mergedContent !== undefined) mergedContent = await this.promoteTempContent(mergedContent)
    const payload: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (dto.title !== undefined) payload.title = dto.title
    // ⚠️ 思傅 2026-10-29 修「保存失败 … violates foreign key constraint
    //    timeline_items_subject_id_fkey」：详情页把 null（未分类）铺成 ''、保存时又原样
    //    发回 ''，Postgres 直接抛外键 500，题干/答案全没存上。
    //    统一过 resolveSubjectId：'' / 无效 / 越权 ⇒ null，永不把 '' 写进库。
    if (dto.subject_id !== undefined) {
      payload.subject_id = await this.resolveSubjectId(userId, dto.subject_id)
    }
    if (dto.tags !== undefined) payload.tags = dto.tags
    if (mergedContent !== undefined) payload.content = mergedContent
    // 图片字段（kind=image 的「原位替换」）：
    // ⚠️ 必须支持原位替换（前端编辑已入库图片时直接 PUT file_key/thumb_key）。
    // 旧方案「新建条目+软删旧条目」会让新条目插到列表最前、旧条目软删失败时残留，
    // 造成「编辑 A 后编辑 B，打开的却是 A 的图」的错位（列表顺序每次编辑都在变）。
    //
    // ⚠️ thumb_key 与 file_key 是**两个独立存储位置**（列表渲染 thumb_url || url）。
    //    调用方只换 file_key 不换 thumb_key ⇒ 列表仍显示旧缩略图
    //    （思傅 2026-10-21 反馈「改了图列表还是旧图」的真因，非缓存）。
    //    防御：换 file_key 而未显式给 thumb_key 时，默认让缩略图跟随主图，
    //    保证任何调用方都不会留下过期缩略图。
    if (dto.file_key !== undefined) {
      // tmp/ 临时对象兜底固化（详见 promoteTempFileKey 注释）：老前端换图用 purpose='temp'
      // 上传，会把 24h 后即被回收的 key 写进 file_key，这里在服务端一律转成常驻资产。
      const promoted = await this.promoteTempFileKey(dto.file_key)
      const fileKey = promoted?.file_key || dto.file_key
      payload.file_key = fileKey
      // 缩略图优先级：与主图同源的显式值 > 固化产出的配套缩略图 > 跟随主图。
      // ⚠️ 与主图内容哈希不一致的 thumb_key 一律丢弃 —— 那必然是过期的旧缩略图。
      payload.thumb_key = (dto.thumb_key && isThumbConsistent(fileKey, dto.thumb_key))
        ? dto.thumb_key
        : (promoted?.thumb_key || fileKey)
    } else if (dto.thumb_key) {
      // 只换缩略图、不动主图（少见但合法）：显式值说了算
      payload.thumb_key = dto.thumb_key
    }
    if (dto.mastered !== undefined) {
      payload.mastered = dto.mastered
      payload.mastered_at = dto.mastered ? new Date().toISOString() : null
    }
    // 年级可手改（录错时能修）；语义与创建一致：null = 取消标注，非法值 400
    if (dto.grade !== undefined) {
      if (dto.grade !== null && normalizeGrade(dto.grade) === null) {
        throw new BadRequestException('grade 必须是 1-12 的整数或 null')
      }
      payload.grade = normalizeGrade(dto.grade)
    }

    // 1) 执行更新（只 select id，不带任何嵌入，避免关联解析失败导致 0 行）
    const { data: updated, error } = await client
      .from(TABLE)
      .update(payload)
      .eq('user_id', userId)
      .eq('id', id)
      .select('id')
    if (error) {
      // 兜底：外键类错误翻译成人话（正常路径已被 resolveSubjectId 拦掉，这里防新外键）
      if (/foreign key constraint/i.test(error.message)) {
        throw new BadRequestException('关联数据已失效（学科可能已被删除），请重新选择后再保存')
      }
      throw new Error(error.message)
    }
    // 更新命中 0 行 = 该 id 不属于当前用户 / 已软删 / 不存在
    if (!updated || updated.length === 0) {
      throw new NotFoundException('内容不存在或无权修改')
    }
    // 迁移双写：DB_PROVIDER=dual 时把同一行变更镜像到腾讯云 PG（best-effort，失败不影响主库）
    await mirrorUpdate(TABLE, payload, { user_id: userId, id })

    // 2) 单独查询返回完整记录（此时嵌入 subjects 走的是普通 SELECT，稳定返回）
    // 先失效再查：findOne 会把最新数据写回缓存，杜绝「更新后读到旧缓存」
    await invalidateUserTimeline(userId)
    return this.findOne(userId, id)
  }

  // ---------- 删除（物理删除，D-156） ----------
  async remove(userId: string, id: string): Promise<{ id: string }> {
    await this.removeMany(userId, [id])
    return { id }
  }

  /**
   * 批量**物理删除**（D-156）。
   *
   * 用户点删除就是真删，库里不再留 deleted_at 软删行、没有回收站、没有恢复入口。
   * 历史上留的软删行由每日备份前的 `gk_purge_soft_deleted` 统一清（0044）。
   *
   * ⚠️ 存储要点（复习本与项目设计.md §11.3 策略 4/5）不变，但顺序更严格：
   *   1) 先 `delete … select('id, file_hash')` —— 删完就查不到 hash 了，
   *      必须让 DELETE 自己把 hash 带回来（省一次往返，也避免「查到的和删掉的不是同一批」）；
   *   2) 只对**真正删掉的行**释放引用 —— 命中 0 行即天然幂等，
   *      不会出现重复删除把 ref_count 多减一次、连累别人共享的图被当孤儿清掉；
   *   3) 归零的 blob 才进待回收队列（由 maintenance 真删文件）。
   *
   * 🔴 `deleted_at is null` 过滤保留：只有「用户可见的行」才走这条路径。
   *    历史软删行的引用早被旧任务重复减过（详见 0044 头部注释），
   *    在这里再减一次会造成计数虚低，所以它们不归本方法管、交给 purge。
   *
   * 级联：review_events.item_id `on delete cascade`，复习历史随题一起删（真删的应有之义）。
   */
  async removeMany(userId: string, ids: string[]): Promise<{ removed: number }> {
    if (!ids.length) return { removed: 0 }
    const client = getSupabaseClient()

    // 1) 物理删除，并把删掉的行（含内容 hash）一起带回来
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

    // 2) 释放引用（只减「本次真删掉的行」；失败不阻断删除，孤儿由 GC 核对兜底）
    //    P2：批量 CAS 减引用，一次往返替代 per-hash 的 find+update（0040 的 SQL 函数）
    if (hashes.length) {
      await this.blobService.releaseMany(hashes).catch((e) =>
        console.warn('[timeline] 批量释放 blob 引用失败', e),
      )
    }

    // 3) 真删 ⇒ 列表/详情/概览缓存全部失效
    await invalidateUserTimeline(userId)
    return { removed: deleted.length }
  }

  // ---------- 按 id 批量取（含签名 URL，供 PDF 合成用） ----------
  // ⚠️ 返回 TimelineItemWithUrl（而非 TimelineItem & { url }）：合成链路要读
  //    question_image_urls（#119 复习本选题合成 = 题目条目的题面图逐张入列）。
  async listByIdsWithUrls(userId: string, ids: string[]): Promise<TimelineItemWithUrl[]> {
    if (!ids.length) return []
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('user_id', userId)
      .in('id', ids)
      .is('deleted_at', null)
    if (error) throw new Error(error.message)
    const items = (data || []) as unknown as TimelineItem[]
    const enriched = await this.withUrls(items)
    return enriched as TimelineItemWithUrl[]
  }

  // ---------- 加入 / 移出复习本 ----------
  async addToReviewBook(userId: string, ids: string[]): Promise<{ updated: number; scheduled: number }> {
    if (!ids.length) return { updated: 0, scheduled: 0 }
    const client = getSupabaseClient()
    const now = new Date().toISOString()
    // D-112：补排首档按用户档数取（精简 7 天 / 标准 1 天），整批查一次共用
    const stages = await this.graduateStages(userId)
    const { data, error } = await client
      .from(TABLE)
      .update({
        in_review_book: true,
        added_to_review_at: now,
        updated_at: now,
      })
      .eq('user_id', userId)
      .in('id', ids)
      .select('id')
    if (error) throw new Error(error.message)

    // 给「还没排程」的条目排上第一档（1 天后到期）。
    // ⚠️ 只补空、不改已有排程：重复点「加入复习本」不应把正在等的条目重置回第 1 档，
    //    否则反复勾选就能把间隔永久锁死在最短档位。
    // ⚠️ 已毕业（review_count = 5）的不再排程：它们已经走完五档。
    const { data: scheduled } = await client
      .from(TABLE)
      .update({ next_review_at: firstReviewAt(undefined, stages), updated_at: now })
      .eq('user_id', userId)
      .in('id', ids)
      .is('next_review_at', null)
      .lt('review_count', REVIEW_STAGES)
      .select('id')

    // 复习本归属变化 ⇒ review 列表 / 概览 / 排程汇总缓存失效
    await invalidateUserTimeline(userId)
    return { updated: (data || []).length, scheduled: (scheduled || []).length }
  }

  async removeFromReviewBook(userId: string, ids: string[]): Promise<{ updated: number }> {
    if (!ids.length) return { updated: 0 }
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .update({
        in_review_book: false,
        added_to_review_at: null,
        // 移出即取消排程，否则会继续占用「今日该复习」的待办位
        // （review_count / review_lapses 保留：再次加入时从原档位继续，不白费之前的复习）
        next_review_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .in('id', ids)
      .select('id')
    if (error) throw new Error(error.message)
    // 复习本归属变化 ⇒ review 列表 / 概览 / 排程汇总缓存失效
    await invalidateUserTimeline(userId)
    return { updated: (data || []).length }
  }

  /**
   * P-034 §3.1：暂停 = 家长主动临时移出，与系统毕业彻底分开。
   *
   * 与 removeFromReviewBook 的关键区别：暂停**保留 next_review_at 排程**，
   * 恢复后从原档位继续（「不白费之前的复习」）。移出则清排程、重置基准。
   * 暂停态用 review_paused 标记，in_review_book 仍置 false（不占今日待办）。
   * 埋点：暂停/恢复都不写 review_events——它不是作答，不进任何正确率分母（红线）。
   */
  async pauseFromReviewBook(userId: string, ids: string[]): Promise<{ updated: number }> {
    if (!ids.length) return { updated: 0 }
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .update({
        in_review_book: false,
        review_paused: true,
        review_paused_at: new Date().toISOString(),
        // 刻意不动 next_review_at / review_count / added_to_review_at：
        // 恢复时按原排程继续，这是「暂停 ≠ 移出」的全部意义
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId)   // 隔离红线
      .in('id', ids)
      .eq('review_paused', false)  // 幂等：已暂停的不重复打时间戳
      .select('id')
    if (error) throw new Error(error.message)
    await invalidateUserTimeline(userId)
    return { updated: (data || []).length }
  }

  /** P-034 §3.1：恢复暂停的题——清标记、回到复习本，原排程继续 */
  async restorePaused(userId: string, ids: string[]): Promise<{ updated: number; rescheduled: number }> {
    if (!ids.length) return { updated: 0, rescheduled: 0 }
    const client = getSupabaseClient()
    const now = new Date().toISOString()
    // D-112：滞留过期重排按用户档数取首档（精简 7 天 / 标准 1 天），整批查一次共用
    const stages = await this.graduateStages(userId)
    const { data, error } = await client
      .from(TABLE)
      .update({
        in_review_book: true,
        review_paused: false,
        review_paused_at: null,
        added_to_review_at: now,
        updated_at: now,
      })
      .eq('user_id', userId)
      .in('id', ids)
      .eq('review_paused', true)  // 只恢复暂停态，不碰正常在本的题
      .select('id, next_review_at')
    if (error) throw new Error(error.message)
    // 边界：暂停期间可能跨过了原到期日。若 next_review_at 已过期，重排到今天+1天，
    // 否则一恢复就是一堆逾期题（与入本错峰同理：滞留太久要重新给一个可执行的起点）。
    const restored = (data || []) as { id: string; next_review_at: string | null }[]
    const nowMs = Date.now()
    const stale = restored.filter((r) => {
      if (!r.next_review_at) return false
      const t = new Date(r.next_review_at).getTime()
      return !Number.isNaN(t) && t < nowMs
    }).map((r) => r.id)
    if (stale.length) {
      await client
        .from(TABLE)
        .update({ next_review_at: firstReviewAt(undefined, stages), updated_at: now })
        .eq('user_id', userId)
        .in('id', stale)
    }
    await invalidateUserTimeline(userId)
    return { updated: restored.length, rescheduled: stale.length }
  }

  /** P-034 §3.1：列出当前用户暂停的题（供「查看已暂停（N）」入口） */
  async listPaused(userId: string): Promise<TimelineItem[]> {
    const { data, error } = await getSupabaseClient()
      .from(TABLE)
      .select('*')
      .eq('user_id', userId)   // 隔离红线
      .eq('review_paused', true)
      .is('deleted_at', null)
      .order('review_paused_at', { ascending: false })
      .limit(200)
    if (error) throw new Error(error.message)
    return this.withUrls((data || []) as TimelineItem[])
  }

  // ---------- P2-17 相似题推荐（基于用户自建错题历史） ----------
  async findSimilar(userId: string, id: string, limit = 5) {
    return findSimilarQuestions(userId, id, limit)
  }

  // ---------- C4 复习排程：记录一次复习 ----------
  /**
   * 记录一次复习结果，推进或回退排程（推导见 ./review.ts 的 advanceReview）。
   *
   * 为什么必须区分对错：
   *   旧实现只有一个「今天复习了 ✓」按钮，做对做错一个样 ⇒ review_count 单调递增，
   *   五档走完就「毕业」，与是否真的记住毫无关系。而分散练习的收益前提是**成功提取**
   *   （Roediger & Karpicke 2006），答错说明这次提取失败，间隔必须回到最短档位。
   *
   * @param result 'correct' 做对（推进一档）/ 'wrong' 做错（归零，明天再来）
   */
  async review(userId: string, id: string, result: ReviewResult = 'correct') {
    const item = await this.findOne(userId, id)
    // P-034 §3.2：毕业阈值按用户设定（2 快节奏 / 5 标准）；默认 5 与 M15 一致
    const stages = await this.graduateStages(userId)
    const adv = advanceReview(item, result, new Date(), stages)
    const client = getSupabaseClient()
    const now = new Date().toISOString()

    /**
     * P-033（C）五档走完即自动移出复习本 —— 思傅 2026-11-18 拍板「系统判定自动出本」。
     *
     * 为什么这里可以自动出本：`advanceReview()` 的 wrong 分支把 `review_count` 归零，
     * 故「走完五档」严格等价于**连续 5 次成功提取**——这正是 20a M15「毕业：连续 5 次做对」
     * 与 M7「做成的次数 > 夸奖」的落地形态。机制早就存在，此前只是把 `next_review_at`
     * 置空、题**仍留在复习本**（旧的 detail 文案甚至明写「仍留在复习本」），
     * 于是「已掌握」在界面上不存在，家长只能自己拿笔记着哪题该移出。
     *
     * 为什么不在毕业时清 `review_count`：`removeFromReviewBook` 的既有约定是
     * 「移出保留计数，再次加入从原档位继续，不白费之前的复习」。毕业同理，
     * 家长若把题重新加回本，它仍是「已连续成功 5 次」的状态，不该从头再来。
     */
    const graduated = adv.review_count >= stages

    // check-isolation-ignore: user_id 隔离在本链末尾 .eq（update 对象字段多，超出 12 行窗口）
    const { data, error } = await client
      .from(TABLE)
      .update({
        review_count: adv.review_count,
        review_lapses: adv.review_lapses,
        last_reviewed_at: adv.last_reviewed_at,
        next_review_at: adv.next_review_at,
        // 未入本的题被直接复习时自动入本（否则排程无处生根：不在本里就不参与待办）；
        // 毕业则反向：自动出本，`added_to_review_at` 一并清空（出本的定义就是「不占待办」）
        in_review_book: !graduated,
        added_to_review_at: graduated ? null : (item.added_to_review_at || now),
        // P-034 §3.1：真正做了复习即自动解除暂停（暂停态的题被复习说明家长又捡回来了）
        review_paused: false,
        review_paused_at: null,
        updated_at: now,
      })
      .eq('user_id', userId)   // 隔离红线：不带上就是越权改别人数据
      .eq('id', id)
      .is('deleted_at', null)
      .select('id')
    if (error) throw new Error(error.message)
    if (!data || !data.length) throw new NotFoundException('题目不存在')

    // ---- 结果指标埋点（GK-OPS-22 §6；迁移 0021 review_events）----
    // 为什么必须有这一行：OPS-22 规定唯一够格的结果指标是
    //   「到期首次作答正确率（按档位分组）」，而 0019 只存了**累计状态**
    //   （review_count / review_lapses），推不出"每一次到期第一次作答对没对"；
    //   一个到期周期内答错后重做会把正确率系统性高估，正是 20a M3 要防的。
    // 三条纪律：① 只记流水、不参与任何业务判定；② 不外发；③ **失败不阻断作答**
    //   ——埋点挂了不能让孩子刚做完的这次白做（这是埋点最容易犯的错：为观测牺牲功能）。
    try {
      const dueAt = item.next_review_at ? new Date(item.next_review_at) : null
      await client.from('review_events').insert({
        user_id: userId, // 隔离红线（RLS 未启用）
        item_id: id,
        result,
        stage_before: item.review_count ?? 0,
        stage_after: adv.review_count,
        // due_on 用本地日：分组键要的是「哪一天」，用 UTC 会把晚上 8 点后的作答算到第二天
        due_on: dueAt ? localDayKey(dueAt) : null,
        // 是否已逾期：到期日早于今天（YYYY-MM-DD 可字典序比较，避开时区体操）
        is_overdue: dueAt ? localDayKey(dueAt) < localDayKey(new Date(now)) : false,
        occurred_at: now,
      })
    } catch (e) {
      // ⚠️ 刻意吞掉：埋点失败只记日志。但**必须记**（不能 catch {}），
      //    否则「指标没出数」会被误判成「没人复习」，而不是「埋点坏了」。
      console.error('[timeline] 复习事件写入失败（不阻断作答）:', id, (e as Error)?.message || e)
    }

    await invalidateUserTimeline(userId)
    // 回给前端的 plan 必须与落库结果一致：毕业时 in_review_book=false，
    // 否则详情页会显示「第 5/5 档」却又「已加入复习本」，自相矛盾
    const merged = {
      ...item,
      ...adv,
      in_review_book: !graduated,
      added_to_review_at: graduated ? null : (item.added_to_review_at || now),
      review_paused: false,
    }
    return {
      review_count: adv.review_count,
      review_lapses: adv.review_lapses,
      last_reviewed_at: adv.last_reviewed_at,
      next_review_at: adv.next_review_at,
      plan: buildReviewPlan(merged, new Date(), stages),
    }
  }

  /**
   * 复习排程汇总：给「今日该复习 N 题」这个入口供数。
   *
   * 三个数字分别对应三种真实处境，不能只给一个 due：
   *   due_today   —— 今天该做（含逾期）；这是唯一需要推动用户行动的数字
   *   unscheduled —— 在复习本但没排程；通常意味着历史数据或代码漏排，属异常信号
   *   graduated   —— 五档走完；用来向家长证明「这些已经掌握」，不是失败
   *
   * ⚠️ 实现上刻意只发**一次查询**、计数在本地算：
   *   早先版本用 5 个 `count:'exact', head:true` 并行查（in_book / due / 未排程 / 毕业 / 最近到期）。
   *   两个问题——① 5 次跨境往返任一卡住就整体超时（实测出现过 >60s）；
   *   ② 5 个独立查询不是同一快照，due_today 可能与 due 列表条数对不上，
   *   用户会看到「今天该复习 3 题」点进去只有 2 条。
   *   复习本是**用户级小集合**（几十到几百条），一次取回全部再在内存里分组既更快也更一致。
   */
  async reviewSummary(userId: string) {
    const cacheKey = `${TL_REVIEW_SUM_KEY}${userId}`
    const cached = await cacheGet<ReviewSummary>(cacheKey)
    if (cached) return cached

    const client = getSupabaseClient()
    // P-034 §3.2：毕业判据按用户档数；快节奏用户 2 档毕业的题 review_count=2，
    // 若仍按 REVIEW_STAGES(5) 统计就永远显示「已掌握 0」——口径必须跟着设置走。
    const stages = await this.graduateStages(userId)
    const { data, error } = await client
      .from(TABLE)
      .select('next_review_at, review_count')
      .eq('user_id', userId)     // 隔离红线
      .is('deleted_at', null)
      .eq('in_review_book', true)
      .limit(SUMMARY_SCAN_LIMIT)
    if (error) throw new Error(error.message)

    const rows = (data || []) as { next_review_at: string | null; review_count: number | null }[]

    /**
     * P-033（C）：已毕业且已出本的题数。判据与 `buildReviewPlan` 同源
     * （连续成功到顶 + 无下次到期），只是这批行不在 `in_review_book=true` 的集合里。
     * 独立一次 head 查询，只要 count；失败降级为 0 并记日志——它是展示统计，
     * 不该让整个汇总接口陪着挂掉（同埋点原则：观测不能牺牲功能）。
     */
    let graduatedOut = 0
    try {
      const { count } = await client
        .from(TABLE)
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('deleted_at', null)
        .eq('in_review_book', false)
        .gte('review_count', stages)   // P-034 §3.2：按用户档数（不再写死 REVIEW_STAGES）
        .is('next_review_at', null)
      graduatedOut = count || 0
    } catch (e) {
      console.error('[timeline] 已掌握题数统计失败（不影响汇总）:', (e as Error)?.message || e)
    }

    /**
     * P-034 §3.1/§3.3：暂停数 + 挂起数（都是采纳层信号，不进效果结论）。
     * 两次独立 head 查询，失败各降级为 0 并记日志——与 graduatedOut 同口径：
     * 展示统计不能让整个汇总接口陪着挂掉。
     */
    let pausedCount = 0
    try {
      const { count } = await client
        .from(TABLE)
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('deleted_at', null)
        .eq('review_paused', true)
      pausedCount = count || 0
    } catch (e) {
      console.error('[timeline] 暂停题数统计失败（不影响汇总）:', (e as Error)?.message || e)
    }
    let staleCount = 0
    try {
      const staleBefore = new Date(Date.now() - REVIEW_STALE_DAYS * 86400_000).toISOString()
      const { count } = await client
        .from(TABLE)
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('deleted_at', null)
        .eq('in_review_book', true)
        .lt('next_review_at', staleBefore)
      staleCount = count || 0
    } catch (e) {
      console.error('[timeline] 挂起题数统计失败（不影响汇总）:', (e as Error)?.message || e)
    }
    const now = new Date()
    // 与 buildReviewPlan 的判定同源（本地日界）：跨端比较一律走时间戳，
    // 不要拿 ISO 字符串比较 —— Postgres 回的是 "+00:00"，JS 生成的是 "Z"。
    const endTodayMs = endOfLocalDay(now).getTime()

    let dueToday = 0
    let unscheduled = 0
    let graduated = 0
    let nextDueMs: number | null = null
    let nextDueAt: string | null = null

    for (const row of rows) {
      const nra = row.next_review_at
      const count = Number(row.review_count) || 0
      if (!nra) {
        if (count >= stages) graduated++   // P-034 §3.2：按用户档数
        else unscheduled++
        continue
      }
      const ms = new Date(nra).getTime()
      if (Number.isNaN(ms)) { unscheduled++; continue }
      if (ms <= endTodayMs) {
        dueToday++
      } else if (nextDueMs === null || ms < nextDueMs) {
        nextDueMs = ms
        nextDueAt = nra
      }
    }

    const result: ReviewSummary = {
      in_book: rows.length,
      due_today: dueToday,
      unscheduled,
      /**
       * P-033（C）：毕业题**已自动出本**，而上面这批行是按 `in_review_book=true`
       * 取的，故本批里 `graduated` 只会命中「存量未跑 0034 迁移」的题。
       * 若不补下面这一次统计，`graduated` 会恒为 0（新库上线后立刻就是 0），
       * 家长就看不到「系统判定我已掌握多少题」——这是 F-2 层唯一由系统给出、
       * 而非用户自评的正反馈，丢了它等于把掌握改成不可见（M7 的抓手消失）。
       */
      graduated: graduated + graduatedOut,
      paused: pausedCount,
      stale: staleCount,
      next_due_at: nextDueAt,
    }
    await cacheSet(cacheKey, result)
    return result
  }

  // ---------- 首页概览 ----------
  async overview(userId: string): Promise<OverviewResult> {
    // 读缓存 30s（首页每次进入都打 6 个并行查询，是重复请求大户）
    const cacheKey = `${TL_OV_KEY}${userId}`
    const cached = await cacheGet<OverviewResult>(cacheKey)
    if (cached) return cached

    const client = getSupabaseClient()
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
    const base = () =>
      client.from(TABLE).select('id', { count: 'exact', head: true })
        .eq('user_id', userId).is('deleted_at', null)

    const [totalRes, weekRes, pendingRes, reviewRes, dueRes, subjectRowsRes, recentRes] = await Promise.all([
      base(),
      base().gte('created_at', weekAgo),
      base().eq('kind', 'question').eq('content->>status', 'pending'),
      base().eq('in_review_book', true),
      // 今日该复习（含逾期）：首页「复习本」卡片靠它显示待办角标
      base().eq('in_review_book', true).lte('next_review_at', endOfLocalDay().toISOString()),
      client
        .from(TABLE)
        .select('subject_id, subjects:subject_id(id, name, color)')
        .eq('user_id', userId)
        .is('deleted_at', null),
      client
        .from(TABLE)
        .select(SELECT_COLS)
        .eq('user_id', userId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(6),
    ])

    // 聚合学科统计
    const statsMap: Record<string, { subject_id: string; name: string; color: string; count: number; week_count: number }> = {}
    for (const row of (subjectRowsRes.data || []) as any[]) {
      const sid = row.subject_id || 'none'
      const meta = row.subjects
      if (!statsMap[sid]) {
        statsMap[sid] = {
          subject_id: sid,
          name: meta?.name || '未分类',
          color: meta?.color || 'gray-500',
          count: 0,
          week_count: 0,
        }
      }
      statsMap[sid].count += 1
    }

    const result = {
      total: totalRes.count || 0,
      week_total: weekRes.count || 0,
      pending: pendingRes.count || 0,
      review_total: reviewRes.count || 0,
      review_due: dueRes.count || 0,
      subject_stats: Object.values(statsMap),
      recent: (recentRes.data || []) as unknown as TimelineItem[],
    }
    await cacheSet(cacheKey, result)
    return result
  }
}
