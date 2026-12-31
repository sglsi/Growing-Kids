// 模块 281：D-376（思傅 2026-12-31 对 `2026.12.31.6` 的复测 + 真机日志 `gk-trace-12-31-150122.txt`）
//
// 思傅回执要点（31.6，角标 `12-31 11:55 · b9490ed`，安卓 ALT-AL10）：
//   - A1 4/5：第 2 次点文本框下部「直接回到文本框顶部」（回车操作还在下部）；
//   - A2 1/3 / A3 0/3 / A5-1 4/6 / A5-2 2/5 / A5-3 2/3 / A5-4 2/3 / B1 / B2 全部同一现象：
//     刚进题目详情页第一次点文本框 ⇒ 屏幕跳回文本框顶部/上部，但删除/回车的响应位置其实是对的，
//     「继续向下滑动文本框能看到正确在该地方响应」；
//   - A3 三次全有：「切数学符号后光标及显示都在文本框最底部」；
//   - A4（中段/文末切回键盘）3/3 稳定不再自己跳（D-375 有效）。
//
// 根因（日志 800 条完整导出取证）：
//   ① 键盘弹出瞬间原生 ScrollView 必被甩回 0（20/20 次 `ta.focus` 后紧跟 `kb.scroll {"top":0,"u":1,"p":0}`，
//      之后多数被原生自己带回，6 次停在 0）。停在 0 时框顶 `boxTop = 428 / 2334` 落在可见带**下方**
//      （visibleEnd = 702-261-46-8 = 387），旧 `computeCaretCenterDelta` 把
//      `visibleStart = max(topSafe, min(boxTop, visibleEnd))` 夹成 visibleEnd ⇒ 带高 0 ⇒ 返回 0
//      ⇒ 日志 `reveal.center {top:428, dy:0}` + `reveal.done {writes:0}` ⇒ 居中闭环 0 写收工，
//      页面停在顶部、光标行在下面（所以「回车/删除其实在正确位置响应，滑下去能看到」）。
//   ② 偶发 dock 层触点没到（日志 `2046806 ta.focus {touchAgo:1798699138674}` ＝ boxTouchAtRef 仍 0），
//      容器层 touchstart 仍在（同刻 `kb.scroll` 是 `u:1`）却没人用 ⇒ `revealBoxReveal` 直接 return，无闭环。
//   ③ 面板打开时光标位未知（新进页面只点过框没打字：`live < 0` ⇒ `position(len)` 返回 len＝末尾）
//      ⇒ 面板开在文本最底部；而原生失焦本来会带回 `blur.detail.cursor`，旧流程却又先卸载原生框或把它丢了。
//
// 修法：
//   ① `scroll-reveal.ts`：可见带起点不再被 boxTop 夹零——框顶在带内且留得出 ≥48px 才从框顶起，
//      否则带取满 [topSafe, visibleEnd]（框顶已落到带下方照样把光标拉回可见带正中）；
//   ② `use-keyboard-avoid.ts`：`markUserTouch(y?)` 顺带记最近触点 Y 与当时原生滚动位，
//      新增 `getUserTouchInfo()`；`KeyboardScrollView` 的 touchstart/touchmove 传 `touchY(e)`；
//      `revealBoxReveal` 在 dock 触点缺失/过期（>2s）时退回容器层**真实触点**（仍非「框中点盲滚」）；
//   ③ `use-caret.ts` 新增 `hasKnownPosition()`；`openSymbols` 在「位置未知 + 3.6s 内刚点过框」时
//      两段式开面板：先 detach + hideKeyboard 等 blur 带回 cursor（≤180ms），拿真位再开，超时按旧口径。
//
// 本模块锁：A 组源码锁（五处改动 + 红线）＋ B 组纯函数真值表（旧实现返回 0 的夹零用例）
//         ＋ C 组真跑 hook：容器层触点兜底开闭环 / 无触点仍绝不盲滚 / 两段式开面板（拿到真位、超时兜底、已知位不等）。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const m = new Module('M281', 'D-376 首次点框回顶部（夹零修复）+ 容器层触点兜底 + 两段式开面板（光标位未知）')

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
const NATIVE_BOX = '#q-box'
const TEXT = '第一行已知条件甲\n第二行推导过程乙\n第三行目标结论丙\n第四行补充说明丁\n第五行结尾戊'

