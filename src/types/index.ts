// ============================================================
// v4 统一数据模型 + 展示工具
// 依据：数据库重新设计-v4.md（统一 timeline_items + 多租户 + 匿名）
// 说明：旧的 Question / Material 双模型已合并为 TimelineItem
// ============================================================

// 学科
export interface Subject {
  id: string
  user_id: string
  name: string
  color: string
  sort_order: number
  created_at?: string
}

// ---------- 答案附件（思傅 2026-10-21：答案支持图片 / 文档 / 文本）----------
export type AnswerAttachmentType = 'image' | 'doc' | 'text'

/** 答案来源：手填 / 联网搜索 / OCR 识别 / 资料库选取 */
export type AnswerSource = 'manual' | 'search' | 'ocr' | 'library'

/**
 * 一条答案附件。
 *
 * ⚠️ 一一对应：答案**内嵌在题目记录的 content 里**，与题目同属一条数据，
 *    因此不存在「答案挂到别的题上」的可能（详见「题目答案功能-设计方案.md」§1.2）。
 */
export interface AnswerAttachment {
  id: string
  type: AnswerAttachmentType
  file_key?: string
  thumb_key?: string
  /**
   * 服务端只在「详情列表」给附件补签名 URL（timeline.service.enrich）。
   * 新加的附件在**当前会话**必须自带这两个值，否则附件列表只显示「资料」
   * 且点不开（D-084）；刷新后由详情接口回补。
   */
  url?: string
  thumb_url?: string
  name?: string
  mime?: string
  size?: number
  /** type=text 时承载正文 */
  text?: string
  source?: AnswerSource
  /** source=library 时的资料库条目 id */
  ref_id?: string
  /** source=search 时的参考链接 */
  refs?: { title: string; url: string }[]
  created_at: string
}

/** P-034（图文混排）题干内嵌图：slot 与题干 `[图N]` 一一对应 */
export interface QuestionInlineFigure {
  slot: number
  file_key: string
  width?: number
  height?: number
}

// 题目结构化内容（存于 timeline_items.content）
export interface QuestionContent {
  question?: string
  answer?: string
  solution?: string
  wrong_answer?: string
  status?: 'answered' | 'pending'
  /** 旧版图片 file_key（早期识别流程写入；新流程用 question_images/answer_images，此字段仅兜底渲染与删除） */
  images?: string[]
  /** 以下字段与后端 timeline 存储对齐，消除前后端类型漂移（错题提取切块流程写入） */
  question_images?: string[]
  answer_images?: string[]
  /**
   * P-034（图文混排）：题干内嵌图。题干文本里的 `[图N]` 是可见占位锚点，
   * 这里按 slot=N 存图片对象 key 与尺寸；展示时把 `[图N]` 换成真图。
   * 与 question_images（整张题面照片）语义独立，删题面图不影响内嵌图。
   */
  question_inline_figures?: QuestionInlineFigure[]
  /** D-155：出卷定档（inline=文字+原位图 / whole=整题裁块 / none=纯文字） */
  figure_mode?: 'inline' | 'whole' | 'none' | 'page'
  /** D-155 / P2：首次识别原文快照（只写一次，可一键恢复） */
  raw_ocr_text?: string
  /** 层级：1=大题/父题，2=小题/子题 */
  level?: number
  /** 所属父题下标；顶层为 null */
  parent_index?: number | null
  /** 所属大题完整题干（子题携带，独立可读） */
  stem?: string
  /** P2-16 错因分析结论（本地规则引擎产出） */
  error_analysis?: ErrorAnalysis
  /** P3：规范题号标签（如 "预习案·Ⅱ.汉译英 18"），收件箱唯一指认题目 */
  question_label?: string
  /** D-300：母卷随题——母卷原图 key / 全部来源页 key（自动分题保存；只存一张，多题共用） */
  source_image_key?: string | null
  source_image_keys?: string[]
  /** D-286：旧数据资料库母卷条目 id（仅兼容读取，新保存不写） */
  source_doc_id?: string | null
  /** P2-18 艾宾浩斯复习阶段计数：已完成复习次数 */
  review_count?: number
  // ---------- 答案（思傅 2026-10-21）----------
  /** 答案附件（图片 / 文档 / 文本），与题目同记录存储 ⇒ 不可能挂错题 */
  answer_attachments?: AnswerAttachment[]
  answer_source?: AnswerSource | 'mixed'
  /** 联网搜索命中的参考来源 */
  answer_refs?: { title: string; url?: string }[]
  answer_searched_at?: string
}

