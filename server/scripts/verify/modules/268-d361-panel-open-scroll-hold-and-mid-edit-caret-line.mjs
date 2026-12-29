// 模块 268：D-361（思傅 2026-12-29 复测 2026.12.29.8 真机反馈）
//
// 两条：
//  1. iOS 点「Ω 数学符号」面板出现时界面跳到最顶端（不是光标所在位置）：
//     面板打开/切回键盘会替换 ScrollView 的子节点（原生 Textarea ⇄ DockPanelEditor）并收键盘，
//     iOS 原生 scroll-view 在子树替换/键盘收起时把内部 offset 打回 0（D-081/D-289 同源）。
//     修法：`useKeyboardAvoid.holdScroll()` 在切换前快照滚动位，随后 ~700ms 内用原生
//     `scrollOffset()` 闭环校验；偏离超过 2px 就双帧写回（target-1 → target），
//     KeyboardScrollView 用户一触摸立即取消；openSymbols / backToKeyboard 调用它。
//  2. 安卓系统键盘回车「上部正常、越往下越不正常」：
//     D-360 只对「文本末尾严格增长」做防遮挡（盒底＝光标行可信），正文中间/中下部按回车
//     命中 `editEnd !== curText.length` 直接 return ⇒ 完全不滚，越靠下越明显。
//     原生 textarea 没有光标像素坐标 API（bindfocus 无 cursor、bindinput.detail.cursor 只是
//     字符下标且中间编辑不可信、无 selectionchange），不能「直接取光标位置」。
//     修法：非末尾插入用「onLineChange 实测行高 height/lineCount（自适应机型/字体/大字模式）
//     + 内容宽度折行」的纯函数 `estimateCaretLine` 估算光标行，仅越界时轻推（余量 44px），
//     夹在盒底以内；拿不到实测行高或宽度时一像素不滚；末尾增长仍用真实盒底（D-360 不变）。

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

