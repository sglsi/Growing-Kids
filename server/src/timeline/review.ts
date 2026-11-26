/**
 * 复习排程（C4 · 分散练习）—— 纯计算，零依赖
 * ------------------------------------------------------------------
 * 立论依据：GK-SRS-20a《科学学习方法论指引》准则 M8（规范层）+ GK-SRS-20b §4.3（证据层）
 *   M8「必须有排程，不必有智能排程」；数值来源 20b §4.3 的「想记住多久」表
 *   20b §5.2 C4「复习本无排程」= 本项目最严重的机制缺位（分散练习 d = 0.85 从未落地）
 *
 * 三条来自证据的设计约束：
 *
 * ① **基准是「上次复习时间」，不是「题目创建时间」**
 *    旧实现用 createdAt + 累计间隔现算。一道 60 天前录入、今天才加入复习本的题，
 *    一进本就全部逾期——间隔失效。分散练习的定义是「两次学习之间隔多久」，
 *    起算点只能是上一次接触（首次接触 = 加入复习本）。
 *
 * ② **分段常数，不做自适应算法**
 *    Latimier, Peyre & Ramus (2021)：递增间隔 vs 固定间隔 g = 0.034,
 *    95% CI [−0.10, 0.17], p = .59, I² = 0% —— 一个精确、高功效、同质的零。
 *    Cepeda et al. (2008)：最优间隔在目标保留期 70–350 天之间几乎不变（约三周），
 *    峰顶平坦 ⇒ 大致对就够。故此处直接写死五档，不实现 SM-2 / FSRS。
 *
 * ③ **宁可错晚，不可错早**（20b §4.3 第二条纠正）
 *    峰顶平坦意味着一周与两周差别很小，但过早复习既浪费注意力、又制造「练得顺」的
 *    虚假熟练感（Kornell & Bjork 2008 的 78% 自我判断错误）。故档位取值靠上不靠下。
 *
 * 间隔表怎么来的（对应 20b §4.3 的「想记住多久」表）：
 *
 *   | 档 | 距上次 | 对应目标             | Cepeda 2008 参考  |
 *   |----|--------|----------------------|-------------------|
 *   | 1  | 1 天   | 明天还要能想起       | 1 周保留 ≈ 1–2 天 |
 *   | 2  | 3 天   | 本周内保持（单元内） | 同上              |
 *   | 3  | 7 天   | 约一个月保留         | 1 个月 ≈ 7–11 天  |
 *   | 4  | 14 天  | 约三个月保留         | 3 个月 ≈ 2–3 周   |
 *   | 5  | 28 天  | 学期 / 学年（≈4 周） | 1 年 ≈ 3–5 周     |
 *
 * 五档走完即「毕业」：next_review_at 置空，题目仍留在复习本，但不再占用待办。
 * 这对应掌握学习（d = 0.52 SD）里「连续多次做对才算掌握」的意思——
 * 旧实现是点一下按钮就 +1，与证据无关（做对做错一个样）。
 */

/** 间隔档位（天）—— 见文件头表格。🔴 M8/H3 真相源：标准 5 档，一字不动 */
export const REVIEW_INTERVALS = [1, 3, 7, 14, 28] as const

/**
 * D-112（L2，P-037 评审通过）：精简 2 次专用间隔表 = 7 天 / 28 天。
 *
 * 为什么不改主表：REVIEW_INTERVALS 是 M8 真相源，被 method-gates H3（20a/20b/M15/本文件
 * 四处镜像）硬锁；改它会让标准 5 档一起漂移。这里另立一张表，只给 2 档用户用，
 * 标准 5 档仍走主表，两边各自同源、互不污染。
 *
 * 命名：原「快节奏 2 次」前两档是 1/3 天；改成 7/28 后比标准前两档更长，
 * 故改名「精简 2 次」（思傅 2026-11-20 拍板），避免名实不符。
 *
 * 宣称边界（D 降维）：这是「想记多久」的目标锚点（C 级工程折中），不是效果优化；
 * 无证据说 7/28 优于 1/3（Latimier 2021 精确零）。falsifier 沿用 D-101：
 * 精简 2 档「到期首次作答正确率」显著低于标准 5 档且 > 0.2 SD ⇒ 撤下。
 */
export const LEAN_INTERVALS = [7, 28] as const

/**
 * 按家长的毕业档数取对应间隔表（D-112）：2 → 精简 [7,28]；5 → 标准 [1,3,7,14,28]。
 * 🔴 `schedule` 显示与 `advanceReview` 实际等待必须都经此函数，严禁一边按表显示、
 *    另一边仍用主表计算——那会造成「显示 7/28、实际 3 天」的静默失败。
 */
