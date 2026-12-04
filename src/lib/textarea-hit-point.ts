/**
 * 「点击坐标 → 文本第几个字」的纯排版计算（零依赖，不碰任何小程序 API）。
 *
 * ## 它解决的是什么
 * iOS 18 + 微信原生 `textarea` 有个绕不过去的缺陷：**轻点聚焦时光标一律回到文本开头**
 * （微信开放社区置顶帖；本项目 2026-12-04 用裸 textarea 实测同样中招，见 D-211）。
 * 官方明确 `cursor` 属性无效，也拿不到 `bind:focus` 的 cursor。
 *
 * 2026-12-04 的两条实测把路重新打开了：
 * 1. 点原生 textarea 时，**外层 `View` 的 `onTouchStart` 能收到坐标**
 *    （实测 x=202 y=260）—— 也就是「用户点在哪」这件事我们其实是知道的；
 * 2. 受控 `focus` + `selection-start`/`selection-end` **能把光标钉到指定位置**
 *    （实测「聚焦到第三段行首」成功）。
 *
 * 剩下的唯一缺口就是：**把 (x, y) 换算成文本索引**。这个文件干这件事。
 *
 * ## 为什么能算准
 * 文本框是 `autoHeight`（D-209 起全项目如此），内容整块展开、内部不滚动 ——
 * 于是「点击点相对内容区左上角的偏移」与「排版坐标」是同一个坐标系，不用补偿 scrollTop。
 *
 * ## 精度与已知误差（诚实）
 * - 中文按整字宽、英文/数字按半宽估算或由调用方注入的 `measure` 精确测量；
 * - 微信内部走的是 iOS CoreText，与我们的排版会有**亚像素级**差异，连续点击同一处
 *   可能落在相邻字符上；但只要「行」对得上，用户就能在正确的一段里编辑，
 *   这与现在「永远回到开头」是本质差别；
 * - ⛔ 本函数**不做**「猜不准就不动」以外的花活：算出的索引一律夹在 `[0, len]`。
 */

export interface CaretHitInput {
  text: string
  /** 内容区宽度（px，已扣掉 padding/border） */
  width: number
  /** 行高（px） */
  lineHeight: number
  /** 点击点相对内容区左上角的 x（px，已扣掉 padding-left） */
  x: number
  /** 点击点相对内容区左上角的 y（px，已扣掉 padding-top） */
  y: number
  /**
   * 单字符宽度测量。调用方用 canvas `measureText` 时最准；
   * 不给则用中文＝整字宽、其余＝半宽的估算。
   */
  measure?: (ch: string, fontSize: number) => number
  /** 估算用的字号（`measure` 缺省时必给） */
  fontSize?: number
}

/** 一个字符在排版中的位置：所在行 + 行内左边界 */
interface Row {
  /** 本行第一个字符的全局索引 */
  start: number
  /** 本行结束（不含）的全局索引 */
  end: number
  /** 本行每个字符的左边界（相对内容区左边），长度 = end - start */
  xs: number[]
  /** 本行每个字符的宽度，长度 = end - start */
  ws: number[]
}

/**
 * 默认宽度估算：CJK（含全角标点）按整字宽，其余按 0.52 字宽。
 *
 * 0.52 是对 Latin 平均值的经验数（`i`/`l` 远窄、`W`/`m` 远宽）；
 * 只在调用方拿不到 canvas 测量时兜底，真实项目应尽量走 `measure`。
 */
export function estimateCharWidth(ch: string, fontSize: number): number {
  if (ch === '\t') return fontSize * 2
  const code = ch.codePointAt(0) || 0
  // CJK 统一表意文字 / 中文标点 / 全角字符
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  ) {
    return fontSize
  }
  return fontSize * 0.52
}

