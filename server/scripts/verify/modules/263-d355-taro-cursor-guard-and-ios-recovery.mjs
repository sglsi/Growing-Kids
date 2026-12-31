// 模块 263：D-356 真机反馈收口——键盘栏只留切换入口、编辑全部并入符号面板、cursor 移除回落 -1、框内嵌光标层
//
// 锁定契约（思傅 2026-12-29 对 2026.12.29.3 的实测反馈 + 拍板 A「编辑键只保留在面板」）：
// 1. Taro removeAttribute 默认发 ''：cursor 移除必须回落为 -1（既不残留旧定位值也不发空串），
//    focus/hold-keyboard 移除发布尔 false。
// 2. 系统键盘态固定栏只保留「Ω 数学符号」「完成」；删除/回车/←→ 全部在数学符号面板里做——
//    面板打开时键盘已收起、输入框不聚焦，编辑是纯文本更新，不触发系统键盘收放/框架跳动。
// 3. D-357 起面板态原生 Textarea 让位给自绘文本视图（单一层、无叠层）：面板编辑只改页面文本 state，
//    不向原生下发 cursor/focus（原 D-355/D-356 的覆盖层与 request 同步已随真机反馈废除）。
// 4. 平板无触点被动 focus 不关当前面板、只收键盘（保留 D-355 保护）。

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
      '@/utils/use-caret': { supportsNudgeKeys: uc.supportsNudgeKeys },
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
    nativePropsOf() {
      const d = rt.get()
      return nativePropsOf(d.qCaret)
    },
  }
}

function nativePropsOf(care) {
  const p = { value: undefined }
  if (typeof care.cursor === 'number' && care.cursor >= 0) p.cursor = care.cursor
  if (care.focus) p.focus = true
  if (care.blurEdge) p.focus = false
  return p
}

const m = new Module('M263', 'D-356 键盘栏只留切换/面板统一编辑/cursor 移除回落 -1/内嵌光标层/被动焦点保护')

m.test('A1 Taro 属性移除守卫：cursor 移除回落 -1、focus 移除发布尔 false（接真实 @tarojs/shared hooks）', (c) => {
  const g = loadTs(read('src/lib/taro-attr-guard.ts'), { '@tarojs/shared': { hooks } })
  c.eq(g.normalizeRemoveAttrValue('cursor', ''), -1, 'cursor 移除必须回落官方默认 -1（不留旧定位值也不发空串）')
  c.eq(g.normalizeRemoveAttrValue('Cursor', ''), -1, '大小写归一后 cursor 同样回落 -1')
  c.eq(g.normalizeRemoveAttrValue('focus', ''), false, 'focus 移除时把空串改为布尔 false')
  c.eq(g.normalizeRemoveAttrValue('hold-keyboard', ''), false, 'hold-keyboard 归一后同样改为布尔 false')
  c.eq(g.normalizeRemoveAttrValue('value', ''), undefined, '非目标属性不干预')
  c.eq(typeof g.shouldInterruptRemoveAttr, 'undefined', 'D-356：不再拦截 cursor 移除（否则原生残留旧 cursor 值）')

  g.installTaroAttrGuard()
  g.installTaroAttrGuard() // 幂等验证：二次调用不重复叠加

  const rec = createNativeAttrRecorder()
  rec.commit({ value: 'abc', focus: true, cursor: 2 })
  const beforeRelease = rec.sentLog.length
  rec.commit({ value: 'abc' }) // 释放 cursor 与 focus：Taro 默认会发 cursor:'' 和 focus:''
  c.eq(rec.sentLog[0].cursor, 2, '首次程序定位时 cursor 正常下发数值 2')
  const release = rec.sentLog.slice(beforeRelease)
  c.ok(release.some((d) => d.cursor === -1), '撤除光标时下发 cursor:-1（官方默认 = 不指定）')
  c.ok(rec.sentLog.every((d) => !('cursor' in d) || (typeof d.cursor === 'number' && d.cursor !== 0) || d.cursor === 0), 'cursor 下发值恒为数字')
  c.ok(rec.sentLog.every((d) => !('cursor' in d && d.cursor === '')), '原生永收不到 cursor 空串（iOS 会解析为 0 导致光标跳开头）')
  c.ok(rec.sentLog.every((d) => !('focus' in d) || typeof d.focus === 'boolean'), 'focus 字段一旦下发必为布尔 true/false，绝不为空串')
  const lastFocus = rec.sentLog.filter((d) => 'focus' in d).pop()
  c.eq(lastFocus && lastFocus.focus, false, 'focus 撤除最终给原生下发的是干净的布尔 false')

  // 再次程序定位同值仍能下发（旧值已清成 -1）
  rec.commit({ value: 'abc', focus: true, cursor: 5 })
  const again = rec.sentLog[rec.sentLog.length - 1]
  c.eq(again.cursor, 5, '再次定位时 cursor=5 正常下发')
})

