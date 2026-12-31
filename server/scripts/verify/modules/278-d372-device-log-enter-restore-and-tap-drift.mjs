// 模块 278：D-372（思傅 2026-12-31 真机黑匣子 `2026.12.31.2` 日志 800 条取证）
//
// 思傅原话：
//   「在文本框的下部区域内，只要回车就开始跳，向光标所在区域的上部跳；B 的每一轮切回后落点是光标上方；
//     这次又多出了一个 BUG，即在点击文本框后，屏幕会直接跳到文本框最开始的地方，等你滑动到点击位置时，
//     软键盘会消失，等你再点击时又跳到文本框开头」
//
// 日志结论（`.tmp/d371-log.txt`，华为 ALT-AL10 / 微信 8.0.81）：
//  A 回车向上跳：7 次末尾回车，换行分支零 JS 滚动（D-367 口径），但原生在 bindinput 后 ~44ms 把 scroll-view
//    向上拽走（`p=0/u=0` 无 JS 指令）：59374 1490.6→59419 1287、66802 1510.1→66849 1321、
//    72411 1412.2→72457 1355.8、83660 1631.4→83706 1458.9、89409 1873.3→89458 1492.8。
//    ⇒ D-367「滚动只归原生」的前提不成立：原生往上拽是「向光标所在区域上部跳」，必须单次回锚。
//  B 切回键盘落点偏上：5/5 轮 `dock.back → dock.back.run {"snap":null}`（恰好 60ms＝PRE_SWAP_CAPTURE_TIMEOUT_MS），
//    真机上面板 2000+ 节点时 SelectorQuery 60ms 内回不来 ⇒ 快照为空 ⇒ `scheduleKeyboardCaretCorrect` 99 次
//    `swap.tick` 全空转、0 次写入；随后 420ms 首查若量到原生未落定的几何会算错。
//    ⇒ 面板侧 180~880ms 拍点本就实测成功（并驱动过 +539 校正），复用它缓存快照；首查推迟到原生落定后 720ms。
//  C 点框跳到文本框开头：每轮 focus 后原生都先滚到 `77.4`（＝文本框起点，scrollIntoView 对齐框顶）
//    再回 `1525.1` → `2619.5` → `1525.1`（LOG: 102742/102791/102844/103014/103054）。居中原先拿「触点屏幕Y」
//    当光标当前屏幕Y（页面已被原生滚走时已过时），且原生这串自动滚动紧跟用户触点会被记成「用户滚动」⇒
//    非 force 的 scrollBy 被让路屏蔽 ⇒ 永远停在框首。现在：触点时记滚动位，居中时换算触点行当前屏幕Y，
//    首拍 force 写入，漂移（drift≠0）时延后 480ms 复核一拍（仍偏才补最后一次，带内一 px 不写）。
//
// 本模块锁：常量/埋点/清理/缓存快照/单次回锚（向上才回、向下不动、带内不动、碰屏不动）/漂移居中（force + 复核）。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const m = new Module('M278', 'D-372 真机日志定点修复：回车/删除单次回锚（向上拽才拉回）+ 切换快照面板侧缓存 + 点框漂移居中')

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

/**
 * 构建键盘态世界：
 *  - 选择器矩形按「内容坐标 − 原生滚动位」换算成屏幕坐标（滚动后框会跟着动，和真机一致）；
 *  - scrollTo/scrollBy 都记录（含 force 参数）；scrollTo 24ms 后回 onScroll 回声；
 *  - platformScroll = 平台自动滚（不记手指触摸），fingerScroll = 用户手指滑（记触摸）。
 */