/** 构建场景世界（真跑 useCaret + useKeyboardAvoid + useSymbolDock） */
function createWorld(opts = {}) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: opts.text || TEXT,
    nativePos: 0,
    scrollToCalls: [],
    scrollByCalls: [],
    scrollByArgs: [],
    hideKeyboardCalls: 0,
    resolveRect: null,
  }
  const taroMock = {
    hideKeyboard: () => { state.hideKeyboardCalls += 1 },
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
      markUserTouch: (y) => kb.markUserTouch(y),
      getUserTouchAt: () => kb.getUserTouchAt(),
      getUserTouchInfo: () => kb.getUserTouchInfo(),
      getScrollTop: () => kb.getScrollTop(),
      getNativeScrollTop: () => kb.getNativeScrollTop(),
      getPreBurstScrollTop: () => kb.getPreBurstScrollTop(),
      getLastScrollAt: () => kb.getLastScrollAt(),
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
    state.qCaret = qCaret
    return { kb, q, dockMod, qCaret }
  })
  rt.mount()

  return {
    state,
    get: () => rt.get(),
    rerender: () => rt.rerender(),
    advance: (ms) => rt.advance(ms),
    emitKeyboard(h) { kbListeners.forEach((cb) => cb({ height: h })); rt.rerender() },
    /** 原生自己滚动（p=0/u=0）：更新 nativePos 并触发 onScroll */
    emitScroll(top) {
      state.nativePos = top
      state.kb.onScroll({ detail: { scrollTop: top } })
      rt.rerender()
    },
    cleanup: () => rt.cleanup(),
  }
}

/** 旧实现（D-375 及之前）：框顶越到可见带下方时把可见带夹成 0 高 */
function oldCenterDelta(input) {
  const { caretY, boxTop, windowHeight, keyboardHeight, accessoryHeight = 0, windowShrunk = false, topSafe = 0 } = input
  if (!Number.isFinite(caretY) || !Number.isFinite(boxTop)) return 0
  const acc = Math.max(0, accessoryHeight || 0)
  const visibleEnd = windowHeight - (windowShrunk ? 0 : keyboardHeight) - acc - 8
  const visibleStart = Math.max(topSafe ?? 0, Math.min(boxTop, visibleEnd))
  if (!(visibleEnd - visibleStart >= 48)) return 0
  const centerY = (visibleStart + visibleEnd) / 2
  const dy = Math.round(caretY - centerY)
  return Math.abs(dy) < 12 ? 0 : dy
}

/* ==========================================================================================
 * A 组：源码锁
 * ======================================================================================== */

m.test('A1 scroll-reveal：可见带不再被 boxTop 夹零（带内留 ≥48 才从框顶起，否则取满 [topSafe, visibleEnd]）', (c) => {
  const sr = bare('src/lib/scroll-reveal.ts')
  const i = sr.indexOf('export function computeCaretCenterDelta')
  const body = sr.slice(i, sr.indexOf('export function', i + 10) > 0 ? sr.indexOf('export function', i + 10) : undefined)
  c.ok(body.includes('const topSafe = Math.max(0, input.topSafe ?? 0)'), 'topSafe 归一化')
  c.ok(body.includes('if (!(visibleEnd - topSafe >= 48)) return 0'), '带高下限用 topSafe 判（不再拿被夹的 visibleStart）')
  c.ok(body.includes('const boxStart = Math.max(topSafe, boxTop)'), 'boxStart = max(topSafe, boxTop)')
  c.ok(body.includes('const visibleStart = boxStart <= visibleEnd - 48 ? boxStart : topSafe'),
    '框顶在带内且留得出 ≥48px 才从框顶起，否则（含框顶落到带下方）带取满')
  c.ok(!body.includes('Math.min(boxTop, visibleEnd)'), '⛔ 旧的 min(boxTop, visibleEnd) 夹零已删')
  c.ok(read('src/lib/scroll-reveal.ts').includes('D-376'), '源码有 D-376 决策注释')
})