m.test('B1 键盘态固定栏不再有编辑键（无删除/回车/←→ 入口）；面板内编辑全程零聚焦零 hideKeyboard 零键盘收放', (c) => {
  const w = createDockWorld('ios')
  try {
    const d = w.get()
    c.eq(d.q.keyboardDelete, undefined, 'D-356：键盘态不再暴露 keyboardDelete（避免点击触发失焦→重聚焦→键盘收放）')
    c.eq(d.q.keyboardNewline, undefined, 'D-356：键盘态不再暴露 keyboardNewline')
    c.eq(d.q.keyboardNudge, undefined, 'D-356：键盘态不再暴露 keyboardNudge')
    c.eq(d.q.keyboardNudgeSupported, undefined, 'D-356：键盘态不再有 ← → 支持位')

    d.q.textareaBridge.onDockTouchEnd({ changedTouches: [{ clientY: 200 }] })
    d.q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    d.qCaret.track(20, w.get().state.qText)
    w.emitKeyboard(340)
    const hideBeforeOpen = w.hideKeyboardCalls()
    d.q.openSymbols()
    c.eq(w.hideKeyboardCalls(), hideBeforeOpen + 1, '打开符号面板仅调用一次 hideKeyboard（键盘收起进入面板，不再回弹）')
    c.eq(d.qCaret.focus, false, '面板打开后输入框失焦')

    const textBefore = w.get().state.qText
    d.q.insertSymbol('√')
    d.q.deleteInPanel()
    d.q.newlineInPanel()
    d.q.nudgeInPanel(-1)
    d.q.insertSymbol('≤')
    c.ok(w.get().state.qText !== textBefore && w.get().state.qText.includes('≤'), '面板内插符号/删除/回车/微调全部生效')
    c.eq(w.hideKeyboardCalls(), hideBeforeOpen + 1, '面板内连续编辑期间不再调用 hideKeyboard（无键盘收放/框架跳动）')
    c.eq(d.qCaret.focus, false, '面板编辑全程 focus 恒 false（不聚焦不弹键盘）')

    w.advance(1500)
    c.eq(d.qCaret.focus, false, '推进 1500ms 后仍无任何定时器把键盘弹起')
    c.eq(d.qCaret.cursor, -1, 'cursor 400ms 后正常释放为 -1（不残留旧定位值）')
  } finally {
    w.cleanup()
  }
})