function createWorld(opts = {}) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: opts.text || '第一行已知条件甲\n第二行推导过程乙\n第三行目标结论丙',
    nativePos: 0,
    scrollToCalls: [],
    scrollByCalls: [],
    scrollByArgs: [],
    resolveRect: null,
    /** >0 时 SelectorQuery.exec 异步回调（模拟真机异步桥），默认 0 同步 */
    execDelayMs: 0,
    kb: null,
    q: null,
  }
  const taroMock = {
    hideKeyboard: () => {},
    getSystemInfoSync: () => ({ platform: 'ios', windowHeight: WIN_H }),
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
                ? {
                    ...raw,
                    top: raw.top - state.nativePos,
                    bottom: (typeof raw.bottom === 'number' ? raw.bottom : raw.top + (raw.height || 0)) - state.nativePos,
                  }
                : null
              if (typeof op.cb === 'function') op.cb(r ? { ...r } : null)
              return r ? { ...r } : null
            })
            if (typeof cb === 'function') cb(out)
            return out
          }
          // 真机 SelectorQuery 回调是异步的（面板 2000+ 节点时 >60ms）；state.execDelayMs 用来模拟非 0 的异步延迟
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
    platformScroll(top) { state.nativePos = top; state.kb.onScroll({ detail: { scrollTop: top } }); rt.rerender() },
    fingerScroll(top) { state.nativePos = top; state.kb.markUserTouch(); state.kb.onScroll({ detail: { scrollTop: top } }); rt.rerender() },
    resetCalls() { state.scrollToCalls.length = 0; state.scrollByCalls.length = 0; state.scrollByArgs.length = 0 },
    cleanup: () => rt.cleanup(),
  }
}

/** 键盘态就绪：聚焦 + 键盘高 300 + 原生静止在 anchor（burst 已过窗） */
function readyAt(w, anchor) {
  w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
  w.emitKeyboard(300)
  w.platformScroll(anchor)
  w.advance(500)
  w.resetCalls()
}

/** 模拟一次回车/删除：改写 text 后喂 onDockInput */
function fireInput(w, next) {
  w.state.text = next
  w.get().q.textareaBridge.onDockInput(next.length, next)
}

/* ==========================================================================================
 * A 组：源码锁（常量 / 埋点 / 清理 / 缓存快照 / 红线）
 * ======================================================================================== */

m.test('A1 D-372 常量与埋点：首查 720 / 回锚 110＋8px 容差 / 复核 480；swap.cap·jump.restore·reveal.center 带 drift·beat', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(dock.includes('KEYBOARD_CARET_CORRECT_FIRST_MS = 720'), 'D-372：切回键盘首查推迟到 720ms（原生落定 +470ms 之后，LOG 103054）')
  c.ok(dock.includes('JUMP_RESTORE_DELAY_MS = 110') && dock.includes('JUMP_RESTORE_TOLERANCE_PX = 8'), '回车/删除回锚：延迟 110ms、容差 8px')
  c.ok(dock.includes('KEYBOARD_CENTER_VERIFY_MS = 480'), '点框居中复核节拍 480ms')
  c.ok(dock.includes("tr('swap.cap'") && dock.includes("tr('jump.restore'"), '新增取证埋点 swap.cap / jump.restore')
  c.ok(dock.includes("tr('reveal.center'") && dock.includes('drift: Math.round(drift)') && dock.includes("beat: beat === 'verify' ? 1 : 0"), 'reveal.center 带 drift 与 beat（首拍/复核可区分）')
})

