import { useRef, useState } from 'react'
import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { Textarea } from '@/components/ui/textarea'
import DockPanelEditor from '@/components/dock-panel-editor'
import SymbolDockLayer from '@/components/symbol-dock'
import { useCaret } from '@/utils/use-caret'
import { useSymbolDock } from '@/lib/use-symbol-dock'
import { useKeyboardAvoid } from '@/lib/use-keyboard-avoid'
import { BRAND, BRAND_FOREGROUND } from '@/lib/theme'

/**
 * 🔬 D-377 专注编辑「最小实验页」（2026-01-01，思傅批准）—— 只验证方向，不是正式功能。
 *
 * ## 它和详情页当前输入链路的唯一区别
 * - 详情页：原生 Textarea 内嵌在自定义 `<KeyboardScrollView>` 里，于是「键盘避让 / 首次点框回顶 /
 *   点哪行居中 / 回车删除回锚 / 切回视口校正」全部要自己算（use-keyboard-avoid + use-symbol-dock 的
 *   揭示/居中/校正/回锚那一整套，1700 多行里约 1/3 是它）。
 * - 本页：**不用自定义 ScrollView、不调 reveal / 不传 revealBox**。输入框就放在普通页面里，
 *   文本长了靠**原生页面（window）滚动**，键盘弹起交给**原生 `adjust-position`（默认 true）**。
 *   也就是社区里常见的「把一个原生 textarea 放进普通页面」写法（如微信服务市场「灵感日记」的
 *   全屏输入案例，只是它改高度、我们不改）。
 *
 * ## 保留不变的一类（思傅选定的符号方案 a）
 * 数学符号面板整条链路照旧搬入：`useSymbolDock` + `DockPanelEditor` + `SymbolDockLayer`
 * （面板态顶替键盘位置、替换原生 Textarea 自绘文本与光标）。它在专注页里是否同样会出问题，
 * 正是本实验要看的第二件事。
 *
 * ## 实验期边界
 * - 不写库、不回填、「完成」只是返回；不触碰详情页/记忆页的既有输入逻辑（入口在诊断面板「诊」里）。
 * - 验完即删（页面 + app.config 注册 + 诊断面板入口三处，可整块回滚）。
 */

