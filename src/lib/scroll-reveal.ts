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
}

export function computeSwitchCaretDelta(input: SwitchCaretVisibilityInput): number {
  const { caretY, windowHeight, occupiedHeight } = input
  if (!Number.isFinite(windowHeight) || windowHeight <= 0 || !(occupiedHeight > 0)) return 0
  if (!Number.isFinite(caretY)) return 0
  const visibleEnd = windowHeight - (input.windowShrunk ? 0 : occupiedHeight) - 8
  const visibleStart = Number.isFinite(input.topSafe) ? (input.topSafe as number) : 0
  if (!(visibleEnd - visibleStart >= 48)) return 0
  if (caretY > visibleEnd - 12) return Math.round(caretY - (visibleEnd - TYPING_KEEP_GAP))
  if (caretY < visibleStart + 4) return Math.round(caretY - (visibleStart + TYPING_KEEP_GAP))
  return 0
}

/** 回车锚点守卫：平台把滚动位挪离回车前位置 ≥ 该阈值才恢复（1 行换行只下移 1 行 ≈24px，48px≈2 行余量） */
export const ENTER_JUMP_RESTORE_MIN_PX = 48

/**
 * D-364（思傅复测 `2026.12.30.2`：安卓系统键盘回车仍跳屏）——纯函数判定回车后是否需恢复视口锚点。
 *
 * 为什么回车不再按盒底轻推：换行只让光标在排版流里下移**一行**（纯几何事实，不需要知道光标第几行、
 * 也不用字宽/行高反算），回车前用户正看着光标 ⇒ **保持回车前滚动位不变**时，回车后光标就在原位下一行。
 * 安卓 `<textarea>` 在 `<scroll-view>` 里换行时，原生/WebView 会为「露出焦点框」自行滚动外层滚动容器，
 * 框比可视区高时 常直接把框顶对齐到视口顶部 ⇒ 页面向框上部跳、光标被甩到键盘下方。
 *
 * 因此：只认回车前真实 `scrollTop` 基准；当前真实滚动位偏离基准超过阈值才回到 `baseTop`，
 * 偏离未超阈值（平台只是小幅贴合或没动）返回 `null`（不发任何滚动指令）。非负取整、异常值返回 null。
 */
export function computeEnterRestoreTop(
  currentTop: number,
  baseTop: number,
  minJumpPx: number = ENTER_JUMP_RESTORE_MIN_PX,
): number | null {
  if (!Number.isFinite(currentTop) || !Number.isFinite(baseTop)) return null
  if (!Number.isFinite(minJumpPx) || minJumpPx < 0) return null
  if (Math.abs(currentTop - baseTop) < minJumpPx) return null
  return Math.max(0, Math.round(baseTop))
}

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
