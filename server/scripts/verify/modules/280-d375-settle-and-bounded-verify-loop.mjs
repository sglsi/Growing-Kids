// 模块 280：D-375（思傅 2026-12-31 对 `2026.12.31.4/.5` 的复测 + 真机日志 `12-31 10:48 · 49e6ae7`）
//
// 思傅原话：
//   「当前按 C3w 测试了几次，只是说 A1-A5 中各个测试均出现有时正常有时不正常的现象，
//     也有点击文本框就跳到文本框顶部的现象，感觉完全靠运气；操作记录如下 <有道分享链接>；
//     你在诊断里加入一个导出为 txt 文档的功能。」
//
// 根因（真机日志 `gk-trace-31.4` 取证）：
//   - 面板拍点查询耗时 1140ms（118607 dock.open → 118836 kb.evt → 119747 kb.by，拍点 880ms + 查询 ~260ms），
//     旧 `PRE_SWAP_CAPTURE_WAIT_MS = 700` 在回调到达前就兜底切走 ⇒ 无快照、无校正；
//   - 切回后原生自己连滚 `1535→77.4→1131.2→2115.2→1131.2`（+470ms，中途还有 169ms 静默空隙），
//     JS 侧却全是「固定延迟 + 单次测量 + 单次写入」：量在原生滚动中途 ⇒ 瞬时几何算出错位移；
//     写完原生又跳一次 ⇒ 从此没人复核 ⇒ 成败全看那一拍是否落在静默期（「靠运气」）；
//   - 居中 caretY 被 `Math.max(0, …)` 截断（触点行被推出屏幕上沿时真位置是负数）；
//   - 回车回锚只量一次、只写一次，原生写完再拽走就再也不管。
//
// 修法（D-375，`use-symbol-dock.ts` + `use-keyboard-avoid.ts`）：
//   ① `getLastScrollAt()`：最近一次原生 onScroll 时刻 → 校正类逻辑只在「原生静置 ≥ 200ms」后才量；
//   ② 切回键盘校正：写完（或首次量到带内）隔 `KEYBOARD_SWAP_VERIFY_MS` 复核，带内确认一次才收工；
//      又被拽走才补写，写入封顶 `KEYBOARD_SWAP_MAX_WRITES = 2`，总时长仍由 2.5s 封顶；
//   ③ 点框居中：`runCenter` 返回 `{ drift, dy }`、caretY 不再 clamp；外层 `centerAlive()` 闭环
//      （代际令牌 + 碰屏/打字/开面板/失焦/超时让路），静置才量、带内两拍才收工、最多写 2 次；
//   ④ 回车回锚：首拍后复核（静置后才判），仍被向上拽走才补写，封顶 2 次 / 800ms；连按沿用同一锚点；
//   ⑤ 面板等待上限 700 → 1100ms（真机实测 1140ms）；
//   ⑥ 诊断面板新增「导出 txt」：写 USER_DATA_PATH 下 `gk-trace-<MM>-<DD>-<HHmmss>.txt`，
//      调原生 `wx.shareFileMessage` 直接转发（有道笔记 1 万字截断 / 贴对话被截断都不再丢日志），
//      转发不可用或失败回落复制全文。
//
// 本模块锁：A 组源码锁（常量/实现形状/导出面板/红线）＋ B 组切回键盘有界复核行为
// ＋ C 组点框居中静置闭环行为 ＋ D 组回车回锚有界复核行为 ＋ E 组诊断面板导出 txt 行为。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const m = new Module('M280', 'D-375 静置门控 + 有界复核闭环（切回校正 / 点框居中 / 回车回锚）+ 诊断面板导出txt')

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

/** 有界假 React + 可控假时钟（含 Date.now 与 setTimeout；暴露 timerCount） */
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
    timerCount: () => timers.length,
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
const PANEL_BOX = '#dke280-box'
const CARET_END = '.dke280-s-5'

/** 构建场景世界（真跑 useKeyboardAvoid + useSymbolDock；选择器矩形随原生滚动位平移） */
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
      ...(opts.omitPreBurst ? {} : { getPreBurstScrollTop: () => kb.getPreBurstScrollTop() }),
      ...(opts.omitLastScrollAt ? {} : { getLastScrollAt: () => kb.getLastScrollAt() }),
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
    timerCount: () => rt.timerCount(),
    emitKeyboard(h) { kbListeners.forEach((cb) => cb({ height: h })); rt.rerender() },
    /** 原生自己滚动（p=0/u=0）：更新 nativePos 并触发 onScroll ⇒ lastScrollEventAtRef 被刷新 */
    emitScroll(top) {
      state.nativePos = top
      state.kb.onScroll({ detail: { scrollTop: top } })
      rt.rerender()
    },
    resetCalls() { state.scrollToCalls.length = 0; state.scrollByCalls.length = 0; state.scrollByArgs.length = 0 },
    cleanup: () => rt.cleanup(),
  }
}

/** 面板切换场景矩形表（面板层不给矩形 ⇒ 面板拍点 dy=0，不挪原生位） */
function rectsFor(caretSel, caretTop) {
  return (sel) => {
    if (sel === caretSel) return { top: caretTop, bottom: caretTop + 24, height: 24, width: 14 }
    if (sel === PANEL_BOX) return { top: 100, bottom: 500, height: 400, width: 320 }
    if (sel === NATIVE_BOX) return { top: NATIVE_BOX_TOP, bottom: NATIVE_BOX_TOP + 400, height: 400, width: 320 }
    if (sel === BAR) return { top: 454, bottom: 500, height: 46, width: 360 }
    return null
  }
}