m.test('A2 回车/删除回锚实现形状（D-375）：锚定系列锚点、静置后复核、封顶 2 写且只一处 scrollTo(锚点)', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const i = dock.indexOf('const scheduleJumpRestore = useCallback')
  const body = dock.slice(i, dock.indexOf('const publishPanel = useCallback', i))
  c.ok(i > 0 && body.length > 200, '定位 scheduleJumpRestore')
  c.ok((body.match(/setTimeout\(/g) || []).length === 3 && !body.includes('setInterval') && !body.includes('runBeat'),
    'D-375：首拍 + 复核拍 + 静置重试（有界 3 处 setTimeout；⛔ setInterval / ⛔ 无界轮询）')
  c.ok(body.includes('JUMP_RESTORE_VERIFY_MS') && body.includes('JUMP_RESTORE_RETRY_MS') && body.includes('JUMP_RESTORE_MAX_WRITES') && body.includes('SCROLL_SETTLE_QUIET_MS') && body.includes('getLastScrollAt'),
    'D-375：复核/静置/封顶常量与 getLastScrollAt 静置门控落位')
  c.ok(body.includes('JUMP_RESTORE_DELAY_MS') && body.includes('JUMP_RESTORE_TOLERANCE_PX'), '延迟与容差走常量')
  c.ok(body.includes('getNativeScrollTop') && body.includes('getPreBurstScrollTop') && body.includes('jumpRestoreAnchorRef'), '只读原生真实位置与「爆发前段首锚点」（D-363 getPreBurstScrollTop 复用；D-375 连按沿用 jumpRestoreAnchorRef）')
  c.ok(body.includes('if (native >= anchor - JUMP_RESTORE_TOLERANCE_PX) return'), '只治「被向上拽走」（scrollTop 变小）；向下滚/没动一 px 不写')
  c.ok(body.includes('if (userTouchedSince(at)) return') && body.includes('if (openRef.current) return') && body.includes('if (!(kbRef.current.keyboardHeight > 0)) return'),
    '用户碰屏 / 面板态 / 键盘高为 0 一律放弃')
  c.eq((body.match(/scrollTo\(/g) || []).length, 1, '回锚只有一处 scrollTo（一次写入）')
  c.ok(body.includes('tr(\'jump.restore\'') && body.includes('api.scrollTo(anchor)'), '埋点后 scrollTo(锚点)')
})

m.test('A3 面板侧拍点缓存切换快照 + capturePanelCaretOffset 缓存命中即同步完成（不再 60ms 空等）', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const iP = dock.indexOf('const schedulePanelCaretCorrect = useCallback')
  const panelBody = dock.slice(iP, dock.indexOf('const capturePanelCaretOffset = useCallback', iP))
  c.ok(panelBody.includes('queryRects([sel, DOCK_PANEL_LAYER_SELECTOR, boxSel]'), '面板拍点同查光标格 / 面板层 / 面板根壳（缓存快照的坐标系）')
  c.ok(panelBody.includes('swapCaretOffsetRef.current = { offset: Math.max(0, caretRect.top - cacheTop), boxHeight: cacheH, at: Date.now(), pos: measuredPos }'),
    '拍点实测成功即写缓存快照 { offset, boxHeight, at, pos }（D-373：带锚点）')
  const iC = dock.indexOf('const capturePanelCaretOffset = useCallback')
  const capBody = dock.slice(iC, dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback', iC))
  c.ok(capBody.indexOf('const cached = swapCaretOffsetRef.current') > 0 && capBody.indexOf('const cached = swapCaretOffsetRef.current') < capBody.indexOf('const sel = panelCaretSelectorRef.current'),
    '缓存优先于现场 SelectorQuery')
  c.ok(capBody.includes('if (cached && cached.boxHeight > 0 && cached.pos === posAtCapture)') && capBody.includes("tr('swap.cap'"), '缓存命中（同锚点）直接 onCaptured（含 swap.cap 埋点 cached:1；D-373 加锚点校验）')
  c.ok(!capBody.includes('swapCaretOffsetRef.current = null'), 'capture 内不清 null（D-365 口径保留）')
  c.ok(capBody.includes('cached: 0, missing: 1') && capBody.includes('queryRects([sel, boxSel]'), '缓存缺失时保留原现场查询兜底')
  const iT = dock.indexOf('const commitPanelText = useCallback')
  const tBody = dock.slice(iT, dock.indexOf('const commitPanelPos = useCallback', iT))
  const iPos = dock.indexOf('const commitPanelPos = useCallback')
  const posBody = dock.slice(iPos, dock.indexOf('const closeForGlobalSwitch = useCallback', iPos))
  c.ok(tBody.includes('swapCaretOffsetRef.current = null'), '面板文本变化 ⇒ 缓存快照作废（锚点已动）')
  c.ok(posBody.includes('swapCaretOffsetRef.current = null') && posBody.includes('if (openRef.current) schedulePanelCaretCorrect()'), '面板锚点变化 ⇒ 作废并重排拍点补缓存')
})

m.test('A4 定时器清理：jumpRestoreTimerRef 六处 clear、centerVerifyTimerRef 收口于 clearCenterTimer', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const clears = (dock.match(/clearTimer\(jumpRestoreTimerRef\)/g) || []).length
  c.ok(clears >= 6, `jumpRestoreTimerRef 清理点 ≥6（实得 ${clears}：openSymbols / 切回键盘 / closePanel / finishKeyboard / 全局互斥 / 卸载）`)
  const iC = dock.indexOf('const clearCenterTimer = () =>')
  const body = dock.slice(iC, iC + 200)
  c.ok(body.includes('clearTimer(centerTimerRef)') && body.includes('clearTimer(centerVerifyTimerRef)'), 'clearCenterTimer 同时清复核定时器（open/blur/close/finish/卸载全覆盖）')
  c.ok(!dock.includes('setInterval('), '⛔ 无 setInterval 轮询')
})

