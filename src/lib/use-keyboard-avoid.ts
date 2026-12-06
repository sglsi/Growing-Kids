import Taro from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { computeRevealScroll } from './scroll-reveal'

/** 等键盘弹出的时间：微信键盘动画约 250~300ms，太早量到的是「没有键盘」的位置 */
const WAIT_KEYBOARD_MS = 320

/**
 * iOS 键盘高度占「可使用窗口高」的**经验上限**，只在「一条键盘高度都拿不到」时兜底。
 *
 * 实测口径：iPhone 12（844pt）中文键盘约 336pt ≈ 40%，iPhone SE（667pt）约 260pt ≈ 39%。
 * 取 42% 是为了「宁可多滚一点，也不让框被盖住」—— 多滚的代价只是框更靠上，
 * 被盖住的代价是用户根本看不到自己在打什么。
 *
 * ⚠️ 只是**兜底**，不是主路径：正常路径仍然是 `bindfocus` 的 `detail.height`
 * 与 `onKeyboardHeightChange` 两个真实来源（见 `reportKeyboardHeight`）。
 */
const KB_FALLBACK_RATIO = 0.42

/**
 * 当前平台。只在模块加载时取一次（`reveal` 里每 320ms 都会跑，别反复调同步 API）。
 *
 * 兜底估值**只给 iOS**用：安卓的 `onKeyboardHeightChange` 一直可靠（思傅原话
 * 「安卓系统下没有这些问题」），给它加兜底只会让「程序化聚焦但键盘没弹」多滚一截。
 */
const PLATFORM = (() => {
  try {
    return Taro.getSystemInfoSync?.()?.platform || ''
  } catch {
    return ''
  }
})()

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
   * 🔴 **键盘弹起后的「可见编辑区」高度**（`windowHeight − 键盘高`），键盘收起时为 **0**。
   *
   * 交给 `ui/Textarea` 的 `revealBox.visibleHeight`，用来把「限高」的框压到可见区以内：
   * 框高 ≤ 可见区 ⇒ `useKeyboardAvoid` 走「整块顶到键盘上方」，用户能看见整块内容，
   * 而不是「上半截在屏幕外、下半截在键盘下」。
   *
   * ⚠️ 它守恒于 `baseWin`（键盘弹起前的窗口高）而不是当前 `windowHeight`：
   *    当前值可能已经被键盘压缩，再减一次就是双重相减。
   */
  visibleHeight: number
  /** 主动把 ScrollView 滚到指定位置（删除列表项后原位补偿用） */
  scrollTo: (top: number) => void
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
   * 🔴 **D-224：调用方给的「可用可见高」**（`revealBox.visibleHeight`）。
   *
   * 之前这个数只在 `Textarea` 里用来**压低框高**（`capH`），**从来没参与「把框推到哪」**——
   * 于是「框高 ≤ 可见区」成立、框被顶到键盘上沿，而框**下面**那一行工具条
   * （`MathSymbolDock` 收起态的「Σ 数学符号」，约 28px + `mt-2`）正好落在键盘下面，
   * 用户点不到 ⇒ 思傅报的第②条「无法滑到数学符号选择区域」。
   *
   * 这里把它换算成「可见底边要再往上让出多少」：
   * ```
   * reserve = (windowHeight − kb) − visibleHeight     // 调用方已扣掉工具条
   * ```
   * `computeRevealScroll` 只认 `keyboardHeight`，所以传 `kb + reserve` 即可
   * ——公式一行都不用改（M158 的真值表照旧锁死）。
   */
  visibleHeight?: number
}

interface KeyboardChange {
  height: number
}

