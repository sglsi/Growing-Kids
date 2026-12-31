// 模块 279：D-373（思傅 2026-12-31 对 `2026.12.31.3` 的真机回执）
//
// 思傅原话：
//   「当前回车的问题基本解决……点文本框当前不跳开头了；⌨ 系统键盘和数学符号切换时的故障现象现在应该摸清了：
//     比如说你在这个位置进行了回车/删除操作，两者切换的时候会回到光标所在位置，但如果你只是将光标点击放在
//     这个地方，并没有进行操作，此时再进行切换时，会回到之前操作过的地方」
//
// 根因（因果链，全部可从既有真机日志的时间量级推出）：
//  - 面板点字（`selectPanelPos` → `commitPanelPos`）会作废缓存快照并重排 Panel 拍点（180/360/600/880ms）；
//  - 真机面板 2000+ 节点时 SelectorQuery ~380ms 才回来（LOG: 97145 dock.open → 98406 kb.by，拍点 880ms + 查询 ~380ms）；
//  - 点完字立刻切回键盘时缓存还是空的，而 D-372 的 `backToKeyboard` 对「缓存缺失」也只给 60ms 兜底 ⇒ 必超时
//    ⇒ snap=null ⇒ `scheduleKeyboardCaretCorrect` 全程空转 0 写 ⇒ 视口停在上次操作（回车/删除）的位置；
//  - 做过回车/删除时滚动位本来就在该处（且缓存早已落定）⇒ 切换「正常」，正是思傅观察到的分叉。
//
// 修法（D-373，`src/lib/use-symbol-dock.ts` 单文件）：
//  1. 快照与锚点绑定：`swapCaretOffsetRef = { offset, boxHeight, at, pos }`；
//     面板拍点回调先在校验锚点（`posRef.current !== measuredPos` 则作废）、写回时带 `pos: measuredPos`；
//     `capturePanelCaretOffset` 命中要求 `cached.pos === posAtCapture`，现场实测回写也带 `pos: posAtCapture`；
//     键盘侧 tick 取快照同样校验 `snap.pos === posRef.current`。
//  2. 切回键盘的兜底超时按「缓存是否可用」分流：命中（同锚点）仍 60ms 同步快路；缺失/锚点不符改等实测回调
//     （`PRE_SWAP_CAPTURE_WAIT_MS = 1100`，D-375 由 700 上调）——量到即按点击处校正，仍量不到才兜底切换（不卡死、不误校正）。
//
// 本模块锁：常量/类型/埋点/写回校验/命中校验/超时分流 + 行为（点字立刻切换会等实测并按点击处校正；
// 点字后等一拍再切走同步快路；锚点不符的快照绝不当命中；实测超时兜底不卡死）。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const m = new Module('M279', 'D-373 切换快照与锚点绑定（pos）+ 缓存缺失时等面板实测（1100ms，D-375 由 700 上调）不再 60ms 放弃')

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
}
function bare(rel) {
  return read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}
function loadTs(code, mocks) {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const mod = { exports: {} }
  new Function('exports', 'require', 'module', js)(mod.exports, (id) => {
    if (id in mocks) return mocks[id]
    throw new Error('未 mock 的依赖: ' + id)
  }, mod)
  return mod.exports
}

