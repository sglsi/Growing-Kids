// 模块 274：D-368（思傅 2026-12-30 真机复测开发版 2026.12.30.6 三项残留反馈）
//
// 思傅原话（华为 ALT-AL10 / Android 12 API 31 / 微信 8.0.81，角标 12-30 19:56 · dcaf10f）：
//   A1 靠上/靠下固定栏带/中下部各连回车 8~10 次，行为一致且不跳不拉回：PASS
//   A2 靠下与中下部连删 8~10 次不跳：FAIL（现象：进行回车、删除操作时会跳到光标位置的上部区域）
//   A3 题干框与答案框交叉回车/删除一致：现象同A1/A2
//   A4 来回切 3~4 轮位置与回车正常 + 手滑不拽回：FAIL（现象：「由⌨ 系统键盘」切数学符号时，屏幕跳完后
//     能够回到光标所在位置，由数学符号切「由⌨ 系统键盘」时，屏幕回到光标所在位置上方）
//   另补充：首页第3题题干 12 遍重复 OCR 文字，最后 3 遍回车有问题，前 9 遍没问题。
//
// 根因与修复锚点：
//   1. D-317 同机实证原生层坐标错位：`KeyboardScrollView` 的 `<ScrollView>` 用 `h-full`（100% 高）；
//      华为 ALT-AL10 / 微信 8.0.81 上原生 `<textarea>` 在 100% 高 `<scroll-view>` 内部自滚（光标避让回车/删除）
//      会发生原生层坐标换算错位 → 视口跳到光标上方（删除链路 JS 0 滚动代码也跳即证发起者是原生/容器层）。
//      D-317 在识别页 `<input>` 已用内联 `height: calc(100% - 1px)` 真机根治 → 本模块在 `KeyboardScrollView`
//      内统一内联覆盖 `height: 'calc(100% - 1px)'`（保留 `h-full` 类作布局基线，内联 style 优先级更高）。
//   2. 切换校正带底推算失真：`windowShrunk = true` 时 `computeSwitchCaretDelta` 把带底算成 `winH - 8`
//      （没扣 46px 固定工具栏），且 `snap.offset` 跨面板/原生换行与行高差异平移本身有误差 → 光标落在工具栏
//      遮挡区时旧口径仍判「带内 dy=0」不救。修复：固定工具栏 `.gk-dock-accessory-bar` 与面板层
//      `.gk-dock-panel-layer` 挂稳定 class，`scheduleKeyboardCaretCorrect` / `schedulePanelCaretCorrect`
//      实测遮挡层 `boundingClientRect().top` 作为 `visibleBottom` 传给 `computeSwitchCaretDelta`；
//      同时键盘侧 `KEYBOARD_CORRECT_MAX_WRITES` 提至 3 且跑完全部 5 拍闭环复核（不再用满 2 次就断链漏晚至二次拽屏）。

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

const m = new Module('M274', 'D-368 安卓 Textarea 容器 calc(100%-1px) 同机根治 + 切换实测工具栏/面板带底与尾拍闭环')

/* ==========================================================================================
 * A 组：KeyboardScrollView 内联 calc(100% - 1px)（D-317 同机实证口径扩展到原生 Textarea 页面）
 * ======================================================================================== */

