// 模块 272：D-366（思傅 2026-12-30 真机复测开发版 2026.12.30.4 三项反馈）
//
// 思傅原话：
//   「当前iOS中，镜像层通过数学符号输入字符较多时，会一直向后显示到屏幕外，不在界面中以另一行的形式显示，
//     但有时也会换到另一行；「⌨ 系统键盘」和数学符号切换显示还是时好时坏；
//     安卓手机现在情况好了一些，但还是会存在不成功的时候」
//
// 根因与修复锚点（配负样本脚本验证退回旧写法必红）：
//  A. iOS 面板连续插无空格数学符号/公式片段横出屏幕：
//     DockPanelEditor 根壳 SHELL_CLASS 的 `flex` 默认 row 方向，内层只有 `w-full` + `whiteSpace: pre-wrap`，
//     无 `minWidth: 0`、无 `word-break: break-all`。UAX #14 下连续希腊字母/数学运算符没有软断点，
//     flex item `min-width: auto` 按最小内容宽度撑开 ⇒ 整行横向溢出；遇到汉字/空格才断行（「有时也换行」）。
//     修复：根壳 style 强制 `flexDirection: 'column'`、`minWidth: 0`；内层加 `minWidth: 0`、`maxWidth: '100%'`、
//     `wordBreak: 'break-all'`、`overflowWrap: 'anywhere'`（空态内层同样 `minWidth: 0`）。
//  B. 「⌨ 系统键盘」⇄「数学符号」切换时好时坏、靠运气：
//     ① 切回键盘旧实现先发异步 SelectorQuery 量光标偏移、紧接着同步 setOpen(false) 卸载面板——真机回调经原生桥
//        返回时旧节点已卸载 ⇒ 量到空矩形 ⇒ 快照 null；而 scheduleKeyboardCaretCorrect 首拍写死 `if (!snap) return`
//        直接断链（后两拍不再跑）⇒ 那次查询抢没抢在卸载前完成决定成败。
//        修复：`backToKeyboard` 等 `capturePanelCaretOffset` 回调或 60ms 兜底超时（once-guard）后才卸载面板，
//        回调与超时均校验代际/openRef；期间切回面板/closePanel/全局互斥/卸载一律作废取消。
//     ② 键盘侧三拍 520/780/1040 最后一拍后不再复核；硬要求 `kb.keyboardHeight > 0`（iOS 可能不发
//        `onKeyboardHeightChange`）；`activeMeasureSelectorRef` 若未在新框 focus 时更新则为死 id/空串。
//        修复：追加 1320/1640ms 尾拍；`!snap`/`kbH<=0` 只跳本拍不断链；`kbH` 回退 `lastKbHRef.current`；
//        `boxSel` 为空回退页面两态都在的稳定外层选择器 `opts.stableBoxSelector`；统一 `scrollBy(dy, { force: true })`。
//     ③ 面板侧旧口径第一拍量到有效矩形就提前收工（180ms 正处键盘收起动画 250~350ms 中段），后续原生二次布局
//        落定后没人核对。修复：跑完 180/360/600/880ms 全部拍点闭环复核，带内 dy=0 不写，最多 3 次写入。
//  C. `useKeyboardAvoid.scrollBy` 静默吞滚动：
//     切换前 900ms 触点窗内平台自动滚被记为用户滚动 ⇒ `lastUserScrollAtRef` 400ms 内的 `scrollBy` 直接 return；
//     且直接 `setScrollTop(next)` 在同值时 React bailout 原生收不到 `scroll-top`。
//     修复：`scrollBy(dy, opts?: { force?: boolean })` 非 force 保留 400ms 让手规则，force 穿透；
//     统一委托 `scrollTo(next)`（带同值 36ms 两步微推 + 取消陈旧防抖回写）。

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

const m = new Module('M272', 'D-366 面板无空格数学符号强制换行 + 切键盘先量后卸载消竞态 + 非断链多拍闭环 force 校正')

/* ==========================================================================================
 * A 组：面板换行样式（运行时渲染 JSX 树 + 源码接线）
 * ======================================================================================== */

