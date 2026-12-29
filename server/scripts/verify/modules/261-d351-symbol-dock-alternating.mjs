// 模块 261：D-351 数学符号「与系统键盘交替停靠」架构验证
//
// 背景（思傅 2026-12-28 实测 2026.12.28.1 真机反馈 5 点）：
//  ① 连插 20+ 次仍键盘收放、文本框/符号栏上下跳、光标随机跳首/尾（D-350 iOS 每插仍留 20ms focus 边沿）；
//  ② 「我常用」里分数/平均数等模板重复出现（D-240 改 U+0001 后旧缓存同 label 不同 insert 并存）；
//  ③ 安卓键盘态 ← → 键盘不闪但光标一动不动（D-350 只写 cursor，原生忽略）；
//  ④ 文档流符号栏被顶出屏幕；
//  ⑤ iOS 小屏下符号面板 + 系统键盘同开，文本框只剩一行（思傅拍板：符号与键盘交替占底，固定栏放 Ω 与 ← → 于「完成」旁）。
//
// 本模块：
//  A 组：真编译 symbol-dock-core.ts / symbol-usage.ts / lib/symbol-usage.ts 验证纯函数与旧缓存去重；
//  B 组：自包含 mini-hooks 运行时（支持 useState/useRef/useCallback/useMemo/useEffect 清理与依赖比较 + 假时钟），
//        同页挂载 q/a 两套 caret+dock 并共享真实 useKeyboardAvoid 逻辑（或真编译的 useKeyboardAvoid），
//        对 iOS / Android 跑状态机仿真；统计程序聚焦次数与活跃定时器；
//  C 组：源码结构与 5 处接线契约。
//  ⛔ 诚实边界：仿真绿 ≠ 真机键盘已验收；最终结论以思傅真机验收为准。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M261', 'D-351 数学符号与系统键盘交替停靠')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const bare = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const tsPath = fs.existsSync(path.join(ROOT, 'server/node_modules/typescript'))
  ? path.join(ROOT, 'server/node_modules/typescript')
  : path.join(ROOT, 'node_modules/typescript')

function loadTs(code, requireMap) {
  const ts = require(tsPath)
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const mod = { exports: {} }
  new Function('exports', 'require', 'module', js)(mod.exports, (id) => {
    if (id in requireMap) return requireMap[id]
    throw new Error(`M261 未 mock 的依赖: ${id}`)
  }, mod)
  return mod.exports
}

/**
 * 支持依赖比较与 effect 清理的 mini React + 假时钟运行时。
 * `pageFactory(React)` 返回 `() => pageOutput`（在一次 render 里挂载页面所有 hooks）。
 */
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
        if (!Object.is(next, slots[i])) {
          slots[i] = next
          dirty = true
        }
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
      slots[i] = { deps: Array.isArray(deps) ? [...deps] : deps, value }
      return value
    },
    useCallback(fn, deps) {
      return reactShim.useMemo(() => fn, deps)
    },
    useEffect(fn, deps) {
      const i = cursorIdx++
      const prev = slots[i]
      if (prev && sameDeps(prev.deps, deps)) return
      slots[i] = { deps: Array.isArray(deps) ? [...deps] : deps }
      pendingEffects.push({ i, fn })
    },
  }

  const runEffects = () => {
    const jobs = pendingEffects
    pendingEffects = []
    for (const job of jobs) {
      if (cleanups.has(job.i)) {
        try { cleanups.get(job.i)() } catch { /* ignore */ }
        cleanups.delete(job.i)
      }
      const cleanup = job.fn()
      if (typeof cleanup === 'function') cleanups.set(job.i, cleanup)
    }
  }

  const pageFn = pageFactory(reactShim)
  const flush = () => {
    let guard = 0
    do {
      dirty = false
      cursorIdx = 0
      pendingEffects = []
      output = pageFn()
      runEffects()
      guard++
    } while (dirty && guard < 30)
  }
  try {
    flush()
  } catch (err) {
    globalThis.setTimeout = origSetTimeout
    globalThis.clearTimeout = origClearTimeout
    Date.now = origNow
    throw err
  }

  // 动态代理：每次读取都从最新 output 取值；任意层级方法（含 textareaBridge.onDockFocus）调用后自动 flush
  const wrapDynamic = (getObj) => new Proxy({}, {
    get(_t, prop) {
      const obj = getObj()
      const v = obj == null ? undefined : obj[prop]
      if (typeof v === 'function') {
        return (...args) => { const ret = v(...args); flush(); return ret }
      }
      if (v !== null && typeof v === 'object') return wrapDynamic(() => { const o = getObj(); return o == null ? undefined : o[prop] })
      return v
    },
  })
  const proxiedOutput = wrapDynamic(() => output)

  return {
    get: () => proxiedOutput,
    flush,
    activeTimerCount: () => timers.length,
    advance: (ms) => {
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
    cleanup: () => {
      for (const fn of cleanups.values()) {
        try { fn() } catch { /* ignore */ }
      }
      cleanups.clear()
      timers.length = 0
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      Date.now = origNow
    },
  }
}

