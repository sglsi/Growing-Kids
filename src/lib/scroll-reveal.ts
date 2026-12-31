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
  const topSafe = Math.max(0, input.topSafe ?? 0)
  if (!(visibleEnd - topSafe >= 48)) return 0
  /**
   * 🔴 D-376（真机日志 `gk-trace-12-31-150122.txt`，31.6）：键盘弹出瞬间原生会把 ScrollView 甩回 0，
   * 此刻「框顶」`boxTop` 落在可见带**下方**（实测 428 / 2334 > visibleEnd 387）。旧式
   * `visibleStart = max(topSafe, min(boxTop, visibleEnd))` 把它夹成 `visibleStart = visibleEnd`
   * ⇒ 有效带高 0 ⇒ `return 0` ⇒ 居中闭环 0 次写入（日志 `reveal.center {top:428, dy:0}` 紧跟
   * `reveal.done {writes:0}`），页面就停在顶部、光标还留在下方（思傅回执：「点文本框后直接回到
   * 文本框顶部…回车还在下部」）。现在：框顶在带内且留得出 ≥48px 才从框顶起（不把光标居中到框外页头）；
   * 框顶已落到带下方 / 几乎贴带底 ⇒ 带取满 `[topSafe, visibleEnd]`，照样把光标拉回可见带正中。
   */
  const boxStart = Math.max(topSafe, boxTop)
  const visibleStart = boxStart <= visibleEnd - 48 ? boxStart : topSafe
  const centerY = (visibleStart + visibleEnd) / 2
  const dy = Math.round(caretY - centerY)
  return Math.abs(dy) < 12 ? 0 : dy
}

/**
 * D-353 打字防遮挡：连续打字/插符号时不每字都滚，只在光标行快碰到键盘上沿或可视区上沿时才轻推回安全区。
 * D-362：调用方只在**真实锚点**（文本末尾增长 ⇒ 盒底＝光标行底）时使用；⛔ 不再喂任何估算行高。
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
 * D-363 切换态（面板 ⇄ 系统键盘）后的「只治看不见」校正：
 * 光标落在可见带内（哪怕正好是文本框首行、贴着可视区上沿）⇒ **一 px 都不动**；
 * 只有真的被底部面板/键盘挡住，或已被推出屏幕上沿时才归位。
 *
 * 为什么不用 `computeTypingKeepVisibleDelta`：那条是打字口径，要求光标离上沿留 44px 余量；
 * 切换态照抄会在「光标本来就在框首行」时白滚一下（表现成新的「切面板页面又动了一下」）。
 * 输入的两个坐标都来自**真实元素矩形**（面板态的光标格 / 实测转移的框内偏移），⛔ 不含任何行高估算。
 */
export interface SwitchCaretVisibilityInput {
  /** 光标（实测）在视口中的纵坐标 px */
  caretY: number
  /** 可用视口高 */
  windowHeight: number
  /** 底部遮挡高度：面板态传面板高，键盘态传真实键盘高（>0 才允许校正） */
  occupiedHeight: number
  /** 屏幕顶部安全边界（避开自定义导航栏，默认 0） */
  topSafe?: number
  /** `windowHeight` 是否已被键盘压缩（true 时不再二次扣减 occupiedHeight） */
  windowShrunk?: boolean
  /**
   * D-368：实测遮挡物上沿（固定工具栏 `.gk-dock-accessory-bar` 或面板层 `.gk-dock-panel-layer` 的
   * `boundingClientRect().top`，视口屏幕坐标）。有限值时直接作为可见带下沿真值，不再用
   * `windowHeight - occupiedHeight` 推算——规避 `windowShrunk` 为真时把固定工具栏 46px 抹掉、
   * 以及 safeBottom/键盘动画期 `windowHeight` 抖动导致的可见带下沿偏到工具栏后方。
   */
  visibleBottom?: number
}

export function computeSwitchCaretDelta(input: SwitchCaretVisibilityInput): number {
  const { caretY, windowHeight, occupiedHeight } = input
  if (!Number.isFinite(windowHeight) || windowHeight <= 0 || !(occupiedHeight > 0)) return 0
  if (!Number.isFinite(caretY)) return 0
  const visibleEnd = Number.isFinite(input.visibleBottom)
    ? (input.visibleBottom as number)
    : windowHeight - (input.windowShrunk ? 0 : occupiedHeight) - 8
  const visibleStart = Number.isFinite(input.topSafe) ? (input.topSafe as number) : 0
  if (!(visibleEnd - visibleStart >= 48)) return 0
  if (caretY > visibleEnd - 12) return Math.round(caretY - (visibleEnd - TYPING_KEEP_GAP))
  if (caretY < visibleStart + 4) return Math.round(caretY - (visibleStart + TYPING_KEEP_GAP))
  return 0
}

