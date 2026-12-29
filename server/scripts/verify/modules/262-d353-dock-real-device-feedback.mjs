// 模块 262：D-353 数学符号停靠真机反馈收口（思傅 2026-12-29 iOS/安卓实测 + 三项拍板）
//
// 锁定的现行契约（取代 D-351 中已被思傅真机否决的交互细节，其余 D-351 底座仍由 M261 锁）：
// 1. 键盘态固定栏：安卓 = Ω 数学符号 / ⌫ 删除 / 完成；iOS 在此基础上多 ← →（平台判定只在 use-caret.supportsNudgeKeys）。
// 2. 键盘态 ← / → / 删除：⛔ 不再用 caret.nudge/blurEdge 强发 focus:false；走有序操作队列 + 真实 blur cursor 结算 +
//    20ms 跨 render 单次回焦；桥接期 overlay 与 bridgeKbH 保证键盘高瞬时归 0 时固定栏不闪没、底部留白不塌。
// 3. 面板开着点本框文本框调光标：面板不关、立即收回刚弹起的键盘、用 blur.detail.cursor 更新锚点，继续插符号零键盘动作。
// 4. 定位居中 + 打字防遮挡：点击聚焦后居中到键盘上方可视文本区正中；切去面板/失焦则取消待执行滚动，绝不迟发拽回顶部。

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

