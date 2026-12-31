// 模块 276：D-370（思傅 2026-12-30 对开发版 2026.12.30.9 的复测反馈）
//
// 思傅原话：
//   「回车的故障依旧；由数学符号 →「⌨ 系统键盘」，有时能回到光标所在处上方，有时直接回到文本框最开头位置，
//     中间还有一次现象是屏幕一直不停地上下来回跳个不止，直到手动萌动屏幕后才消失」
//
// 本模块钉死三项修法（以及它们对应的源码红线，配负样本脚本证明退回旧写法必红）：
//   A. 受控 `scrollTop` 是纯程序命令通道（use-keyboard-avoid）：
//      模拟器实测（d370-probe4 包 page.setData）Taro 4.1.9 只按变化路径下发、普通 setState 不含 scroll-top 路径；
//      旧 D-362/D-369 让 onScroll 把真实位置回写 state，反而把每一次平台自动滚变成滞后 1~2 帧的 scroll-top
//      指令与原生拉扯 ⇒ D-370 起 onScroll 只写 ref（0 次 setState、0 定时器、0 条 scroll-top 指令）。
//   B. 切回系统键盘后的光标归位只写一次（use-symbol-dock）：
//      旧 D-365~D-366 五拍（520/780/1040/1320/1640ms）force 强推最多 3 次 ⇒ 异步矩形叠加/反向 = 屏幕来回跳，
//      新挂载 autoHeight 框没长开时等比换算极小 ⇒ 巨额负位移被钳到 0 = 回到文本框最开头。
//      D-370 改为：就绪复查（框高 ≥ 面板框高 × 0.4 才量）/ 只量一次 / 最多写一次 / 写完收工 / 位移过大不写 / 2.5s 封顶。
//   C. 底部占位延迟释放（use-symbol-dock）：
//      切回后 450ms 无条件 reportBottomOverlay(0) 若键盘高尚未回报 ⇒ bottomPadding 从 max(base+panelH, winH)
//      骤降回 basePadding ⇒ 内容高度少近一屏 ⇒ 原生 scrollTop 被钳 ⇒ 视口跳回文本框上方/最开头。
//      D-370 改为等 keyboardHeight > 0 或已失焦才归零，每 250ms 复查、最多 6 次兜底；真失焦（blurHide 回调）也释放残留占位。
//
// ⛔ 不许请回：onScroll 回写 state / syncScrollState / scrollSyncTimerRef、键盘侧五拍 / runBeat / MAX_WRITES、
//   无条件 reportBottomOverlay(0)、holdScroll、estimateCaretLine、回车回拽守卫。
// ⛔ 红线保持：`ui/textarea.tsx` 零改动、不估算光标行、切换校正不折算字符索引。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
}
function bare(rel) {
  return read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}
function loadTs(code, mocks, isTsx = false) {
  const js = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      ...(isTsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
    },
  }).outputText
  const mod = { exports: {} }
  new Function('exports', 'require', 'module', js)(mod.exports, (id) => {
    if (id in mocks) return mocks[id]
    throw new Error('未 mock 的依赖: ' + id)
  }, mod)
  return mod.exports
}

/** 假 React 运行时（顺序槽位 + 依赖比较 + effect cleanup + 定时器世界），额外暴露定时器计数 */
function createRuntime(renderFn) {
  let now = 80000
  const timers = []
  let timerSeq = 1
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const origNow = Date.now
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = timerSeq++
    timers.push({ id, at: now + Number(ms || 0), fn })
    return id
  }
  globalThis.clearTimeout = (id) => {
    const i = timers.findIndex((t) => t.id === id)
    if (i >= 0) timers.splice(i, 1)
  }
  Date.now = () => now

  const slots = []
  const cleanups = new Map()
  let cursorIdx = 0
  let dirty = false
  let pendingEffects = []
  let output = null
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
  const reactShim = {
    useState(init) {
      const i = cursorIdx++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
      const set = (v) => {
        const next = typeof v === 'function' ? v(slots[i]) : v
        if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true }
      }
      return [slots[i], set]
    },
    useRef(init) {
      const i = cursorIdx++
      if (!(i in slots)) slots[i] = { current: init }
      return slots[i]
    },
    useMemo(fn, deps) {
      const i = cursorIdx++
      const prev = slots[i]
      if (prev && sameDeps(prev.deps, deps)) return prev.value
      const value = fn()
      slots[i] = { deps: [...deps], value }
      return value
    },
    useCallback(fn, deps) { return reactShim.useMemo(() => fn, deps) },
    useEffect(fn, deps) {
      const i = cursorIdx++
      const prev = slots[i]
      if (prev && sameDeps(prev.deps, deps)) return
      slots[i] = { deps: [...deps] }
      pendingEffects.push({ i, fn })
    },
    useSyncExternalStore(_sub, getSnap) {
      reactShim.useEffect(() => {}, [_sub, getSnap])
      return getSnap()
    },
  }

  const flush = () => {
    let guard = 0
    do {
      dirty = false
      cursorIdx = 0
      pendingEffects = []
      output = renderFn(reactShim)
      const jobs = pendingEffects
      pendingEffects = []
      for (const job of jobs) {
        if (cleanups.has(job.i)) { try { cleanups.get(job.i)() } catch { /* ignore */ } cleanups.delete(job.i) }
        const c = job.fn()
        if (typeof c === 'function') cleanups.set(job.i, c)
      }
      guard++
    } while (dirty && guard < 40)
  }

  return {
    mount() { try { flush() } catch (err) { this.cleanup(); throw err } },
    rerender() { flush() },
    get: () => output,
    /** 当前世界内未执行的定时器数量（用于断言「不留悬空定时器」） */
    timerCount: () => timers.length,
    advance(ms) {
      const end = now + ms
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
        if (!due) break
        now = due.at
        timers.splice(timers.indexOf(due), 1)
        due.fn()
        flush()
      }
      now = end
      flush()
    },
    cleanup() {
      for (const fn of cleanups.values()) { try { fn() } catch { /* ignore */ } }
      cleanups.clear()
      timers.length = 0
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      Date.now = origNow
    },
  }
}