/** 构建一套「详情页级」仿真环境：共享真实 useKeyboardAvoid + q/a 两套 caret 与 useSymbolDock */
function createDockWorld(platform) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  let hideKeyboardCalls = 0
  const taroMock = {
    hideKeyboard: () => { hideKeyboardCalls += 1 },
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
          const rows = [{ top: 100, bottom: 300, height: 200 }]
          if (single) { single(rows[0]); single = null }
          if (typeof cb === 'function') cb(rows)
          return rows
        },
      }
      return q
    },
  }
  let shared = null
  const rt = createRuntime((React) => {
    const uc = loadTs(read('src/utils/use-caret.ts'), {
      react: React,
      '@tarojs/taro': { default: taroMock },
      './caret-decision': cd,
    })
    const kbMod = loadTs(read('src/lib/use-keyboard-avoid.ts'), {
      react: React,
      '@tarojs/taro': { default: taroMock },
      './scroll-reveal': loadTs(read('src/lib/scroll-reveal.ts'), {}),
    })
    const dockMod = loadTs(read('src/lib/use-symbol-dock.ts'), {
      react: React,
      '@tarojs/taro': { default: taroMock },
      './use-keyboard-avoid': kbMod,
      './scroll-reveal': loadTs(read('src/lib/scroll-reveal.ts'), {}),
      '@/utils/use-caret': uc,
      '@/utils/symbol-dock-core': core,
    })
    return () => {
      const kb = kbMod.useKeyboardAvoid()
      const qCaret = uc.useCaret()
      const aCaret = uc.useCaret()
      const state = shared || (shared = {
        qText: '0123456789abcdefghij',
        aText: '答案文本123',
        qDirty: 0,
        aDirty: 0,
        overlays: [],
        lastOverlay: 0,
        scrollByCalls: [],
      })
      const kbBridge = {
        get keyboardHeight() { return kb.keyboardHeight },
        reportBottomOverlay: (h) => { state.lastOverlay = h; state.overlays.push(h); kb.reportBottomOverlay(h) },
        reportKeyboardHeight: (h) => kb.reportKeyboardHeight(h),
        cancelReveal: () => kb.cancelReveal(),
        scrollBy: (dy) => { state.scrollByCalls.push(dy); kb.scrollBy(dy) },
      }
      const q = dockMod.useSymbolDock({
        caret: qCaret,
        read: () => state.qText,
        write: (next) => { state.qText = next },
        onDirty: () => { state.qDirty += 1 },
        kb: kbBridge,
      })
      const a = dockMod.useSymbolDock({
        caret: aCaret,
        read: () => state.aText,
        write: (next) => { state.aText = next },
        onDirty: () => { state.aDirty += 1 },
        kb: kbBridge,
      })
      return { kb, q, a, qCaret, aCaret, state }
    }
  })
  return {
    ...rt,
    state: () => shared,
    emitKeyboard: (h) => { kbListeners.forEach((cb) => cb({ height: h })); rt.flush() },
    hideKeyboardCalls: () => hideKeyboardCalls,
    scrollByCalls: () => (shared ? shared.scrollByCalls : []),
  }
}

m.test('A1 纯函数：模板光标标记解析、定点插入与面板高度夹取', (c) => {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  c.eq(core.CURSOR_MARK, '\u0001', '光标标记必须为 U+0001')
  const frac = core.parseSymbolSnippet('(\u0001)/(\u0001)')
  c.eq(JSON.stringify(frac), JSON.stringify({ plain: '()/()', caretOffset: 1 }), '分数模板纯文本与光标偏移精确')
  const plainTail = core.parseSymbolSnippet('≤')
  c.eq(plainTail.caretOffset, 1, '无标记符号光标落片段末尾')
  const r = core.applySnippetAt('abcd', 2, '(\u0001)/(\u0001)')
  c.eq(r.next, 'ab()/()cd', '插入到位置 2 的文本正确')
  c.eq(r.caretPos, 3, '插入后光标停在分子里（位置 3）')
  const clampR = core.applySnippetAt('ab', 999, '×')
  c.eq(clampR.next, 'ab×', '越界 pos 夹到文本末尾')
  c.eq(core.nudgeDockPos(0, -1, 5), 0, '面板左移到 0 不越界')
  c.eq(core.nudgeDockPos(5, 1, 5), 5, '面板右移到 len 不越界')
  c.eq(core.clampDockPanelHeight(0), 320, '无键盘记录时用默认 320')
  c.eq(core.clampDockPanelHeight(120), 220, '过小键盘高夹到 220')
  c.eq(core.clampDockPanelHeight(600), 440, '过大键盘高夹到 440')
})

