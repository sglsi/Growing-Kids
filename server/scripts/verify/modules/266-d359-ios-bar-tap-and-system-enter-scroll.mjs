// 模块 266：D-359 iOS 固定栏失焦保留（tap 才派发）+ 切回键盘两阶段回焦 + 系统键盘回车不跳屏（打字防遮挡只用可信盒底锚点）
//
// 背景（思傅 2026-12-29 21:13 真机反馈）：
//  1. iOS 点键盘态固定栏「Ω 数学符号」数学符号面板不出现（其他功能无法测）：
//     点固定栏按钮先让原生 textarea 失焦 → 旧 onDockBlur 立刻 setFocused(false) 把固定栏卸载 →
//     iOS 随后才派发的 tap 落在已移除节点上不触发；改为失焦后保留 ACCESSORY_BLUR_HOLD_MS 再隐藏；
//     面板切回系统键盘时原生 Textarea 是重新挂载的 → 旧代码同批带 focus:true 创建在 iOS 不弹键盘，
//     改为先渲染挂载、DOCK_FOCUS_AFTER_MOUNT_MS 后再 focusAt（focus 属性 false→true）。
//  2. 安卓系统键盘按回车文本框跳、光标不在可视区：旧打字防遮挡用 cursor/len 比例估光标 Y，
//     换行/长短行失真；按回车多一行时突然越过阈值跳 48~70px。改为只在光标位于文本末尾
//     （末行 ⇒ 盒底＝可信锚点）时做防遮挡，且回推余量 72→44；中段编辑不自动滚。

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
  const state = { text: '0123456789abcdefghij', dirty: 0, lastOverlay: 0, scrollByCalls: [], hideCalls: 0 }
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
        reportBottomOverlay: (h) => { state.lastOverlay = h; kb.reportBottomOverlay(h) },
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
  }
}

const m = new Module('M266', 'D-359 iOS 固定栏 tap / 切回键盘回焦 / 系统键盘回车不跳屏')

m.test('A1 源码契约：固定栏失焦延迟隐藏、切回键盘延后回焦且可取消、打字防遮挡只看末尾且无比例估算', (c) => {
  const src = bare('src/lib/use-symbol-dock.ts')
  c.ok(/export const ACCESSORY_BLUR_HOLD_MS = 300/.test(src), '导出 ACCESSORY_BLUR_HOLD_MS=300（失焦保留固定栏覆盖 tap 派发）')
  c.ok(/export const DOCK_FOCUS_AFTER_MOUNT_MS = 120/.test(src), '导出 DOCK_FOCUS_AFTER_MOUNT_MS=120（等原生 Textarea 重新挂载后再回焦）')

  const blurStart = src.indexOf('const onDockBlur = useCallback')
  const blurSrc = src.slice(blurStart, src.indexOf('const onDockTap = useCallback', blurStart))
  // bare() 已去注释，锚点必须用代码文本（注释里的「键盘态普通失焦」在 bare 里不存在）
  const normal = blurSrc.slice(blurSrc.indexOf('if (Date.now() < blurEchoGraceUntilRef.current) return'))
  const timerIdx = normal.indexOf('blurHideTimerRef.current = setTimeout(')
  const firstSet = normal.indexOf('setFocused(false)')
  c.ok(timerIdx >= 0 && normal.includes('ACCESSORY_BLUR_HOLD_MS'), '键盘态普通失焦用定时器延迟隐藏固定栏')
  c.ok(timerIdx >= 0 && firstSet > timerIdx, '键盘态普通失焦⛔不得同步 setFocused(false)（会先卸载固定栏使 iOS tap 落空）')
  c.ok(normal.includes('if (!focusedRef.current) {') && normal.includes('setFocused(false)') && normal.includes('kbRef.current.reportBottomOverlay(0)'),
    '延迟到期仍按真实聚焦态决定是否隐藏；真失焦时顺带释放切换期残留底部占位（D-370）')

  const btStart = src.indexOf('const backToKeyboard = useCallback')
  const bt = src.slice(btStart, src.indexOf('const closePanel = useCallback', btStart))
  c.ok(bt.includes('focusAfterMountTimerRef.current = setTimeout(') && bt.includes('DOCK_FOCUS_AFTER_MOUNT_MS'),
    'backToKeyboard 用定时器延后回焦（先让页面挂载原生 Textarea）')
  c.ok(bt.indexOf('focusAfterMountTimerRef.current = setTimeout(') < bt.indexOf('caretRef.current.focusAt('),
    'focusAt 必须在延后定时器内执行，不得同步同批挂载+聚焦')
  c.ok(bt.includes('if (openRef.current) return'), '回焦定时器触发时若面板又被打开则放弃')
  c.ok(src.includes('keyboardRestoreCancels') && src.includes('Array.from(keyboardRestoreCancels.entries())') && src.includes('if (key !== idRef.current)'),
    '其它输入框拿到焦点时取消未执行的切回回焦定时器（不迟到抢焦点）')
  const osStart = src.indexOf('const openSymbols = useCallback')
  const os = src.slice(osStart, src.indexOf('const insertSymbol', osStart))
  c.ok(os.includes('clearFocusAfterMountTimer()'), 'openSymbols 清掉待执行的切回回焦定时器')
  const cpStart = src.indexOf('const closePanel = useCallback')
  const cp = src.slice(cpStart, src.indexOf('const finishKeyboard', cpStart))
  c.ok(cp.includes('clearFocusAfterMountTimer()'), 'closePanel 清掉待执行的切回回焦定时器')
  const fkStart = src.indexOf('const finishKeyboard = useCallback')
  const fk = src.slice(fkStart, src.indexOf('const onDockFocus = useCallback', fkStart))
  c.ok(fk.includes('clearFocusAfterMountTimer()') && fk.includes('clearBlurHideTimer()'), 'finishKeyboard 清理两类定时器')

  const inputStart = src.indexOf('const onDockInputImpl = useCallback')
  const input = src.slice(inputStart, src.indexOf('const revealBoxReveal = useCallback', inputStart))
  // D-360 起末尾判定改为纯文本差值（detail.cursor 不可信），契约见 M267；这里只锁「无比例估算 + 用真实盒底」
  c.ok(!/ratio|p \/ curText\.length/.test(input), '⛔ 不再用 cursor/len 比例估算 caretY')
  c.ok(input.includes('box?.bottom'), '末尾光标以量到的真实盒底作为 caretY 锚点（D-363：选择器量到的 box 而非行高估算）')

  const sr = bare('src/lib/scroll-reveal.ts')
  c.ok(/export const TYPING_KEEP_GAP = 44/.test(sr), '回推余量常量 TYPING_KEEP_GAP=44')
  c.ok(sr.includes('visibleEnd - TYPING_KEEP_GAP') && sr.includes('visibleStart + TYPING_KEEP_GAP'), '上下边沿回推均使用 44 余量')
})