const ACC_BAR = '.gk-dock-accessory-bar'
const PANEL_LAYER = '.gk-dock-panel-layer'

/* ==========================================================================================
 * 世界一：useCaret + useKeyboardAvoid + useSymbolDock（键盘/符号面板全链路）
 * ======================================================================================== */

function createWorld() {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: '第一行已知条件与求解目标说明文字，包含若干希腊字母 αβγ 与符号 ≥×√。\n第二行推导过程与更多公式内容，继续补充使文本足够长以便中段定位与折行测试使用，再加长一些确保覆盖。\n第三行结尾部分用来构造多行光标偏移场景。',
    winH: 800,
    nativePos: 200,
    rectShiftY: 0,
    barTop: 454,
    nativeBox: null,
    scrollByCalls: [],
    scrollByArgs: [],
    scrollToCalls: [],
    scrollTopHistory: [],
    focusAtCalls: [],
    overlayCalls: [],
    resolveRect: null,
    kb: null,
    q: null,
  }

  const taroMock = {
    hideKeyboard: () => {},
    nextTick: (cb) => { if (typeof cb === 'function') cb() },
    pageScrollTo: () => {},
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: state.winH }),
    getWindowInfo: () => ({ windowHeight: state.winH }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      const ops = []
      const q = {
        select: (sel) => ({
          boundingClientRect: (cb) => { ops.push({ sel, cb }); return { boundingClientRect() { return this } } },
        }),
        exec: (cb) => {
          const out = ops.map((op) => {
            const raw = state.resolveRect ? state.resolveRect(op.sel) : null
            // fixed 遮挡层 top 是视口坐标，绝不随 scroll-view 内部 scrollTop（rectShiftY）平移
            const isFixedLayer = op.sel === ACC_BAR || op.sel === PANEL_LAYER
            const r = raw
              ? (isFixedLayer ? { ...raw } : { ...raw, top: raw.top + state.rectShiftY, bottom: (raw.bottom ?? raw.top) + state.rectShiftY })
              : null
            if (typeof op.cb === 'function') op.cb(r ? { ...r } : null)
            return r ? { ...r } : null
          })
          if (typeof cb === 'function') cb(out)
          return out
        },
      }
      return q
    },
  }

  let rt = null
  rt = createRuntime((React) => {
    const uc = loadTs(read('src/utils/use-caret.ts'), {
      react: React,
      '@tarojs/taro': { __esModule: true, default: taroMock },
      './caret-decision': cd,
    })
    const kbMod = loadTs(read('src/lib/use-keyboard-avoid.ts'), {
      react: React,
      '@tarojs/taro': { __esModule: true, default: taroMock },
      './scroll-reveal': sr,
    })
    const dockMod = loadTs(read('src/lib/use-symbol-dock.ts'), {
      react: React,
      '@tarojs/taro': { __esModule: true, default: taroMock },
      './use-keyboard-avoid': kbMod,
      './scroll-reveal': sr,
      '@/utils/use-caret': { supportsNudgeKeys: uc.supportsNudgeKeys, keyboardOpRefocusDelayMs: uc.keyboardOpRefocusDelayMs },
      '@/utils/symbol-dock-core': core,
    })
    const kb = kbMod.useKeyboardAvoid()
    if (state.scrollTopHistory[state.scrollTopHistory.length - 1] !== kb.scrollTop) state.scrollTopHistory.push(kb.scrollTop)
    const rawCaret = uc.useCaret()
    const qCaret = {
      ...rawCaret,
      focusAt: (target, text) => {
        state.focusAtCalls.push({ target, at: Date.now() })
        return rawCaret.focusAt(target, text)
      },
    }
    const kbBridge = {
      get keyboardHeight() { return kb.keyboardHeight },
      reportBottomOverlay: (h) => { state.overlayCalls.push(h); kb.reportBottomOverlay(h) },
      reportKeyboardHeight: (h) => kb.reportKeyboardHeight(h),
      cancelReveal: () => kb.cancelReveal(),
      markUserTouch: () => kb.markUserTouch(),
      getUserTouchAt: () => kb.getUserTouchAt(),
      getScrollTop: () => kb.getScrollTop(),
      getNativeScrollTop: () => kb.getNativeScrollTop(),
      getPreBurstScrollTop: () => kb.getPreBurstScrollTop(),
      scrollTo: (top) => {
        state.scrollToCalls.push(top)
        kb.scrollTo(top)
      },
      scrollBy: (dy, sbOpts) => {
        const before = kb.getScrollTop()
        kb.scrollBy(dy, sbOpts)
        const after = kb.getScrollTop()
        state.scrollByArgs.push({ dy, force: !!(sbOpts && sbOpts.force) })
        if (after !== before) {
          state.scrollByCalls.push(after - before)
          state.nativePos += after - before
          state.rectShiftY -= (after - before)
          kb.onScroll({ detail: { scrollTop: state.nativePos } })
          rt.rerender()
        }
      },
    }
    const q = dockMod.useSymbolDock({
      caret: qCaret,
      read: () => state.text,
      write: (next) => { state.text = next },
      stage: (next) => { state.text = next },
      onDirty: () => {},
      kb: kbBridge,
      stableBoxSelector: '#stable-question-box',
    })
    state.kb = kb
    state.q = q
    state.dockExports = dockMod
    return { kb, q }
  })
  rt.mount()

  return {
    rt,
    state,
    get: () => rt.get(),
    timerCount: () => rt.timerCount(),
    isOpen: () => rt.get().q.open,
    advance: (ms) => rt.advance(ms),
    emitKeyboard(h, winH) {
      if (typeof winH === 'number') state.winH = winH
      kbListeners.forEach((cb) => cb({ height: h }))
      rt.rerender()
    },
    platformScroll(top) {
      state.rectShiftY -= (top - state.nativePos)
      state.nativePos = top
      rt.get().kb.onScroll({ detail: { scrollTop: top } })
      rt.rerender()
    },
    cleanup: () => rt.cleanup(),
  }
}