/** 面板就绪：键盘高 300 → 打开面板 → 面板拍点落定（缓存 offset 80 / pos 初始） */
function openReady(w, opt = {}) {
  w.state.execDelayMs = opt.execDelayMs != null ? opt.execDelayMs : 300
  w.emitKeyboard(300)
  w.get().q.openSymbols()
  w.state.resolveRect = rectsFor(CARET_END, 180)
  w.get().q.panelCaretSelectorRef.current = CARET_END
  w.get().q.panelBoxSelectorRef.current = PANEL_BOX
  w.advance(opt.settle != null ? opt.settle : 1500)
}

/**
 * 切回键盘就绪：命中缓存 60ms 快路卸载；返回时已是「切回后 5ms」。
 * 快照 offset 80 / boxHeight 400；原生框抵消后 caretY 落在可见带外的偏移由 emitScroll 驱动。
 */
function switchReady(w) {
  openReady(w)
  w.state.execDelayMs = 0
  w.resetCalls()
  w.get().q.backToKeyboard()
  w.get().q.revealBoxReveal(NATIVE_BOX)
  w.advance(65)
  return w
}

/** 切回后键盘侧的 band 目标：nativePos 90 时 caretY=410 已在带内（dy=0），nativePos 0 时 dy=90 */
const SWAP_DY = 90

/* ==========================================================================================
 * A 组：源码锁（D-375 常量 / getLastScrollAt / 三处闭环形状 / 导出 txt 面板 / 红线）
 * ======================================================================================== */

m.test('A1 D-375 常量：静置窗 200、居中有界 2400/80/2 写、切回复核 360/2 写、回锚复核 140/70/2 写/800、面板等待 1100', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const need = [
    'SCROLL_SETTLE_QUIET_MS = 200',
    'KEYBOARD_CENTER_DEADLINE_MS = 2400',
    'KEYBOARD_CENTER_POLL_MS = 80',
    'KEYBOARD_CENTER_MAX_WRITES = 2',
    'KEYBOARD_SWAP_VERIFY_MS = 360',
    'KEYBOARD_SWAP_MAX_WRITES = 2',
    'JUMP_RESTORE_VERIFY_MS = 140',
    'JUMP_RESTORE_RETRY_MS = 70',
    'JUMP_RESTORE_MAX_WRITES = 2',
    'JUMP_RESTORE_DEADLINE_MS = 800',
    'PRE_SWAP_CAPTURE_WAIT_MS = 1100',
  ]
  for (const s of need) c.ok(dock.includes('export const ' + s), `导出常量 ${s}`)
  c.ok(dock.includes("'getLastScrollAt'"), 'UseSymbolDockOptions.kb 的 Partial<Pick<KeyboardAvoid,…>> 含 getLastScrollAt')
})

m.test('A2 getLastScrollAt：use-keyboard-avoid 导出「最近一次 onScroll 时刻」，onScroll 真写入，dock 两侧均防御性取用', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(kb.includes('getLastScrollAt?: () => number'), 'KeyboardAvoid 接口声明 getLastScrollAt')
  c.ok(kb.includes('const getLastScrollAt = useCallback(() => lastScrollEventAtRef.current, [])'), '实现返回 lastScrollEventAtRef.current')
  const iScroll = kb.indexOf('const onScroll = useCallback')
  const scrollBody = kb.slice(iScroll, kb.indexOf('}, [])', iScroll))
  c.ok(scrollBody.includes('lastScrollEventAtRef.current = now'), 'onScroll 用同一个 now 记最近滚动时刻（与业务状态同源）')
  const iRet = kb.lastIndexOf('return {')
  c.ok(kb.slice(iRet).includes('getLastScrollAt,'), 'return 对象导出 getLastScrollAt')
  c.ok(!/onScroll[\s\S]{0,1800}setScrollTop\(/.test(kb), 'D-370 口径保持：onScroll 仍零 setState')
  c.ok(dock.includes('typeof kbRef.current.getLastScrollAt === \'function\' ? kbRef.current.getLastScrollAt() : 0'), '切回/居中侧防御性取 getLastScrollAt')
  c.ok(dock.includes('typeof api.getLastScrollAt === \'function\' ? api.getLastScrollAt() : 0'), '回锚侧防御性取 getLastScrollAt')
})

m.test('A3 切回键盘校正：写完/首次带内隔 VERIFY 复核、带内确认一次才收工、补写封顶 2 次、仍只一处 scrollBy', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const i = dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback')
  const body = dock.slice(i, dock.indexOf('const scheduleJumpRestore = useCallback', i))
  c.ok(i > 0 && body.length > 500, '定位 scheduleKeyboardCaretCorrect')
  c.ok(body.includes('let writes = 0') && body.includes('let confirmed = false'), '闭包内写入计数与带内确认位')
  c.ok(body.includes('SCROLL_SETTLE_QUIET_MS') && body.includes('getLastScrollAt'), '量之前先静置门控')
  c.ok(body.includes('if (lastScrollAt > 0 && Date.now() - lastScrollAt < SCROLL_SETTLE_QUIET_MS)'), '静置门控条件（距最后 onScroll < 200ms 只等不量）')
  c.ok(body.includes('if (confirmed) { finish(); return }') && body.includes('confirmed = true'), '首次带内只记确认位、第二次带内才收工')
  c.ok(body.includes('armNext(KEYBOARD_SWAP_VERIFY_MS)'), '写后 / 带内确认后隔 VERIFY 复核')
  c.ok(body.includes('if (writes >= KEYBOARD_SWAP_MAX_WRITES)') && body.includes('writes += 1') && body.includes('confirmed = false'),
    '补写封顶 2 次，重新归零确认位')
  c.ok(body.includes('n: writes + 1'), 'swap.write 埋点带第几次写入')
  c.eq((body.match(/scrollBy\(/g) || []).length, 1, '只一处 scrollBy（force:true）')
  c.ok(body.includes('kbRef.current.scrollBy(dy, { force: true })'), '写入仍走 force:true')
  c.ok(!body.includes('setInterval'), '⛔ 无 setInterval')
})