/** 40 行示例文本：让页面足够长（需要先滑动再点中部/下部），行首带编号方便定位点到了哪一行 */
const DEMO_TEXT = [
  '【专注编辑实验】共 40 行示例题干，用来模拟题目详情页里的长文本。请先向上滑动，再点中部或下部。',
  '【行 02】已知函数 f(x) = x² − 2x + 3，定义域为 R，求 f(x) 的最小值。',
  '【行 03】解：配方得 f(x) = (x − 1)² + 2，当 x = 1 时取最小值 2。',
  '【行 04】在 △ABC 中，∠A = 60°，b = 4，c = 7，求边 a 的长度。',
  '【行 05】由余弦定理：a² = b² + c² − 2bc·cos A = 16 + 49 − 28 = 37，所以 a = √37。',
  '【行 06】若 x + 1/x = 3，求 x² + 1/x² 的值。',
  '【行 07】两边平方得 x² + 2 + 1/x² = 9，故 x² + 1/x² = 7。',
  '【行 08】不等式组 { x − 1 > 0, 2x ≤ 8 } 的解集为 1 < x ≤ 4。',
  '【行 09】数列 {aₙ} 满足 a₁ = 1，aₙ₊₁ = 2aₙ + 1，求通项公式。',
  '【行 10】设 bₙ = aₙ + 1，则 bₙ₊₁ = 2bₙ，b₁ = 2，故 aₙ = 2ⁿ − 1。',
  '【行 11】已知 sin α = 3/5，α ∈ (π/2, π)，求 cos α 与 tan α。',
  '【行 12】cos α = −4/5，tan α = sin α / cos α = −3/4。',
  '【行 13】圆的方程 x² + y² − 4x + 6y + 9 = 0 的圆心为 (2, −3)，半径为 2。',
  '【行 14】从 5 名同学中选 3 人排成一排，共有 A₅³ = 5×4×3 = 60 种排法。',
  '【行 15】若复数 z = (1 + 2i)/(1 − i)，则 z 的共轭复数为 −1/2 − 3i/2。',
  '【行 16】函数 y = log₂(x − 1) 的定义域是 (1, +∞)。',
  '【行 17】已知向量 a = (1, 2)，b = (3, −1)，则 a·b = 3 − 2 = 1。',
  '【行 18】若 a ⊥ b，则 a·b = 0，即 3 + 2(−1) 不成立，说明两者不垂直。',
  '【行 19】抛物线 y² = 8x 的焦点坐标为 (2, 0)，准线方程为 x = −2。',
  '【行 20】椭圆 x²/25 + y²/9 = 1 的离心率 e = c/a = 4/5。',
  '【行 21】已知 tan θ = 2，求 (sin θ + cos θ)/(sin θ − cos θ) 的值。',
  '【行 22】分子分母同除 cos θ：(tan θ + 1)/(tan θ − 1) = 3/1 = 3。',
  '【行 23】函数 g(x) = eˣ − x 的导数 g′(x) = eˣ − 1，极小值点为 x = 0。',
  '【行 24】当 x < 0 时 g′(x) < 0；当 x > 0 时 g′(x) > 0；故 g(0) = 1 为最小值。',
  '【行 25】袋中有 3 个红球、2 个白球，任取 2 球，至少 1 红球的概率为 9/10。',
  '【行 26】对立事件为两球全白，概率 C₂²/C₅² = 1/10，故所求 1 − 1/10 = 9/10。',
  '【行 27】在等比数列 {aₙ} 中，a₁ = 2，公比 q = 3，则前 4 项和 S₄ = 80。',
  '【行 28】S₄ = 2(3⁴ − 1)/(3 − 1) = 2×80/2 = 80。',
  '【行 29】直线 2x − y + 3 = 0 与圆 (x − 1)² + (y + 2)² = 4 的位置关系为相交。',
  '【行 30】圆心 (1, −2) 到直线的距离 d = |2 + 2 + 3|/√5 = 7/√5 ≈ 3.13 > 2，故相离。',
  '【行 31】设集合 A = {x | −1 ≤ x ≤ 2}，B = {x | x > 0}，则 A ∩ B = (0, 2]。',
  '【行 32】若 a > b > 0，则 1/a < 1/b，且 a² > b²。',
  '【行 33】等差数列 {aₙ} 中，a₂ = 5，a₅ = 11，则公差 d = 2，a₁ = 3。',
  '【行 34】已知 f(x) 是定义在 R 上的奇函数，且 f(2) = 3，则 f(−2) = −3。',
  '【行 35】函数 h(x) = √(x + 1)/(x − 2) 的定义域为 x ≥ −1 且 x ≠ 2。',
  '【行 36】若关于 x 的方程 x² − 2mx + m + 2 = 0 有两实根，则 Δ = 4m² − 4m − 8 ≥ 0。',
  '【行 37】解得 m ≤ −1 或 m ≥ 2。',
  '【行 38】在直角坐标系中，点 P(3, 4) 到原点的距离为 √(3² + 4²) = 5。',
  '【行 39】若 log₃ a = 2，则 a = 9；若 logₐ 8 = 3，则 a = 2。',
  '【行 40】【结束标记】这一行在文本末尾，用来判断「跳到顶部」「跳到中部」「落到末尾」三种情况。',
].join('\n')

/** D-371 同款黑匣子入口（由详情页诊断组件注入 globalThis.__gkTrace；未注入时静默跳过） */
function tr(tag: string, data?: unknown): void {
  try {
    const f = (globalThis as unknown as { __gkTrace?: (tag: string, data?: unknown) => void }).__gkTrace
    if (typeof f === 'function') f(tag, data)
  } catch { /* 诊断绝不影响业务 */ }
}

