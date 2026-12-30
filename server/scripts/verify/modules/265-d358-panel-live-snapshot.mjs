// 模块 265：D-358 面板态连续删除显示滞后（快照订阅 + 页面 state 延后合并）
//
// 背景（思傅 2026-12-29 安卓真机对 2026.12.29.5 反馈）：
// 面板里连续点「删除」时，界面显示的删除位置与字符比实际慢半拍，手指按界面判断容易多删；
// 「回车/输入其他字符」也有同样倾向但不影响操作。根因是面板里每点一次都同步 setState 整页
// （详情页/记忆页体量大），上一次整页重渲染 + setData 还没回来，下一次点击已经又从草稿 ref
// 删掉了一个字符 ⇒ 实际文本领先界面。
//
// 锁定契约：
// 1. 面板态编辑只同步更新草稿 ref + 面板实时快照 store；订阅者（DockPanelEditor / 光标预览条）
//    立刻重渲染自己这一小块，显示与实际逐次对齐（整页 React 树与大型符号网格不参与）。
// 2. 页面 state 不每次都 setState：停止编辑 PANEL_STATE_SYNC_MS（600ms）后合并补一次；
//    关闭面板 / 切回系统键盘 / 被动互斥关闭时立即补，换回原生 Textarea 时 value 已是最新全文。
// 3. 自绘文本视图改用 useSyncExternalStore 订阅快照；逐字 token 的 key/id 用「行号+行内序号」
//    （位置稳定），删除一个字符不会让后面所有字符节点换 key 重建。
// 4. 不传 stage 的旧调用/测试退回 D-357 行为（每次直接 write + setPos）。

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
  const req = (spec) => {
    if (spec in mocks) return mocks[spec]
    throw new Error(`未 mock 的依赖: ${spec}`)
  }
  new Function('require', 'module', 'exports', js)(req, mod, mod.exports)
  return mod.exports
}

/** 假时钟 React 简化渲染器（与 M261/M263 同口径） */
function createRuntime(pageFactory) {
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const origNow = Date.now
  let now = 200000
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

function createDockWorld() {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const taroMock = {
    hideKeyboard: () => {},
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      const q = {
        select: () => q,
        boundingClientRect: (cb) => { q._cb = cb; return q },
        exec: (cb) => { if (cb) cb([{ left: 20, top: 120, width: 335, height: 180 }]); else if (q._cb) q._cb({ left: 20, top: 120, width: 335, height: 180 }); return q },
      }
      return q
    },
  }
  const init = '0123456789abcdefghij'
  const state = {
    qDraft: init, qPage: init, qStageCalls: 0, qWriteCalls: 0, qDirty: 0,
    aDraft: '答案文本', aPage: '答案文本', aStageCalls: 0, aWriteCalls: 0, aDirty: 0,
    lastOverlay: 0,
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
    return () => {
      const kb = kbMod.useKeyboardAvoid()
      const qCaret = uc.useCaret()
      const aCaret = uc.useCaret()
      const kbBridge = {
        get keyboardHeight() { return kb.keyboardHeight },
        reportBottomOverlay: (h) => { state.lastOverlay = h; kb.reportBottomOverlay(h) },
        reportKeyboardHeight: (h) => kb.reportKeyboardHeight(h),
        cancelReveal: () => kb.cancelReveal(),
        scrollBy: (dy) => kb.scrollBy(dy),
      }
      const q = dockMod.useSymbolDock({
        caret: qCaret,
        read: () => state.qDraft,
        stage: (next) => { state.qDraft = next; state.qStageCalls += 1 },
        write: (next) => { state.qDraft = next; state.qPage = next; state.qWriteCalls += 1 },
        onDirty: () => { state.qDirty += 1 },
        kb: kbBridge,
      })
      const a = dockMod.useSymbolDock({
        caret: aCaret,
        read: () => state.aDraft,
        stage: (next) => { state.aDraft = next; state.aStageCalls += 1 },
        write: (next) => { state.aDraft = next; state.aPage = next; state.aWriteCalls += 1 },
        onDirty: () => { state.aDirty += 1 },
        kb: kbBridge,
      })
      return { kb, q, a, qCaret, aCaret, state }
    }
  })
  return rt
}