/** P2-16 错因分析结论 */
export interface ErrorAnalysis {
  type:
    | 'no-answer'
    | 'unscored'
    | 'careless-sign'
    | 'careless-calc'
    | 'concept-mix'
    | 'misread'
    | 'method-step'
    | 'unknown'
  label: string
  reason: string
  suggestion: string
  sbert?: number
}

/**
 * C4 复习排程计划（后端 timeline/review.ts 现算，随详情下发）
 * ⚠️ 前端**不再自己算**间隔：两端各算一份必然漂移，且算法改一次要改两处。
 */
export interface ReviewStage {
  /** 第几档（从 1 起） */
  stage: number
  /** 该档间隔天数（1/3/7/14/28） */
  interval_days: number
  done: boolean
  /** 是否正在等这一档 */
  current: boolean
}

/** 到期状态：out 不在本 / unscheduled 未排程 / due 今天该复习 / upcoming 未到期 / graduated 走完所选档数 */
export type ReviewDueStatus = 'out' | 'unscheduled' | 'due' | 'upcoming' | 'graduated'

export interface ReviewPlan {
  in_review_book: boolean
  review_count: number
  /** 累计答错次数（只记账） */
  review_lapses: number
  total_stages: number
  completed: boolean
  status: ReviewDueStatus
  next_review_at: string | null
  /** 逾期天数（未到期为 0） */
  overdue_days: number
  /** 距到期还有几天（逾期为 0；未排程/已毕业为 null） */
  days_until_due: number | null
  last_reviewed_at: string | null
  schedule: ReviewStage[]
}

/** 复习排程汇总（「今日该复习 N 题」入口） */
export interface ReviewSummary {
  in_book: number
  due_today: number
  unscheduled: number
  graduated: number
  /** P-034 §3.1 家长暂停的题数 */
  paused: number
  /** P-034 §3.3 挂起超过 7 天未记结果的题数（采纳层信号） */
  stale: number
  next_due_at: string | null
}

/** P2-17 相似题推荐项 */
export interface SimilarItem {
  id: string
  question: string
  answer: string
  score: number
  shared_tags: string[]
}

export type TimelineKind = 'image' | 'question'
export type TimelineScope = 'recent' | 'review'

// 统一收件箱条目（最近题目 / 复习本 / 资料图片 三合一）
export interface TimelineItem {
  id: string
  user_id: string
  subject_id: string | null
  kind: TimelineKind
  title: string | null

  // 文件（kind=image）
  file_key: string | null
  thumb_key: string | null
  mime_type: string | null
  width: number | null
  height: number | null
  size_bytes: number | null
  file_hash: string | null

  // 题目（kind=question）
  content: QuestionContent
  source: string | null

  /**
   * 年级快照（`P-005`）：1–12，null / undefined = 未标注（存量题）。
   * 检索结果里可用它标注「这条来自相邻年级」。
   */
  grade?: number | null

  // 复习本
  in_review_book: boolean
  added_to_review_at: string | null

  // 复习排程（0019）
  /** 已走过的档位 0..5：做对 +1、做错归零、满 5 毕业 */
  review_count?: number
  last_reviewed_at?: string | null
  /** 下次到期；null = 未排程或已毕业 */
  next_review_at?: string | null
  review_lapses?: number
  /** 详情接口附带的现算计划（列表不带） */
  review_plan?: ReviewPlan

  // 标签与状态
  tags: string[]
  mastered: boolean
  mastered_at: string | null
  created_at: string
  updated_at: string

  // 关联学科（后端 select 时附带）
  subjects?: Pick<Subject, 'id' | 'name' | 'color'> | null

  // 返回前端时后端补的签名 URL
  url?: string
  thumb_url?: string
  image_urls?: string[]
  /** 题面图签名 URL（来自 content.question_images） */
  question_image_urls?: string[]
  /** P-034：题干内嵌图签名 URL，与 content.question_inline_figures 同序 */
  question_inline_figure_urls?: (string | undefined)[]
  /** 答题卡/答案图签名 URL（来自 content.answer_images） */
  answer_image_urls?: string[]
  /** D-300：母卷原图签名 URL（来自 content.source_image_keys / source_image_key；详情页核对原卷） */
  source_image_urls?: string[]
  /** 答案附件（后端已补签名 URL / 缩略图 URL） */
  answer_attachments?: (AnswerAttachment & { url?: string; thumb_url?: string })[]
}