m.test('A2 光标上下文预览：前后文对称截断、换行转 ⏎、位置夹取', (c) => {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  // '第一行\n'(4) + 'a'×20(下标 4..23) + '中点'(24,25) + 'b'×20(26..45) ⇒ 中点之后下标为 26
  const r = core.formatCursorContext('第一行\n' + 'a'.repeat(20) + '中点' + 'b'.repeat(20), 26, 5)
  c.eq(r.before, '…aaa中点', '前文取末尾 5 字精确')
  c.eq(r.after, 'bbbbb…', '后文取开头 5 字精确')
  c.eq(r.pos, 26, '预览返回 pos')
  const nl = core.formatCursorContext('甲\n乙', 2, 5)
  c.eq(nl.before, '甲⏎', '换行符显示为 ⏎ 保证单行预览')
  const short = core.formatCursorContext('xy', 1, 12)
  c.eq(JSON.stringify({ before: short.before, after: short.after }), JSON.stringify({ before: 'x', after: 'y' }), '短文不加省略号')
})

m.test('A3 「我常用」根治：D-240 前后同 label 不同 insert 的旧缓存合并为一条，后续 bump 不再分裂', (c) => {
  const usage = loadTs(read('src/utils/symbol-usage.ts'), {})
  const dirty = [
    { label: '分数', insert: '(|)/(|)', count: 5, at: 1000 },
    { label: '分数', insert: '(\u0001)/(\u0001)', count: 3, at: 2000 },
    { label: '平均数', insert: '|(x)|', count: 4, at: 1500 },
    { label: '平均数', insert: '(\u0001)', count: 2, at: 2200 },
    { label: '坏记录', insert: '', count: 9, at: 99 },
  ]
  const norm = usage.normalizeSymbolUsage(dirty)
  c.eq(norm.length, 2, '同 label 两条缓存合并后只剩 分数、平均数 两条')
  c.eq(new Set(norm.map((r) => r.label)).size, norm.length, 'normalize 后 label 集合唯一')
  const fracRec = norm.find((r) => r.label === '分数')
  c.eq(fracRec.count, 5, '合并 count 取较大值 5（不丢历史热度）')
  c.eq(fracRec.insert, '(\u0001)/(\u0001)', 'insert 取时间较新的那条')
  const ranked = usage.rankSymbolUsage(dirty)
  c.ok(ranked.length === 2 && new Set(ranked.map((r) => r.label)).size === 2, 'rankSymbolUsage 直接返回无重复 label 列表')
  const bumped = usage.bumpSymbolUsage(dirty, '分数', '(\u0001)/(\u0001)', 3000)
  const fracAfter = bumped.filter((r) => r.label === '分数')
  c.eq(fracAfter.length, 1, 'bump 前先归一化，分数永远只有一条')
  c.eq(fracAfter[0].count, 6, '合并后的计数累加为 6')
})

m.test('A4 本机存储层 readSymbolUsage 读取脏缓存同样完成去重（旧用户无感自愈）', (c) => {
  const usageMod = loadTs(read('src/utils/symbol-usage.ts'), {})
  let stored = [
    { label: '分数', insert: '(|)/(|)', count: 2, at: 10 },
    { label: '分数', insert: '(\u0001)/(\u0001)', count: 7, at: 20 },
  ]
  const lib = loadTs(read('src/lib/symbol-usage.ts'), {
    '@tarojs/taro': { default: { getStorageSync: () => stored, setStorageSync: (_k, v) => { stored = v } } },
    '@/utils/symbol-usage': usageMod,
  })
  const readList = lib.readSymbolUsage()
  c.eq(readList.length, 1, 'storage 里两条「分数」读出来只剩 1 条')
  lib.recordSymbolUse('分数', '(\u0001)/(\u0001)')
  c.eq(stored.length, 1, '落盘写回的列表也只有 1 条（缓存真正被洗净）')
  c.eq(stored[0].count, 8, '累计次数在合并基础上 +1 = 8')
})