export function intervalsFor(stages: GraduateStages): readonly number[] {
  return normalizeGraduateStages(stages) === 2 ? LEAN_INTERVALS : REVIEW_INTERVALS
}

/** 默认总档数（走完即毕业）= 标准档。M8/M15 的口径基准，不得改数值 */
export const REVIEW_STAGES = REVIEW_INTERVALS.length

/**
 * P-034 §3.2（L2，OPS-22 评审已补：D-101 追认通过）：家长可选的毕业档数。
 * 2 = 快节奏（走完前 2 档、约 1/3 天就毕业，适合应付近期考试）；
 * 5 = 标准（默认，覆盖学期记忆）。间隔表 REVIEW_INTERVALS 不变，
 * 改的只是「走几档算毕业」——这是目标选择，不是算法变更（M8 仍不实现自适应）。
 * 🔴 D 降维的宣称边界（D-101）：不叫自适应/精准难度，不承诺 2 档记得更好。
 *    Latimier 2021 的 g=.034 (p=.59) 是精确零 ⇒ 无「科学最优档数」。
 *    falsifier：档数 2 的「到期首次作答正确率」若显著低于 5 且 >0.2 SD ⇒ 撤下快节奏档。
 */
export type GraduateStages = 2 | 5

/**
 * 非法值一律回退默认档（防御性：库里可能有手工脏数据）。
 * P-035（L2，D-105 评审通过）：默认由 5（标准）改为 2（快节奏）——
 * 这是「没选过时用什么」的**目标锚点**，不是效果优化（Latimier 2021 g=.034 精确零，
 * 2 与 5 无优劣证据）。用户显式选 5 仍返回 5，地位对等，不宣称 2 更科学。
 */
export function normalizeGraduateStages(n: unknown): GraduateStages {
  return n === 5 ? 5 : 2
}

/**
 * 做错归零后的重排延迟（天）= 固定 1 天。
 *
 * 🔴 D-112：这一项**不随档数变**——做错归零次日再来是 M8/M15 硬红线，思傅本次也明确
 *    "做错归零仍次日再来"。它与「首档间隔」在 D-112 前共用 REVIEW_INTERVALS[0]，
 *    现拆开：首档按档数取 intervalsFor(stages)[0]（精简=7），归零永远 1 天。
 */
export const WRONG_RESET_DAYS = 1

/**
 * 首次进入复习本后的第一次复习延迟（天）= 标准档第一档。
 * 保留此常量供兼容引用；实际排程请用 intervalsFor(stages)[0]，精简档首档是 7 天。
 */
export const FIRST_REVIEW_DAYS = REVIEW_INTERVALS[0]

/** 复习结果：做对推进一档，做错回到第一档 */
export type ReviewResult = 'correct' | 'wrong'

/** 排程只依赖这几列，便于单测构造 */
export interface ReviewState {
  in_review_book?: boolean | null
  /** P-034 §3.1 暂停态：家长主动临时移出，与系统毕业区分 */
  review_paused?: boolean | null
  added_to_review_at?: string | null
  last_reviewed_at?: string | null
  next_review_at?: string | null
  review_count?: number | null
  review_lapses?: number | null
}

/** 到期状态（前端据此决定「今天该复习」「还有几天」的文案与配色） */
export type ReviewDueStatus =
  /** 不在复习本 */
  | 'out'
  /** P-034 §3.1 家长主动暂停（临时移出，可恢复；与毕业区分） */
  | 'paused'
  /** 在复习本但没排程（历史数据 / 手动清空） */
  | 'unscheduled'
  /** 今天或更早到期 */
  | 'due'
  /** 已排程，未来某天 */
  | 'upcoming'
  /** 走完所选档数，不再排程（系统判定） */
  | 'graduated'

export interface ReviewStage {
  /** 第几档（从 1 起） */
  stage: number
  /** 该档的间隔天数 */
  interval_days: number
  /** 是否已完成 */
  done: boolean
  /** 是否是「当前正在等的那一档」 */
  current: boolean
}

export interface ReviewPlan {
  in_review_book: boolean
  /** P-034 §3.1 是否处于家长暂停态 */
  paused: boolean
  review_count: number
  review_lapses: number
  /** 家长设定的毕业档数（2 快节奏 / 5 标准） */
  total_stages: number
  completed: boolean
  status: ReviewDueStatus
  /** 下次到期（ISO）；未排程 / 已毕业为 null */
  next_review_at: string | null
  /** 逾期天数（未到期或未排程为 0） */
  overdue_days: number
  /** 距到期还有几天（逾期为 0；未排程 / 已毕业为 null） */
  days_until_due: number | null
  /** 最近一次复习时间（ISO） */
  last_reviewed_at: string | null
  schedule: ReviewStage[]
}

