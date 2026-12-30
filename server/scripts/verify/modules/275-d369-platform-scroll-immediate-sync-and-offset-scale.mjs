// 模块 275：D-369（思傅 2026-12-30 对开发版 2026.12.30.8 复测仍未过的两项安卓故障）
//
// 思傅原话要点：
//   一、文本框下部区域回车时屏幕跳到光标向上一点的位置；上/中部回车没有；题干框与答案框都有；
//       首页第 3 题（OCR 文字重复 12 遍）最后 3 遍有问题、前 9 遍没问题；屏幕会跳的位置回车、删除都会跳，
//       不跳的位置怎么回车删除都不跳，像两个模块。
//   二、由「⌨ 系统键盘」切数学符号能回到光标所在位置；由数学符号切「⌨ 系统键盘」时屏幕回到光标所在位置上方。
//
// 根因与修法锚点（D-369）：
//   1. 回车/删除跳（use-keyboard-avoid.onScroll）：平台/原生自己做的自动滚（安卓回车/删除后的光标避让）
//      原先要等 SCROLL_STATE_SYNC_MS=80ms 才把真实位置写回受控 `scrollTop`。这段窗口里受控值仍是滚动前
//      的旧位置 S，紧接着 `bindinput → setState → Taro setData` 会把 ScrollView 节点整棵重发（子节点
//      内嵌，旧 `scroll-top: S` 一并带上）⇒ 原生刚滚出的 Δ（约一行）被拽回 S；拽回又触发 onScroll(S)，
//      把定时器重置成写 S ⇒ 状态与视口一起永久停在 S（上部/中部原生不滚所以不跳；删除同样触发所以同样跳）。
//      修法：**有真实触点的用户滑动**仍 80ms 防抖（D-354/D-362 保持）；**无触点的平台自动滚**当场
//      `syncScrollState()`（程序滚动窗口内仍顺延）。
//   2. 切回系统键盘落光标上方（use-symbol-dock + scroll-reveal.scalePanelCaretOffset）：面板自绘视图
//      （text-base 16px + lineHeight 1.5 = 24px/行）与原生 textarea 排版行高不同，2041 字实测 2376px vs
//      1720px（+38%）。旧实现把面板实测偏移 `snap.offset` 直接平移到原生框上 ⇒ 光标估偏下数百 px ⇒
//      校正滚动过头。修法：`capturePanelCaretOffset` 同时记录面板根壳高度，切回后按「原生框实测高 /
//      面板框实测高」等比换算（同宽同字号只差行高时行数相同，比例精确；缺高度退回旧口径）。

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

const jsxRuntime = {
  Fragment: 'Fragment',
  jsx: (type, props, key) => ({ type, props: props || {}, key }),
  jsxs: (type, props, key) => ({ type, props: props || {}, key }),
}

function flatten(node, out = []) {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const n of node) flatten(n, out)
    return out
  }
  out.push(node)
  flatten(node.props?.children, out)
  return out
}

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

const CARET_SEL = '.dke368-s-10'
const PANEL_BOX = '#dke368-box'
const NEW_SEL = '#gk-ta-box-NEW-D368'
const ACC_BAR = '.gk-dock-accessory-bar'
const PANEL_LAYER = '.gk-dock-panel-layer'

function createWorld(opts = {}) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: '第一行已知条件与求解目标说明文字，包含若干希腊字母 αβγ 与符号 ≥×√。\n第二行推导过程与更多公式内容，继续补充使文本足够长以便中段定位与折行测试使用，再加长一些确保覆盖。\n第三行结尾部分用来构造多行光标偏移场景。',
    winH: 800,
    nativePos: 200,
    rectShiftY: 0,
    scrollByCalls: [],
    scrollByArgs: [],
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
            // fixed 遮挡层 top 是视口坐标，绝不随 scroll-view 内部 scrollTop（rectShiftY）平移！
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
      scrollTo: (top) => kb.scrollTo(top),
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
    sr,
    get: () => rt.get(),
    isOpen: () => rt.get().q.open,
    advance: (ms) => rt.advance(ms),
    emitKeyboard(h, winH) {
      if (typeof winH === 'number') state.winH = winH
      kbListeners.forEach((cb) => cb({ height: h }))
      rt.rerender()
    },
    platformPush(dy) {
      // 平台/原生自行拽屏：只移动原生矩形（nativePos/rectShiftY），不经过我们的 scrollBy 写入计数
      state.nativePos += dy
      state.rectShiftY -= dy
      state.kb.onScroll({ detail: { scrollTop: state.nativePos } })
      rt.rerender()
    },
    cleanup: () => rt.cleanup(),
  }
}