m.test('A1 DockPanelEditor 运行时渲染：根壳 flexDirection:column + minWidth:0，非空内层 wordBreak:break-all/overflowWrap:anywhere，空态同样 minWidth:0，<Text> 零事件', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const R = { ref: null }
  let Rapi = null
  const reactProxy = new Proxy({}, { get: (_t, p) => Rapi?.[p] })
  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const Editor = loadTs(read('src/components/dock-panel-editor.tsx'), {
    react: reactProxy,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@tarojs/components': { View: 'View', Text: 'Text' },
    '@tarojs/taro': { __esModule: true, default: { createSelectorQuery: () => ({ select: () => ({ boundingClientRect: () => ({}) }), selectAll: () => ({ boundingClientRect: () => ({}) }), exec: () => {} }) } },
    '@/lib/utils': { cn: (...xs) => xs.filter(Boolean).join(' ') },
    '@/lib/theme': { BRAND_TEXT: '#16a34a' },
    '@/utils/panel-text-layout': layout,
  }, true).default
  void R

  const longMath = 'α×≥√(x²)/(y+1)'.repeat(30)
  const snap = { text: longMath, pos: longMath.length }
  const rt = createRuntime((shim) => {
    Rapi = shim
    return Editor({
      text: snap.text,
      pos: snap.pos,
      onSelectPos: () => {},
      style: { minHeight: 120 },
    })
  })
  rt.mount()
  try {
    const tree = flatten(rt.get())
    const rootView = tree.find((n) => n.type === 'View' && n.props?.id)
    c.ok(!!rootView, '找到带固定 id 的根壳 View')
    c.eq(rootView.props.style?.flexDirection, 'column', '根壳内联 style 强制 flexDirection:column（覆盖 SHELL_CLASS flex 默认 row）')
    c.eq(rootView.props.style?.minWidth, 0, '根壳 minWidth:0（flex 项可收缩不撑出屏幕）')
    c.eq(rootView.props.style?.minHeight, 120, '调用方传入的 style.minHeight 仍被保留')

    const inner = tree.find((n) => n.type === 'View' && n.props?.style?.whiteSpace === 'pre-wrap')
    c.ok(!!inner, '找到非空文本内层容器（whiteSpace: pre-wrap）')
    c.eq(inner.props.style?.wordBreak, 'break-all', '内层 wordBreak:break-all（连续希腊字母/数学运算符无软断点也按字符换行）')
    c.eq(inner.props.style?.overflowWrap, 'anywhere', '内层 overflowWrap:anywhere 兜底超长串断行')
    c.eq(inner.props.style?.minWidth, 0, '内层 minWidth:0（flex 子项 min-width:auto 不再按最小内容宽度撑开）')
    c.eq(inner.props.style?.maxWidth, '100%', '内层 maxWidth:100% 不超出根壳内容宽')
    c.eq(inner.props.style?.lineHeight, 1.5, '行高 1.5 与原生框保持一致')
    c.ok(inner.props.className.includes('min-w-0') && inner.props.className.includes('text-base'), '内层 className 含 min-w-0 与 text-base')

    const textNodes = tree.filter((n) => n.type === 'Text')
    c.ok(textNodes.length > 0 && textNodes.every((n) => !n.props.onClick && !n.props.onTouchStart && !n.props.onTouchEnd), 'M18 红线：全部 <Text> 槽位零点击/触摸事件 props')

    snap.text = ''
    snap.pos = 0
    rt.rerender()
    const emptyTree = flatten(rt.get())
    const emptyRoot = emptyTree.find((n) => n.type === 'View' && n.props?.id)
    c.eq(emptyRoot.props.style?.flexDirection, 'column', '空文本态根壳同样 flexDirection:column')
    const emptyInner = emptyTree.find((n) => n.type === 'View' && n !== emptyRoot && typeof n.props?.onClick === 'function')
    c.ok(!!emptyInner && emptyInner.props.style?.minWidth === 0, '空文本态内层容器同样带 minWidth:0')
  } finally {
    rt.cleanup()
  }
})

m.test('A2 三处调用点接入 stableBoxSelector（#question-box/#answer-box/#memory-content-box），ui/textarea 零改动、src 无 D-366 临时探针', (c) => {
  const detail = read('src/pages/detail/index.tsx')
  const memory = read('src/pages/memory/edit.tsx')
  const uiTa = read('src/components/ui/textarea.tsx')
  c.ok(detail.includes("stableBoxSelector: '#question-box'") && detail.includes("stableBoxSelector: '#answer-box'"), '详情页题干/答案两个 dock 均接入各自稳定外层框选择器')
  c.ok(memory.includes("stableBoxSelector: '#memory-content-box'"), '记忆编辑页 dock 接入稳定外层框选择器')
  c.ok(!uiTa.includes('D-366'), 'ui/textarea.tsx 保持 0 改动（不含 D-366 标记）')

  const scan = (dir) => {
    let bad = []
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) bad = bad.concat(scan(p))
      else if (/\.(tsx?|jsx?)$/.test(ent.name)) {
        const s = fs.readFileSync(p, 'utf8')
        if (s.includes('__gkD366') || s.includes('__d366') || s.includes('TEMP-D366')) bad.push(p)
      }
    }
    return bad
  }
  c.eq(scan(path.join(ROOT, 'src')).length, 0, 'src 目录无 __gkD366/__d366/TEMP-D366 临时调试探针残留')
})

/* ==========================================================================================
 * B/C 组：useKeyboardAvoid + useSymbolDock 真跑（可控异步 SelectorQuery.exec）
 * ======================================================================================== */