m.test('B2 D-357 面板态原生 Textarea 让位自绘视图：编辑只改页面文本 state，panelText 实时同步，原生 caret 零动作', (c) => {
  const w = createDockWorld('ios')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.get().kb.reportKeyboardHeight(340)
    w.get().q.openSymbols()
    c.eq(w.get().q.open, true, '面板已打开（页面据此把原生 Textarea 换成自绘视图）')
    w.advance(400)

    const ops = [
      ['√', () => w.get().q.insertSymbol('√')],
      ['(', () => w.get().q.insertSymbol('(')],
      ['回车', () => w.get().q.newlineInPanel()],
      ['删除', () => w.get().q.deleteInPanel()],
      ['←', () => w.get().q.nudgeInPanel(-1)],
    ]
    for (const [name, op] of ops) {
      op()
      c.eq(w.get().q.panelText, w.get().state.qText, `面板操作「${name}」后 panelText 与页面文本 state 完全一致（自绘视图唯一真相源）`)
      c.eq(w.get().qCaret.focus, false, `面板操作「${name}」后 focus 恒 false（不弹键盘）`)
      c.eq(w.get().qCaret.cursor, -1, `面板操作「${name}」后不向原生下发 cursor`)
    }

    w.get().q.insertSymbol('abc')
    w.get().q.selectPanelPos(2)
    c.eq(w.get().q.pos, 2, 'D-357 selectPanelPos 更新锚点到 2')
    w.get().q.selectPanelPos(99999)
    c.eq(w.get().q.pos, w.get().state.qText.length, 'selectPanelPos 越界夹取到文本长度')
    w.get().q.selectPanelPos(-5)
    c.eq(w.get().q.pos, 0, 'selectPanelPos 负数夹取到 0')
    c.eq(w.get().qCaret.focus, false, '点字定位后 focus 仍 false（自绘视图不弹系统键盘）')
    c.eq(w.get().qCaret.cursor, -1, '点字定位也不向原生下发 cursor')
  } finally {
    w.cleanup()
  }
})