m.test('A4 点框居中闭环：caretY 不 clamp、centerAlive 让路、静置才量、带内两拍收工、封顶 2 写 + deadline', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const i = dock.indexOf('const revealBoxReveal = useCallback')
  const body = dock.slice(i, dock.indexOf('const textareaBridge = useMemo', i))
  c.ok(body.includes('const caretY = touchY + drift'), '触点行当前屏幕Y 直接取 touchY + drift')
  c.ok(!body.includes('Math.max(0, touchY + drift)'), 'D-375：不再 clamp 到 0（推出屏幕上沿时负数才是真位置）')
  c.ok(body.includes('const gen = centerGenRef.current') && body.includes('const deadlineAt = Date.now() + KEYBOARD_CENTER_DEADLINE_MS'), '代际令牌与总时长封顶')
  c.ok(body.includes('const centerAlive = (): boolean => {'), '闭环存活判定中心化')
  c.ok(body.includes('if (gen !== centerGenRef.current) return false'), '代际令牌作废在途回调')
  // D-376：触点快照改为局部可变量（tapAt 可被容器层触点兜底改写），判定仍比对本地 tapAt
  c.ok(body.includes('if (lastInputAtRef.current > tapAt) return false'), '用户已开始打字 ⇒ 立即让路（不抢屏）')
  c.ok(body.includes('if (userDraggedSince()) return false'), '手指拖屏 ⇒ 让路')
  c.ok(body.includes('if (Date.now() > deadlineAt) return false'), '总时长封顶后停工')
  c.ok(body.includes('SCROLL_SETTLE_QUIET_MS') && body.includes('KEYBOARD_CENTER_POLL_MS'), '量之前静置门控 + 轮询间隔常量')
  c.ok(body.includes('if (writes >= KEYBOARD_CENTER_MAX_WRITES) return'), '越界补写封顶 2 次')
  c.ok(body.includes('armCenterBeat(KEYBOARD_CENTER_VERIFY_MS)'), '写后 / 带内隔 VERIFY 复核')
  c.ok(body.includes('inBand += 1') && body.includes('if (inBand >= 2)') && body.includes("tr('reveal.done', { writes, beats })"), '带内两拍确认才收工并记 reveal.done')
  c.eq((body.match(/scrollBy\(/g) || []).length, 1, 'reveal 内只一处 scrollBy')
  c.ok(body.includes('kbRef.current.scrollBy(dy, { force: true })'), '居中仍走 force:true')
  const iClear = dock.indexOf('const clearCenterTimer = () =>')
  c.ok(dock.slice(iClear, iClear + 260).includes('centerGenRef.current += 1'), 'clearCenterTimer 自增代际令牌（关闭后迟到回调必被作废）')
  const iInput = dock.indexOf('const onDockInputImpl = useCallback')
  const inputHead = dock.slice(iInput, iInput + 400)
  c.ok(inputHead.includes('lastInputAtRef.current = Date.now()'), 'onDockInputImpl 首行即记打字时刻')
})