m.test('A2 纯函数：回推余量 44（轻推只退一行）+ windowShrunk 不二次扣键盘高', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const base = { boxTop: 100, windowHeight: 800, keyboardHeight: 340, accessoryHeight: 46 }
  // visibleEnd = 800-340-46-8 = 406，visibleStart = 100
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 383 }), 21, '刚越过可见底阈值 1px 时只轻推 21px 到 visibleEnd-44（旧 72 会一次跳 49px）')
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 110 }), -34, '偏上越界推回到 visibleStart+44（110→144）')
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 250 }), 0, '安全区中央不滚动')
  c.ok(sr.TYPING_KEEP_GAP === 44, 'TYPING_KEEP_GAP 导出为 44')
})

m.test('B1 iOS 固定栏失焦保留窗口：blur 后固定栏不立刻卸载，hold 期内 tap 打开面板生效，超时才隐藏', (c) => {
  const w = createWorld('ios')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    c.eq(w.get().q.accessoryVisible, true, '前置：键盘态固定栏可见')

    // 点固定栏按钮 → 原生 textarea 先失焦（iOS 顺序：blur 先到）
    w.get().qCaret.blur(8)
    w.get().q.textareaBridge.onDockBlur(8)
    c.eq(w.get().q.accessoryVisible, true, '失焦瞬间固定栏仍在（不先卸载按钮，tap 还能派发到它）')
    w.advance(100)
    c.eq(w.get().q.accessoryVisible, true, '失焦 100ms 仍在保留窗口内')
    w.advance(150)
    c.eq(w.get().q.accessoryVisible, true, '失焦 250ms 仍在保留窗口内')
    w.advance(60)
    c.eq(w.get().q.accessoryVisible, false, '超过 300ms 仍未重新聚焦才隐藏固定栏')

    // 真实点击序列：blur 之后 80ms 才派发 tap（openSymbols）→ 面板必须能打开
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.emitKeyboard(340)
    c.eq(w.get().q.accessoryVisible, true, '重新聚焦后固定栏可见')
    w.get().qCaret.blur(8)
    w.get().q.textareaBridge.onDockBlur(8)
    w.advance(80)
    const hideBefore = w.state().hideCalls
    w.get().q.openSymbols()
    c.eq(w.get().q.open, true, '失焦保留窗口内 tap 生效：数学符号面板打开')
    c.eq(w.get().q.accessoryVisible, false, '面板打开后固定栏隐藏（互斥）')
    c.eq(w.state().hideCalls, hideBefore + 1, 'openSymbols 调一次 hideKeyboard')
    w.advance(500)
    c.eq(w.get().q.open, true, '面板保持打开不被迟到定时器关掉')

    // 对照：失焦后重新聚焦会取消隐藏定时器
    w.get().q.closePanel()
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.emitKeyboard(340)
    w.get().qCaret.blur(8)
    w.get().q.textareaBridge.onDockBlur(8)
    w.advance(150)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.advance(500)
    c.eq(w.get().q.accessoryVisible, true, '重新聚焦后旧的隐藏定时器已取消，固定栏保持可见')
    c.eq(w.get().qCaret.focus, false, '手动聚焦不改 caret.focus 属性（D-354 红线保持）')
  } finally {
    w.cleanup()
  }
})

