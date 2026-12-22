import type { ErrorAnalysis } from '../ocr/ocr.types'

export type TimelineKind = 'image' | 'question'

export type TimelineScope = 'recent' | 'review'

// ---------- 答案附件（思傅 2026-10-21：答案支持图片 / 文档 / 文本多类型） ----------

export type AnswerAttachmentType = 'image' | 'doc' | 'text'

/** 答案来源：手填 / 联网搜索 / OCR 识别 / 资料库选取（可溯源） */
export type AnswerSource = 'manual' | 'search' | 'ocr' | 'library'

/**
 * 一条答案附件。
 *
 * ⚠️ 一一对应保证：答案**内嵌在题目记录的 content 里**（不是独立表、不是靠外键），
 *    因此物理上不存在「答案挂到别的题上」的可能 —— 见「题目答案功能-设计方案.md」§1.2。
 */
export interface AnswerAttachment {
  /** 附件唯一 id（删除 / 排序 / 前端 key 用） */
  id: string
  type: AnswerAttachmentType
  /** 对象存储 key（image / doc） */
  file_key?: string
  /** 图片缩略图 key */
  thumb_key?: string
  /** 原始文件名（文档如「期中解析.pdf」） */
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

/**
 * P-034（图文混排）题干内嵌图形。
 * 与题干文本里的可见占位符 `[图N]` 一一对应：slot=N 的图渲染时替换 `[图N]`。
 * file_key 存对象 key（与题面图同一存储），展示前由 withUrls 派生签名 URL。
 */
export interface QuestionInlineFigure {
  /** 对应题干 [图N] 的 N，从 1 起；同一题内唯一 */
  slot: number
  /** 对象存储 key（attach 上传，不建独立 timeline 条目） */
  file_key: string
  /** 原始像素，展示时按比例缩放（宽满父容器） */
  width?: number
  height?: number
}

/** 题目的结构化内容（存于 timeline_items.content） */
export interface QuestionContent {
  question?: string
  answer?: string
  solution?: string
  wrong_answer?: string
  images?: string[]
  status?: 'answered' | 'pending'
  /** 题面图 file_key（与答题卡图区分存储，避免混在 images[] 里分不清） */
  question_images?: string[]
  /** 答题卡 / 答案图 file_key */
  answer_images?: string[]
  /**
   * P-034（图文混排）：题干内嵌图形。文字里用 `[图N]` 作可见占位锚点，
   * 这里按 slot=N 存对应的图片 file_key 与原始尺寸；展示时把占位符换成图。
   *
   * 为什么不放进 question_images：那是「整张题面照片」，混排图是从中裁出的
   * 局部几何图，语义与生命周期都不同（删题面图不应连带删内嵌图）。
   * content 是 jsonb 浅合并 ⇒ 新字段免迁移；老数据没有此字段 = 纯文本渲染。
   */
  question_inline_figures?: QuestionInlineFigure[]
  /**
   * D-155 / P1：出卷定档（inline=题干文字+[图N]原位图 / whole=整题裁块 / none=纯文字。
   * page 为将来「整页保留」预留）。缺失时由 pdf/document 共用的 resolveFigureMode 推断。
   */
  figure_mode?: 'inline' | 'whole' | 'none' | 'page'
  /**
   * D-155 / P2：首次识别原文（只写一次，不被用户编辑覆盖）。
   * 老数据无此字段；有值时详情页可一键「恢复识别原文」。
   */
  raw_ocr_text?: string
  /**
   * D-285：隐藏 OCR 文本（自动分题按框入库时随题保存）。
   * 不随列表/详情下发前端（withUrls 剥离），只作关键词检索依据；
   * 详情页点图片「识别」时经 GET /api/timeline/:id/ocr-text 直接取回展示，不再跑 OCR。
   */
  ocr_text?: string
  /**
   * D-286：来源母卷引用（整图存资料库母卷，⛔ 不是题；拆出的题只引用它）。
   * D-300：母卷改为随分题保存（不再建资料库条目）——新数据只写 source_image_key /
   * source_image_keys（只存一张原图，同页/同题组的多道分题共用同一个 key）。
   * source_doc_id 仅保留读取旧数据（旧版资料库 paper_source 条目 id），新代码不写。
   * content 是 jsonb 浅合并 ⇒ 免迁移；老数据无此字段。
   */
  source_doc_id?: string | null
  /** D-300：母卷原图 key（= source_image_keys[0]，老数据/单页题兼容） */
  source_image_key?: string | null
  /** D-300：本题涉及的母卷来源页 key 列表（分段/跨页题按分段页序去重；多题共用同一 key） */
  source_image_keys?: string[]
  /** 层级：1=大题/父题，2=小题/子题 */
  level?: number
  /** 所属父题在识别结果数组中的下标；顶层题为 null */
  parent_index?: number | null
  /** 所属大题完整题干（子题携带，可脱离父题独立读懂） */
  stem?: string
  /** P2-16 错因分析结论（本地规则引擎产出；SBERT 分可选） */
  error_analysis?: ErrorAnalysis
  /**
   * P3：规范题号标签（如 "预习案·Ⅱ.汉译英 18"）。
   * 两节各自重起题号时数字有歧义，标签才能唯一指认题目（#129 P1 产出，
   * P3 起随保存落库，供错题库查看/检索/复习时识别「这是哪一节哪一道」）。
   */
  question_label?: string
  /**
   * @deprecated 旧版复习计数（存于 content JSON）。0019 起真相是独立列 `review_count`，
   * 该字段仅为兼容旧数据与旧前端包保留，新代码一律读列（见 review.ts）。
   */
  review_count?: number
  // ---------- 答案（思傅 2026-10-21）----------
  /** 答案附件：图片 / 文档 / 文本片段，与题目同记录存储 ⇒ 不可能挂错题 */
  answer_attachments?: AnswerAttachment[]
  /** 答案来源：manual 手填 / search 联网搜索 / ocr 识别 / mixed 混合 */
  answer_source?: AnswerSource | 'mixed'
  /** 联网搜索命中的参考来源（与附件解耦，便于单独展示「来源」） */
  answer_refs?: { title: string; url?: string }[]
  /** 最近一次联网搜答案的时间 */
  answer_searched_at?: string
}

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
  // 复习本
  in_review_book: boolean
  added_to_review_at: string | null
  // 复习排程（migrations/0019）：档位与到期时间，排程计算见 ./review.ts
  /** 已走过的间隔档位（0..5）。做对 +1，做错归零，满 5 即毕业 */
  review_count: number
  /** 最近一次实际复习时间 */
  last_reviewed_at: string | null
  /** 下次到期时间；null = 未排程或已毕业 */
  next_review_at: string | null
  /** 累计答错次数（只记账，不参与排程） */
  review_lapses: number
  /**
   * 年级快照（migrations/0025，`P-005`）：1..12，null = 未标注（存量数据）。
   * ⚠️ 是**创建时**的用户年级，升学不改写历史值；检索时按它做匹配与相邻扩散。
   * 声明为可选：0025 未执行的环境里该列不存在，查询不会报错但字段为 undefined，
   * 用必填类型会让调用方在缺列时拿到假值（`undefined` 被当成合法 null 处理反而更糟）。
   */
  grade?: number | null
  // 标签与状态
  tags: string[]
  mastered: boolean
  mastered_at: string | null
  created_at: string
  updated_at: string
  // 关联学科（select 时附带）
  subjects?: { id: string; name: string; color: string } | null
}