export function useKeyboardAvoid(basePadding = 0): KeyboardAvoid {
  const [scrollTop, setScrollTop] = useState(0)
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  /** 用户/我们最后一次已知的滚动位置（受控值不一定等于真实值，以事件为准） */
  const scrollTopRef = useRef(0)
  const kbRef = useRef(0)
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
  /**
   * `baseWinRef` 的**可渲染副本**（D-222）。
   *
   * `baseWinRef` 只在副作用里读，不进渲染；但「可见编辑区高度」要交给 `Textarea` 决定框高，
   * 必须触发渲染 ⇒ 同一个值多存一份 state。只在首次挂载写一次，之后不变。
   */
  const [baseWinH, setBaseWinH] = useState(0)

  useEffect(() => {
    const onChange = (res: KeyboardChange) => {
      const h = Math.max(0, res?.height || 0)
      kbRef.current = h
      setKeyboardHeight(h)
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
      if (wh > 0) {
        baseWinRef.current = wh
        setBaseWinH(wh)
      }
    } catch {
      /* 取不到就退化为「拿当前 windowHeight 当基准」（见 reveal 里的兜底） */
    }
    return () => {
      Taro.offKeyboardHeightChange?.(onChange)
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

  const onScroll = useCallback((e: { detail?: { scrollTop?: number } }) => {
    scrollTopRef.current = e?.detail?.scrollTop || 0
  }, [])

  const reveal = useCallback((selector: string, opts?: RevealOptions) => {
    // 键盘动画结束后再量：太早量到的是「键盘还没起来」的位置，算出来的位移是 0
    setTimeout(() => {
      const query = Taro.createSelectorQuery()
      query.select(selector).boundingClientRect()
      query.exec((res: unknown[]) => {
        const rect = res?.[0] as { top?: number; bottom?: number; height?: number } | null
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
         * 🔴 **D-221：键盘高度三个来源 + 「windowHeight 是否含键盘」的甄别。**
         *
         * ① `opts.keyboardHeight`：`bindfocus` 同步带回来的（官方文档原文：
         *    `event.detail = { value, height }`，**height 为键盘高度**）—— 最快；
         * ② `kbRef.current`：`onKeyboardHeightChange`（iOS 上可能晚到甚至不来）；
         * ③ 兜底估值：前两个都是 0 时按屏高比例估（只 iOS）。**没有③就会出现
         *    「kb=0 ⇒ visibleBottom=整屏 ⇒ 公式认为不用滚 ⇒ 一像素不动」**，
         *    这正是思傅看到的「键盘盖住十几行」。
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
        const kb = winShrunk
          ? 0
          : kbEvent > 0
            ? kbEvent
            : PLATFORM === 'ios'
              ? Math.round(windowHeight * KB_FALLBACK_RATIO)
              : 0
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
         * 🔴 **D-224：可见底边必须把调用方扣掉的那一条让出来。**
         *
         * `visibleHeight` 是调用方算好的「框 + 工具条」之外还剩多少（详情页
         * `textVisibleH = visibleHeight − 40`）。之前它只进 `capH` 压框高，
         * 框照样被顶到键盘上沿 ⇒ 工具条落到键盘底下 ⇒ 点不到 Σ。
         * 换算成 reserve 交给公式（`keyboardHeight: kb + reserve`），框就会多让出这一条。
         */
        const visibleBottomBase = windowHeight - kb
        const callerVisible = Math.max(0, Number(opts?.visibleHeight) || 0)
        const reserve =
          callerVisible > 0 && visibleBottomBase > callerVisible
            ? visibleBottomBase - callerVisible
            : 0
        const visibleBottom = visibleBottomBase - reserve
        const wholeBoxFits = h > 0 && h <= visibleBottom
        const dy = computeRevealScroll({
          top: rect.top,
          bottom: rect.bottom,
          height: h,
          windowHeight,
          keyboardHeight: kb + reserve,
          caretRatio: wholeBoxFits ? undefined : opts?.caretRatio,
        })
        if (dy <= 0) return
        const next = scrollTopRef.current + dy
        scrollTopRef.current = next
        setScrollTop(next)
      })
    }, WAIT_KEYBOARD_MS)
  }, [])

  const scrollTo = useCallback((top: number) => {
    const next = Math.max(0, top)
    scrollTopRef.current = next
    setScrollTop(next)
  }, [])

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
    if (keyboardHeight <= 0) return basePadding
    const winH = baseWinRef.current
    return winH > 0 ? Math.max(basePadding + keyboardHeight, winH) : basePadding + keyboardHeight
  })()

  /**
   * 🔴 **D-222：键盘弹起后的可见编辑区高度。**
   *
   * 思傅 2026-12-05 第三个问题：「文本框会有一个高度，但进入编辑时这个高度的框不会全部显示在
   * 屏幕中（下部有半个界面的软键盘）……程序需要适配不同机型」。
   *
   * 框高原来是**写死的 280**（`ui/Textarea` 的 `maxHeight` 默认值），而可见区随机型/键盘高度变化：
   * iPhone 12 约 460、iPhone SE 约 340、横屏更小。框高超过可见区时，
   * `computeRevealScroll` 会判成「长框」⇒ **一像素都不滚** ⇒ 框下半截永远埋在键盘下。
   *
   * 把可见区高度暴露出去、由 `Textarea` 用它给框高设上限，是**唯一与机型无关**的解法：
   * 无论屏多大、键盘多高，编辑态下框永远整块放得进可见区。
   *
   * 键盘收起（`keyboardHeight = 0`）时返回 0 ⇒ 调用方不设上限 ⇒ 保持原样（不编辑时不需要）。
   */
  const visibleHeight =
    keyboardHeight > 0 && baseWinH > 0 ? Math.max(0, baseWinH - keyboardHeight) : 0

  return {
    scrollTop,
    onScroll,
    keyboardHeight,
    visibleHeight,
    bottomPadding,
    reveal,
    reportKeyboardHeight,
    scrollTo,
  }
}