/**
 * 把面板打开到「快照已测、可切回」的状态，并把命令位与统计清零（面板侧自己的校正在此之前已跑完）。
 * resolveRect 闭包每次现读 state.nativeBox / state.barTop，测试中途改 nativeBox 即可模拟平台/原生再拽屏。
 */
function openPanelReady(w, cfg, opts = {}) {
  const { caretSel, panelBox, nativeSel, caretTop, panelTop, panelHeight } = cfg
  w.get().q.revealBoxReveal(nativeSel)
  w.advance(1500)
  /** emitKb=null ⇒ 全程不回报键盘高（kb.keyboardHeight 与 lastKbHRef 均保持 0） */
  const emitKb = opts.emitKb === undefined ? 300 : opts.emitKb
  if (emitKb !== null) w.emitKeyboard(emitKb)
  w.get().q.openSymbols()
  w.state.resolveRect = (sel) => {
    if (sel === caretSel) return { top: caretTop, bottom: caretTop + 24, height: 24, width: 14 }
    if (sel === panelBox) return { top: panelTop, bottom: panelTop + panelHeight, height: panelHeight, width: 320 }
    if (sel === ACC_BAR) return { top: w.state.barTop, bottom: w.state.barTop + 46, height: 46, width: 360 }
    if (sel === nativeSel) return w.state.nativeBox
    return null
  }
  w.get().q.panelCaretSelectorRef.current = caretSel
  w.get().q.panelBoxSelectorRef.current = panelBox
  w.advance(1000)
  // 清掉面板侧校正留下的命令位与统计，键盘侧断言只看切回之后
  w.get().kb.scrollTo(0)
  w.advance(60)
  w.state.rectShiftY = 0
  w.state.nativePos = 0
  w.state.scrollByCalls.length = 0
  w.state.scrollByArgs.length = 0
  w.state.scrollTopHistory.length = 0
}

const m = new Module('M276', 'D-370 受控 scrollTop 纯命令通道 + 切回系统键盘单次校正与底部占位延迟释放')

/* ==========================================================================================
 * A 组：useKeyboardAvoid 真跑 —— onScroll 纯 ref，命令通道只由 scrollTo/scrollBy/reveal 写
 * ======================================================================================== */

m.test('A1 D-370 onScroll 纯 ref：无触点平台自动滚 / 有触点用户滑动 / 连续爆发均 0 次 setState、0 个新定时器、0 条 scroll-top 指令', (c) => {
  const w = createWorld()
  try {
    w.platformScroll(200)
    w.advance(500)
    const t0 = w.timerCount()
    const h0 = w.state.scrollTopHistory.length
    const cmd0 = w.get().kb.scrollTop

    // 1) 无触点平台自动滚（安卓回车/删除后微信容器自己滚）
    w.state.kb.onScroll({ detail: { scrollTop: 260 } })
    c.eq(w.timerCount(), t0, '平台自动滚的 onScroll 不排任何定时器（旧实现会排 SCROLL_STATE_SYNC_MS=80ms 回写）')
    w.advance(400)
    c.eq(w.get().kb.scrollTop, cmd0, `受控 scrollTop 命令值不变（仍 ${cmd0}）`)
    c.eq(w.get().kb.getScrollTop(), 260, '真实位置 ref 跟随 260')
    c.eq(w.get().kb.getNativeScrollTop(), 260, 'nativeTopRef 跟随 260')
    c.eq(w.state.scrollTopHistory.length, h0, '0 次 state 变更（无受控值回写 ⇒ 不产出滞后 scroll-top 指令）')

    // 2) 有触点的用户滑动
    w.state.kb.markUserTouch()
    w.state.kb.onScroll({ detail: { scrollTop: 300 } })
    c.eq(w.timerCount(), t0, '带触点用户滑动的 onScroll 同样 0 定时器')
    w.advance(500)
    c.eq(w.get().kb.scrollTop, cmd0, '用户滑动不改写命令值（旧 D-362 会 80ms 防抖回写）')
    c.eq(w.state.scrollTopHistory.length, h0, '仍 0 次 state 变更')
    c.ok(w.get().kb.getUserTouchAt() > 0, 'D-363 触摸归因保留（只影响非 force scrollBy 让路与 reveal）')

    // 3) 连发 3 帧爆发
    w.state.kb.onScroll({ detail: { scrollTop: 320 } })
    w.state.kb.onScroll({ detail: { scrollTop: 340 } })
    w.state.kb.onScroll({ detail: { scrollTop: 360 } })
    c.eq(w.timerCount(), t0, '连续 onScroll 不排定时器')
    w.advance(400)
    c.eq(w.get().kb.scrollTop, cmd0, '连续平台自动滚期间命令值仍不变')
    c.eq(w.get().kb.getNativeScrollTop(), 360, '最后真实位置 360')
    c.eq(w.state.scrollTopHistory.length, h0, '最终仍 0 次 state 变更')
  } finally {
    w.cleanup()
  }
})

