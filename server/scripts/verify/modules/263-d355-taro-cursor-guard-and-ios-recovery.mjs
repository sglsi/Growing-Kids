// 模块 263：D-355 真机反馈收口——Taro 属性移除空串兜底、iOS 光标落开头与回焦失效根治、面板态文本同步与框内光标、平板被动焦点保护
//
// 锁定契约（思傅 2026-12-29 对 2026.12.29.2 的实测反馈）：
// 1. 系统键盘光标可见，数学符号键盘时输入框里看不到光标 → 面板态挂 DockCaretOverlay 在原文流内标出光标，且
//    面板插/删/回车同步 request(pos) 使 ui/Textarea 的 cursorChanged→trustPage=true，文本必定刷进原生框。
// 2. 安卓平板切符号面板跳到详情页末尾/开头、面板有时消失 → 无真实手指触点的被动 focus 不关闭当前打开的面板，
//    只收回被动键盘；用户真实点击另一输入框才互斥关面板。
// 3. iOS 点文本框光标落开始位置、点数学符号/回车/删除/←→ 键盘收起不能操作 → Taro removeAttribute 默认发 ''，
//    cursor:'' 被 iOS 解析为 0、focus:'' 破坏布尔边沿；taro-attr-guard 拦截 cursor 移除发空串、focus 移除改发布尔 false。
//    键盘态按钮走两阶段队列：真实 blur cursor 结算 → deliver 同一同步块 write(next)+refocusOnce/focusAt 一次同批下发。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const { hooks } = require('@tarojs/shared')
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
  const req = (spec) => {
    if (spec in mocks) return mocks[spec]
    throw new Error(`未 mock 的依赖: ${spec}`)
  }
  new Function('require', 'module', 'exports', js)(req, mod, mod.exports)
  return mod.exports
}

/** 假时钟 React 简化渲染器（与 M261 同口径，初始化异常恢复全局时钟） */
function createRuntime(pageFactory) {
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const origNow = Date.now
  let now = 100000
  let timerId = 1
  let timers = []
  globalThis.setTimeout = (fn, ms = 0) => { const t = { id: timerId++, at: now + Number(ms || 0), fn }; timers.push(t); return t.id }
  globalThis.clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id) }
  Date.now = () => now

  let slots = [], cleanups = new Map(), cursorIdx = 0, dirty = false, pendingEffects = [], output = null
  const sameDeps = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  const reactShim = {
    useRef: (init) => { const i = cursorIdx++; if (!slots[i]) slots[i] = { current: init }; return slots[i] },
    useState: (init) => {
      const i = cursorIdx++
      if (!slots[i]) slots[i] = { value: typeof init === 'function' ? init() : init }
      const setState = (next) => {
        const s = slots[i]
        const val = typeof next === 'function' ? next(s.value) : next
        if (!Object.is(val, s.value)) { s.value = val; dirty = true }
      }
      return [slots[i].value, setState]
    },
    useMemo: (fn, deps) => {
      const i = cursorIdx++
      if (!slots[i] || !sameDeps(slots[i].deps, deps)) slots[i] = { deps: deps ? [...deps] : deps, value: fn() }
      return slots[i].value
    },
    useCallback: (fn, deps) => reactShim.useMemo(() => fn, deps),
    useEffect: (fn, deps) => {
      const i = cursorIdx++
      if (!slots[i] || !sameDeps(slots[i].deps, deps)) {
        slots[i] = { deps: deps ? [...deps] : deps }
        pendingEffects.push({ i, fn })
      }
    },
  }
  let pageFn
  const flush = () => {
    let guard = 0
    do {
      dirty = false; cursorIdx = 0; pendingEffects = []
      output = pageFn()
      const jobs = pendingEffects; pendingEffects = []
      for (const job of jobs) {
        if (cleanups.has(job.i)) { try { cleanups.get(job.i)() } catch { /* ignore */ } cleanups.delete(job.i) }
        const c = job.fn()
        if (typeof c === 'function') cleanups.set(job.i, c)
      }
      guard++
    } while (dirty && guard < 50)
  }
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
      cleanups.clear(); timers.length = 0
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      Date.now = origNow
    },
  }
}