m.test('A5 红线不回潮：onScroll 零回写、无回拽守卫/行估算、居中首拍 force scrollBy、ui/textarea 零改动', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  const dock = bare('src/lib/use-symbol-dock.ts')
  const ta = read('src/components/ui/textarea.tsx')
  c.ok(!/onScroll[\s\S]{0,1800}setScrollTop\(/.test(kb), 'D-370：onScroll 仍零 setState')
  c.ok(!dock.includes('scheduleEnterGuard') && !dock.includes('estimateCaretLine') && !dock.includes('KEYBOARD_CARET_CORRECT_BEATS_MS'), '无回拽守卫 / 行估算 / 五拍强推')
  const iR = dock.indexOf('const revealBoxReveal = useCallback')
  const rv = dock.slice(iR, dock.indexOf('const textareaBridge = useMemo', iR))
  c.ok(rv.includes('kbRef.current.scrollBy(dy, { force: true })') && !/scrollBy\(dy\)\s*\n/.test(rv), '点框居中首拍/复核走 force scrollBy（不被「用户滚动」归因屏蔽）')
  c.ok(rv.includes('beat: \'first\' | \'verify\'') || rv.includes("beat: 'first' | 'verify'"), '居中分 first / verify 两拍')
  c.ok(!ta.includes('D-372') && !ta.includes('__gkTrace'), 'ui/textarea.tsx 零改动')
})

/* ==========================================================================================
 * B 组：回车 / 删除后的单次回锚（真跑 hook，原生位由 platformScroll 驱动）
 * ======================================================================================== */

m.test('B1 回车被原生向上拽走（LOG: 1490.6→1287）⇒ 110ms 后恰好 1 次 scrollTo(锚点)；100ms 时还未触发', (c) => {
  const w = createWorld()
  try {
    readyAt(w, 1490)
    const t = w.state.text
    const next = t.slice(0, 8) + '\n' + t.slice(8)
    fireInput(w, next)
    w.advance(44)
    w.platformScroll(1287) // 原生在 bindinput 后 ~44ms 把视口向上拽走 203px（p=0/u=0 无 JS 指令）
    w.advance(50) // 累计 94ms < 110ms
    c.eq(w.state.scrollToCalls.length, 0, '110ms 到点之前一 px 不写（等原生拽完再量）')
    w.advance(60) // 累计 154ms > 110ms
    c.eq(w.state.scrollToCalls.length, 1, '到点只回锚一次')
    c.eq(w.state.scrollToCalls[0], 1490, '回锚目标＝回车前段首锚点 1490')
    w.advance(600)
    c.eq(w.state.kb.getNativeScrollTop(), 1490, '视口回到回车前位置（不再停在框上部）')
    c.eq(w.state.scrollToCalls.length, 1, '不补拍（一次写入）')
    c.eq(w.state.scrollByCalls.length, 0, '回车链路 0 次 scrollBy')
  } finally {
    w.cleanup()
  }
})

