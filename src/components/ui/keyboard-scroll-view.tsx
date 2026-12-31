import { useEffect, useState } from 'react'
import { ScrollView, View } from '@tarojs/components'
import type { KeyboardAvoid } from '@/lib/use-keyboard-avoid'

/**
 * 带键盘避让的滚动容器（**唯一正确接线**，思傅 2026-12-05）。
 *
 * ## 为什么必须有这个组件
 *
 * 键盘避让需要两件事**同时**成立，缺一个就完全失效：
 * 1. `ScrollView` 的 `scrollTop` / `onScroll` 接上 `kb`（受控滚动）；
 * 2. **键盘等高的底部留白加到「内容容器」上**，不能加到 `ScrollView` 自己身上。
 *
 * 第 2 条是最容易接错的：`scroll-view` 的 `padding` 属于**容器盒模型**，
 * 它压缩的是可视内容盒，**不会**变成可滚动的尾部空白 ⇒ `maxScroll` 一像素都不增加
 * ⇒ `scrollTop` 被钳制成旧值 ⇒ 算出该滚多少也滚不动。
 *
 * 这正是思傅 2026-12-05 报「记忆页文本框故障依旧、题目详情页好一些」的真实原因：
 * 两个页面用的是**同一个 `ui/Textarea`**，但详情页把留白写在内层 `<View>` 上（对），
 * 记忆页写在了 `<ScrollView style={{paddingBottom}}>` 上（错）。
 *
 * 所以把这个接线**固化进组件**，页面只传内容，不再有机会摆错位置。
 *
 * ## 用法
 *
 * ```tsx
 * const kb = useKeyboardAvoid()
 * <KeyboardScrollView kb={kb} className="h-full bg-background" contentClassName="px-4 pt-4">
 *   ...
 * </KeyboardScrollView>
 * ```
 *
 * ⛔ 不要在 `ScrollView` 上再写 `paddingBottom`（会被本组件的内层留白叠加成双份）；
 * ⛔ 不要在页面里自己给 `scrollTop`（受控值必须由 `kb` 独占）。
 *
 * 🔴 D-368（承接 D-317 同机实证）：本组件内联下发 `height: 'calc(100% - 1px)'`。
 * 华为 ALT-AL10 / Android 12 / 微信 8.0.81 上，原生输入组件位于 `height: 100%`（`h-full`）的
 * `<scroll-view>` 内、原生容器自行滚动（回车光标避让 / 删除避让 / 聚焦回正）时会出现原生层坐标换算错位
 * ⇒ 视口跳到光标上方区域（D-317 在识别页 `<input>` 已实证，`calc(100% - 1px)` 真机通过）。
 * 内联 height 优先级高于 Tailwind `h-full` 类（保留 `h-full` 类名作 H5/弹性布局基线，内联 height 在小程序端生效）。
 */
export interface KeyboardScrollViewProps
  extends Omit<React.ComponentPropsWithoutRef<typeof ScrollView>, 'scrollTop' | 'onScroll' | 'children' | 'scrollY'> {
  /** `useKeyboardAvoid()` 的返回值 */
  kb: KeyboardAvoid
  /** `ScrollView` 自身的类名（高度、背景这些） */
  className?: string
  /**
   * **内层内容容器**的类名（左右内边距、顶部内边距）。
   *
   * ⚠️ 底部内边距由本组件按键盘高度写死，这里传 `pb-*` 会被覆盖 —— 那是对的：
   * 固定值治不了键盘遮挡，只有 `kb.bottomPadding` 能。
   */
  contentClassName?: string
  children?: React.ReactNode
}

