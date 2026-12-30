import Taro from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { computeRevealScroll } from './scroll-reveal'

/** 等键盘弹出的时间：微信键盘动画约 250~300ms，太早量到的是「没有键盘」的位置 */
const WAIT_KEYBOARD_MS = 320

/**
 * 🔴 D-362（2026-12-30）：受控 `scrollTop` 状态与真实滚动位置同步（D-289 同源根因，换到本 hook）。
 *
 * D-289（首页删除保持滚动位置）已实证：受控 `ScrollView` 的 `scrollTop` state 若长期停在旧值（初值 0），
 * Taro 在**子节点变化**（面板开合替换输入框、弹层开关、删除列表项）时会重新下发旧的 `scroll-top` ⇒
 * 原生位置被打回旧值（首页是删除后跳顶，本页是 iOS 打开数学符号面板跳回最顶端）。
 *
 * D-354 为治「手指滑动被拉锯」把 `onScroll` 改成只写 ref、不回写 state；治拉锯没错，但不能让 state 永远陈旧。
 * 这里按 D-289 的已验证做法：`onScroll` 仍只写 ref（手指滑动全程 0 次 setState、0 次下发），
 * 只在**滚动停顿 `SCROLL_STATE_SYNC_MS` 后**把真实位置防抖回写 state（差 <0.5px 不 setState），
 * 程序滚动窗口内跳过并顺延。这样任何重渲染/子树替换重下发的都是「当前真实位置」，不会把页面拽回旧值。
 *
 * D-369 修订（2026-12-31）：防抖回写只保留给**有真实触点的用户滑动**；**无触点的平台自动滚**
 * （安卓回车/删除后原生光标避让）**当场**回写（见 `onScroll`）。80ms 滞后窗口里 Taro 重放
 * 旧 `scroll-top` 会把刚滚出的那一行拽回、且拽回事件又把定时器重置成旧值 ⇒ 永久偏差一行。
 * ⛔ 因此 D-361 的 `holdScroll`（轮询 + 双帧写回）已整体删除，不许请回。
 */
export const SCROLL_STATE_SYNC_MS = 80
/** 判定「状态与真实位置已一致」的容差 px（与 D-289 同口径） */
export const SCROLL_STATE_SYNC_EPS = 0.5
/** D-365：距上一次 `onScroll` 超过该间隔视为新一轮滚动爆发（回车前静止锚点采样口径） */
export const SCROLL_BURST_GAP_MS = 120
/** D-365：同值 `scrollTo` 两步微推间隔（ms），保证两帧 `scroll-top` 数据层值不同 */
export const SCROLL_COMMAND_NUDGE_MS = 36

/**
 * 键盘避让（2026-11-02 思傅反馈：题目详情页「答案与解题过程」在最下端，
 * 手机弹出输入法后文本框被盖住，看不清也改不了）。
 *
 * ## 为什么原生的 `adjustPosition` 没救到
 *
 * 微信 textarea 的 `adjustPosition`（默认 true）语义是「**上推页面**」，
 * 它只会让**页面级滚动（page scroll）**发生位移。
 * 而本项目的列表/详情页都是 `<ScrollView style={{height:'100vh'}}>` 内部滚动，
 * 页面本身一像素都不动 ⇒ 原生上推落空 ⇒ 底部输入框被键盘整片盖住。
 *
 * ## 这个 hook 做什么
 *
 * 1. 监听 `onKeyboardHeightChange` 拿到**真实键盘高度**；
 * 2. 输入框聚焦后（等键盘动画结束）量一次它的位置，交给纯函数
 *    `computeRevealScroll` 决定要不要滚、滚多少（口径见 `scroll-reveal.ts`：
 *    知道光标就只露出光标那一行；不知道就**只对短输入框动**，长文本框一 px 不滚）；
 * 3. 同时把键盘高度作为**额外底部留白**返回给页面：
 *    scroll-view 不能滚过内容末尾，没有这段留白，滚到底也还差一截。
 *
 * ## 用法（三步，缺一不可）
 *
 * ```tsx
 * const kb = useKeyboardAvoid()
 * <ScrollView scrollTop={kb.scrollTop} onScroll={kb.onScroll} ...>
 *   <View style={{ paddingBottom: kb.bottomPadding }}>
 *     ...
 *     <View id="answer-box">
 *       <Textarea onFocus={() => kb.reveal('#answer-box')} ... />
 *     </View>
 * ```
 *
 * ⚠️ 两条纪律：
 * - `reveal()` 传的是**包裹输入框的容器**（不是 textarea 本身）：
 *   原生 textarea 是原生组件，`boundingClientRect` 拿到的位置在部分机型上
 *   是「原生层坐标」，而容器是 WebView 层坐标，用容器量更稳。
 * - 同时只有一个 hook 实例管一个滚动容器；同一个页面有两个滚动容器时，
 *   只给**装着输入框的那个**接。
 */