m.test('A2 use-keyboard-avoid：markUserTouch(y?) 记触点 Y 与滚动位，新增 getUserTouchInfo 并导出', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  c.ok(kb.includes('markUserTouch: (y?: number) => void'), '接口 markUserTouch 收可选 Y')
  c.ok(kb.includes('getUserTouchInfo: () => { at: number; y: number; scrollTop: number }'), '接口声明 getUserTouchInfo')
  c.ok(kb.includes('const lastUserTouchYRef = useRef(0)') && kb.includes('const lastUserTouchScrollTopRef = useRef(0)'),
    '新增触点 Y / 当时滚动位两个 ref')
  const iMark = kb.indexOf('const markUserTouch = useCallback((y?: number) => {')
  c.ok(iMark > 0, 'markUserTouch 签名带 y?: number')
  const markBody = kb.slice(iMark, kb.indexOf('}, [])', iMark))
  c.ok(markBody.includes('lastUserTouchAtRef.current = Date.now()'), 'D-363 触摸时刻仍记')
  c.ok(markBody.includes('const yy = Number(y)') && markBody.includes('if (Number.isFinite(yy) && yy > 0) lastUserTouchYRef.current = yy'),
    '仅有限正 Y 才写（无参调用不覆盖旧 Y）')
  c.ok(markBody.includes('lastUserTouchScrollTopRef.current = nativeTopRef.current'), '同时记当时原生滚动位')
  c.ok(kb.includes('() => ({ at: lastUserTouchAtRef.current, y: lastUserTouchYRef.current, scrollTop: lastUserTouchScrollTopRef.current })'),
    'getUserTouchInfo 返回三元组')
  const iRet = kb.lastIndexOf('return {')
  c.ok(kb.slice(iRet).includes('getUserTouchInfo,'), 'return 对象导出 getUserTouchInfo')
  c.ok(!/markUserTouch = useCallback[\s\S]{0,400}set[A-Z]/.test(kb), 'markUserTouch 内零 setState（高频率触摸回调）')
})

m.test('A3 keyboard-scroll-view：容器层 touchstart/touchmove 都带触点 Y 调 markUserTouch 并转发 rest 回调', (c) => {
  const ksv = bare('src/components/ui/keyboard-scroll-view.tsx')
  c.ok(ksv.includes('const touchY = (e: unknown): number | undefined =>'), 'touchY 提取器')
  c.ok(ksv.includes('ev?.touches?.[0]?.clientY ?? ev?.changedTouches?.[0]?.clientY'), 'touches / changedTouches 兼容取 Y')
  c.eq((ksv.match(/kb\.markUserTouch\?\.\(touchY\(e\)\)/g) || []).length, 2, 'touchstart 与 touchmove 两处都传 touchY(e)')
  c.ok(ksv.includes('restTouchStart?.(e)') && ksv.includes('restTouchMove?.(e)'), '外部 rest 触摸回调仍转发')
  c.ok(ksv.includes('scrollTop={commandTop}') && ksv.includes('kb.onScroll(e)'), 'D-370 受控命令通道与 onScroll 未动')
})

m.test('A4 use-caret：hasKnownPosition()（live >= 0）声明、实现、导出三处齐备', (c) => {
  const uc = bare('src/utils/use-caret.ts')
  c.ok(uc.includes('hasKnownPosition: () => boolean'), 'Caret 接口声明')
  c.ok(uc.includes('const hasKnownPosition = useCallback(() => live.current >= 0, [])'), '实现 = live >= 0')
  const iRet = uc.indexOf('position,\n    detach,') >= 0 ? uc.indexOf('position,\n    detach,') : uc.lastIndexOf('position,')
  c.ok(uc.slice(iRet, iRet + 120).includes('hasKnownPosition,'), 'return 对象导出（紧跟 position）')
})