/** 按容器宽度折行，产出每一行的字符范围与逐字边界（内部用，导出仅为门禁可测） */
export function layoutRows(
  text: string,
  width: number,
  fontSize: number,
  measure?: (ch: string, fontSize: number) => number,
): Row[] {
  const w = (ch: string) => {
    const raw = measure ? measure(ch, fontSize) : estimateCharWidth(ch, fontSize)
    return Number.isFinite(raw) && raw > 0 ? raw : estimateCharWidth(ch, fontSize)
  }
  const rows: Row[] = []
  let start = 0
  let xs: number[] = []
  let ws: number[] = []
  let acc = 0
  const flush = (end: number) => {
    rows.push({ start, end, xs, ws })
    start = end
    xs = []
    ws = []
    acc = 0
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    // 硬换行：换行符本身不占位（textarea 的 `\n` 只断行）
    if (ch === '\n') {
      flush(i)
      start = i + 1
      continue
    }
    const cw = w(ch)
    // 只有本行已经有内容时才可能折行，避免 width 极小时死循环
    if (acc + cw > width && xs.length > 0) {
      flush(i)
    }
    xs.push(acc)
    ws.push(cw)
    acc += cw
  }
  rows.push({ start, end: text.length, xs, ws })
  return rows
}

/**
 * 光标索引落在**第几行**（0 基），以及总行数。
 *
 * 取「`start <= index` 的最后一行」——即光标真正的所在行。
 * 不用 `index <= end` 找：行尾那个位置同时是下一行的行首（`index === end === next.start`），
 * 按 `end` 判断会落到**上一行**，滚出来差一行。
 */
export function rowOfIndex(
  rows: Row[],
  index: number,
  textLength: number,
): { row: number; total: number } {
  const total = rows.length
  if (total === 0) return { row: 0, total: 0 }
  const idx = Math.min(Math.max(0, Math.round(index)), Math.max(0, textLength))
  let row = 0
  for (let i = 0; i < total; i += 1) {
    if (rows[i].start <= idx) row = i
  }
  return { row, total }
}

export interface CaretRatioInput {
  text: string
  /** 内容区宽度（px，已扣掉 padding/border） */
  width: number
  /** 行高（px） */
  lineHeight: number
  /** 光标索引（0..text.length） */
  index: number
  measure?: (ch: string, fontSize: number) => number
  fontSize?: number
}

/**
 * 光标索引对应的「行底」在整块文本里的相对位置（0~1）。
 *
 * 直接喂给 `computeRevealScroll({ caretRatio })`：它算的是 `top + ratio * height`，
 * 所以这里要给**行底**比例（`(row + 1) / total`），滚完这一行整行都在键盘上方。
 *
 * 与「按字数比例估算」的区别：那条老路（`cursor / 文本长度`）在有空行、短行、
 * 折行混排时会差好几行；这里走的是 `layoutRows` 的真实折行结果，**行号是准的**。
 *
 * 精度边界与 `caretIndexFromPoint` 相同：宽度估算是近似的 ⇒ 折行位置可能差一行。
 * 调用方留一点余量（`REVEAL_CARET_GAP`）就能盖住。
 */
export function caretRowRatio(input: CaretRatioInput): number {
  const { text, width, index, measure, fontSize } = input
  const len = text.length
  if (len === 0) return 1
  const fs = Number.isFinite(fontSize) && (fontSize as number) > 0 ? (fontSize as number) : 16
  const w = Number.isFinite(width) && width > 0 ? width : 1
  const rows = layoutRows(text, w, fs, measure)
  if (rows.length === 0) return 1
  const { row, total } = rowOfIndex(rows, index, len)
  const ratio = (row + 1) / total
  return Math.min(1, Math.max(0, ratio))
}

/** 单字符宽度测量函数（调用方注入 canvas `measureText` 时精度最高） */
export type CharMeasure = (ch: string, fontSize: number) => number

/** 解宽度系数时的搜索区间：0.35 倍 ~ 4 倍字宽，够覆盖「估算偏宽/偏窄」的全部现实情况 */
const SCALE_MIN = 0.35
const SCALE_MAX = 4