/**
 * 原生属性下发记录器：忠实复刻 Taro 4.1.9 的 React getUpdatePayload + dom.removeAttribute 序列化：
 * - oldProps 有而 newProps 无的键：调真实 hooks.call('onRemoveAttribute')，未中断则 payload.value=''，再经 modifyRmAttrPayload；
 * - 新旧值不同的键：直接下发真实值。
 * 把所有发往原生节点的 setData 值记录到 sentLog，供断言「原生永收不到 cursor:'' / focus:''」。
 */
function createNativeAttrRecorder() {
  const sentLog = []
  let prevProps = {}
  return {
    commit(nextProps) {
      const data = {}
      for (const k of Object.keys(prevProps)) {
        if (!(k in nextProps)) {
          const interrupt = hooks.call('onRemoveAttribute', { _path: 'root.0' }, k)
          if (interrupt) continue
          const payload = { path: `root.0.${k}`, value: '' }
          hooks.call('modifyRmAttrPayload', { _path: 'root.0' }, k, payload)
          data[k] = payload.value
        }
      }
      for (const k of Object.keys(nextProps)) {
        if (!Object.is(prevProps[k], nextProps[k])) data[k] = nextProps[k]
      }
      if (Object.keys(data).length) sentLog.push(data)
      prevProps = { ...nextProps }
    },
    sentLog,
  }
}

