import { View, Text, ScrollView } from '@tarojs/components'
import { useState } from 'react'
import { SYMBOL_PAGES, type Chip, type Group } from '@/components/math-symbol-bar'
import { readSymbolUsage, recordSymbolUse } from '@/lib/symbol-usage'
import { rankSymbolUsage, type SymbolUseRecord } from '@/utils/symbol-usage'
import { getSafeAreaInsets } from '@/lib/safe-area'
import { BRAND_TEXT } from '@/lib/theme'

/**
 * 数学符号「键盘位面板」（D-223，思傅 2026-12-06）。
 *
 * ## 它解决的是什么（三个问题的**同一个**病根）
 *
 * 思傅原话：「数学符号输入后，光标会自己移动到文本框的结尾或其他意想不到的地方；
 * 滑动文本框中内容时，将滑动范围限制在文本框内……但用户当前无法滑到上面的数学符号选择区域；
 * 系统程序有时会控制文本框或光标的位置……用户在滑动页面时，页面有时会乱跳」。
 *
 * 病根只有一个：**符号栏活在页面层，而文本框是原生组件 —— 焦点、光标、滚动，我们在页面层
 * 一样都说了不算。** 于是每修一个就撞出一个新的：
 *
 * | 现象 | 页面层补丁 | 为什么必然引出新问题 |
 * |---|---|---|
 * | 插符号后光标乱跳 | `holdKeyboard` + 60/90ms 后 `refocus()` | 补丁本身在赌「失焦后的重聚焦」，
 *   而 **iOS 18 上「textarea 失焦再聚焦，光标回开头」是微信官方未修复的缺陷**
 *   （社区 2025-09 仍报未修；uni-app 侧同样确认，且明确说 `cursor` 属性也治不了）|
 * | 滑不到符号栏 | 限高 + 框内滚动（D-220） | 滑动不传导页面是对的，但符号栏在框**外面** |
 * | 页面乱跳 | `reveal` 算 dy 去滚页面（D-221/222） | 程序在替用户决定滚多少，与手势抢控制权 |
 *
 * ## 本组件的做法：把符号面板放到**键盘那个位置**，与键盘互相切换
 *
 * 不额外占屏幕（思傅明确要求：「键盘已经占屏幕 1/2，再移到其上方，可显示区域就更小」），
 * 而是**面板与键盘同高同位**：
 *
 * ```
 *  ┌──────────────────┐            ┌──────────────────┐
 *  │ 文本框（整块可见）      │   点 Σ   │ 文本框（整块可见）      │
 *  ├──────────────────┤  ──────▶ ├──────────────────┤
 *  │ Σ 数学符号   ⌨ 键盘   │           │ 符号页签 + 符号网格     │
 *  ├──────────────────┤  ◀────── ├──────────────────┤
 *  │ 系统键盘            │   点 ⌨   │ ⌨ 返回键盘          │
 *  └──────────────────┘            └──────────────────┘
 * ```
 *
 * ## 为什么这样就「不再丢光标」（关键）
 *
 * **面板期间完全不聚焦**：键盘收起、文本框失焦、没有光标，插入只改文本。
 * 于是整条链上**没有一次「失焦 → 重聚焦」**，也就碰不到 iOS 18 那个重聚焦 bug。
 *
 * - 失焦那一刻 `bindblur` 的 `detail.cursor` 给了真实光标位置，宿主记下来；
 * - 每插一个符号，插入位置 + 插入长度都能**精确算出**（不需要坐标换算，D-218 撤销的是
 *   「靠点击坐标猜索引」，不是「已知索引定位」）；
 * - 用户点「⌨ 返回键盘」时才聚焦**一次**，此时面板已收起、键盘动画已结束，
 *   `cursor` 按最后一次插入位置下发。
 *
 * ⛔ 因此本组件**不许**在插入后调用 `refocus()` —— 那正是「点一个符号光标跳一次」的来源。
 *
 * ## ⛔ 别再退回「keyboard-accessory」那条路
 *
 * 微信有 `keyboard-accessory`（2.15.0+，键盘上方 cover-view 工具栏），但它会**再占一条**
 * 高度（最大 200px），在「键盘已占半屏」的机型上等于把可见区压到没法用 ——
 * 思傅 2026-12-06 明确否掉了这个方向。
 */

