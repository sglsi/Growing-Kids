// 模块 267：D-360（思傅 2026-12-29 复测 2026.12.29.7：iOS 点 Ω 仍无面板、安卓系统键盘回车仍跳屏）
//
// 根因修订：
//  1. iOS 固定栏可见条件里带 `kb.keyboardHeight > 0`；点按钮原生先失焦 → 键盘随即收起
//     `onKeyboardHeightChange(0)` → 固定栏在 tap 送达前已被卸载（D-359 延迟 focused 无效），
//     且 accessoryBottom 归 0 还会跳位。改为 blur 后 `accessoryHold` 把固定栏按最后键盘高粘住 300ms；
//     同时按键加 `onTouchStart`（手指按下即触发，早于 blur/键盘收起）。
//  2. 安卓打字防遮挡仍用 `detail.cursor` 判「是否在末尾」；历史已证其不可信/可缺失，
//     中段回车被当末尾 → 用长框底边算几百 px 滚动 → 文本框跳、光标甩出可视区。
//     改为只用文本差值：只有新文本在末尾严格增长才轻推。
//     另：`ui/Textarea` 的 `onLineChange` 每次回车/折行 setLockMin 触发重渲染+setData，
//     与「打字链路零 setState」自相矛盾，改为只记录高度不增长地板。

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
  let now = 20000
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
  let rect = rectOverride || { top: 100, bottom: 470, height: 360 }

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

const m = new Module('M267', 'D-360 iOS 固定栏粘住防卸载 + touchstart 触发 + 安卓文本差值判末尾 + lineChange 零 setState')

m.test('A1 源码契约：固定栏不依赖实时键盘高、失焦粘住 300ms、按键 touchstart、打字只看文本差值、lineChange 不再 setLockMin', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(dock.includes('const [accessoryHold, setAccessoryHold] = useState(false)'), '新增 accessoryHold 状态（失焦保留窗口内粘住固定栏）')
  c.ok(/accessoryVisible: !open && focused && \(kb\.keyboardHeight > 0 \|\| accessoryHold\)/.test(dock),
    '固定栏可见条件不再只看实时 keyboardHeight（键盘高归零时仍保留到 tap 派发）')
  c.ok(/accessoryBottom: kb\.keyboardHeight > 0 \? kb\.keyboardHeight : lastKbHRef\.current/.test(dock),
    '键盘高归零时固定栏底距粘在最后一次真实键盘高（不跳位）')
  const blurStart = dock.indexOf('const onDockBlur = useCallback')
  const blur = dock.slice(blurStart, dock.indexOf('const onDockTap = useCallback', blurStart))
  c.ok(blur.includes('setAccessoryHold(true)') && blur.includes('ACCESSORY_BLUR_HOLD_MS'),
    '键盘态普通失焦置 accessoryHold 并按 ACCESSORY_BLUR_HOLD_MS 粘住')
  c.ok(/setAccessoryHold\(false\)\s*\n\s*if \(!focusedRef\.current\) setFocused\(false\)/.test(blur.replace(/\s+/g, ' '))
    || /blurHideTimerRef\.current = setTimeout\(\(\) => \{[\s\S]{0,200}setAccessoryHold\(false\)[\s\S]{0,120}setFocused\(false\)/.test(blur),
    '保留窗口到期同时释放 accessoryHold 与 focused')
  const osStart = dock.indexOf('const openSymbols = useCallback')
  const os = dock.slice(osStart, dock.indexOf('const insertSymbol', osStart))
  c.ok(/if \(openRef\.current\) return/.test(os), 'openSymbols 幂等：touchstart 与 click 重复触发只执行一次')
  c.ok(os.includes('setAccessoryHold(false)'), 'openSymbols 立即释放 accessoryHold')

  const src = bare('src/components/symbol-dock.tsx')
  c.ok(src.includes('onTouchStart={dock.openSymbols}') && src.includes('onClick={dock.openSymbols}'),
    'Ω 数学符号按钮绑定 onTouchStart（手指按下即触发，早于 iOS blur/收键盘）+ onClick 兜底')
  c.ok(src.includes('onTouchStart={dock.finishKeyboard}') && src.includes('onClick={dock.finishKeyboard}'),
    '完成按钮同样绑定 onTouchStart + onClick')
  c.ok((src.match(/position: 'fixed'/g) || []).length === 2, '固定定位仍只有 2 处（键盘栏 + 面板）')

  const inputStart = dock.indexOf('const onDockInputImpl = useCallback')
  const input = dock.slice(inputStart, dock.indexOf('const revealBoxReveal = useCallback', inputStart))
  // D-362：D-361 的「非末尾插入用行高/宽度估算光标行」已按 D-218 结论整体撤回（⛔ 不许请回），
  // 回到 D-360 的唯一可信锚点口径：只有末尾增长才拿真实盒底算滚动，中间编辑一 px 不滚。
  c.ok(input.includes('lastInputTextRef.current') && input.includes('if (editEnd !== curText.length) return'),
    '打字防遮挡用文本差值得到编辑后锚点，非末尾编辑直接不滚（D-218 不估算）')
  c.ok(!input.includes('estimateCaretLine') && !/nativeLineRef|onLineChange/.test(input),
    '⛔ 不再有光标行估算 / 实测行高缓存（D-362 已撤回）')
  c.ok(/if \(curText\.length <= prevText\.length\) \{[\s\S]{0,120}?return\s*\}/.test(input) && /curText\.length < prevText\.length\) scheduleJumpRestore\(\)/.test(input),
    '删除分支不直接滚：只排 D-372 单次回锚（原生把视口向上拽走才拉回），打字防遮挡仍只在变长时走')
  const inputBody = input.slice(input.indexOf('{')).replace(/void cursor/g, '')
  c.ok(input.includes('void cursor') && !/cursor/.test(inputBody),
    '⛔ 入参 cursor 只在形参里保留接口兼容（void 丢弃），不参与任何滚动判断（detail.cursor 中间编辑不可信/缺失）')
  c.ok(input.includes('box?.bottom'), '末尾光标仍以量到的真实盒底作为 caretY 锚点（D-363：实测 box 底，量不到才退 top+height）')

  const ta = bare('src/components/ui/textarea.tsx')
  const lcStart = ta.search(/const handleLineChange = (?:React\.)?useCallback/)
  const lc = lcStart < 0 ? '' : ta.slice(lcStart, ta.indexOf('const handleBlur = ', lcStart))
  c.ok(lc.includes('seenHRef.current = h') && !lc.includes('setLockMin('),
    'ui/Textarea handleLineChange 只记录高度，不再 setLockMin（打字/回车链路零 setState）')
})