// 资料库文档（外部 PDF / Word / TXT / 图片等）
export interface LibraryDoc {
  id: string
  user_id: string
  subject_id: string | null
  name: string
  file_key: string
  thumb_key: string | null
  mime_type: string | null
  width: number | null
  height: number | null
  size_bytes: number | null
  source: string | null
  tags: string[]
  /** 年级快照（`P-005`）：1–12，null / undefined = 未标注（存量资料） */
  grade?: number | null
  /** D-068：所属文件夹；null / undefined = 未归类（根目录） */
  folder_id?: string | null
  /** D-133：正文文字层状态（ok/pending/none/skipped/too_big）；只有 ok 才能按内容检索 */
  text_status?: string | null
  /** D-133/P-046：隐藏 OCR 检索层状态；ocr_text 永不返回给前端展示 */
  ocr_status?: 'pending' | 'indexed' | 'failed' | 'skipped'
  ocr_source?: 'machine' | 'reviewed'
  created_at: string
  url?: string
  thumb_url?: string
  subjects?: Pick<Subject, 'id' | 'name' | 'color'> | null
}

// 导出文档（汇总 Word / 合成 PDF）—— 系统生成产物，与「资料库」（用户上传）互斥
export interface DocItem {
  id: string
  user_id: string
  title: string
  type: string
  file_key: string
  mime_type: string | null
  size_bytes: number | null
  meta?: Record<string, unknown>
  /** P-036 D2：归属学科（single 时非空） */
  subject_id?: string | null
  /** P-036 D2：single / mixed（多科目综合，虚拟）/ none */
  subject_scope?: 'single' | 'mixed' | 'none'
  /** P-036 D2：成品文件夹（独立 document_folders） */
  folder_id?: string | null
  created_at: string
  url?: string
}

/** P-036 D2：导出成品文件夹（与资料库文件夹独立） */
export interface DocumentFolder {
  id: string
  user_id: string
  parent_id: string | null
  name: string
  created_at: string
}

// 通用信封响应
export interface ApiEnvelope<T> {
  code: number
  msg: string
  data: T
}

// 分页结果
/**
 * 年级检索的落地情况（`P-005`）。只有**传了 grade** 的请求才会带这个字段。
 * ⚠️ 用「字段不存在」而不是 `null` 表示「没按年级筛」——
 *    避免把「没筛」误读成「筛了但没命中」，那会让 UI 弹出错误的空态提示。
 */
export interface GradeScope {
  /** 请求的年级 */
  requested: number
  /** 实际使用的年级序列（本年级在首位；扩散时长度 > 1） */
  used: number[]
  /** 是否发生了相邻年级扩散 */
  spread: boolean
}

export interface Paged<T> {
  list: T[]
  total: number
  page: number
  page_size: number
  grade_scope?: GradeScope
}

// 首页概览统计
export interface Overview {
  total: number
  week_total: number
  pending: number
  review_total: number
  /** 今日该复习（含逾期） */
  review_due?: number
  subject_stats: { subject_id: string; name: string; color: string; count: number; week_count: number }[]
  recent: TimelineItem[]
}

// ------------------------------------------------------------
// 学科颜色 → 完整 Tailwind 类名
// ⚠️ 必须为完整字符串，JIT 才能识别（不可拼接）
// 与后端 DEFAULT_SUBJECTS 的 color 取值一一对应
// ------------------------------------------------------------
export interface SubjectColorToken {
  badge: string
  bar: string
  dot: string
  soft: string
  text: string
}