/** 与 M267 同构的世界，另补：rect 可带 width、scrollOffset 查询（供 holdScroll 校验）、holdScroll 调用计数 */
function createWorld(platform, rectOverride) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: '0123456789abcdefghij',
    dirty: 0,
    lastOverlay: 0,
    scrollByCalls: [],
    hideCalls: 0,
    holdCalls: 0,
    nativeScrollTop: 0,
    scrollQueries: 0,
  }
  let rect = rectOverride || { top: 100, bottom: 470, height: 360, width: 320 }

  const taroMock = {
    hideKeyboard: () => { state.hideCalls += 1 },
    getSystemInfoSync: () => ({ platform, windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      const ops = []
      const q = {
        select: (sel) => ({
          boundingClientRect: (cb) => { ops.push({ kind: 'rect', sel, cb }); return q },
          scrollOffset: (cb) => { ops.push({ kind: 'offset', sel, cb }); return q },
        }),
        exec: (cb) => {
          const rows = ops.map((op) => {
            if (op.kind === 'rect') {
              const r = op.sel === '#kb-scroll'
                ? { top: 0, bottom: 800, height: 800, width: 393 }
                : { ...rect }
              if (typeof op.cb === 'function') op.cb(r)
              return r
            }
            state.scrollQueries += 1
            const o = { scrollTop: op.sel === '#kb-scroll' ? state.nativeScrollTop : 0 }
            if (typeof op.cb === 'function') op.cb(o)
            return o
          })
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
        holdScroll: () => { state.holdCalls += 1; kb.holdScroll() },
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

const m = new Module('M268', 'D-361 iOS 开面板滚动位保持（scrollOffset 闭环 + 双帧写回）+ 安卓非末尾插入按实测行高折行估算光标行')

m.test('A1 纯函数 estimateCaretLine：按实测行高/宽度折行定位光标行（全角/半角/换行/CRLF/边界）', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  c.eq(typeof sr.estimateCaretLine, 'function', 'scroll-reveal 必须导出 estimateCaretLine')
  c.eq(sr.CARET_LINE_HEIGHT_RATIO, 1.5, '行高/字号换算比例 1.5（text-base 口径）')

  // width=320, lineHeight=24 ⇒ 字号 16px ⇒ 每行容量 20em（正好 20 个全角汉字）
  const zh20 = '一二三四五六七八九十'.repeat(2)
  const base = { width: 320, lineHeight: 24 }
  c.eq(sr.estimateCaretLine({ ...base, text: zh20, caret: 20 }).line, 0, '20 个全角刚好一行，行末光标仍在第 0 行')
  c.eq(sr.estimateCaretLine({ ...base, text: zh20 + '一', caret: 21 }).line, 1, '第 21 个全角发生折行 → 第 1 行')
  c.eq(sr.estimateCaretLine({ ...base, text: zh20 + '一', caret: 20 }).line, 0, '折行前一瞬的光标仍在第 0 行末')
  c.eq(sr.estimateCaretLine({ ...base, text: zh20 + '一', caret: 21 }).totalLines, 2, '总行数 2')

  // 半角 0.5em：40 个 ASCII = 20em 一行；41 个才折行
  const en40 = 'a'.repeat(40)
  c.eq(sr.estimateCaretLine({ ...base, text: en40, caret: 40 }).line, 0, '40 个半角（20em）一行')
  c.eq(sr.estimateCaretLine({ ...base, text: en40 + 'b', caret: 41 }).line, 1, '41 个半角折行到第 1 行')

  // 硬换行 / CRLF
  c.eq(sr.estimateCaretLine({ ...base, text: 'ab\ncd', caret: 2 }).line, 0, '换行符之前的光标仍在第 0 行')
  c.eq(sr.estimateCaretLine({ ...base, text: 'ab\ncd', caret: 3 }).line, 1, '换行后首字符 → 第 1 行')
  c.eq(sr.estimateCaretLine({ ...base, text: 'ab\r\ncd', caret: 4 }).line, 1, 'CRLF 视为一个换行（不额外多一行）')
  c.eq(sr.estimateCaretLine({ ...base, text: 'a\n\nb', caret: 3 }).line, 2, '连续空行逐行累计')

  // 越界夹取 / 无效输入
  c.eq(sr.estimateCaretLine({ ...base, text: 'ab\ncd', caret: 999 }).line, 1, '越界锚点夹到文本末行')
  c.eq(sr.estimateCaretLine({ ...base, text: 'ab\ncd', caret: -5 }).line, 0, '负锚点夹到第 0 行')
  c.eq(sr.estimateCaretLine({ ...base, text: zh20 + '一', caret: 21, width: 0, lineHeight: 24 }), null, '宽无效返回 null（不猜）')
  c.eq(sr.estimateCaretLine({ ...base, text: zh20 + '一', caret: 21, width: 320, lineHeight: 0 }), null, '行高无效返回 null（不猜）')

  // 自适应：同样文本，宽度变窄 / 行高变大（字号变大 ⇒ 每行容量变小）行号都变大
  const long = zh20.repeat(4) // 80 全角
  const lA = sr.estimateCaretLine({ ...base, text: long, caret: 75 }).line
  const lNarrow = sr.estimateCaretLine({ width: 240, lineHeight: 24, text: long, caret: 75 }).line
  const lLarge = sr.estimateCaretLine({ width: 320, lineHeight: 32, text: long, caret: 75 }).line
  c.ok(lNarrow > lA, `宽度变窄 → 折行更多（${lNarrow} > ${lA}）`)
  c.ok(lLarge > lA, `实测行高变大（字号变大）→ 每行容量变小、行号更大（${lLarge} > ${lA}）`)
})

m.test('A2 源码契约：holdScroll 闭环写回 + openSymbols/backToKeyboard 调用 + 非末尾插入用实测行高估算 + 页面接线 onLineChange', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  c.ok(kb.includes("export const KB_SCROLL_ID = 'kb-scroll'") && kb.includes('export const KB_SCROLL_SELECTOR'), '导出 ScrollView 固定 id/选择器')
  c.ok(/holdScroll: \(\) => void/.test(kb) && /cancelScrollHold: \(\) => void/.test(kb), 'KeyboardAvoid 接口暴露 holdScroll / cancelScrollHold')
  c.ok(kb.includes('scrollOffset()') && kb.includes('holdScroll,') && kb.includes('cancelScrollHold,'), '实现 scrollOffset 闭环校验并返回两入口')
  c.ok(kb.includes('SCROLL_HOLD_WATCH_MS') && kb.includes('SCROLL_HOLD_TOLERANCE_PX') && kb.includes('SCROLL_HOLD_MAX_WRITES'), '看守窗口/容差/最大写回次数都有常量')
  c.ok(kb.includes('setScrollTop(target <= 0 ? 1 : target - 1)') && /setScrollTop\(target\)/.test(kb), '双帧写回：先 target-1 再 target（受控同值不下发）')
  c.ok(/if \(Date\.now\(\) > until\) return/.test(kb), '看守窗口到期停止（不无限抢滚动）')
  c.ok(kb.includes('Math.abs(actual - target) > SCROLL_HOLD_TOLERANCE_PX'), '只有原生 scrollOffset 偏离目标才写回（没重置就不动）')

  const ksv = bare('src/components/ui/keyboard-scroll-view.tsx')
  c.ok(ksv.includes('id={KB_SCROLL_ID}'), 'KeyboardScrollView 挂固定 id（scrollOffset 才能选中）')
  c.ok(ksv.includes('kb.cancelScrollHold?.()') && ksv.includes('onTouchStart') && ksv.includes('onTouchMove'), '用户触摸滚动即取消滚动位保持')
  c.ok(ksv.includes('scrollTop={commandTop}') && ksv.includes('kb.onScroll(e)'), 'D-354 契约保持：commandTop 受控 + onScroll 接 kb')

  const dock = bare('src/lib/use-symbol-dock.ts')
  const osStart = dock.indexOf('const openSymbols = useCallback')
  const os = dock.slice(osStart, dock.indexOf('const insertSymbol', osStart))
  c.ok(os.includes('kbRef.current.holdScroll?.()'), 'openSymbols 切换面板前锁住滚动位')
  c.ok(os.indexOf('reportBottomOverlay(') >= 0 && os.indexOf('reportBottomOverlay(') < os.indexOf('.detach(') && os.indexOf('.detach(') < os.indexOf('hideKeyboard'),
    'openSymbols 仍保持 占位 → detach → hideKeyboard 顺序')
  const btStart = dock.indexOf('const backToKeyboard = useCallback')
  const bt = dock.slice(btStart, dock.indexOf('const closePanel = useCallback', btStart))
  c.ok(bt.includes('kbRef.current.holdScroll?.()'), 'backToKeyboard 切回原生输入框前锁住滚动位')
  const inputStart = dock.indexOf('const onDockInputImpl = useCallback')
  const input = dock.slice(inputStart, dock.indexOf('const revealBoxReveal = useCallback', inputStart))
  c.ok(input.includes('estimateCaretLine({ text: curText, caret: editEnd, width, lineHeight: lineH })'),
    '非末尾插入用 estimateCaretLine 估算光标行（不用 detail.cursor、不用字符占比）')
  c.ok(input.includes('if (!(lineH > 0) || !(width > 0)) {') && input.includes('const rect = r as { top?: number; bottom?: number; height?: number; width?: number } | null'),
    '拿不到实测行高或宽度就不滚（不猜默认值）')
  c.ok(input.includes('Math.min(boxBottom, rect.top + (est.line + 1) * lineH)'), '估算结果夹在盒底以内（单行误差不放大）')
  c.ok(dock.includes('const nativeLineRef') && dock.includes('const onDockLineChange = useCallback')
    && dock.includes('onDockLineChange: (e: unknown) => void') && /onDockLineChange,\s*\}\)/.test(dock),
    'onLineChange 桥接进 stop dock（bridge 暴露 onDockLineChange 并接进 textareaBridge），缓存实测单行高')
  c.ok(/if \(!\(lh >= 12 && lh <= 48\)\) return/.test(dock), '行高合理性护栏（12..48px）')

  const detail = read('src/pages/detail/index.tsx')
  c.eq((detail.match(/qSymbolDock\.textareaBridge\.onDockLineChange\(e\)/g) || []).length, 2, '详情页题干两处 Textarea 都接 onLineChange')
  const sol = read('src/components/answer-solution-editor.tsx')
  c.ok(sol.includes('symbolDock?.textareaBridge.onDockLineChange(e)'), 'AnswerSolutionEditor 接 onLineChange')
  const mem = read('src/pages/memory/edit.tsx')
  c.ok(mem.includes('contentSymbolDock.textareaBridge.onDockLineChange(e)'), '记忆页接 onLineChange')
})

m.test('A3 纯函数 keepVisible 不改口径：估算出的 caretY 仍交给 computeTypingKeepVisibleDelta（44 余量）', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const base = { boxTop: 100, windowHeight: 800, keyboardHeight: 300, accessoryHeight: 46 }
  // visibleEnd = 800-300-46-8 = 446；阈值 422；目标 402
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 448 }), 46, '估算光标行底 448 越界 → 推 46 到 402')
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 422 }), 0, '恰在阈值上不滚（防抖）')
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 300 }), 0, '可见区中部不滚')
})