/** 有界假 React + 可控假时钟（含 Date.now 与 setTimeout） */
function createRuntime(renderFn) {
  let now = 100000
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
    mount() {
      try { flush() } catch (err) { this.cleanup(); throw err }
    },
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

const WIN_H = 800
const NATIVE_BOX = '#q-box'
const NATIVE_BOX_TOP = 420
const BAR = '.gk-dock-accessory-bar'
const PANEL_BOX = '#dke373-box'
const CARET_END = '.dke373-s-5' // 「上次操作过」（回车/删除）的光标槽：offset 80（top 180 − 100）
const CARET_TAP = '.dke373-s-2' // 「只点了光标」的新位置槽：offset 40（top 140 − 100）

/**
 * 构建切换场景世界（真跑 useKeyboardAvoid + useSymbolDock）：
 *  - 选择器矩形按「内容坐标 − 原生滚动位」换算成屏幕坐标（fixed 遮挡层不随滚动平移）；
 *  - SelectorQuery.exec 用 `execDelayMs` 异步回调（模拟真机面板 2000+ 节点 ~380ms 的桥延迟）；
 *  - scrollBy 记录 dy / force；scrollTo 24ms 后回 onScroll 回声。
 */
function createWorld(opts = {}) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: opts.text || '第一行已知条件甲\n第二行推导过程乙\n第三行目标结论丙\n第四行补充说明丁\n第五行结尾戊',
    nativePos: 0,
    scrollToCalls: [],
    scrollByCalls: [],
    scrollByArgs: [],
    resolveRect: null,
    execDelayMs: 0,
  }
  const fixedSelector = (sel) => sel === BAR || sel === '.gk-dock-panel-layer'
  const taroMock = {
    hideKeyboard: () => {},
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: WIN_H }),
    getWindowInfo: () => ({ windowHeight: WIN_H }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      const ops = []
      const q = {
        select(sel) {
          return {
            boundingClientRect(cb) {
              ops.push({ sel, cb })
              return q
            },
          }
        },
        exec(cb) {
          const run = () => {
            const out = ops.map((op) => {
              const raw = state.resolveRect ? state.resolveRect(op.sel) : null
              const r = raw
                ? (fixedSelector(op.sel)
                  ? { ...raw, bottom: raw.bottom ?? raw.top + (raw.height || 0) }
                  : {
                      ...raw,
                      top: raw.top - state.nativePos,
                      bottom: (typeof raw.bottom === 'number' ? raw.bottom : raw.top + (raw.height || 0)) - state.nativePos,
                    })
                : null
              if (typeof op.cb === 'function') op.cb(r ? { ...r } : null)
              return r ? { ...r } : null
            })
            if (typeof cb === 'function') cb(out)
            return out
          }
          if (state.execDelayMs > 0) {
            setTimeout(() => { run(); rt.rerender() }, state.execDelayMs)
            return []
          }
          return run()
        },
      }
      return q
    },
  }

  const rt = createRuntime((React) => {
    const uc = loadTs(read('src/utils/use-caret.ts'), {
      react: React,
      '@tarojs/taro': { default: taroMock },
      './caret-decision': cd,
    })
    const kbMod = loadTs(read('src/lib/use-keyboard-avoid.ts'), {
      react: React,
      '@tarojs/taro': { default: taroMock },
      './scroll-reveal': sr,
    })
    const dockMod = loadTs(read('src/lib/use-symbol-dock.ts'), {
      react: React,
      '@tarojs/taro': { default: taroMock },
      './use-keyboard-avoid': kbMod,
      './scroll-reveal': sr,
      '@/utils/use-caret': { supportsNudgeKeys: uc.supportsNudgeKeys, keyboardOpRefocusDelayMs: uc.keyboardOpRefocusDelayMs },
      '@/utils/symbol-dock-core': core,
    })
    const kb = kbMod.useKeyboardAvoid()
    const qCaret = uc.useCaret()
    const kbBridge = {
      get keyboardHeight() { return kb.keyboardHeight },
      reportBottomOverlay: (h) => kb.reportBottomOverlay(h),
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
        setTimeout(() => {
          state.nativePos = top
          kb.onScroll({ detail: { scrollTop: top } })
          rt.rerender()
        }, 24)
      },
      scrollBy: (dy, o) => {
        const before = kb.getScrollTop()
        state.scrollByCalls.push(dy)
        state.scrollByArgs.push({ dy, force: !!(o && o.force) })
        kb.scrollBy(dy, o)
        const after = kb.getScrollTop()
        if (after !== before) {
          state.nativePos += after - before
          kb.onScroll({ detail: { scrollTop: state.nativePos } })
        }
      },
    }
    const q = dockMod.useSymbolDock({
      caret: qCaret,
      read: () => state.text,
      write: (next) => { state.text = next },
      onDirty: () => {},
      kb: kbBridge,
      stableBoxSelector: NATIVE_BOX,
    })
    state.kb = kb
    state.q = q
    return { kb, q, dockMod }
  })
  rt.mount()

  return {
    state,
    get: () => rt.get(),
    advance: (ms) => rt.advance(ms),
    emitKeyboard(h) { kbListeners.forEach((cb) => cb({ height: h })); rt.rerender() },
    resetCalls() { state.scrollToCalls.length = 0; state.scrollByCalls.length = 0; state.scrollByArgs.length = 0 },
    cleanup: () => rt.cleanup(),
  }
}

