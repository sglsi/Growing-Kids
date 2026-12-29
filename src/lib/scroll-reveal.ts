/**
 * 「聚焦输入框该滚多少」的**纯计算**（零依赖，不碰任何小程序 API）。
 *
 * ## 为什么单独成一个文件
 * 这条公式的输入里有「键盘高度」，而微信开发者工具**不弹软键盘**（`windowHeight` 不变），
 * 实现在 hook 里就只能靠肉眼看代码，改错了没人拦。抽成纯函数后门禁可以跑真值表
 * （M158 B 组），把「只滚刚好、别滚过头」这件事钉死。
 *
 * ## 它修的是什么 BUG（思傅 2026-12-03）
 * 点一下题干中间某个字，屏幕跳到别处（**主要是跳到文本框的结尾**），得自己上下滑回来找光标。
 *
 * 旧实现只回答「让容器**底边**浮到键盘上沿之上要滚多少」：
 * `overflow = rect.bottom − (windowHeight − 键盘高) + 16`。
 * 这对「整个框塞得进可见区」的短输入框成立；但题干/答案是 `autoHeight` 长文本，
 * 框高随内容增长（实测 1028 字已 448px，超长题干几千 px），
 * 于是溢出量也跟着变成几百上千 px —— 一次聚焦把框的**末尾**顶到键盘上沿，
 * 用户点的那一行早被滚出屏幕。
 *
 * ## D-207 的第一版为什么没治住（2026-12-03 晚实测）
 * 第一版想按 `caretRatio`（光标位置 ÷ 文本长度）只滚「光标那一行」，但**拿不到光标**：
 * 微信 `textarea` 的 `bindfocus` 事件 `detail` 只有 `{value, height}`，
 * **没有 `cursor`**（`cursor` 只在 `bindblur` / `bindinput` 里给）。
 * 于是 `caretRatio` 恒为 `undefined`，每次都退回底边口径 —— 现象原封不动。
 * 实测：同一张图、同一个框（box 75→964），点**第 19 字**和点**第 186 字**，
 * 页面向下滚的都是 **476px**（＝ 964 − (504 − 16)），与光标位置无关。
 *
 * ## 现在的口径：**拿不到光标就不许盲滚**
 * 判据不是「算得准不准」，而是「**任何盲目的滚动都是破坏**」：
 * 用户能点到某一行，说明那一行本来就在视口里，此刻滚多少都是把他正在看的行推走。
 * 所以没有光标时只做两种**有界**动作：
 * 1. 短输入框（整块高度 ≤ 可见区高）⇒ 顶到键盘上方（滚完整块仍在屏幕内，绝对安全）；
 * 2. 整块被键盘完全盖住（一行都看不见）⇒ 最少地把它顶边露出来；
 * 3. 其余情况（长文本框）⇒ **一 px 都不滚**。
 *
 * 有光标时（H5 / 将来 Skyline 的 `selectionchange` 能给）仍走「只保证光标那一行露出」。
 */

/** 容器底边与键盘上沿之间的空隙（px）—— 短输入框用 */
export const REVEAL_GAP = 16

/**
 * 按光标位置滚动时留的空隙（px）。
 *
 * 比 `REVEAL_GAP` 大得多：`caretRatio` 是「光标位置 / 文本长度」的**比例估算**
 * （原生 textarea 不暴露行坐标），等宽折行时比例≈行位置，但公式行、短行混排会有
 * 几行误差。多留两行余量，保证「滚完一定看得见光标」。
 */
export const REVEAL_CARET_GAP = 44

/**
 * D-359：打字防遮挡「越界后推回到距边沿多少 px」。
 *
 * 旧值 72（≈ 3 行）：光标刚越过阈值（visibleEnd − 24）就一口气推走 48~70px，
 * 真机手感是「一按回车文本框就跳一段」。收到 44 后每次只回退约一行（越界 1px 时推 21px），
 * 既保证光标行不会被键盘/固定栏挡住，也不再把整页猛推。
 */
export const TYPING_KEEP_GAP = 44