m.test('A5 回车/删除回锚有界复核：沿用锚点、静置后复核、retry 埋点、封顶 2 写/800ms、无 getPreBurstScrollTop 不回锚', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const i = dock.indexOf('const scheduleJumpRestore = useCallback')
  const body = dock.slice(i, dock.indexOf('const publishPanel = useCallback', i))
  c.ok(i > 0 && body.length > 500, '定位 scheduleJumpRestore')
  c.ok(body.includes('const pending = jumpRestoreTimerRef.current !== null') && body.includes('jumpRestoreAnchorRef.current'),
    '连按判定 + 锚点记忆变量')
  c.ok(body.includes('if (!pending || !(jumpRestoreAnchorRef.current > 0))') && body.includes('jumpRestoreWritesRef.current = 0'),
    '连按沿用同一锚点与已写次数；否则锚定新锚点')
  c.ok(body.includes('const anchorNow = typeof api0.getPreBurstScrollTop === \'function\' ? api0.getPreBurstScrollTop() : 0'),
    '宿主未提供 getPreBurstScrollTop ⇒ 锚点 0（宁可不回锚）')
  c.ok(body.includes('jumpRestoreDeadlineRef.current = at + JUMP_RESTORE_DEADLINE_MS'), '总时长 800ms 封顶')
  c.ok(body.includes('JUMP_RESTORE_VERIFY_MS') && body.includes('JUMP_RESTORE_RETRY_MS') && body.includes('JUMP_RESTORE_MAX_WRITES'), '复核 / 静置重试 / 写入封顶常量')
  c.ok(body.includes('if (!first) {') && body.includes('SCROLL_SETTLE_QUIET_MS'), '复核拍（非首拍）先静置门控')
  c.ok(body.includes('jumpRestoreTimerRef.current = setTimeout(() => { jumpRestoreTimerRef.current = null; attempt(false) }, JUMP_RESTORE_RETRY_MS)'),
    '未静置按 RETRY 重排（到 deadline 为止）')
  c.ok(body.includes('retry: first ? 0 : 1'), 'jump.restore 埋点区分首拍/复核')
  c.ok(body.includes('if (jumpRestoreWritesRef.current >= JUMP_RESTORE_MAX_WRITES) return'), '写入封顶 2 次')
  c.eq((body.match(/setTimeout\(/g) || []).length, 3, '三处 setTimeout（首拍 / 复核 / 静置重试）')
  c.eq((body.match(/scrollTo\(/g) || []).length, 1, '只有一处 scrollTo（写入受封顶保护）')
  c.ok(!body.includes('setInterval') && !body.includes('runBeat'), '⛔ setInterval / ⛔ 无界轮询')
})

m.test('A6 诊断面板导出 txt：写 USER_DATA_PATH/utf8 → wx.shareFileMessage 转发 → 失败/不支持回落剪贴板', (c) => {
  const panel = read('src/components/dev-trace-panel.tsx')
  c.ok(panel.includes('const [exporting, setExporting] = useState(false)'), '导出中状态')
  c.ok(panel.includes('const handleExport = () => {'), 'handleExport 处理器')
  c.ok(panel.includes('globalThis as unknown as') && panel.includes('wx?: {'), '走原生 wx（Taro 4.x 无 getFileSystemManager 运行时）')
  c.ok(panel.includes('getFileSystemManager') && panel.includes('USER_DATA_PATH'), '取文件系统管理器与用户目录')
  c.ok(panel.includes('encoding: \'utf8\''), 'UTF-8 写出')
  c.ok(panel.includes('`gk-trace-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.txt`'),
    '文件名 gk-trace-MM-DD-HHmmss.txt')
  c.ok(panel.includes('typeof wxApi.shareFileMessage === \'function\'') && panel.includes('wxApi.shareFileMessage({'), '写成功即调 shareFileMessage 转发')
  c.ok(panel.includes("'已导出 ' + fileName"), '转发成功提示')
  c.ok(panel.includes("'已保存 ' + fileName + '，已复制全文'"), '转发不可用/失败：提示文件已保存并回落复制')
  c.ok(panel.includes("'写出文件失败，已复制全文'") && panel.includes("'当前环境不支持导出，已复制全文'"), '写出失败 / 环境不支持两种回落文案')
  c.ok((panel.match(/Taro\.setClipboardData\(\{ data: body \}\)/g) || []).length >= 4, '各失败分支统一回落 setClipboardData({ data: body })')
  c.ok(panel.includes('onClick={handleExport}') && panel.includes("exporting ? '导出中' : '导出txt'"), '按钮挂接 + 导出中文案')
  c.ok(panel.includes('输入诊断日志（导出 txt 发给开发）'), '标题文案更新')
  c.ok(panel.includes('>诊</Text>') && panel.includes('traceReset()') && panel.includes('setClipboardData'), '原有悬浮入口 / 清空 / 复制保留')
  const iPoll = panel.indexOf('useEffect(() => {')
  c.ok(panel.slice(iPoll, iPoll + 400).includes('if (!open) return') && panel.slice(iPoll, iPoll + 400).includes('setInterval'),
    '轮询仍只在打开后运行（收起即停）')
})

m.test('A7 红线不回潮：ui/textarea 零改动、无 setInterval 轮询、无行高估算/旧五拍、解析导入仍不碰网络', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const ta = read('src/components/ui/textarea.tsx')
  const panel = read('src/components/dev-trace-panel.tsx')
  c.ok(!dock.includes('setInterval('), '⛔ 无 setInterval')
  c.ok(!dock.includes('estimateCaretLine') && !dock.includes('KEYBOARD_CARET_CORRECT_BEATS_MS'), '无行高估算、无旧五拍轮询')
  c.ok(ta.includes('textarea') && !ta.includes('D-375') && !ta.includes('D-372') && !ta.includes('D-373'), 'ui/textarea.tsx 零改动')
  c.ok(!panel.includes('@/network') && !panel.includes('request('), '诊断面板不引入网络请求')
  const iT = dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback')
  const kbBody = dock.slice(iT, dock.indexOf('const scheduleJumpRestore = useCallback', iT))
  c.ok(kbBody.includes('armNext(KEYBOARD_CARET_CORRECT_FIRST_MS)') && kbBody.includes('KEYBOARD_CARET_CORRECT_DEADLINE_MS'), '首查 720ms + 2.5s 总封顶仍在')
})

/* ==========================================================================================
 * B 组：切回键盘校正的静置门控 + 有界复核（真跑 hook）
 * ======================================================================================== */

m.test('B1 切回后原生连滚未静置 ⇒ 不量不写；静置后量一次写 1 次；复核带内确认后收工', (c) => {
  const w = createWorld()
  try {
    switchReady(w) // 切回后 +65ms（缓存命中同步完成）
    c.eq(w.get().q.open, false, '前置：已切回键盘（缓存命中即完成）')
    w.advance(625) // 切回后 690ms（720ms 首查未到）
    w.emitScroll(0) // 原生在 690ms 还有一次滚动（静置窗刷新）
    w.advance(50) // 切回后 740ms：720 首查 tick 距滚动 30ms < 200ms ⇒ 只等不量
    c.eq(w.state.scrollByCalls.length, 0, '首查 tick 在连滚未静置期 ⇒ 不量不写')
    w.advance(160) // 切回后 900ms：800 / 880 tick 距滚动 110 / 190ms 仍未静置 ⇒ 只等不量
    c.eq(w.state.scrollByCalls.length, 0, '连滚未静置期间 0 次测量写入（旧实现 720ms 就已量瞬时几何写错）')
    w.advance(100) // 切回后 1000ms：960ms tick 距最后滚动 270ms ≥ 200ms ⇒ 量并写
    c.eq(w.state.scrollByCalls.length, 1, '静置后量到并写 1 次（旧实现常在滚动中途写）')
    c.eq(w.state.scrollByCalls[0], SWAP_DY, `位移按落定几何算（dy=${SWAP_DY}）`)
    c.ok(w.state.scrollByArgs[0].force === true, '仍走 force:true')
    w.advance(2000)
    c.eq(w.state.scrollByCalls.length, 1, '复核拍量到带内（dy=0）确认后收工，不补写')
  } finally {
    w.cleanup()
  }
})