/**
 * D-369：把「面板自绘视图里实测的光标偏移」换算成「原生 `textarea` 里同一光标的偏移」。
 *
 * 根因（模拟器实测）：同一段 2041 字文本，面板根壳内层高 **2376px**（`text-base` 16px + `lineHeight 1.5`
 * = 24px/行），原生 `textarea` 只 **1720px**（行高更紧），两者排版比例差 **+38%**；`caretRect.top - box.top`
 * 直接平移到原生框上会把光标估到下方数百 px，校正滚动过头 ⇒ 切回系统键盘后光标跑到可见带上方
 * （思傅 2026-12-30 复测「由数学符号切⌨ 系统键盘时屏幕回到光标所在位置上方」）。
 *
 * 同宽同字号、只差行高时两框**行数相同** ⇒ 偏移与框高成严格同比例（行内偏移也按同一比例缩放），
 * 按 `nativeBoxHeight / panelBoxHeight` 等比换算即精确；任一侧高度缺失/非法则退回原值（旧口径），
 * 最后按原生框高夹到 `h - 20`（与旧口径一致）。⛔ 不是行高估算：两个输入都是实测盒高。
 */
export interface PanelCaretOffsetScaleInput {
  /** 面板内实测光标格相对面板根壳上沿的偏移 px */
  panelOffset: number
  /** 切回前实测的面板根壳高度 px（≤0/非有限 ⇒ 不缩放） */
  panelBoxHeight: number
  /** 切回后实测的原生输入框高度 px（≤0/非有限 ⇒ 不缩放） */
  nativeBoxHeight: number
}

export function scalePanelCaretOffset(input: PanelCaretOffsetScaleInput): number {
  const { panelOffset, panelBoxHeight, nativeBoxHeight } = input
  if (!Number.isFinite(panelOffset) || panelOffset <= 0) return 0
  const hasPanel = Number.isFinite(panelBoxHeight) && panelBoxHeight > 0
  const hasNative = Number.isFinite(nativeBoxHeight) && nativeBoxHeight > 0
  if (!hasPanel || !hasNative) return Math.max(0, panelOffset)
  const scaled = panelOffset * (nativeBoxHeight / panelBoxHeight)
  return Math.max(0, Math.min(scaled, Math.max(0, nativeBoxHeight - 20)))
}

/**
 * ⛔ D-367（2026-12-30，思傅复测 `2026.12.30.5`）已删除 `computeEnterRestoreTop`（回车回拽 `baseTop` 公式）：
 * 真机证明「先让原生滚一下、JS 事后拉回 baseTop」必然造成肉眼可见的第一跳，且 48px 阈值死区与 450ms 程序护栏
 * 导致「有时拉回原位、有时拉不回」。现改为原生 `cursorSpacing` 对齐固定工具栏上方安全区（见 `use-symbol-dock.ts`
 * `computeKeyboardCursorSpacing`），回车链路滚动只归原生单一所有者，JS 零回拽。⛔ 不许请回事后回拽。
 */

/**
 * ⛔ D-362（2026-12-30，思傅复测「安卓下部还是会显示到其他位置」＋「这一轮又重复之前的过程」）：
 * D-361 的 `estimateCaretLine`（按实测行高 + 宽度折行估算光标行）已整体删除，⛔ 不许请回。
 * 同一类估算在历史上被证伪过两次：
 *   - D-215~D-217 用行高/行号反算光标位置 ⇒ 真机「越往后差别越大」（估算折行与原生排版必有偏差，
 *     误差随行号累积）；D-218 定论：**不估算光标位置，光标归原生**。
 *   - D-361 重走估算（宽度含内边距会高估每行容量、半角字宽只是近似、minHeight 会污染行高）⇒
 *     上部还能对上、下部又偏回「显示到其他位置」。
 * ⇒ 打字防遮挡只保留**真实锚点**：光标位于文本末尾时盒底就是光标行底（D-360），其余情况一 px 不滚。
 */