/** 返回给前端时补的签名 URL */
export interface TimelineItemWithUrl extends TimelineItem {
  url?: string
  thumb_url?: string
  image_urls?: string[]
  /** 题面图签名 URL（来自 content.question_images） */
  question_image_urls?: string[]
  /**
   * P-034：题干内嵌图签名 URL，与 content.question_inline_figures **同序**。
   * 前端按 slot 取对应项渲染；拿不到签名的槽位为 undefined ⇒ 该占位符退化成文字。
   */
  question_inline_figure_urls?: (string | undefined)[]
  /** 答题卡/答案图签名 URL（来自 content.answer_images） */
  answer_image_urls?: string[]
  /** D-300：母卷原图签名 URL（来自 content.source_image_keys / source_image_key；详情页核对原卷） */
  source_image_urls?: string[]
  /** 答案附件（已补签名 URL / 缩略图 URL） */
  answer_attachments?: (AnswerAttachment & { url?: string; thumb_url?: string })[]
}

export interface TimelineListQuery {
  scope?: TimelineScope
  subject_id?: string
  tag?: string
  keyword?: string
  /** ISO 时间，过滤 created_at >= since（review 模式下按 added_to_review_at） */
  since?: string
  /**
   * 只看「今天该复习」（含逾期）：next_review_at <= 今天 23:59:59。
   * 仅对复习本有意义，置 true 时自动按 review 语义过滤（in_review_book = true）。
   */
  due?: boolean
  /**
   * 复习本排序：'due'（默认，按到期先后）/ 'added'（旧的按加入时间倒序）。
   * 分散练习要求「先复习最该复习的」，故默认不再用加入时间排序（GK-SRS-20b C5）。
   */
  sort?: 'due' | 'added'
  /**
   * 按年级检索（`P-005` / `D-008`）：本年级优先，**本年级 0 命中时**才向相邻年级扩散
   * （±1 → ±2，最多 2 级，低年级先于高年级）。
   *
   * 不传 = 不做年级过滤（未选年级的用户照常全量返回，**不拦截**——`GK-SRS-20a M11`）。
   * ⚠️ 后端不自动取用户年级：是否按年级检索由调用方显式决定，
   *    否则「用户想看全部年级的题」这个诉求就没有出口。
   */
  grade?: number
  page?: number
  page_size?: number
}

export interface CreateTimelineDto {
  kind: TimelineKind
  subject_id?: string | null
  title?: string
  source?: string
  tags?: string[]
  /**
   * 年级快照（`P-005` 决策 4）。不传 ⇒ 取用户当前年级（**写入时快照**，升学不改）。
   * 显式传 null 也合法：表示「这条不标年级」，此时不会回退到用户年级。
   */
  grade?: number | null
  // image 专用
  file_key?: string
  thumb_key?: string
  mime_type?: string
  width?: number
  height?: number
  size_bytes?: number
  file_hash?: string
  // question 专用
  content?: QuestionContent
}

export type UpdateTimelineDto = Partial<
  Pick<TimelineItem, 'title' | 'subject_id' | 'tags' | 'mastered' | 'file_key' | 'thumb_key' | 'grade'> &
  { content: QuestionContent }
>