function createWorld(opts = {}) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: '第一行已知条件与求解目标说明文字，包含若干希腊字母 αβγ 与符号 ≥×√。\n第二行推导过程与更多公式内容，继续补充使文本足够长以便中段定位与折行测试使用，再加长一些确保覆盖。\n第三行结尾部分用来构造多行光标偏移场景。',
    nativePos: 200,
    rectShiftY: 0,
    scrollToCalls: [],
    scrollByCalls: [],
    scrollByArgs: [],
    scrollTopHistory: [],
    overlayCalls: [],
    focusAtCalls: [],
    execDelayMs: 0,
    execNeverRespond: false,
    resolveRect: null,
    capturedWhileOpen: null,
    kb: null,
    q: null,
  }

  const taroMock = {
    hideKeyboard: () => {},
    nextTick: (cb) => { if (typeof cb === 'function') cb() },
    pageScrollTo: () => {},
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      const ops = []
      const q = {
        select: (sel) => ({
          boundingClientRect: (cb) => {
            ops.push({ sel, cb })
            return {
              boundingClientRect() { return this },
            }
          },
        }),
        selectAll: (sel) => ({
          boundingClientRect: (cb) => {
            ops.push({ sel, cb, all: true })
            return {
              boundingClientRect() { return this },
            }
          },
        }),
        exec: (cb) => {
          const run = () => {
            const out = ops.map((op) => {
              const raw = state.resolveRect ? state.resolveRect(op.sel) : null
              const r = raw
                ? { ...raw, top: raw.top + state.rectShiftY, bottom: raw.bottom + state.rectShiftY }
                : null
              if (typeof op.cb === 'function') op.cb(r ? { ...r } : null)
              return r ? { ...r } : null
            })
            if (typeof cb === 'function') cb(out)
            return out
          }
          if (state.execNeverRespond) return []
          if (state.execDelayMs > 0) {
            setTimeout(run, state.execDelayMs)
            return []
          }
          return run()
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
    if (state.scrollTopHistory[state.scrollTopHistory.length - 1] !== kb.scrollTop) {
      state.scrollTopHistory.push(kb.scrollTop)
    }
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
      reportBottomOverlay: (h) => { state.overlayCalls.push({ h, at: Date.now() }); kb.reportBottomOverlay(h) },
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
        state.scrollByArgs.push({ dy, force: !!(sbOpts && sbOpts.force), at: Date.now(), applied: after !== before })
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
      stableBoxSelector: opts.stableBoxSelector === undefined ? '#stable-question-box' : opts.stableBoxSelector,
    })
    state.kb = kb
    state.q = q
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
    emitKeyboard(h) { kbListeners.forEach((cb) => cb({ height: h })); rt.rerender() },
    platformScroll(top) { state.rectShiftY -= (top - state.nativePos); state.nativePos = top; state.kb.onScroll({ detail: { scrollTop: top } }); rt.rerender() },
    fingerScroll(top) { state.rectShiftY -= (top - state.nativePos); state.nativePos = top; state.kb.markUserTouch(); state.kb.onScroll({ detail: { scrollTop: top } }); rt.rerender() },
    cleanup: () => rt.cleanup(),
  }
}

function bandOf(sr, occupiedHeight) {
  const visibleEnd = 800 - occupiedHeight - 8
  return { visibleEnd, compute: (caretY) => sr.computeSwitchCaretDelta({ caretY, windowHeight: 800, occupiedHeight, topSafe: 0, windowShrunk: false }) }
}

const CARET_SEL = '.dke366-s-10'
const PANEL_BOX = '#dke366-box'
const NEW_SEL = '#gk-ta-box-NEW-D366'