export interface MathSymbolDockProps {
  /** 面板是否展开（由宿主管理，便于「同一时间只有一个面板」） */
  open: boolean
  /** 点工具条上的「Σ 数学符号」 */
  onOpen: () => void
  /** 点面板底部的「⌨ 返回键盘」（宿主负责聚焦与 cursor） */
  onBackToKeyboard: () => void
  /** 插入一个片段（`|` 是插入后的光标停留位标记，由宿主解析） */
  onInsert: (snippet: string) => void
  /**
   * 面板高度（px）—— **必须等于键盘高度**。
   *
   * 这是「切换不跳」的全部秘密：面板占的位置正好是键盘原本占的位置，
   * 可见区一像素都不变 ⇒ 框高不用重算 ⇒ 页面不跳。
   */
  height: number
}

export default function MathSymbolDock({
  open,
  onOpen,
  onBackToKeyboard,
  onInsert,
  height,
}: MathSymbolDockProps) {
  /**
   * 页签用「标签」而不是下标定位（P-063 P3）。
   * 用下标的话，中途插了几个符号让「我常用」突然出现，当前页会整体往后错一位，
   * 面板内容当场换页 —— 用户只看到「我点的符号，插进去的是别的」。
   */
  const [pageKey, setPageKey] = useState('常用符号')
  const [usage, setUsage] = useState<SymbolUseRecord[]>(() => readSymbolUsage())

  const fav = rankSymbolUsage(usage)
  const pages: Group[] = fav.length
    ? [{ label: '我常用', wrap: true, chips: fav.map((r) => ({ label: r.label, insert: r.insert })) }, ...SYMBOL_PAGES]
    : SYMBOL_PAGES
  const active = pages.find((g) => g.label === pageKey) || pages[0]

  /** 插入 + 记一次频次（先插入：宿主的插入位置时序不能被打断） */
  const handleInsert = (c: Chip) => {
    onInsert(c.insert)
    setUsage(recordSymbolUse(c.label, c.insert))
  }

  const safeBottom = getSafeAreaInsets().bottom
  /** 页签行 32 + 上下 padding 16，剩下留给符号网格 */
  const gridHeight = Math.max(80, height - 32 - 16 - 52 - safeBottom)

  /* ---------------- 收起态：一条紧贴框下方的工具条 ---------------- */
  if (!open) {
    return (
      <View
        className="flex flex-row items-center justify-between mt-2 px-1"
        onClick={onOpen}
      >
        <View className="flex flex-row items-center gap-1">
          <Text className="block text-sm" style={{ color: BRAND_TEXT }}>Σ</Text>
          <Text className="block text-xs text-muted-foreground">数学符号 · 点开占键盘位置，不挡内容</Text>
        </View>
        <Text className="block text-xs" style={{ color: BRAND_TEXT }}>展开</Text>
      </View>
    )
  }

  /* ---------------- 展开态：占住键盘的位置 ---------------- */
  return (
    <View
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        height,
        zIndex: 900,
        backgroundColor: '#fff',
        borderTop: '1px solid #ece8e0',
        paddingBottom: `${safeBottom}px`,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* 页签 */}
      <ScrollView scrollX className="flex-shrink-0" style={{ whiteSpace: 'nowrap' }}>
        <View className="flex flex-row items-center gap-2 px-3 pt-2 pb-2">
          {pages.map((g) => (
            <View
              key={g.label}
              className={`flex-shrink-0 px-3 h-8 rounded-lg flex items-center justify-center ${
                g.label === active.label ? 'bg-foreground' : 'bg-muted'
              }`}
              onClick={() => setPageKey(g.label)}
            >
              <Text
                className={`block text-xs ${g.label === active.label ? 'text-background' : 'text-foreground'}`}
              >
                {g.label}
              </Text>
            </View>
          ))}
        </View>
      </ScrollView>

      {/* 符号网格 */}
      <ScrollView scrollY style={{ height: gridHeight }}>
        <View className="flex flex-row flex-wrap gap-2 px-3 py-1">
          {active.chips.map((c, i) => (
            <View
              key={`${active.label}-${c.label}-${i}`}
              className="flex-shrink-0 px-[10px] h-9 rounded-lg border border-border bg-white flex items-center justify-center"
              onClick={() => handleInsert(c)}
            >
              <Text className="block text-sm">{c.label}</Text>
            </View>
          ))}
        </View>
      </ScrollView>

      {/* 返回键盘 */}
      <View
        className="flex-shrink-0 flex flex-row items-center justify-center"
        style={{ height: 52 }}
        onClick={onBackToKeyboard}
      >
        <Text className="block text-sm" style={{ color: BRAND_TEXT }}>⌨ 返回键盘</Text>
      </View>
    </View>
  )
}