m.test('B2 写完原生再拽一次 ⇒ 复核拍补写第 2 次；再拽也不写第 3 次（封顶 2 次，不轮回）', (c) => {
  const w = createWorld()
  try {
    switchReady(w)
    w.advance(715) // 切回后 720ms：首查（无滚动史 ⇒ 静置通过）立即量并写 1 次
    c.eq(w.state.scrollByCalls.length, 1, '前置：首查写 1 次')
    c.eq(w.state.scrollByCalls[0], SWAP_DY, `首写 dy=${SWAP_DY}`)
    w.advance(180) // 切回后 900ms
    w.emitScroll(0) // 平台又把视口拽回（出带）
    w.advance(320) // 切回后 1220ms：复核 1080 未静置→延 1160 静置后量到 dy≠0 ⇒ 补写第 2 次
    c.eq(w.state.scrollByCalls.length, 2, '复核拍发现又被拽走 ⇒ 补写 1 次')
    c.eq(w.state.scrollByCalls[1], SWAP_DY, '补写位移与首写同目标')
    w.advance(80) // 切回后 1300ms
    w.emitScroll(0) // 再拽一次（越过第 2 次复核）
    w.advance(500) // 切回后 1800ms：复核 1520 量到 dy≠0 但 writes=2 ⇒ 收工不写
    c.eq(w.state.scrollByCalls.length, 2, '封顶 2 次后不再补写（不轮回）')
    w.advance(3000)
    c.eq(w.state.scrollByCalls.length, 2, '长时推进仍 0 追加写入')
  } finally {
    w.cleanup()
  }
})

m.test('B3 首次量到带内只记确认位、隔 VERIFY 再量仍带内才收工；期间 0 写入', (c) => {
  const w = createWorld()
  try {
    switchReady(w)
    w.emitScroll(SWAP_DY) // 视口已在带内（nativePos 90 ⇒ caretY 410）
    w.advance(720) // 切回后 725ms：720 tick 静置（距 5ms 的滚动 715ms）且 dy=0 ⇒ 只记确认位
    c.eq(w.state.scrollByCalls.length, 0, '带内 0 写入')
    w.advance(360) // 切回后 1085ms：确认拍 1080 仍带内 ⇒ 收工
    w.advance(40)
    c.eq(w.state.scrollByCalls.length, 0, '确认后仍 0 写入')
    w.advance(2000)
    c.eq(w.state.scrollByCalls.length, 0, '长期 0 写入')
  } finally {
    w.cleanup()
  }
})

m.test('B4 首次带内确认后平台又拽走 ⇒ 确认拍（静置后）补写 1 次并重新收敛', (c) => {
  const w = createWorld()
  try {
    switchReady(w)
    w.emitScroll(SWAP_DY)
    w.advance(720) // 720 tick：dy=0 ⇒ 确认位 1、排 360ms 复核（1080）
    c.eq(w.state.scrollByCalls.length, 0, '前置：带内 0 写')
    w.advance(225) // 切回后 950ms
    w.emitScroll(0) // 平台把视口拽回（出带，dy 会变回 90）
    w.advance(250) // 切回后 1200ms：1080 未静置→延 1160 静置后量到出带 ⇒ 补写
    c.eq(w.state.scrollByCalls.length, 1, '确认拍抓住平台二次挪动并补写')
    c.eq(w.state.scrollByCalls[0], SWAP_DY, '补写把视口拉回带内')
    w.advance(2000)
    c.eq(w.state.scrollByCalls.length, 1, '复位后复核带内确认，收工不再写')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * C 组：点框居中的静置门控 + 有界闭环（真跑 hook）
 * ======================================================================================== */

const BOX_TOP_CONTENT = 77.4 // 文本框在内容坐标里的上沿（LOG: 聚焦时原生滚到 77.4＝框顶对齐视口顶）

/** 点框场景：键盘 300、触点屏 Y 300、触点时原生滚动位 1525；框从内容 77.4 起（高 2000） */
function centerTap(w, opt = {}) {
  w.emitKeyboard(300)
  w.emitScroll(opt.tapScroll != null ? opt.tapScroll : 1525)
  w.state.resolveRect = (sel) => (sel === '#q-box' ? { top: BOX_TOP_CONTENT, bottom: BOX_TOP_CONTENT + 2000, height: 2000 } : null)
  w.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: opt.tapY != null ? opt.tapY : 300 }] })
  w.get().q.revealBoxReveal('#q-box', { keyboardHeight: 300 })
}

m.test('C1 原生聚焦后连滚（77.4→1131→2115，中途 <200ms 静默）⇒ 不在中途量；静置后按未 clamp 的负屏幕Y算出 dy 并 1 次写入收敛', (c) => {
  const w = createWorld()
  try {
    centerTap(w) // t=0，首拍在 360ms
    w.advance(150) // 150
    w.emitScroll(77.4) // 原生 scrollIntoView 对齐框顶（LOG: 1525→77.4）
    w.advance(180) // 330
    w.emitScroll(1131.2)
    w.advance(30) // 360：首拍 tick ⇒ 距滚动 30ms 未静置 ⇒ 只排 80ms 后
    c.eq(w.state.scrollByCalls.length, 0, '滚动未静置 ⇒ 首拍不量不写')
    w.advance(60) // 420
    w.emitScroll(2115.2)
    w.advance(140) // 560：440/520 tick 都未静置
    c.eq(w.state.scrollByCalls.length, 0, '连滚中两次 tick（440/520）仍只等不量')
    w.advance(180) // 740：600 tick 未静置（距 420 为 180<200）→ 680 tick 静置（260ms）→ 量并写
    c.eq(w.state.scrollByCalls.length, 1, '静置后量到并写 1 次')
    // 静置位置 native=2115.2：drift=1525−2115.2=−590.2，caretY=300−590.2=−290.2（未 clamp），中点 223 ⇒ dy=−513
    c.eq(w.state.scrollByCalls[0], -513, 'dy = 未 clamp 的触点行屏幕Y(−290) − 可见带中点(223) = −513（旧 clamp 会算成 −223）')
    c.ok(w.state.scrollByCalls[0] !== -223, '确非旧 clamp 口径')
    c.ok(w.state.scrollByArgs[0].force === true, '居中写入 force:true')
    w.advance(2000) // 480ms 复核在带内、再一拍确认后收工
    c.eq(w.state.scrollByCalls.length, 1, '复核带内两拍确认后收工，不补写')
  } finally {
    w.cleanup()
  }
})

