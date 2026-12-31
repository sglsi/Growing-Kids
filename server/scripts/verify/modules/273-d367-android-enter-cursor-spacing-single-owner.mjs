// 模块 273：D-367（思傅 2026-12-30 真机复测开发版 2026.12.30.5：安卓回车/删除跳屏与位置强相关、「有时回原位有时回不去」）
//
// 思傅原话：
//   「安卓手机端故障依旧，现在感觉在回车时，有时候屏幕会跳一下，跳完以后有可能会回到之前光标所在位置，
//     也有可能不回到之前光标所在位置，但有时候屏幕一点也不会跳，这个时候不管进行什么操作都是正常的，
//     而这个位置和文本框的位置有关系，即屏幕不跳的文本框的地方无论进行多少回车、删除都不会跳，
//     屏幕会跳的地方进行回车、删除就会跳，好像在这两个位置用的不是同一个功能模块一样，请检查」
//
// 根因（双机制叠加，解释「同一框上下两段像两个模块」）：
//  1. 原生 cursorSpacing 默认 24px（ui/Textarea 默认值），而我们的固定工具栏高 46px 贴在键盘上方。
//     文本框上部：光标离键盘顶 >70px，原生与固定栏都不越界 ⇒ 原生不自动滚、JS 守卫也不触发 ⇒ 完全不跳。
//     文本框中下部：光标落进「键盘顶 +24px ~ +70px」冲突带 ⇒ 回车/删除越过原生 24px 安全线 ⇒ 原生自动滚 `<scroll-view>`。
//     （删除时 JS 侧没有任何滚动代码却仍跳，证明发起者之一是原生容器自动滚屏。）
//  2. JS 回车回拽守卫 scheduleEnterGuard：回车后 5 拍 [120,260,420,620,840]ms 在 |cur-baseTop|>=48 时 scrollTo(baseTop) 拉回。
//     - 拉回瞬间肉眼看到「先跳走再跳回」的双跳；
//     - 偏移 <48px（死区）不拉 ⇒ 「有时拉回原位有时不拉」；
//     - 450ms programmaticGuardUntilRef 程序护栏内守卫早退中止后续拍 ⇒ 又一条「有时不拉回」分叉；
//     - 拉回 baseTop 反而可能把光标留在 46px 固定栏遮挡区里。
//
// 修法（D-367）：
//  - 原生 cursorSpacing 抬到 74px（46 固定栏 + 28 栏顶余量，从键盘顶算起），让原生安全线本身就高于固定栏顶，
//    原生单一所有者在任何位置都把光标放在固定栏上方安全区。
//  - 彻底删除 JS 回车回拽守卫（scheduleEnterGuard / computeEnterRestoreTop / enterGuardTimerRef）：
//    回车/粘贴换行分支在 onDockInputImpl 里直接 return，JS 全程 0 次 scrollTo/scrollBy；删除依旧 0 JS 滚动。
//  - ui/Textarea 零改动（外部传 cursorSpacing 覆盖默认值即可），打字防遮挡（末尾真实盒底探针）与切换态多拍闭环保持原样。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const m = new Module('M273', 'D-367 安卓回车/删除原生 cursorSpacing 对齐（74px）+ 移除回车回拽守卫（滚动单一所有者）')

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

/** 构建键盘态安卓世界：记录所有 JS 下发的 scrollTo/scrollBy，原生滚动由 platformScroll/fingerScroll 驱动 */
function createAndroidWorld(opts = {}) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: opts.text || '第一行已知条件甲\n第二行推导过程乙\n第三行目标结论丙\n第四行补充说明丁',
    nativePos: 0,
    scrollToCalls: [],
    scrollByCalls: [],
    kb: null,
    q: null,
  }
  const taroMock = {
    hideKeyboard: () => {},
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => ({
      select: () => ({ boundingClientRect: () => ({}) }),
      selectAll: () => ({ boundingClientRect: () => ({}) }),
      exec: () => [],
    }),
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
      scrollTo: (top) => { state.scrollToCalls.push(top); kb.scrollTo(top) },
      scrollBy: (dy) => { state.scrollByCalls.push(dy); kb.scrollBy(dy) },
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
    resetCalls() { state.scrollToCalls.length = 0; state.scrollByCalls.length = 0 },
    cleanup: () => rt.cleanup(),
  }
}