m.test('A2 D-370 受控 scrollTop 纯命令通道：scrollBy 以真实 ref 为基准、回声不改写、同值微推两帧、非 force 让路 / force 穿透', (c) => {
  const w = createWorld()
  try {
    // 用户滑动先把真实位置挪到 120（命令值仍 0）
    w.state.kb.markUserTouch()
    w.platformScroll(120)
    w.advance(500)
    c.eq(w.get().kb.scrollTop, 0, '前置：用户滑到 120 后命令值仍 0')
    // 非 force scrollBy：让路窗已过（500ms），以真实 ref 120 为基准
    w.get().kb.scrollBy(50)
    w.advance(60)
    c.eq(w.get().kb.scrollTop, 170, 'scrollBy 以真实 ref 120 为基准 +50 = 170（⛔ 不叠加陈旧命令值 0）')
    // 程序滚动后的 onScroll 回声不改写命令值
    w.state.kb.onScroll({ detail: { scrollTop: 60 } })
    w.advance(420)
    c.eq(w.get().kb.scrollTop, 170, 'onScroll 回声不改写命令值（仍 170；旧 D-369 会当场写成 60）')
    c.eq(w.get().kb.getNativeScrollTop(), 60, 'getNativeScrollTop 如实回报 60')
    c.eq(w.get().kb.getScrollTop(), 60, 'getScrollTop 跟随真实位置 60')

    // 同值 scrollTo：两帧微推保证原生必收 scroll-top
    w.advance(400)
    w.state.scrollTopHistory.length = 0
    w.get().kb.scrollTo(170)
    w.advance(10)
    c.eq(w.get().kb.scrollTop, 169, '同值 scrollTo 先下发 169（差 1px 微推破 React bailout）')
    w.advance(40)
    c.eq(w.get().kb.scrollTop, 170, '36ms 后落回精确目标 170')
    c.eq(w.state.scrollTopHistory.slice(-2).join(','), '169,170', `受控值变更序列尾部恰为 [169,170]（实际 ${w.state.scrollTopHistory.join(',')}）`)

    // 非 force 让路 vs force 穿透
    w.advance(400) // 越过 programmaticScrollUntil
    w.state.kb.markUserTouch()
    w.state.kb.onScroll({ detail: { scrollTop: 200 } })
    w.advance(50)
    const cmdBefore = w.get().kb.scrollTop
    w.get().kb.scrollBy(30)
    w.advance(60)
    c.eq(w.get().kb.scrollTop, cmdBefore, '用户滑动 400ms 内非 force scrollBy 让路（不抢手指）')
    w.get().kb.scrollBy(30, { force: true })
    w.advance(10)
    c.eq(w.get().kb.scrollTop, 230, 'force scrollBy 以真实位置 200 为基准穿透让路窗 = 230')
  } finally {
    w.cleanup()
  }
})