const DAY_MS = 24 * 3600 * 1000

function clampCount(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n)
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(REVIEW_STAGES, Math.floor(v)))
}

function parse(iso?: string | null): Date | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * 本地「日」键（yyyy-mm-dd）。
 *
 * 为什么按日而不是按毫秒比：
 *   排程是「今天该复习」这种日历语义。若按时间戳比，晚上 20 点到期的题
 *   在当天上午看是「未到期」，家长会以为功能没生效。按日比较后，凡落到今天的题全天都算到期。
 *
 * ⚠️ 时区假设：服务器时区即家庭本地时区（当前 Asia/Shanghai）。
 *    若将来部署到 UTC 机器，此函数需显式指定时区，否则早 8 点前会把「今天」算成「昨天」。
 */
export function localDayKey(d: Date): string {
  const y = d.getFullYear()
  const m = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 本地某天的 23:59:59.999（用于数据库 due 过滤的上界） */
export function endOfLocalDay(now: Date = new Date()): Date {
  const d = new Date(now.getTime())
  d.setHours(23, 59, 59, 999)
  return d
}

/** a - b 的日历天数（按本地日界，避免夏令时 / 时分秒误差） */
export function dayDiff(a: Date, b: Date): number {
  const ka = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()
  const kb = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime()
  return Math.round((ka - kb) / DAY_MS)
}

/** 是否已到期（落在今天或更早） */
export function isDue(next: string | null | undefined, now: Date = new Date()): boolean {
  const d = parse(next)
  if (!d) return false
  return dayDiff(now, d) >= 0
}

/**
 * 由排程状态现算「复习计划」。
 *
 * 刻意**不存整张计划表**：档位只由 review_count 决定，到期只由 next_review_at 决定，
 * 两者已经是全部真相。再存一份 schedule 就是第二份可编辑副本，必然漂移。
 */
export function buildReviewPlan(
  state: ReviewState,
  now: Date = new Date(),
  graduateStages: GraduateStages = 2, // P-035：默认档 5→2（目标锚点，非效果优化；见 D-105）
): ReviewPlan {
  const inBook = !!state.in_review_book
  const paused = !!state.review_paused
  const stages = normalizeGraduateStages(graduateStages)
  const count = clampCount(state.review_count)
  const lapses = Math.max(0, Math.floor(Number(state.review_lapses) || 0))
  const nextDate = parse(state.next_review_at)
  /**
   * P-033（C）：毕业判定必须**优先于** inBook。
   *
   * 此前写的是 `completed = inBook && count >= REVIEW_STAGES && !nextDate`，
   * 且 status 先判 `!inBook ⇒ 'out'`。P-033 让毕业时自动出本（in_review_book=false）后，
   * 这两个条件叠加的结果是：毕业题的 status 永远返回 'out'，`completed` 永远 false，
   * 前端 detail 里所有 `status === 'graduated'` 的分支全部变成**不可达死代码**——
   * 家长看到的是「不在复习本」，而不是「已掌握」。
   *
   * 「走完五档」是**已经发生的事实**（count=5 且无下次到期），与「当前是否在本里」无关；
   * 出本只是它的后果。故把它提到最前，语义与 M15「毕业＝连续 5 次做对」一致。
   */
  const graduated = count >= stages && !nextDate
  const completed = graduated

  let status: ReviewDueStatus
  if (graduated) status = 'graduated'
  // P-034 §3.1：暂停态判在 out 之前——两者都 in_review_book=false，
  // 但暂停保留排程、可一键恢复；毕业是既成事实。前端据此给不同入口。
  else if (paused && !graduated) status = 'paused'
  else if (!inBook) status = 'out'
  else if (!nextDate) status = 'unscheduled'
  else status = isDue(state.next_review_at, now) ? 'due' : 'upcoming'

  const overdueDays = status === 'due' && nextDate ? Math.max(0, dayDiff(now, nextDate)) : 0
  const daysUntilDue =
    status === 'due' ? 0
      : status === 'upcoming' && nextDate ? Math.max(0, dayDiff(nextDate, now))
        : null

  /**
   * P-035 显示跟随 + D-112 按档数取表：只画「所选档数」个圈（选 2 画 2 个）。
   * 🔴 与 advanceReview 用同一张 intervalsFor(stages)：
   *    标准 5 档 → [1,3,7,14,28]（主表未动，M8 硬锁）；精简 2 档 → [7,28]。
   *    严禁显示与实际等待不同源。做错归零另走 WRONG_RESET_DAYS，不受此表影响。
   */
  const intervals = intervalsFor(stages)
  const schedule: ReviewStage[] = intervals.slice(0, stages).map((interval, i) => ({
    stage: i + 1,
    interval_days: interval,
    done: i < count,
    current: inBook && !paused && i === count && count < stages,
  }))

  return {
    in_review_book: inBook,
    paused,
    review_count: count,
    review_lapses: lapses,
    total_stages: stages,
    completed,
    status,
    next_review_at: nextDate ? nextDate.toISOString() : null,
    overdue_days: overdueDays,
    days_until_due: daysUntilDue,
    last_reviewed_at: parse(state.last_reviewed_at)?.toISOString() ?? null,
    schedule,
  }
}

/** 排程推进的结果（直接对应四列要写回的值） */
export interface ReviewAdvance {
  review_count: number
  review_lapses: number
  last_reviewed_at: string
  /** null = 已毕业，不再排程 */
  next_review_at: string | null
}

/**
 * 计算「复习一次」后的新状态。
 *
 * 做对（correct）：档位 +1，下次 = 现在 + 新档位间隔。
 *   例：刚加入（count=0，下次 +1 天）→ 做对 → count=1，下次 +3 天；
 *       count=4 → 做对 → count=5（毕业），next = null。
 *
 * 做错（wrong）：**归零，明天再来**。
 *   - 为什么不只降一档：错意味着这次提取失败。间隔练习的前提是「在可成功边缘提取」，
 *     失败还不缩短间隔，等于把遗忘固化。
 *   - 为什么是 1 天而不是「立刻重做」：立刻重做退化为集中练习（当天连做三遍），
 *     拿不到间隔收益；同时 Metcalfe (2017) 指出「只犯错不纠正」会固化错误，
 *     故次日必须再来一次，且带着订正后的答案来。
 *   - review_lapses 只记账不参与计算：反复错的题是 C2/C3（自评信心 / 错因）的输入，
 *     在还没有那两个维度前，不应凭它编造更复杂的算法（准则 M8）。
 */
export function advanceReview(
  state: ReviewState,
  result: ReviewResult,
  now: Date = new Date(),
  graduateStages: GraduateStages = REVIEW_STAGES,
): ReviewAdvance {
  const count = clampCount(state.review_count)
  const lapses = Math.max(0, Math.floor(Number(state.review_lapses) || 0))
  const stages = normalizeGraduateStages(graduateStages)
  const stamp = now.toISOString()

  // D-112：做错归零固定次日（WRONG_RESET_DAYS=1），不随档数变——M8/M15 硬红线
  if (result === 'wrong') {
    return {
      review_count: 0,
      review_lapses: lapses + 1,
      last_reviewed_at: stamp,
      next_review_at: new Date(now.getTime() + WRONG_RESET_DAYS * DAY_MS).toISOString(),
    }
  }

  const intervals = intervalsFor(stages)
  const nextCount = Math.min(REVIEW_STAGES, count + 1)
  // 毕业阈值按家长设定：精简 2 档即毕业（D-112：7/28 天；标准 5 档仍走主表）
  if (nextCount >= stages) {
    return { review_count: nextCount, review_lapses: lapses, last_reviewed_at: stamp, next_review_at: null }
  }

  // 推进后按**新档位**的间隔等待：标准 count=1 ⇒ 3 天；精简 count=0 ⇒ 28 天
  const waitDays = intervals[nextCount]
  return {
    review_count: nextCount,
    review_lapses: lapses,
    last_reviewed_at: stamp,
    next_review_at: new Date(now.getTime() + waitDays * DAY_MS).toISOString(),
  }
}

/**
 * 首次加入复习本：首档到期时间。
 *
 * D-112：首档按档数取 intervalsFor(stages)[0]——标准档 1 天、精简档 7 天。
 * 必须与 buildReviewPlan 的 schedule 显示同源，否则会出现
 *「卡片写 7 天、实际 1 天就到期」的静默失败。默认 2 与系统默认档一致。
 */
export function firstReviewAt(now: Date = new Date(), stages: GraduateStages = 2): string {
  const days = intervalsFor(stages)[0]
  return new Date(now.getTime() + days * DAY_MS).toISOString()
}

/** 是否还能继续复习（前端决定要不要显示按钮） */
export function canReview(plan: ReviewPlan): boolean {
  return plan.in_review_book && !plan.completed
}