m.test('B1 异步 exec 延迟 35ms：切键盘等「面板还在时」量到偏移回调后才卸载面板，快照非 null 且键盘侧完成一次精确 force 校正', (c) => {
  const w = createWorld()
  try {
    w.state.execDelayMs = 35
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.advance(1000) // 让打开面板阶段的多拍跑完
    const PANEL_BOX_T = 120
    const CARET_T = 600
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL || sel === PANEL_BOX) {
        if (!w.isOpen()) return null // 面板卸载后节点不存在 ⇒ 查空（真实微信行为）
        if (sel === PANEL_BOX) w.state.capturedWhileOpen = w.isOpen()
        return sel === CARET_SEL
          ? { top: CARET_T, bottom: CARET_T + 24, height: 24, width: 14 }
          : { top: PANEL_BOX_T, bottom: PANEL_BOX_T + 500, height: 500, width: 320 }
      }
      if (sel === NEW_SEL || sel === '#stable-question-box') {
        return { top: 260, bottom: 660, height: 400, width: 320 }
      }
      return null
    }
    // 让上面 resolveRect 用屏幕绝对 top（抵消 wrapper 的 rectShiftY），先重置偏移基准
    w.state.rectShiftY = 0
    w.state.nativePos = 200
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(400)
    w.state.scrollByCalls.length = 0
    w.state.scrollByArgs.length = 0
    w.state.capturedWhileOpen = null

    w.get().q.backToKeyboard()
    w.advance(0)
    c.eq(w.isOpen(), true, '切键盘指令发出后、异步量偏移回调返回前：面板仍保持挂载（未提前 setOpen(false)）')
    w.advance(34)
    c.eq(w.isOpen(), true, '34ms 时（早于 35ms 回调与 60ms 兜底）面板依然挂载')
    w.advance(1) // t=35ms 查询回调送达
    c.eq(w.state.capturedWhileOpen, true, '偏移测量回调执行那一刻面板确实还开着（拿到真实节点而非卸载后空节点）')
    c.eq(w.isOpen(), false, '35ms 量到偏移后立刻完成面板卸载切到键盘态')
    c.eq(w.state.scrollByCalls.length, 0, '切换前 35ms 内没有任何滚动写入')

    w.advance(130) // 越过 35+120=155ms 回焦定时器
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0
    w.advance(1600)

    const offset = CARET_T - PANEL_BOX_T // 480
    const caretY = 260 + Math.min(offset, 400 - 20) // 640
    const expectedDy = bandOf(w.sr, 300 + 46).compute(caretY)
    c.ok(expectedDy !== 0, `前置：按测得偏移 ${offset} 与新框 top=260 算出 caretY=${caretY} 越界，expectedDy=${expectedDy}`)
    c.eq(w.state.scrollByCalls.length, 1, '键盘侧闭环多拍真实执行且只写 1 次（收敛）')
    c.eq(w.state.scrollByCalls[0], expectedDy, '校正增量与 computeSwitchCaretDelta 逐 px 一致')
    c.ok(w.state.scrollByArgs.every((x) => x.force), '键盘侧切换校正全部以 force:true 下发')
  } finally {
    w.cleanup()
  }
})

m.test('B1b 防重入：35ms 测量窗口内连点两次「⌨ 系统键盘」，backToKeyboard 第二次直接忽略，回焦与占位上报只执行一轮', (c) => {
  const w = createWorld()
  try {
    w.state.execDelayMs = 35
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.advance(1000)
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 200, height: 24 }
      if (sel === PANEL_BOX) return { top: 120, height: 500 }
      return { top: 200, height: 400 }
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(500)
    w.state.focusAtCalls.length = 0
    w.state.overlayCalls.length = 0

    w.get().q.backToKeyboard()
    w.get().q.backToKeyboard() // 紧接第二次点按（面板仍处于 preSwapBusy）
    w.advance(1000)
    c.eq(w.isOpen(), false, '最终切到键盘态')
    c.eq(w.state.focusAtCalls.length, 1, 'focusAt 全程只调用 1 次（防重入拦截第二次 teardown）')
    const nonZeroOverlays = w.state.overlayCalls.filter((o) => o.h > 0)
    c.eq(nonZeroOverlays.length, 1, '切键盘时非零底部占位上报只下发 1 次')
  } finally {
    w.cleanup()
  }
})

m.test('B2 兜底超时（D-375 口径）：无缓存且 exec 永不回调 ⇒ 等实测到 1100ms 上限仍兜底切键盘；exec 晚回被 once-guard 吞掉、回焦只一次', (c) => {
  // 子场景 1：exec 永不回调
  {
    const w = createWorld()
    try {
      w.state.execNeverRespond = true
      w.get().q.openSymbols()
      w.state.resolveRect = (sel) => sel === PANEL_BOX ? { top: 120, height: 500 } : { top: 200, height: 24 }
      w.get().q.panelCaretSelectorRef.current = CARET_SEL
      w.get().q.panelBoxSelectorRef.current = PANEL_BOX
      w.advance(1000)
      w.state.focusAtCalls.length = 0
      w.get().q.backToKeyboard()
      w.advance(59)
      c.eq(w.isOpen(), true, '兜底定时器前 59ms 面板仍在（等待测量窗口）')
      w.advance(1)
      c.eq(w.isOpen(), true, 'D-373：无缓存（查询不回）不再 60ms 就放弃——继续等实测回调')
      w.advance(1040) // 累计 1100ms = PRE_SWAP_CAPTURE_WAIT_MS（D-375 由 700 上调）
      c.eq(w.isOpen(), false, '等待上限 1100ms 到点仍兜底切换（绝不卡死在面板态）')
      w.advance(125)
      c.eq(w.state.focusAtCalls.length, 1, '60ms 兜底切换后 120ms 回焦定时器正常触发且只触发 1 次')
      w.advance(2000)
      c.eq(w.state.focusAtCalls.length, 1, '之后 2s 内回焦不重复')
    } finally {
      w.cleanup()
    }
  }
  // 子场景 2：exec 延迟 90ms（晚于 60ms 兜底），once-guard 防二次 teardown
  {
    const w = createWorld()
    try {
      w.state.execDelayMs = 90
      w.get().q.openSymbols()
      w.state.resolveRect = (sel) => sel === PANEL_BOX ? { top: 120, height: 500 } : { top: 200, height: 24 }
      w.get().q.panelCaretSelectorRef.current = CARET_SEL
      w.get().q.panelBoxSelectorRef.current = PANEL_BOX
      w.advance(1000)
      w.state.focusAtCalls.length = 0
      w.state.overlayCalls.length = 0
      w.get().q.backToKeyboard()
      w.advance(60)
      c.eq(w.isOpen(), false, '90ms 慢查询被 60ms 兜底接管，60ms 即切键盘')
      w.advance(2000)
      c.eq(w.state.focusAtCalls.length, 1, '90ms 迟到回调再次触发 onCaptured 被 once-guard 吞掉：回焦全程只执行 1 次')
      const nonZeroOverlays = w.state.overlayCalls.filter((o) => o.h > 0)
      c.eq(nonZeroOverlays.length, 1, '迟到回调不重复执行切键盘上报占位逻辑')
    } finally {
      w.cleanup()
    }
  }
})