m.test('A3 D-363/D-365 保留：getPreBurstScrollTop 爆发中取段首静止位、静止 ≥120ms 取当前原生位', (c) => {
  const w = createWorld()
  try {
    w.platformScroll(420)
    w.advance(400)
    w.platformScroll(380)
    w.advance(20)
    w.platformScroll(290)
    w.advance(20)
    w.platformScroll(170)
    w.advance(10)
    c.eq(w.get().kb.getNativeScrollTop(), 170, '前置：当前原生位已被拽到 170')
    c.eq(w.get().kb.getPreBurstScrollTop(), 420, '爆发进行中 ⇒ 段首静止锚点 420')
    w.platformScroll(500)
    w.advance(400)
    c.eq(w.get().kb.getPreBurstScrollTop(), 500, '静止 ≥120ms ⇒ 返回当前原生位 500')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * B 组：useSymbolDock 真跑 —— 切回系统键盘单次校正（就绪复查 / 单次写入 / 双闸门 / 封顶 / 接管 / 代际）
 * ======================================================================================== */

const CARET = '.dke370-s-10'
const PBOX = '#dke370-box'
const NSEL = '#gk-ta-box-D370-1'

m.test('B1 D-375 框高未就绪只等不写：原生框实测高 < 面板框高×0.4 全程 0 写；长开后首次越界写 1 次 force，复核拍补写封顶 2 次', (c) => {
  const w = createWorld()
  try {
    const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
    // 原生框 autoHeight 还没长开：height=100（< 0.4×500=200）
    w.state.nativeBox = { top: 400, bottom: 500, height: 100, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 })

    w.get().q.backToKeyboard()
    w.advance(900) // 首查 420 + 多次 80ms 复查
    c.eq(w.state.scrollByCalls.length, 0, '面板高 500、原生框仅 100（<0.4×500）⇒ 只做就绪复查 0 写入（旧实现会按 100/500 把光标估到框外巨额负位移）')

    // autoHeight 长开：height=400
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    w.advance(100) // 下一拍 80ms 复查（980ms）写 1 次并收工
    const scaled = sr.scalePanelCaretOffset({ panelOffset: 120, panelBoxHeight: 500, nativeBoxHeight: 400 })
    const expectedDy = sr.computeSwitchCaretDelta({ caretY: 400 + scaled, windowHeight: 800, occupiedHeight: 346, visibleBottom: 454 })
    c.ok(typeof expectedDy === 'number' && expectedDy > 0, `前置：换算偏移 ${scaled} ⇒ caretY=${400 + scaled} ⇒ 期望非零增量 ${expectedDy}`)
    c.eq(w.state.scrollByCalls.length, 1, '长开后首次就绪复查 ⇒ 恰好写 1 次')
    c.eq(w.state.scrollByCalls[0], expectedDy, '增量与等比换算 + 实测工具栏带底口径逐 px 一致')
    c.ok(w.state.scrollByArgs.length === 1 && w.state.scrollByArgs[0].force, '唯一一次写入带 force（穿透切换期让路窗）')
    c.ok(w.timerCount() > 0, 'D-375：写后留 1 个只读复核拍（不再写完即收工）')

    // D-375：复核拍实测仍越界 ⇒ 补写 1 次，封顶 KEYBOARD_SWAP_MAX_WRITES=2 后收工（不轮回）
    w.state.nativeBox = { top: 500, bottom: 900, height: 400, width: 320 }
    w.advance(1800)
    c.eq(w.state.scrollByCalls.length, 2, 'D-375：复核拍补写至封顶 2 次（⛔ 无界多拍 / ⛔ 永不复核）')
    c.eq(w.timerCount(), 0, '封顶后收工：无残留定时器')
  } finally {
    w.cleanup()
  }
})

m.test('B2 D-370 位移合理性闸门：|dy| > max(120, 原生框高×0.8) 判为估算失真 ⇒ 0 写并收工（绝不把视口甩回最开头）', (c) => {
  const w = createWorld()
  try {
    const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
    w.state.nativeBox = { top: 700, bottom: 1100, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 960, panelTop: 480, panelHeight: 500 })

    const scaled = sr.scalePanelCaretOffset({ panelOffset: 480, panelBoxHeight: 500, nativeBoxHeight: 400 })
    const rawDy = sr.computeSwitchCaretDelta({ caretY: 700 + scaled, windowHeight: 800, occupiedHeight: 346, visibleBottom: 454 })
    c.ok(Math.abs(rawDy) > Math.max(120, 400 * 0.8), `前置：偏移 480 换算 ${scaled}，caretY=${700 + scaled} ⇒ dy=${rawDy} 超过闸门 320`)

    w.get().q.backToKeyboard()
    w.advance(900) // 越过 useCaret 回焦余波定时器，只剩键盘侧节拍可数
    c.eq(w.state.scrollByCalls.length, 0, '超闸门 ⇒ 一 px 不写（旧实现会执行这笔巨额负位移，被原生钳到 0 = 回到文本框最开头）')
    c.eq(w.timerCount(), 0, '闸门触发即收工，无残留定时器')

    // 若还在轮询，改成合理框位会写（dy≈270 ≤ 320）：验证已收工不补写
    w.state.nativeBox = { top: 300, bottom: 700, height: 400, width: 320 }
    w.advance(1800)
    c.eq(w.state.scrollByCalls.length, 0, '收工后不再补写（不会因平台后续位移又跳一次）')
  } finally {
    w.cleanup()
  }
})

m.test('B3 D-375 就绪后带内（dy=0）不白滚，隔 VERIFY 确认一拍仍带内才收工；收工后平台再拽出带外不补写', (c) => {
  const w = createWorld()
  try {
    const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
    // 面板偏移 60（贴首行附近）⇒ 换算 60×400/500=48 ⇒ caretY=300+48=348 ∈ 带内
    w.state.nativeBox = { top: 300, bottom: 700, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 260, panelTop: 200, panelHeight: 500 })
    const dy0 = sr.computeSwitchCaretDelta({ caretY: 300 + 48, windowHeight: 800, occupiedHeight: 346, visibleBottom: 454 })
    c.eq(dy0, 0, '前置：caretY=348 在可见带内（≤442）')

    w.get().q.backToKeyboard()
    w.advance(900)
    c.eq(w.state.scrollByCalls.length, 0, '首次就绪复查即在带内 ⇒ 0 写入')
    c.ok(w.timerCount() > 0, 'D-375：首次带内只算确认位，留一拍只读复核')
    w.advance(500)
    c.eq(w.state.scrollByCalls.length, 0, '确认拍仍带内 ⇒ 0 写入')
    c.eq(w.timerCount(), 0, '确认后收工：无残留定时器')

    w.state.nativeBox = { top: -120, bottom: 280, height: 400, width: 320 }
    w.advance(1800)
    c.eq(w.state.scrollByCalls.length, 0, '已确认收工 ⇒ 平台后续拖出带外仍 0 写入')
  } finally {
    w.cleanup()
  }
})

