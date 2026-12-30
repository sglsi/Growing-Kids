// 模块 268：D-362（思傅 2026-12-30 复测 2026.12.29.9 真机反馈；并回查 D-212~D-218 / D-289 历史结论）
//
// ① 面板态连续按十几次回车/删除/←→ 时界面「一动不动、停下几秒后一次性全刷出来」（iOS 尤甚）：
//    Taro 的数据模型把子节点嵌在父节点的 cn 数组里 —— 旧 `DockPanelEditor` 按「行 → 字符 + 光标节点」
//    渲染，一次删除/回车/←→ 都会让数组变长变短或换序，整篇文本全部节点重发。
//    模拟器实测单次 setData：删/回车/← 约 **15.8 KB**，12 次连删合计 31.9 KB。
//    修法：`buildPanelCells` 把「文本 + 光标」摊平成**定长单元格**（光标自己就是一格、空位零宽占位），
//    编辑期间数组长度与顺序恒定，只有少数格的 v/st 变化 —— 实测每次按键 360~580 B（约 1/30），
//    且槽位一律同一个 <Text>（⛔ 不许把光标格换成 <View>：换节点类型同样触发整段重发，实测 36 KB）。
// ② 切「⌨ 系统键盘」/切数学符号时页面跳到「原位下部/上部」(D-361 holdScroll 的治标修补反而加剧)：
//    回查 D-289 已验证根因：受控 ScrollView 的 scrollTop state 长期陈旧（初值 0 / 被钳制的旧值），
//    Taro 在子树替换（原生 Textarea ⇄ DockPanelEditor）或键盘收放时会重新下发这个旧值 ⇒ 原生被打回。
//    D-354 为治「手指滑动拉锯」把 onScroll 改成只写 ref，代价就是 state 永远陈旧。
//    修法：`onScroll` 仍只写 ref（零 setState、零下发），但**停顿 80ms 后**把真实位置防抖回写 state
//    （差 <0.5px 不写；程序滚动窗口 300ms 内顺延），D-361 的 holdScroll 轮询 + 双帧写回整体删除。
// ③ 安卓「上部/中部回车可见、下部还是显示到其他位置」：
//    回查 D-212~D-218：用触摸坐标/行高反算光标位置已在真机证明「越往后差别越大」，D-218 结论是
//    **光标位置不估算、不接管（⛔ 不许请回）**。D-361 的 estimateCaretLine（实测行高 + 宽度折行）
//    是同一类估算（宽度含内边距高估每行容量、半角宽度近似、height/lineCount 被 minHeight 污染），
//    整体删除，回到 D-360 唯一可信锚点：只有「变长且在末尾」才用真实盒底，中间编辑一 px 不滚。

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

/** 与 M267 同构的世界（D-362：去掉 holdScroll 桥接，改由 kb.onScroll 驱动状态同步测试） */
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
    scrollToCalls: [],
    hideCalls: 0,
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
              if (typeof op.cb === 'function') op.cb({ ...rect })
              return { ...rect }
            }
            const o = { scrollTop: 0 }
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

const m = new Module('M268', 'D-362 撤回光标行估算与 holdScroll：onScroll 防抖回写受控 scrollTop（D-289 同源）+ 面板定长单元格不再重发整段文本')