/* ==========================================================================================
 * A 组：纯函数与控制器值
 * ======================================================================================== */

m.test('A1 cursorSpacing 真值表：74px（46 固定栏 + 28 余量），严格高于旧原生 24 + 固定栏 46 = 70px 冲突带顶，且不依赖安全区底边', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const dockMod = loadTs(read('src/lib/use-symbol-dock.ts'), {
    react: { useCallback: (f) => f, useEffect: () => {}, useMemo: (f) => f(), useRef: (v) => ({ current: v }), useState: (v) => [v, () => {}] },
    '@tarojs/taro': { default: {} },
    './use-keyboard-avoid': {},
    './scroll-reveal': sr,
    '@/utils/use-caret': {},
    '@/utils/symbol-dock-core': {},
  })
  c.eq(dockMod.DOCK_ACCESSORY_HEIGHT, 46, '固定栏高度 46px 未变')
  c.eq(dockMod.DOCK_KEYBOARD_CURSOR_GAP, 28, '栏顶光标余量 28px')
  c.eq(dockMod.computeKeyboardCursorSpacing(), 74, 'computeKeyboardCursorSpacing() = 74（从键盘顶算起，不含底部安全区）')
  c.ok(dockMod.computeKeyboardCursorSpacing() >= 46 + 24 + 1, '原生安全底严格高于固定栏顶（消除 24~70px 冲突带）')
})

