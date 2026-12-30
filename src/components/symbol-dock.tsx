import { useMemo, useSyncExternalStore } from 'react'
import { View, Text } from '@tarojs/components'
import { SymbolGridContent } from '@/components/math-symbol-bar'
import { BRAND, BRAND_FOREGROUND, BRAND_TEXT } from '@/lib/theme'
import { getSafeAreaInsets } from '@/lib/safe-area'
import { DOCK_ACCESSORY_BAR_SELECTOR, DOCK_PANEL_LAYER_SELECTOR, DOCK_ACCESSORY_HEIGHT, type SymbolDockController } from '@/lib/use-symbol-dock'

/**
 * 数学符号停靠层（D-351，思傅 2026-12-28 方案拍板）。
 *
 * 挂载位置纪律（M261 锁）：
 *  - 必须由页面放在最外层 fragment 里、`<KeyboardScrollView>` **外面**渲染（普通文档流外）；
 *  - 两层都是 `position: fixed`：
 *    ① 键盘态工具栏：`bottom = 真实键盘高度` —— 贴在系统键盘正上方（原「完成」栏位置，
 *       原生 `showConfirmBar` 已由本组件接管关闭），左边 `Ω 数学符号`、`←`、`→`，右边 `完成`；
 *    ② 符号停靠面板：`bottom: 0; height = 最近真实键盘高` —— 占系统键盘原来的位置和高度，
 *       与系统键盘交替出现（绝不同屏叠加），不随文本框滚动，永远不会被推出屏幕外。
 *
 * 面板态输入框处于失焦，原生光标不显示，因此中间给一条实时「光标位置预览」：
 * `光标处 …前文 ▏后文…`（`▏` 品牌色高亮），每次插入/←→ 同步刷新，精确到字符。
 */