m.test('B1 iOS：holdScroll 快照滚动位，原生被打回 0 时双帧写回（299→300）；没被打回不写；用户取消即停', (c) => {
  const w = createWorld('ios', { top: 100, bottom: 470, height: 360, width: 320 })
  try {
    w.get().kb.scrollTo(300)
    c.eq(w.get().kb.scrollTop, 300, '前置：程序滚到 300')
    w.state().nativeScrollTop = 300

    w.get().kb.holdScroll()
    w.advance(0)
    c.ok(w.state().scrollQueries >= 1, 'holdScroll 立刻用 scrollOffset 校验一次')
    c.eq(w.get().kb.scrollTop, 300, '未偏离时不做任何写入（commandTop 不变）')

    // 模拟 iOS 在子树替换/收键盘时把原生 offset 打回 0
    w.state().nativeScrollTop = 0
    w.advance(80)
    c.eq(w.get().kb.scrollTop, 299, '发现被打回 → 第一帧写 target-1=299（强制受控值变化）')
    w.advance(40)
    c.eq(w.get().kb.scrollTop, 300, '第二帧写回 target=300')
    w.state().nativeScrollTop = 300
    w.advance(800)
    c.eq(w.get().kb.scrollTop, 300, '原生回到目标位后不再改状态（不勾手指）')
    c.ok(w.state().scrollQueries >= 3, '看守窗口内做了多轮闭环校验（覆盖迟到的重置）')

    // 取消：用户触摸后不再查询/写回
    w.get().kb.scrollTo(220)
    w.state().nativeScrollTop = 220
    w.get().kb.holdScroll()
    w.advance(0)
    w.get().kb.cancelScrollHold()
    const qAfterCancel = w.state().scrollQueries
    w.state().nativeScrollTop = 0
    w.advance(800)
    c.eq(w.state().scrollQueries, qAfterCancel, 'cancelScrollHold 后不再发起查询/写回')
    c.eq(w.get().kb.scrollTop, 220, '取消后状态保持（不被迟到写回覆盖）')
  } finally {
    w.cleanup()
  }
})