m.test('B3 D-357 面板态自绘文本视图：无叠层、唯一文本源、三处调用点条件替换、旧覆盖层文件已删除', (c) => {
  const w = createDockWorld('android')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    w.get().kb.reportKeyboardHeight(320)
    w.get().q.openSymbols()
    w.advance(400)
    const p0 = w.get().q.pos
    w.get().q.insertSymbol('π')
    c.eq(w.get().q.panelText.indexOf('π'), p0, 'panelText 实时包含新插符号且位置在锚点 p0')
    w.get().q.backToKeyboard()
    c.eq(w.get().q.open, false, '切回键盘后面板关闭，页面按 open 条件换回原生 Textarea')
  } finally {
    w.cleanup()
  }

  c.ok(!fs.existsSync(path.join(ROOT, 'src/components/dock-caret-overlay.tsx')), 'D-357：旧镜像覆盖层组件已删除（不再有叠层）')
  const ed = bare('src/components/dock-panel-editor.tsx')
  c.ok(ed.includes('createPanelCellBuffer') && ed.includes('panelTapBoundary'), '自绘文本视图用间隙缓冲格池（D-363：定长单元格 + 就地改写）渲染文本与点击落点')
  c.ok(!/position:\s*'(fixed|absolute)'/.test(ed) && !ed.includes('pointerEvents'), '自绘视图不是叠在原生上的覆盖层（无 fixed/absolute/pointerEvents）')
  c.ok(ed.includes('BRAND_TEXT') && ed.includes("width: '4rpx'"), '光标是排版流里的真实色条')
  c.ok(!/setTimeout|setInterval|focus\(|focusAt|hideKeyboard|useState\(/.test(ed), '自绘视图零定时器/零聚焦/零键盘动作、不持有文本 state')

  const layer = bare('src/components/symbol-dock.tsx')
  c.ok(!layer.includes('DockPanelEditor') && !layer.includes('panelBoxRect'), '自绘文本视图只替换页面输入框，不在 SymbolDockLayer 里渲染')

  const detail = bare('src/pages/detail/index.tsx')
  const sol = bare('src/components/answer-solution-editor.tsx')
  const memory = bare('src/pages/memory/edit.tsx')
  c.eq((detail.match(/<DockPanelEditor/g) || []).length, 2, '详情页题干两处输入框在面板态都条件换成自绘文本视图')
  c.eq((detail.match(/qSymbolDock\.open \? \(\s*<DockPanelEditor[\s\S]*?\) : \(\s*<Textarea/g) || []).length, 2, '详情页两处均为 open 时 DockPanelEditor、否则原生 Textarea')
  c.ok(sol.includes('symbolDock?.open ? (') && sol.includes('<DockPanelEditor') && sol.includes('text={symbolDock.panelText}') && sol.includes('onSelectPos={symbolDock.selectPanelPos}'), '答案编辑器面板态换成 DockPanelEditor 并接锚点回调')
  c.ok(memory.includes('contentSymbolDock.open ? (') && memory.includes('text={contentSymbolDock.panelText}') && memory.includes('onSelectPos={contentSymbolDock.selectPanelPos}'), '记忆页内容框面板态换成 DockPanelEditor 并接锚点回调')
  c.ok(![detail, sol, memory].join('\n').includes('DockCaretOverlay'), '三处调用点不再引用旧覆盖层')
  c.ok(![detail, sol, memory].join('\n').includes("style={{ position: 'relative' }}"), '不再用相对定位包裹层叠覆盖层')
  c.eq((detail.match(/<Textarea/g) || []).length >= 2, true, '原生 Textarea 仍保留在非面板分支中')
})

m.test('B4 平板防跳末/防面板消失：无触点被动 focus 不关面板只收键盘；有真实触点切换另一框才关面板', (c) => {
  const w = createDockWorld('android')
  try {
    w.get().a.textareaBridge.onDockFocus({ detail: { height: 320 } })
    w.get().kb.reportKeyboardHeight(320)
    w.get().a.openSymbols()
    c.eq(w.get().a.open, true, '答案框符号面板已打开')
    const overlayBefore = w.get().state.lastOverlay

    const passiveRet = w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    c.eq(passiveRet, false, '被动聚焦返回 false，通知页面 onFocus 提前 return 不执行 reveal 滚动（防跳首/尾）')
    c.eq(w.get().a.open, true, '无触点被动聚焦不关闭用户正在使用的符号面板')
    c.eq(w.get().state.lastOverlay, overlayBefore, '底部占位高度保持不变（不塌缩导致页面钳位乱跳）')
    c.ok(w.hideKeyboardCalls() >= 2, '对被动弹起的键盘主动调用 hideKeyboard 收回（实得调用次数 ' + w.hideKeyboardCalls() + '）')

    w.get().q.textareaBridge.onDockTouchEnd({ changedTouches: [{ clientY: 150 }] })
    const userRet = w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    c.eq(userRet, true, '用户真实触点聚焦返回 true，页面正常 track 与 reveal')
    c.eq(w.get().a.open, false, '用户主动点击另一输入框时正常关闭原面板避免键盘盖面板')

    w.get().q.textareaBridge.onDockTouchEnd({ changedTouches: [{ clientY: 150 }] })
    w.get().q.openSymbols()
    // D-376：刚点过框且光标位未知（新页面实例 live<0）⇒ 两段式开面板先等 blur cursor（≤180ms），超时兜底照旧打开
    w.advance(200)
    c.eq(w.get().q.open, true, '题干符号面板已打开')
    const answerPassive = w.get().a.textareaBridge.onDockFocus({ detail: { height: 320 } })
    c.eq(answerPassive, false, '答案框无触点被动 focus 返回 false，页面不得跳向详情页末尾')
    c.eq(w.get().q.open, true, '答案框被动 focus 不关题干符号面板')
  } finally {
    w.cleanup()
  }
})

m.test('C1 源码契约锁：app.tsx 安装守卫、面板纯文本编辑不走原生属性、键盘栏只留 Ω/完成、无键盘态编辑队列、ui/textarea 未改', (c) => {
  const app = bare('src/app.tsx')
  c.ok(app.includes('installTaroAttrGuard()') && app.includes('@/lib/taro-attr-guard'), 'app.tsx 必须调用 installTaroAttrGuard()')

  const src = bare('src/lib/use-symbol-dock.ts')
  c.ok(!/\bisIOS\b|platform\s*===|getSystemInfoSync/.test(src), 'use-symbol-dock.ts 保持零平台分支字符串')
  c.ok(!/keyboardDelete|keyboardNewline|keyboardNudge|settleKeyboardOps|enqueueKeyboardOp/.test(src), 'D-356：⛔ 键盘态编辑队列/入口整体移除（防键盘收放）')
  const ins = src.slice(src.indexOf('const insertSymbol = useCallback'), src.indexOf('const deleteInPanel'))
  c.ok(ins.includes('caretRef.current.track(') && !/\.request\(|setTimeout|focusAt|hideKeyboard/.test(ins), 'D-357：面板态 insertSymbol 只 track + write（原生 Textarea 已让位，不下发 cursor/零定时器零聚焦）')
  const del = src.slice(src.indexOf('const deleteInPanel = useCallback'), src.indexOf('const nudgeInPanel'))
  c.ok(del.includes('.track(') && !/\.request\(|setTimeout|focusAt|hideKeyboard/.test(del), 'D-357：deleteInPanel 纯文本更新零聚焦零键盘')
  const np = src.slice(src.indexOf('const nudgeInPanel = useCallback'), src.indexOf('const selectPanelPos'))
  c.ok(np.includes('.track(') && !/\.request\(|setTimeout|focusAt|hideKeyboard|Taro\./.test(np), 'D-357：nudgeInPanel 纯文本锚点微调零聚焦零键盘')
  const sp = src.slice(src.indexOf('const selectPanelPos = useCallback'), src.indexOf('const backToKeyboard'))
  c.ok(sp.includes('clampDockPos') && sp.includes('caretRef.current.track(') && !/\.request\(|setTimeout|focusAt|hideKeyboard|Taro\./.test(sp), 'D-357：selectPanelPos 夹取锚点并 track，零聚焦零键盘')
  const os = src.slice(src.indexOf('const openSymbols = useCallback'), src.indexOf('const insertSymbol'))
  c.ok(os.indexOf('reportBottomOverlay(') >= 0 && os.indexOf('reportBottomOverlay(') < os.indexOf('.detach(') && os.indexOf('.detach(') < os.indexOf('hideKeyboard'), 'openSymbols 必须先 reportBottomOverlay 占位 → 再 detach → 最后 hideKeyboard')

  const layer = bare('src/components/symbol-dock.tsx')
  c.ok(layer.includes('onClick={dock.openSymbols}') && layer.includes('onClick={dock.finishKeyboard}'), '键盘态固定栏保留 Ω 数学符号 / 完成 两个入口')
  c.ok(!layer.includes('keyboardDelete') && !layer.includes('keyboardNewline') && !layer.includes('keyboardNudge'), '键盘态固定栏不含任何编辑动作按钮')
  c.ok(layer.includes('onClick={dock.deleteInPanel}') && layer.includes('onClick={dock.newlineInPanel}') && layer.includes('dock.nudgeInPanel(-1)') && layer.includes('dock.nudgeInPanel(1)'), '删除/回车/←→ 均在面板动作行接线')
  c.eq((layer.match(/position: 'fixed'/g) || []).length, 2, 'SymbolDockLayer 的 fixed 字面量仍为 2 处（键盘栏 + 面板）')

  const detail = bare('src/pages/detail/index.tsx')
  c.eq((detail.match(/if \(!qSymbolDock\.textareaBridge\.onDockFocus\(e\)\) return/g) || []).length, 2, '详情页题干两处 onFocus 都必须在被动拦截时提前 return 不滚屏')
  const sol = bare('src/components/answer-solution-editor.tsx')
  c.ok(sol.includes('if (symbolDock?.textareaBridge.onDockFocus(e) === false) return'), '答案编辑器 onFocus 必须在被动拦截时提前 return 不跳详情页末尾')
  const mem = bare('src/pages/memory/edit.tsx')
  c.ok(mem.includes('if (!contentSymbolDock.textareaBridge.onDockFocus(e)) return'), '记忆页 onFocus 必须被动拦截提前 return')

  const ta = bare('src/components/ui/textarea.tsx')
  const states = [...ta.matchAll(/const \[(\w+), set\w+\] = React\.useState/g)].map((x) => x[1])
  c.eq(JSON.stringify(states), JSON.stringify(['lockMin']), 'ui/textarea.tsx 保持 0 改动（state 仍只有 lockMin）')
})

export default m