function createRuntime(pageFactory) {
  let now = 10000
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
  }

  const flush = () => {
    let guard = 0
    do {
      dirty = false
      cursorIdx = 0
      pendingEffects = []
      output = pageFn()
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

  let pageFn
  try {
    pageFn = pageFactory(reactShim)
    flush()
  } catch (err) {
    globalThis.setTimeout = origSetTimeout
    globalThis.clearTimeout = origClearTimeout
    Date.now = origNow
    throw err
  }

  const wrapDynamic = (getObj) => new Proxy({}, {
    get(_t, prop) {
      const obj = getObj()
      const v = obj == null ? undefined : obj[prop]
      if (typeof v === 'function') return (...args) => { const r = v(...args); flush(); return r }
      if (v !== null && typeof v === 'object') return wrapDynamic(() => { const o = getObj(); return o == null ? undefined : o[prop] })
      return v
    },
  })

  return {
    get: () => wrapDynamic(() => output),
    flush,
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

function createWorld(platform, rectOverride) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = { text: '0123456789abcdefghij', dirty: 0, lastOverlay: 0, overlays: [], scrollByCalls: [], hideCalls: 0 }
  let rect = rectOverride || { top: 100, bottom: 300, height: 200 }

  const taroMock = {
    hideKeyboard: () => { state.hideCalls += 1 },
    getSystemInfoSync: () => ({ platform, windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      let single = null
      const q = {
        select: () => q,
        boundingClientRect: (cb) => { if (typeof cb === 'function') single = cb; return q },
        exec: (cb) => {
          const rows = [rect]
          if (single) { single(rows[0]); single = null }
          if (typeof cb === 'function') cb(rows)
          return rows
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
    return () => {
      const kb = kbMod.useKeyboardAvoid()
      const qCaret = uc.useCaret()
      const kbBridge = {
        get keyboardHeight() { return kb.keyboardHeight },
        reportBottomOverlay: (h) => { state.lastOverlay = h; state.overlays.push(h); kb.reportBottomOverlay(h) },
        reportKeyboardHeight: (h) => kb.reportKeyboardHeight(h),
        cancelReveal: () => kb.cancelReveal(),
        scrollBy: (dy) => { state.scrollByCalls.push(dy); kb.scrollBy(dy) },
      }
      const q = dockMod.useSymbolDock({
        caret: qCaret,
        read: () => state.text,
        write: (next) => { state.text = next },
        onDirty: () => { state.dirty += 1 },
        kb: kbBridge,
      })
      return { kb, q, qCaret }
    }
  })

  return {
    get: rt.get,
    advance: rt.advance,
    cleanup: rt.cleanup,
    state: () => state,
    setRect: (r) => { rect = r },
    emitKeyboard: (h) => { kbListeners.forEach((cb) => cb({ height: h })); rt.flush() },
    /** 模拟原生真实失焦（页面 onBlur 先 qCaret.blur(c) 再 dock.onDockBlur(c)） */
    nativeBlur: (cursor) => {
      rt.get().qCaret.blur(cursor)
      rt.flush()
      rt.get().q.textareaBridge.onDockBlur(cursor)
    },
    /** 模拟原生真实聚焦（页面 onFocus 先 dock.onDockFocus(e)） */
    nativeFocus: (height = 340, cursorForTrack) => {
      rt.get().q.textareaBridge.onDockFocus({ detail: { height } })
      rt.get().qCaret.track(cursorForTrack)
    },
  }
}

const m = new Module('M262', 'D-353 停靠固定栏/删除/重定位/居中 真机反馈收口')

m.test('A1 纯函数：deleteBefore 码点安全 + applyKeyboardOps 顺序精确与边界夹取', (c) => {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  c.eq(JSON.stringify(core.deleteBefore('ab😀cd', 4)), JSON.stringify({ next: 'abcd', caretPos: 2 }), 'emoji 代理对整体删除且光标落在 2，不留孤立代理')
  c.eq(JSON.stringify(core.deleteBefore('abc', 0)), JSON.stringify({ next: 'abc', caretPos: 0 }), '位置 0 删除为空操作')
  const r = core.applyKeyboardOps('abcdef', 3, ['left', 'delete', 'right', 'delete'])
  // 基准 3('d'前)：left→2('c'前)，delete 删 b→'acdef' p=1('c'前)，right→2('d'前)，delete 删 c→'adef' p=1
  c.eq(JSON.stringify(r), JSON.stringify({ next: 'adef', caretPos: 1 }), '交错 left/delete/right/delete 严格按点击顺序作用于基准位')
  c.eq(JSON.stringify(core.applyKeyboardOps('xy', 0, ['left', 'left', 'delete'])), JSON.stringify({ next: 'xy', caretPos: 0 }), '负向边界夹取不穿底')
  c.eq(JSON.stringify(core.applyKeyboardOps('abcd', 2, ['newline', 'left', 'newline'])), JSON.stringify({ next: 'ab\n\ncd', caretPos: 3 }), '回车 newline 与左右移动按序结算，落点精确')
})

m.test('A2 纯函数：光标定位居中与打字防遮挡真值表', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  // windowH=800, kb=340, accessory=46 ⇒ visibleEnd=406, boxTop=100 ⇒ visibleStart=100，中心=253
  const base = { boxTop: 100, windowHeight: 800, keyboardHeight: 340, accessoryHeight: 46 }
  const dyLow = sr.computeCaretCenterDelta({ ...base, caretY: 380 })
  c.eq(dyLow, 127, '光标在 380（靠近键盘被遮）滚 +127 后落在正中 253')
  c.eq(sr.computeCaretCenterDelta({ ...base, caretY: 150 }), -103, '光标在 150（偏上）滚 -103 到正中 253')
  c.eq(sr.computeCaretCenterDelta({ ...base, caretY: 253 }), 0, '距中心 <12px 不微滚防抖')
  c.eq(sr.computeCaretCenterDelta({ ...base, keyboardHeight: 0, caretY: 380 }), 0, '真实键盘高为 0 时不盲滚')
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 250 }), 0, '打字时光标在安全区中央不滚动')
  const keepDy = sr.computeTypingKeepVisibleDelta({ ...base, caretY: 395 })
  c.ok(keepDy > 0 && 395 - keepDy <= 406 - 40, '打字快碰键盘上沿时轻推回安全区')
  // D-354：windowHeight 已被键盘压缩到 440（已不含键盘），⛔ 不能再减一次 300（否则 visibleEnd 变成 86、把页面往框首拽）
  const shrunk = { boxTop: 0, windowHeight: 440, keyboardHeight: 300, accessoryHeight: 46, windowShrunk: true, caretY: 193 }
  c.eq(sr.computeCaretCenterDelta(shrunk), 0, 'windowShrunk=true 时以 440 为可视底（中心 193），不二次扣键盘高')
  c.eq(sr.computeCaretCenterDelta({ ...shrunk, windowShrunk: false }), 150, '对照：未识别 windowShrunk 时误减键盘高会把光标行拽向顶部（dy=+150）')
})

m.test('B1 D-356 键盘态固定栏只留 Ω/完成：无键盘编辑队列、无 blurEdge、无遗留定时器', (c) => {
  const w = createWorld('ios')
  try {
    w.nativeFocus(340, 8)
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    c.eq(w.get().q.accessoryVisible, true, '前置：键盘态固定栏可见')
    c.eq(w.get().q.keyboardNudgeSupported, undefined, 'D-356：键盘态不再暴露 ← → 支持位')
    c.eq(w.get().q.keyboardNudge, undefined, 'D-356：键盘态不再暴露 nudge 入口')
    c.eq(w.get().q.keyboardDelete, undefined, 'D-356：键盘态不再暴露删除入口')
    c.eq(w.get().q.keyboardNewline, undefined, 'D-356：键盘态不再暴露回车入口')
    c.eq(w.get().qCaret.blurEdge, false, '全程 blurEdge=false（不强发 focus:false）')
    const hideBefore = w.state().hideCalls
    w.get().q.finishKeyboard()
    c.eq(w.state().hideCalls, hideBefore + 1, '点「完成」立即调用一次 hideKeyboard')
    c.eq(w.get().q.accessoryVisible, false, '完成后固定栏隐藏')
  } finally {
    w.cleanup()
  }
})

m.test('B2 D-356 面板内连续编辑零键盘动作；仅切回系统键盘才 focusAt 一次恢复输入', (c) => {
  const w = createWorld('android')
  try {
    w.nativeFocus(300, 6)
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    c.eq(w.get().q.keyboardDelete, undefined, '安卓键盘态同样没有任何编辑按钮入口')
    const hideBefore = w.state().hideCalls
    w.get().q.openSymbols()
    w.emitKeyboard(0)
    const t0 = w.state().text
    w.get().q.insertSymbol('√')
    w.get().q.deleteInPanel()
    w.get().q.newlineInPanel()
    c.ok(w.state().text !== t0, '面板内插删/回车均生效')
    c.eq(w.state().hideCalls, hideBefore + 1, '面板内连续编辑不再调用 hideKeyboard（仅进入面板那一次），无键盘收放/框架跳动')
    c.eq(w.get().qCaret.focus, false, '面板内编辑全程 focus 恒 false（不弹系统键盘）')
    w.get().q.backToKeyboard()
    c.eq(w.get().q.open, false, '切回系统键盘后面板关闭')
    c.eq(w.get().qCaret.focus, false, 'D-359：切回键盘先渲染挂载原生输入框，不同批下发 focus:true（iOS 首帧不弹键盘）')
    w.advance(150)
    c.eq(w.get().qCaret.focus, true, '挂载窗口后 focusAt 一次恢复聚焦')
  } catch (e) {
    c.ok(false, '抛出异常 ' + (e && e.message))
  } finally {
    w.cleanup()
  }
})

m.test('B3 面板开着反复点文本框调光标再连插+删除：5 轮面板始终不退出、落点与锚点精确、零自动滚动', (c) => {
  const w = createWorld('ios')
  try {
    w.nativeFocus(340, 20)
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    w.get().q.openSymbols()
    w.emitKeyboard(0)
    w.get().q.textareaBridge.onDockBlur(18)
    c.eq(w.get().q.pos, 18, '开面板初始 blur cursor 锚定到 18')

    for (let round = 0; round < 5; round++) {
      w.get().q.insertSymbol('√')
      w.get().q.insertSymbol('(')
      // 用户在面板开着时点击文本框某处调光标（位置每轮不同）
      const clickCursor = 3 + round * 4
      const lenBeforeFocus = w.state().text.length
      w.nativeFocus(340, clickCursor)
      c.eq(w.get().q.open, true, `第 ${round + 1} 轮：点本框文本框后面板保持打开`)
      c.eq(w.state().lastOverlay, w.get().q.panelHeight, '底部占位保持面板高度')
      w.nativeBlur(clickCursor)
      c.eq(w.get().q.pos, clickCursor, `第 ${round + 1} 轮：锚点精确更新为点击位置 ${clickCursor}`)
      c.eq(w.get().q.open, true, 'blur 收回键盘后（而非弹回键盘）面板仍然打开')
      // 继续插符号 + 删 1 字 + 插一个模板
      w.get().q.insertSymbol('△')
      w.get().q.deleteInPanel()
      w.get().q.insertSymbol('≤')
      c.eq(w.get().q.pos, clickCursor + 1, `第 ${round + 1} 轮：插△又删掉、再插≤后锚点 = 起点+1`)
      c.eq(w.state().text.slice(0, clickCursor + 1), w.state().text.slice(0, clickCursor) + '≤', '插入落点精确在点击锚点处')
      w.advance(50) // 确认没有任何迟到回焦/重聚焦把键盘又弹出来
      c.eq(w.get().qCaret.focus, false, '面板态全程 caret.focus=false，键盘不弹')
    }
    c.ok(w.state().text.length > 30, `5 轮循环文本按预期增长（实得 ${w.state().text.length}）`)
    c.eq(w.state().scrollByCalls.length, 0, '面板态插入/删除/重定位全程零程序滚动')
  } finally {
    w.cleanup()
  }
})

m.test('B4 定位居中滚动与「切面板/失焦即取消」守卫：迟到的居中定时器绝不把界面拽走', (c) => {
  // 框在视口 200~500，用户点在 y=450（靠近键盘，键盘 340 顶沿在 800-340=460，固定栏 414 起 ⇒ 450 已被固定栏/键盘威胁）
  const w = createWorld('ios', { top: 200, bottom: 500, height: 300 })
  try {
    w.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: 450 }] })
    w.nativeFocus(340, 25)
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    // ui/textarea handleFocus 会调 rb.reveal ⇒ 这里调 dock.revealBoxReveal 触发居中安排
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 340 })
    w.advance(370)
    c.ok(w.state().scrollByCalls.length === 1, `定位居中到点执行一次 scrollBy（实得 ${w.state().scrollByCalls.length} 次）`)
    const dy = w.state().scrollByCalls[0]
    // visibleStart=200（boxTop 200），visibleEnd=800-340-46-8=406，center=303 ⇒ dy=450-303=147
    c.eq(dy, 147, '点击行从 y=450 精确移到可视文本区正中 303（+147px）')

    // 第二组对照：安排居中后 100ms 用户立刻点 Ω 切面板 → 取消定时器，0 次迟到滚动
    w.state().scrollByCalls.length = 0
    w.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: 460 }] })
    w.nativeFocus(340, 25)
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 340 })
    w.advance(100)
    w.get().q.openSymbols() // 切去面板，键盘收起
    w.emitKeyboard(0)
    w.get().q.textareaBridge.onDockBlur(25)
    w.advance(600) // 跨过 360ms 原定时点
    c.eq(w.state().scrollByCalls.length, 0, '360ms 内切去符号面板后，未执行的居中滚动被彻底取消（绝不拽回/乱滚）')
  } finally {
    w.cleanup()
  }
})