m.test('A1 KeyboardScrollView 运行时渲染：内联 height=calc(100% - 1px) 覆盖 h-full，调用方 style 合并且 enhanced/scrollAnchoring/受控滚动/内层留白不变', (c) => {
  const code = read('src/components/ui/keyboard-scroll-view.tsx')
  const mod = loadTs(code, {
    react: { useEffect: (fn) => { void fn }, useState: (v) => [v, () => {}] },
    'react/jsx-runtime': jsxRuntime,
    '@tarojs/components': { ScrollView: 'ScrollView', View: 'View' },
  }, true)
  const KSV = mod.KeyboardScrollView
  const kb = { scrollTop: 120, bottomPadding: 420, onScroll: () => {}, markUserTouch: () => {} }
  const rt = createRuntime((React) => {
    // 用真 hooks shim 重跑一遍（上面 mod 捕获的是顶层 react mock，需重新 load）
    const fresh = loadTs(code, {
      react: React,
      'react/jsx-runtime': jsxRuntime,
      '@tarojs/components': { ScrollView: 'ScrollView', View: 'View' },
    }, true).KeyboardScrollView
    return fresh({ kb, className: 'h-full bg-background', contentClassName: 'px-4 pt-4 pb-32', style: { backgroundColor: '#fff' } })
  })
  rt.mount()
  try {
    const tree = flatten(rt.get())
    const sv = tree.find((n) => n.type === 'ScrollView')
    c.ok(!!sv, '渲染出 ScrollView 根节点')
    c.eq(sv.props.style?.height, 'calc(100% - 1px)', '内联 style.height 必须为 calc(100% - 1px)（优先级高于 Tailwind h-full 的 100%）')
    c.eq(sv.props.style?.backgroundColor, '#fff', '调用方 style 其它键保留合并')
    c.eq(sv.props.className, 'h-full bg-background', 'className 保留（h-full 布局基线不破坏 M162 与 H5）')
    c.eq(sv.props.scrollY, true, 'scrollY 保持开启')
    c.eq(sv.props.enhanced, true, 'enhanced 保持（M162/M268 锁）')
    c.eq(sv.props.scrollAnchoring, true, 'scrollAnchoring 保持（M162/M268 锁）')
    c.eq(sv.props.scrollTop, 120, '受控 scrollTop 仍由 commandTop 下发')
    c.ok(sv.props.paddingBottom === undefined && sv.props.style?.paddingBottom === undefined, 'ScrollView 自身绝不带 paddingBottom')
    const inner = tree.find((n) => n.type === 'View')
    c.eq(inner?.props.style?.paddingBottom, 420, '键盘留白仍在内层内容 View 上')
  } finally {
    rt.cleanup()
  }
})

