/**
 * 出卷图文定档（P0 统一口径 / D-155）：PDF 与 DOCX 共用的唯一「文字还是整题图」判据。
 *
 * 🔴 零 import 单文件：verify M114 用 tsc 单编后真实执行本文件做行为断言，
 *    加任何 import 都会破坏单编直跑契约（与 inline-figure-runs / latex 同规矩）。
 *
 * 为什么要它：旧 PDF「有 question_images 就整题只用图、丢掉用户改过的题干文字」，
 * 旧 DOCX「题干文字 + question_images 统一后置全放」——两条链口径相反。
 * 根因是 question_images 是**含题干文字的整题裁块**，和 content.question 覆盖同一片像素，
 * 所以整题层面必然「重复 or 丢字」，只能降到「档位」层面决定各元素载体。
 *
 * 三档（D=page 预留，呈现同 whole）：
 *  - inline：题干文字（含 [图N]）进卷，图形只走 question_inline_figures 原位插图；
 *            **整题裁块不进卷**（否则与文字重复）。
 *  - whole ：整题裁块进卷，**题干文字不进卷**（否则重复）。
 *  - none  ：只有题干文字（无整题图、无图形块）。
 *  - page  ：整题原页图引用，预留给用户手动「整页保留」，呈现同 whole。
 *
 * fail-closed：显式 figure_mode 只认四个合法值；非法/缺失一律走老数据推断，
 * 且推断优先级「有 inline 图标记 → inline；有整题图 → whole；否则 none」——
 * 宁可整题图，也不重复、不拿邻图顶替。
 */

export type FigureMode = 'inline' | 'whole' | 'none' | 'page'

export interface FigureModeInput {
  question?: string
  figure_mode?: string
  question_images?: unknown[]
  /** 历史条目把附图放在这个字段，与 question_images 同等对待 */
  images?: unknown[]
  question_inline_figures?: unknown[]
}

export interface FigureModeDecision {
  mode: FigureMode
  /** 题干文字（含 [图N] 原位插图）是否进卷 */
  withStem: boolean
  /** 整题裁块是否进卷 */
  withWhole: boolean
  /** 是否来自显式 figure_mode（false = 老数据推断） */
  explicit: boolean
}

const INLINE_MARKER = /\[图\d+\]/

/**
 * 判定一道题出卷走哪一档。两条出卷链（pdf.service / document.service）必须都调它，
 * 不许各自再写「有图就用图」之类的隐式分支。
 */
export function resolveFigureMode(content: FigureModeInput | null | undefined): FigureModeDecision {
  const c = (content || {}) as FigureModeInput
  const question = typeof c.question === 'string' ? c.question : ''
  const figs = Array.isArray(c.question_inline_figures)
    ? c.question_inline_figures.filter((f) => f != null)
    : []
  const wholeKeys = [
    ...(Array.isArray(c.question_images) ? c.question_images : []),
    ...(Array.isArray(c.images) ? c.images : []),
  ].filter((k) => typeof k === 'string' && k.length > 0)

  const raw = c.figure_mode
  const explicit: FigureMode | null =
    raw === 'inline' || raw === 'whole' || raw === 'none' || raw === 'page' ? raw : null

  // 老数据没有 figure_mode：有 [图N] 且有图源 ⇒ A 档（文字+原位图，最不重复）；
  // 否则有整题裁块 ⇒ B 档（整题图，宁可丢用户编辑也不重复/丢图）；否则纯文字。
  const mode: FigureMode =
    explicit ??
    (INLINE_MARKER.test(question) && figs.length > 0 ? 'inline' : wholeKeys.length > 0 ? 'whole' : 'none')
  // 🔴 D-269（思傅 2026-12-17 汇总 10 题只出 8 题）：显式 none 但题干为空、又有整题图源时，
  //   按 none 走「文字档」会 0 单元 ⇒ 该题在 PDF/Word 里整条消失（答案块还照发 ⇒ 只剩一条
  //   无题面的「答案」）。这是历史数据的空文字 + 图残留状态，不是用户要「无题」。
  //   兜底改成 whole（用整题图进卷）：有字才按 none 只印文字，避免空题被静默吞掉。
  //   常规 none + 有题干仍走 pure text（M114「none 档必须只有文字」保持）；无 stem 且无图仍 none。
  const rescueWhole = mode === 'none' && question.trim() === '' && wholeKeys.length > 0
  // 🔴 D-270（思傅 2026-12-17）：题干有文字 + 有内嵌切图（question_inline_figures）⇒ 默认走 inline
  //   （文字 + 内嵌图已是完整题面）；**不再显示原始输入的整题图**（question_images，其内容已转成
  //   文字与切图，再放整题图既重复又盖掉用户校对过的文字）。
  //   历史回填遗留（figure_mode='whole' + 切图已存但题干无 [图N] 锚点）同样按本节兜底成 inline；
  //   渲染层负责把无锚点的切图按 slot 追加到题干后（D-158 前端同口径）。
  //   无内嵌切图的题仍按原档位（有整题图 → whole 兜底），不影响 D-155 四档与 D-269 空题干兜底。
  const preferInline = question.trim() !== '' && figs.length > 0
  const resolved: FigureMode = preferInline ? 'inline' : rescueWhole ? 'whole' : mode

  return {
    mode: resolved,
    withStem: resolved === 'inline' || resolved === 'none',
    withWhole: resolved === 'whole' || resolved === 'page',
    explicit: explicit !== null,
  }
}