m.test('B4 D-370 2.5s 封顶：键盘高始终未回报（kbH=0）⇒ 就绪复查 2.5s 后放弃且不留定时器；随后键盘高到达也不补写', (c) => {
  const w = createWorld()
  try {
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    // 全程不回报键盘高：kb.keyboardHeight 与 lastKbHRef 均为 0（kbH 始终未就绪）
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 }, { emitKb: null })

    w.get().q.backToKeyboard()
    w.advance(1000)
    c.eq(w.state.scrollByCalls.length, 0, 'kbH=0 期间只做就绪复查、0 写入')
    c.ok(w.timerCount() > 0, '1s 时仍在 80ms 复查节拍内')

    w.advance(1800) // 总计 2.8s > 2.5s 封顶
    c.eq(w.timerCount(), 0, '超 2.5s 封顶后放弃：不再留任何复查定时器')
    c.eq(w.state.scrollByCalls.length, 0, '封顶放弃全程 0 写入')

    // 封顶后又报告键盘高并重新聚焦：已收工，绝不补写
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.emitKeyboard(300)
    w.advance(1500)
    c.eq(w.state.scrollByCalls.length, 0, '封顶放弃后键盘高再到达也不补写（⛔ 迟到补拍）')
  } finally {
    w.cleanup()
  }
})

m.test('B5 D-370 用户接管：切回后 420ms 前用户碰屏 ⇒ 校正直接作废 0 写、无残留定时器', (c) => {
  const w = createWorld()
  try {
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 })
    w.get().q.backToKeyboard()
    w.advance(200)
    w.state.kb.markUserTouch()
    w.advance(1200)
    c.eq(w.state.scrollByCalls.length, 0, 'userTouchedSince(startAt) 命中 ⇒ 0 写入（⛔ 与手指抢滚动）')
    c.eq(w.timerCount(), 0, '无残留定时器')
  } finally {
    w.cleanup()
  }
})

m.test('B6 D-370 代际作废：切回后 420ms 前 finishKeyboard ⇒ 待触发校正 0 写、无残留定时器', (c) => {
  const w = createWorld()
  try {
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 })
    w.get().q.backToKeyboard()
    w.advance(200)
    w.get().q.finishKeyboard()
    w.advance(1500)
    c.eq(w.state.scrollByCalls.length, 0, 'finishKeyboard 使代际作废 ⇒ 0 迟到写入')
    c.eq(w.timerCount(), 0, '无残留定时器')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * C 组：useSymbolDock 真跑 —— 切回系统键盘后底部占位延迟释放（等键盘高 / 失焦 / 6 次兜底 / 真失焦释放）
 * ======================================================================================== */

m.test('C1 D-370 占位延迟释放：切回瞬间保留面板占位；键盘高未回报且聚焦中过 450ms 不归零；键盘高到达后下一拍归零', (c) => {
  const w = createWorld()
  try {
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 }, { emitKb: null })
    const panelH = w.get().q.panelHeight
    w.state.overlayCalls.length = 0

    w.get().q.backToKeyboard()
    c.eq(w.state.overlayCalls.slice(-1)[0], panelH, `切回瞬间仍上报面板占位 ${panelH}（bottomPadding 不塌）`)
    w.advance(130)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 0 } }) // 原生重新聚焦（键盘高尚未回报）
    w.advance(400) // t≈530，越过 450ms 桥接窗
    c.ok(w.state.overlayCalls.every((h) => h === panelH), `键盘高未回报且聚焦中 ⇒ 过 450ms 桥接窗也不归零（实际调用 [${w.state.overlayCalls.join(',')}]）`)
    w.emitKeyboard(300)
    w.advance(300) // 下一拍 250ms 复查（t≈700）
    c.eq(w.state.overlayCalls.slice(-1)[0], 0, '键盘高到达后的下次复查归零占位（页底不留多一屏空白）')
  } finally {
    w.cleanup()
  }
})

m.test('C2 D-370 占位延迟释放：切回后原生没回焦（focusedRef 仍 false）⇒ 450ms 到点直接释放占位', (c) => {
  const w = createWorld()
  try {
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 }, { emitKb: null })
    const panelH = w.get().q.panelHeight
    w.state.overlayCalls.length = 0

    w.get().q.backToKeyboard()
    c.eq(w.state.overlayCalls.slice(-1)[0], panelH, '前置：切回瞬间上报面板占位')
    w.advance(620) // focusAfterMount 120ms 只调 caret.focusAt，原生 focus 事件未到 ⇒ focusedRef=false
    c.eq(w.state.overlayCalls.slice(-1)[0], 0, '未重新聚焦 ⇒ 450ms 到点释放占位（不永久留白）')
  } finally {
    w.cleanup()
  }
})

m.test('C3 D-370 占位延迟释放：键盘高一直不来也聚焦中 ⇒ 每 250ms 复查、最多 6 次后兜底归零', (c) => {
  const w = createWorld()
  try {
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 }, { emitKb: null })
    const panelH = w.get().q.panelHeight
    w.state.overlayCalls.length = 0

    w.get().q.backToKeyboard()
    w.advance(130)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 0 } })
    w.advance(1300) // t=1430：复查 450/700/950/1200 共 4 次仍不归零
    c.ok(w.state.overlayCalls.every((h) => h === panelH), '前 4 次复查仍不归零（不早放）')
    w.advance(900) // t=2330：450+250×6=1950 第 7 次判定超限 ⇒ 兜底归零
    c.eq(w.state.overlayCalls.slice(-1)[0], 0, '最多 6 次复查后兜底归零（不永久留白）')
    w.advance(600) // 越过键盘侧 2.5s 封顶
    c.eq(w.timerCount(), 0, '归零后无残留定时器')
  } finally {
    w.cleanup()
  }
})