m.test('B2 iOS：openSymbols / backToKeyboard 都会触发 holdScroll（面板 ⇄ 原生输入框切换都锁滚动位）', (c) => {
  const w = createWorld('ios', { top: 100, bottom: 470, height: 360, width: 320 })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    const before = w.state().holdCalls
    w.get().q.openSymbols()
    c.eq(w.state().holdCalls, before + 1, 'openSymbols 调一次 holdScroll')
    w.get().q.insertSymbol('√')
    w.get().q.backToKeyboard()
    c.eq(w.state().holdCalls, before + 2, 'backToKeyboard 再调一次 holdScroll')
    w.advance(500)
    c.eq(w.get().q.open, false, '切回键盘后面板关闭（状态机不受影响）')
  } finally {
    w.cleanup()
  }
})

m.test('B3 安卓：末尾增长仍按真实盒底轻推（D-360 不变）；缺行高/宽度时非末尾插入不猜不滚', (c) => {
  const w = createWorld('android', { top: 100, bottom: 760, height: 660, width: 320 })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    w.advance(400)
    c.eq(w.state().scrollByCalls.length, 0, '前置：focus 无触点不盲滚')

    // 末尾追加：即使没有 onLineChange 行度量，也按真实盒底 760 推 358（visibleEnd=446, target=402）
    w.state().text += 'Z'
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(20)
    c.eq(w.state().scrollByCalls.length, 1, '末尾增长触发一次轻推')
    c.eq(w.state().scrollByCalls[0], 358, '末尾增长按真实盒底 760 推到 402')

    // 中段插入（无 onLineChange 行高）：保守不滚（D-360 兼容）
    w.advance(300)
    const t = w.state().text
    w.state().text = t.slice(0, 5) + 'Q' + t.slice(5)
    w.get().q.textareaBridge.onDockInput(6, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 1, '缺实测行高时中段插入不盲滚')
  } finally {
    w.cleanup()
  }
})