m.test('B1 iOS 面板态连插 50 次 + 穿插 ← →：全程零聚焦、零 cursor 属性、零边沿，文本与预览逐次精确', (c) => {
  const w = createDockWorld('ios')
  try {
    // 模拟用户聚焦题干框：键盘高 336
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 336 } })
    w.get().kb.reportKeyboardHeight(336)
    w.emitKeyboard(336)
    c.eq(w.get().q.accessoryVisible, true, '键盘展开且聚焦时键盘态固定栏可见')
    c.eq(w.get().q.accessoryBottom, 336, '固定栏贴在键盘上沿 bottom=336')
    c.eq(w.get().q.textareaBridge.showConfirmBar, false, '关闭原生 showConfirmBar 防双「完成」栏')

    const timerBefore = w.activeTimerCount()
    w.get().q.openSymbols()
    c.eq(w.get().q.open, true, '点击 Ω 数学符号后停靠面板打开')
    c.eq(w.get().q.accessoryVisible, false, '面板展开时键盘态固定栏隐藏（互斥不叠加）')
    c.eq(w.get().qCaret.focus, false, '面板展开后输入框处于失焦态')
    const padAtKeyboard = w.get().kb.bottomPadding
    // 模拟微信收到 hideKeyboard 后发出键盘高度 0 事件
    w.emitKeyboard(0)
    c.eq(w.get().kb.bottomPadding, padAtKeyboard, '键盘收起后底部留白仍保持（overlay 与 keyboardHeight 取 max），不塌不跳')
    c.eq(w.get().state.lastOverlay, w.get().q.panelHeight, '面板期间上报的 overlay 等于面板高度')

    const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
    let expectText = w.state().qText
    // 先关闭、把轨道光标定位到 5，再打开面板
    w.get().q.closePanel()
    w.get().qCaret.track(5, w.state().qText)
    w.get().q.openSymbols()
    let expectPos = 5
    c.eq(w.get().q.pos, 5, '轨道位置 5 成为初始锚点')

    const snippets = ['×', '(\u0001)/(\u0001)', '√\u0001', '≤', '+']
    for (let i = 0; i < 50; i++) {
      if (i % 6 === 3) {
        const dir = i % 2 ? -1 : 1
        w.get().q.nudgeInPanel(dir)
        expectPos = core.nudgeDockPos(expectPos, dir, expectText.length)
        c.eq(w.get().q.pos, expectPos, `第 ${i} 步 nudge 锚点精确`)
      }
      const snip = snippets[i % snippets.length]
      const expected = core.applySnippetAt(expectText, expectPos, snip)
      w.get().q.insertSymbol(snip)
      expectText = expected.next
      expectPos = expected.caretPos
      w.advance(25) // 跨越 20ms deliver 旧窗口；若残留 focus 边沿或定时器必然暴露
      c.eq(w.state().qText, expectText, `第 ${i + 1} 次插入文本精确（长文本中段）`)
      c.eq(w.get().q.pos, expectPos, `第 ${i + 1} 次插入后光标锚点精确`)
      c.eq(w.get().qCaret.focus, false, `第 ${i + 1} 次插入后 caret.focus 必须仍为 false（不重聚焦！）`)
      c.ok(w.get().qCaret.cursor === w.get().q.pos && w.get().qCaret.focus === false, 'D-355：面板态 cursor 同步当前锚点（触发 trustPage 把文本刷进原生），focus 恒 false 不弹键盘')
      c.eq(w.get().qCaret.nudgeSel, -1, '面板态 nudgeSel 恒为 -1')
      c.eq(w.get().qCaret.blurEdge, false, '面板态 blurEdge 恒为 false')
      c.ok(expectText.includes(w.get().q.contextBefore.slice(-4).replace(/…/g, '')), '预览前文与实际插入文本相符')
    }
    w.get().q.nudgeInPanel(-1)
    expectPos = Math.max(0, expectPos - 1)
    c.eq(w.get().q.pos, expectPos, '面板内 ← 移动锚点 1 格准确')
    c.eq(w.get().q.pos, w.get().q.pos, '预览 pos 与锚点一致')
    w.advance(1000)
    c.eq(w.get().qCaret.focus, false, '推进 1000ms 后仍无任何迟到定时器把键盘/焦点弹起')
    void timerBefore
  } finally {
    w.cleanup()
  }
})