m.test('B3 ≤60ms 测量窗口内用户反悔：再点「Ω 数学符号」保持面板开着；点「收起」不迟到切键盘/不迟到回焦', (c) => {
  // 子场景 1：窗口内 openSymbols 取消待执行切换
  {
    const w = createWorld()
    try {
      w.state.execDelayMs = 35
      w.emitKeyboard(300)
      w.get().q.openSymbols()
      w.advance(1000)
      w.state.resolveRect = (sel) => {
        if (sel === CARET_SEL) return { top: 200, height: 24 }
        if (sel === PANEL_BOX) return { top: 120, height: 500 }
        return null
      }
      w.get().q.panelCaretSelectorRef.current = CARET_SEL
      w.get().q.panelBoxSelectorRef.current = PANEL_BOX
      w.state.scrollByCalls.length = 0
      w.get().q.backToKeyboard()
      w.advance(10)
      w.get().q.openSymbols() // 窗口内反悔点回符号
      w.advance(1000)
      c.eq(w.isOpen(), true, '窗口内点回 Ω 数学符号 ⇒ 取消切键盘，面板保持打开')
      c.eq(w.state.focusAtCalls.length, 0, '没有迟到回焦抢焦点')
      c.eq(w.state.scrollByCalls.length, 0, '全程 0 次 scrollBy')
    } finally {
      w.cleanup()
    }
  }
  // 子场景 2：窗口内 closePanel 取消
  {
    const w = createWorld()
    try {
      w.state.execDelayMs = 35
      w.get().q.openSymbols()
      w.advance(1000)
      w.state.resolveRect = () => ({ top: 200, height: 24 })
      w.get().q.panelCaretSelectorRef.current = CARET_SEL
      w.get().q.panelBoxSelectorRef.current = PANEL_BOX
      w.get().q.backToKeyboard()
      w.advance(10)
      w.get().q.closePanel()
      w.advance(1000)
      c.eq(w.isOpen(), false, '窗口内 closePanel ⇒ 面板保持关闭，不被迟到 teardown 干扰')
      c.eq(w.state.focusAtCalls.length, 0, 'closePanel 取消待执行回焦：0 次 focusAt')
      c.eq(w.state.scrollByCalls.length, 0, 'closePanel 取消待执行校正：0 次 scrollBy')
    } finally {
      w.cleanup()
    }
  }
})

m.test('B4 键盘侧校正不断链：kbH 与 lastKbHRef 起初皆为 0 致 520/780/1040 拍空跑，1150ms 键盘高到达后由 1320ms 尾拍接住并收敛', (c) => {
  const w = createWorld()
  try {
    // 不开键盘事件：kb.keyboardHeight = 0 且 lastKbHRef = 0
    w.get().q.openSymbols()
    const panelH = w.get().q.panelHeight
    const band = bandOf(w.sr, panelH)
    const inBandTop = Math.round((44 + band.visibleEnd - 44) / 2)
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: inBandTop, height: 24 }
      if (sel === PANEL_BOX) return { top: 120, height: 500 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(1000)
    w.state.scrollByCalls.length = 0
    w.state.scrollByArgs.length = 0

    w.get().q.backToKeyboard()
    w.advance(160)
    const kbBoxTopBase = 520
    w.state.resolveRect = (sel) => {
      if (sel === NEW_SEL || sel === '#stable-question-box') {
        return { top: kbBoxTopBase, height: 400 }
      }
      return null
    }
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0

    w.advance(1100 - 160) // 到 T+1100ms（520/780/1040 三拍已因 kbH=0 跳过）
    c.eq(w.state.scrollByCalls.length, 0, '前 1040ms 内 kb.keyboardHeight=0 且 lastKbHRef=0 ⇒ 不盲滚（0 次写入）')

    // 键盘高在 1150ms 才上报（晚于旧三拍最后一拍 1040ms）
    w.advance(50) // 到 T+1150ms
    w.emitKeyboard(300)
    w.advance(200) // 到 T+1350ms（越过 1320ms 尾拍）

    // D-369：面板实测偏移 480 按「原生框高 400 / 面板框高 500」等比换算后夹取
    const offset = inBandTop - 120
    const scaledOffset = w.sr.scalePanelCaretOffset({ panelOffset: offset, panelBoxHeight: 500, nativeBoxHeight: 400 })
    const caretY = kbBoxTopBase + scaledOffset
    const expectedDy = bandOf(w.sr, 300 + 46).compute(caretY)
    c.ok(expectedDy !== 0, `前置：键盘侧 caretY=${caretY} 越界，expectedDy=${expectedDy}`)
    c.eq(w.state.scrollByCalls.length, 1, '新增 1320ms 尾拍接住 1150ms 才到的键盘高并完成 1 次校正（证明 1040ms 后链条仍在跑）')
    c.eq(w.state.scrollByCalls[0], expectedDy, '尾拍校正增量精确等于 computeSwitchCaretDelta')
    w.advance(600)
    c.eq(w.state.scrollByCalls.length, 1, '1640ms 拍复核已在带内 dy=0 ⇒ 不重复写，闭环收敛')
  } finally {
    w.cleanup()
  }
})