/**
 * 用原生上报的**真实视觉行数**反解「字符宽度该乘多少」（D-215）。
 *
 * ## 为什么需要它
 * 我们在 WebView 层按「逐字累加宽度」折行，微信在下面用 iOS CoreText 排版。两者在
 * 混排行（中文 + 英文 + 数字 + 标点）上必然有偏差，而且**越往下累积越多** ——
 * 表现就是 D-213 真机上的「点第 5 行，光标落到第 6 行」（思傅叫它「串行」）。
 *
 * 但 `bindlinechange` 的 `detail` 里有原生自己报的 **`lineCount`**：文本一共排了几行，
 * 它最清楚。于是可以反过来解一个系数 `s`，使「把每个字宽都乘 `s` 之后重新折行」
 * 得到的行数等于 `lineCount`。**行数对齐之后，按 `y` 定行就不会再串。**
 *
 * `rowsAt(s)` 随 `s` 单调**不增**？不是 —— 字越宽，每行装的字越少，**行数越多**
 * ⇒ `rowsAt` 单调**不减**。所以二分时「行数还不够 ⇒ 加大系数」。
 *
 * ⚠️ 它只校准「总行数」，不校准「行内每个字的位置」：行内仍可能差 1~2 个字
 *    （CoreText 的字距/字偶与我们逐字累加的差异），但那已经不是「串行」，用户
 *    在正确的那一行里微调一下就行。
 *
 * @returns 宽度系数（1 = 不校准）
 */
export function solveWidthScale(input: {
  text: string
  width: number
  fontSize: number
  measure?: CharMeasure
  /** 原生上报的真实视觉行数；≤0 表示没有可信值 ⇒ 返回 1（不校准） */
  targetRows: number
}): number {
  const { text, width, fontSize, measure, targetRows } = input
  if (!(targetRows > 0) || text.length === 0) return 1
  const w = Number.isFinite(width) && width > 0 ? width : 1
  const fs = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 16
  const base = (ch: string, f: number): number => {
    const raw = measure ? measure(ch, f) : estimateCharWidth(ch, f)
    return Number.isFinite(raw) && raw > 0 ? raw : estimateCharWidth(ch, f)
  }
  const rowsAt = (scale: number): number =>
    layoutRows(text, w, fs, (ch, f) => base(ch, f) * scale).length

  if (rowsAt(1) === targetRows) return 1

  /**
   * `rowsAt` 是**阶梯函数**（宽度跨过「这一行刚好还能多放一个字」的边界时行数才跳），
   * 满足 `rowsAt(s) === targetRows` 的 `s` 是一段区间 ⇒ 取**离 1 最近的那一端**：
   * 端点越近 1，折出来的行内位置越接近我们的原始估算（横向误差最小）。
   *
   * ⚠️ 不要返回二分中点：中点会落在边界**下方**，跨回去行数就变了（实测过，行数差一行
   *    ＝「点第 3 行、光标落到第 4 行」）。
   */
  if (rowsAt(1) < targetRows) {
    // 我们的字偏窄（行数不够）⇒ 解集在 1 右侧，取左端点（= 最小的 s 使行数达标）
    if (rowsAt(SCALE_MAX) < targetRows) return SCALE_MAX
    let lo = 1
    let hi = SCALE_MAX
    for (let i = 0; i < 40; i += 1) {
      const mid = (lo + hi) / 2
      if (rowsAt(mid) >= targetRows) hi = mid
      else lo = mid
    }
    return hi
  }

  // 我们的字偏宽（行数超了）⇒ 解集在 1 左侧，取右端点（= 最大的 s 使行数不超标）
  if (rowsAt(SCALE_MIN) > targetRows) return SCALE_MIN
  let lo = SCALE_MIN
  let hi = 1
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2
    if (rowsAt(mid) <= targetRows) lo = mid
    else hi = mid
  }
  return lo
}