m.test('C4 D-370 真失焦释放：切回后聚焦中残留占位，随后真实失焦（onDockBlur）⇒ 占位归零', (c) => {
  const w = createWorld()
  try {
    w.state.nativeBox = { top: 400, bottom: 800, height: 400, width: 320 }
    openPanelReady(w, { caretSel: CARET, panelBox: PBOX, nativeSel: NSEL, caretTop: 600, panelTop: 480, panelHeight: 500 }, { emitKb: null })
    const panelH = w.get().q.panelHeight
    w.state.overlayCalls.length = 0

    w.get().q.backToKeyboard()
    w.advance(130)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 0 } })
    w.advance(630) // t≈760，已过 blurEchoGrace(700)
    c.eq(w.state.overlayCalls.slice(-1)[0], panelH, '前置：聚焦中且键盘高 0 ⇒ 复查不归零（占位仍保留）')
    w.get().q.textareaBridge.onDockBlur()
    c.eq(w.state.overlayCalls.slice(-1)[0], panelH, '失焦瞬间尚未归零（等 blurHideTimer / 下次复查）')
    w.advance(350)
    c.eq(w.state.overlayCalls.slice(-1)[0], 0, '真实失焦后残留占位归零（页面不永久多一屏空白）')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * D 组：源码锁（红线 + 保留项）
 * ======================================================================================== */

m.test('D1 源码锁（键盘侧）：onScroll 0 setState/0 定时器；受控 scrollTop 纯命令通道；KeyboardScrollView 命令值只随程序指令变化', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  c.ok(!kb.includes('SCROLL_STATE_SYNC') && !kb.includes('syncScrollState') && !kb.includes('scrollSyncTimerRef'),
    'D-370：旧 SCROLL_STATE_SYNC_MS / syncScrollState / scrollSyncTimerRef 整体删除')
  c.ok(kb.includes('export const SCROLL_BURST_GAP_MS = 120') && kb.includes('export const SCROLL_COMMAND_NUDGE_MS = 36'),
    'D-365 段首窗口与同值微推常量保留')
  const onScroll = kb.slice(kb.indexOf('const onScroll = useCallback'), kb.indexOf('const cancelReveal = useCallback'))
  c.ok(onScroll.includes('nativeTopRef.current = top') && onScroll.includes('scrollTopRef.current = top') && onScroll.includes('burstStartTopRef.current'),
    'onScroll 仍更新真实位置 ref 与段首锚点（D-365 保留）')
  c.ok(!onScroll.includes('setScrollTop(') && !onScroll.includes('setTimeout(') && !onScroll.includes('syncScrollState'),
    'D-370：onScroll 全程 0 次 setState / 0 定时器（⛔ 不许接回回写）')
  c.ok(onScroll.includes('isUserScroll') && onScroll.includes('lastUserScrollAtRef.current = now'),
    'D-363 触摸归因保留（只影响非 force scrollBy 让路与 reveal）')
  c.ok(!kb.includes('holdScroll') && !kb.includes('KB_SCROLL_ID') && !kb.includes('setInterval'),
    '⛔ holdScroll / KB_SCROLL_ID / 轮询未回潮')

  const ksv = bare('src/components/ui/keyboard-scroll-view.tsx')
  c.ok(ksv.includes("height: 'calc(100% - 1px)'"), 'D-368 内联 1px 高度保留')
  // D-376：触摸归因同时把触点 Y 记进 kb（getUserTouchInfo 兜底居中用），不能再退回无参 markUserTouch()
  c.ok(ksv.includes('scrollTop={commandTop}') && ksv.includes('kb.onScroll(e)') && ksv.includes('kb.markUserTouch?.(touchY(e))'),
    'KeyboardScrollView 仍接受控命令值与触摸归因（D-376：带触点 Y）')
  c.ok(ksv.includes('setCommandTop((prev) => (prev === kb.scrollTop ? prev : kb.scrollTop))'),
    'commandTop 只随程序命令值变化（普通重渲染不下发 scroll-top）')
})

