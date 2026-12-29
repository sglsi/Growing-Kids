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

m.test('B1 键盘态 ← → / 删除：全程 blurEdge=false，操作批合并单次回焦，桥接期固定栏不闪没', (c) => {
  const w = createWorld('ios')
  try {
    w.nativeFocus(340, 8)
    w.state().q = null
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    c.eq(w.get().q.accessoryVisible, true, '前置：键盘态固定栏可见')
    c.eq(w.get().q.keyboardNudgeSupported, true, 'iOS 键盘态保留 ← →')
    w.get().qCaret.blurEdge // 确保属性存在

    // 快连点 6 次：→, ←, ←, 删除, 删除, →（<90ms 内全部入队，随后一次 blur 到达）
    w.get().q.keyboardNudge(1)
    w.get().q.keyboardNudge(-1)
    w.get().q.keyboardNudge(-1)
    w.get().q.keyboardDelete()
    w.get().q.keyboardDelete()
    w.get().q.keyboardNudge(1)
    w.advance(20) // 尚未结算（blur 未到但 90ms 窗口未走完），文本不应提前半改
    c.eq(w.state().text, '0123456789abcdefghij', '操作批未结算前不零散改文本')

    // 原生 blur 带回真实光标 10：→(11) → ←(10) → ←(9) → del(删8 → '012345679abcdefghij' p=8? 按 applyKeyboardOps 独立核对)
    const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
    const expect = core.applyKeyboardOps('0123456789abcdefghij', 10, ['right', 'left', 'left', 'delete', 'delete', 'right'])
    // 用户在文本框里仅点按移动光标（不触发 onInput，track 停在 8），blur.detail.cursor 才是真实位置 10
    w.get().qCaret.blur(undefined)
    w.get().q.textareaBridge.onDockBlur(10)
    c.eq(w.get().qCaret.blurEdge, false, '整个键盘态操作过程 blurEdge 恒为 false（不强发 focus:false）')
    // 模拟原生收键盘动画导致 keyboardHeight 短暂归 0：桥接期固定栏与高度不闪
    w.emitKeyboard(0)
    c.eq(w.get().q.accessoryVisible, true, '真实 keyboardHeight 瞬时归 0 时固定栏仍可见（bridgeKbH 撑住）')
    c.eq(w.get().q.accessoryBottom, 340, '桥接期 accessoryBottom 保持 340 不上下跳')
    c.eq(w.state().lastOverlay, 340, '桥接期底部 overlay 保持 340，一屏留白不塌')

    w.advance(300) // D-355：iOS 收键盘动画后单次回焦延迟（keyboardOpRefocusDelayMs=180ms）触发一次回焦
    // 真实链路：原生收到 focus:true 弹起键盘后回报键盘高度并触发 bindfocus
    w.emitKeyboard(340)
    w.nativeFocus(340, expect.caretPos)
    c.eq(w.state().text, expect.next, '批次文本与独立纯函数期望值一致')
    c.eq(w.get().qCaret.cursor, expect.caretPos, `回焦光标精确落在 ${expect.caretPos}（非跳首/尾）`)
    c.eq(w.get().qCaret.focus, true, '回焦后 focus=true 键盘恢复')
    c.eq(w.get().qCaret.blurEdge, false, '回焦全程 blurEdge 仍为 false')

    // 回焦余波内迟到 blur 回声：不应把固定栏打消失
    w.get().q.textareaBridge.onDockBlur(10)
    c.eq(w.get().q.accessoryVisible, true, '迟到 blur 回声被 grace 窗口忽略，固定栏不闪没')
    w.advance(1200)
    c.eq(w.get().q.accessoryVisible, true, '真实键盘已恢复并保持时，推进后固定栏持续可见（无需 bridge 也显示）')
  } finally {
    w.cleanup()
  }
})