/** 面板切换场景的标准矩形表（面板层不给矩形 ⇒ 面板拍点 dy=0，不会挪动原生位，避免干扰键盘侧断言） */
function rectsFor(caretSel, caretTop) {
  return (sel) => {
    if (sel === caretSel) return { top: caretTop, bottom: caretTop + 24, height: 24, width: 14 }
    if (sel === PANEL_BOX) return { top: 100, bottom: 500, height: 400, width: 320 }
    if (sel === NATIVE_BOX) return { top: NATIVE_BOX_TOP, bottom: NATIVE_BOX_TOP + 400, height: 400, width: 320 }
    if (sel === BAR) return { top: 454, bottom: 500, height: 46, width: 360 }
    return null
  }
}

/** 面板就绪：键盘高 300 → 打开面板 → 面板拍点落定（缓存 offset 80 / pos 0） */
function openReady(w, opt = {}) {
  w.state.execDelayMs = opt.execDelayMs != null ? opt.execDelayMs : 300
  w.emitKeyboard(300)
  w.get().q.openSymbols()
  w.state.resolveRect = rectsFor(CARET_END, 180)
  w.get().q.panelCaretSelectorRef.current = CARET_END
  w.get().q.panelBoxSelectorRef.current = PANEL_BOX
  w.advance(opt.settle != null ? opt.settle : 1500)
}

/* ==========================================================================================
 * A 组：源码锁（常量 / 类型 / 写回校验 / 命中校验 / 超时分流）
 * ======================================================================================== */

m.test('A1 D-373 常量与类型：等待上限 1100ms（D-375）导出、快照带锚点 pos、新增 dock.back.cache 埋点', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(dock.includes('export const PRE_SWAP_CAPTURE_WAIT_MS = 1100'), '导出缓存缺失时的等待上限 PRE_SWAP_CAPTURE_WAIT_MS = 1100（D-375：31.4 日志实测拍点查询 1140ms，旧 700ms 常兜底切走）')
  c.ok(dock.includes('PRE_SWAP_CAPTURE_TIMEOUT_MS = 60'), '同锚点缓存的 60ms 同步快路保留（不回归）')
  c.ok(dock.includes('useRef<{ offset: number; boxHeight: number; at: number; pos: number } | null>(null)'), '快照类型带锚点 pos')
  c.ok(dock.includes("tr('dock.back.cache'"), '切回键盘预判（缓存是否命中/锚点是否一致）入日志，下一轮取证可直判')
  c.ok(dock.includes("tr('swap.cap', { cached: 0, missing: 0, pos: posAtCapture })"), '现场实测埋点带锚点 pos')
})

m.test('A2 面板拍点写缓存绑定锚点：先取 measuredPos、回调校验锚点未变、写回带 pos: measuredPos', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const iP = dock.indexOf('const schedulePanelCaretCorrect = useCallback')
  const panelBody = dock.slice(iP, dock.indexOf('const capturePanelCaretOffset = useCallback', iP))
  const iMeasured = panelBody.indexOf('const measuredPos = posRef.current')
  const iQuery = panelBody.indexOf('queryRects([sel, DOCK_PANEL_LAYER_SELECTOR, boxSel]')
  c.ok(iMeasured > 0 && iQuery > iMeasured, '发起查询之前先记下本次测量对应的锚点')
  c.ok(panelBody.includes('if (posRef.current !== measuredPos) return'), '回调回来锚点已变（又点/又改字）⇒ 丢弃，绝不把旧光标格写成新锚点的偏移')
  c.ok(panelBody.includes('at: Date.now(), pos: measuredPos }'), '写回快照带 pos: measuredPos')
})

m.test('A3 capturePanelCaretOffset：命中要求同锚点；现场实测回写同样绑定锚点；不清 null（D-365 口径）', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const iC = dock.indexOf('const capturePanelCaretOffset = useCallback')
  const capBody = dock.slice(iC, dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback', iC))
  c.ok(capBody.includes('const posAtCapture = posRef.current'), '进入即记下当前锚点')
  c.ok(capBody.includes('if (cached && cached.boxHeight > 0 && cached.pos === posAtCapture)'), '缓存只在同锚点时命中')
  c.ok(capBody.includes('boxHeight: bh, at: Date.now(), pos: posAtCapture }'), '现场实测写回带 pos: posAtCapture')
  c.ok(!capBody.includes('swapCaretOffsetRef.current = null'), 'capture 内不清 null（D-365 口径保留）')
})