export interface RevealScrollInput {
  /** 容器在视口里的上沿（`boundingClientRect().top`） */
  top: number
  /** 容器在视口里的下沿 */
  bottom: number
  /** 容器高度 */
  height: number
  /** 可用视口高（`getWindowInfo().windowHeight`）—— 键盘弹起时它不变，别拿它当可见区底 */
  windowHeight: number
  /** 当前键盘高度（0 = 未弹起） */
  keyboardHeight: number
  /** 光标在容器文本中的相对位置（0~1）；不给则走「不许盲滚」的兜底口径 */
  caretRatio?: number
}

/**
 * 算出「聚焦时要往 `scrollTop` 加多少」。
 *
 * 返回值语义：
 * - `> 0`：向下滚这么多；
 * - `0`：**不要动** —— 这是本函数存在的理由：用户能点到某一行，说明那一行本来就在视口里，
 *   此刻任何滚动都是破坏。
 */
export function computeRevealScroll(input: RevealScrollInput): number {
  const { top, bottom, height, windowHeight, keyboardHeight } = input
  if (!Number.isFinite(windowHeight) || windowHeight <= 0) return 0
  const visibleBottom = windowHeight - Math.max(0, keyboardHeight || 0)
  if (!(visibleBottom > 0)) return 0
  const h = Number.isFinite(height) && height > 0 ? height : 0
  const ratio = input.caretRatio
  const hasRatio = typeof ratio === 'number' && Number.isFinite(ratio)

  /* ---------- ① 知道光标在哪：只保证那一行露出 ---------- */
  if (hasRatio && h > 0) {
    const clamped = Math.min(1, Math.max(0, ratio as number))
    const targetY = top + clamped * h
    const overflow = targetY - (visibleBottom - REVEAL_CARET_GAP)
    if (!Number.isFinite(overflow) || overflow <= 0) return 0
    // 夹一道：一次聚焦不为一个框滚超过框高
    return Math.round(Math.min(overflow, h))
  }

  /* ---------- ② 不知道光标在哪 ---------- */
  if (h > visibleBottom) {
    /**
     * 长文本框（比可见区还高）：内容有相当一部分本来就在屏幕外，用户是自己滑到某一行才点下去的。
     * 此时任何盲滚都可能把他点的那一行推走 ⇒ 不滚。
     * 唯一例外：整块都在键盘下面（`top` 都过了可见区底），一行都看不见，只能把它顶上来。
     */
    if (top >= visibleBottom) return Math.round(Math.max(0, top - (visibleBottom - REVEAL_GAP)))
    return 0
  }

  /**
   * 短输入框（整块塞得进可见区）：顶到键盘上方。滚完 `top' = top − dy ≥ 0`、
   * `bottom' = visibleBottom − REVEAL_GAP`，整块一定仍在屏幕里 —— 这类滚动是安全的，
   * 也是 2026-11-02「答案框被键盘整片盖住」的修法。
   * `Math.min(desired, max(0, top))` 是硬护栏：**绝不把容器顶边滚出屏幕上沿**。
   */
  const desired = bottom - (visibleBottom - REVEAL_GAP)
  if (!Number.isFinite(desired) || desired <= 0) return 0
  return Math.round(Math.min(desired, Math.max(0, top)))
}

export interface CaretVisibilityInput {
  /** 光标行当前在视口中的大致纵坐标（px；点击点 clientY 或按位置估算） */
  caretY: number
  /** 输入框包裹层当前视口 top（用于夹取「文本框可视区域」上沿） */
  boxTop: number
  /** 可用视口高（不含键盘） */
  windowHeight: number
  /** 当前真实键盘高度（0 = 未弹起；0 时不做键盘居中，防盲滚） */
  keyboardHeight: number
  /** 键盘正上方固定栏高度（键盘态默认 46px） */
  accessoryHeight?: number
  /** 屏幕顶部安全边界（避开自定义导航栏，默认 0） */
  topSafe?: number
  /**
   * D-354：当前 `windowHeight` 是否已被键盘压缩（即 `windowHeight` 本身已不含键盘区域）。
   * 为 true 时不再二次扣减 `keyboardHeight`，否则可见底会被算到屏幕顶部、把页面往框首猛拽。
   */
  windowShrunk?: boolean
}