m.test('B2 切回系统键盘两阶段回焦：先关面板挂载、120ms 后 focusAt 到锚点；重开/收起/手动聚焦都取消待执行回焦', (c) => {
  const w = createWorld('android')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.emitKeyboard(0)
    w.get().q.newlineInPanel()
    w.get().q.insertSymbol('√')
    const expectPos = w.get().q.pos
    const expectText = w.state().text
    w.get().q.backToKeyboard()
    c.eq(w.get().q.open, false, 'backToKeyboard 立即关面板（页面据此重新挂载原生 Textarea）')
    c.eq(w.get().qCaret.focus, false, '关面板瞬间尚未 focusAt（不在同一批 render 带 focus:true 创建原生节点）')
    c.eq(w.get().qCaret.cursor, -1, '关面板瞬间尚无 cursor 定位属性')
    w.advance(60)
    c.eq(w.get().qCaret.focus, false, '60ms 时仍等待原生节点挂载完成')
    w.advance(70)
    c.eq(w.get().qCaret.focus, true, '越过 120ms 挂载窗口后 focusAt 一次恢复聚焦')
    c.eq(w.get().qCaret.cursor, expectPos, '回焦同批把 cursor 定位到面板最后锚点')
    c.eq(w.state().text, expectText, '回焦不改文本')
    w.advance(450)
    c.eq(w.get().qCaret.cursor, -1, '400ms 后 cursor 用过即撤回 -1')
    c.eq(w.get().qCaret.focus, true, 'focus 保持 true')

    // 取消路径 1：回焦窗口内又点回面板
    w.get().q.openSymbols()
    w.emitKeyboard(0)
    w.get().q.backToKeyboard()
    w.advance(30)
    w.get().q.openSymbols()
    c.eq(w.get().q.open, true, '30ms 内重新打开面板')
    w.advance(300)
    c.eq(w.get().qCaret.focus, false, '重新开面板后待执行的回焦被取消（不会把键盘弹回来）')

    // 取消路径 2：回焦窗口内用户手动点输入框聚焦（onDockFocus 清掉待执行回焦）
    w.get().q.closePanel()
    w.get().qCaret.detach(0)
    w.get().q.backToKeyboard()
    w.advance(20)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.advance(300)
    c.eq(w.get().qCaret.focus, false, '手动聚焦后旧的程序回焦已取消，不向原生下发 focus:true（不甩光标到末尾）')

    // 取消路径 3：回焦窗口内点「收起」
    w.get().q.openSymbols()
    w.get().q.backToKeyboard()
    w.advance(20)
    w.get().q.closePanel()
    w.advance(300)
    c.eq(w.get().qCaret.focus, false, '收起面板后待执行回焦被取消')
  } finally {
    w.cleanup()
  }
})

m.test('B3 系统键盘编辑：中段输入/中段回车零自动滚动；末尾输入按真实盒底轻推（44 余量）', (c) => {
  // 盒底 470（与 top+height=460 故意差 10，证明用的是真实 bottom 而不是 top+height）
  const w = createWorld('android', { top: 100, bottom: 470, height: 360 })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    // 记录本次聚焦框的测量选择器（无触点调用只会 return，不产生居中滚动）
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    w.advance(400)
    c.eq(w.state().scrollByCalls.length, 0, '前置：focus 阶段无触点不盲滚')

    // 中段输入（在 index=5 处插入 X）：文本差值判为中间，不滚
    w.state().text = w.state().text.slice(0, 5) + 'X' + w.state().text.slice(5)
    w.get().q.textareaBridge.onDockInput(5, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '中段打字不自动滚动（不再按字符占比盲估光标位置）')

    // 中段按回车（在 X 后插入换行，文本多一行；故意把 cursor 传成末尾模拟 detail.cursor 失信）
    w.state().text = w.state().text.slice(0, 6) + '\n' + w.state().text.slice(6)
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '中段按回车不跳屏（即使 cursor 报成末尾也按文本差值判为中间）')

    // 末尾输入（文本末尾追加一个字符）
    w.advance(200)
    w.state().text += 'Z'
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(20)
    c.eq(w.state().scrollByCalls.length, 1, '末尾输入触发一次轻推')
    // visibleEnd = 800-300-46-8 = 446；目标 = visibleEnd-44 = 402；dy = 470-402 = 68（用 top+height 只会算 58）
    c.eq(w.state().scrollByCalls[0], 68, '按真实盒底 470 推到 visibleEnd-44=402（轻推不跳屏，且确实用量到的 bottom）')

    // D-364 起回车不再按外框盒底推（改走回车前滚动位锚点恢复，见 M269 E1 / M270）：无 getScrollTop 桥接时也不乱推
    w.advance(200)
    w.setRect({ top: 100, bottom: 492, height: 382 })
    w.state().text += '\n'
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(20)
    w.advance(700)
    c.eq(w.state().scrollByCalls.length, 1, 'D-364：末尾回车不再按外框盒底追加 scrollBy 轻推（避免双策略互抢滚动）')
  } finally {
    w.cleanup()
  }
})

export default m