m.test('A1 源码契约（撤回）：无 estimateCaretLine / holdScroll / onLineChange 缓存；onScroll 防抖回写 state', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  c.ok(kb.includes('export const SCROLL_STATE_SYNC_MS = 80') && kb.includes('export const SCROLL_STATE_SYNC_EPS = 0.5'),
    '导出防抖回写常量（80ms / 0.5px）')
  c.ok(!/holdScroll|cancelScrollHold|KB_SCROLL_ID|SCROLL_HOLD_/.test(kb), '⛔ D-361 的 holdScroll 轮询 / 固定 id 已整体删除，不许请回')
  c.ok(kb.includes('const syncScrollState = useCallback') && kb.includes('scrollSyncTimerRef'), 'onScroll 防抖定时器与 syncScrollState 落位在本 hook')
  const onScroll = kb.slice(kb.indexOf('const onScroll = useCallback'), kb.indexOf('const cancelReveal = useCallback'))
  c.ok(onScroll.includes('scrollTopRef.current = top'), 'onScroll 仍只写 ref')
  c.ok(!onScroll.includes('setScrollTop('), '⛔ onScroll 内不直接 setState（D-354：手指滑动全程 0 次重渲染/0 次下发）')
  c.ok(onScroll.includes('setTimeout(syncScrollState, SCROLL_STATE_SYNC_MS)'), '滚动停顿 SCROLL_STATE_SYNC_MS 后才回写 state')
  c.ok(onScroll.includes('isUserScroll') && onScroll.includes('syncScrollState()'), 'D-369：按有无真实触点分流——用户滑动走 80ms 防抖，平台自动滚（回车/删除引发）当场 syncScrollState()')
  c.ok(onScroll.indexOf('if (isUserScroll)') > 0 && onScroll.lastIndexOf('syncScrollState()') > onScroll.indexOf('if (isUserScroll)'),
    'D-369：立即同步只在非用户（平台自动）分支执行，用户滑动仍不逐帧 setState（D-354 保持）')
  c.ok(kb.includes('if (remain > 0)') && kb.includes('remain + 20'), '程序滚动窗口内顺延回写（不与程序指令抢）')
  c.ok(kb.includes('Math.abs(prev - actual) < SCROLL_STATE_SYNC_EPS ? prev : actual'), '差 <0.5px 不 setState（同值不下发）')
  c.ok(!/holdScroll,|cancelScrollHold,/.test(kb), 'KeyboardAvoid 返回对象不再暴露两入口')

  const ksv = bare('src/components/ui/keyboard-scroll-view.tsx')
  c.ok(!ksv.includes('KB_SCROLL_ID') && !ksv.includes('cancelScrollHold') && !/^\s*id=/.test(ksv), 'KeyboardScrollView 不再挂固定 id / 触摸取消')
  c.ok(ksv.includes('scrollTop={commandTop}') && ksv.includes('kb.onScroll(e)') && ksv.includes('enhanced') && ksv.includes('scrollAnchoring'),
    'D-227/D-354 契约保持：commandTop 受控 + onScroll 接 kb + 增强滚动锚定')
  c.ok(ksv.includes('style={{ paddingBottom: kb.bottomPadding }}'), '底部留白仍在内容容器上')

  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(!/holdScroll|estimateCaretLine|nativeLineRef|onDockLineChange|onLineChange/.test(dock), '⛔ 符号停靠不再锁滚动位 / 不再缓存行高 / 不再接 onLineChange')
  const osStart = dock.indexOf('const openSymbols = useCallback')
  const os = dock.slice(osStart, dock.indexOf('const insertSymbol', osStart))
  c.ok(os.indexOf('reportBottomOverlay(') >= 0 && os.indexOf('reportBottomOverlay(') < os.indexOf('.detach(') && os.indexOf('.detach(') < os.indexOf('hideKeyboard'),
    'openSymbols 仍保持 占位 → detach → hideKeyboard 顺序')
  const inputStart = dock.indexOf('const onDockInputImpl = useCallback')
  const input = dock.slice(inputStart, dock.indexOf('const revealBoxReveal = useCallback', inputStart))
  c.ok(input.includes('const editEnd = curText.length - suffix') && input.includes('if (editEnd !== curText.length) return'),
    '打字防遮挡回到 D-360 末端口径：非末尾编辑一 px 不滚（D-218 结论：⛔ 不估算）')
  c.ok(input.includes('box?.bottom') && !input.includes('estimateCaretLine'), '末尾仍用真实盒底做锚点（D-360/D-363 口径不变）')
  c.ok(input.includes('void cursor') && !/cursor/.test(input.slice(input.indexOf('{')).replace(/void cursor/g, '')),
    '入参 cursor 仍不参与任何滚动判断')

  const sr = bare('src/lib/scroll-reveal.ts')
  c.ok(!/export (function|const) (estimateCaretLine|caretCharEm|CARET_LINE_HEIGHT_RATIO)/.test(sr), '⛔ scroll-reveal 不再导出光标行估算（D-215~D-218 / D-361 两次被证伪）')
  c.ok(sr.includes('export function computeTypingKeepVisibleDelta'), '越界才轻推的纯函数保留')

  const detail = read('src/pages/detail/index.tsx')
  c.ok(!detail.includes('onLineChange') && !detail.includes('onDockLineChange'), '详情页不再接 onLineChange')
  const sol = read('src/components/answer-solution-editor.tsx')
  c.ok(!sol.includes('onLineChange') && !sol.includes('onDockLineChange'), '答案编辑器不再接 onLineChange')
  const mem = read('src/pages/memory/edit.tsx')
  c.ok(!mem.includes('onLineChange') && !mem.includes('onDockLineChange'), '记忆页不再接 onLineChange')
  c.ok(!fs.existsSync(path.join(ROOT, 'src/components/dock-caret-overlay.tsx')), '旧镜像覆盖层仍不存在')
})