export interface KeyboardAvoid {
  /** 交给 ScrollView 的受控滚动位置 */
  scrollTop: number
  /** 交给 ScrollView 的 onScroll（用来记住用户当前滚到哪，增量才好算） */
  onScroll: (e: { detail?: { scrollTop?: number } }) => void
  /** 内容区底部留白：键盘高度 + 安全余量。没它 scroll-view 滚不到那么深 */
  bottomPadding: number
  /** 当前键盘高度（0 = 收起） */
  keyboardHeight: number
  /**
   * 输入框聚焦时调用：参数是包裹输入框的容器选择器，如 `#answer-box`。
   *
   * 🔴 **能拿到光标就一定传 `caretRatio`**（`光标位置 / 文本长度`）：给了它，滚动目标
   *    是「光标所在那一行」；不传则按下面的兜底口径（短框顶到键盘上方、长框不动）。
   *
   * ⚠️ 但微信 WebView 的 `textarea` **focus 事件里没有光标**（`detail` 只有 `{value, height}`，
   *    已实测：同一位置点第 19 字与第 186 字滚出来的位移完全相同），所以这
   *    一路在真机上通常拿不到 `caretRatio` —— 兜底口径必须自己就是安全的，
   *    见 `scroll-reveal.ts` 顶部「拿不到光标就不许盲滚」。
   */
  reveal: (selector: string, opts?: RevealOptions) => void
  /**
   * 🔴 **把「刚测到的键盘高度」写回来**（`bindfocus` 的 `detail.height` 就是键盘高度）。
   *
   * 为什么必须有这个入口 —— 这是 D-221 修的那个**真实断裂**：
   * `Textarea` 的 `handleFocus` 确实拿到了 `detail.height`，但它只被塞进
   * `reveal(selector, { keyboardHeight })` 的局部计算里，**从未写回这里的 `keyboardHeight` 状态**。
   * 而 `bottomPadding = basePadding + keyboardHeight` 依赖的正是那个状态 ⇒ 底部没留白 ⇒
   * `scroll-view` 的可滚范围不够 ⇒ `scrollTop` 设了也**被钳制、一像素不动**
   * （社区定论：`scroll-view` 只有内容高度 > 容器高度时才滚）。
   *
   * 症状就是思傅 2026-12-05 报的「键盘盖住十几行」「滑到下面还有十几行就滑不动了」：
   * 前者是 `reveal` 算出 0（kb 当 0 用），后者是滚到内容末尾再也滚不动。
   */
  reportKeyboardHeight: (height: number) => void
  /**
   * D-351：底部「非键盘但占同样底部空间」的面板高度（如停靠符号面板高度）。
   * 与真实键盘高取 `max` 计算 `bottomPadding` ⇒ 从键盘切到面板（或切回）时
   * 底部留白与 `maxScroll` 保持不变，文本框不被原生钳回去、不上下跳。
   */
  reportBottomOverlay: (height: number) => void
  /** 主动把 ScrollView 滚到指定位置（删除列表项后原位补偿用） */
  scrollTo: (top: number) => void
  /** D-353：按增量滚动（以实时 scrollTopRef 为基准，⛔ 不用落后于手指滚动的 scrollTop state） */
  scrollBy: (dy: number, opts?: { force?: boolean }) => void
  /**
   * D-353：取消尚未执行的延迟 `reveal`（320ms 等键盘动画窗口）。
   * 用户在窗口内切去符号面板 / 失焦时调用，⛔ 防止旧定时器到点把已切走的位置又滚一遍。
   */
  cancelReveal: () => void
  /**
   * D-363：手指按在滚动容器上时调用（`KeyboardScrollView` 的 touchstart/touchmove 已自动接）。
   * 作用是把「用户滚动」与「平台自己滚」区分开：旧口径任何非程序窗口的 `onScroll` 都记成用户滚动
   * ⇒ 安卓换行时微信容器的自动滚动会反过来屏蔽掉我们 400ms 内的校正滚动（思傅反馈「下部回车跳到框上部」）
   * ⇒ 跳位后谁也救不回来。没有真实手指触点就不算用户滚动。
   */
  markUserTouch: () => void
  /** D-363：当前真实滚动位置（以 `onScroll` 事件为准，不是可能陈旧的受控 state） */
  getScrollTop: () => number
  /**
   * D-365：原生 `onScroll` 最近一次回报的真实位置（不含 `scrollTo` 乐观写入的目标值）。
   * 回车守卫闭环校验必须读它——否则平台吞掉一次 setData 时读数仍等于目标值，后续拍点全部误判「已恢复」。
   */
  getNativeScrollTop: () => number
  /**
   * D-365：取「本段连续滚动爆发开始之前」的原生滚动位。
   * 安卓回车时微信容器常在 JS `bindinput` 送达之前就抢先拽动视口并发 `onScroll`；若把回车时读到的
   * 位置当 `baseTop`，会把已经被平台拽歪的位置当锚点。这里按「距上一次 onScroll > 120ms 即新一段」
   * 记录段首位置，把回车前用户真正看着的静止位置交还给守卫。
   */
  getPreBurstScrollTop: () => number
  /** D-363：最近一次手指接触滚动容器的时间戳（0 = 从未） */
  getUserTouchAt: () => number
}