m.test('A5 use-symbol-dock：两段式开面板（常量 / 五个 ref / onDockBlur 接管 / 卸载清理）+ 容器层触点兜底', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(dock.includes('export const OPEN_BLUR_WAIT_MS = 180'), 'OPEN_BLUR_WAIT_MS = 180')
  c.ok(dock.includes('export const OPEN_BLUR_TAP_WINDOW_MS = 3600'), 'OPEN_BLUR_TAP_WINDOW_MS = 3600')
  c.ok(dock.includes("'getUserTouchInfo'"), 'kb 选项类型含 getUserTouchInfo')
  for (const r of ['openingWaitRef', 'openWaitFinishRef', 'openWaitTimerRef', 'openWaitSkipRef', 'openSymbolsRef']) {
    c.ok(dock.includes('const ' + r + ' = '), `ref ${r}`)
  }
  const iOpen = dock.indexOf('const openSymbols = useCallback(() => {')
  const openHead = dock.slice(iOpen, dock.indexOf('clearOverlayTimer()', iOpen))
  c.ok(iOpen > 0, '定位 openSymbols')
  c.ok(openHead.includes('!openWaitSkipRef.current') && openHead.includes('!openingWaitRef.current'), '等待/跳闸双标志防递归重等')
  c.ok(openHead.includes('typeof caretRef.current.hasKnownPosition === \'function\'') && openHead.includes('!caretRef.current.hasKnownPosition()'),
    '仅当光标位未知（且宿主支持 hasKnownPosition）才等待')
  c.ok(openHead.includes('Date.now() - boxTouchAtRef.current < OPEN_BLUR_TAP_WINDOW_MS'), '3.6s 内刚点过框才算（程序聚焦不误等）')
  c.ok(openHead.includes('caretRef.current.detach()') && openHead.includes('Taro.hideKeyboard({})'), '先 detach 并收键盘（原生框还挂着 ⇒ blur 带 cursor）')
  c.ok(openHead.includes('if (typeof cursorPos === \'number\' && cursorPos >= 0) caretRef.current.track(cursorPos)'),
    '拿到 blur cursor 即 track 为光标位')
  c.ok(openHead.includes('openWaitSkipRef.current = true') && openHead.includes('openSymbolsRef.current?.()'), '跳闸后重入正常开面板')
  c.ok(openHead.includes('}, OPEN_BLUR_WAIT_MS)'), '等待上限 = OPEN_BLUR_WAIT_MS')
  c.ok(dock.includes('openSymbolsRef.current = openSymbols'), 'openSymbolsRef 自引用赋值')

  const iBlur = dock.indexOf('const onDockBlur = useCallback')
  const blurBody = dock.slice(iBlur, dock.indexOf('const onDockTap = useCallback', iBlur))
  c.ok(blurBody.includes('if (openingWaitRef.current) {') && blurBody.includes('finish?.(typeof cursor === \'number\' ? cursor : undefined)'),
    'onDockBlur 在等待期把 cursor 交给 finish 并提前 return')
  const iFin = blurBody.indexOf('if (openingWaitRef.current) {')
  c.ok(blurBody.slice(iFin, iFin + 260).includes('return'), '等待期分支 return（不走普通失焦的 dock.blurHide / 粘住固定栏）')

  const iCl = dock.indexOf('keyboardRestoreCancels.delete(id)')
  c.ok(dock.slice(iCl, iCl + 700).includes('openingWaitRef.current = false') && dock.slice(iCl, iCl + 700).includes('clearTimer(openWaitTimerRef)'),
    '卸载清理：作废等待标志并清掉兜底定时器')

  const iRev = dock.indexOf('const revealBoxReveal = useCallback')
  const revBody = dock.slice(iRev, dock.indexOf('const textareaBridge = useMemo', iRev))
  c.ok(revBody.includes('const info = kbRef.current.getUserTouchInfo?.()'), '触点兜底取容器层触点信息')
  c.ok(revBody.includes('info.y > 0 && at > 0 && Date.now() - at <= 900'), '兜底窗口 900ms 且要求真实 Y/时刻')
  c.ok(revBody.includes('tapY = info.y') && revBody.includes('tapScrollTop = info.scrollTop') && revBody.includes('tapTouchAt = at'),
    '兜底写回同一组触点快照变量（仍是真实触点，非框中点）')
  c.ok(!revBody.includes('Math.max(0, touchY + drift)'), 'D-375 caretY 不 clamp 保持')
  c.eq((revBody.match(/scrollBy\(/g) || []).length, 1, '居中仍只一处 scrollBy')
  c.ok(revBody.includes('const drift = tapScrollTop - current') && revBody.includes('Math.min(Math.max(0, tapY), winH)'),
    'runCenter 改用本拍触点快照变量')
  c.ok(revBody.includes('if (lastInputAtRef.current > tapAt) return false'), 'centerAlive 用本拍 tapAt')
  c.ok(revBody.includes('return t > tapTouchAt + 20'), 'userDraggedSince 用本拍 tapTouchAt')
})