m.test('A2 面板自绘视图定长单元格契约（D-362 定长 + D-363 间隙缓冲）：不按行切块/不插删光标节点，槽位组件类型恒定', (c) => {
  const layoutTs = bare('src/utils/panel-text-layout.ts')
  c.ok(layoutTs.includes('export function buildPanelCells') && !layoutTs.includes('buildPanelLines') && !layoutTs.includes('panelCaretSlot'),
    '排版纯函数改为 buildPanelCells（文本 + 光标格摊平），旧的按行切块已删除')
  const layout = loadTs(layoutTs, {})
  const ed = bare('src/components/dock-panel-editor.tsx')
  c.ok(ed.includes('createPanelCellBuffer') && !ed.includes('buildPanelLines') && !ed.includes('lines.map'),
    '编辑器改用间隙缓冲格池渲染，不再按行切块/逐字符整体重排')
  const slotsBody = ed.slice(ed.indexOf('const buildSlot'), ed.indexOf('const handleCellTap'))
  c.ok(slotsBody.includes('key={`s${i}`}') && (slotsBody.match(/<Text/g) || []).length === 1 && !slotsBody.includes('<View'),
    '每个槽位都是同一个 <Text> 组件类型、key 固定为下标（换成 View 会让 Taro 重发整段 cn 数组）')
  c.ok(ed.includes('view.capacity') && !ed.includes('capacityRef'), '容量只增不减由格池维护，视图只读 view.capacity（不再自算档位）')
  c.ok(ed.includes('view.changed') && ed.includes('slotsRef'), 'D-363：只重建 view.changed 列出的槽位（元素身份缓存）')
  c.ok(layout.PANEL_PAD_CELL === '' && ed.includes('pre-wrap'), '空位格=空字符串 + 行内流 pre-wrap（零宽空格会把单词劈开）')
  const cells = layout.buildPanelCells('ab\ncd', 2)
  c.eq(cells.length, 6, '定长：4 个字符格 + 1 个换行格 + 1 个光标格 = 6')
  c.eq(cells[2].caret, true, '光标格就在锚点下标处（与字符格同构，不额外插节点）')
  c.eq(cells.filter((x) => x.caret).length, 1, '整篇只有一个光标格')
})

m.test('A3 纯函数 keepVisible 口径不变：真实盒底越界才轻推（余量 44px）', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const base = { boxTop: 100, windowHeight: 800, keyboardHeight: 300, accessoryHeight: 46 }
  // visibleEnd = 800-300-46-8 = 446；阈值 422；目标 402
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 448 }), 46, '盒底 448 越界 → 推 46 到 402')
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 422 }), 0, '恰在阈值上不滚（防抖）')
  c.eq(sr.computeTypingKeepVisibleDelta({ ...base, caretY: 300 }), 0, '可见区中部不滚')
})