m.test('B2 原生未动 / 向下滚（scrollTop 变大）⇒ 一 px 不写；向上拽 5px（<8px 容差）也不写；拽 20px 才回锚', (c) => {
  const cases = [
    { name: '原生未动', to: 1490, expect: 0 },
    { name: '原生向下滚（光标被带进安全区）', to: 1700, expect: 0 },
    { name: '向上 5px（容差内，噪音）', to: 1485, expect: 0 },
    { name: '向上 20px（越容差，真跳位）', to: 1470, expect: 1 },
  ]
  for (const tc of cases) {
    const w = createWorld()
    try {
      readyAt(w, 1490)
      const t = w.state.text
      const next = t.slice(0, 8) + '\n' + t.slice(8)
      fireInput(w, next)
      w.advance(40)
      w.platformScroll(tc.to)
      w.advance(800)
      c.eq(w.state.scrollToCalls.length, tc.expect, `${tc.name}：scrollTo 次数`)
      if (tc.expect === 0) c.eq(w.state.kb.getNativeScrollTop(), tc.to, `${tc.name}：视口停在原生放置处`)
      else c.eq(w.state.kb.getNativeScrollTop(), 1490, `${tc.name}：回锚到 1490`)
    } finally {
      w.cleanup()
    }
  }
})

m.test('B3 删除同样单次回锚（原生把视口向上拽走）；删除不触发布打字防遮挡探针', (c) => {
  const w = createWorld()
  try {
    readyAt(w, 1490)
    const t = w.state.text
    const next = t.slice(0, 10) + t.slice(11) // 删掉第 11 个字符
    fireInput(w, next)
    w.advance(44)
    w.platformScroll(1400)
    w.advance(900)
    c.eq(w.state.scrollToCalls.length, 1, '删除触发 1 次回锚')
    c.eq(w.state.scrollToCalls[0], 1490, '回锚到删除前位置 1490')
    c.eq(w.state.scrollByCalls.length, 0, '删除 0 次 scrollBy（不按盒底推）')
  } finally {
    w.cleanup()
  }
})