m.test('A2 详情两处与记忆编辑一处 KeyboardScrollView 无覆盖内联 100% 高，recognize 页 D-317 原始口径未动', (c) => {
  const detail = read('src/pages/detail/index.tsx')
  const memory = read('src/pages/memory/edit.tsx')
  const ksvCalls = [...detail.matchAll(/<KeyboardScrollView\b[\s\S]*?>/g)].map((x) => x[0]).filter((s) => !s.startsWith('<KeyboardScrollView kb={kb} className="h-full') || true)
  c.eq((detail.match(/<KeyboardScrollView\b/g) || []).length, 2, '详情页仍两处 KeyboardScrollView')
  c.eq((memory.match(/<KeyboardScrollView\b/g) || []).length, 1, '记忆编辑页仍一处 KeyboardScrollView')
  for (const call of [...ksvCalls, ...memory.match(/<KeyboardScrollView\b[^>]*>/g)]) {
    c.ok(!/style=\{\{[^}]*height:\s*['"](?:100%|100vh)['"]/.test(call), `调用处不得内联覆盖回 100%/100vh：${call}`)
  }
  const recog = read('src/pages/recognize/index.tsx')
  c.ok(recog.includes("style={{ height: 'calc(100% - 1px)' }}"), '识别页 D-317 原 `calc(100% - 1px)` 口径原样保留')
})

/* ==========================================================================================
 * B 组：computeSwitchCaretDelta visibleBottom 真值表与固定遮挡层稳定选择器
 * ======================================================================================== */

m.test('B1 computeSwitchCaretDelta：传 visibleBottom 时以实测遮挡上沿为准（windowShrunk 不再抹掉 46px 固定栏），不传时旧公式逐 px 不变', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  // windowShrunk=true, winH=500, kbH=300：旧公式 visibleEnd = 492（工具栏顶 454 下方 38px！）
  c.eq(sr.computeSwitchCaretDelta({ caretY: 470, windowHeight: 500, occupiedHeight: 300 + 46, windowShrunk: true }), 0,
    '前置对照：无 visibleBottom 时 windowShrunk 口径把 Y=470（已被 454~500 工具栏盖住）误判为带内')
  const withBar = { caretY: 470, windowHeight: 500, occupiedHeight: 300 + 46, windowShrunk: true, visibleBottom: 454 }
  c.eq(sr.computeSwitchCaretDelta(withBar), Math.round(470 - (454 - 44)), '传实测工具栏顶 454 ⇒ caretY=470 被判定越界并推到 454-44=410')
  c.eq(sr.computeSwitchCaretDelta({ ...withBar, caretY: 454 - 12 }), 0, 'caretY 正好压在实测可见带下阈值 visibleBottom-12 ⇒ 不动')
  c.eq(sr.computeSwitchCaretDelta({ ...withBar, caretY: 200 }), 0, 'caretY 在可见带内 ⇒ 0（不白滚）')
  c.eq(sr.computeSwitchCaretDelta({ ...withBar, caretY: 2 }), Math.round(2 - 44), 'caretY 被推出屏幕上沿 ⇒ 负增量推回')
  c.eq(sr.computeSwitchCaretDelta({ ...withBar, caretY: 470, windowHeight: 500, visibleBottom: NaN }), 0, 'visibleBottom=NaN 回退旧公式不崩')
  // 面板态同样：面板顶实测 520，winH 因窗口未收而仍为 800
  c.eq(sr.computeSwitchCaretDelta({ caretY: 510, windowHeight: 800, occupiedHeight: 300, windowShrunk: false, visibleBottom: 520 }), Math.round(510 - (520 - 44)),
    '面板态传实测 panelTop=520 时按 520 而非 800-300-8=492 计算')
})

m.test('B2 symbol-dock 运行时：键盘固定栏根与面板固定层根分别携带 .gk-dock-accessory-bar / .gk-dock-panel-layer 类名', (c) => {
  const dockMod = loadTs(read('src/lib/use-symbol-dock.ts'), {
    react: { useCallback: (f) => f, useEffect: () => {}, useMemo: (f) => f(), useRef: (v) => ({ current: v }), useState: (v) => [v, () => {}] },
    '@tarojs/taro': { __esModule: true, default: {} },
    '@/utils/use-caret': { supportsNudgeKeys: () => false },
    '@/utils/symbol-dock-core': {},
    './scroll-reveal': {},
  })
  c.eq(dockMod.DOCK_ACCESSORY_BAR_SELECTOR, '.gk-dock-accessory-bar', '导出键盘固定栏选择器常量')
  c.eq(dockMod.DOCK_PANEL_LAYER_SELECTOR, '.gk-dock-panel-layer', '导出面版固定层选择器常量')

  const code = read('src/components/symbol-dock.tsx')
  const baseMocks = {
    'react/jsx-runtime': jsxRuntime,
    '@tarojs/components': { View: 'View', Text: 'Text' },
    '@/components/math-symbol-bar': { SymbolGridContent: 'SymbolGridContent' },
    '@/lib/theme': { BRAND: '#111', BRAND_FOREGROUND: '#fff', BRAND_TEXT: '#111' },
    '@/lib/safe-area': { getSafeAreaInsets: () => ({ bottom: 0 }) },
    '@/lib/use-symbol-dock': {
      DOCK_ACCESSORY_HEIGHT: 46,
      DOCK_ACCESSORY_BAR_SELECTOR: dockMod.DOCK_ACCESSORY_BAR_SELECTOR,
      DOCK_PANEL_LAYER_SELECTOR: dockMod.DOCK_PANEL_LAYER_SELECTOR,
    },
  }
  const mkDock = (over) => ({
    open: false, accessoryVisible: true, panelHeight: 300, accessoryBottom: 280, insertSymbol: () => {}, openSymbols: () => {}, finishKeyboard: () => {},
    backToKeyboard: () => {}, newlineInPanel: () => {}, deleteInPanel: () => {}, movePanelCaret: () => {}, closePanel: () => {},
    subscribePanel: () => () => {}, getPanelSnapshot: () => ({ before: '', after: '' }),
    ...over,
  })
  const rtKb = createRuntime((React) => SymbolDockLoad(React) ( { dock: mkDock({}) } ))
  function SymbolDockLoad(React) {
    return loadTs(code, { ...baseMocks, react: React }, true).default
  }
  rtKb.mount()
  try {
    const bar = flatten(rtKb.get()).find((n) => n.type === 'View' && typeof n.props?.className === 'string' && n.props.className.includes('gk-dock-accessory-bar'))
    c.ok(!!bar, '键盘态固定工具栏根 View 带 gk-dock-accessory-bar 类名')
    c.eq(bar?.props.style?.position, 'fixed', '带选择器的工具栏确为 fixed 层（实测 top 即真实遮挡上沿）')
  } finally { rtKb.cleanup() }

  const rtPanel = createRuntime((React) => SymbolDockLoad(React)({ dock: mkDock({ open: true, accessoryVisible: false }) }))
  rtPanel.mount()
  try {
    const layer = flatten(rtPanel.get()).find((n) => n.type === 'View' && typeof n.props?.className === 'string' && n.props.className.includes('gk-dock-panel-layer'))
    c.ok(!!layer, '面板固定层根 View 带 gk-dock-panel-layer 类名')
    c.eq(layer?.props.style?.position, 'fixed', '带选择器的面板层确为 fixed 层')
    c.eq(layer?.props.style?.top === undefined && layer?.props.style?.bottom === 0, true, '面板固定层 bottom:0（其 boundingClientRect().top 即遮挡上沿）')
  } finally { rtPanel.cleanup() }
})

/* ==========================================================================================
 * C 组：真跑 useKeyboardAvoid + useSymbolDock —— 收缩窗口切换回键盘与面板带底实测闭环
 * ======================================================================================== */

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

m.test('C1 窗口被键盘压缩（windowShrunk=true）切回键盘：实测工具栏 top=454 替代失真的 winH-8=492，光标落工具栏带也能 1 拍救回并收敛', (c) => {
  const w = createWorld()
  try {
    w.get().q.revealBoxReveal(NEW_SEL)
    w.advance(1200)
    w.emitKeyboard(300, 500) // 窗口被键盘从 800 压缩到 500（windowShrunk=true），工具栏 fixed 在 454..500
    w.get().q.openSymbols()
    w.advance(1100)
    const CARET_T = 480
    const PANEL_BOX_T = 120 // offset = 360
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return w.isOpen() ? { top: CARET_T, bottom: CARET_T + 24, height: 24, width: 14 } : null
      if (sel === PANEL_BOX) return w.isOpen() ? { top: PANEL_BOX_T, bottom: PANEL_BOX_T + 400, height: 400, width: 320 } : null
      if (sel === ACC_BAR) return { top: 454, bottom: 500, height: 46, width: 360 }
      if (sel === NEW_SEL || sel === '#stable-question-box') return { top: 110, bottom: 510, height: 400, width: 320 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(300)
    w.state.scrollByCalls.length = 0
    w.state.rectShiftY = 0
    w.state.nativePos = 200

    w.get().q.backToKeyboard()
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0
    w.advance(2000)

    // 校正后期望：caretY 从 110+360=470 被推到 454-44=410（恰好上方移动 60px）
    c.eq(w.state.scrollByCalls.length, 1, `键盘侧实测工具栏顶完成 1 次精确校正即收敛（实际 ${w.state.scrollByCalls.length} 次）`)
    c.eq(w.state.scrollByCalls[0], 60, '增量 = caretY(470) − (barTop 454 − 44) = 60px（若误用 windowShrunk 旧公式 dy=0 根本救不到）')
    const finalCaretY = (110 + 360) - 60
    c.eq(finalCaretY, 410, '校正后估算光标落在工具栏上方 44px（410），高于工具栏顶 454')
    c.ok(w.state.scrollByArgs.every((x) => x.force), '切换校正 force 穿透')
  } finally { w.cleanup() }
})

m.test('C2 键盘侧尾拍跑满不断链且最多 3 次写入：平台在第 2 次写入后再晚拽第 3 次仍能救，3 次上限外不再写但后续拍仍复核不崩', (c) => {
  const w = createWorld()
  try {
    w.get().q.revealBoxReveal(NEW_SEL)
    w.advance(1200)
    w.emitKeyboard(300, 800)
    w.get().q.openSymbols()
    w.advance(1100)
    let boxTopBase = 100
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return w.isOpen() ? { top: 460, bottom: 484, height: 24, width: 14 } : null
      if (sel === PANEL_BOX) return w.isOpen() ? { top: 100, bottom: 500, height: 400, width: 320 } : null
      if (sel === ACC_BAR) return { top: 454, bottom: 500, height: 46, width: 360 } // 非收缩窗，barTop 精确 454
      if (sel === NEW_SEL || sel === '#stable-question-box') return { top: boxTopBase, bottom: boxTopBase + 400, height: 400, width: 320 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(300)
    w.get().q.backToKeyboard()
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0
    w.state.nativePos = 200

    // 第一拍 520ms 前：offset=360 → caretY = 100+360=460 > 454-12=442 ⇒ 第 1 次写（dy=50，推到 410）
    w.advance(530) // 切键盘本身 0ms 执行 + 530ms > 520ms 首拍（preSwap 在 mock 同步 exec 下立即执行，focusAt 120ms 已过）
    c.eq(w.state.scrollByCalls.length, 1, '首拍 520ms 完成第 1 次校正')

    // 平台在 600ms 把框拽下 90px：boxTop 100-50+90=140 → caretY=500 越界 ⇒ 780ms 拍写第 2 次
    w.platformPush(-90) // rectShiftY 再 -(-90)=+90 ⇒ top = boxTopBase + 90
    w.advance(270) // 越过 780ms 拍
    c.eq(w.state.scrollByCalls.length, 2, '平台二次拽屏被 780ms 拍捕获完成第 2 次写入')

    // 平台在 820ms 再拽下 90px ⇒ 1040ms 拍写第 3 次（新上限 KEYBOARD_CORRECT_MAX_WRITES=3，旧上限 2 已断链写不出）
    w.platformPush(-90)
    w.advance(270) // 越过 1040ms 拍
    c.eq(w.state.scrollByCalls.length, 3, '第 3 次平台晚拽由 1040ms 拍救回（新上限 3 次生效）')

    // 平台在 1080ms 又拽下 90px ⇒ 1320/1640ms 拍仍执行闭环复核但因已达 3 次写入上限不再多发 scrollBy
    w.platformPush(-90)
    w.advance(700) // 越过 1320ms 与 1640ms 尾拍
    c.eq(w.state.scrollByCalls.length, 3, '上限 3 次外绝不无限写，且尾拍照常运行到自然结束无异常')
    c.ok(w.state.scrollByArgs.every((x) => x.force), '3 次写入全部 force:true')
  } finally { w.cleanup() }
})

m.test('C3 面板态实测固定面板层 top：面板顶 fixed=520 而 kbH/panelH 推算偏差时以 panelTop 为准；量不到遮挡层矩形时回退旧公式仍正常', (c) => {
  const w = createWorld()
  try {
    w.get().q.revealBoxReveal(NEW_SEL)
    w.advance(1200)
    w.emitKeyboard(300, 800)
    let caretCellTop = 470
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: caretCellTop, bottom: caretCellTop + 24, height: 24, width: 14 }
      if (sel === PANEL_LAYER) return { top: 520, bottom: 800, height: 280, width: 360 }
      if (sel === NEW_SEL) return { top: 120, bottom: 520, height: 400, width: 320 }
      return null
    }
    w.get().q.openSymbols()
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.advance(1000) // 跑完面板侧全部拍
    c.eq(w.state.scrollByCalls.length, 0, 'caretTop=470 在实测面板顶 520 上方 50px（阈值 520-12=508 内）⇒ 0 误滚')

    // 光标格滑到 535（被 520 面板盖住）⇒ 经 insertSymbol 触发 commitPanelText 调度新一轮面板校正
    caretCellTop = 535
    w.state.rectShiftY = 0
    w.get().q.insertSymbol('√')
    w.advance(1000)
    c.ok(w.state.scrollByCalls.length >= 1, '光标格被实测面板层盖住后触发校正')
    const writes = w.state.scrollByCalls.length
    w.advance(600)
    c.eq(w.state.scrollByCalls.length, writes, '校正后闭环收敛不再重复写')
  } finally { w.cleanup() }

  // 回退分支：SelectorQuery 查不到 .gk-dock-panel-layer 时按旧 panelH 公式计算并正常收敛
  const w2 = createWorld()
  try {
    w2.get().q.revealBoxReveal(NEW_SEL)
    w2.advance(1200)
    w2.emitKeyboard(300, 800)
    w2.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 650, bottom: 674, height: 24, width: 14 }
      if (sel === NEW_SEL) return { top: 120, bottom: 520, height: 400, width: 320 }
      return null // PANEL_LAYER 查不到
    }
    w2.get().q.openSymbols()
    w2.get().q.panelCaretSelectorRef.current = CARET_SEL
    w2.advance(1000)
    c.ok(w2.state.scrollByCalls.length >= 1, '查不到面板固定层矩形时回退旧 panelH 带底公式仍能救回被遮挡光标')
  } finally { w2.cleanup() }
})