const m = new Module('M275', 'D-369 切换偏移按面板/原生框高等比换算（保留）+ D-370 撤销 onScroll 回写（受控 scrollTop 纯命令通道）')

/* ==========================================================================================
 * A 组：scalePanelCaretOffset 纯函数真值表
 * ======================================================================================== */

m.test('A1 scalePanelCaretOffset：同宽同字号只差行高时按框高等比换算并按原生框高夹取，缺高度退回旧口径', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  c.eq(typeof sr.scalePanelCaretOffset, 'function', '纯函数已导出')
  // 模拟器实测口径：2041 字面板内层 2376 / 原生 1720，光标在文本中部 1160
  const scaledEq = sr.scalePanelCaretOffset({ panelOffset: 1160, panelBoxHeight: 2376, nativeBoxHeight: 1720 })
  c.ok(Math.abs(scaledEq - (1160 * 1720) / 2376) < 0.01, `按 1720/2376 等比缩小（实测 ${scaledEq.toFixed(2)}，旧口径直接平移得 1160，偏 320px）`)
  c.ok(sr.scalePanelCaretOffset({ panelOffset: 1160, panelBoxHeight: 2376, nativeBoxHeight: 1720 }) < 900, '换算结果显著小于旧口径平移值')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: 60, panelBoxHeight: 500, nativeBoxHeight: 400 }), 48, '60×(400/500)=48')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: 480, panelBoxHeight: 500, nativeBoxHeight: 400 }), 380, '换算 384 被原生框高夹到 h-20=380（与旧夹取口径一致）')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: 120, panelBoxHeight: 0, nativeBoxHeight: 400 }), 120, '面板框高缺失 ⇒ 退回旧口径原值')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: 120, panelBoxHeight: 300, nativeBoxHeight: 0 }), 120, '原生框高缺失 ⇒ 退回旧口径原值')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: -5, panelBoxHeight: 300, nativeBoxHeight: 400 }), 0, '负偏移归 0')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: NaN, panelBoxHeight: 300, nativeBoxHeight: 400 }), 0, 'NaN 归 0')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: 100, panelBoxHeight: 300, nativeBoxHeight: 10 }), 0, '原生框高不足 20 ⇒ 夹到 0')
})

/* ==========================================================================================
 * B 组：真跑 useKeyboardAvoid —— 平台自动滚当场回写 vs 用户滑动 80ms 防抖
 * ======================================================================================== */

m.test('B1 D-370：onScroll（平台自动滚/用户滑动）都不改写受控 scrollTop state ⇒ 不产出滞后 scroll-top 指令；位置 ref 仍跟踪真实滚动', (c) => {
  const w = createWorld()
  try {
    w.state.kb.onScroll({ detail: { scrollTop: 300 } })
    w.advance(0)
    c.eq(w.get().kb.scrollTop, 0, '无触点平台自动滚不写 state（D-369 当场回写已由 D-370 撤销）')
    c.eq(w.get().kb.getScrollTop(), 300, '真实位置 ref 跟随 300')
    w.state.kb.onScroll({ detail: { scrollTop: 320 } })
    w.advance(0)
    c.eq(w.get().kb.scrollTop, 0, '连发平台自动滚仍 0 次写 state')

    w.state.kb.markUserTouch()
    w.state.kb.onScroll({ detail: { scrollTop: 340 } })
    w.advance(500)
    c.eq(w.get().kb.scrollTop, 0, '有触点的用户滑动同样不写 state（也不留 80ms 悬空回写）')
    c.eq(w.get().kb.getScrollTop(), 340, 'getScrollTop 为最后一次真实位置 340')

    w.state.kb.scrollTo(900)
    w.advance(0)
    c.eq(w.get().kb.scrollTop, 900, '程序滚动命令写入 900（唯一会改 state 的入口）')
    w.state.rectShiftY = 0
    w.state.kb.onScroll({ detail: { scrollTop: 60 } }) // 原生钳制回声
    w.advance(420)
    c.eq(w.get().kb.scrollTop, 900, '原生回声不改写命令值（旧实现窗口结束后会改写成 60）')
    c.eq(w.get().kb.getNativeScrollTop(), 60, '被钳制的真实位置从 nativeTopRef 读到')
  } finally {
    w.cleanup()
  }
})