m.test('B1 iOS：固定栏在键盘高归零（失焦收键盘）后仍粘在原位 300ms，期间 tap 开面板成功；超时隐藏', (c) => {
  const w = createWorld('ios')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    c.eq(w.get().q.accessoryVisible, true, '前置：键盘态固定栏可见')
    c.eq(w.get().q.accessoryBottom, 340, '前置：固定栏底距=键盘高 340')

    // 点固定栏按钮 → 原生 textarea 先失焦 → 键盘立刻收起（onKeyboardHeightChange 0）
    w.get().qCaret.blur(8)
    w.get().q.textareaBridge.onDockBlur(8)
    w.emitKeyboard(0)
    c.eq(w.get().kb.keyboardHeight, 0, '前置：失焦后键盘高已归 0（D-359 旧实现此处固定栏被卸载）')
    c.eq(w.get().q.accessoryVisible, true, '键盘高归零后固定栏仍保留（tap 还能派发到按钮）')
    c.eq(w.get().q.accessoryBottom, 340, '固定栏底距粘在最后键盘高 340（不跳到底部）')
    w.advance(100)
    c.eq(w.get().q.accessoryVisible, true, '失焦 100ms 仍在保留窗口内')
    w.advance(150)
    c.eq(w.get().q.accessoryVisible, true, '失焦 250ms 仍在保留窗口内')
    w.advance(60)
    c.eq(w.get().q.accessoryVisible, false, '超过 300ms 未重新聚焦才隐藏固定栏')

    // 真实点击序列：blur → 键盘收 0 → 80ms 后 tap（openSymbols）→ 面板必须打开并保持
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.emitKeyboard(340)
    w.get().qCaret.blur(8)
    w.get().q.textareaBridge.onDockBlur(8)
    w.emitKeyboard(0)
    w.advance(80)
    const hideBefore = w.state().hideCalls
    w.get().q.openSymbols()
    c.eq(w.get().q.open, true, '保留窗口内 tap 生效：数学符号面板打开')
    c.eq(w.get().q.accessoryVisible, false, '面板打开后固定栏隐藏（互斥）')
    c.eq(w.state().hideCalls, hideBefore + 1, 'openSymbols 调一次 hideKeyboard')
    w.get().q.openSymbols()
    c.eq(w.state().hideCalls, hideBefore + 1, 'touchstart 后再来 click（重复调用）幂等，不再多调 hideKeyboard')
    w.advance(500)
    c.eq(w.get().q.open, true, '面板保持打开不被迟到定时器关掉')
  } finally {
    w.cleanup()
  }
})