m.test('A6 红线不回潮：ui/textarea 零改动、无 setInterval、无行高估算、不改判定层、不碰 @/network', (c) => {
  const ta = read('src/components/ui/textarea.tsx')
  c.ok(ta.includes('textarea') && !ta.includes('D-376') && !ta.includes('D-375') && !ta.includes('D-374'), 'ui/textarea.tsx 零改动')
  const touchFiles = [
    'src/lib/scroll-reveal.ts',
    'src/lib/use-keyboard-avoid.ts',
    'src/components/ui/keyboard-scroll-view.tsx',
    'src/utils/use-caret.ts',
    'src/lib/use-symbol-dock.ts',
  ]
  for (const f of touchFiles) {
    const s = bare(f)
    c.ok(!s.includes('setInterval('), `${f} 无 setInterval`)
    c.ok(!s.includes('estimateCaretLine'), `${f} 无行高估算`)
    c.ok(!s.includes('@/network'), `${f} 不碰网络层`)
  }
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(!dock.includes('KEYBOARD_CARET_CORRECT_BEATS_MS'), '旧五拍常量未回潮')
  const sr = bare('src/lib/scroll-reveal.ts')
  c.ok(!sr.includes('boxTop * 0.5') && !sr.includes('scrollBy(0'), '非盲滚/非半框居中')
})

/* ==========================================================================================
 * B 组：纯函数 computeCaretCenterDelta 真值表（D-376 夹零用例 + 旧行为不回退）
 * ======================================================================================== */

let SR = null
function sr() {
  if (!SR) SR = loadTs(read('src/lib/scroll-reveal.ts'), {})
  return SR
}

m.test('B1 真机夹零现场（top 428 / 2334，dy 0 → 930）：框顶落到可见带下方时带取满并算出居中位移', (c) => {
  const f = sr().computeCaretCenterDelta
  const base = { caretY: 1123, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, topSafe: 0 }
  // visibleEnd = 702-261-46-8 = 387；centreY = 0+387 的中点 193.5；1123-193.5 = 929.5 → 930
  c.eq(f({ ...base, boxTop: 428 }), 930, 'boxTop=428（< reveal.center 日志原值）⇒ 930（旧实现 0）')
  c.eq(oldCenterDelta({ ...base, boxTop: 428 }), 0, '旧实现确为 0（夹零）')
  c.eq(f({ ...base, boxTop: 2334 }), 930, 'boxTop=2334（第二处日志原值）⇒ 930（旧实现 0）')
  c.eq(oldCenterDelta({ ...base, boxTop: 2334 }), 0, '旧实现同样 0')
  c.eq(f({ ...base, boxTop: 387 }), 930, 'boxTop 恰在带底（387）也取满带（留不出 48px）')
  c.eq(f({ ...base, boxTop: 340 }), 930, 'boxTop=340 只剩 47px < 48 ⇒ 取满带')
})