/**
 * D-353 定位居中（思傅拍板「定位时居中，打字时防遮挡」）：
 * 把光标所在行移到「键盘上方可视文本区」的垂直正中，返回滚动增量（>0 向下滚，<0 向上滚）。
 * 若可视区太矮或拿不到真实键盘高则返回 0（宁可不滚也不盲滚）。
 */
export function computeCaretCenterDelta(input: CaretVisibilityInput): number {
  const { caretY, boxTop, windowHeight, keyboardHeight } = input
  if (!Number.isFinite(windowHeight) || windowHeight <= 0 || !(keyboardHeight > 0)) return 0
  if (!Number.isFinite(caretY) || !Number.isFinite(boxTop)) return 0
  const accessory = Math.max(0, input.accessoryHeight || 0)
  const visibleEnd = windowHeight - (input.windowShrunk ? 0 : keyboardHeight) - accessory - 8
  const visibleStart = Math.max(input.topSafe ?? 0, Math.min(boxTop, visibleEnd))
  if (!(visibleEnd - visibleStart >= 48)) return 0
  const centerY = (visibleStart + visibleEnd) / 2
  const dy = Math.round(caretY - centerY)
  return Math.abs(dy) < 12 ? 0 : dy
}

/**
 * D-353 打字防遮挡：连续打字/插符号时不每字都滚，只在光标行快碰到键盘上沿或可视区上沿时才轻推回安全区。
 */
export function computeTypingKeepVisibleDelta(input: CaretVisibilityInput): number {
  const { caretY, boxTop, windowHeight, keyboardHeight } = input
  if (!Number.isFinite(windowHeight) || windowHeight <= 0 || !(keyboardHeight > 0)) return 0
  if (!Number.isFinite(caretY) || !Number.isFinite(boxTop)) return 0
  const accessory = Math.max(0, input.accessoryHeight || 0)
  const visibleEnd = windowHeight - (input.windowShrunk ? 0 : keyboardHeight) - accessory - 8
  const visibleStart = Math.max(input.topSafe ?? 0, Math.min(boxTop, visibleEnd))
  if (!(visibleEnd - visibleStart >= 48)) return 0
  if (caretY > visibleEnd - 24) return Math.round(caretY - (visibleEnd - TYPING_KEEP_GAP))
  if (caretY < visibleStart + 16) return Math.round(caretY - (visibleStart + TYPING_KEEP_GAP))
  return 0
}

/**
 * 🔴 D-361（思傅 2026-12-29 复测：安卓系统键盘在正文中下部按回车，位置关系越往下越不正常）：
 * 光标所在行的**行内纵向位置估算**（纯函数，零小程序 API）。
 *
 * ## 为什么需要它
 * D-360 只处理「文本末尾严格增长」：那种情况下光标一定在最后一行，量到的**盒底**就是光标行底，
 * 是可信锚点。但用户在正文中间/中下部按回车时，新文本不是末尾增长，D-360 一律不滚 ⇒
 * 光标行落到键盘下面看不见 —— 越靠下越明显（上部本来就可见，看起来「正常」）。
 *
 * ## 为什么不能「直接取光标位置」
 * 微信 WebView 的原生 `<textarea>` 没有光标坐标 API：
 * - `bindfocus.detail` 只有 `{value, height}`，没有 `cursor` 更没有坐标（本仓已多次实测）；
 * - `bindinput.detail.cursor` 只是**字符下标**，中间编辑时还不可信/可缺失（见 `caret-decision.ts`）；
 * - 没有 `selectionchange`（那是 Skyline / H5 才有的路），`boundingClientRect` 也量不到光标行。
 * 所以「取光标真实像素坐标」这条路在现架构下不存在，只能**用排版参数估算**。
 *
 * ## 与旧「字符占比估 Y」的区别（D-359 已否决的那条路）
 * 旧法用它/文本长度 × 框高，长行短行/公式/换行全部失真，还会一次猛跳几十 px。
 * 这里改为**按行排版**：
 * - 单行高 `lineHeight` 来自原生 `onLineChange` 的 `height / lineCount`（设备/字体/大字模式实测值），
 *   字号按 Tailwind `text-base` 的 1.5 倍行高换算 ⇒ **自适应不同机型与字体大小**；
 * - 每行容量 = `boxWidth / 字号`（em 单位），逐字符累计宽度（全角/中文/emoji = 1em，
 *   半角/数字/拉丁 = 0.5em，制表符 = 2em）模拟原生折行，硬换行 `\n` / `\r\n` 严格 +1 行；
 * - 只回答「光标排在第几行」（单调、有界），**不碰光标下标、不下发 cursor**。
 *
 * ⚠️ 诚实边界：这是估算（半角字符实际字宽随字体略有差异），误差约 ±1 行；
 *    调用方配合 `TYPING_KEEP_GAP=44`（≈ 1.5 行）余量与 `visibleEnd - 24` 触发阈值使用，
 *    并把结果夹在盒底以内（`Math.min(boxBottom, …)`），不把单行误差放大成整屏滚动。
 */