m.test('B5 面板内删除与文本长度边界：位置 0 删除不改文本也不标脏', (c) => {
  const w = createWorld('ios')
  try {
    w.nativeFocus(330)
    w.get().q.openSymbols()
    w.get().q.textareaBridge.onDockBlur(0)
    const dirtyBefore = w.state().dirty
    w.get().q.deleteInPanel()
    c.eq(w.state().text, '0123456789abcdefghij', '位置 0 删除文本不变')
    c.eq(w.state().dirty, dirtyBefore, '位置 0 无效删除不乱标脏')
  } finally {
    w.cleanup()
  }
})

m.test('B6 D-354：手动首次 bindfocus 不新增下发 focus:true（防原生程序聚焦光标落末尾）；面板回车精确', (c) => {
  const w = createWorld('android')
  try {
    c.eq(w.get().qCaret.focus, false, '前置：未聚焦时 qCaret.focus=false')
    w.nativeFocus(340)
    c.eq(w.get().qCaret.focus, false, '🔴 手动 bindfocus 后 qCaret.focus 仍保持 false：绝不向 <Textarea> 多下发 focus:true 把光标甩到文本末尾')
    c.eq(w.get().qCaret.cursor, -1, '手动聚焦后不下发 cursor 属性（光标 100% 由原生手指定位）')
    c.eq(w.get().qCaret.blurEdge, false, 'blurEdge 恒 false')

    // 面板态回车：纯插入零聚焦零定时器
    w.get().q.openSymbols()
    w.get().q.textareaBridge.onDockBlur(3)
    w.get().q.newlineInPanel()
    c.ok(w.state().text.includes('\n') && w.get().q.pos >= 0, '面板态回车正常插入换行并推进锚点')
    c.eq(w.get().qCaret.focus, false, '面板态回车不弹系统键盘（focus 保持 false）')
    c.eq(w.get().qCaret.cursor, -1, 'D-357：面板态回车只改纯文本状态，不向原生下发 cursor（原生 Textarea 已让位自绘视图）')

    // 无触点调用 revealBoxReveal（非用户手指点击聚焦）：绝不盲滚
    w.get().q.backToKeyboard()
    w.advance(700)
    w.state().scrollByCalls.length = 0
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    w.advance(500)
    c.eq(w.state().scrollByCalls.length, 0, '无新鲜手指触点的 reveal 调用一像素都不盲滚（不把框中点往屏幕中间拽）')
  } finally {
    w.cleanup()
  }
})