m.test('B1 用户手指滑动的防抖回写：有触点时 onScroll 不立刻 setState，停顿 80ms 后写真实位置；连发只写一次；差 <0.5px 不写', (c) => {
  const w = createWorld('ios', { top: 100, bottom: 470, height: 360, width: 320 })
  try {
    c.eq(w.get().kb.scrollTop, 0, '前置：受控初值 0')
    w.get().kb.markUserTouch() // D-369：防抖回写只留给「有真实触点的用户滑动」
    w.get().kb.onScroll({ detail: { scrollTop: 300 } })
    c.eq(w.get().kb.scrollTop, 0, '调用当下不 setState（D-354：手指滑动 0 重渲染/0 下发）')
    w.advance(79)
    c.eq(w.get().kb.scrollTop, 0, '79ms 未到不回写')
    w.advance(1)
    c.eq(w.get().kb.scrollTop, 300, '停顿 80ms 后把真实位置回写 state')

    w.get().kb.onScroll({ detail: { scrollTop: 120 } })
    w.advance(40)
    w.get().kb.onScroll({ detail: { scrollTop: 180 } })
    w.advance(79)
    c.eq(w.get().kb.scrollTop, 300, '连续滚动期间不写（定时器被重置）')
    w.advance(1)
    c.eq(w.get().kb.scrollTop, 180, '只在停顿后写最后一次真实位置')

    w.get().kb.onScroll({ detail: { scrollTop: 180.2 } })
    w.advance(80)
    c.eq(w.get().kb.scrollTop, 180, '差 0.2px < 0.5 不回写（避免同值反复 setState）')
  } finally {
    w.cleanup()
  }
})

m.test('B1b D-369 平台自动滚动（无触点）当场回写受控 scrollTop：回车/删除引发的原生自动滚不再等 80ms，避免重放旧 scroll-top 把视口拽回', (c) => {
  const w = createWorld('ios', { top: 100, bottom: 470, height: 360, width: 320 })
  try {
    c.eq(w.get().kb.scrollTop, 0, '前置：受控初值 0')
    w.get().kb.onScroll({ detail: { scrollTop: 300 } }) // 无 markUserTouch ⇒ 平台/原生自动滚
    c.eq(w.get().kb.scrollTop, 300, '无触点（平台自动滚）当场把真实位置写回受控 state（旧口径要等 80ms）')
    w.get().kb.onScroll({ detail: { scrollTop: 320 } })
    c.eq(w.get().kb.scrollTop, 320, '连发平台滚各自立即同步（滞后窗口 0）')
    // 平台自动滚后 80ms 不再重复写/抖动
    w.advance(100)
    c.eq(w.get().kb.scrollTop, 320, '80ms 定时器未再挂起（立即路径不留悬空防抖）')
    // 程序滚动窗口内平台回声仍顺延，不被立即路径抢写
    w.get().kb.scrollTo(600)
    c.eq(w.get().kb.scrollTop, 600, '程序滚到 600')
    w.get().kb.onScroll({ detail: { scrollTop: 50 } }) // 程序窗口内的回声（无触点 ⇒ 立即路径进 syncScrollState 的顺延分支）
    c.eq(w.get().kb.scrollTop, 600, '程序窗口内不顺延覆盖目标值')
    w.advance(400)
    c.eq(w.get().kb.scrollTop, 50, '窗口结束后按真实（可能被钳制的）位置对齐')
  } finally {
    w.cleanup()
  }
})

m.test('B2 程序滚动窗口顺延：scrollTo/scrollBy 后 300ms 内不回写，窗口结束按真实（可能被钳制的）位置对齐', (c) => {
  const w = createWorld('ios', { top: 100, bottom: 470, height: 360, width: 320 })
  try {
    w.get().kb.scrollTo(500)
    c.eq(w.get().kb.scrollTop, 500, '程序滚到 500（受控值立刻更新）')
    w.get().kb.onScroll({ detail: { scrollTop: 50 } }) // 原生把 500 钳制到 50 的回声
    w.advance(80)
    c.eq(w.get().kb.scrollTop, 500, '窗口内不回写（不与程序指令抢）')
    w.advance(240)
    c.eq(w.get().kb.scrollTop, 50, '窗口结束后把被钳制的真实位置回写 state')
  } finally {
    w.cleanup()
  }
})