m.test('B2 D-370：连续平台自动滚 0 次 setState、无任何悬空定时器；命令目标保持稳定', (c) => {
  const w = createWorld()
  try {
    w.state.kb.scrollTo(700)
    w.advance(0)
    c.eq(w.get().kb.scrollTop, 700, '前置命令值 700')
    w.state.kb.onScroll({ detail: { scrollTop: 500 } })
    w.advance(0)
    w.advance(40)
    w.state.kb.onScroll({ detail: { scrollTop: 520 } })
    w.advance(200)
    c.eq(w.get().kb.scrollTop, 700, '平台滚动全程不改写受控值（无滞后回写覆盖）')
    c.eq(w.get().kb.getScrollTop(), 520, '真实位置 520')
    c.eq(w.get().kb.getNativeScrollTop(), 520, 'nativeTopRef 520')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * C 组：真跑 useSymbolDock —— 切回系统键盘按框高等比换算（面板 500 / 原生 400）
 * ======================================================================================== */

m.test('C1 切回系统键盘：面板偏移 480 经 400/500 换算为 384 再夹到 380，caretY 与旧口径夹取值同口径；换成长面板差时明显小于旧平移', (c) => {
  const w = createWorld()
  try {
    w.get().q.revealBoxReveal(NEW_SEL)
    w.advance(1200)
    w.emitKeyboard(300, 800)
    w.get().q.openSymbols()
    w.advance(1100)
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return w.isOpen() ? { top: 600, bottom: 624, height: 24, width: 14 } : null
      if (sel === PANEL_BOX) return w.isOpen() ? { top: 120, bottom: 620, height: 500, width: 320 } : null
      if (sel === ACC_BAR) return { top: 454, bottom: 500, height: 46, width: 360 }
      if (sel === NEW_SEL || sel === '#stable-question-box') return { top: 260, bottom: 660, height: 400, width: 320 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(400)
    w.state.scrollByCalls.length = 0
    w.state.scrollByArgs.length = 0
    w.state.rectShiftY = 0
    w.state.nativePos = 200

    w.get().q.backToKeyboard()
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0
    w.advance(1800)

    const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
    const offsetNative = sr.scalePanelCaretOffset({ panelOffset: 480, panelBoxHeight: 500, nativeBoxHeight: 400 })
    c.eq(offsetNative, 380, '换算后偏移 380（=min(480×400/500=384, 400-20)）')
    const caretY = 260 + offsetNative
    const expectedDy = sr.computeSwitchCaretDelta({ caretY, windowHeight: 800, occupiedHeight: 346, visibleBottom: 454 })
    c.ok(w.state.scrollByCalls.length >= 1, '切回键盘后校正真的执行')
    c.eq(w.state.scrollByCalls[0], expectedDy, '校正增量与等比换算后的 caretY 一致（含实测工具栏顶 454 带底）')
    c.ok(w.state.scrollByArgs.every((x) => x.force), '切换校正 force 穿透')
  } finally {
    w.cleanup()
  }
})

m.test('C2 缺面板框高时的回退：快照 boxHeight=0 ⇒ 退回旧口径原值平移，不崩不弃', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  c.eq(sr.scalePanelCaretOffset({ panelOffset: 300, panelBoxHeight: 0, nativeBoxHeight: 400 }), 300, '缺面板框高：原值平移（旧行为）')
  c.eq(sr.scalePanelCaretOffset({ panelOffset: 300, panelBoxHeight: Number.NaN, nativeBoxHeight: 400 }), 300, 'NaN 面板框高：原值平移')
})

/* ==========================================================================================
 * D 组：源码红线与保留项
 * ======================================================================================== */

m.test('D1 源码锁：onScroll 有/无触点分流、capturePanelCaretOffset 记 boxHeight、scheduleKeyboardCaretCorrect 用 scalePanelCaretOffset，D-354~D-368 保留项未回潮', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  const onScroll = kb.slice(kb.indexOf('const onScroll = useCallback'), kb.indexOf('const cancelReveal = useCallback'))
  c.ok(!onScroll.includes('setScrollTop(') && !onScroll.includes('setTimeout(') && !onScroll.includes('syncScrollState') && !kb.includes('scrollSyncTimerRef'),
    'D-370：onScroll 不写 state 不定时回写（受控 scrollTop 纯程序命令通道），旧 D-362/D-369 回写整体删除')
  c.ok(onScroll.includes('isUserScroll') && onScroll.includes('lastUserScrollAtRef.current = now'), 'D-363 触摸归因保留（只影响「不跟手指抢」判定）')
  c.ok(!/onScroll[\s\S]{0,2000}holdScroll/.test(kb) && !kb.includes('KB_SCROLL_ID'), 'holdScroll/KB_SCROLL_ID 未回潮')

  const dock = bare('src/lib/use-symbol-dock.ts')
  const cap = dock.slice(dock.indexOf('const capturePanelCaretOffset = useCallback'), dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback'))
  c.ok(cap.includes('boxHeight') && cap.includes('boxRect?.height'), 'capturePanelCaretOffset 同时记录面板根壳高度（D-369 保留）')
  const kbBody = dock.slice(dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback'), dock.indexOf('const publishPanel = useCallback'))
  c.ok(kbBody.includes('scalePanelCaretOffset') && kbBody.includes('panelOffset: snap.offset') && kbBody.includes('panelBoxHeight: snap.boxHeight') && kbBody.includes('nativeBoxHeight: rawH'),
    '键盘侧校正继续用 scalePanelCaretOffset 等比换算（D-369 保留）')
  c.ok(!kbBody.includes('Math.min(snap.offset'), '⛔ 旧「snap.offset 直接平移夹取」已移除')
  c.ok(!kbBody.includes('runBeat') && (kbBody.match(/kbRef\.current\.scrollBy\(/g) || []).length === 1 && !kbBody.includes('KEYBOARD_CARET_CORRECT_BEATS_MS'),
    'D-370：五拍强推已换成单次写入（写完收工，不补拍）')
  c.ok(kbBody.includes('KEYBOARD_CARET_CORRECT_FIRST_MS') && kbBody.includes('KEYBOARD_CARET_CORRECT_DEADLINE_MS') && kbBody.includes('SWITCH_NATIVE_MIN_HEIGHT_RATIO') && kbBody.includes('SWITCH_MAX_CORRECT_PX_RATIO'),
    'D-370：单次校正带首查/封顶节拍 + 框高/位移合理性闸门')
  c.ok(dock.includes('queryRects([querySel, DOCK_ACCESSORY_BAR_SELECTOR]'), 'D-368 实测工具栏顶 visibleBottom 保持')

  const sr = bare('src/lib/scroll-reveal.ts')
  c.ok(sr.includes('export function scalePanelCaretOffset'), '纯函数在场')
  c.ok(!/export (function|const) (estimateCaretLine|computeEnterRestoreTop)/.test(sr), '⛔ 行估算/回车回拽未回潮')
  c.ok(dock.includes('scheduleEnterGuard') === false, '⛔ 回车守卫未回潮')

  const ta = read('src/components/ui/textarea.tsx')
  c.ok(!ta.includes('D-369'), 'ui/textarea.tsx 保持 0 改动')
})

export default m