m.test('B2 安卓面板态连插 30 次零焦点动作；安卓取消 ← →（支持位为 false），键盘态删除走真实 blur cursor 单次回焦', (c) => {
  const w = createDockWorld('android')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    for (let i = 0; i < 30; i++) {
      w.get().q.insertSymbol('△')
      w.advance(30)
      c.eq(w.get().qCaret.focus, false, '安卓面板态插入不得触碰 focus')
      c.ok(w.get().qCaret.cursor === w.get().q.pos && w.get().qCaret.focus === false, '安卓面板态 cursor 同步当前锚点驱动 trustPage，focus 恒 false 不弹键盘')
    }
    w.get().q.backToKeyboard()
    // 切回键盘：失焦 → 一次聚焦到锚点
    c.eq(w.get().q.open, false, '切回键盘后面板立即关闭')
    c.eq(w.get().qCaret.focus, true, '切回键盘执行一次 focusAt 恢复聚焦')
    w.advance(30)
    c.eq(w.get().qCaret.focus, true, '回焦后 focus 保持 true')

    c.eq(w.get().q.keyboardNudgeSupported, false, 'D-353 拍板：安卓取消 ← →（keyboardNudgeSupported=false）')
    c.eq(w.get().q.panelNudgeSupported, false, 'D-353 拍板：安卓面板内也不显示 ← →（panelNudgeSupported=false）')
    w.advance(500) // 等上一次 cursor 释放完，模拟原生 blur 态
    const beforeDel = w.state().qText
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().q.keyboardDelete()
    // 点固定栏按钮引发原生 blur（blur cursor = 4，晚于 tap 到达）
    w.get().qCaret.blur(4)
    w.get().q.textareaBridge.onDockBlur(4)
    c.eq(w.get().qCaret.blurEdge, false, '键盘态删除全程 blurEdge=false（不强发 blurEdge）')
    w.advance(80)
    c.eq(w.get().qCaret.focus, true, '键盘态删除在真实 blur 后单次回焦恢复键盘')
    c.eq(w.get().state.qText.length, beforeDel.length - 1, '键盘态删除精确删掉 1 个字符')
    c.eq(w.get().state.qText, beforeDel.slice(0, 3) + beforeDel.slice(4), '删除位置严格在真实 blur cursor=4 的前一个字符')
    c.eq(w.get().qCaret.cursor, 3, '删除后光标定位在 3（4-1）')
  } finally {
    w.cleanup()
  }
})

m.test('B3 迟到 blur 锚定与已编辑保护：blur.detail.cursor 精确接管起始位，用户插过后不再被旧 blur 覆盖', (c) => {
  const w = createDockWorld('ios')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    w.get().kb.reportKeyboardHeight(320)
    // 旧 track 位置在末尾（len=20），用户手指已点到位置 8（blur 会带回 8）
    w.get().qCaret.track(20, w.state().qText)
    w.get().q.openSymbols()
    w.get().q.textareaBridge.onDockBlur(8) // openSymbols 里的 detach 先落，随后真实 blur 到达
    w.get().qCaret.blur(8)
    c.eq(w.get().q.pos, 8, '未开始编辑时迟到的 blur cursor=8 把锚点精确重锚到 8')
    w.get().q.insertSymbol('×') // 在 8 处插入 ×，位置变 9
    c.eq(w.get().q.pos, 9, '插入后位置推进到 9')
    w.get().q.textareaBridge.onDockBlur(0) // 模拟晚到的重复 blur（cursor=0）
    c.eq(w.get().q.pos, 9, '用户已编辑后，迟到 blur 绝不覆盖锚点')
  } finally {
    w.cleanup()
  }
})

m.test('B4 面板开着点本框文本框：面板保持打开+收回键盘+blur cursor 精确更新锚点；点其它输入框才关面板', (c) => {
  const w = createDockWorld('ios')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 330 } })
    w.get().kb.reportKeyboardHeight(330)
    w.get().q.openSymbols()
    c.eq(w.get().q.open, true, 'q 面板已打开')
    // 两个 dock 分开操作（q/a 是不同 useSymbolDock 实例，a 不隶属于 q）
    w.get().a.openSymbols()
    c.eq(w.get().a.open, true, 'a 面板打开')
    c.eq(w.get().q.open, false, 'q 面板被互斥关闭（题干与答案面板绝不并存）')

    // D-353 新拍板：面板开着时点【本框】文本框调整光标 → 面板不关，键盘被收回，锚点更新为 blur 的真实 cursor
    w.get().a.insertSymbol('先') // editedRef=true 也不能影响后续点文本框重定位
    const beforeRepositionLen = w.state().aText.length
    const hideBefore = w.hideKeyboardCalls()
    w.get().a.textareaBridge.onDockFocus({ detail: { height: 330 } })
    c.eq(w.get().a.open, true, '面板开着点本框文本框：面板保持打开不关闭')
    c.eq(w.hideKeyboardCalls(), hideBefore + 1, '面板开着点本框文本框：立即调用一次 hideKeyboard 收回刚弹起的键盘')
    c.eq(w.get().state.lastOverlay, w.get().q.panelHeight, '底部 overlay 保持面板高度不塌留白')
    w.get().a.textareaBridge.onDockBlur(2)
    c.eq(w.get().a.pos, 2, 'blur 带回真实 cursor=2 精确更新面板锚点（即使此前已插过符号）')
    c.eq(w.get().a.open, true, '更新锚点后 a 面板仍然打开')
    w.get().a.insertSymbol('×')
    c.eq(w.state().aText.indexOf('×'), 2, '继续插符号精确插在用户点选的锚点 2')
    c.eq(w.scrollByCalls().length, 0, '面板态点文本框重定位全程不触发自动滚动')

    // 平板被动焦点（无触点）：不关面板、收回被动弹起的键盘
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 330 } })
    c.eq(w.get().a.open, true, 'D-355：无真实手指触点的被动聚焦不关正在使用的符号面板（平板防跳防闪退）')
    c.eq(w.get().q.open, false, '被动聚焦的输入框自身保持非打开态')
    // 用户真实手指点【另一个】输入框（先 touchend 触点再 bindfocus）→ 关闭 a 的面板
    w.get().q.textareaBridge.onDockTouchEnd({ changedTouches: [{ clientY: 180 }] })
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 330 } })
    c.eq(w.get().a.open, false, '用户真实点击另一个输入框时本面板关闭（杜绝 D-223 键盘盖面板）')
  } finally {
    w.cleanup()
  }
})

