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
      /* 受控滚动放在 `{...rest}` 之后：这两个值只归 kb，调用方传什么都覆盖不掉 */
      scrollTop={kb.scrollTop}
      onScroll={kb.onScroll as never}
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