m.test('B5 键盘侧用 lastKbHRef 兜底 iOS 不发的 onKeyboardHeightChange + activeMeasureSelectorRef 为空时回退 stableBoxSelector', (c) => {
  const w = createWorld()
  try {
    w.emitKeyboard(300) // 记忆 lastKbHRef = 300
    w.get().q.openSymbols()
    w.emitKeyboard(0) // 面板态键盘收起，kb.keyboardHeight = 0，而 lastKbHRef 仍 300
    w.advance(1000)
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 200, height: 24 }
      if (sel === PANEL_BOX) return { top: 120, height: 500 }
      if (sel === '#stable-question-box') return { top: 520, height: 400 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(300)
    w.state.rectShiftY = 0
    w.state.scrollByCalls.length = 0
    w.state.scrollByArgs.length = 0
    // 故意不调用 revealBoxReveal ⇒ activeMeasureSelectorRef.current 保持 ''（新框 handleFocus 没触发 reveal 也兜底）

    w.get().q.backToKeyboard()
    w.advance(800) // 越过 720ms 首查（D-372；仍不 emitKeyboard(300)，模拟 iOS 不发事件）

    const caretY = 520 + w.sr.scalePanelCaretOffset({ panelOffset: 200 - 120, panelBoxHeight: 500, nativeBoxHeight: 400 })
    const expectedDy = bandOf(w.sr, 300 + 46).compute(caretY)
    c.eq(w.get().kb.keyboardHeight, 0, '前置确认：切回键盘后 kb.keyboardHeight 一直为 0（模拟 iOS 不发 onKeyboardHeightChange）')
    c.eq(w.state.scrollByCalls.length, 1, '首拍即借 lastKbHRef=300 + stableBoxSelector 兜底完成 1 次真实校正（旧实现 kbH=0/boxSel 空直接跳过）')
    c.eq(w.state.scrollByCalls[0], expectedDy, '兜底校正增量精确')
    c.ok(w.state.scrollByArgs.every((x) => x.force), '兜底校正同样走 force:true')
  } finally {
    w.cleanup()
  }
})

m.test('B6 首轮快照 null（exec 永不回调走 60ms 兜底）切键盘全程 0 误滚；下一轮恢复查询后正常切换仍精确收敛', (c) => {
  const w = createWorld()
  try {
    w.state.execNeverRespond = true
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.advance(1000)
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 200, height: 24 }
      if (sel === PANEL_BOX) return { top: 120, height: 500 }
      if (sel === NEW_SEL) return { top: 520, height: 400 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.get().q.backToKeyboard()
    w.advance(2000)
    c.eq(w.isOpen(), false, '首轮 60ms 兜底完成切键盘')
    c.eq(w.state.scrollByCalls.length, 0, '快照为 null ⇒ 键盘侧所有拍点全程 0 误滚（拿不到实测偏移绝不瞎滚）')

    w.get().q.openSymbols()
    w.advance(1000)
    w.state.execNeverRespond = false
    w.state.rectShiftY = 0
    w.state.scrollByCalls.length = 0
    w.state.scrollByArgs.length = 0
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.get().q.backToKeyboard()
    w.advance(160)
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0
    w.advance(1600)
    const caretY = 520 + w.sr.scalePanelCaretOffset({ panelOffset: 80, panelBoxHeight: 500, nativeBoxHeight: 400 })
    const expectedDy = bandOf(w.sr, 300 + 46).compute(caretY)
    c.eq(w.state.scrollByCalls.length, 1, '经历一次快照 null 的兜底切换后，下一轮正常切换依然完整执行且精确收敛')
    c.eq(w.state.scrollByCalls[0], expectedDy, '第二轮校正增量精确')
  } finally {
    w.cleanup()
  }
})

