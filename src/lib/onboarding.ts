/**
 * P-117（D-276）：新手首用三步条 —— **纯状态机**（零 Taro / 零网络 / 零写库，供页面与门禁共用）。
 *
 * 设计来源：GK-SRS-25 §7.1 路径 A + §8.4 本地状态机。
 *  - 本机存储键 `gk:onboarding:v1`，不随账号同步、不上报；
 *  - 三步：① 先拍一道题（input）→ ② 点开刚存的题（edit）→ ③ 勾几道题导出（export）；
 *  - 只认本地信号：题目数（步骤 1/2 解锁）、导出成功回调（步骤 3 完成）；
 *  - 熟手少打扰（M6）：题数 ≥5、关闭后 7 天内、或已导出过，都不再显示；
 *  - 不拦任何主流程（M11）：细条可关闭、不弹窗、不改按钮行为。
 *
 * 额外字段说明（相对设计稿的最小扩展）：
 *  - `dismissedAt`：落实 §7.1「关闭后 7 天内不再出现」（§8.4 备注属阶段 2 再做，本阶段已做）；
 *  - `exportedAt`：落实「已导出」确认态，导出后 1 天内显示「成品在『我的文档』」，之后自动退场；
 *  - `force`：「我的 → 学习手册」底部「重新显示新手上路」重置后强制再显示一次，
 *    否则老用户（题数 ≥5）点了重置也看不到细条，重置入口就形同虚设。
 */

export type OnboardStepId = 'input' | 'edit' | 'export'

export type OnboardingState = {
  v: 1
  /** 用户点过「✕ 不再提示」 */
  dismissed: boolean
  /** 关闭时间（ms）；关闭后 7 天内不显示 */
  dismissedAt: number
  /** 已完成的步骤（只增不减） */
  done: OnboardStepId[]
  /** 首次显示时间（ms） */
  seenAt: number
  /** 最近一次导出成功时间（ms） */
  exportedAt: number
  /** 「重新显示新手上路」重置后强制显示（题数 ≥5 也显示），关闭/完成后失效 */
  force: boolean
}

export const ONBOARDING_KEY = 'gk:onboarding:v1'
export const ONBOARDING_DISMISS_DAYS = 7
export const ONBOARDING_QUIET_QUESTIONS = 5
/** 导出成功后确认态保留时长（1 天） */
export const ONBOARDING_EXPORTED_HOURS = 24

const DAY_MS = 86400000

export function emptyOnboarding(): OnboardingState {
  return { v: 1, dismissed: false, dismissedAt: 0, done: [], seenAt: 0, exportedAt: 0, force: false }
}

/** 读回存储值：任何脏数据都退回初始态，不抛错（帮助引导不能把首页搞崩） */
export function normalizeOnboarding(raw: unknown): OnboardingState {
  const base = emptyOnboarding()
  if (!raw || typeof raw !== 'object') return base
  const r = raw as Record<string, unknown>
  if (r.v !== 1) return base
  const rawDone = Array.isArray(r.done) ? r.done : []
  const done = Array.from(new Set(
    rawDone.filter((x): x is OnboardStepId => x === 'input' || x === 'edit' || x === 'export'),
  ))
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  return {
    v: 1,
    dismissed: r.dismissed === true,
    dismissedAt: num(r.dismissedAt),
    done,
    seenAt: num(r.seenAt),
    exportedAt: num(r.exportedAt),
    force: r.force === true,
  }
}

/** 记一步完成（幂等：已完成时返回原对象，调用方据此跳过写入） */
export function withDone(state: OnboardingState, step: OnboardStepId, now = Date.now()): OnboardingState {
  if (state.done.includes(step)) {
    // export 已完成后 exportedAt 仍要刷新（重复导出也显示确认态）
    if (step === 'export') return { ...state, exportedAt: now }
    return state
  }
  return {
    ...state,
    done: [...state.done, step],
    ...(step === 'export' ? { exportedAt: now } : {}),
  }
}

/** 用户关闭细条：7 天内不再出现 */
export function withDismissed(state: OnboardingState, now = Date.now()): OnboardingState {
  return { ...state, dismissed: true, dismissedAt: now, force: false }
}

/** 首次显示时间（只记一次） */
export function withSeen(state: OnboardingState, now = Date.now()): OnboardingState {
  return state.seenAt ? state : { ...state, seenAt: now }
}

/** 「重新显示新手上路」：清空进度与关闭状态，并强制显示一次 */
export function withReset(now = Date.now()): OnboardingState {
  return { ...emptyOnboarding(), seenAt: now, force: true }
}

export type OnboardPhase = 'input' | 'edit' | 'export' | 'exported'

export type OnboardBanner = {
  /** 1/3 · 2/3 · 3/3 */
  step: 1 | 2 | 3
  phase: OnboardPhase
  /** 一句话（≤20 字） */
  hint: string
  actionLabel: string
  action: 'photo' | 'open-latest' | 'go-review' | 'go-docs'
}

/**
 * 当前该显示哪一步（纯函数）：返回 null 表示不显示。
 * `questionCount` 用全量题目数（overview.total），不是当前筛选后的数量。
 */
export function resolveOnboardBanner(
  state: OnboardingState,
  ctx: { questionCount: number; now?: number },
): OnboardBanner | null {
  const now = ctx.now ?? Date.now()
  if (state.dismissed && now - state.dismissedAt < ONBOARDING_DISMISS_DAYS * DAY_MS) return null
  if (!state.force && ctx.questionCount >= ONBOARDING_QUIET_QUESTIONS) return null

  const exported = state.done.includes('export')
  if (exported) {
    // 已导出：1 天内显示一次「成品在『我的文档』」确认态；过期自动退场（终态）
    if (state.exportedAt && now - state.exportedAt < ONBOARDING_EXPORTED_HOURS * 3600000) {
      return { step: 3, phase: 'exported', hint: '成品在「我的文档」', actionLabel: '去我的文档', action: 'go-docs' }
    }
    return null
  }

  if (ctx.questionCount < 1 && !state.done.includes('input')) {
    return { step: 1, phase: 'input', hint: '先拍一道题', actionLabel: '去拍照', action: 'photo' }
  }
  if (!state.done.includes('edit')) {
    return { step: 2, phase: 'edit', hint: '点开刚存的题，试试改字换图', actionLabel: '看最近题目', action: 'open-latest' }
  }
  return { step: 3, phase: 'export', hint: '勾几道题，导出一份试试', actionLabel: '去复习本', action: 'go-review' }
}