export interface RevealOptions {
  /**
   * 光标在**容器内文本**中的相对位置（0~1）＝ `cursor / 文本长度`。
   *
   * 给了它，滚动目标就是「光标所在那一行」；不给则走兜底口径：
   * 短框顶到键盘上方、长框**一 px 都不滚**（拿不到光标时的铁律，见 `scroll-reveal.ts`）。
   *
   * ⚠️ 只有**真实可信、且是这一次点击**产生的位置才能传。陈旧位置比不传更糟：
   *    它会把页面滚到上一次编辑的那一行。
   */
  caretRatio?: number

  /**
   * 🔴 **D-220：`bindfocus` 事件带回来的键盘高度**（微信 `textarea` 的 `focus`
   * `detail.height` 就是「键盘高度」）。
   *
   * 为什么必须从这里再拿一次，而不是只信 `onKeyboardHeightChange`：
   * - 那个事件**经常晚于聚焦**（键盘动画 250~300ms），而 `reveal` 在 320ms 后就要用它算
   *   「可见区底」；两个时间点几乎重叠，谁先到不确定；
   * - 更糟的是它在 iOS 某些页面**根本不触发** ⇒ `kbRef.current = 0` ⇒
   *   `visibleBottom = windowHeight` ⇒ 公式认为「框在屏幕里、不需要滚」⇒ **一动不动**，
   *   表现就是「键盘整片盖住答案框」（思傅 2026-12-05 报的第二个问题）。
   *
   * 取值用 `max(hook 里的实时值, 这里带回来的值)`：键盘只会在弹起过程中变高，
   * 取大的那个就是「完全弹起后」的高度，对「别被盖住」这个目的永远更安全。
   */
  keyboardHeight?: number
  /**
   * D-350：输入框上方需要一并保住可见的符号栏选择器（如 `#question-sym-bar`）。
   * 短框被顶到键盘上方时，若只量 Textarea 自己，框顶 ≥0 但上方约 210px 的展开符号栏
   * 会被推出屏幕顶部（思傅 2026-12-28「数学符号直接被顶出当前界面」）。传了它，
   * 滚动位移会额外受「符号栏底边留在屏幕顶下 `REVEAL_KEEP_TOP_GAP`」约束。
   */
  keepSelector?: string
  /**
   * ⚠️ **D-226 删除了 `visibleHeight` 字段**（原「调用方给的可用可见高」）。
   * 它是「按可见区反推框高」那条路的入口，而那条路就是真机上「文本框被压成一行」
   * 的来源。框现在不设高度上限，塞不下就靠 `reveal` 滚动，⛔ 不要再请回来。
   */
}

/** D-350：顶部保留给符号栏底边的最小间距（px） */
export const REVEAL_KEEP_TOP_GAP = 8

interface KeyboardChange {
  height: number
}