m.test('C1a useKeyboardAvoid.scrollBy：非 force 保留 400ms 用户滑动让位，force 穿透；且委托 scrollTo 不被陈旧防抖回写覆盖', (c) => {
  const w = createWorld()
  try {
    w.get().kb.scrollTo(300)
    w.platformScroll(300)
    w.advance(500)
    w.fingerScroll(310)
    w.advance(120) // 防抖 80ms 已过，距用户滚动仅 120ms（在 400ms 窗内）

    const before = w.get().kb.getScrollTop()
    w.get().kb.scrollBy(40) // 非 force
    c.eq(w.get().kb.getScrollTop(), before, '非 force scrollBy 在用户滑动后 400ms 内仍让位不抢屏（D-354 契约不破）')

    w.get().kb.scrollBy(40, { force: true })
    c.eq(w.get().kb.getScrollTop(), before + 40, 'force:true scrollBy 穿透 400ms 窗口立即推进 40px')

    const refBeforeScrollBy = w.get().kb.getScrollTop()
    w.fingerScroll(refBeforeScrollBy + 60)
    const refAfterFinger = w.get().kb.getScrollTop()
    w.advance(10)
    const target = refAfterFinger + 50
    w.get().kb.scrollBy(50, { force: true })
    c.eq(w.get().kb.getScrollTop(), target, 'scrollBy 以最新原生回报位置为基准推进 dy（getScrollTop 立即等于 target）')
    w.advance(300)
    c.eq(w.get().kb.getScrollTop(), target, '300ms 后 getScrollTop 保持 target 不被回写')
    c.eq(w.get().kb.scrollTop, target, '受控 scrollTop state 也收敛到 target（scrollTo 取消陈旧防抖回写 + 下发新值）')
  } finally {
    w.cleanup()
  }
})