m.test('B2 框顶在带内（留得出 ≥48px）仍从框顶起：boxTop 0 / 100 与旧实现逐值一致（D-375 口径不变）', (c) => {
  const f = sr().computeCaretCenterDelta
  const base = { windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, topSafe: 0 }
  for (const boxTop of [0, 40, 100, 200, 339]) {
    for (const caretY of [50, 250, 500, 900]) {
      const inp = { ...base, boxTop, caretY }
      c.eq(f(inp), oldCenterDelta(inp), `boxTop=${boxTop} caretY=${caretY} 与旧实现一致`)
    }
  }
  c.eq(f({ ...base, boxTop: 0, caretY: 250 }), 57, '锚点样例：boxTop=0 caretY=250 ⇒ 57')
  c.eq(f({ ...base, boxTop: 100, caretY: 400 }), 157, '锚点样例：boxTop=100 caretY=400 ⇒ 157')
})

m.test('B3 带内但余量不足（原会返回 0）：boxTop=360 caretY=500 ⇒ 307；含 topSafe 偏移照算', (c) => {
  const f = sr().computeCaretCenterDelta
  const base = { caretY: 500, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, topSafe: 0 }
  c.eq(oldCenterDelta({ ...base, boxTop: 360 }), 0, '旧实现：boxTop=360 夹到带底只剩 27px ⇒ 0')
  c.eq(f({ ...base, boxTop: 360 }), 307, '新实现：带取满 [0,387]，中点 193.5 ⇒ 307')
  c.eq(f({ caretY: 300, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, boxTop: 428, topSafe: 60 }), 77,
    'topSafe=60：带 [60,387] 中点 223.5，300-223.5=76.5 ⇒ 77（旧实现因夹零为 0）')
  c.eq(oldCenterDelta({ caretY: 300, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, boxTop: 428, topSafe: 60 }), 0,
    '旧实现 topSafe 场景同样为 0')
})

m.test('B4 边界：windowShrunk 与旧一致；带高不足 48 返回 0；|dy|<12 抑制；非有限数返回 0', (c) => {
  const f = sr().computeCaretCenterDelta
  const shrunk = { caretY: 300, boxTop: 0, windowHeight: 440, keyboardHeight: 300, accessoryHeight: 46, windowShrunk: true, topSafe: 0 }
  c.eq(f(shrunk), oldCenterDelta(shrunk), 'windowShrunk 场景与旧实现一致')
  c.eq(f(shrunk), 107, 'windowShrunk 锚点值：visibleEnd=386 中点 193 ⇒ 107')
  c.eq(f({ caretY: 300, boxTop: 0, windowHeight: 400, keyboardHeight: 400, accessoryHeight: 46 }), 0, '带高 ≤0 ⇒ 0')
  c.eq(f({ caretY: 100, boxTop: 428, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, topSafe: 150 }), -168,
    'topSafe=150 且框顶（428）落带外：带取满 [150,387]，中点 268.5 ⇒ 100-268.5 = -168')
  c.eq(oldCenterDelta({ caretY: 100, boxTop: 428, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, topSafe: 150 }), 0,
    '旧实现在该样例被夹成 visibleStart=387 ⇒ 0 高 ⇒ 0（夹零原貌）')
  c.eq(f({ caretY: 100, boxTop: 0, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, topSafe: 150 }),
    oldCenterDelta({ caretY: 100, boxTop: 0, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46, topSafe: 150 }),
    'topSafe=150 且框顶在带内：新旧一致（-168）')
  c.eq(f({ caretY: 200, boxTop: 0, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46 }), 0, '|dy|=6.5 < 12 ⇒ 抑制为 0')
  c.eq(f({ caretY: 250, boxTop: 0, windowHeight: 702, keyboardHeight: 261, accessoryHeight: 46 }), 57, '|dy|=56.5 ≥ 12 ⇒ 写 57')
  c.eq(f({ caretY: NaN, boxTop: 0, windowHeight: 800, keyboardHeight: 300 }), 0, 'caretY 非有限 ⇒ 0')
  c.eq(f({ caretY: 300, boxTop: NaN, windowHeight: 800, keyboardHeight: 300 }), 0, 'boxTop 非有限 ⇒ 0')
})