export function useKeyboardAvoid(basePadding = 0): KeyboardAvoid {
  const [scrollTop, setScrollTop] = useState(0)
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  /** D-351：停靠面板等底部占位高度（与 keyboardHeight 取 max 决定留白） */
  const [bottomOverlay, setBottomOverlay] = useState(0)
  /** D-353：reveal 内 320ms 延迟定时器登记（旧版未登记，切面板后迟到执行拽动页面） */
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 用户/我们最后一次已知的滚动位置（受控值不一定等于真实值，以事件为准） */
  const scrollTopRef = useRef(0)
  /** 最近一次「非程序滚动」的用户滚动时间（用于程序轻推避让手指拖动/惯性） */
  const lastUserScrollAtRef = useRef(0)
  /** 程序下发 scroll-top 后的回声保护窗（这段窗内的 onScroll 不算用户手指滚动） */
  const programmaticScrollUntilRef = useRef(0)
  const kbRef = useRef(0)
  /**
   * D-363：最近一次手指按在滚动容器上的时间（`KeyboardScrollView` 的 touchstart/touchmove 上报）。
   * 判定「这段滚动是不是用户手指造成的」的唯一依据（⛔ 不再把平台自动滚动当成用户滚动）。
   */
  const lastUserTouchAtRef = useRef(0)
  /** 手指抬起后惯性滚动还会持续一段，用「延续窗口」把同一次用户滚动串起来 */
  const USER_SCROLL_EPISODE_MS = 400
  /** 触点之后多久内的滚动仍算这一次手指动作 */
  const USER_TOUCH_ATTR_WINDOW_MS = 900
  /**
   * 🔴 **键盘弹起前的 `windowHeight`**（D-221）。
   *
   * `visibleBottom = windowHeight − 键盘高` 成立的前提是「`windowHeight` 不包含键盘」。
   * 但这条前提**不是在所有机型/版本上都成立**：若键盘弹起时 `windowHeight` 已经变小
   * （窗口被挤压），再减一次键盘高度就是**双重相减** ⇒ 可见区被算成极小值
   * ⇒ 公式误判「框比可见区还高」⇒ 走长框分支 ⇒ 只滚一点点甚至不滚。
   *
   * 所以记下「键盘还没弹起时」的窗口高作基准，用当前值比它小多少来判断
   * 「窗口是不是已经被键盘吃了」——比猜平台行为可靠。
   */
  const baseWinRef = useRef(0)
  /** D-362：滚动停顿后把真实位置回写 state 的防抖定时器（D-289 同款） */
  const scrollSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-365：原生 `onScroll` 回报的真实位置（不被 `scrollTo` 乐观目标污染） */
  const nativeTopRef = useRef(0)
  /** D-365：最近一次 `onScroll` 时刻与「上一段滚动爆发结束时的原生位置」（段首锚点） */
  const lastScrollEventAtRef = useRef(0)
  const burstStartTopRef = useRef(0)
  /** D-365：最近一次下发给 `scrollTop` state 的值（同步镜像，用于判断同值 bailout） */
  const scrollTopStateRef = useRef(0)
  /** D-365：同值 `scrollTo` 两步微推的第二拍定时器（36ms 后落回精确目标值） */
  const scrollNudgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    scrollTopStateRef.current = scrollTop
  }, [scrollTop])

  useEffect(() => {
    const onChange = (res: KeyboardChange) => {
      const h = Math.max(0, res?.height || 0)
      kbRef.current = h
      setKeyboardHeight((prev) => (prev === h ? prev : h))
    }
    // `onKeyboardHeightChange` 在 H5 端不存在，可选调用避免直接崩
    Taro.onKeyboardHeightChange?.(onChange)
    /**
     * 记下「键盘未弹起时」的窗口高（D-221）。
     * 这个值在页面整个生命周期里只作基准用，键盘弹起后**不更新** ——
     * 否则 `windowHeight` 一旦被键盘压缩，基准跟着缩，就永远判不出「被压缩过」。
     */
    try {
      const wh = Number((Taro.getWindowInfo?.() || Taro.getSystemInfoSync())?.windowHeight) || 0
      if (wh > 0) baseWinRef.current = wh
    } catch {
      /* 取不到就退化为「拿当前 windowHeight 当基准」（见 reveal 里的兜底） */
    }
    return () => {
      Taro.offKeyboardHeightChange?.(onChange)
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current)
        revealTimerRef.current = null
      }
      if (scrollSyncTimerRef.current) {
        clearTimeout(scrollSyncTimerRef.current)
        scrollSyncTimerRef.current = null
      }
      if (scrollNudgeTimerRef.current) {
        clearTimeout(scrollNudgeTimerRef.current)
        scrollNudgeTimerRef.current = null
      }
    }
  }, [])

  /**
   * 🔴 **D-221：把组件从 `bindfocus` 拿到的键盘高度写回状态。**
   *
   * 这是本轮修的**真实断裂**（不是又调一个常量）：原来的实现只在
   * `reveal(selector, { keyboardHeight })` 的局部变量里用它，`keyboardHeight` 状态一直是 0
   * ⇒ `bottomPadding` 没有键盘那么高 ⇒ `scroll-view` 的内容高度不够
   * ⇒ `scrollTop` 被钳制 ⇒ **框永远推不到键盘上方**。
   */
  const reportKeyboardHeight = useCallback((height: number) => {
    const v = Math.max(0, Math.round(Number(height) || 0))
    kbRef.current = v
    setKeyboardHeight((prev) => (prev === v ? prev : v))
  }, [])

  /** D-362：把真实滚动位置回写 state（只在滚动停顿后执行；程序滚动窗口内顺延） */
  const syncScrollState = useCallback(() => {
    scrollSyncTimerRef.current = null
    const remain = programmaticScrollUntilRef.current - Date.now()
    if (remain > 0) {
      scrollSyncTimerRef.current = setTimeout(syncScrollState, remain + 20)
      return
    }
    const actual = scrollTopRef.current
    setScrollTop((prev) => (Math.abs(prev - actual) < SCROLL_STATE_SYNC_EPS ? prev : actual))
  }, [])

  const onScroll = useCallback((e: { detail?: { scrollTop?: number } }) => {
    const top = e?.detail?.scrollTop || 0
    const now = Date.now()
    // D-365：超过 120ms 没有新 onScroll 视为一段新滚动（如回车触发平台拽屏），记下爆发前静止位置
    if (now - lastScrollEventAtRef.current > SCROLL_BURST_GAP_MS) {
      burstStartTopRef.current = lastScrollEventAtRef.current > 0 ? nativeTopRef.current : top
    }
    lastScrollEventAtRef.current = now
    nativeTopRef.current = top
    scrollTopRef.current = top
    /**
     * D-363：「用户滚动」必须有真实手指触点为依据（或紧跟在同一次用户滚动的惯性延续里）。
     * 旧口径把程序窗口外的所有 `onScroll` 都记成用户滚动 ⇒ 安卓换行时容器被平台自己滚了一下，
     * 接下来 400ms 内我们的校正滚动（`scrollBy` / `reveal`）全被「不跟手指抢」规则挡掉
     * ⇒ 思傅反馈的「文本框下部回车跳到框上部」修不回来。
     */
    const inUserEpisode = now - lastUserScrollAtRef.current < USER_SCROLL_EPISODE_MS
    const touchedRecently = now - lastUserTouchAtRef.current < USER_TOUCH_ATTR_WINDOW_MS
    const isUserScroll = touchedRecently || inUserEpisode
    if (now >= programmaticScrollUntilRef.current && isUserScroll) {
      lastUserScrollAtRef.current = now
    }
    if (scrollSyncTimerRef.current) clearTimeout(scrollSyncTimerRef.current)
    if (isUserScroll) {
      // D-362/D-354：手指滑动不逐帧 setState（防拉锯），停顿 SCROLL_STATE_SYNC_MS 后再回写真实位置
      scrollSyncTimerRef.current = setTimeout(syncScrollState, SCROLL_STATE_SYNC_MS)
      return
    }
    /**
     * 🔴 D-369（思傅 2026-12-30 复测「文本框下部回车/删除跳到光标向上一点」）：
     * **无真实触点的滚动＝平台/原生自己的自动滚**（安卓回车/删除后原生 `textarea` 做光标避让），
     * 这一路 ⛔ 不能再等 80ms。旧口径要等 80ms 才把真实位置写回受控 `scrollTop`，而这段窗口里
     * 受控值还是滚动前的旧位置 S：紧接着的 `bindinput → setState → Taro setData` 会把
     * ScrollView 节点整棵重发（子节点内嵌，`scroll-top` 旧值 S 一并带上）⇒ 原生刚被平台滚出的
     * 一行 Δ 被拽回 S；拽回又触发 `onScroll(S)` 把定时器重置成写 S ⇒ 状态与视口一起**永久停在 S**。
     * 上部/中部原生不需要滚（不触发 onScroll）所以不跳、删除同样触发所以同样跳。
     * 这里对平台自动滚「当场」把真实位置同步回受控值，重放的就是当前位置本身（同值无效果）。
     */
    syncScrollState()
  }, [syncScrollState])

  /** D-363：手指按在滚动容器上（touchstart / touchmove 都报，重复报无害） */
  const markUserTouch = useCallback(() => {
    lastUserTouchAtRef.current = Date.now()
  }, [])

  const getScrollTop = useCallback(() => scrollTopRef.current, [])

  const getNativeScrollTop = useCallback(() => nativeTopRef.current, [])

  const getPreBurstScrollTop = useCallback(() => {
    if (lastScrollEventAtRef.current <= 0) return nativeTopRef.current
    // 仅当「此刻仍处在连续滚动爆发里」（最近 120ms 内还有 onScroll，可能是平台抢在 bindinput 前连发的拽屏）才取段首；
    // 已静止 ≥120ms 说明当前位置就是回车前用户看着的静止位置，直接返回它（不会误取上一次滚动的旧段首）。
    if (Date.now() - lastScrollEventAtRef.current < SCROLL_BURST_GAP_MS) return burstStartTopRef.current
    return nativeTopRef.current
  }, [])

  const getUserTouchAt = useCallback(() => lastUserTouchAtRef.current, [])

  const cancelReveal = useCallback(() => {
    if (revealTimerRef.current) {
      clearTimeout(revealTimerRef.current)
      revealTimerRef.current = null
    }
  }, [])

  const reveal = useCallback((selector: string, opts?: RevealOptions) => {
    // 键盘动画结束后再量：太早量到的是「键盘还没起来」的位置，算出来的位移是 0
    cancelReveal()
    revealTimerRef.current = setTimeout(() => {
      revealTimerRef.current = null
      const query = Taro.createSelectorQuery()
      query.select(selector).boundingClientRect()
      if (opts?.keepSelector) query.select(opts.keepSelector).boundingClientRect()
      query.exec((res: unknown[]) => {
        const rect = res?.[0] as { top?: number; bottom?: number; height?: number } | null
        const symRect = opts?.keepSelector
          ? (res?.[1] as { bottom?: number } | null)
          : null
        if (!rect || typeof rect.bottom !== 'number' || typeof rect.top !== 'number') return
        const info = Taro.getWindowInfo?.() || Taro.getSystemInfoSync()
        const windowHeight = info?.windowHeight || 0
        if (!windowHeight) return
        const h = typeof rect.height === 'number' ? rect.height : 0
        /**
         * 🔴 **D-219：整块塞得进可见区时，忽略点击比例，把**整块**顶到键盘上方。**
         *
         * 思傅 2026-12-05：「iOS 下软键盘弹出后会覆盖住文本框的一部分内容，
         * 最好是能够将文本框置于软键盘的上方，以方便用户查阅文本框中的内容」。
         *
         * 这条对**短框**（答案框、只有几行的题干）是能做到的，而且比「只露光标那一行」更符合
         * 他实际要的东西 —— 他要的是「看见整块内容」，不只是看见光标。安卓 `adjustPosition`
         * 本来就是这个效果，这里是在 iOS 的 `ScrollView` 内部滚动里手工补上。
         *
         * ⚠️ **长框（比可见区还高）物理上做不到整块置顶**，仍按 `caretRatio` 只露出点到的那一段；
         * ⛔ 不许因此把整框顶上去 —— 那会把用户正在看的上面几行全推出屏幕（D-208 踩过）。
         */
        /**
         * 🔴 **D-227：键盘高度只认两个真实来源 + 「windowHeight 是否含键盘」的甄别。**
         *
         * ① `opts.keyboardHeight`：`bindfocus` 同步带回来的（官方文档原文：
         *    `event.detail = { value, height }`，**height 为键盘高度**）—— 最快；
         * ② `kbRef.current`：`onKeyboardHeightChange`（可能晚于聚焦）。
         *
         * ⛔ 原来的第三个来源是 iOS 专用的 42% 估值。真实高度随后到达时会再次改底部留白，
         * 让内容高度与滚动位置再变一次，表现为滑动中的「跳跃」；它同时违反 D-226 的单路径原则。
         * 两个真实来源都没有时宁可不盲滚，⛔ 不许再猜一个键盘高度。
         *
         * 并且必须先判断 `windowHeight` 是否**已经被键盘吃掉**：如果它已经变小，
         * 再减一次键盘高度就是双重相减，可见区会被算成极小值（比框还小）⇒ 走长框分支
         * ⇒ 只滚一点点。用「键盘弹起前的窗口高」作基准比它，就能确定到底该不该减。
         */
        const kbEvent = Math.max(
          Math.max(0, kbRef.current),
          Math.max(0, Number(opts?.keyboardHeight) || 0),
        )
        const baseWin = baseWinRef.current > 0 ? baseWinRef.current : windowHeight
        /** 当前窗口比基准矮了 40px 以上 ⇒ 键盘已经把窗口挤小了，`windowHeight` 里没有键盘 */
        const winShrunk = windowHeight < baseWin - 40
        const kb = winShrunk ? 0 : kbEvent
        /**
         * 🔴 **D-221：必须把 kb 写回状态，且与 `setScrollTop` 同一批。**
         *
         * 只算进局部变量是不够的：`bottomPadding = basePadding + keyboardHeight` 用的
         * 是**状态**。状态不涨，`scroll-view` 的内容高度就不够，`scrollTop` 会被钳制 ——
         * 「算出了该滚多少，却滚不动」。两个 setState 在同一批里落地，
         * 内容高度与滚动位置同时生效，才滚得动。
         */
        if (kb > 0 && kb !== kbRef.current) {
          kbRef.current = kb
          setKeyboardHeight((prev) => (prev === kb ? prev : kb))
        }
        /**
         * ⚠️ **D-226：`visibleHeight` / reserve 已删除**。
         * 那一套是「按可见区反推框高」的配套，真机上把框压成一行；现在框不设上限，
         * 公式只认真实键盘高，`computeRevealScroll` 一行未改（M158 真值表照旧）。
         */
        const visibleBottom = windowHeight - kb
        const wholeBoxFits = h > 0 && h <= visibleBottom
        const dy = computeRevealScroll({
          top: rect.top,
          bottom: rect.bottom,
          height: h,
          windowHeight,
          keyboardHeight: kb,
          caretRatio: wholeBoxFits ? undefined : opts?.caretRatio,
        })
        if (dy <= 0) return
        /**
         * D-350：上方符号栏防顶出护栏（只夹取本次位移上限，`computeRevealScroll` 纯函数一行未改）。
         * 滚 `appliedDy` 后符号栏底边落在屏幕坐标 `symBottom − appliedDy`；要求它 ≥ `REVEAL_KEEP_TOP_GAP`。
         * 若符号栏太高与框实在塞不下，宁可少滚框（用户仍可手动滑框内位置），也绝不把符号入口推出屏幕。
         */
        let appliedDy = dy
        if (symRect && typeof symRect.bottom === 'number') {
          appliedDy = Math.min(appliedDy, Math.max(0, Math.floor(symRect.bottom - REVEAL_KEEP_TOP_GAP)))
        }
        if (appliedDy <= 0) return
        if (Date.now() - lastUserScrollAtRef.current < 400) return
        const next = scrollTopRef.current + appliedDy
        programmaticScrollUntilRef.current = Date.now() + 300
        scrollTopRef.current = next
        setScrollTop(next)
      })
    }, WAIT_KEYBOARD_MS)
  }, [cancelReveal])

  /**
   * D-365：强制让原生 `<ScrollView>` 收到变化的 `scroll-top` 命令。
   * 旧实现 `setScrollTop(next)` 若 `scrollTop` state 已等于 `next`（守卫程序窗内平台拽屏的回写被顺延，
   * state 一直没离开过 `baseTop`），React 同值 bailout ⇒ `KeyboardScrollView.commandTop` 也不变 ⇒
   * setData 根本不下发 `scroll-top` ⇒ 原生纹丝不动，后续拍点还因为 `scrollTopRef` 被乐观写成 `next` 而误判成功。
   * 现在：state 与目标同值时先下发相差 1px 的微推值（36ms 内肉眼不可辨），再落回精确目标值，
   * 保证两帧数据层值都不同，`commandTop` 必然变化、原生必收到 `scroll-top: next`；同时取消陈旧的防抖回写。
   */
  const scrollTo = useCallback((top: number) => {
    const next = Math.max(0, top)
    if (scrollSyncTimerRef.current) {
      clearTimeout(scrollSyncTimerRef.current)
      scrollSyncTimerRef.current = null
    }
    if (scrollNudgeTimerRef.current) {
      clearTimeout(scrollNudgeTimerRef.current)
      scrollNudgeTimerRef.current = null
    }
    programmaticScrollUntilRef.current = Date.now() + 300
    scrollTopRef.current = next
    if (Math.abs(scrollTopStateRef.current - next) < 0.01) {
      const nudge = next > 0 ? next - 1 : 1
      setScrollTop(nudge)
      scrollTopStateRef.current = nudge
      scrollNudgeTimerRef.current = setTimeout(() => {
        scrollNudgeTimerRef.current = null
        setScrollTop(next)
        scrollTopStateRef.current = next
      }, SCROLL_COMMAND_NUDGE_MS)
    } else {
      setScrollTop(next)
      scrollTopStateRef.current = next
    }
  }, [])

  const scrollBy = useCallback((dy: number, opts?: { force?: boolean }) => {
    // 用户正在滑屏/惯性未停：不跟手指抢滚动（D-354）；切换态闭环校正由 userTouchedSince 把门后用 force 走
    // force：防切换前 900ms 触点窗内平台自动滚被记成用户滚动，导致 400ms 内 scrollBy 静默丢弃（D-366）。
    if (!opts?.force && Date.now() - lastUserScrollAtRef.current < 400) return
    const next = Math.max(0, scrollTopRef.current + dy)
    if (next === scrollTopRef.current) return
    // 走 scrollTo（带同值微推 + 取消陈旧防抖回写），避免 scrollTop state 已等于 next 时 React bailout 原生收不到 scroll-top
    scrollTo(next)
  }, [scrollTo])

  /**
   * 内容区底部留白。
   *
   * 🔴 **D-221：键盘弹起时，下限取「一屏」。**
   *
   * `scroll-view` 只有「内容高 > 容器高」才滚（社区定论，也是本轮「滑到下面还有十几行
   * 就滑不动」的机制）。而 `maxScroll = 内容高 − 容器高`，内容本身很短时
   * （新建记忆、只有一两行的题干），`basePadding + 键盘高` 仍可能凑不满一屏 ⇒
   * `scrollTop` 被钳制成 0 ⇒ **框再怎么算都推不上去**。
   *
   * 取一屏作下限，等于保证「无论内容多短，都能把框滚到可见区顶部」。
   * 代价只是滚到底时多出一片空白（只在键盘弹起期间），比「框被键盘盖住」可接受得多。
   */
  const bottomPadding = (() => {
    const occupied = Math.max(keyboardHeight, bottomOverlay)
    if (occupied <= 0) return basePadding
    const winH = baseWinRef.current
    return winH > 0 ? Math.max(basePadding + occupied, winH) : basePadding + occupied
  })()

  /**
   * ⚠️ **D-226：`visibleHeight` 已删除**（原 `baseWinH − keyboardHeight`）。
   * 它唯一的用途是给 `Textarea` 反推一个框高上限，而那就是「框被压成一行」的来源。
   * 现在框高只由内容决定，塞不下靠 `reveal` 滚 —— iOS 与安卓同一条路。
   */

  const reportBottomOverlay = useCallback((height: number) => {
    const v = Math.max(0, Math.round(Number(height) || 0))
    // 打开底部面板占位时，之前未执行的键盘 reveal 已无意义，直接取消防拽走
    if (v > 0) cancelReveal()
    setBottomOverlay((prev) => (prev === v ? prev : v))
  }, [cancelReveal])

  return {
    scrollTop,
    onScroll,
    keyboardHeight,
    bottomPadding,
    reveal,
    reportKeyboardHeight,
    reportBottomOverlay,
    scrollTo,
    scrollBy,
    cancelReveal,
    markUserTouch,
    getScrollTop,
    getNativeScrollTop,
    getPreBurstScrollTop,
    getUserTouchAt,
  }
}