m.test('C2 面板侧闭环多拍 + force 穿透：切换前刚摸屏（拍点落在 400ms 窗内）仍能校正；180ms 带内不动，后续拍捕获二次拽屏并收敛', (c) => {
  const w = createWorld()
  try {
    w.emitKeyboard(300)
    w.fingerScroll(200)
    const touchAt = Date.now()
    w.advance(20)
    w.get().q.openSymbols()
    const openAt = Date.now()
    const panelH = w.get().q.panelHeight
    const visibleEnd = 800 - panelH - 8
    const inBandTop = Math.round((44 + visibleEnd - 44) / 2)
    w.state.rectShiftY = 0
    let caretBaseTop = inBandTop
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: caretBaseTop, height: 24 }
      if (sel === PANEL_BOX) return { top: 120, height: 500 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX

    w.advance(200)
    c.eq(w.state.scrollByCalls.length, 0, '180ms 拍光标在可见带内 ⇒ 0 次写入')

    // 在 openAt+200 注入第一次平台拽出带外（晚于 180ms 拍、早于 360ms 拍）
    const outTop1 = visibleEnd + 40
    caretBaseTop = outTop1
    w.advance(170) // 到 openAt+370（360ms 拍已跑；此刻距 touchAt 为 390ms < 400ms 用户滚动窗）
    const expectedDy1 = bandOf(w.sr, panelH).compute(outTop1)
    c.ok(openAt - touchAt === 20 && expectedDy1 !== 0, '前置：360ms 拍执行点距上次用户滚动 <400ms，且第一次漂移越界')
    c.eq(w.state.scrollByCalls.length, 1, '360ms 拍捕获第一次漂移并 force 穿透 400ms 用户滚动窗完成 1 次校正（非 force 必被吞）')
    c.eq(w.state.scrollByCalls[0], expectedDy1, '第一次校正增量与实测越界量逐 px 一致')

    // 450ms 平台二次拽屏：把当前屏幕 caret top 推到 visibleEnd+50
    const screenTop2 = visibleEnd + 50
    caretBaseTop = screenTop2 - w.state.rectShiftY
    w.advance(280) // 到 openAt+650（600ms 拍已跑）
    const expectedDy2 = bandOf(w.sr, panelH).compute(screenTop2)
    c.eq(w.state.scrollByCalls.length, 2, '600ms 拍捕获晚到的平台二次拽屏并补第 2 次校正（证明首拍成功后没有提前收工）')
    c.eq(w.state.scrollByCalls[1], expectedDy2, '第二次校正增量精确')

    w.advance(600) // 越过 880ms 尾拍
    c.eq(w.state.scrollByCalls.length, 2, '880ms 尾拍实测光标已回可见带 dy=0 ⇒ 不再多写，闭环收敛')
    c.ok(w.state.scrollByArgs.every((x) => x.force), '面板侧校正全部走 force:true')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * D 组：源码红线与防回潮静态锁（bare() 去注释后断言代码结构）
 * ======================================================================================== */

m.test('D1 源码锁：backToKeyboard 内 setOpen(false) 只在 performBackToKeyboard 中出现一次；!snap（或锚点不符）只延后复查不写；多拍常量字面量保留', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const bStart = dock.indexOf('const backToKeyboard = useCallback')
  const bEnd = dock.indexOf('const closePanel = useCallback')
  c.ok(bStart > 0 && bEnd > bStart, '定位 backToKeyboard 源码段')
  const backBody = dock.slice(bStart, bEnd)
  c.eq(backBody.split('setOpen(false)').length - 1, 1, 'backToKeyboard 去注释代码中 setOpen(false) 仅出现 1 次')
  c.ok(backBody.indexOf('const performBackToKeyboard = () =>') < backBody.indexOf('setOpen(false)') &&
    backBody.indexOf('setOpen(false)') < backBody.indexOf('capturePanelCaretOffset(performBackToKeyboard)'),
    '顺序：performBackToKeyboard 定义（含唯一 setOpen(false)）在前，末尾 capturePanelCaretOffset(performBackToKeyboard) 回调后才执行卸载')
  c.ok(backBody.includes('PRE_SWAP_CAPTURE_TIMEOUT_MS'), 'backToKeyboard 带 60ms 兜底超时定时器')
  c.ok(backBody.includes('if (!openRef.current || preSwapBusyRef.current) return'), 'backToKeyboard 防重入与已关闭守卫')

  const iKb = dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback')
  const kbBody = dock.slice(iKb, dock.indexOf('const publishPanel = useCallback'))
  c.ok(!/if\s*\(\s*!snap\s*\)\s*return\b/.test(kbBody), '键盘侧快照暂缺不再裸 return 断链')
  c.ok(kbBody.includes('if (!snap || snap.pos !== posRef.current) { armNext(KEYBOARD_CARET_CORRECT_POLL_MS); return }'), '键盘侧 !snap 或锚点不符分支只延后再查、不写（D-373）')
  c.ok(kbBody.includes('kbRef.current.keyboardHeight > 0 ? kbRef.current.keyboardHeight : lastKbHRef.current'), '键盘高回退 lastKbHRef.current')
  c.ok(kbBody.includes('KEYBOARD_CARET_CORRECT_FIRST_MS') && kbBody.includes('KEYBOARD_CARET_CORRECT_DEADLINE_MS') && kbBody.includes('kbRef.current.scrollBy(dy, { force: true })'),
    'D-370：单次校正带首查/封顶节拍并用 force scrollBy')
  c.ok((kbBody.match(/kbRef\.current\.scrollBy\(/g) || []).length === 1 && !kbBody.includes('runBeat'), 'D-370：键盘侧只有一处 scrollBy（写完收工，不补拍）')
  const timerIdx = kbBody.indexOf('setTimeout(')
  const freshIdx = kbBody.indexOf('const querySel = activeMeasureSelectorRef.current || stableSel')
  c.ok(timerIdx > 0 && freshIdx > timerIdx, '保留 M271 E1：选择器在 setTimeout 回调内现读')
  c.ok(read('src/lib/use-symbol-dock.ts').includes('PANEL_CARET_CORRECT_DELAYS_MS = [180, 360, 600]') && read('src/lib/use-symbol-dock.ts').includes('KEYBOARD_CARET_CORRECT_FIRST_MS = 720'), '常量字面量保持（面板多拍 / 键盘单次首查 720＝D-372 原生落定后）')

  const iPanel = dock.indexOf('const schedulePanelCaretCorrect = useCallback')
  const panelBody = dock.slice(iPanel, dock.indexOf('const capturePanelCaretOffset = useCallback'))
  c.ok(panelBody.includes('PANEL_CARET_CORRECT_EXTRA_DELAYS_MS') && panelBody.includes('PANEL_CORRECT_MAX_WRITES'), '面板侧多拍跑完追加尾拍且限制最大写入次数')
  c.ok(panelBody.includes('kbRef.current.scrollBy(dy, { force: true })'), '面板侧校正用 force scrollBy')

  const ka = bare('src/lib/use-keyboard-avoid.ts')
  const sStart = ka.indexOf('const scrollBy = useCallback')
  const sBody = ka.slice(sStart, sStart + 600)
  c.ok(ka.includes('scrollBy: (dy: number, opts?: { force?: boolean }) => void'), 'KeyboardAvoid 接口 scrollBy 支持可选 force 参数')
  c.ok(sBody.includes('if (!opts?.force && Date.now() - lastUserScrollAtRef.current < 400) return'), '非 force 保留 400ms 用户滑屏让位，force 跳过')
  c.ok(sBody.includes('scrollTo(next)') && !sBody.includes('setScrollTop(next)'), 'scrollBy 委托 scrollTo（同值微推 + 清陈旧防抖定时器）')
})

export default m