m.test('B3 面板 ⇄ 系统键盘切换不再发任何滚动指令、受控值保持不动（② 切键盘回原位下部/切面板回原位上部）', (c) => {
  const w = createWorld('ios', { top: 100, bottom: 470, height: 360, width: 320 })
  try {
    w.get().kb.scrollTo(300)
    w.get().kb.onScroll({ detail: { scrollTop: 300 } })
    w.advance(100)
    c.eq(w.get().kb.scrollTop, 300, '前置：用户在 300')
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 320 } })
    w.get().kb.reportKeyboardHeight(320)
    w.emitKeyboard(320)
    w.get().q.openSymbols()
    c.eq(w.get().kb.scrollTop, 300, '开面板：受控 scrollTop 仍是真实位置 300')
    c.eq(w.state().scrollByCalls.length, 0, '开面板不产生程序滚动指令')
    w.get().q.insertSymbol('√')
    w.get().q.backToKeyboard()
    c.eq(w.get().kb.scrollTop, 300, '切回系统键盘：受控 scrollTop 仍是 300（D-361 的 holdScroll 写回已删除）')
    c.eq(w.state().scrollByCalls.length, 0, '切回也不产生程序滚动指令')
    w.advance(900)
    c.eq(w.get().kb.scrollTop, 300, '整个切换窗口内受控值稳定（不再 299/300 双帧抖动）')
    c.eq(w.get().q.open, false, '切回键盘后面板关闭')
  } finally {
    w.cleanup()
  }
})

m.test('B4 安卓打字防遮挡（D-360 口径保持）：末尾增长按真实盒底轻推；中段插入一律不滚（⛔ 不再估算光标行）', (c) => {
  const w = createWorld('android', { top: 100, bottom: 760, height: 660, width: 320 })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().kb.reportKeyboardHeight(300)
    w.emitKeyboard(300)
    w.get().q.revealBoxReveal('#ta-measure', { keyboardHeight: 300 })
    w.advance(400)
    c.eq(w.state().scrollByCalls.length, 0, '前置：focus 无触点不盲滚')

    w.state().text += 'Z'
    w.get().q.textareaBridge.onDockInput(w.state().text.length, w.state().text)
    w.advance(20)
    c.eq(w.state().scrollByCalls.length, 1, '末尾增长触发一次轻推')
    c.eq(w.state().scrollByCalls[0], 358, '末尾增长按真实盒底 760 推到 402（visibleEnd=446）')

    w.advance(300)
    const t = w.state().text
    w.state().text = t.slice(0, 5) + 'Q' + t.slice(5)
    w.get().q.textareaBridge.onDockInput(6, w.state().text)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 1, '短文本中段插入不滚')

    // 长文本中下部插入（D-361 曾用行高+宽度反算光标行并滚动）——现在一律不滚
    w.advance(300)
    const line = '一二三四五六七八九十'.repeat(2)
    const long = Array.from({ length: 20 }, () => line).join('\n') + '\n'
    w.state().text = long + 'x'
    w.get().q.textareaBridge.onDockInput(0, w.state().text)
    w.advance(60)
    w.state().scrollByCalls.length = 0
    const mid = Math.floor(long.length * 0.8)
    const next = long.slice(0, mid) + 'Y' + long.slice(mid) + 'x'
    w.state().text = next
    w.get().q.textareaBridge.onDockInput(mid + 1, next)
    w.advance(60)
    c.eq(w.state().scrollByCalls.length, 0, '长文本中下部插入不滚（中间编辑无任何可信锚点 ⇒ 一 px 不猜）')
  } finally {
    w.cleanup()
  }
})

export default m