export interface CaretHitResult {
  /** 光标索引（0..text.length） */
  index: number
  /** 光标所在行的**行底**比例（0~1），直接喂 `computeRevealScroll({ caretRatio })` */
  ratio: number
}

/**
 * 把点击点一次性换算成「光标索引 + 行底比例」（D-215）。
 *
 * 🔴 **两个值必须出自同一次排版计算**：分开算（各算一遍折行）就是 D-207 那个
 *    「滚到框尾、光标还在开头」的老 BUG —— 两边对不上，用户看的那一行还在键盘底下。
 *
 * @param input.targetRows 原生上报的真实行数（`bindlinechange` 的 `lineCount`）。
 *   给了就先用 `solveWidthScale` 校准折行；不给（或与当前文本不是同一份）就不校准。
 */
export function caretHitFromPoint(input: CaretHitInput & { targetRows?: number }): CaretHitResult {
  const { text, width, lineHeight, x, y, measure, fontSize, targetRows } = input
  const len = text.length
  const fs = Number.isFinite(fontSize) && (fontSize as number) > 0 ? (fontSize as number) : 16
  const w = Number.isFinite(width) && width > 0 ? width : 1
  const lh = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : fs * 1.5
  if (len === 0) return { index: 0, ratio: 1 }

  const base = (ch: string, f: number): number => {
    const raw = measure ? measure(ch, f) : estimateCharWidth(ch, f)
    return Number.isFinite(raw) && raw > 0 ? raw : estimateCharWidth(ch, f)
  }
  const scale = targetRows != null && targetRows > 0
    ? solveWidthScale({ text, width: w, fontSize: fs, measure, targetRows })
    : 1
  const useMeasure: CharMeasure = scale === 1 ? base : (ch, f) => base(ch, f) * scale

  const rows = layoutRows(text, w, fs, useMeasure)
  if (rows.length === 0) return { index: 0, ratio: 1 }

  // ① 纵向定行：点击点落在哪一行（夹在有效范围）
  const rawRow = Math.floor(Math.max(0, y) / lh)
  const rowIdx = Math.min(rows.length - 1, Math.max(0, rawRow))
  const row = rows[rowIdx]
  const ratio = Math.min(1, Math.max(0, (rowIdx + 1) / rows.length))

  // ② 空行（含 `\n` 之前的空段）：光标就落在这一行的行首
  if (row.xs.length === 0) return { index: Math.min(len, Math.max(0, row.start)), ratio }

  // ③ 横向定字：找「点击点离哪个字符边界最近」
  //
  // 平局规则：**取右**（`<=`）。点在字符正中时，光标放到该字符**之后** ——
  // 与 iOS 原生的手感一致（用户点一个字通常是想在它后面接着写），也让「点行尾右侧」
  // 与「点最后一个字中间」得到同一个结果。
  const px = Math.max(0, x)
  let best = 0
  let bestDist = Infinity
  for (let i = 0; i < row.xs.length; i += 1) {
    const left = row.xs[i]
    const right = left + row.ws[i]
    // 光标边界只有 left / right 两种落点
    const dLeft = Math.abs(px - left)
    if (dLeft < bestDist) {
      bestDist = dLeft
      best = i
    }
    const dRight = Math.abs(px - right)
    if (dRight <= bestDist) {
      bestDist = dRight
      best = i + 1
    }
  }
  // 点在该行最右侧之外：光标落到行尾
  const lastRight = row.xs[row.xs.length - 1] + row.ws[row.ws.length - 1]
  if (px >= lastRight) best = row.xs.length
  return { index: Math.min(len, Math.max(row.start, row.start + best)), ratio }
}

/**
 * 把点击点换算成**光标索引**（插到这个索引之前）。
 *
 * 实现委托给 `caretHitFromPoint`（不校准）—— 两条路共用一个实现，
 * 免得日后改了横向取字规则、只有一边更新。
 *
 * @returns 0..text.length 的整数
 */
export function caretIndexFromPoint(input: CaretHitInput): number {
  return caretHitFromPoint(input).index
}