m.test('B4 用户手指在回锚前碰屏 ⇒ 0 次写入；连续两次回车只保留最后一个回锚定时器', (c) => {
  const w = createWorld()
  try {
    readyAt(w, 1490)
    const t = w.state.text
    const next = t.slice(0, 8) + '\n' + t.slice(8)
    fireInput(w, next)
    w.advance(50)
    w.fingerScroll(1200) // 用户自己滑屏接管
    w.advance(600)
    c.eq(w.state.scrollToCalls.length, 0, '手指接管后 0 次程序回锚')
    c.eq(w.state.kb.getNativeScrollTop(), 1200, '视口保持用户滑到的位置')

    // 连续两次回车：第一次的定时器被第二次清掉，最终只回锚一次，目标仍是静止段首锚点
    w.resetCalls()
    w.platformScroll(1490)
    w.advance(500) // 越过 burst 窗，锚点重新锚定 1490
    const t2 = w.state.text
    fireInput(w, t2 + '\n')
    w.advance(60)
    w.platformScroll(1350)
    fireInput(w, w.state.text + '\n')
    w.advance(60)
    w.platformScroll(1300)
    w.advance(200)
    c.eq(w.state.scrollToCalls.length, 1, '连续两次回车只回锚 1 次（后一次清掉前者定时器）')
    c.eq(w.state.scrollToCalls[0], 1490, '回锚目标＝本段爆发前的静止位置 1490')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * C 组：切回键盘用面板侧缓存快照（B：5/5 轮 snap:null 的定点修复）
 * ======================================================================================== */

m.test('C1 面板侧 180~880ms 拍点写缓存 ⇒ backToKeyboard 同步完成卸载（不再等 60ms 超时/等查询回调）', (c) => {
  const w = createWorld()
  try {
    const CARET_SEL = '.dke278-s-3'
    const PANEL_BOX = '#dke278-box'
    w.state.execDelayMs = 50 // 模拟真机异步 SelectorQuery（旧实现现场查询 60ms 来不及 ⇒ snap=null）
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 500, bottom: 524, height: 24, width: 14 }
      if (sel === PANEL_BOX) return { top: 100, bottom: 500, height: 400, width: 320 }
      if (sel === '#q-box') return { top: 120, bottom: 520, height: 400, width: 320 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(1000) // 面板侧 180/360/600/880 四拍实测：同时把光标偏移写进缓存快照
    c.eq(w.get().q.open, true, '前置：面板开着')
    w.resetCalls()
    w.get().q.backToKeyboard()
    w.advance(1) // 1ms 后即已卸载（查询还没回来；旧实现要等 60ms 超时且 snap=null）
    c.eq(w.get().q.open, false, '有缓存快照 ⇒ 不依赖异步 SelectorQuery 回调，1ms 内完成卸载（旧实现 60ms 超时 + snap=null 断链）')
  } finally {
    w.cleanup()
  }
})

m.test('C2 缓存缺失（拍点没量到光标格）仍走现场查询兜底完成切换；无 SelectorQuery 回调时 60ms 兜底照旧', (c) => {
  const w = createWorld()
  try {
    const CARET_SEL = '.dke278-s-9'
    const PANEL_BOX = '#dke278-box9'
    w.state.execDelayMs = 50
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.advance(1000) // 此时 resolveRect=null ⇒ 拍点没缓存
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 300, bottom: 324, height: 24, width: 14 }
      if (sel === PANEL_BOX) return { top: 100, bottom: 500, height: 400, width: 320 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.get().q.backToKeyboard()
    w.advance(1)
    c.eq(w.get().q.open, true, '缓存缺失 ⇒ 走异步现场查询（1ms 时回调未到，面板还开着）')
    w.advance(80)
    c.eq(w.get().q.open, false, '现场查询回调到达后完成切换（兜底不断链）')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * D 组：点文本框后的漂移居中（C：点框 → 原生跳 77.4 → 居中滚走；force 写入 + 480ms 复核）
 * ======================================================================================== */

const BOX_TOP_CONTENT = 77.4 // 文本框在内容坐标里的上沿（LOG: 聚焦时原生滚到 77.4＝框顶对齐视口顶）

/** 键盘 300、工具栏 46 ⇒ 可见带 0~446、中点 223；框从内容 77.4 起（比可见区高） */
function centerSetup(w, opt = {}) {
  w.emitKeyboard(300)
  w.platformScroll(opt.tapScroll != null ? opt.tapScroll : 1525)
  w.state.resolveRect = (sel) => (sel === '#q-box' ? { top: BOX_TOP_CONTENT, bottom: BOX_TOP_CONTENT + 2000, height: 2000 } : null)
  w.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: opt.tapY != null ? opt.tapY : 300 }] })
  w.get().q.revealBoxReveal('#q-box', { keyboardHeight: 300 })
}

m.test('D1 点框后原生把视口拽到框首（1525→77.4）⇒ 触点行按内容坐标换算回当前屏幕Y，一次 force scrollBy 把它居中', (c) => {
  const w = createWorld()
  try {
    centerSetup(w)
    w.advance(150)
    w.platformScroll(77.4) // LOG: 102742 1535 → 102791 77.4（原生 scrollIntoView 对齐框顶）
    w.advance(260) // 累计 410ms，越过 360ms 首拍
    c.eq(w.state.scrollByCalls.length, 1, '首拍恰好写一次居中滚动')
    const expectedDy = Math.round((300 + (1525 - 77.4)) - (0 + 446) / 2) // caretY 1747.6 − 中点 223
    c.eq(w.state.scrollByCalls[0], expectedDy, `dy = 触点行当前屏幕Y − 可见带中点（${expectedDy}px，把触点行拉回可视区正中）`)
    c.ok(w.state.scrollByArgs[0].force === true, '首拍走 force:true（原生自动滚动紧跟触点会被记成用户滚动，非 force 会被让路屏蔽）')
    w.advance(1200)
    c.eq(w.state.scrollByCalls.length, 1, '480ms 复核时已在带内（dy=0）⇒ 不补写')
    c.ok(Math.abs(w.state.kb.getNativeScrollTop() - (1525 + 300 - 223)) < 1.5, '最终视口 = 触点时滚动位 + 触点Y − 中点（触点行居中）')
  } finally {
    w.cleanup()
  }
})

m.test('D2 首拍之后原生又跳走（LOG: 1525.1→2619.5→1525.1）⇒ 480ms 复核拍补最后一次；仍偏再补不轮回', (c) => {
  const w = createWorld()
  try {
    centerSetup(w)
    w.advance(150)
    w.platformScroll(77.4)
    w.advance(260) // 首拍：把触点行居中（1602.4）
    c.eq(w.state.scrollByCalls.length, 1, '前置：首拍写 1 次')
    w.platformScroll(77.4) // 原生又把视口拽回框首（落定前的二次跳动）
    w.advance(700) // 越过 +480ms 复核（360+480=840ms）
    c.eq(w.state.scrollByCalls.length, 2, '复核拍发现又被拽走 ⇒ 补写 1 次')
    c.eq(w.state.scrollByCalls[1], w.state.scrollByCalls[0], '复核补齐与首拍同一目标的位移（再次居中）')
    w.advance(1500)
    c.eq(w.state.scrollByCalls.length, 2, '只复核一次、不轮回（无后续补写）')
  } finally {
    w.cleanup()
  }
})

m.test('D3 触点本就在可见带中点（drift=0）⇒ 一 px 不写、也不排复核拍（D-353 单拍口径不变）', (c) => {
  const w = createWorld()
  try {
    centerSetup(w, { tapY: 223 })
    w.advance(150)
    w.platformScroll(77.4) // 漂移 1447.6 ⇒ 触点行在屏幕 1670.6，不在带内
    w.advance(2000)
    c.eq(w.state.scrollByCalls.length, 1, '漂移后触点行被推出可见带 ⇒ 仍要拉回（对比：无漂移时 0 写，见 D4）')
  } finally {
    w.cleanup()
  }
  const w2 = createWorld()
  try {
    centerSetup(w2, { tapY: 223 })
    w2.advance(410) // 原生没动（drift=0）：触点行在 223＝中点 ⇒ dy=0
    c.eq(w2.state.scrollByCalls.length, 0, 'drift=0 且触点在带内：0 次写入')
    w2.advance(1500)
    c.eq(w2.state.scrollByCalls.length, 0, '且不排复核拍（无额外写入）')
  } finally {
    w2.cleanup()
  }
})

m.test('D4 触点后用户真手指拖动 ⇒ 首拍/复核都让路（不与手指抢屏）', (c) => {
  const w = createWorld()
  try {
    centerSetup(w)
    w.advance(100)
    w.fingerScroll(400) // 用户滑屏（markUserTouch 晚于触点基线）
    w.advance(400) // 越过 360ms 首拍
    c.eq(w.state.scrollByCalls.length, 0, '手指已在滑屏 ⇒ 首拍 0 写')
    w.advance(1200)
    c.eq(w.state.scrollByCalls.length, 0, '后续 0 迟到写入')
  } finally {
    w.cleanup()
  }
})

export default m