export const SUBJECT_COLOR_MAP: Record<string, SubjectColorToken> = {
  'red-500': { badge: 'bg-red-50 text-red-700 border-red-200', bar: 'bg-red-500', dot: 'bg-red-500', soft: 'bg-red-50', text: 'text-red-700' },
  'blue-500': { badge: 'bg-blue-50 text-blue-700 border-blue-200', bar: 'bg-blue-500', dot: 'bg-blue-500', soft: 'bg-blue-50', text: 'text-blue-700' },
  'green-500': { badge: 'bg-green-50 text-green-700 border-green-200', bar: 'bg-green-500', dot: 'bg-green-500', soft: 'bg-green-50', text: 'text-green-700' },
  'purple-500': { badge: 'bg-purple-50 text-purple-700 border-purple-200', bar: 'bg-purple-500', dot: 'bg-purple-500', soft: 'bg-purple-50', text: 'text-purple-700' },
  'orange-500': { badge: 'bg-orange-50 text-orange-700 border-orange-200', bar: 'bg-orange-500', dot: 'bg-orange-500', soft: 'bg-orange-50', text: 'text-orange-700' },
  'teal-500': { badge: 'bg-teal-50 text-teal-700 border-teal-200', bar: 'bg-teal-500', dot: 'bg-teal-500', soft: 'bg-teal-50', text: 'text-teal-700' },
  'amber-500': { badge: 'bg-amber-50 text-amber-700 border-amber-200', bar: 'bg-amber-500', dot: 'bg-amber-500', soft: 'bg-amber-50', text: 'text-amber-700' },
  'cyan-500': { badge: 'bg-cyan-50 text-cyan-700 border-cyan-200', bar: 'bg-cyan-500', dot: 'bg-cyan-500', soft: 'bg-cyan-50', text: 'text-cyan-700' },
  'pink-500': { badge: 'bg-pink-50 text-pink-700 border-pink-200', bar: 'bg-pink-500', dot: 'bg-pink-500', soft: 'bg-pink-50', text: 'text-pink-700' },
  'gray-500': { badge: 'bg-gray-50 text-gray-600 border-gray-200', bar: 'bg-gray-500', dot: 'bg-gray-500', soft: 'bg-gray-50', text: 'text-gray-600' },
  // 兼容旧数据中可能出现的色值
  'rose-600': { badge: 'bg-rose-50 text-rose-700 border-rose-200', bar: 'bg-rose-600', dot: 'bg-rose-600', soft: 'bg-rose-50', text: 'text-rose-700' },
  'emerald-700': { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', bar: 'bg-emerald-700', dot: 'bg-emerald-700', soft: 'bg-emerald-50', text: 'text-emerald-700' },
  'violet-600': { badge: 'bg-violet-50 text-violet-700 border-violet-200', bar: 'bg-violet-600', dot: 'bg-violet-600', soft: 'bg-violet-50', text: 'text-violet-700' },
}

export function getSubjectColor(color?: string) {
  if (color && SUBJECT_COLOR_MAP[color]) return SUBJECT_COLOR_MAP[color]
  return SUBJECT_COLOR_MAP['gray-500']
}

// ------------------------------------------------------------
// 展示工具
// ------------------------------------------------------------
export function itemTitle(item: TimelineItem): string {
  if (item.title) return item.title
  if (item.kind === 'question') return item.content?.question || '（图片题目）'
  return '图片资料'
}

export function itemAnswered(item: TimelineItem): boolean {
  return item.kind === 'question' && !!item.content?.answer
}

export function itemStatus(item: TimelineItem): 'answered' | 'pending' {
  if (item.kind !== 'question') return 'answered'
  const c = item.content || {}
  /**
   * D-087：图片答案已经写进 answer_images / answer_attachments，但 status 还停在
   * pending（saveAnswer 只传附件时不碰 status）⇒ 列表误挂「待找答案」。
   * 已有答案内容优先于过期的 status：只有确实没有任何答案载体时才认 pending。
   * 不在这里写库，只修正展示——老数据无需迁移也能正确显示。
   */
  const hasImageAnswer = (c.answer_images || []).length > 0 || (item.answer_image_urls || []).some(Boolean)
  const hasFileAnswer = (c.answer_attachments || []).some((a) => !!(a?.file_key || a?.url))
  if (hasImageAnswer || hasFileAnswer) return 'answered'
  return c.status || (c.answer ? 'answered' : 'pending')
}

/** 跨端时间格式化 YYYY-MM-DD HH:mm */
export function formatTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 简短日期 M/D */
export function formatDate(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getMonth() + 1}/${d.getDate()}`
}

/** 跨端截断（小程序对 line-clamp 支持不稳定） */
export function truncate(s: string, n: number): string {
  if (!s) return ''
  return s.length > n ? `${s.slice(0, n)}…` : s
}