const m = new Module('M265', 'D-358 面板态连续编辑显示同步：快照订阅即时刷新、页面 state 停顿合并、关面板立即补、逐字 token 稳定 key')

m.test('A1 源码契约：快照 store/延迟合并 helper 在，面板编辑函数只走 commitPanelText/commitPanelPos', (c) => {
  const src = bare('src/lib/use-symbol-dock.ts')
  c.ok(src.includes('export const PANEL_STATE_SYNC_MS = 600'), '延迟合并窗口常量 600ms 必须导出')
  c.ok(src.includes('subscribePanel: (listener: () => void) => () => void') && src.includes('getPanelSnapshot: () => PanelSnapshot'), '控制器必须暴露 subscribePanel/getPanelSnapshot')
  c.ok(src.includes('const publishPanel = useCallback') && src.includes('Array.from(panelListenersRef.current).forEach'), '发布时拷贝监听集合通知，避免通知中增删导致漏发/异常')
  c.ok(src.includes('const flushPanelSync = useCallback') && src.includes('const schedulePanelSync = useCallback'), '必须有立即补与停顿补两个入口')
  c.ok(src.includes('const commitPanelText = useCallback') && src.includes('const commitPanelPos = useCallback'), '面板编辑统一走 commitPanelText/commitPanelPos')
  c.ok(src.includes('stage?: (next: string) => void'), 'UseSymbolDockOptions 必须有 stage 草稿快入口')
  const ins = src.slice(src.indexOf('const insertSymbol = useCallback'), src.indexOf('const deleteInPanel'))
  c.ok(ins.includes('commitPanelText(') && ins.includes('caretRef.current.track('), 'insertSymbol 走 commitPanelText + track')
  c.ok(!/setPos\(|writeRef\.current\(/.test(ins), 'insertSymbol 不再每次直接 setPos/write（页面 state 延后合并）')
  const del = src.slice(src.indexOf('const deleteInPanel = useCallback'), src.indexOf('const nudgeInPanel'))
  c.ok(del.includes('commitPanelText(') && del.includes('deleteBefore(') && del.includes('.track('), 'deleteInPanel 走 commitPanelText + deleteBefore + track')
  c.ok(!/setPos\(|writeRef\.current\(/.test(del), 'deleteInPanel 不再每次直接 setPos/write')
  const np = src.slice(src.indexOf('const nudgeInPanel = useCallback'), src.indexOf('const selectPanelPos'))
  c.ok(np.includes('commitPanelPos(') && np.includes('.track('), 'nudgeInPanel 走 commitPanelPos + track')
  const sp = src.slice(src.indexOf('const selectPanelPos = useCallback'), src.indexOf('const backToKeyboard'))
  c.ok(sp.includes('commitPanelPos(') && sp.includes('clampDockPos') && sp.includes('.track('), 'selectPanelPos 走 commitPanelPos + track')
  const bt = src.slice(src.indexOf('const backToKeyboard = useCallback'), src.indexOf('const closePanel'))
  c.ok(bt.indexOf('flushPanelSync()') >= 0 && bt.indexOf('flushPanelSync()') < bt.indexOf('setOpen(false)'), '切回系统键盘必须先 flush 再关面板（Textarea 换回来即见全文）')
  const cl = src.slice(src.indexOf('const closePanel = useCallback'), src.indexOf('const finishKeyboard'))
  c.ok(cl.indexOf('flushPanelSync()') >= 0 && cl.indexOf('flushPanelSync()') < cl.indexOf('setOpen(false)'), '收起面板必须先 flush 再关面板')
  const glStart = src.indexOf('const closeForGlobalSwitch = useCallback')
  const gl = src.slice(glStart, src.indexOf('}, [flushPanelSync])', glStart))
  c.ok(gl.includes('flushPanelSync()'), '被动互斥关闭前也要 flush 草稿')
  const t = src.slice(src.indexOf('panelSyncTimerRef.current = setTimeout'), src.indexOf('}, PANEL_STATE_SYNC_MS)'))
  c.ok(src.includes('}, PANEL_STATE_SYNC_MS)') && t.includes('pendingPanelSyncRef.current') && t.includes('writeRef.current(latest)') && t.includes('setPos(p)'), '停顿合并定时器到期补一次 write + setPos')
})

m.test('A2 三处调用点接线：stage 写草稿 ref、DockPanelEditor 订阅快照（详情 2 + 答案 1 + 记忆 1）', (c) => {
  const detail = bare('src/pages/detail/index.tsx')
  const sol = bare('src/components/answer-solution-editor.tsx')
  const memory = bare('src/pages/memory/edit.tsx')
  c.eq((detail.match(/stage: \(next\) => \{ qDraftRef\.current = next \}/g) || []).length, 1, '详情页题干传 stage 写 qDraftRef')
  c.eq((detail.match(/stage: \(next\) => \{ aDraftRef\.current = next \}/g) || []).length, 1, '详情页答案传 stage 写 aDraftRef')
  c.ok(memory.includes('stage: (next) => { contentRef.current = next }'), '记忆页传 stage 写 contentRef')
  c.eq((detail.match(/subscribe=\{qSymbolDock\.subscribePanel\}/g) || []).length, 2, '详情页 2 处 DockPanelEditor 订阅 qSymbolDock 快照')
  c.eq((detail.match(/getSnapshot=\{qSymbolDock\.getPanelSnapshot\}/g) || []).length, 2, '详情页 2 处传 getPanelSnapshot')
  c.ok(sol.includes('subscribe={symbolDock.subscribePanel}') && sol.includes('getSnapshot={symbolDock.getPanelSnapshot}'), '答案编辑器接快照订阅')
  c.ok(memory.includes('subscribe={contentSymbolDock.subscribePanel}') && memory.includes('getSnapshot={contentSymbolDock.getPanelSnapshot}'), '记忆页接快照订阅')
  const ed = bare('src/components/dock-panel-editor.tsx')
  c.ok(ed.includes('useSyncExternalStore') && ed.includes('subscribe ?? NOOP_SUBSCRIBE'), 'DockPanelEditor 用 useSyncExternalStore，订阅缺省兜底空订阅')
  c.ok(ed.includes('getSnapshot ?? readFallback') && ed.includes('fallbackRef'), '快照缺省退回 props 稳定快照（兼容旧调用）')
  // D-362：改为定长单元格槽位（key = 槽位下标、id 仍按位编号）；D-363：空位格无 id（mapped = 该格有内容）
  c.ok(ed.includes('key={`s${i}`}') && ed.includes('id={mapped ? `${uidRef.current}-${i}` : undefined}'), '单元格槽位 key/id 按位置编号（D-362：key=`s${i}`，光标移动不换 key）')
  c.ok(!/key=\{`c\$\{tok\.start\}/.test(ed) && !ed.includes('tok.start}`'), '不再用原文下标作 key/id')
  const layer = bare('src/components/symbol-dock.tsx')
  c.ok(layer.includes('useSyncExternalStore(dock.subscribePanel, dock.getPanelSnapshot)'), 'SymbolDockLayer 订阅实时快照更新光标预览条')
  c.ok(layer.includes('{live.before}') && layer.includes('{live.after}'), '预览条改读快照前文/后文')
  c.ok(layer.includes('const grid = useMemo(') && layer.includes('{grid}'), '符号网格元素用 useMemo 锁定引用（React 跳过整棵网格重渲染）')
  c.eq((layer.match(/position:\s*'fixed'/g) || []).length, 2, '两层 fixed 数量保持 2 处')
})

m.test('B1 连续 5 次删除：草稿/快照逐次同步推进，页面 state 零次 setState；600ms 停顿后合并补一次', (c) => {
  const w = createDockWorld()
  try {
    w.get().qCaret.track(20, w.get().state.qDraft)
    w.get().q.openSymbols()
    c.eq(w.get().state.qWriteCalls, 0, '打开面板本身不写页面 state')

    let notified = 0
    const snaps = []
    const stop = w.get().q.subscribePanel(() => {
      notified += 1
      snaps.push(w.get().q.getPanelSnapshot())
    })

    for (let i = 0; i < 5; i += 1) w.get().q.deleteInPanel()
    c.eq(w.get().state.qDraft, '0123456789abcde', '5 次删除后草稿立刻少 5 个字符（实际删除与手指同步）')
    c.eq(w.get().state.qStageCalls, 5, '每次删除只写草稿 ref（stage 5 次）')
    c.eq(w.get().state.qWriteCalls, 0, '连续删除期间页面 state 一次都没 setState（不重渲染整页）')
    c.eq(w.get().state.qPage, '0123456789abcdefghij', '页面展示用文本尚未被延迟同步覆盖')
    c.eq(notified, 5, '5 次删除发布 5 次快照通知（面板视图逐次刷新）')
    c.eq(snaps[0].text, '0123456789abcdefghi', '第 1 次快照文本 = 删 1 字符')
    c.eq(snaps[4].text, '0123456789abcde', '第 5 次快照文本 = 删 5 字符')
    c.eq(snaps[4].pos, 15, '第 5 次快照光标 15（与文本同步，不会出现实际已删、显示没删）')
    c.eq(snaps[4].before, '…3456789abcde', '快照前文随删除实时刷新')
    c.eq(w.get().state.qDirty, 5, '每次删除标脏')

    w.advance(599)
    c.eq(w.get().state.qWriteCalls, 0, '未到 600ms 不提前 setState')
    w.advance(1)
    c.eq(w.get().state.qWriteCalls, 1, '停顿 600ms 后合并补一次页面 state')
    c.eq(w.get().state.qPage, '0123456789abcde', '合并补的页面文本 = 最终草稿全文')
    c.eq(w.get().q.pos, 15, '合并补后 hook 的 pos 与快照一致')
    w.advance(1000)
    c.eq(w.get().state.qWriteCalls, 1, '补完后不再重复写')
    stop()
  } finally {
    w.cleanup()
  }
})

m.test('B2 连续操作（删除→回车→插符号）重置停顿计时，只合并写一次；切回系统键盘/收起面板立即补', (c) => {
  const w = createDockWorld()
  try {
    w.get().qCaret.track(20, w.get().state.qDraft)
    w.get().q.openSymbols()
    w.get().q.deleteInPanel()
    w.advance(500)
    c.eq(w.get().state.qWriteCalls, 0, '500ms 内继续操作不写')
    w.get().q.newlineInPanel()
    w.advance(500)
    c.eq(w.get().state.qWriteCalls, 0, '回车重置计时，500ms 仍不写')
    w.get().q.insertSymbol('√')
    w.advance(500)
    c.eq(w.get().state.qWriteCalls, 0, '插符号再次重置计时')
    w.advance(100)
    c.eq(w.get().state.qWriteCalls, 1, '停止 600ms 后只补写一次')
    const finalText = '0123456789abcdefghi\n√'
    c.eq(w.get().state.qPage, finalText, '合并补写的是最终全文（删除+回车+√）')

    // 再次编辑后不等计时：切回系统键盘必须当场补，否则换回原生 Textarea 显示旧值
    w.get().q.deleteInPanel()
    c.eq(w.get().state.qPage, finalText, '继续删除先只进草稿')
    w.get().q.backToKeyboard()
    c.eq(w.get().state.qWriteCalls, 2, '切回系统键盘立即 flush')
    c.eq(w.get().state.qPage, w.get().state.qDraft, '切回键盘时页面 state 已是最新全文')
    c.eq(w.get().q.open, false, '切回键盘关闭面板')

    // 收起面板同样立即补
    w.get().q.openSymbols()
    const pageBeforeClose = w.get().state.qPage
    w.get().q.deleteInPanel()
    c.eq(w.get().state.qPage, pageBeforeClose, '收起前这次删除仍只进草稿')
    w.get().q.closePanel()
    c.eq(w.get().state.qWriteCalls, 3, '点收起立即 flush')
    c.eq(w.get().state.qPage, w.get().state.qDraft, '收起时页面 state 已是最新全文')
    w.advance(500)
    c.eq(w.get().state.qWriteCalls, 3, 'flush 后计时器已取消，不会再多写一次')
  } finally {
    w.cleanup()
  }
})

m.test('B3 被动互斥关闭：另开一个输入框面板时，前一个面板未落盘草稿先立即补回页面 state', (c) => {
  const w = createDockWorld()
  try {
    w.get().qCaret.track(20, w.get().state.qDraft)
    w.get().q.openSymbols()
    w.get().q.deleteInPanel()
    w.get().q.deleteInPanel()
    c.eq(w.get().state.qWriteCalls, 0, 'q 面板删除尚未落盘')
    w.get().a.openSymbols()
    c.eq(w.get().state.qWriteCalls, 1, '打开 a 面板触发全局互斥关闭 q 面板并 flush')
    c.eq(w.get().state.qPage, '0123456789abcdefgh', 'q 页面 state 补到最新全文（不丢删除）')
    c.eq(w.get().q.open, false, 'q 面板已关闭')
    c.eq(w.get().a.open, true, 'a 面板打开')
  } finally {
    w.cleanup()
  }
})

m.test('B4 仅锚点变化（←→ / 点字定位）也走快照：位置即时更新、绑定夹取、页面 state 停顿后再补', (c) => {
  const w = createDockWorld()
  try {
    w.get().qCaret.track(20, w.get().state.qDraft)
    w.get().q.openSymbols()
    const stop = w.get().q.subscribePanel(() => {})
    w.get().q.nudgeInPanel(-1)
    c.eq(w.get().q.getPanelSnapshot().pos, 19, '← 后快照光标 19')
    c.eq(w.get().q.getPanelSnapshot().text, '0123456789abcdefghij', '文本不变')
    c.eq(w.get().state.qWriteCalls, 0, '纯移动光标不立刻 setState 整页')
    w.get().q.nudgeInPanel(1)
    w.get().q.selectPanelPos(99999)
    c.eq(w.get().q.getPanelSnapshot().pos, 20, '点字越界夹到文本长度 20')
    w.get().q.selectPanelPos(-5)
    c.eq(w.get().q.getPanelSnapshot().pos, 0, '点字负数夹到 0')
    c.eq(w.get().state.qWriteCalls, 0, '期间仍未写页面 state')
    w.advance(600)
    c.eq(w.get().state.qWriteCalls, 1, '停顿后补一次写页面 state')
    c.eq(w.get().q.pos, 0, '补后 hook pos 同步为 0')
    stop()
  } finally {
    w.cleanup()
  }
})

m.test('B5 未提供 stage 的旧调用退回 D-357 行为：每次删除立刻 write + setPos（兼容旧用例）', (c) => {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const taroMock = {
    hideKeyboard: () => {},
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: () => {},
    offKeyboardHeightChange: () => {},
  }
  const st = { text: 'abcdef', writes: 0 }
  const rt = createRuntime((React) => {
    const uc = loadTs(read('src/utils/use-caret.ts'), { react: React, '@tarojs/taro': { default: taroMock }, './caret-decision': cd })
    const kbMod = loadTs(read('src/lib/use-keyboard-avoid.ts'), { react: React, '@tarojs/taro': { default: taroMock }, './scroll-reveal': sr })
    const dockMod = loadTs(read('src/lib/use-symbol-dock.ts'), {
      react: React,
      '@tarojs/taro': { default: taroMock },
      './use-keyboard-avoid': kbMod,
      './scroll-reveal': sr,
      '@/utils/use-caret': { supportsNudgeKeys: uc.supportsNudgeKeys },
      '@/utils/symbol-dock-core': core,
    })
    return () => {
      const kb = kbMod.useKeyboardAvoid()
      const caret = uc.useCaret()
      const bridge = {
        get keyboardHeight() { return kb.keyboardHeight },
        reportBottomOverlay: (h) => kb.reportBottomOverlay(h),
        reportKeyboardHeight: (h) => kb.reportKeyboardHeight(h),
        cancelReveal: () => kb.cancelReveal(),
        scrollBy: (dy) => kb.scrollBy(dy),
      }
      const q = dockMod.useSymbolDock({
        caret,
        read: () => st.text,
        write: (n) => { st.text = n; st.writes += 1 },
        kb: bridge,
      })
      return { q, caret }
    }
  })
  try {
    rt.get().caret.track(6, st.text)
    rt.get().q.openSymbols()
    rt.get().q.deleteInPanel()
    rt.get().q.deleteInPanel()
    c.eq(st.writes, 2, '无 stage 时每次删除当场 write')
    c.eq(st.text, 'abcd', '文本逐次删除正确')
    c.eq(rt.get().q.pos, 4, 'hook pos 当场更新（旧用例口径）')
    c.eq(rt.get().q.panelText, 'abcd', 'panelText 仍实时等于最新文本')
  } finally {
    rt.cleanup()
  }
})

export default m