export interface CaretLineEstimateInput {
  /** 当前完整文本 */
  text: string
  /** 光标所在 UTF-16 下标（0..text.length；由文本差值得到的编辑点，不用 detail.cursor） */
  caret: number
  /** 输入框内容宽度 px（`boundingClientRect().width`） */
  width: number
  /** 实测单行高 px（原生 `onLineChange` 的 height / lineCount） */
  lineHeight: number
}

export interface CaretLineEstimate {
  /** 光标所在折行号（0 起） */
  line: number
  /** 估算总行数 */
  totalLines: number
}

/** D-361：`text-base` 行高 = 1.5em（大字模式 `.gk-large-text` 同口径），用于由实测行高反推 em 容量 */
export const CARET_LINE_HEIGHT_RATIO = 1.5

/** D-361：单个码点的估算宽度（em）。中文/全角/emoji 按 1em，拉丁数字标点按 0.5em。 */
function caretCharEm(cp: number): number {
  if (cp === 9) return 2 // 制表符 ≈ 4 个半角空格
  if (cp === 32) return 0.5
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 1
  return 0.5
}

/**
 * D-361：估算「光标落在文本框内的第几行」。
 * 输入宽度/行高无效时返回 null（调用方据此放弃滚动，⛔ 不猜默认字号硬滚）。
 */
export function estimateCaretLine(input: CaretLineEstimateInput): CaretLineEstimate | null {
  const { text, caret, width, lineHeight } = input
  if (!Number.isFinite(width) || width <= 0) return null
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) return null
  const fontSize = lineHeight / CARET_LINE_HEIGHT_RATIO
  const capacity = width / fontSize
  if (!(capacity > 0)) return null
  const src = typeof text === 'string' ? text : ''
  const len = src.length
  const pos = Math.max(0, Math.min(len, Math.round(Number.isFinite(caret) ? caret : len)))
  let line = 0
  let cur = 0
  let caretLine = -1
  let i = 0
  const record = (idx: number) => {
    if (caretLine < 0 && idx >= pos) caretLine = line
  }
  while (i < len) {
    record(i)
    const cp = src.codePointAt(i) as number
    const step = cp > 0xffff ? 2 : 1
    if (cp === 13 || cp === 10) {
      // CRLF 视为一个换行
      i += cp === 13 && src.charCodeAt(i + 1) === 10 ? 2 : 1
      line += 1
      cur = 0
      continue
    }
    const w = caretCharEm(cp)
    if (cur > 0 && cur + w > capacity + 1e-6) {
      line += 1
      cur = 0
    }
    cur += w
    i += step
    record(i)
  }
  return { line: caretLine < 0 ? line : caretLine, totalLines: line + 1 }
}