/* ==========================================================================================
 * C 组：真跑 hook 行为
 * ======================================================================================== */

/** 复现真机：聚焦瞬间原生把 ScrollView 甩回 0，框顶 428、触点 300、点按时在 577 ⇒ 期望居中 654 */
function slamWorld() {
  const w = createWorld()
  w.emitKeyboard(300)
  w.emitScroll(577)
  w.state.resolveRect = (sel) => (sel === NATIVE_BOX ? { top: 428, bottom: 2428, height: 2000, width: 320 } : null)
  return w
}

m.test('C1 容器层触点兜底：dock 层 onDockTap 没到（boxTouchAt=0）但容器层 touchstart 在 900ms 内 ⇒ 仍开居中闭环并写入 654', (c) => {
  const w = slamWorld()
  try {
    w.state.kb.markUserTouch(300) // KeyboardScrollView touchstart（真实手指）
    w.emitScroll(0) // 原生聚焦瞬间甩回顶（日志 kb.scroll {"top":0}）
    w.get().q.revealBoxReveal(NATIVE_BOX, { keyboardHeight: 300 })
    w.advance(1000)
    c.eq(w.state.scrollByCalls.length, 1, '闭环开启并写 1 次（旧实现这里直接 return，0 写）')
    // visibleEnd=800-300-46-8=446；boxTop=428>398 ⇒ 带取满 [0,446]，中点 223；caretY=300+(577-0)=877 ⇒ 654
    c.eq(w.state.scrollByCalls[0], 654, 'dy = 877 - 223 = 654（旧 computeCaretCenterDelta 为 0）')
    c.eq(w.state.scrollByArgs[0].force, true, '仍 force:true')
    w.advance(3000)
    c.eq(w.state.scrollByCalls.length, 1, '落带内后复核确认收工，不补写')
  } finally {
    w.cleanup()
  }
})

m.test('C2 无任何真实触点（程序聚焦）⇒ 仍绝不盲滚：0 次写入；容器层触点超过 900ms 同样不用', (c) => {
  const w = slamWorld()
  try {
    w.emitScroll(0)
    w.get().q.revealBoxReveal(NATIVE_BOX, { keyboardHeight: 300 })
    w.advance(3000)
    c.eq(w.state.scrollByCalls.length, 0, '无触点 ⇒ 0 写（D-372「绝不拿框中点盲滚」保持）')

    // 容器层触点过期（>900ms）⇒ 也不认
    const w2 = slamWorld()
    try {
      w2.state.kb.markUserTouch(300)
      w2.emitScroll(0)
      w2.advance(950)
      w2.get().q.revealBoxReveal(NATIVE_BOX, { keyboardHeight: 300 })
      w2.advance(3000)
      c.eq(w2.state.scrollByCalls.length, 0, '触点已过期（>900ms）⇒ 不认、0 写')
    } finally {
      w2.cleanup()
    }
  } finally {
    w.cleanup()
  }
})

m.test('C3 触点兜底后用户手指又拖屏 ⇒ 让路（0 写）；dock 层触点正常时仍走原路径（不依赖兜底）', (c) => {
  const w = slamWorld()
  try {
    w.state.kb.markUserTouch(300)
    w.emitScroll(0)
    w.get().q.revealBoxReveal(NATIVE_BOX, { keyboardHeight: 300 })
    w.advance(120)
    w.state.kb.markUserTouch(420) // 用户又拖了一下屏（晚于触点 20ms 以上）
    w.advance(2000)
    c.eq(w.state.scrollByCalls.length, 0, '手指又拖屏 ⇒ 闭环让路 0 写')

    const w2 = slamWorld()
    try {
      // dock 层 onDockTap 正常到（带 Y=300），容器层也记过，但应优先用 dock 快照且不重复开
      w2.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: 300 }] })
      w2.emitScroll(0)
      w2.get().q.revealBoxReveal(NATIVE_BOX, { keyboardHeight: 300 })
      w2.advance(1000)
      c.eq(w2.state.scrollByCalls.length, 1, 'dock 触点路径正常：1 次写入')
      c.eq(w2.state.scrollByCalls[0], 654, '同一几何结果 654')
    } finally {
      w2.cleanup()
    }
  } finally {
    w.cleanup()
  }
})