export function KeyboardScrollView({
  kb,
  className,
  contentClassName,
  children,
  ...rest
}: KeyboardScrollViewProps) {
  /**
   * 🔴 D-354（治安卓真机「上下滑页面像有力量往回拽、上下来回跳」，D-353 拉锯根因）：
   * D-353 在每次 `onScroll` 里都 `setLocalTop` 并把 `localTop` 写回 `scrollTop` 属性 ⇒ 手指滑动的每一帧
   * 都把原生刚上报（滞后 1～2 帧）的坐标重新作为「程序滚动指令」发回 `<scroll-view>`，原生不断往回设定位置，
   * 与手指拖动/惯性滚动形成闭环拉锯。真机手感就是「朝方向走但一顿一顿往回拽」。
   *
   * 正确做法（用户滚动与 `scroll-top` 属性彻底解耦）：
   * - `onScroll` **只调 `kb.onScroll` 更新 ref，绝不 setState** ⇒ 手指滑动全程 0 次 React 重渲染、0 次 `scroll-top` 下发；
   * - `commandTop` 只在 `kb.scrollTop`（仅由 `reveal`/`scrollBy`/`scrollTo` 程序指令修改）变化时同步；
   * - 面板开关、留白、框高变化引起的普通重渲染 `commandTop` 值不变 ⇒ Taro diff 不下发 `scroll-top` ⇒ 原生不重放旧位置（不跳顶）。
   */
  const [commandTop, setCommandTop] = useState(kb.scrollTop)
  useEffect(() => {
    setCommandTop((prev) => (prev === kb.scrollTop ? prev : kb.scrollTop))
  }, [kb.scrollTop])

  const handleScroll = (e: { detail?: { scrollTop?: number } }) => {
    kb.onScroll(e)
  }

  /**
   * D-363：手指按在滚动容器上就打时间戳，交给 `kb` 判定「这段滚动是不是用户手指造成的」。
   * 没有真实触点时 `onScroll` 不再被当成用户滚动 ⇒ 安卓换行/键盘收放引起的平台自动滚动，
   * 不会反过来把我们随后的校正滚动屏蔽 400ms（思傅反馈「文本框下部回车跳到框上部」）。
   * 调用方自己传的触摸回调照旧链式执行。
   */
  const { onTouchStart: restTouchStart, onTouchMove: restTouchMove } = rest as {
    onTouchStart?: (e: unknown) => void
    onTouchMove?: (e: unknown) => void
  }
  /** D-376：取触点 Y（容器层真实触点），随 `markUserTouch` 一起记给 kb 供兜底居中 */
  const touchY = (e: unknown): number | undefined => {
    const ev = e as { touches?: Array<{ clientY?: number }>; changedTouches?: Array<{ clientY?: number }> } | null
    return ev?.touches?.[0]?.clientY ?? ev?.changedTouches?.[0]?.clientY
  }
  const handleTouchStart = (e: unknown) => {
    kb.markUserTouch?.(touchY(e))
    restTouchStart?.(e)
  }
  const handleTouchMove = (e: unknown) => {
    kb.markUserTouch?.(touchY(e))
    restTouchMove?.(e)
  }

  return (
    <ScrollView
      /**
       * `scrollY` 不开放给调用方：本组件的唯一用途就是「可滚 + 键盘避让」，
       * 允许关掉滚动只会制造出「算好了却滚不动」的第二种成因。
       */
      scrollY
      /**
       * 🔴 D-227：统一使用微信增强滚动容器，并开启官方滚动锚定。
       * `scroll-anchoring` 的官方语义就是「控制滚动位置不随内容变化而抖动」；
       * 编辑时框高、符号面板与底部留白都会变，不能让这些布局变化抢走用户当前的滚动位置。
       * WebView 下该锚定能力仅 iOS 生效，安卓保持原有滚动行为；这里没有任何平台分支。
       */
      enhanced
      scrollAnchoring
      {...rest}
      className={className}
      /* D-317 / D-368：比 100% 少 1px 的内联高度覆盖 h-full，治安卓原生 Textarea 在 scroll-view 内自滚坐标错位 */
      style={{ ...((rest.style as React.CSSProperties | undefined) || {}), height: 'calc(100% - 1px)' }}
      /* 受控滚动放在 `{...rest}` 之后：commandTop 只随程序指令变化，手指滑动不写回（D-354） */
      scrollTop={commandTop}
      onScroll={handleScroll as never}
      onTouchStart={handleTouchStart as never}
      onTouchMove={handleTouchMove as never}
    >
      {/**
       * 🔴 留白必须落在**这一层**（内容容器）。
       * 移动到上层 `ScrollView` 的 style 上 = 键盘避让整体失效，见文件顶部。
       */}
      <View className={contentClassName} style={{ paddingBottom: kb.bottomPadding }}>
        {children}
      </View>
    </ScrollView>
  )
}

export default KeyboardScrollView