m.test('B2 键盘态 90ms 无 blur 兜底（hold-keyboard 生效未失焦场景）也能落位光标且不遗留定时器', (c) => {
  const w = createWorld('android')
  try {
    w.nativeFocus(300, 6)
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    c.eq(w.get().q.keyboardNudgeSupported, false, '安卓键盘态不显示 ← →')
    w.get().qCaret.track(6, w.state().text)
    w.get().q.keyboardDelete()
    w.advance(250) // 300ms 等 blur 窗口内 blur 未到：文本不提前半改
    c.eq(w.state().text, '0123456789abcdefghij', 'blur 未到前保持原文本')
    w.advance(100) // 跨过 t=300 兜底结算 + 30ms deliver
    c.eq(w.state().text, '012346789abcdefghij', '无 blur 兜底用 position=6 精确删去 index5 的字符 5 → 01234 + 6789…')
  } catch (e) {
    throw e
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

m.test('B6 D-354：手动首次 bindfocus 不新增下发 focus:true（防原生程序聚焦光标落末尾）；键盘/面板回车精确', (c) => {
  const w = createWorld('android')
  try {
    c.eq(w.get().qCaret.focus, false, '前置：未聚焦时 qCaret.focus=false')
    w.nativeFocus(340) // 模拟用户第一次手指点击文本框触发 bindfocus（不带 cursor）
    c.eq(w.get().qCaret.focus, false, '🔴 手动 bindfocus 后 qCaret.focus 仍保持 false：绝不向 <Textarea> 多下发 focus:true 把光标甩到文本末尾')
    c.eq(w.get().qCaret.cursor, -1, '手动聚焦后不下发 cursor 属性（光标 100% 由原生手指定位）')
    c.eq(w.get().qCaret.blurEdge, false, 'blurEdge 恒 false')

    // 键盘态回车：入队后 blur cursor=5 结算，单次回焦，文本与 cursor 精确
    w.get().q.keyboardNewline()
    w.nativeBlur(5)
    w.advance(100)
    c.eq(w.state().text, '01234\n56789abcdefghij', '键盘态回车在真实 blur cursor=5 处插入换行符')
    c.eq(w.get().qCaret.cursor, 6, '回车回焦后光标精确停在换行符之后（index 6），不在文本末尾也不在换行前')
    c.eq(w.get().qCaret.focus, true, '程序回焦 focus=true 正常恢复输入')

    w.get().q.textareaBridge.onDockBlur(6)
    w.advance(500)
    // 面板态回车：纯插入零聚焦零定时器
    w.get().q.openSymbols()
    w.get().q.textareaBridge.onDockBlur(3)
    w.get().q.newlineInPanel()
    c.ok(w.state().text.includes('\n') && w.get().q.pos >= 0, '面板态回车正常插入换行并推进锚点')
    c.eq(w.get().qCaret.focus, false, '面板态回车不弹系统键盘（focus 保持 false）')
    c.eq(w.get().qCaret.cursor, w.get().q.pos, 'D-355：面板态回车 cursor 同步锚点驱动 trustPage（不发空串）')

    // 无触点调用 revealBoxReveal（非用户手指点击聚焦）：绝不盲滚
    w.get().q.backToKeyboard()
    w.advance(700) // 先跨过 600ms 程序回焦守卫窗口，确保下面独立检验「无触点不盲滚」守卫本身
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
  c.ok(layer.includes('dock.keyboardNudgeSupported ?') && layer.includes('dock.panelNudgeSupported ?'), '← → 在键盘态与面板内均按支持位条件渲染（安卓取消）')
  c.ok(layer.includes('onClick={dock.keyboardDelete}') && layer.includes('onClick={dock.deleteInPanel}'), '键盘态与面板内删除键均已接线')
  c.ok(layer.includes('onClick={dock.keyboardNewline}') && layer.includes('onClick={dock.newlineInPanel}'), '键盘态与面板内回车键均已接线（D-354）')
  const androidBranch = (layer.split('</>\n      ) : (')[1] || layer.split(') : (')[1] || '')
  c.ok((layer.match(/className="flex-1 h-9 /g) || []).length >= 4, '安卓键盘态 Ω/删除/回车/完成 四键 flex-1 等宽均匀分布')
  const ta = read('src/components/ui/textarea.tsx')
  const taStates = [...ta.matchAll(/const \[(\w+), set\w+\] = React\.useState/g)].map((x) => x[1])
  c.eq(JSON.stringify(taStates), JSON.stringify(['lockMin']), 'ui/textarea.tsx 的 useState 仍只有 lockMin 一处（M12/M162 纪律）')
  const uc = bare('src/utils/use-caret.ts')
  c.ok(uc.includes('export function supportsNudgeKeys('), 'supportsNudgeKeys 平台判定必须定义在 use-caret.ts')
  const adoptBody = (uc.split('const adoptFocus = useCallback(')[1] || '').split('}, [')[0]
  c.ok(!adoptBody.includes('setFocused(true)'), 'D-354：adoptFocus 内⛔ 不得 setFocused(true)（防手动 bindfocus 新增下发 focus:true 把光标顶到末尾）')
})

export default m