m.test('A2 控制器暴露 keyboardCursorSpacing = 74 供原生 Textarea 绑定', (c) => {
  const w = createAndroidWorld()
  try {
    c.eq(w.get().q.keyboardCursorSpacing, 74, 'controller.keyboardCursorSpacing 等于 74')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * B 组：真跑 hook —— 上部/下部/任意偏移/删除/程序护栏窗 一律确定性的单一所有者行为
 * ======================================================================================== */

m.test('B1 文本上部连续 10 次回车 + 10 次删除（原生未触发自动滚）⇒ JS 全程 0 次 scrollTo / scrollBy，文本精确增删', (c) => {
  const w = createAndroidWorld({ text: '0123456789abcdefghij' })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().q.revealBoxReveal('#q-box')
    w.advance(1000)
    w.emitKeyboard(300)
    w.platformScroll(80)
    w.advance(400)
    w.resetCalls()

    // 降序在原偶数位前插入换行符，再降序删下标 3k 的换行符，精确还原原文
    for (let k = 9; k >= 0; k -= 1) {
      const pos = k * 2
      const next = w.state.text.slice(0, pos) + '\n' + w.state.text.slice(pos)
      w.state.text = next
      w.get().q.textareaBridge.onDockInput(pos + 1, next)
      w.advance(360) // 覆盖旧 120~320ms 拍点
      c.eq(w.state.kb.getNativeScrollTop(), 80, '第 ' + (10 - k) + ' 次回车后原生位置保持 80')
    }
    for (let k = 9; k >= 0; k -= 1) {
      const pos = k * 3
      const next = w.state.text.slice(0, pos) + w.state.text.slice(pos + 1)
      w.state.text = next
      w.get().q.textareaBridge.onDockInput(pos, next)
      w.advance(360)
    }
    c.eq(w.state.text, '0123456789abcdefghij', '10 回车 + 10 删除后文本精确还原')
    c.eq(w.state.scrollToCalls.length, 0, '全程 0 次 scrollTo')
    c.eq(w.state.scrollByCalls.length, 0, '全程 0 次 scrollBy')
  } finally {
    w.cleanup()
  }
})

m.test('B2 文本中下部：原生对每次回车/删除做任意幅度/任意延迟的自动滚屏 ⇒ JS 零回拽、零二次补滚，视口只认原生最终位置', (c) => {
  // 覆盖思傅反馈的「跳完回到原位 / 回不去 / 不跳」全谱：偏移 0、12px（旧<48死区）、260px（旧拉回）、平台分两段延迟滚
  const cases = [
    { name: '原生不动（旧行为完全正常段）', moves: [] },
    { name: '微动 20px（旧 <48px 死区不拉）', moves: [{ delay: 30, to: 500 }] },
    { name: '大拽 260px 后 JS 旧守卫会拉回（双跳来源）', moves: [{ delay: 40, to: 260 }] },
    { name: '先滚到 A 再在 300ms 二次滚到 B（原生两拍贴合）', moves: [{ delay: 25, to: 420 }, { delay: 300, to: 310 }] },
    { name: '晚至 700ms 的原生二次贴合（越过旧 840ms 末拍边界）', moves: [{ delay: 40, to: 500 }, { delay: 660, to: 330 }] },
  ]
  for (const tc of cases) {
    const w = createAndroidWorld()
    try {
      w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
      w.get().q.revealBoxReveal('#q-box')
      w.advance(1000)
      w.emitKeyboard(300)
      w.platformScroll(520)
      w.advance(400)
      w.resetCalls()

      // 连做 3 轮回车（覆盖中点/末尾/粘贴换行）
      for (let round = 0; round < 3; round += 1) {
        const cur = w.state.text
        const pos = round === 1 ? cur.length : 8
        const insert = round === 2 ? '\nabc\n' : '\n'
        const next = cur.slice(0, pos) + insert + cur.slice(pos)
        w.state.text = next
        w.get().q.textareaBridge.onDockInput(pos + insert.length, next)
        let lastTo = 520
        for (const mv of tc.moves) {
          w.advance(mv.delay)
          w.platformScroll(mv.to)
          lastTo = mv.to
        }
        w.advance(1500) // 跑满旧守卫所有拍点与更晚窗口
        c.eq(w.state.kb.getNativeScrollTop(), lastTo, `${tc.name} round=${round}：视口停在原生最后放置的位置（不回 baseTop=520）`)
        c.eq(w.state.scrollToCalls.length, 0, `${tc.name} round=${round}：0 次 scrollTo 回拽`)
        c.eq(w.state.scrollByCalls.length, 0, `${tc.name} round=${round}：0 次 scrollBy 补推`)
      }
      w.resetCalls()
      // 随后做删除：同样 0 JS 滚动写入
      w.state.text = w.state.text.slice(0, 20)
      w.get().q.textareaBridge.onDockInput(20, w.state.text)
      w.advance(1000)
      c.eq(w.state.scrollToCalls.length, 0, `${tc.name}：删除后 0 次 scrollTo`)
      c.eq(w.state.scrollByCalls.length, 0, `${tc.name}：删除后 0 次 scrollBy`)
    } finally {
      w.cleanup()
    }
  }
})

m.test('B3 旧守卫「450ms 程序护栏早退分叉」已消除：护栏窗口内回车平台拽屏同样 0 回拽；回车后手指滑屏不受扰', (c) => {
  const w = createAndroidWorld()
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().q.revealBoxReveal('#q-box')
    w.advance(1000)
    w.emitKeyboard(300)
    w.platformScroll(380)
    w.advance(400)

    // 构造一次面板切换后的程序护栏窗（openSymbols 会置 programmaticGuardUntilRef = now + 600），随后关面板回键盘态
    w.get().q.openSymbols()
    w.advance(100)
    w.get().q.closeSymbols ? w.get().q.closeSymbols() : null
    // 若 closeSymbols 不在接口上，直接 blur 回键盘路径
    w.get().q.textareaBridge.onDockBlur()
    w.advance(200)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.emitKeyboard(300)
    w.resetCalls()

    const next = w.state.text + '\n'
    w.state.text = next
    w.get().q.textareaBridge.onDockInput(next.length, next)
    w.advance(30)
    w.platformScroll(100) // 护栏窗内平台大幅拽屏
    w.advance(1500)
    c.eq(w.state.scrollToCalls.length, 0, '程序护栏窗内回车同样 0 次 scrollTo（不再有时拉有时不拉）')
    c.eq(w.state.kb.getNativeScrollTop(), 100, '原生位置保持 100')

    // 回车后手指滑屏：后续无任何迟到程序滚动
    w.resetCalls()
    w.fingerScroll(260)
    w.advance(1200)
    c.eq(w.state.kb.getNativeScrollTop(), 260, '用户手指滑到 260 后保持 260')
    c.eq(w.state.scrollToCalls.length, 0, '手指滑屏后 0 次程序 scrollTo')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * C 组：源码红线锁（接线、防回潮、既有 D-364/365/366 成果不丢）
 * ======================================================================================== */

m.test('C1 四处原生 Textarea 全部绑定对齐后的 keyboardCursorSpacing，ui/Textarea 默认 cursorSpacing 与实现保持 0 改动', (c) => {
  const detail = read('src/pages/detail/index.tsx')
  c.eq((detail.match(/cursorSpacing=\{qSymbolDock\.keyboardCursorSpacing\}/g) || []).length, 2, '详情页题干两处绑定 qSymbolDock.keyboardCursorSpacing')
  c.ok(/cursorSpacing=\{symbolDock\?\.keyboardCursorSpacing\}/.test(read('src/components/answer-solution-editor.tsx')), '答案解析编辑器绑定 symbolDock?.keyboardCursorSpacing')
  c.ok(/cursorSpacing=\{contentSymbolDock\.keyboardCursorSpacing\}/.test(read('src/pages/memory/edit.tsx')), '记忆卡编辑页绑定 contentSymbolDock.keyboardCursorSpacing')

  const ta = read('src/components/ui/textarea.tsx')
  c.ok(ta.includes('cursorSpacing = 24 + getSafeAreaInsets().bottom,'), 'ui/Textarea 默认参数未改（未传 cursorSpacing 时原行为不变）')
  c.ok(!ta.includes('D-367') && ta.includes('cursorSpacing={cursorSpacing}'), 'ui/Textarea 内部未加 D-367 特判，原样透传 cursorSpacing')

  const dockBare = bare('src/lib/use-symbol-dock.ts')
  c.ok(dockBare.includes('keyboardCursorSpacing: computeKeyboardCursorSpacing()'), 'controller 返回 keyboardCursorSpacing: computeKeyboardCursorSpacing()')
  c.ok(!dockBare.includes('getSafeAreaInsets'), 'computeKeyboardCursorSpacing 不依赖底部安全区（cursorSpacing 从键盘顶算起）')
})

m.test('C2 回车回拽守卫彻底移除（bare 去注释源码锁），换行分支直接 return 不滚；D-364/365/366 面板与切换成果保持', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const sr = bare('src/lib/scroll-reveal.ts')
  for (const token of ['scheduleEnterGuard', 'enterGuardTimerRef', 'ENTER_GUARD_BEATS_MS', 'computeEnterRestoreTop', 'getPreBurstScrollTop?.()']) {
    c.ok(!dock.includes(token), `use-symbol-dock 代码不再出现 ${token}`)
  }
  c.ok(!sr.includes('computeEnterRestoreTop') && !sr.includes('ENTER_JUMP_RESTORE_MIN_PX'), 'scroll-reveal 不再导出回车回拽公式/阈值')
  const compact = dock.replace(/\s+/g, ' ')
  c.ok(/if \(insertedText\.includes\('\\n'\) \|\| insertedText\.includes\('\\r'\)\) \{ scheduleJumpRestore\(\);? return \}/.test(compact),
    'onDockInputImpl 换行分支只排 D-372 单次回锚后 return（分支内 0 次直接滚动，⛔ 多拍回拽守卫）')

  // 既有成果红线不丢
  for (const keep of ['capturePanelCaretOffset', 'PRE_SWAP_CAPTURE_TIMEOUT_MS', 'PANEL_CORRECT_MAX_WRITES', 'computeSwitchCaretDelta']) {
    c.ok(dock.includes(keep), `D-363/365/366 关键机制 ${keep} 保持存在`)
  }
  const ed = read('src/components/dock-panel-editor.tsx')
  const textTags = ed.match(/<Text\b[\s\S]*?>/g) || []
  c.ok(textTags.length > 0 && textTags.every((t) => !/onClick|onTouch/.test(t)), 'M18 红线：DockPanelEditor 的 <Text> 零事件')

  // 禁止临时模拟器探针与历史临时钩子残留
  for (const f of ['src/lib/use-symbol-dock.ts', 'src/pages/detail/index.tsx', 'src/components/answer-solution-editor.tsx', 'src/pages/memory/edit.tsx']) {
    const raw = read(f)
    c.ok(!raw.includes('__gkSimPanel') && !raw.includes('TEMP-SIM-PROBE') && !raw.includes('__gkD366') && !raw.includes('TEMP-D366'), `${f} 无临时调试探针`)
  }
})

export default m