function createDockWorld(platform) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  let hideKeyboardCalls = 0
  const rectObj = { left: 20, top: 120, width: 335, height: 180, bottom: 300 }
  const taroMock = {
    hideKeyboard: () => { hideKeyboardCalls += 1 },
    getSystemInfoSync: () => ({ platform, windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      const q = {
        select: () => q,
        boundingClientRect: (cb) => { q._cb = cb; return q },
        exec: (cb) => { if (cb) cb([rectObj]); else if (q._cb) q._cb(rectObj); return q },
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
    const state = {
      qText: '0123456789abcdefghij', aText: '答案文本123456789', qDirty: 0, aDirty: 0,
      lastOverlay: 0, scrollByCalls: [],
    }
    return () => {
    const kb = kbMod.useKeyboardAvoid()
    const qCaret = uc.useCaret()
    const aCaret = uc.useCaret()
    const kbBridge = {
      get keyboardHeight() { return kb.keyboardHeight },
      reportBottomOverlay: (h) => { state.lastOverlay = h; kb.reportBottomOverlay(h) },
      reportKeyboardHeight: (h) => kb.reportKeyboardHeight(h),
      cancelReveal: () => kb.cancelReveal(),
      scrollBy: (dy) => { state.scrollByCalls.push(dy); kb.scrollBy(dy) },
    }
    const q = dockMod.useSymbolDock({ caret: qCaret, read: () => state.qText, write: (n) => { state.qText = n }, onDirty: () => { state.qDirty += 1 }, kb: kbBridge })
    const a = dockMod.useSymbolDock({ caret: aCaret, read: () => state.aText, write: (n) => { state.aText = n }, onDirty: () => { state.aDirty += 1 }, kb: kbBridge })
    return { kb, q, a, qCaret, aCaret, state }
    }
  })
  return {
    ...rt,
    hideKeyboardCalls: () => hideKeyboardCalls,
    emitKeyboard: (h) => { kbListeners.forEach((cb) => cb({ height: h })); rt.flush() },
    /** 真实页面 onBlur 顺序：先 qCaret.blur(c) 再 textareaBridge.onDockBlur(c)，并记录原生属性下发 */
    pageBlur(which, cursor, recorder) {
      const d = rt.get()
      const care = which === 'q' ? d.qCaret : d.aCaret
      const dock = which === 'q' ? d.q : d.a
      care.blur(cursor)
      dock.textareaBridge.onDockBlur(cursor)
      rt.flush()
      if (recorder) recorder.commit(nativePropsOf(care, dock))
    },
    nativePropsOf() {
      const d = rt.get()
      return nativePropsOf(d.qCaret, d.q)
    },
  }
}

function nativePropsOf(care, _dock) {
  const p = { value: undefined }
  if (typeof care.cursor === 'number' && care.cursor >= 0) p.cursor = care.cursor
  if (care.focus) p.focus = true
  if (care.blurEdge) p.focus = false
  return p
}

const m = new Module('M263', 'D-355 Taro 属性移除兜底/iOS 光标与回焦/面板文本同步/平板被动焦点保护')

m.test('A1 Taro 属性移除守卫：cursor 移除被拦截不发空串，focus 移除发布尔 false（接真实 @tarojs/shared hooks）', (c) => {
  const g = loadTs(read('src/lib/taro-attr-guard.ts'), { '@tarojs/shared': { hooks } })
  c.eq(g.shouldInterruptRemoveAttr('cursor'), true, 'cursor 移除必须中断下发')
  c.eq(g.shouldInterruptRemoveAttr('Cursor'), true, '大小写归一后 cursor 同样拦截')
  c.eq(g.shouldInterruptRemoveAttr('focus'), false, 'focus 移除不拦截（走布尔 false 保证边沿）')
  c.eq(g.normalizeRemoveAttrValue('focus', ''), false, 'focus 移除时把空串改为布尔 false')
  c.eq(g.normalizeRemoveAttrValue('hold-keyboard', ''), false, 'hold-keyboard 归一后同样改为布尔 false')
  c.eq(g.normalizeRemoveAttrValue('value', ''), undefined, '非目标属性不干预')

  g.installTaroAttrGuard()
  g.installTaroAttrGuard() // 幂等验证：二次调用不得重复叠加

  // 模拟完整周期：focus:false 边沿 + 多次 cursor 下发与 400ms 释放（cursor 变 undefined 移除）
  const rec = createNativeAttrRecorder()
  rec.commit({ value: 'abc', focus: true, cursor: 2 })
  const beforeRelease = rec.sentLog.length
  rec.commit({ value: 'abc' }) // 释放 cursor 与 focus：Taro 默认会发 cursor:'' 和 focus:''
  c.eq(rec.sentLog[0].cursor, 2, '首次程序定位时 cursor 正常下发数值 2')
  c.ok(rec.sentLog.slice(beforeRelease).every((d) => !('cursor' in d)), '后续撤除光标时 setData 绝不再下发任何 cursor 字段（不发空串也不发 -1）')
  c.ok(rec.sentLog.every((d) => !('focus' in d) || typeof d.focus === 'boolean'), 'focus 字段一旦下发必为布尔 true/false，绝不为空串')
  const lastFocus = rec.sentLog.filter((d) => 'focus' in d).pop()
  c.eq(lastFocus && lastFocus.focus, false, 'focus 撤除最终给原生下发的是干净的布尔 false')
})

m.test('B1 iOS 键盘态直接连点删除/回车/← →：blur cursor 精确结算，write 与回焦同批一次，迟到 blur 不打掉键盘', (c) => {
  const g = loadTs(read('src/lib/taro-attr-guard.ts'), { '@tarojs/shared': { hooks } })
  g.installTaroAttrGuard()
  const w = createDockWorld('ios')
  try {
    const d = w.get()
    d.q.textareaBridge.onDockTouchEnd({ changedTouches: [{ clientY: 200 }] })
    d.q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    d.qCaret.track(20, w.get().state.qText)
    w.emitKeyboard(340)

    // 用户只点按移动光标（无 onInput），真实位置在 12，track 还在 20
    w.get().q.keyboardDelete()
    w.get().q.keyboardNewline()
    w.get().q.keyboardNudge(-1)
    w.advance(20) // 连点合并期：文本绝不半改
    c.eq(w.get().state.qText, '0123456789abcdefghij', '队列未结算前文本保持原文不变')

    const rec = createNativeAttrRecorder()
    // 真实页面 onBlur：先 qCaret.blur(12)（focus 撤下落地 false）再 onDockBlur(12)
    w.pageBlur('q', 12, rec)
    c.eq(w.get().qCaret.focus, false, '原生 blur 后 focus prop 落 false（为真实 false→true 边沿做准备）')
    c.eq(w.get().state.qText, '0123456789abcdefghij', '结算时不提前单独 write 文本（避免 value 单独下发甩光标到末尾）')

    w.advance(300) // 跨过 iOS 180ms 回焦延迟：同批一次下发
    const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
    const expect = core.applyKeyboardOps('0123456789abcdefghij', 12, ['delete', 'newline', 'left'])
    c.eq(w.get().state.qText, expect.next, '同批回焦后文本严格按真实 blur cursor=12 结算')
    c.eq(w.get().qCaret.cursor, expect.caretPos, '回焦 cursor 精确停在目标位置')
    c.eq(w.get().qCaret.focus, true, '回焦 focus=true 恢复键盘')

    // 模拟 400ms 后 useCaret 释放 cursor（cursor 键从 props 消失 → removeAttribute 路径）
    w.advance(450)
    c.eq(w.get().qCaret.cursor, -1, '400ms 后内部 shot 已释放为 -1')
    c.ok(rec.sentLog.every((d) => !('cursor' in d && (d.cursor === '' || typeof d.cursor !== 'number'))), "400ms 释放光标时原生未收到 cursor 空串（防 iOS 把光标拨到 0 开始位置）")
    c.ok(rec.sentLog.every((d) => !('focus' in d && d.focus !== true && typeof d.focus !== 'boolean')), "原生从未收到 focus 空串值")

    // 原生聚焦后（bindfocus）模拟迟到 blur 回声：holdBlurGrace 必须拦住 qCaret.blur，不关掉刚弹起的键盘
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.emitKeyboard(340)
    const afterFocusCursor = w.get().qCaret.cursor
    w.pageBlur('q', 3, rec) // 迟到的 blur cursor 回声
    c.eq(w.get().qCaret.focus, true, '迟到 blur 回声被 holdBlurGrace 拦截，focus 保持 true 键盘不收')
    c.eq(w.get().q.accessoryVisible, true, '固定栏不因迟到 blur 回声闪没')
    void afterFocusCursor
  } finally {
    w.cleanup()
  }
})

m.test('B2 iOS 面板态（blur 事件缺失时 focusRef 卡 true 最坏场景）：文本仍经 trustPage 刷进输入框且 focus 恒 false', (c) => {
  const w = createDockWorld('ios')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.get().kb.reportKeyboardHeight(340)
    // 模拟 ui/Textarea 内部状态：手动聚焦后 focusRef.current = true
    let innerFocusRef = true
    let latestRef = w.get().state.qText
    let lastCursorProp = null
    let displayValue = latestRef
    const taRender = (value, cursor) => {
      // 与 ui/textarea.tsx 完全同口径的公式（不能改产品，这里忠实复刻验证）：
      const cursorProp = typeof cursor === 'number' && cursor >= 0 ? cursor : null
      const cursorChanged = cursorProp !== null && cursorProp !== lastCursorProp
      lastCursorProp = cursorProp
      const trustPage = !innerFocusRef || cursorChanged
      if (typeof value === 'string' && (latestRef === null || trustPage)) latestRef = value
      displayValue = latestRef ?? value
      return displayValue
    }

    w.get().q.openSymbols()
    // 故意不派发 blur（模拟 iOS 原生 blur 丢失/迟到 → innerFocusRef 仍为 true 的最坏情况）
    c.eq(w.get().q.open, true, '面板已打开')
    w.advance(400)

    const ops = [
      () => w.get().q.insertSymbol('√'),
      () => w.get().q.insertSymbol('('),
      () => w.get().q.newlineInPanel(),
      () => w.get().q.deleteInPanel(),
      () => w.get().q.nudgeInPanel(-1),
      () => w.get().q.insertSymbol('≤'),
    ]
    for (let i = 0; i < ops.length; i++) {
      ops[i]()
      const dv = taRender(w.get().q.panelText, w.get().qCaret.cursor)
      c.eq(dv, w.get().state.qText, `面板操作第 ${i + 1} 步：即使原生 blur 未到（trustPage 仅靠 cursorChanged），文本仍同步到输入框`)
      c.eq(w.get().qCaret.focus, false, `第 ${i + 1} 步：focus 恒 false 不弹系统键盘`)
    }
    c.ok(w.get().q.panelBoxRect !== undefined && typeof w.get().q.panelBoxRect === 'object', '返回对象包含 panelBoxRect 字段')
  } finally {
    w.cleanup()
  }
})