m.test('C2 触点后用户已开始打字（onDockInput）⇒ 居中闭环立即让路（0 次测量写入、0 残留定时器）', (c) => {
  const w = createWorld()
  try {
    centerTap(w)
    w.advance(150) // 150
    w.emitScroll(77.4)
    w.advance(50) // 200
    w.get().q.textareaBridge.onDockInput(w.state.text.length, w.state.text) // 同文本：只记打字时刻
    w.advance(400) // 600：360 首拍 tick 时 centerAlive 见 lastInputAt > tapAt ⇒ 直接 return
    c.eq(w.state.scrollByCalls.length, 0, '已开始打字 ⇒ 首拍 0 写入')
    w.advance(3000)
    c.eq(w.state.scrollByCalls.length, 0, '后续 0 写入（闭环已停，不再与打字抢屏）')
  } finally {
    w.cleanup()
  }
})

m.test('C3 越界补写封顶 2 次：每次平台拽回框首都会补写，到 2 次后不再写、也不再排拍（不轮回）', (c) => {
  const w = createWorld()
  try {
    centerTap(w)
    w.advance(150)
    w.emitScroll(77.4)
    w.advance(210) // 360 首拍：lastScroll 150 → 静置 210 ≥200 ⇒ 量：caretY=1747.6、中点 223 ⇒ dy=1525，写 1
    c.eq(w.state.scrollByCalls.length, 1, '前置：首拍写 1 次')
    c.eq(w.state.scrollByCalls[0], 1525, '首拍把触点行居中（dy=1525）')
    w.advance(340) // 700
    w.emitScroll(77.4) // 平台又拽回框首
    w.advance(250) // 950：复核 840 未静置→920 静置后量到 dy=1525 ⇒ 补写第 2 次
    c.eq(w.state.scrollByCalls.length, 2, '复核拍补写第 2 次')
    w.advance(150) // 1100
    w.emitScroll(77.4) // 再拽回框首
    w.advance(400) // 1500：复核 1400 量到 dy≠0 但 writes=2 ⇒ 直接 return（不写、不排）
    c.eq(w.state.scrollByCalls.length, 2, '封顶 2 次后不再补写')
    w.advance(3000)
    c.eq(w.state.scrollByCalls.length, 2, '长时推进仍 0 追加写入')
  } finally {
    w.cleanup()
  }
})

