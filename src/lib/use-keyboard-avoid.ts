import Taro from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { computeRevealScroll } from './scroll-reveal'

/** 等键盘弹出的时间：微信键盘动画约 250~300ms，太早量到的是「没有键盘」的位置 */
const WAIT_KEYBOARD_MS = 320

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

  useEffect(() => {
    const onChange = (res: KeyboardChange) => {
      const h = Math.max(0, res?.height || 0)
      kbRef.current = h
      setKeyboardHeight(h)
    }
    // `onKeyboardHeightChange` 在 H5 端不存在，可选调用避免直接崩
    Taro.onKeyboardHeightChange?.(onChange)
    return () => {
      Taro.offKeyboardHeightChange?.(onChange)
    }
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
         * 🔴 **D-220：键盘高度要有两个来源，取大的那个。**
         *
         * `kbRef.current` 来自 `onKeyboardHeightChange`，它在 iOS 上可能晚到甚至不来；
         * `opts.keyboardHeight` 是 `bindfocus` 事件同步带回来的（微信文档：`focus` 的
         * `detail.height` = 键盘高度），**一定在聚焦那一刻就有**。
         *
         * 只用前者时实测表现就是「答案框被键盘整片盖住」：`kb = 0` ⇒ `visibleBottom = 屏幕高`
         * ⇒ 框在屏幕内 ⇒ `computeRevealScroll` 返回 0 ⇒ 一个像素都不滚。
         */
        const kb = Math.max(Math.max(0, kbRef.current), Math.max(0, Number(opts?.keyboardHeight) || 0))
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

  return {
    scrollTop,
    onScroll,
    keyboardHeight,
    // 键盘高度已经够让内容滚到输入框露出来；再加 basePadding（页面原本的 pb）
    bottomPadding: basePadding + keyboardHeight,
    reveal,
    scrollTo,
  }
}