m.test('B3 面板态输入框内光标覆盖层数据：panelBoxRect 量取与随插符号实时刷新，切回键盘即卸载', (c) => {
  const w = createDockWorld('android')
  try {
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    // revealBoxReveal 因无触点不滚动，但会登记测量选择器 activeMeasureSelectorRef
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    w.get().kb.reportKeyboardHeight(320)
    w.get().q.openSymbols()
    w.advance(400)
    c.ok(w.get().q.panelBoxRect !== null && typeof w.get().q.panelBoxRect.maxHeight === 'number', '面板打开稳定后测得输入框矩形供覆盖层对齐')
    const p0 = w.get().q.pos
    w.get().q.insertSymbol('π')
    c.eq(w.get().q.panelText.indexOf('π'), p0, 'panelText 实时包含新插符号且位置在锚点 p0')
    c.eq(w.get().q.panelBoxRect !== null, true, '插符号后覆盖层保持存在')
    w.get().q.backToKeyboard()
    c.eq(w.get().q.panelBoxRect, null, '切回键盘后面板覆盖层立即卸载（不残留遮挡输入）')
  } finally {
    w.cleanup()
  }
})

m.test('B4 平板防跳末/防面板消失：无触点被动 focus 不关面板只收键盘；有真实触点切换另一框才关面板', (c) => {
  const w = createDockWorld('android')
  try {
    w.get().a.textareaBridge.onDockFocus({ detail: { height: 320 } })
    w.get().kb.reportKeyboardHeight(320)
    w.get().a.openSymbols()
    c.eq(w.get().a.open, true, '答案框符号面板已打开')
    const overlayBefore = w.get().state.lastOverlay

    // 模拟平板系统焦点乱跳：题干框被动 bindfocus（无 onTouchEnd 触点）
    const passiveRet = w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    c.eq(passiveRet, false, '被动聚焦返回 false，通知页面 onFocus 提前 return 不执行 reveal 滚动（防跳首/尾）')
    c.eq(w.get().a.open, true, '无触点被动聚焦不关闭用户正在使用的符号面板')
    c.eq(w.get().state.lastOverlay, overlayBefore, '底部占位高度保持不变（不塌缩导致页面钳位乱跳）')
    c.ok(w.hideKeyboardCalls() >= 2, '对被动弹起的键盘主动调用 hideKeyboard 收回（实得调用次数 ' + w.hideKeyboardCalls() + '）')

    // 用户真实手指点击题干输入框（先触点再 bindfocus）
    w.get().q.textareaBridge.onDockTouchEnd({ changedTouches: [{ clientY: 150 }] })
    const userRet = w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    c.eq(userRet, true, '用户真实触点聚焦返回 true，页面正常 track 与 reveal')
    c.eq(w.get().a.open, false, '用户主动点击另一输入框时正常关闭原面板避免键盘盖面板')

    // 反向：题干面板开着，答案框（位于详情页下部）被系统被动 focus，绝不能滚向详情页末尾
    w.get().q.textareaBridge.onDockTouchEnd({ changedTouches: [{ clientY: 150 }] })
    w.get().q.openSymbols()
    c.eq(w.get().q.open, true, '题干符号面板已打开')
    const answerPassive = w.get().a.textareaBridge.onDockFocus({ detail: { height: 320 } })
    c.eq(answerPassive, false, '答案框无触点被动 focus 返回 false，页面不得跳向详情页末尾')
    c.eq(w.get().q.open, true, '答案框被动 focus 不关题干符号面板')
  } finally {
    w.cleanup()
  }
})