m.test('B2 安卓：中段输入/中段回车（即使 cursor 报成末尾）零滚动；末尾增长按真实盒底轻推；删除不滚；文本未变不滚', (c) => {
  const w = createWorld('android', { top: 100, bottom: 470, height: 360 })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    w.advance(400)
    c.eq(w.state().scrollByCalls.length, 0, '前置：focus 阶段无触点不盲滚')

    // 中段插入字符（index 5）
    w.state().text = w.state().text.slice(0, 5) + 'X' + w.state().text.slice(5)
    w.get().q.textareaBridge.onDockInput(5, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '中段输入不滚')

    // 中段回车：插入 \n；故意把 cursor 传成末尾（模拟 detail.cursor 失信/缺失）
    w.state().text = w.state().text.slice(0, 6) + '\n' + w.state().text.slice(6)
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '中段回车即使 cursor 错报末尾也不滚（文本差值判为中间）')

    // 文本未变（如无关回调）不滚
    w.advance(200)
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '文本未变不触发滚动')

    // 末尾追加字符 → 轻推（visibleEnd=800-300-46-8=446，目标 402，dy=470-402=68）
    w.state().text += 'Z'
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(20)
    c.eq(w.state().scrollByCalls.length, 1, '末尾增长触发一次轻推')
    c.eq(w.state().scrollByCalls[0], 68, '按真实盒底 470 推到 visibleEnd-44=402')

    // 末尾删除：只变短，不滚
    w.advance(200)
    w.state().text = w.state().text.slice(0, -1)
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 1, '末尾删除不触发防遮挡滚动')

    // D-364 起回车改走「回车前滚动位锚点恢复」（M269 E1 / M270 专项），不再按外框盒底推
    w.advance(200)
    w.setRect({ top: 100, bottom: 492, height: 382 })
    w.state().text += '\n'
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(20)
    w.advance(700)
    c.eq(w.state().scrollByCalls.length, 1, 'D-364：末尾回车不再按盒底追加 scrollBy（防双推手抢滚动）')
  } finally {
    w.cleanup()
  }
})

m.test('B3 安卓：替换选区在文本中间不滚；程序化改文本后首次输入按新基准判定', (c) => {
  const w = createWorld('android', { top: 100, bottom: 500, height: 360 })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    w.advance(400)

    // 中段选区替换：把 index 8..10 替换为两个字符（长度不变也先满足变长才滚）
    const t0 = w.state().text
    w.state().text = t0.slice(0, 8) + 'QQ' + t0.slice(10)
    w.get().q.textareaBridge.onDockInput(10, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '中段替换不滚')

    // 模拟 OCR/面板程序化回填后页面文本变了：focus 重新同步基准；随后末尾追加才滚
    w.get().q.textareaBridge.onDockBlur(0)
    w.advance(400)
    w.state().text = '全新的很长一段文字'.repeat(3)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(200)
    c.eq(w.state().scrollByCalls.length, 0, '回填后聚焦同步基准：无文本变化不滚')

    w.advance(200)
    w.state().text += '！'
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(20)
    c.eq(w.state().scrollByCalls.length, 1, '回填后末尾追加按新文本末尾判定轻推')
    c.eq(w.state().scrollByCalls[0], 98, '按真实盒底 500 推到 402（dy=98）')
  } finally {
    w.cleanup()
  }
})

export default m