m.test('A4 切换超时分流 + 键盘侧校验锚点：命中走 60ms 快路、缺失/锚点不符等实测 700ms；tick 拒绝异锚点快照', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const iB = dock.indexOf('const backToKeyboard = useCallback')
  const backBody = dock.slice(iB, dock.indexOf('const closePanel = useCallback', iB))
  c.ok(backBody.includes('const cacheHit = !!(cachedForSwitch && cachedForSwitch.boxHeight > 0 && cachedForSwitch.pos === posRef.current)'),
    'cacheHit 判定：有快照 + 有框高 + 锚点一致')
  c.ok(backBody.includes('cacheHit ? PRE_SWAP_CAPTURE_TIMEOUT_MS : PRE_SWAP_CAPTURE_WAIT_MS'),
    '命中 60ms 快路；缺失/锚点不符 ⇒ 等实测回调（1100ms 上限，D-375）')
  c.ok(backBody.indexOf('const cacheHit =') < backBody.indexOf('setTimeout(performBackToKeyboard'), '先判缓存再设定时器')
  const iK = dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback')
  const kbBody = dock.slice(iK, dock.indexOf('const scheduleJumpRestore = useCallback', iK))
  c.ok(kbBody.includes('if (!snap || snap.pos !== posRef.current) { armNext(KEYBOARD_CARET_CORRECT_POLL_MS); return }'),
    '键盘侧 tick：异锚点快照视为无效（宁可等，不按旧位置校正）')
})

m.test('A5 红线不回潮：无 setInterval、capture 内不清 null、ui/textarea 零改动、既有单次校正/写一次口径未动', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const ta = read('src/components/ui/textarea.tsx')
  c.ok(!dock.includes('setInterval('), '⛔ 无 setInterval 轮询')
  c.ok(dock.includes('KEYBOARD_CARET_CORRECT_FIRST_MS = 720'), 'D-372：首查仍 720ms')
  c.ok(dock.includes('JUMP_RESTORE_DELAY_MS = 110') && dock.includes('KEYBOARD_CENTER_VERIFY_MS = 480'), 'D-372：回锚与居中复核常量仍在')
  c.ok(!ta.includes('D-373') && !ta.includes('D-372'), 'ui/textarea.tsx 零改动')
  const iK = dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback')
  const kbBody = dock.slice(iK, dock.indexOf('const scheduleJumpRestore = useCallback', iK))
  c.ok(kbBody.includes('armNext(KEYBOARD_CARET_CORRECT_FIRST_MS)') && !kbBody.includes('setInterval'), '仍是首查 + 就绪复查 + 单次写入（D-370 口径未动）')
})

/* ==========================================================================================
 * B 组：行为（真跑 hook；execDelayMs 模拟真机 ~380ms 的 SelectorQuery 延迟）
 * ======================================================================================== */

m.test('B1 思傅场景：只点光标（不改文本）后立刻切回键盘 ⇒ 等面板实测（不再 60ms 放弃），按点击处校正而非上次操作处', (c) => {
  const w = createWorld()
  try {
    openReady(w) // 缓存：offset 80（回车/删除处）、pos 0
    w.get().q.panelCaretSelectorRef.current = CARET_TAP // 点字后光标格换到点击处
    w.state.resolveRect = rectsFor(CARET_TAP, 140) // 点击处 offset 40
    w.get().q.selectPanelPos(3)
    c.eq(w.get().q.getPanelSnapshot().pos, 3, '前置：点字只改锚点（文本未改）到 3')
    w.resetCalls()

    w.get().q.backToKeyboard()
    w.get().q.revealBoxReveal(NATIVE_BOX)
    w.advance(80)
    c.eq(w.get().q.open, true, '缓存刚被点字作废 ⇒ 不再 60ms 就放弃卸载（旧实现此处已 open=false 且 snap=null）')
    w.advance(360) // 累计 440ms：capture 的现场实测（300ms）已回来
    c.eq(w.get().q.open, false, '面板实测回调到达即完成切换（不再拖到 2.5s 空转）')

    w.advance(1600) // 覆盖键盘侧 720ms 首查 + 异步查询 300ms
    c.eq(w.state.scrollByCalls.length, 1, '掐回键盘后单次校正（D-370 口径：只写一次）')
    c.eq(w.state.scrollByCalls[0], 50, '校正按点击处（offset 40 ⇒ caretY 460 ⇒ dy 50），不是上次操作处（offset 80 ⇒ dy 90）')
    c.ok(w.state.scrollByArgs[0] && w.state.scrollByArgs[0].force === true, '校正走 force:true')
  } finally {
    w.cleanup()
  }
})