export default function FocusEditPage() {
  const [text, setText] = useState(DEMO_TEXT)
  const textRef = useRef(DEMO_TEXT)
  const caret = useCaret()
  /** 只借它拿真实键盘高度（原生 onKeyboardHeightChange + reportKeyboardHeight）与给 useSymbolDock 的 kb 参数 */
  const kb = useKeyboardAvoid()

  /**
   * 与详情页完全同一套符号停靠（方案 a）：
   * - 页面不接自定义滚动容器 ⇒ `kb.scrollBy/scrollTo` 的写入没有 scroll-view 消费（无副作用，只多几次轻量 state 更新）；
   * - 也不传 `revealBox` ⇒ `ui/Textarea` 不下发 `adjust-position:false`，键盘避让交给原生（社区普通页面写法）。
   */
  const dock = useSymbolDock({
    caret,
    read: () => textRef.current,
    stage: (next) => { textRef.current = next },
    write: (next) => {
      textRef.current = next
      setText(next)
    },
    onDirty: () => { /* 实验页不落库 */ },
    stableBoxSelector: '#focus-edit-box',
    kb,
  })

  return (
    <View className="min-h-screen bg-background">
      {/* 顶部条：只在页面最上方，随原生页面滚动会滚走（专注编辑页本来就让输入区占满） */}
      <View className="flex flex-row items-center justify-between px-4" style={{ height: 48 }}>
        <Text className="text-sm font-medium text-foreground">专注编辑（实验）</Text>
        <View
          className="flex flex-row items-center justify-center px-4 rounded-lg"
          style={{ backgroundColor: BRAND, height: 32 }}
          onClick={() => { try { Taro.navigateBack() } catch { /* 忽略 */ } }}
        >
          <Text className="text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>完成</Text>
        </View>
      </View>

      <View className="px-4 pb-16">
        {/* 唯一的外层框：面板态与键盘态共用同一位置（与详情页 #question-box 同构） */}
        <View id="focus-edit-box">
          {dock.open ? (
            <DockPanelEditor
              className="border-0 ring-0 rounded-xl"
              style={{ minHeight: 160 }}
              text={dock.panelText}
              pos={dock.pos}
              subscribe={dock.subscribePanel}
              getSnapshot={dock.getPanelSnapshot}
              onSelectPos={dock.selectPanelPos}
              caretSelectorRef={dock.panelCaretSelectorRef}
              boxSelectorRef={dock.panelBoxSelectorRef}
              placeholder="在这里编辑"
            />
          ) : (
            <Textarea
              className="border-0 ring-0 rounded-xl"
              // autoHeight + minHeight（D-209：不给 Textarea 传固定 height），内容长了靠原生页面滚动
              autoHeight
              style={{ minHeight: 160 }}
              value={text}
              placeholder="在这里编辑"
              maxlength={-1}
              cursor={caret.cursor}
              focus={caret.focus}
              blurEdge={caret.blurEdge}
              nudgeSel={caret.nudgeSel}
              showConfirmBar={dock.textareaBridge.showConfirmBar}
              cursorSpacing={dock.keyboardCursorSpacing}
              // ⛔ 刻意不传 revealBox：不留自定义滚动/居中，键盘避让走原生 adjust-position
              onClick={(e) => dock.textareaBridge.onDockTap(e)}
              onTouchEnd={(e) => dock.textareaBridge.onDockTouchEnd(e)}
              onInput={(e) => {
                tr('ta.onInput', {
                  len: e.detail.value.length,
                  cur: typeof e.detail.cursor === 'number' ? e.detail.cursor : -1,
                  tail: e.detail.value.slice(-2),
                })
                setText(e.detail.value)
                textRef.current = e.detail.value
                caret.track(e.detail.cursor, e.detail.value)
                dock.textareaBridge.onDockInput(e.detail.cursor, e.detail.value)
              }}
              onBlur={(e) => {
                const c = (e.detail as { cursor?: number } | undefined)?.cursor
                tr('ta.blur', { cur: typeof c === 'number' ? c : -1 })
                setText(textRef.current)
                caret.blur(c)
                dock.textareaBridge.onDockBlur(c)
              }}
              onFocus={(e) => {
                if (!dock.textareaBridge.onDockFocus(e)) return
                // D-220：原生 bindfocus 的 detail.height 就是键盘高度（唯一同步来源）；写回 kb 供面板/固定栏用
                const h = Math.round(Number((e.detail as { height?: number } | undefined)?.height) || 0)
                tr('ta.focus', { h, known: caret.hasKnownPosition() ? 1 : 0 })
                if (h > 0) kb.reportKeyboardHeight(h)
                caret.track((e.detail as { cursor?: number } | undefined)?.cursor)
              }}
            />
          )}
        </View>

        <Text className="mt-4 block text-xs text-muted-foreground">
          实验页：只验证输入体验（点按定位 / 回车 / 删除 / 符号面板 / 切回键盘），不保存内容。验完即删。
        </Text>
      </View>

      <SymbolDockLayer dock={dock} />
    </View>
  )
}