m.test('C1 源码与组件契约：ScrollView 不跳顶、reveal 可取消、平台分支只在 use-caret、ui/textarea state 白名单未破', (c) => {
  const ksv = bare('src/components/ui/keyboard-scroll-view.tsx')
  c.ok(ksv.includes('scrollTop={commandTop}') && ksv.includes('kb.onScroll(e)'), 'KeyboardScrollView 程序滚动走 commandTop，onScroll 回调接上 kb.onScroll')
  c.ok(!ksv.includes('setLocalTop') && !ksv.includes('scrollTop={localTop}') && !ksv.includes('scrollTop={kb.scrollTop}'),
    'D-354：⛔ 禁止在 onScroll 里 setState 回写 scroll-top（与手指滑动形成拉锯），也禁直绑陈旧 state')
  const scrollHandlerBody = (ksv.split('const handleScroll =')[1] || '').split('\n  }')[0]
  c.ok(!/\bset[A-Z]\w*\(/.test(scrollHandlerBody), 'D-354：handleScroll 函数体内⛔ 不得出现任何 setState 调用（手指滑动零重渲染）')

  const kbSrc = bare('src/lib/use-keyboard-avoid.ts')
  c.ok(kbSrc.includes('revealTimerRef') && /\bcancelReveal\b/.test(kbSrc) && kbSrc.includes('if (v > 0) cancelReveal()'),
    'useKeyboardAvoid 必须登记 revealTimerRef 并在打开底部面板占位时取消未执行 reveal')

  const dockSrc = bare('src/lib/use-symbol-dock.ts')
  c.ok(!/\bisIOS\b|platform\s*===|getSystemInfoSync|blurEdge/.test(dockSrc), 'useSymbolDock 零平台读取、零 blurEdge 强失焦')
  const layer = bare('src/components/symbol-dock.tsx')
  c.ok(!layer.includes('keyboardDelete') && !layer.includes('keyboardNewline') && !layer.includes('keyboardNudgeSupported'), 'D-356：键盘态不再有删除/回车/←→ 按钮（避免点击→失焦→重聚焦的键盘收放）')
  c.ok(layer.includes('onClick={dock.openSymbols}') && layer.includes('onClick={dock.finishKeyboard}'), 'D-356：键盘态固定栏只保留 Ω 数学符号 / 完成 两个入口')
  c.ok(layer.includes('onClick={dock.deleteInPanel}') && layer.includes('onClick={dock.newlineInPanel}') && layer.includes('dock.nudgeInPanel(-1)') && layer.includes('dock.nudgeInPanel(1)'), '面板动作行保留 删除/回车/←→（面板态零键盘动作）')
  c.eq((layer.match(/position: 'fixed'/g) || []).length, 2, 'SymbolDockLayer 仍有且仅有 2 处 fixed（键盘栏 + 面板）')
  const ta = read('src/components/ui/textarea.tsx')
  const taStates = [...ta.matchAll(/const \[(\w+), set\w+\] = React\.useState/g)].map((x) => x[1])
  c.eq(JSON.stringify(taStates), JSON.stringify(['lockMin']), 'ui/textarea.tsx 的 useState 仍只有 lockMin 一处（M12/M162 纪律）')
  const uc = bare('src/utils/use-caret.ts')
  c.ok(uc.includes('export function supportsNudgeKeys('), 'supportsNudgeKeys 平台判定必须定义在 use-caret.ts')
  const adoptBody = (uc.split('const adoptFocus = useCallback(')[1] || '').split('}, [')[0]
  c.ok(!adoptBody.includes('setFocused(true)'), 'D-354：adoptFocus 内⛔ 不得 setFocused(true)（防手动 bindfocus 新增下发 focus:true 把光标顶到末尾）')
})

export default m