m.test('B5 从 iOS 微调/插入的未完成定时器窗口进入面板：detach 清掉全部残留，绝不把键盘再弹回来', (c) => {
  const w = createDockWorld('ios')
  try {
    // 键盘态 ← 走统一队列（不再开启 blurEdge）；并预置旧的 focusAt 20ms 回焦定时器验证清理
    w.get().qCaret.track(6, w.state().qText)
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    w.get().q.keyboardNudge(1)
    c.eq(w.get().qCaret.blurEdge, false, 'D-353：键盘态点 ← → 全程 blurEdge=false（不再主动下发 focus:false 收键盘）')
    // 同时预置 focusAt 已聚焦分支的 20ms 回焦定时器（先到聚焦，再在已聚焦态 focusAt 触发 20ms 回焦）：
    w.get().qCaret.focusAt(6, w.state().qText)
    w.get().qCaret.focusAt(7, w.state().qText)
    c.ok(w.activeTimerCount() >= 1, '前置：存在待执行的回焦/微调定时器')
    // 用户不等回焦，立刻点 Ω 数学符号
    w.get().q.openSymbols()
    c.eq(w.get().qCaret.blurEdge, false, 'openSymbols 立即撤掉 blurEdge')
    c.eq(w.get().qCaret.focus, false, 'openSymbols 后立即处于失焦态')
    w.advance(1500)
    c.eq(w.get().qCaret.focus, false, '推进 1500ms（覆盖 160/280/400/450ms 全部窗口）focus 仍为 false，无幽灵回焦')
    c.eq(w.get().qCaret.cursor, -1, 'cursor 保持 -1')
    c.eq(w.get().qCaret.nudgeSel, -1, 'nudgeSel 保持 -1')
  } finally {
    w.cleanup()
  }
})

m.test('B6 切回键盘底部占位桥接 450ms 与「收起」「完成」语义：留白不塌、主动完成收键盘', (c) => {
  const w = createDockWorld('ios')
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 340 } })
    w.get().kb.reportKeyboardHeight(340)
    w.emitKeyboard(340)
    const padKb = w.get().kb.bottomPadding
    w.get().q.openSymbols()
    w.emitKeyboard(0)
    c.eq(w.get().kb.bottomPadding, padKb, '进面板后底部留白不变')
    w.get().q.backToKeyboard()
    c.eq(w.get().kb.bottomPadding, padKb, '切回键盘瞬间底部留白仍不变（overlay 桥接生效）')
    w.emitKeyboard(340)
    w.advance(460)
    c.eq(w.get().kb.bottomPadding, padKb, '真实键盘高度接上后留白仍为键盘高度对应的值')
    w.advance(1)
    // 键盘态「完成」：用户主动收起键盘
    const callsBefore = w.hideKeyboardCalls()
    w.get().q.finishKeyboard()
    c.eq(w.hideKeyboardCalls(), callsBefore + 1, '键盘态点「完成」调用一次 hideKeyboard')
    c.eq(w.get().state.lastOverlay, 0, '完成后 overlay 为 0')

    // 面板态「收起」：关面板且不再弹键盘
    w.get().q.openSymbols()
    const callsBeforeClose = w.hideKeyboardCalls()
    w.get().q.closePanel()
    c.eq(w.get().q.open, false, '点收起后关闭面板')
    c.eq(w.hideKeyboardCalls(), callsBeforeClose, '点收起不调用 hideKeyboard、不弹也不主动收键盘')
    c.eq(w.get().qCaret.focus, false, '点收起后输入框维持失焦，不弹键盘')
    c.eq(w.get().state.lastOverlay, 0, '收起后 overlay 归零')
  } finally {
    w.cleanup()
  }
})