m.test('C4 两段式开面板：光标位未知 + 刚点过框 ⇒ 先 detach/收键盘等 blur，拿到 cursor=3 后以 3 开面板（不再落末尾）', (c) => {
  const w = createWorld()
  try {
    c.eq(w.get().qCaret.hasKnownPosition(), false, '前置：新页面实例光标位未知')
    w.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: 300 }] })
    const len = w.state.text.length
    w.get().q.openSymbols()
    w.rerender()
    c.eq(w.get().q.open, false, '等待 blur 期间面板尚未打开')
    c.ok(w.state.hideKeyboardCalls >= 1, '已调 hideKeyboard 触发原生失焦')
    w.get().q.textareaBridge.onDockBlur(3)
    w.rerender()
    c.eq(w.get().q.open, true, '收到 blur cursor 后面板打开')
    c.eq(w.get().q.pos, 3, '锚点 = blur 带回的真实光标 3（旧实现落 len=末尾）')
    c.eq(w.get().q.panelText.slice(0, w.get().q.pos), w.state.text.slice(0, 3), '面板前文与锚点一致')
    c.ok(w.get().q.pos !== len, '确不是末尾')
    w.advance(2000)
    c.eq(w.get().q.open, true, '面板保持打开（等待兜底定时器已清）')
  } finally {
    w.cleanup()
  }
})

m.test('C5 两段式兜底：180ms 内没等到 blur ⇒ 按旧口径打开（不卡死）；面板仍可正常打字', (c) => {
  const w = createWorld()
  try {
    w.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: 300 }] })
    w.get().q.openSymbols()
    w.rerender()
    c.eq(w.get().q.open, false, '前置：等待中')
    w.advance(170)
    c.eq(w.get().q.open, false, '170ms 未到上限仍未开')
    w.advance(30)
    c.eq(w.get().q.open, true, '180ms 上限到点 ⇒ 按旧口径打开（不卡死）')
    c.eq(w.get().q.pos, w.state.text.length, '旧口径锚点落在末尾（已知局限，已由 C4 路径覆盖）')
    w.get().q.insertSymbol('Ω')
    c.ok(w.state.text.endsWith('Ω'), '面板插入仍正常')
  } finally {
    w.cleanup()
  }
})

m.test('C6 光标位已知 ⇒ 不走等待：openSymbols 同步即开且 pos 取真实光标；久未点框（>3.6s）同样不等', (c) => {
  const w = createWorld()
  try {
    w.get().qCaret.track(2)
    w.rerender()
    c.eq(w.get().qCaret.hasKnownPosition(), true, '前置：track(2) 后位置已知')
    w.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: 300 }] })
    w.get().q.openSymbols()
    w.rerender()
    c.eq(w.get().q.open, true, '已知位置 ⇒ 不进两段式等待，同步开')
    c.eq(w.get().q.pos, 2, '锚点 = 已知光标 2')

    // 久未点框（>3600ms）且位置未知 ⇒ 也不等
    const w2 = createWorld()
    try {
      w2.get().q.textareaBridge.onDockTap({ changedTouches: [{ clientY: 300 }] })
      w2.advance(3700)
      w2.get().q.openSymbols()
      w2.rerender()
      c.eq(w2.get().q.open, true, '距上次点框 >3600ms ⇒ 不等待直接开')
      c.eq(w2.state.hideKeyboardCalls, 1, '仅正常开面板那一次 hideKeyboard（无额外 detach 前那次）')
    } finally {
      w2.cleanup()
    }
  } finally {
    w.cleanup()
  }
})

export default m