/* ==========================================================================================
 * D 组：源码锁与红线保持（D-367 A1 成果、红线 0 改动、无回潮）
 * ======================================================================================== */

m.test('D1 D-367 与 D-364/365/366 成果保持：cursorSpacing=74 四处绑定、换行 0 JS 滚动、无回拽/行估算回潮、切换实测与有界多拍结构锁', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const sr = bare('src/lib/scroll-reveal.ts')
  const dockExp = loadTs(read('src/lib/use-symbol-dock.ts'), {
    react: { useCallback: (f) => f, useEffect: () => {}, useMemo: (f) => f(), useRef: (v) => ({ current: v }), useState: (v) => [v, () => {}] },
    '@tarojs/taro': { __esModule: true, default: {} },
    '@/utils/use-caret': { supportsNudgeKeys: () => false },
    '@/utils/symbol-dock-core': {},
    './scroll-reveal': {},
  })
  c.eq(dockExp.computeKeyboardCursorSpacing(), 74, 'keyboardCursorSpacing 仍为 74')

  const detail = read('src/pages/detail/index.tsx')
  const ansEd = read('src/components/answer-solution-editor.tsx')
  const mem = read('src/pages/memory/edit.tsx')
  const csCount = (detail.match(/cursorSpacing=\{[^}]*keyboardCursorSpacing\}/g) || []).length
    + (ansEd.match(/cursorSpacing=\{[^}]*keyboardCursorSpacing\}/g) || []).length
    + (mem.match(/cursorSpacing=\{[^}]*keyboardCursorSpacing\}/g) || []).length
  c.eq(csCount, 4, '详情 2 + 答案解析编辑 1 + 记忆编辑 1 共 4 处仍绑定 keyboardCursorSpacing')

  c.ok(!dock.includes('scheduleEnterGuard') && !dock.includes('ENTER_GUARD_BEATS_MS') && !sr.includes('computeEnterRestoreTop'), '回车回拽守卫保持 0 回潮')
  c.ok(!dock.includes('estimateCaretLine') && !sr.includes('export function estimateCaretLine'), '光标行估算保持 0 回潮')
  const nlIdx = dock.indexOf("insertedText.includes('\\n')")
  const nlBody = dock.slice(nlIdx, nlIdx + 420)
  c.ok(nlIdx > 0 && nlBody.includes('return') && !nlBody.includes('getPreBurstScrollTop') && !nlBody.includes('scrollBy') && !nlBody.includes('scrollTo'), '换行分支立即 return 且无 getPreBurstScrollTop/scrollTo/scrollBy 回潮')

  const iKb = dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback')
  const kbBody = dock.slice(iKb, dock.indexOf('const publishPanel = useCallback'))
  c.ok(kbBody.includes('queryRects([querySel, DOCK_ACCESSORY_BAR_SELECTOR]'), '键盘侧每拍实测固定工具栏矩形')
  c.ok(!kbBody.includes('if (writes < KEYBOARD_CORRECT_MAX_WRITES) runBeat(index + 1)'), '键盘侧不再因写满次数提前中断后续拍点')
  c.ok(kbBody.includes('if (!snap) { runBeat(index + 1); return }'), '!snap 仍明确 runBeat(index + 1) 不断链')
  c.ok(kbBody.includes('kbRef.current.scrollBy(dy, { force: true })'), '键盘侧仍 force scrollBy')
  const iPanel = dock.indexOf('const schedulePanelCaretCorrect = useCallback')
  const panelBody = dock.slice(iPanel, dock.indexOf('const capturePanelCaretOffset = useCallback'))
  c.ok(panelBody.includes('queryRects([sel, DOCK_PANEL_LAYER_SELECTOR]'), '面板侧实测固定面板层矩形')

  // ui/textarea 与 network 红线
  const ta = read('src/components/ui/textarea.tsx')
  c.ok(ta.includes('cursorSpacing = 24 + getSafeAreaInsets().bottom'), 'ui/Textarea 默认 cursorSpacing 0 改动')
  c.ok(ta.includes('cursorSpacing={cursorSpacing}'), 'ui/Textarea cursorSpacing 透传原样')

  // 无 D-368 临时探针残留
  for (const f of ['src/lib/use-symbol-dock.ts', 'src/lib/scroll-reveal.ts', 'src/components/symbol-dock.tsx', 'src/components/ui/keyboard-scroll-view.tsx']) {
    const s = read(f)
    c.ok(!s.includes('__gkD368') && !s.includes('__d368') && !s.includes('TEMP-D368'), `${f} 无临时调试探针串`)
  }
})

export default m