m.test('C4 原生持续滚动到总时长封顶（2400ms）⇒ 闭环超时收工，全程 0 写入', (c) => {
  const w = createWorld()
  try {
    centerTap(w)
    for (let i = 0; i < 26; i++) {
      w.advance(100)
      w.emitScroll(77.4) // 每 100ms 都刷一次滚动 ⇒ 永远静置不满 200ms
    }
    w.advance(1200)
    c.eq(w.state.scrollByCalls.length, 0, '未静置到 deadline ⇒ 一 px 不写（不乱量乱推）')
    w.advance(2000)
    c.eq(w.state.scrollByCalls.length, 0, '超时后闭环已停，后续 0 写入')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * D 组：回车 / 删除回锚的静置门控 + 有界复核（真跑 hook）
 * ======================================================================================== */

function readyAt(w, anchor) {
  w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
  w.emitKeyboard(300)
  w.emitScroll(anchor)
  w.advance(500)
  w.resetCalls()
}

function fireInput(w, next) {
  w.state.text = next
  w.get().q.textareaBridge.onDockInput(next.length, next)
}

m.test('D1 首拍回锚后原生又拽走 ⇒ 复核拍静置门控（未静置按 70ms 重试）→ 静置后补写第 2 次；封顶 2 次不轮回', (c) => {
  const w = createWorld()
  try {
    readyAt(w, 1490)
    const t = w.state.text
    fireInput(w, t.slice(0, 8) + '\n' + t.slice(8)) // t=0 回车 ⇒ 110ms 首拍
    w.advance(44)
    w.emitScroll(1287) // 原生向上拽走
    w.advance(60) // 104 < 110
    c.eq(w.state.scrollToCalls.length, 0, '首拍未到不写')
    w.advance(20) // 124：110ms 首拍 ⇒ scrollTo(1490)；写后 24ms 回声、140ms 后排复核
    c.eq(w.state.scrollToCalls.length, 1, '首拍回锚 1 次')
    c.eq(w.state.scrollToCalls[0], 1490, '回锚目标 1490')
    w.advance(56) // 180
    w.emitScroll(1300) // 原生在首拍后又把视口拽走
    w.advance(70) // 250：复核拍 250 距滚动 70ms 未静置 ⇒ 按 RETRY 70ms 重排，不写
    c.eq(w.state.scrollToCalls.length, 1, '复核拍未静置不补写（旧实现/无门控会在此乱写）')
    w.advance(70) // 320：距滚动 140ms 仍未静置 ⇒ 再重排
    c.eq(w.state.scrollToCalls.length, 1, '仍未静置继续等（不写）')
    w.advance(70) // 390：距滚动 210ms 静置 ⇒ 仍被拽走 ⇒ 补写第 2 次
    c.eq(w.state.scrollToCalls.length, 2, '静置后确认被拽走 ⇒ 补写第 2 次')
    c.eq(w.state.scrollToCalls[1], 1490, '补写仍锚 1490')
    w.advance(3000)
    c.eq(w.state.scrollToCalls.length, 2, '封顶 2 次后不再补写（不轮回）')
  } finally {
    w.cleanup()
  }
})

m.test('D2 向下回正到锚点后不再写；被向上拽 5px（<8px 容差）也不写', (c) => {
  const w = createWorld()
  try {
    readyAt(w, 1490)
    const t = w.state.text
    fireInput(w, t.slice(0, 8) + '\n' + t.slice(8))
    w.advance(44)
    w.emitScroll(1485) // 只被拽 5px（容差内）
    w.advance(1200)
    c.eq(w.state.scrollToCalls.length, 0, '容差内噪声不写')
    w.advance(500)
    c.eq(w.state.scrollToCalls.length, 0, '复核拍同样不写')
  } finally {
    w.cleanup()
  }
})

m.test('D3 连续回车沿用同一锚点：第二段爆发前的 getPreBurstScrollTop 已是被拽歪的 1300，仍回锚最初的 1490', (c) => {
  const w = createWorld()
  try {
    readyAt(w, 1490)
    w.advance(10)
    w.emitScroll(1300) // 原生先拽歪（此刻 burstStart=1490、native=1300）
    w.advance(90) // readyAt 后 100ms
    const t1 = w.state.text
    fireInput(w, t1 + '\n') // 第 1 次回车：距滚动 90ms<120 ⇒ 锚点取 burstStart=1490；首拍排到 +110
    w.advance(31) // readyAt 后 131ms：距最近滚动(MR 100+10? 实际 110 的相对) 已 >120ms ⇒ getPreBurstScrollTop 现在是 1300
    fireInput(w, w.state.text + '\n') // 第 2 次回车（连按，pending 有定时器）⇒ 必须沿用 1490
    w.advance(150) // 到第二段首拍 110ms 到点：native 1300 <1482 ⇒ scrollTo(1490)
    c.eq(w.state.scrollToCalls.length, 1, '连按只保留后一次定时器，最终回锚 1 次')
    c.eq(w.state.scrollToCalls[0], 1490, '沿用最初锚点 1490（未误把已被拽歪的 1300 当锚点）')
    w.advance(2000)
    c.eq(w.state.scrollToCalls.length, 1, '回锚到位后复核不再写')
  } finally {
    w.cleanup()
  }
})

m.test('D4 宿主未提供 getPreBurstScrollTop（旧 mock/极简宿主）⇒ 无锚点不回锚（宁可不回也不乱回）', (c) => {
  const w = createWorld({ omitPreBurst: true })
  try {
    readyAt(w, 1490)
    const t = w.state.text
    fireInput(w, t.slice(0, 8) + '\n' + t.slice(8))
    w.advance(44)
    w.emitScroll(1287)
    w.advance(1500)
    c.eq(w.state.scrollToCalls.length, 0, '缺 getPreBurstScrollTop ⇒ 锚点 0 ⇒ 0 次回锚（不改变原生位置）')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * E 组：诊断面板「导出 txt」行为（假 React + 假 wx：写盘 utf8 → 转发 → 失败回落）
 * ======================================================================================== */

function createPanel(traceBody) {
  const slots = []
  let idx = 0
  let tree = null
  const taroCalls = { toasts: [], clipboard: [] }
  const ReactShim = {
    useState(init) {
      const i = idx++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
      const set = (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }
      return [slots[i], set]
    },
    useEffect() { /* 轮询副作用与导出无关：不执行，避免真实 setInterval */ },
  }
  const jsxRuntime = {
    jsx: (type, props) => ({ type, props: props || {} }),
    jsxs: (type, props) => ({ type, props: props || {} }),
    Fragment: 'Fragment',
  }
  const taroMock = {
    setClipboardData: (o) => { taroCalls.clipboard.push(o && o.data) },
    showToast: (o) => { taroCalls.toasts.push(o && o.title) },
  }
  const traceMod = {
    trace: () => {},
    traceCopyText: () => traceBody(),
    traceReset: () => {},
  }
  const mod = loadTs(read('src/components/dev-trace-panel.tsx'), {
    react: ReactShim,
    '@tarojs/taro': { default: taroMock },
    '@tarojs/components': { View: 'View', Text: 'Text', ScrollView: 'ScrollView' },
    '@/lib/input-trace': traceMod,
    'react/jsx-runtime': jsxRuntime,
  }, true)
  const Panel = mod.default
  const render = () => { idx = 0; tree = Panel(); return tree }
  return { render, getTree: () => tree, taroCalls }
}

function textOf(node) {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.props) return textOf(node.props.children)
  return ''
}
function findByText(node, label) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findByText(n, label)
      if (r) return r
    }
    return null
  }
  if (node.props && typeof node.props.onClick === 'function' && textOf(node) === label) return node
  const kids = node.props && node.props.children
  if (kids != null) {
    if (Array.isArray(kids)) {
      for (const k of kids) {
        const r = findByText(k, label)
        if (r) return r
      }
    } else {
      return findByText(kids, label)
    }
  }
  return null
}

const EXPORT_BODY = 'gk-trace 12-31 10:48 · 49e6ae7 | android/ALT-AL10\nLOG 1 …\nLOG 800 …\n'

/** 打开面板并取出「导出txt」按钮的 onClick（真实组件渲染，非源码文本） */
function openExportHandler(panel) {
  const rootClosed = panel.render()
  const dot = findByText(rootClosed, '诊')
  if (!dot) throw new Error('未找到悬浮入口「诊」')
  dot.props.onClick()
  const rootOpen = panel.render()
  const btn = findByText(rootOpen, '导出txt')
  if (!btn) throw new Error('未找到「导出txt」按钮')
  return btn.props.onClick
}

m.test('E1 导出成功：writeFile(USER_DATA_PATH/gk-trace-MM-DD-HHmmss.txt, 全文, utf8) → shareFileMessage 转发 → 提示已导出', (c) => {
  const origWx = globalThis.wx
  const panel = createPanel(() => EXPORT_BODY)
  let written = null
  let shared = null
  globalThis.wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager: () => ({ writeFile: (o) => { written = o } }),
    shareFileMessage: (o) => { shared = o },
  }
  try {
    const onClick = openExportHandler(panel)
    onClick()
    c.ok(written !== null, '点「导出txt」即调 writeFile')
    c.ok(/^wxfile:\/\/usr\/gk-trace-\d{2}-\d{2}-\d{6}\.txt$/.test(written.filePath), `文件路径落在 USER_DATA_PATH（实得 ${written.filePath}）`)
    c.eq(written.data, EXPORT_BODY, '写出内容＝traceCopyText() 全文')
    c.eq(written.encoding, 'utf8', 'UTF-8 编码')
    written.success()
    c.ok(shared !== null, '写成功即调 wx.shareFileMessage')
    c.eq(shared.filePath, written.filePath, '转发同一个文件')
    c.ok(/^gk-trace-\d{2}-\d{2}-\d{6}\.txt$/.test(shared.fileName), '带 fileName 供聊天里显示')
    shared.success()
    c.ok(panel.taroCalls.toasts.some((t) => String(t).startsWith('已导出 gk-trace-')), '转发成功提示「已导出 …txt」')
    c.eq(panel.taroCalls.clipboard.length, 0, '成功路径不复制剪贴板（不覆盖用户剪贴板）')
  } finally {
    if (origWx === undefined) delete globalThis.wx
    else globalThis.wx = origWx
  }
})

m.test('E2 writeFile 失败 ⇒ 回落复制全文 + 提示写出失败', (c) => {
  const origWx = globalThis.wx
  const panel = createPanel(() => EXPORT_BODY)
  let written = null
  let shared = null
  globalThis.wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager: () => ({ writeFile: (o) => { written = o } }),
    shareFileMessage: (o) => { shared = o },
  }
  try {
    const onClick = openExportHandler(panel)
    onClick()
    written.fail({ errMsg: 'writeFile:fail no space' })
    c.ok(shared === null, '写盘失败不转发')
    c.eq(panel.taroCalls.clipboard[0], EXPORT_BODY, '失败回落 setClipboardData(全文)')
    c.ok(panel.taroCalls.toasts.some((t) => String(t).includes('写出文件失败，已复制全文')), '提示写出失败已复制')
  } finally {
    if (origWx === undefined) delete globalThis.wx
    else globalThis.wx = origWx
  }
})