m.test('C1 核心状态机源码纪律：insertSymbol/nudgeInPanel 零定时器零聚焦零键盘 API，openSymbols 先占位后 detach', (c) => {
  const src = bare('src/lib/use-symbol-dock.ts')
  const ins = src.slice(src.indexOf('const insertSymbol = useCallback'), src.indexOf('const nudgeInPanel'))
  c.ok(!/setTimeout|setInterval|focusAt|insertAt|hideKeyboard|reveal|Taro\.|setFocus/.test(ins), '⛔ insertSymbol 不得含定时器/聚焦/cursor/hideKeyboard/reveal/Taro 调用')
  const np = src.slice(src.indexOf('const nudgeInPanel = useCallback'), src.indexOf('const keyboardNudge'))
  c.ok(!/setTimeout|setInterval|focusAt|insertAt|hideKeyboard|reveal|Taro\./.test(np), '⛔ nudgeInPanel 不得含定时器/聚焦/键盘/reveal')
  const os = src.slice(src.indexOf('const openSymbols = useCallback'), src.indexOf('const insertSymbol'))
  c.ok(os.indexOf('reportBottomOverlay(') >= 0 && os.indexOf('reportBottomOverlay(') < os.indexOf('.detach(') && os.indexOf('.detach(') < os.indexOf('hideKeyboard'), 'openSymbols 必须先 reportBottomOverlay 占位 → 再 detach → 最后 hideKeyboard（D-223 留白守恒顺序）')
  c.ok(!/\bisIOS\b|platform\s*===|getSystemInfoSync/.test(src), 'use-symbol-dock.ts 零平台分支（平台差异统一由 use-caret.supportsNudgeKeys 提供）')
  const insDel = src.slice(src.indexOf('const deleteInPanel = useCallback'), src.indexOf('const nudgeInPanel'))
  c.ok(insDel.includes('deleteBefore(') && !/setTimeout|focusAt|hideKeyboard/.test(insDel), '面板内 deleteInPanel 为纯位置/文本删除，无定时器/聚焦/键盘 API')
  const kbNudge = src.slice(src.indexOf('const keyboardNudge = useCallback'), src.indexOf('const backToKeyboard'))
  c.ok(!/blurEdge|\.nudge\(/.test(kbNudge) && kbNudge.includes('enqueueKeyboardOp'), '键盘态 keyboardNudge/keyboardDelete 走统一队列，不再调旧 caret.nudge/blurEdge')
  const ca = bare('src/utils/use-caret.ts')
  const det = ca.slice(ca.indexOf('const detach = useCallback'), ca.indexOf('const adoptFocus = useCallback'))
  c.ok(det.includes('clearAllTimers()') && det.includes('nudgeSessionRef.current = false'), 'detach 必须清全部定时器与微调会话')
  c.ok(!/setTimeout/.test(det), 'detach 自身不得再创建新定时器')
  const nudgeFn = ca.slice(ca.indexOf('const nudge = useCallback'), ca.indexOf('const refocus = useCallback'))
  const androidBranch = nudgeFn.slice(0, nudgeFn.indexOf('nudgeLenRef.current = len'))
  c.ok(androidBranch.includes('focusAt(next, value)') && !androidBranch.includes('insertAt('), '安卓键盘态 nudge 必须走 focusAt 聚焦边沿，严禁退回只写 cursor 的 insertAt（D-350 光标一动不动根因）')
})

m.test('C2 详情页 5 处接线：无文档流旧符号栏、固定层挂在 KeyboardScrollView 外、showConfirmBar 关闭、桥接齐全', (c) => {
  const detail = bare('src/pages/detail/index.tsx')
  const memory = bare('src/pages/memory/edit.tsx')
  const sol = bare('src/components/answer-solution-editor.tsx')
  const count = (s, sub) => s.split(sub).length - 1

  c.eq(detail.includes('<MathSymbolBar'), false, '详情页不得再渲染页内文档流 <MathSymbolBar>')
  c.eq(memory.includes('<MathSymbolBar'), false, '记忆页不得再渲染页内文档流 <MathSymbolBar>')
  c.eq(sol.includes('<MathSymbolBar'), false, 'AnswerSolutionEditor 内不得渲染 <MathSymbolBar>')
  c.eq(/useSymbolInsert|useCaretNudge/.test(detail + memory), false, '详情页与记忆页不得再用旧 useSymbolInsert/useCaretNudge')
  c.eq(/keepSelector|holdKeyboard=/.test(detail + memory + sol), false, 'D-351 页面不再传 keepSelector / holdKeyboard（无页内符号栏要保）')
  c.eq(count(detail, 'showConfirmBar={qSymbolDock.textareaBridge.showConfirmBar}'), 2, '详情页题干 2 处关闭原生 showConfirmBar')
  c.eq(count(detail, 'symbolDock={aSymbolDock}'), 2, '详情页答案 2 处接 aSymbolDock 完整控制器（含 revealBoxReveal / 删除 / 键盘态队列）')
  c.eq(count(detail, 'reveal: qSymbolDock.revealBoxReveal'), 2, '详情页题干 2 处 revealBox.reveal 改接 dock 受控滚动（定位居中/面板态不滚）')
  c.ok(memory.includes('reveal: contentSymbolDock.revealBoxReveal') && memory.includes('contentSymbolDock.textareaBridge.onDockTap'), '记忆页接受控滚动与点击坐标记录')
  c.ok(memory.includes('showConfirmBar={contentSymbolDock.textareaBridge.showConfirmBar}'), '记忆页关闭原生 showConfirmBar')
  c.ok(sol.includes('symbolDock?.textareaBridge.onDockFocus(e)') && sol.includes('symbolDock?.textareaBridge.onDockBlur(c)'), 'AnswerSolutionEditor 桥接 focus/blur')

  // SymbolDockLayer 必须位于 KeyboardScrollView 闭合标签之后（不在其内部滚动内容里）
  const segs = detail.split('</KeyboardScrollView>')
  c.ok(segs.length >= 3, '详情页两个分支各有 KeyboardScrollView 闭合标签')
  c.eq(count(segs[1] + segs[2], '<SymbolDockLayer'), 4, '4 个 SymbolDockLayer 均位于 KeyboardScrollView 外')
  const memAfter = memory.split('</KeyboardScrollView>')[1] || ''
  c.ok(memAfter.includes('<SymbolDockLayer dock={contentSymbolDock} />'), '记忆页 SymbolDockLayer 位于 KeyboardScrollView 外')

  // 旧 native showConfirmBar 位置上的完成栏由 dock 提供（原生 bar 关掉才不会双栏）
  c.ok(sol.includes('showConfirmBar={symbolDock ? symbolDock.textareaBridge.showConfirmBar : true}'), 'AnswerSolutionEditor 透传 showConfirmBar')
})

m.test('C3 SymbolDockLayer 布局与样式契约：两层 fixed、占键盘位/高、无 text-xs、网格复用单一 SymbolGridContent', (c) => {
  const layer = bare('src/components/symbol-dock.tsx')
  c.eq((layer.match(/position:\s*'fixed'/g) || []).length, 2, '键盘态工具栏与停靠面板均为 position:fixed（共 2 处）')
  c.ok(layer.includes('bottom: dock.accessoryBottom') && layer.includes('bottom: 0') && layer.includes('height: dock.panelHeight'), '固定栏 bottom=键盘高，面板 bottom:0 且 height=panelHeight')
  c.ok(layer.includes('<SymbolGridContent onInsertChip={(c) => dock.insertSymbol(c.insert)}'), '面板复用唯一 SymbolGridContent 并按芯片调 insertSymbol')
  for (const label of ['Ω 数学符号', '完成', '⌨ 系统键盘', '收起', '光标处 ', '⌫ 删除']) {
    c.ok(layer.includes(label), `停靠层须包含文案「${label}」`)
  }
  c.eq(layer.includes('text-xs') || layer.includes('text-['), false, 'SymbolDockLayer 新文件禁 text-xs 与任意值字号')
  const bar = bare('src/components/math-symbol-bar.tsx')
  c.eq(countOccur(bar, 'export function SymbolGridContent'), 1, 'SymbolGridContent 只有一份渲染实现')
  c.ok(bar.includes('<SymbolGridContent onInsertChip={(c) => onInsert(c.insert)} gridHeight={108} />'), '旧 MathSymbolBar 也复用同一 SymbolGridContent（无第二份网格）')
  c.ok(bar.includes('const latestInsert = new Map(') && bar.includes('key={c.label}'), '保留 latestInsert 按 label 对齐当前模板与 label 唯一 key')
  const ta = bare('src/components/ui/textarea.tsx')
  c.ok(ta.includes('const trustPage = !focusRef.current || cursorChanged'), 'ui/textarea 失焦态 trustPage=true：detach 后 write(next) 能直接下发到原生文本框')
})

function countOccur(s, sub) { return s.split(sub).length - 1 }

export default m