m.test('D2 源码锁（符号面板侧）：键盘侧单次校正（常量 + 双闸门 + 封顶 + 单点 scrollBy）；占位延迟释放；真失焦释放', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(!dock.includes('KEYBOARD_CARET_CORRECT_BEATS_MS') && !dock.includes('KEYBOARD_CARET_CORRECT_EXTRA_BEATS_MS') && !dock.includes('KEYBOARD_CORRECT_MAX_WRITES'),
    'D-370：键盘侧五拍强推常量（BEATS / EXTRA / MAX_WRITES）全部删除')
  c.ok(dock.includes('KEYBOARD_CARET_CORRECT_FIRST_MS = 720') && dock.includes('KEYBOARD_CARET_CORRECT_POLL_MS = 80') && dock.includes('KEYBOARD_CARET_CORRECT_DEADLINE_MS = 2500'),
    '单次校正节拍常量：首查 720（D-372 原生落定后）/ 复查 80 / 封顶 2500')
  c.ok(dock.includes('SWITCH_NATIVE_MIN_HEIGHT_RATIO = 0.4') && dock.includes('SWITCH_MAX_CORRECT_PX_RATIO = 0.8'),
    '框高 / 位移合理性闸门常量在场')
  c.ok(dock.includes('OVERLAY_RELEASE_RETRY_MS = 250') && dock.includes('OVERLAY_RELEASE_MAX_RETRY = 6'),
    '占位延迟释放常量在场')

  const kbBody = dock.slice(dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback'), dock.indexOf('const publishPanel = useCallback'))
  c.ok(!kbBody.includes('runBeat') && !kbBody.includes('KEYBOARD_CORRECT_MAX_WRITES')
    && (kbBody.match(/kbRef\.current\.scrollBy\(/g) || []).length === 1
    && kbBody.includes('kbRef.current.scrollBy(dy, { force: true })'),
  'D-370：键盘侧只允许一处 scrollBy（只写一次、写完收工）')
  c.ok(kbBody.includes('armNext(KEYBOARD_CARET_CORRECT_FIRST_MS)') && kbBody.includes('armNext(KEYBOARD_CARET_CORRECT_POLL_MS)'),
    '首查 + 就绪复查节拍（armNext）')
  c.ok(kbBody.includes('Date.now() - startAt > KEYBOARD_CARET_CORRECT_DEADLINE_MS') && kbBody.includes('userTouchedSince(startAt)') && kbBody.includes('finish()'),
    '2.5s 封顶与用户接管放弃（finish 收工）')
  c.ok(kbBody.includes('rawH < refH * SWITCH_NATIVE_MIN_HEIGHT_RATIO') && kbBody.includes('Math.abs(dy) > Math.max(120, rawH * SWITCH_MAX_CORRECT_PX_RATIO)'),
    '双闸门：框高不足只等不写；位移过大不写直接收工')
  c.ok(kbBody.includes('const querySel = activeMeasureSelectorRef.current || stableSel'), '每拍现读测量选择器（D-365 保留）')
  c.ok(kbBody.includes('queryRects([querySel, DOCK_ACCESSORY_BAR_SELECTOR]'), '工具栏实测带底（D-368 保留）')
  c.ok(kbBody.includes('panelOffset: snap.offset') && kbBody.includes('panelBoxHeight: snap.boxHeight') && kbBody.includes('nativeBoxHeight: rawH'),
    '等比换算（D-369 保留）')

  const iRel = dock.indexOf('let releaseAttempt = 0')
  const rel = dock.slice(iRel, dock.indexOf('focusAfterMountTimerRef.current = setTimeout', iRel))
  c.ok(rel.includes('if (kbRef.current.keyboardHeight > 0 || !focusedRef.current)')
    && rel.includes('releaseAttempt <= OVERLAY_RELEASE_MAX_RETRY')
    && rel.includes('releaseAttempt === 0 ? DOCK_TO_KEYBOARD_BRIDGE_MS : OVERLAY_RELEASE_RETRY_MS')
    && rel.includes('kbRef.current.reportBottomOverlay(0)'),
  'D-370 占位释放：等键盘高或已失焦才归零；每 250ms 复查、最多 6 次兜底归零')
  c.ok(dock.includes('if (!focusedRef.current) {') && dock.includes('if (!openRef.current) kbRef.current.reportBottomOverlay(0)'),
    'D-370 真失焦（blurHide 回调）释放切换期残留占位')
})

m.test('D3 保留项与红线锁：D-358 快照 / D-363 面板多拍 / D-366 先量后卸载 / D-367 cursorSpacing / D-369 纯函数；⛔ 估算与回拽未回潮；ui/textarea 0 改动', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(dock.includes('PANEL_CARET_CORRECT_DELAYS_MS = [180, 360, 600]') && dock.includes('PANEL_CARET_CORRECT_EXTRA_DELAYS_MS = [880]') && dock.includes('PANEL_CORRECT_MAX_WRITES = 3'),
    '面板侧多拍校正未受影响（D-365/D-366 保留）')
  c.ok(dock.includes('DOCK_ACCESSORY_HEIGHT = 46') && dock.includes('DOCK_KEYBOARD_CURSOR_GAP = 28') && dock.includes('export function computeKeyboardCursorSpacing()'),
    'D-367 cursorSpacing=74 保留')
  c.ok(dock.includes('DOCK_TO_KEYBOARD_BRIDGE_MS = 450') && dock.includes('PRE_SWAP_CAPTURE_TIMEOUT_MS = 60'),
    'D-366 桥接窗口与先量后卸载常量保留')
  c.ok(dock.includes('PANEL_STATE_SYNC_MS = 600') && dock.includes('const capturePanelCaretOffset = useCallback'),
    'D-358 快照合并与 D-366 先量后卸载入口保留')
  const cap = dock.slice(dock.indexOf('const capturePanelCaretOffset = useCallback'), dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback'))
  c.ok(cap.includes('boxHeight') && cap.includes('boxRect?.height'), 'capturePanelCaretOffset 同时记录面板根壳高度（D-369 保留）')

  const sr = bare('src/lib/scroll-reveal.ts')
  c.ok(sr.includes('export function scalePanelCaretOffset') && sr.includes('export function computeSwitchCaretDelta') && sr.includes('export function computeTypingKeepVisibleDelta'),
    'scroll-reveal 纯函数在场')
  c.ok(!/export (function|const) (estimateCaretLine|computeEnterRestoreTop)/.test(sr), '⛔ 行估算 / 回车回拽未回潮')
  c.ok(!dock.includes('scheduleEnterGuard') && !kbHasEnterRestore(dock), '⛔ 回车守卫未回潮')

  const detail = read('src/pages/detail/index.tsx')
  c.ok(detail.includes('cursorSpacing={qSymbolDock.keyboardCursorSpacing}'), '题目页两处原生 Textarea 仍绑定 keyboardCursorSpacing')
  const ta = read('src/components/ui/textarea.tsx')
  c.ok(!ta.includes('D-370'), 'ui/textarea.tsx 保持 0 改动')
})

function kbHasEnterRestore(dock) {
  return /onDockInput[\s\S]{0,3000}scrollTo\(/.test(dock)
}

export default m
