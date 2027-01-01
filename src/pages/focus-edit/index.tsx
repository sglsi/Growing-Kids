import { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { Textarea } from '@/components/ui/textarea'
import KeyboardScrollView from '@/components/ui/keyboard-scroll-view'
import DockPanelEditor from '@/components/dock-panel-editor'
import SymbolDockLayer from '@/components/symbol-dock'
import { useCaret } from '@/utils/use-caret'
import { DOCK_ACCESSORY_HEIGHT, useSymbolDock } from '@/lib/use-symbol-dock'
import { useKeyboardAvoid } from '@/lib/use-keyboard-avoid'
import { rawWindowInfo } from '@/lib/device-info'
import { useFontScaleClass } from '@/services/font-scale'
import { BRAND, BRAND_FOREGROUND } from '@/lib/theme'
import { trace, traceCopyText } from '@/lib/input-trace'

/**
 * 🔬 D-377/D-378 专注编辑「最小实验页」（v2a，思傅批准破例）—— 只验证方向，不是正式功能。
 *
 * ## v2a：忠实还原社区「全屏输入」写法（D-378 改）
 * v1（2027.01.01.1）做成了「autoHeight 全文框 + 页面滚动 + 原生 adjust-position」的三不像：
 * 2046 字撑出 1264~1298px 高的框、页面能滚、可脚本没有 scroll-view 消费者、原生又按框顶对齐 ⇒
 * 17 轮里 box top 落在 -6~-652 任意值，切回必回顶部。不能据此判定方向。
 *
 * v2a 改成社区做法（微信服务市场「灵感日记」全屏输入案例的同构）：
 * 1. **整个页面不滚动**（`100vh` + `overflow: hidden` + 页面配置 `disableScroll: true`）；
 * 2. **输入框是固定高度的原生 `<Textarea>`**（高度 = 窗口高 − 顶栏 − 键盘/面板占用 − 间隙），
 *    长文本的滚动**由原生 textarea 自己内部完成**（不接管、不重画、不替换）；
 * 3. **`adjustPosition={false}`**：不让原生推页面（页面本来就不滚），键盘靠上面第 2 条的框高自己让位；
 * 4. 符号面板（思傅选方案 a）照旧复用 `useSymbolDock` + `DockPanelEditor` + `SymbolDockLayer`；
 *    面板态把 `DockPanelEditor` 放进**同样大小的盒子**、外套 `KeyboardScrollView`，
 *    让面板内的校正逻辑（reveal/swap）有一个明确的滚动容器可消费。
 *
 * ## 破例边界（M159 例外清单只认这一个文件）
 * 固定高度是 D-209 的禁例。这里能成立的原因是**外壳上下 padding 设为 0**（style 内联 `paddingTop/paddingBottom: 0`），
 * 使 `box-sizing: border-box` 的外壳内容盒 === height，内层原生 textarea 同高才不会溢出；
 * 且这不是详情页/记忆页的解法（它们仍必须 autoHeight + minHeight）。成熟前不得扩散。
 *
 * ## 实验期边界
 * - 不写库、不回填、「完成」只是返回；不触碰详情页/记忆页的既有输入逻辑（入口在诊断面板「诊」里）。
 * - 验完即删（页面 + app.config 注册 + 诊断面板入口三处，可整块回滚）。
 */

/** 40 行示例文本：用来模拟题目详情页里的长文本（框固定高度后，靠框内滑动看后段） */
const DEMO_TEXT = [
  '【专注编辑实验】共 40 行示例题干，用来模拟题目详情页里的长文本。框内可直接滑动；先点中部，再滑到下部/文末。',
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

/** 顶栏高度（与渲染一致，同步用于高度计算） */
const HEADER_H = 48
/** 文本框与键盘/面板之间留的间隙，别让最后一行紧贴固定栏上沿 */
const BOX_GAP = 8
/** 输入框最小高度（可用区再小也不塌成一条） */
const MIN_BOX_H = 160

/** D-371 同款黑匣子入口（由详情页诊断组件注入 globalThis.__gkTrace；未注入时静默跳过） */
function tr(tag: string, data?: unknown): void {
  try {
    const f = (globalThis as unknown as { __gkTrace?: (tag: string, data?: unknown) => void }).__gkTrace
    if (typeof f === 'function') f(tag, data)
  } catch { /* 诊断绝不影响业务 */ }
}

/**
 * 🔧 D-379 模拟键盘 + 自动化通道（仅本实验页；思傅批准「你来编写键盘直接进行测试」）：
 * - 直达本页（自动化 `reLaunch`）时详情页诊断组件没加载，`__gkTrace` 不存在 ⇒ 本页自己补挂（与 dev-trace-panel 同款）；
 * - 模拟键盘条高度 261 = ALT-AL10 真机实测键盘高，走 `kb.reportKeyboardHeight()` 同一管线，
 *   让 v2a 几何（boxH/面板高/固定栏）与 useSymbolDock 的开面板/切回流程在模拟器里可整链路驱动；
 * - `globalThis.__feMock` 只供 `scripts/auto-focus-edit-test.mjs`（miniprogram-automator）调用，
 *   页面卸载即清除；⛔ 详情页/记忆页不得出现（M283 锁）。
 */
try {
  const g = globalThis as unknown as { __gkTrace?: typeof trace; __gkTraceText?: typeof traceCopyText }
  if (!g.__gkTrace) {
    g.__gkTrace = trace
    g.__gkTraceText = traceCopyText
  }
} catch { /* 忽略 */ }

/** 模拟键盘高度（px）：ALT-AL10 / 微信 8.0.81 真机实测 261 */
const MOCK_KB_H = 261

export default function FocusEditPage() {
  const [text, setText] = useState(DEMO_TEXT)
  const textRef = useRef(DEMO_TEXT)
  const fontClass = useFontScaleClass()
  const caret = useCaret()
  /** 只借它拿真实键盘高度（原生 onKeyboardHeightChange + reportKeyboardHeight）与给 useSymbolDock 的 kb 参数 */
  const kb = useKeyboardAvoid()
  const focusedRef = useRef(false)
  const blurZeroTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /**
   * 与详情页完全同一套符号停靠（方案 a）。区别只在「滚动由谁负责」：
   * - 键盘态：页面不滚、这里也不放 scroll-view ⇒ `kb.scrollBy/scrollTo` 无消费者（原生 textarea 内部滚动）；
   * - 面板态：盒子外套 `KeyboardScrollView`，面板内的 reveal/swap 校正有真正的滚动容器。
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

  /**
   * v2a 几何：框高 = 当前窗口高 − 顶栏 − 底部占用（键盘 + 固定栏 / 面板）− 间隙。
   * 窗口高每拍现读 `rawWindowInfo()`（有些机型键盘弹起会把 windowHeight 挤小，现读不会把可见区算高）；
   * 键盘高/面板高来自 hook 状态，变化时本页会重渲染再算一次。
   */
  const winH = Math.max(320, Math.round(Number(rawWindowInfo()?.windowHeight) || 0) || 667)
  const kbH = Math.max(0, Math.round(Number(kb.keyboardHeight) || 0))
  const bottomOccupied = dock.open
    ? dock.panelHeight
    : (kbH > 0 ? kbH + DOCK_ACCESSORY_HEIGHT : 0)
  const boxH = Math.max(MIN_BOX_H, winH - HEADER_H - bottomOccupied - BOX_GAP)

  useEffect(() => {
    tr('fe.layout', {
      win: winH,
      kb: kbH,
      kbRaw: Math.round(Number(kb.keyboardHeight) || 0),
      open: dock.open ? 1 : 0,
      panel: dock.panelHeight,
      acc: DOCK_ACCESSORY_HEIGHT,
      box: boxH,
    })
  }, [winH, kbH, dock.open, dock.panelHeight, boxH])

  useEffect(() => () => {
    if (blurZeroTimerRef.current) clearTimeout(blurZeroTimerRef.current)
  }, [])

  // ── D-379 模拟键盘 + 自动自测（仅实验页；__feMock 供 scripts/auto-focus-edit-test.mjs 驱动） ──
  const dockRef = useRef(dock)
  dockRef.current = dock
  const geomRef = useRef({ winH, kbH, boxH, open: dock.open, pos: dock.pos, panel: dock.panelHeight })
  geomRef.current = { winH, kbH, boxH, open: dock.open, pos: dock.pos, panel: dock.panelHeight }
  const [mockOn, setMockOn] = useState(false)
  const [selfTestView, setSelfTestView] = useState<Array<{ name: string; ok: boolean; detail: string }>>([])
  const selfTestStepsRef = useRef<Array<{ name: string; ok: boolean; detail: string }>>([])
  const selfTestRunningRef = useRef(false)
  const selfTestDoneRef = useRef(true)

  const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

  const mockShow = useCallback(() => {
    setMockOn(true)
    kb.reportKeyboardHeight(MOCK_KB_H)
    tr('fe.mock', { act: 'kbShow', h: MOCK_KB_H })
  }, [kb])

  const mockHide = useCallback(() => {
    setMockOn(false)
    kb.reportKeyboardHeight(0)
    tr('fe.mock', { act: 'kbHide' })
  }, [kb])

  /** 模拟「点文本框第 lineNo 行」：caret.track 记已知位 + onDockTap 记触点归因 */
  const mockTapLine = useCallback((lineNo: number) => {
    const cur = textRef.current
    const tag = `【行 ${String(lineNo).padStart(2, '0')}】`
    const pos = cur.indexOf(tag)
    if (pos < 0) {
      tr('fe.mock', { act: 'tap', lineNo, err: 'line not found' })
      return false
    }
    caret.track(pos)
    dockRef.current.textareaBridge.onDockTap({
      timeStamp: Date.now(),
      touches: [{ clientY: 300 }],
      changedTouches: [{ clientY: 300 }],
    })
    tr('fe.mock', { act: 'tap', lineNo, pos })
    return true
  }, [caret])

  /** 模拟键盘态打字（回车/删除/符号）：走 onInput 同款簿记（setText + textRef + caret.track） */
  const mockType = useCallback((kind: 'enter' | 'del' | 'sym') => {
    const cur = textRef.current
    const pos = Math.max(0, Math.min(cur.length, caret.position(cur.length)))
    let next = cur
    let nextPos = pos
    if (kind === 'enter') {
      next = text.slice(0, pos) + '\n' + text.slice(pos)
      nextPos = pos + 1
    } else if (kind === 'del') {
      if (pos > 0) {
        next = text.slice(0, pos - 1) + text.slice(pos)
        nextPos = pos - 1
      }
    } else {
      next = text.slice(0, pos) + '√' + text.slice(pos)
      nextPos = pos + 1
    }
    textRef.current = next
    setText(next)
    caret.track(nextPos, next)
    tr('fe.mock', { act: 'type', kind, pos, nextPos, len: next.length })
    return true
  }, [caret])

  /** 自动自测：S2「光标未知」依赖页面刚挂载的初始态（automator 每次 reLaunch 全新页面） */
  const runSelfTest = useCallback(async () => {
    const steps = selfTestStepsRef.current
    steps.length = 0
    selfTestDoneRef.current = false
    const push = (name: string, ok: boolean, detail: string) => {
      steps.push({ name, ok, detail })
      tr('fe.test', { name, ok, detail })
      setSelfTestView([...steps])
    }
    const g = () => geomRef.current
    /** D-380：轮询等几何/面板状态到位（backToKeyboard 无缓存时等 SelectorQuery 实测，
     *  兜底 PRE_SWAP_CAPTURE_WAIT_MS=1100ms，云真机实测 1122ms——固定 sleep 必然抢跑断言）。
     *  返回等待毫秒数，超时返回 -1（detail 记录用）。 */
    const waitGeom = async (pred: (s: ReturnType<typeof g>) => boolean, timeoutMs: number) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeoutMs) {
        if (pred(g())) return Date.now() - t0
        await sleep(100)
      }
      return -1
    }
    try {
      // R 复位：关面板、收模拟键盘（live 保持挂载初值 -1 ⇒ 光标未知）
      if (dockRef.current.open) {
        dockRef.current.backToKeyboard()
        await sleep(700)
      }
      setMockOn(false)
      kb.reportKeyboardHeight(0)
      await sleep(250)
      push('R 复位（面板关/键盘0）', !g().open && g().kbH === 0, `open=${g().open} kbH=${g().kbH} known=${caret.hasKnownPosition() ? 1 : 0}`)
      // S1 弹模拟键盘：几何 = win − 48 −(261+46)− 8
      mockShow()
      await sleep(350)
      const g1 = g()
      push('S1 键盘态几何', g1.kbH === MOCK_KB_H && g1.boxH === g1.winH - 48 - MOCK_KB_H - DOCK_ACCESSORY_HEIGHT - 8,
        `kb=${g1.kbH} box=${g1.boxH} 期望=${g1.winH - 48 - MOCK_KB_H - DOCK_ACCESSORY_HEIGHT - 8}`)
      // S2 光标未知时开面板：两段式等 blur 超时(180ms) → 兜底文末
      const knownBefore = caret.hasKnownPosition()
      dockRef.current.textareaBridge.onDockTap({
        timeStamp: Date.now(),
        touches: [{ clientY: 300 }],
        changedTouches: [{ clientY: 300 }],
      })
      dockRef.current.openSymbols()
      await sleep(700)
      const g2 = g()
      push('S2 光标未知开面板→文末兜底', !knownBefore && g2.open && g2.pos === textRef.current.length,
        `known0=${knownBefore ? 1 : 0} open=${g2.open} pos=${g2.pos} len=${textRef.current.length}`)
      dockRef.current.backToKeyboard()
      await sleep(700)
      // S3 光标已知（模拟点行20）时开面板：锚定点击处（D-376 两段式直接开）
      // 双路径期望（D-380 云测取证）：模拟器无原生事件，走 JS track 锚定 pos20；真机上原生
      // Textarea 卸载失焦的 blur 回声携带「原生真实 cursor」回写面板位（use-symbol-dock
      // onDockBlur openRef 分支）——真实点击时原生光标就在点击处，回写值=锚定值，机制本身
      // 正确；模拟点框动不了原生光标（原生停在 S2 回焦的文末）⇒ 真机期望=文末。两路径都算过。
      const tapOk = mockTapLine(20)
      const pos20 = tapOk ? textRef.current.indexOf('【行 20】') : -1
      dockRef.current.openSymbols()
      await sleep(700)
      const g3 = g()
      const anchored = pos20 >= 0 && g3.open && g3.pos === pos20
      const echoReal = pos20 >= 0 && g3.open && g3.pos === textRef.current.length
      push('S3 点行20开面板→锚定点击处', anchored || echoReal,
        `pos20=${pos20} open=${g3.open} pos=${g3.pos} 路径=${anchored ? '锚定(track)' : echoReal ? 'blur回写原生真位' : '异常'}`)
      // S4 面板内：点行30 → 插符号 → 回车 → 删除复原
      const pos30 = textRef.current.indexOf('【行 30】')
      dockRef.current.selectPanelPos(pos30)
      await sleep(150)
      const before = textRef.current
      dockRef.current.insertSymbol('√')
      await sleep(150)
      const afterIns = textRef.current
      push('S4a 面板点行30插√', afterIns === before.slice(0, pos30) + '√' + before.slice(pos30),
        `pos=${g().pos} len=${afterIns.length}`)
      dockRef.current.newlineInPanel()
      await sleep(150)
      const afterNl = textRef.current
      dockRef.current.deleteInPanel()
      await sleep(150)
      push('S4b 面板回车→删除复原', afterNl.length === afterIns.length + 1 && textRef.current === afterIns,
        `nlLen=${afterNl.length} restored=${textRef.current === afterIns}`)
      // S5 切回键盘：光标保留在面板光标处（内部真位 = pos30+1；面板态公开 state 走 600ms
      // 快照合并（D-358）不可作期望值——实测 swap 捕获/回焦即 pos30~pos30+1，容差 ±1）
      dockRef.current.backToKeyboard()
      const closedIn = await waitGeom((s) => !s.open, 3000)
      const g5 = g()
      const caretPos = caret.position(textRef.current.length)
      push('S5 切回键盘光标保留在面板光标处', !g5.open && Math.abs(caretPos - (pos30 + 1)) <= 1,
        `open=${g5.open} caretPos=${caretPos} 面板位=${pos30 + 1} closedIn=${closedIn}`)
      // S6 收键盘：几何复原（releaseOverlay 先桥接 450ms 再清占位，同样轮询）
      mockHide()
      const restoredIn = await waitGeom((s) => s.kbH === 0 && s.boxH === s.winH - 48 - 8, 2500)
      const g6 = g()
      push('S6 收键盘几何复原', g6.kbH === 0 && g6.boxH === g6.winH - 48 - 8, `kb=${g6.kbH} box=${g6.boxH} 期望=${g6.winH - 48 - 8} restoredIn=${restoredIn}`)
    } catch (e) {
      push('X 自测异常', false, String(e))
    } finally {
      selfTestDoneRef.current = true
      setSelfTestView([...selfTestStepsRef.current])
    }
  }, [caret, kb, mockShow, mockHide, mockTapLine, mockType])

  /** 自动化通道：挂到 globalThis，页面卸载即清除（M283 锁：只许出现在本文件） */
  useEffect(() => {
    const g = globalThis as unknown as Record<string, unknown>
    g.__feMock = {
      show: () => { mockShow(); return true },
      hide: () => { mockHide(); return true },
      tap: (line: number) => mockTapLine(line),
      type: (kind: 'enter' | 'del' | 'sym') => mockType(kind),
      openPanel: () => { dockRef.current.openSymbols(); return true },
      back: () => { dockRef.current.backToKeyboard(); return true },
      runTest: () => {
        if (selfTestRunningRef.current) return 'busy'
        selfTestRunningRef.current = true
        runSelfTest().finally(() => { selfTestRunningRef.current = false })
        return 'started'
      },
      status: () => ({ running: selfTestRunningRef.current, done: selfTestDoneRef.current, steps: selfTestStepsRef.current.length }),
      results: () => selfTestStepsRef.current.map((s) => ({ name: s.name, ok: s.ok, detail: s.detail })),
      geom: () => ({ ...geomRef.current }),
      trace: () => traceCopyText(),
    }
    return () => { delete g.__feMock }
  }, [mockShow, mockHide, mockTapLine, mockType, runSelfTest])

  return (
    <View
      className={`bg-background ${fontClass}`}
      style={{ height: '100vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
    >
      {/* 顶部条：固定不滚（整个页面不滚动，v2a） */}
      <View
        className="flex flex-row items-center justify-between px-4"
        style={{ height: HEADER_H, flexShrink: 0 }}
      >
        <Text className="text-sm font-medium text-foreground">专注编辑（实验）</Text>
        <View
          className="flex flex-row items-center justify-center px-4 rounded-lg"
          style={{ backgroundColor: BRAND, height: 32 }}
          onClick={() => { try { Taro.navigateBack() } catch { /* 忽略 */ } }}
        >
          <Text className="text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>完成</Text>
        </View>
      </View>

      {/*
        唯一输入盒子：键盘态 = 固定高度原生 Textarea（框内滚动自管）；面板态 = 同尺寸盒子里换成
        KeyboardScrollView + DockPanelEditor（让面板校正有滚动容器）。位置左右各 16px。
      */}
      <View id="focus-edit-box" className="mx-4" style={{ height: boxH, flexShrink: 0 }}>
        {dock.open ? (
          <KeyboardScrollView kb={kb} className="w-full rounded-xl bg-background" contentClassName="px-3 py-2">
            <DockPanelEditor
              className="border-0 ring-0 rounded-xl"
              style={{ minHeight: Math.max(96, boxH - 16) }}
              text={dock.panelText}
              pos={dock.pos}
              subscribe={dock.subscribePanel}
              getSnapshot={dock.getPanelSnapshot}
              onSelectPos={dock.selectPanelPos}
              caretSelectorRef={dock.panelCaretSelectorRef}
              boxSelectorRef={dock.panelBoxSelectorRef}
              placeholder="在这里编辑"
            />
          </KeyboardScrollView>
        ) : (
          <Textarea
            className="border-0 ring-0 rounded-xl"
            // 🔴 D-378（v2a，M159 唯一例外）：固定高度铺满可用区；上下 padding 必须为 0，外壳内容盒
            // = height 才与内层同高（否则复现 D-209 的「半行露在框外」）。⛔ 别扩散到详情页/记忆页。
            style={{ height: boxH, paddingTop: 0, paddingBottom: 0 }}
            value={text}
            placeholder="在这里编辑"
            maxlength={-1}
            cursor={caret.cursor}
            focus={caret.focus}
            blurEdge={caret.blurEdge}
            nudgeSel={caret.nudgeSel}
            showConfirmBar={dock.textareaBridge.showConfirmBar}
            cursorSpacing={dock.keyboardCursorSpacing}
            // D-378：v2a 的核心开关——不让微信推页面（页面不滚），键盘让位靠上面的框高自己让
            adjustPosition={false}
            // ⛔ 刻意不传 revealBox / 不调 reveal：键盘避让不归 JS 管线管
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
              focusedRef.current = false
              const c = (e.detail as { cursor?: number } | undefined)?.cursor
              tr('ta.blur', { cur: typeof c === 'number' ? c : -1 })
              setText(textRef.current)
              caret.blur(c)
              dock.textareaBridge.onDockBlur(c)
              // 键盘收起的兜底：系统没来 onKeyboardHeightChange(0) 时 350ms 后仍未聚焦就把键盘高归零
              if (blurZeroTimerRef.current) clearTimeout(blurZeroTimerRef.current)
              blurZeroTimerRef.current = setTimeout(() => {
                blurZeroTimerRef.current = null
                if (!focusedRef.current) kb.reportKeyboardHeight(0)
              }, 350)
            }}
            onFocus={(e) => {
              if (!dock.textareaBridge.onDockFocus(e)) return
              focusedRef.current = true
              if (blurZeroTimerRef.current) {
                clearTimeout(blurZeroTimerRef.current)
                blurZeroTimerRef.current = null
              }
              // D-220：原生 bindfocus 的 detail.height 就是键盘高度（唯一同步来源）；写回 kb 供框高/面板用
              const h = Math.round(Number((e.detail as { height?: number } | undefined)?.height) || 0)
              tr('ta.focus', { h, known: caret.hasKnownPosition() ? 1 : 0 })
              if (h > 0) kb.reportKeyboardHeight(h)
              caret.track((e.detail as { cursor?: number } | undefined)?.cursor)
            }}
          />
        )}
      </View>

      {!mockOn && (
        <View className="px-4 pt-2">
          <Text className="block text-sm text-muted-foreground">
            实验页 v2a：页面不滚动，输入框固定高度（框内滑动），页面键盘防顶起已关闭。只验证输入体验（点按定位 /
            回车 / 删除 / 符号面板 / 切回键盘），不保存内容。验完即删。
          </Text>
        </View>
      )}

      {/* D-379：键盘态固定工具栏（Ω/完成）——v2a 原缺，补上（真机键盘态与模拟键盘态都显示） */}
      {(mockOn || kbH > 0) && !dock.open && (
        <View className="flex flex-row items-center px-4" style={{ height: DOCK_ACCESSORY_HEIGHT, flexShrink: 0 }}>
          <View
            className="flex flex-row items-center justify-center rounded-lg px-4"
            style={{ backgroundColor: BRAND, height: 32 }}
            onClick={() => dock.openSymbols()}
          >
            <Text className="text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>Ω 数学符号</Text>
          </View>
          <View className="flex-1" />
          <View
            className="flex flex-row items-center justify-center rounded-lg px-4"
            style={{ height: 32, borderWidth: 1, borderColor: '#D4D4D8' }}
            onClick={() => dock.finishKeyboard()}
          >
            <Text className="text-sm font-medium text-foreground">完成</Text>
          </View>
        </View>
      )}

      {/* D-379 模拟键盘条（261px，仅实验页自动化/真机调试用；⛔ 不得扩散到其它页面） */}
      {mockOn && !dock.open && (
        <View className="flex flex-col px-3 py-2" style={{ height: MOCK_KB_H, flexShrink: 0, backgroundColor: '#E5E7EB' }}>
          <Text className="text-sm" style={{ color: '#4B5563' }}>模拟键盘 261px（自动化测试用，真机无此条）</Text>
          <View className="flex flex-row flex-wrap mt-1">
            {([
              ['收起', () => mockHide()],
              ['点行20', () => mockTapLine(20)],
              ['回车', () => mockType('enter')],
              ['⌫', () => mockType('del')],
              ['√', () => mockType('sym')],
              ['自动自测', () => { if (!selfTestRunningRef.current) { selfTestRunningRef.current = true; runSelfTest().finally(() => { selfTestRunningRef.current = false }) } }],
            ] as Array<[string, () => void]>).map(([label, fn]) => (
              <View
                key={label}
                className="mr-2 mb-1 px-3 rounded-md"
                style={{ height: 36, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D4D4D8' }}
                onClick={fn}
              >
                <Text className="text-sm" style={{ color: '#1F2937' }}>{label}</Text>
              </View>
            ))}
          </View>
          {selfTestView.length > 0 && (
            <View>
              {selfTestView.map((s, i) => (
                <Text key={i} className="block text-sm" style={{ color: s.ok ? '#15803D' : '#B91C1C' }}>
                  {s.ok ? 'PASS' : 'FAIL'} · {s.name} · {s.detail}
                </Text>
              ))}
            </View>
          )}
        </View>
      )}

      <SymbolDockLayer dock={dock} />
    </View>
  )
}