m.test('B4 安卓：正文中下部按回车/输入改用实测行高+宽度折行估算光标行，越界轻推；上部不滚；越往下推得越多', (c) => {
  const line = '一二三四五六七八九十'.repeat(2) // 20 全角 = 20em = 恰一行（width 320 / font 16）
  const text40 = Array.from({ length: 40 }, () => line).join('\n')
  // 框高 960 = 40 行 × 24px；top=-200 ⇒ 框底 760，键盘 300 ⇒ visibleEnd=446，目标 402
  const w = createWorld('android', { top: -200, bottom: 760, height: 960, width: 320 })
  try {
    w.state().text = text40
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    w.advance(400)
    // 原生 onLineChange：height 960 / lineCount 40 ⇒ 实测行高 24px
    w.get().q.textareaBridge.onDockLineChange({ detail: { height: 960, lineCount: 40 } })
    c.eq(w.state().scrollByCalls.length, 0, '前置：聚焦不动')

    // ① 上部可见区输入（第 12 行内插入 'X'）：光标行底 112 在安全区内 → 不滚
    const p12 = 12 * 21 + 0
    w.state().text = text40.slice(0, p12) + 'X' + text40.slice(p12)
    w.get().q.textareaBridge.onDockInput(p12 + 1, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '第 12 行输入在可视安全区中部 → 不滚')

    // ② 中下部（第 25 行行首，空行前插入回车）：光标落在第 26 行 ⇒ 行底 448 > 阈值 422 → 推 46
    w.advance(300)
    w.state().text = text40
    w.get().q.textareaBridge.onDockInput(0, text40) // 同步基准文本（不触发滚动：未变）
    w.advance(10)
    const p25 = 25 * 21
    const nextEnter = text40.slice(0, p25) + '\n' + text40.slice(p25)
    w.state().text = nextEnter
    w.get().q.textareaBridge.onDockInput(p25 + 1, nextEnter)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 1, '正文中下部回车（非末尾）也触发防遮挡轻推')
    c.eq(w.state().scrollByCalls[0], 46, '按估算光标行（第 26 行底 448）推到 402（+46，不猛跳）')

    // ③ 更靠下（第 38 行内输入）：估算行底 736 → 推 334（越往下越该推、推得越多）
    w.advance(400)
    const base38 = text40
    w.state().text = base38
    w.get().q.textareaBridge.onDockInput(0, base38)
    w.advance(10)
    const p38 = 38 * 21 + 5
    w.state().text = base38.slice(0, p38) + 'Y' + base38.slice(p38)
    w.get().q.textareaBridge.onDockInput(p38 + 1, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 2, '第 38 行输入触发轻推')
    c.eq(w.state().scrollByCalls[1], 334, '按估算光标行（第 38 行底 736）推到 402（+334）')

    // ④ 实测算术自适应：同样内容行高换成 32（大字/大字体）⇒ 每行容量变小、光标行更靠下，推得更多
    w.advance(400)
    const h32 = 32 * 40
    w.setRect({ top: -200, bottom: -200 + h32, height: h32, width: 320 })
    w.get().q.textareaBridge.onDockLineChange({ detail: { height: h32, lineCount: 40 } })
    w.state().text = base38
    w.get().q.textareaBridge.onDockInput(0, base38)
    w.advance(10)
    w.state().text = base38.slice(0, p38) + 'Y' + base38.slice(p38)
    w.get().q.textareaBridge.onDockInput(p38 + 1, w.state().text)
    w.advance(60)
    c.ok(w.state().scrollByCalls.length >= 3, '大字模式/更大行高同样触发轻推')
    // 行高 32 ⇒ 字号 21.33 ⇒ 每行容量 15em ⇒ 每个 20 全角段落折成 2 行；
    // 第 38 段光标落在第 76 个视觉行 ⇒ 行底超出盒底，夹到盒底 1080 ⇒ dy = 1080 - 402 = 678
    c.eq(w.state().scrollByCalls[w.state().scrollByCalls.length - 1], 678,
      '实测行高 32 时按折行估算（第 76 行 ⇒ 夹到盒底 1080）推 678，而不是把行高写死成 24')
  } finally {
    w.cleanup()
  }
})

export default m