m.test('C1 源码契约锁：app.tsx 安装守卫、面板 request 同步文本、write 不提前于 deliver 单独提交、ui/textarea 未改', (c) => {
  const app = bare('src/app.tsx')
  c.ok(app.includes('installTaroAttrGuard()') && app.includes('@/lib/taro-attr-guard'), 'app.tsx 必须调用 installTaroAttrGuard()')

  const src = bare('src/lib/use-symbol-dock.ts')
  c.ok(!/\bisIOS\b|platform\s*===|getSystemInfoSync/.test(src), 'use-symbol-dock.ts 保持零平台分支字符串')
  const st = src.slice(src.indexOf('const settleKeyboardOps = useCallback'), src.indexOf('const enqueueKeyboardOp'))
  const timerPos = st.indexOf('deliverTimerRef.current = setTimeout')
  const firstWritePos = st.indexOf('writeRef.current(')
  c.ok(timerPos >= 0 && firstWritePos > timerPos, 'settleKeyboardOps 的首次 write 必须在 deliver 定时器内（与回焦同批提交）')

  const ins = src.slice(src.indexOf('const insertSymbol = useCallback'), src.indexOf('const nudgeInPanel'))
  c.ok(ins.includes('caretRef.current.request(') && !/setTimeout|focusAt|hideKeyboard/.test(ins), '面板态 insertSymbol 用 request 同步锚点且零定时器零聚焦')
  const del = src.slice(src.indexOf('const deleteInPanel = useCallback'), src.indexOf('const nudgeInPanel'))
  c.ok(del.includes('request('), 'deleteInPanel 同样同步锚点 request 保证 trustPage')

  const layer = bare('src/components/symbol-dock.tsx')
  c.ok(layer.includes('<DockCaretOverlay') && layer.includes('dock.panelBoxRect'), 'SymbolDockLayer 在面板态挂载输入框内光标覆盖层')
  const ov = bare('src/components/dock-caret-overlay.tsx')
  c.ok(ov.includes("pointerEvents: 'none'") && ov.includes('text-base'), '覆盖层必须触摸穿透且不阻挡输入，字号与内层一致')

  const detail = bare('src/pages/detail/index.tsx')
  c.eq((detail.match(/if \(!qSymbolDock\.textareaBridge\.onDockFocus\(e\)\) return/g) || []).length, 2, '详情页题干两处 onFocus 都必须在被动拦截时提前 return 不滚屏')
  const sol = bare('src/components/answer-solution-editor.tsx')
  c.ok(sol.includes('if (symbolDock?.textareaBridge.onDockFocus(e) === false) return'), '答案编辑器 onFocus 必须在被动拦截时提前 return 不跳详情页末尾')

  const ta = bare('src/components/ui/textarea.tsx')
  const states = [...ta.matchAll(/const \[(\w+), set\w+\] = React\.useState/g)].map((x) => x[1])
  c.eq(JSON.stringify(states), JSON.stringify(['lockMin']), 'ui/textarea.tsx 保持 0 改动（state 仍只有 lockMin）')
})

export default m