export default function SymbolDockLayer({ dock }: { dock: SymbolDockController }) {
  const safeBottom = getSafeAreaInsets().bottom
  /**
   * D-358：光标预览条改读面板实时快照（订阅 store）。
   * 连续删除/输入时本组件只重渲染自己这一小块，不牵动整页；`grid` 用 useMemo 锁定
   * 元素引用，React 遇到同一元素引用会跳过整个符号网格子树（几十个芯片不跟着重渲染）。
   */
  const live = useSyncExternalStore(dock.subscribePanel, dock.getPanelSnapshot)
  const padTop = 8
  const tabsH = 36 // h-7(28) + mb-2(8)
  const previewH = 32
  const actionRowH = 48 + safeBottom
  const gridH = Math.max(72, dock.panelHeight - padTop - tabsH - previewH - actionRowH - 8)
  const grid = useMemo(
    () => <SymbolGridContent onInsertChip={(c) => dock.insertSymbol(c.insert)} gridHeight={gridH} />,
    [gridH, dock.insertSymbol],
  )

  if (dock.open) {

    return (
      <>
      <View
        className={DOCK_PANEL_LAYER_SELECTOR.slice(1)}
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          height: dock.panelHeight,
          zIndex: 1200,
          backgroundColor: '#ffffff',
          borderTop: '1px solid #e5e0d8',
        }}
      >
        {/* 页签 + 符号网格（复用 math-symbol-bar 的唯一网格实现，单一符号源） */}
        <View style={{ paddingTop: padTop, paddingLeft: 8, paddingRight: 8, paddingBottom: 8 }}>
          {grid}
        </View>

        {/* 光标位置实时预览（替代面板期看不见的原生光标，D-225「看不见插到哪」对策） */}
        <View
          className="flex flex-row items-center px-3"
          style={{
            height: previewH,
            backgroundColor: '#f6f5f2',
            borderTop: '1px solid #ece8e0',
          }}
        >
          <Text className="text-sm text-muted-foreground flex-shrink-0">光标处 </Text>
          <View className="flex-1 overflow-hidden whitespace-nowrap ml-1">
            <Text className="text-sm text-foreground">{live.before}</Text>
            <Text className="text-sm font-bold" style={{ color: BRAND_TEXT }}>▏</Text>
            <Text className="text-sm text-muted-foreground">{live.after}</Text>
          </View>
        </View>

        {/* 底部动作行：切回系统键盘 / ← →（仅 iOS）/ 回车 / ⌫ 删除 / 收起 */}
        <View
          className="flex flex-row items-center justify-between px-2"
          style={{
            height: actionRowH,
            paddingBottom: safeBottom,
            borderTop: '1px solid #ece8e0',
            backgroundColor: '#ffffff',
          }}
        >
          <View
            className="flex flex-row items-center px-2 h-10 rounded-xl flex-shrink-0"
            style={{ backgroundColor: BRAND }}
            onClick={dock.backToKeyboard}
            aria-label="切换到系统键盘"
          >
            <Text className="text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>⌨ 系统键盘</Text>
          </View>

          <View className="flex flex-row items-center gap-1">
            {dock.panelNudgeSupported ? (
              <>
                <View
                  className="w-10 h-10 rounded-lg border border-border bg-muted flex items-center justify-center"
                  onClick={() => dock.nudgeInPanel(-1)}
                  aria-label="光标左移一个字符"
                >
                  <Text className="text-sm font-semibold text-foreground">←</Text>
                </View>
                <View
                  className="w-10 h-10 rounded-lg border border-border bg-muted flex items-center justify-center"
                  onClick={() => dock.nudgeInPanel(1)}
                  aria-label="光标右移一个字符"
                >
                  <Text className="text-sm font-semibold text-foreground">→</Text>
                </View>
              </>
            ) : null}
            <View
              className="px-2 h-10 rounded-lg border border-border bg-muted flex items-center justify-center"
              onClick={dock.newlineInPanel}
              aria-label="插入换行回车"
            >
              <Text className="text-sm font-medium text-foreground">回车</Text>
            </View>
            <View
              className="px-2 h-10 rounded-lg border border-border bg-muted flex items-center justify-center"
              onClick={dock.deleteInPanel}
              aria-label="删除光标前一个字符"
            >
              <Text className="text-sm font-medium text-foreground">⌫ 删除</Text>
            </View>
            <View
              className="flex flex-row items-center px-2 h-10 rounded-xl border border-border bg-white"
              onClick={dock.closePanel}
              aria-label="收起符号面板"
            >
              <Text className="text-sm" style={{ color: BRAND_TEXT }}>收起</Text>
            </View>
          </View>
        </View>
      </View>
      </>
    )
  }

  if (!dock.accessoryVisible) return null

  // 键盘态：紧贴系统键盘上沿的工具栏
  // D-356（思傅 2026-12-29 拍板）：微信里点击输入框外任何按钮都会让原生输入框失焦，带编辑动作
  // （删除/回车/←→）的按钮点一次就要重新聚焦一次 ⇒ 系统键盘必现收放、固定栏上跳。
  // 因此键盘态只保留切换入口「Ω 数学符号」与「完成」；删除/回车/←→/符号全部放在数学符号面板里
  // （面板打开时键盘已收起、输入框不聚焦，编辑是纯文本更新，零键盘收放、零闪烁）。
  // D-360：两个按钮都加 `onTouchStart`（手指按下即触发，早于 iOS 的 blur/收键盘/tap 被吞），
  // `onClick` 保留作桌面/安卓兜底；`openSymbols` 已做重复调用幂等。
  return (
    <View
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: dock.accessoryBottom,
        height: DOCK_ACCESSORY_HEIGHT,
        zIndex: 1200,
        backgroundColor: '#ffffff',
        borderTop: '1px solid #e5e0d8',
      }}
      className={`${DOCK_ACCESSORY_BAR_SELECTOR.slice(1)} flex flex-row items-center px-2 gap-2`}
    >
      <View
        className="flex-1 h-9 rounded-xl flex flex-row items-center justify-center"
        style={{ backgroundColor: BRAND }}
        onTouchStart={dock.openSymbols}
        onClick={dock.openSymbols}
        aria-label="打开数学符号面板"
      >
        <Text className="text-sm font-medium whitespace-nowrap" style={{ color: BRAND_FOREGROUND }}>Ω 数学符号</Text>
      </View>
      <View
        className="flex-1 h-9 rounded-xl flex items-center justify-center"
        style={{ backgroundColor: 'rgba(16, 185, 129, 0.12)' }}
        onTouchStart={dock.finishKeyboard}
        onClick={dock.finishKeyboard}
        aria-label="完成并收起键盘"
      >
        <Text className="text-sm font-medium" style={{ color: BRAND_TEXT }}>完成</Text>
      </View>
    </View>
  )
}