m.test('E3 shareFileMessage 失败 / 不可用 ⇒ 仍提示文件已保存并回落复制全文', (c) => {
  const origWx = globalThis.wx
  try {
    // ① 转发失败
    const p1 = createPanel(() => EXPORT_BODY)
    let written = null
    globalThis.wx = {
      env: { USER_DATA_PATH: 'wxfile://usr' },
      getFileSystemManager: () => ({ writeFile: (o) => { written = o } }),
      shareFileMessage: (o) => { o.fail({ errMsg: 'shareFileMessage:fail cancel' }) },
    }
    openExportHandler(p1)()
    written.success()
    c.eq(p1.taroCalls.clipboard[0], EXPORT_BODY, '转发失败回落复制全文')
    c.ok(p1.taroCalls.toasts.some((t) => /已保存 gk-trace-.*，已复制全文/.test(String(t))), '提示已保存路径 + 已复制')

    // ② 宿主没有 shareFileMessage
    const p2 = createPanel(() => EXPORT_BODY)
    let written2 = null
    globalThis.wx = {
      env: { USER_DATA_PATH: 'wxfile://usr' },
      getFileSystemManager: () => ({ writeFile: (o) => { written2 = o } }),
    }
    openExportHandler(p2)()
    written2.success()
    c.eq(p2.taroCalls.clipboard[0], EXPORT_BODY, '无转发能力时回落复制全文')
    c.ok(p2.taroCalls.toasts.some((t) => /已保存 gk-trace-.*，已复制全文/.test(String(t))), '提示文件已保存')
  } finally {
    if (origWx === undefined) delete globalThis.wx
    else globalThis.wx = origWx
  }
})

m.test('E4 wx / 文件系统不可用（如 H5 或极简环境）⇒ 直接复制全文并提示不支持导出', (c) => {
  const origWx = globalThis.wx
  const panel = createPanel(() => EXPORT_BODY)
  delete globalThis.wx
  try {
    const onClick = openExportHandler(panel)
    onClick()
    c.eq(panel.taroCalls.clipboard[0], EXPORT_BODY, '无 wx ⇒ 直接 setClipboardData(全文)')
    c.ok(panel.taroCalls.toasts.some((t) => String(t).includes('当前环境不支持导出，已复制全文')), '提示当前环境不支持导出')
  } finally {
    if (origWx === undefined) delete globalThis.wx
    else globalThis.wx = origWx
  }
})

export default m