m.test('B2 点字后等一拍（缓存实测落定）再切回 ⇒ 仍是 1ms 同步快路（不回归 D-372），且校正仍按点击处', (c) => {
  const w = createWorld()
  try {
    openReady(w)
    w.get().q.panelCaretSelectorRef.current = CARET_TAP
    w.state.resolveRect = rectsFor(CARET_TAP, 140)
    w.get().q.selectPanelPos(3)
    w.advance(900) // 180/360/600/880 拍点 + 300ms 查询延迟 ⇒ 新锚点的快照已落定
    w.resetCalls()
    w.get().q.backToKeyboard()
    w.advance(1)
    c.eq(w.get().q.open, false, '同锚点缓存命中 ⇒ 1ms 内完成切换（60ms 快路不变）')
    w.get().q.revealBoxReveal(NATIVE_BOX)
    w.advance(1600)
    c.eq(w.state.scrollByCalls.length, 1, '切回后单次校正')
    c.eq(w.state.scrollByCalls[0], 50, '校正按点击处 offset 40 ⇒ dy 50')
  } finally {
    w.cleanup()
  }
})

m.test('B3 锚点被换掉（快照属于旧锚点）⇒ 绝不当作命中：仍走等待实测，不按旧位置校正', (c) => {
  const w = createWorld()
  try {
    openReady(w) // 缓存 pos 0
    // 面板态由 blur 带回真实光标（onDockBlur 的 open 分支）⇒ pos 变 7，但缓存仍属于 pos 0
    w.get().q.textareaBridge.onDockBlur(7)
    c.eq(w.get().q.getPanelSnapshot().pos, 7, '前置：锚点变成 7（面板仍开着）')
    w.state.resolveRect = rectsFor(CARET_END, 140) // 新锚点的光标格实测 offset 40（旧快照是 80）
    w.resetCalls()
    w.get().q.backToKeyboard()
    w.advance(80)
    c.eq(w.get().q.open, true, '旧锚点快照不算命中 ⇒ 等现场实测（若按旧缓存命中，此处 1ms 就已卸载）')
    w.advance(360)
    c.eq(w.get().q.open, false, '现场实测（300ms）回来完成切换')
    w.get().q.revealBoxReveal(NATIVE_BOX)
    w.advance(1600)
    c.eq(w.state.scrollByCalls.length, 1, '切回后单次校正')
    c.eq(w.state.scrollByCalls[0], 50, '校正按新锚点实测（offset 40 ⇒ dy 50），不是旧快照的 80（⇒ dy 90）')
  } finally {
    w.cleanup()
  }
})

m.test('B4 缓存缺失且实测超过等待上限 ⇒ 到 1100ms 仍兜底切换（不卡死），无快照时键盘侧 0 校正', (c) => {
  const w = createWorld()
  try {
    w.state.execDelayMs = 5000 // 极端慢：远远超过等待上限
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.get().q.panelCaretSelectorRef.current = CARET_END
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(300) // 拍点查询都在途、缓存为空
    w.state.resolveRect = rectsFor(CARET_END, 180)
    w.resetCalls()
    w.get().q.backToKeyboard()
    w.advance(1000)
    c.eq(w.get().q.open, true, '等待上限之前保持面板（等实测）')
    w.advance(100)
    c.eq(w.get().q.open, false, '1100ms 上限到点兜底切换（不卡死）')
    w.advance(4000)
    c.eq(w.get().q.open, false, '仍在键盘态')
    c.eq(w.state.scrollByCalls.length, 0, '无快照（实测未回）⇒ 键盘侧不校正（宁可不校正也不按错位置校正）')
  } finally {
    w.cleanup()
  }
})

export default m
