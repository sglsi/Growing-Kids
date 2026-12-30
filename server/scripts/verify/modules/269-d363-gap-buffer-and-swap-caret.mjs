// 模块 269：D-363（思傅 2026-12-30 复测 2026.12.29.11 真机反馈三症状）
//
// 症状 A（iOS 面板态连删/回车卡顿）：
//   D-362 只固定了「节点数量」，内容仍是逐字符平移 —— 光标在第 k 格删一格，其后每格文字都要前移一格，
//   实测中段连删平均 **192 格/次** setData。修法：`createPanelCellBuffer`（间隙缓冲）把编辑就地化在
//   光标两侧的空位里（删除只挖空前一格、输入只填旁侧空位、←→ 只交换色条与相邻格），
//   `DockPanelEditor` 再按 `view.changed` 只重建这几格的 React 元素（元素身份缓存 ⇒ Taro 不必逐格 diff）。
// 症状 B（「⌨ 系统键盘」⇄「数学符号」切换后不在光标原位附近：切键盘落到光标下部、切符号落到光标上部）：
//   根因是面板自绘视图与原生 textarea 的排版高度不完全一致，切换瞬间内容整体位移。
//   修法：切换后各做**一次**基于实测矩形的光标带校正（面板态 +180ms 实测光标格；键盘态把切换前实测的
//   「光标相对框上沿偏移」平移到新框位置，+640ms 校正）。口径用 `computeSwitchCaretDelta`：
//   光标在可见带内（哪怕正好贴文本框首行）⇒ 一 px 不动，只有真被挡住/被推出上沿才归位。
// 症状 C（安卓文本框下部回车后跳到框上部其他位置）：
//   安卓换行时微信容器会**自己**滚动，旧口径把任何非程序窗口的 `onScroll` 记成「用户滚动」
//   ⇒ 400ms 内屏蔽掉我们随后的校正滚动 ⇒ 跳位后谁也救不回来。
//   修法：`useKeyboardAvoid` 只把「有真实手指触点」的滚动归作用户滚动（`markUserTouch` 由
//   `KeyboardScrollView` 的 touchstart/touchmove 自动接）；打字防遮挡补「第二拍」，
//   且只在指令之后真实位置又被挪动过时才重量一次。
//
// ⛔ 本轮仍守 D-212~D-218 / D-362 红线：不估算光标行（`estimateCaretLine` 已删）、不 `holdScroll` 锁位、
//    不把光标格换成 `<View>`、不用零宽空格当空位格（它是软断行机会，会把单词劈开）。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const ZWSP = String.fromCharCode(0x200b)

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

/** 与 M267/M268 同构的假 React（顺序槽位 + 依赖比较 + 定时器世界），本轮要真跑 hook 与格池 */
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

/**
 * 本轮世界（与 M268 同构，三点加强）：
 *  ① 矩形**按选择器**给：切换态校正要分别实测「光标格」与「文本框」，旧世界两种查询返回同一矩形；
 *  ② 桥接 D-363 新增的 `markUserTouch` / `getUserTouchAt` / `getScrollTop`，可分别模拟
 *     「平台自己滚」与「手指滚」，从而钉住触摸归因；
 *  ③ 留出原始 `kb` / `q`（代理只读，写 ref 需要原始对象：模拟编辑器 effect 交回光标格选择器）。
 */
function createWorld(rects) {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: '0123456789abcdefghij',
    dirty: 0,
    nativePos: 0,
    scrollByCalls: [],
    scrollByTops: [],
    scrollToCalls: [],
    hideCalls: 0,
    kb: null,
    q: null,
  }

  const rectOf = (sel) => {
    const hit = Object.keys(rects).filter((k) => sel && (sel === k || sel.indexOf(k) >= 0))[0]
    if (!hit) return {} // D-368：未挂载/未命中的选择器与真实 SelectorQuery 一致回 null→空对象，不伪造 top=100 的矩形
    const base = rects[hit]
    // D-365：视口矩形随「原生真实滚动位 nativePos」平移（不随 JS 乐观 scrollTopRef 变），多拍闭环复核据此得 dy=0
    const st = state.nativePos
    return { ...base, top: base.top - st, bottom: base.bottom - st }
  }

  const taroMock = {
    hideKeyboard: () => { state.hideCalls += 1 },
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: 800 }),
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
              const r = rectOf(op.sel)
              if (typeof op.cb === 'function') op.cb({ ...r })
              return { ...r }
            }
            const o = { scrollTop: state.kb ? state.kb.getScrollTop() : 0 }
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
          // 模拟原生收到受控 scroll-top 后 24ms 内完成滚动并回报 onScroll（真实回声，不是乐观值）
          setTimeout(() => {
            state.nativePos = top
            kb.onScroll({ detail: { scrollTop: top } })
            rt.flush()
          }, 24)
        },
        scrollBy: (dy) => {
          const before = kb.getScrollTop()
          state.scrollByCalls.push(dy)
          kb.scrollBy(dy)
          const after = kb.getScrollTop()
          if (after !== before) {
            // 模拟原生执行程序滚动后回报 onScroll（视口矩形随 nativePos 上移）
            state.nativePos += after - before
            kb.onScroll({ detail: { scrollTop: state.nativePos } })
          }
          state.scrollByTops.push({ before, after, dy })
        },
      }
      const q = dockMod.useSymbolDock({
        caret: qCaret,
        read: () => state.text,
        write: (next) => { state.text = next },
        onDirty: () => { state.dirty += 1 },
        kb: kbBridge,
      })
      state.kb = kb
      state.q = q
      return { kb, q, qCaret, kbBridge }
    }
  })

  return {
    get: rt.get,
    advance: rt.advance,
    cleanup: rt.cleanup,
    state: () => state,
    raw: () => ({ kb: state.kb, q: state.q }),
    top: () => state.kb.getScrollTop(),
    resetCalls: () => { state.scrollByCalls.length = 0; state.scrollByTops.length = 0; state.scrollToCalls.length = 0 },
    /** 光标格选择器交回 dock（真实链路由 DockPanelEditor 的 effect 写；这里等价注入） */
    setPanelCaret: (sel) => { state.q.panelCaretSelectorRef.current = sel },
    /** D-365：面板根壳选择器交回 dock（DockPanelEditor boxSelectorRef 效果） */
    setPanelBox: (sel) => { state.q.panelBoxSelectorRef.current = sel },
    /** 「平台自己滚了一段」（无触点）：⛔ 不得被归作用户滚动 */
    platformScroll: (top) => { state.nativePos = top; state.kb.onScroll({ detail: { scrollTop: top } }); rt.flush() },
    /** 「手指滑了一段」（有触点）：应当归作用户滚动 */
    fingerScroll: (top) => { state.nativePos = top; state.kb.markUserTouch(); state.kb.onScroll({ detail: { scrollTop: top } }); rt.flush() },
    emitKeyboard: (h) => { kbListeners.forEach((cb) => cb({ height: h })); rt.flush() },
  }
}

const m = new Module('M269', 'D-363 间隙缓冲格池 + 元素身份缓存（iOS 连删卡顿）/ 切换态实测光标校正（切键盘、切符号跳位）/ 触摸归因 + 打字第二拍（安卓下部回车跳框上）')

/* ==========================================================================================
 * A 组：间隙缓冲格池的行为不变量（真跑纯函数）
 * ======================================================================================== */

const BASE_TEXT = '已知 f(x)=x^2-2x+3，求 f(x) 在 [0,4] 上的最大值与最小值，并写出取最值时的 x。'

m.test('A1 格池不变量：渲染序列 = buildPanelCells、空位不夹在正文中、光标格唯一且 li===pos、点字下标可还原原文', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const buf = layout.createPanelCellBuffer()
  const PAD = layout.PANEL_PAD_CELL
  const GLYPH = layout.PANEL_CARET_GLYPH
  const check = (label, text, pos) => {
    const v = buf.sync(text, pos)
    const ref = layout.buildPanelCells(text, pos)
    // ① 跳过空位格后的内容序列必须与整体重排口径逐格相同
    const got = []
    for (let i = 0; i < v.capacity; i += 1) {
      if (i === v.caret) { got.push(GLYPH); continue }
      if (v.ch[i] !== PAD) got.push(v.ch[i])
    }
    c.eq(got.join('\u0001'), ref.map((x) => x.ch).join('\u0001'), `${label}：内容序列与 buildPanelCells 一致`)
    // ② 空位格的语义：零宽 + 不参与点字映射，且「正文之间的空位段」≤ 2（光标左右各一段）
    //    —— 就地插入会让空位岛与光标之间隔上新插入的字符，这是设计内的；出现第三段才说明格池被打碎
    for (let i = 0; i < v.capacity; i += 1) {
      if (i !== v.caret && v.ch[i] === PAD) {
        c.eq(v.li[i], -1, `${label}：空位格 li = -1（不给 id、不参与点字映射）`)
        c.eq(v.ln[i], -1, `${label}：空位格 ln = -1`)
      }
    }
    let islands = 0
    let inPadRun = false
    let seenContent = false
    for (let i = 0; i < v.capacity; i += 1) {
      if (i === v.caret) continue
      const isPad = v.ch[i] === PAD
      if (!isPad) {
        if (inPadRun && seenContent) islands += 1
        inPadRun = false
        seenContent = true
        continue
      }
      if (seenContent) inPadRun = true
    }
    c.ok(islands <= 2, `${label}：正文之间的空位段 ${islands} 段 ≤ 2`)
    c.ok(v.capacity > ref.length, `${label}：格池容量 > 实际格数（多出的就是就地编辑余量）`)

    // ③ 光标格唯一、就在锚点处
    c.eq(v.ch.filter((x, i) => i !== v.caret && x === GLYPH).length, 0, `${label}：除光标格外无第二格竖线字形`)
    c.eq(v.ch[v.caret], GLYPH, `${label}：caret 下标指向竖线格`)
    c.eq(v.li[v.caret], v.pos, `${label}：光标格 li === 当前锚点（点字与切换校正都靠它）`)
    // ④ 每个映射格的原文下标能还原该格内容（点字定位的前提）
    for (let i = 0; i < v.capacity; i += 1) {
      if (i === v.caret || v.li[i] < 0) continue
      const slice = text.slice(v.li[i], v.ln[i])
      const want = /[\r\n]/.test(slice) ? '\n' : slice === ' ' ? '\u00A0' : slice === '\t' ? '\u00A0\u00A0\u00A0\u00A0' : slice
      c.eq(v.ch[i], want, `${label}：槽位 ${i} 的 li/ln 与内容对得上`)
    }
    // ⑤ 光标左侧内容格数 = 整体重排口径下的左侧格数（←→/插入/删除快路径的账本）
    let left = 0
    for (let i = 0; i < v.caret; i += 1) if (v.ch[i] !== PAD) left += 1
    let refLeft = 0
    for (const cell of ref) { if (cell.caret) break; refLeft += 1 }
    c.eq(left, refLeft, `${label}：光标左侧内容格数与整体重排一致`)
    return v
  }

  const mid = Math.floor(BASE_TEXT.length / 2)
  const v0 = check('初始', BASE_TEXT, mid)
  c.ok(v0.capacity % layout.CELL_CAPACITY_STEP === 0, '容量按档位（64）取整，编辑期间恒定')

  let text = BASE_TEXT
  let pos = mid
  for (let n = 0; n < 3; n += 1) {
    text = text.slice(0, pos - 1) + text.slice(pos)
    pos -= 1
    const v = check(`连删 ${n + 1}`, text, pos)
    c.eq(v.rebuilt, false, `连删 ${n + 1}：走就地挖空快路径（不整体重排）`)
    c.ok(v.changed.length <= 2, `连删 ${n + 1}：每次按键最多改 2 格（D-362 旧实现实测 192 格/次）`)
  }
  for (let n = 0; n < 3; n += 1) {
    text = text.slice(0, pos) + '8' + text.slice(pos)
    pos += 1
    const v = check(`连输 ${n + 1}`, text, pos)
    c.eq(v.rebuilt, false, `连输 ${n + 1}：就地填空位`)
    c.ok(v.changed.length <= 2, `连输 ${n + 1}：每次按键最多改 2 格`)
  }
  text = text.slice(0, pos) + '\n' + text.slice(pos)
  pos += 1
  const vn = check('回车', text, pos)
  c.eq(vn.rebuilt, false, '回车：换行格就地插入（⛔ 不按行切块 ⇒ 不会重排整段）')
  const vr = check('右移', text, pos + 1)
  c.eq(vr.rebuilt, false, '右移一格：只交换色条与相邻格')
  c.ok(vr.changed.length <= 2, '右移一格 ≤ 2 格变更')
  const vl = check('左移两格', text, pos - 1)
  c.ok(vl.changed.length <= 3, `左移两格 ≤ 3 格变更（实际 ${vl.changed.length}）`)
  check('代理对内部锚点', '前面\u{1F600}后面', 4)
  check('CRLF 内部锚点', '第一行\r\n第二行', 5)
  const pasted = text + 'Z'.repeat(200)
  const pv = check('粘贴 200 字', pasted, pasted.length)
  c.eq(pv.rebuilt, true, '粘贴超出空位预算 ⇒ 整体重排（正确性优先，代价一次）')
  c.ok(pv.capacity >= pasted.length, '重排后容量按新长度扩容（只增不减）')
  const again = buf.sync(pasted, pasted.length)
  c.ok(again === pv, '同文本同锚点重复 sync 返回同一对象（渲染期幂等 ⇒ 零额外 setData）')
})

m.test('A2 变更预算（iOS 卡顿的量尺）：中段连删 20 次平均 ≤ 2 格、零重排；末尾连回车 20 次 ≤ 1 次重排', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const run = (seed, ops) => {
    const buf = layout.createPanelCellBuffer()
    let text = seed
    let pos = ops.start(text)
    buf.sync(text, pos)
    let cells = 0
    let rebuilds = 0
    for (let n = 0; n < 20; n += 1) {
      const r = ops.step(text, pos)
      text = r.text
      pos = r.pos
      const v = buf.sync(text, pos)
      cells += v.changed.length
      if (v.rebuilt) rebuilds += 1
    }
    return { avg: cells / 20, rebuilds }
  }
  const del = run(BASE_TEXT.repeat(2), {
    start: (t) => Math.floor(t.length * 0.6),
    step: (t, p) => ({ text: t.slice(0, p - 1) + t.slice(p), pos: p - 1 }),
  })
  c.ok(del.avg <= 2, `中段连删 20 次平均变更 ${del.avg.toFixed(2)} 格 ≤ 2（D-362 旧实现实测 192 格/次）`)
  c.eq(del.rebuilds, 0, '中段连删全程零整体重排（光标两侧空位够用）')
  const enter = run(BASE_TEXT, {
    start: (t) => t.length,
    step: (t, p) => ({ text: t.slice(0, p) + '\n' + t.slice(p), pos: p + 1 }),
  })
  c.ok(enter.avg <= 2.2, `末尾连续回车 20 次平均变更 ${enter.avg.toFixed(2)} 格 ≤ 2.2`)
  c.ok(enter.rebuilds <= 1, `末尾连续回车 20 次整体重排 ${enter.rebuilds} 次 ≤ 1（空位耗尽才补一档）`)
})

/* ==========================================================================================
 * B 组：切换态口径（纯函数真值表）——「在带内一 px 不动」是本轮不新增跳位的关键
 * ======================================================================================== */

m.test('B1 computeSwitchCaretDelta 真值表：带内（含贴文本框首行）= 0；被遮挡才归位；拿不到遮挡高不盲滚', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  c.ok(typeof sr.computeSwitchCaretDelta === 'function', '必须导出切换态专用口径（⛔ 不许复用打字口径）')
  const base = { windowHeight: 800, occupiedHeight: 300, topSafe: 0, windowShrunk: false }
  const visibleEnd = 800 - 300 - 8 // = 492
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: 300 }), 0, '光标在可见带正中 ⇒ 一 px 不动')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: visibleEnd - 12 }), 0, '光标正好压在下阈值 ⇒ 不动（真越界才动）')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: 4 }), 0, '光标贴可见区上沿 ⇒ 不动（打字口径会白滚，切换态不许）')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: 2 }), Math.round(2 - 44), '光标被推出屏幕上沿 ⇒ 负增量推回带内')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: visibleEnd - 6 }), Math.round(visibleEnd - 6 - (visibleEnd - 44)), '光标被底部遮挡压住 ⇒ 正增量推回遮挡上方 44px')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: 700, occupiedHeight: 0 }), 0, '遮挡高为 0（键盘/面板没量到）⇒ 绝不滚')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: 600, occupiedHeight: 780 }), 0, '可见带 < 48px ⇒ 不滚（滚了也看不见）')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: 700, windowShrunk: true }), 0, 'windowHeight 已被键盘压缩 ⇒ 不再二次扣减遮挡高')
  c.eq(sr.computeSwitchCaretDelta({ ...base, caretY: NaN }), 0, '坐标非有限值 ⇒ 不滚')
  const typing = sr.computeTypingKeepVisibleDelta({ caretY: 4, boxTop: 0, windowHeight: 800, keyboardHeight: 300, accessoryHeight: 0, windowShrunk: false })
  c.ok(typing !== 0, `打字口径对贴首行光标会推 ${typing}px ⇒ 切换态必须另开口径才不会白滚（本模块存在的理由）`)
})

/* ==========================================================================================
 * C 组：触摸归因（真跑 useKeyboardAvoid）—— 症状 C 的根因锁
 * ======================================================================================== */

m.test('C1 无触点的 onScroll 不算用户滚动（平台自动滚后校正仍生效）；有触点才让路 400ms', (c) => {
  const w = createWorld({})
  try {
    w.emitKeyboard(300)
    w.platformScroll(300)
    c.eq(w.top(), 300, '前置：平台把真实位置滚到 300')
    w.get().kb.scrollBy(60)
    c.eq(w.top(), 360, '⛔ 旧 bug：换行引起的自动滚动被记成「用户滚动」⇒ 后续校正被吞 400ms；现在必须落地')
    w.advance(400) // 程序滚动窗口（300ms）过期，之后的滚动才可能被判成用户滚动
    w.fingerScroll(500)
    w.get().kb.scrollBy(50)
    c.eq(w.top(), 500, '手指刚滑过 ⇒ 本次 scrollBy 让路（不跟用户抢滚动，D-354 口径保持）')
    w.advance(500)
    w.get().kb.scrollBy(50)
    c.eq(w.top(), 550, '惯性窗口（400ms）过后校正滚动恢复可用')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * D 组：切换态校正（真跑 dock + 按选择器实测矩形）—— 症状 B
 * ======================================================================================== */

const BOX = '#d363-box'
const CARET_CELL = '#dke363-9'
const BOX_RECT = { top: 120, bottom: 520, height: 400, width: 320 }
const WIN_H = 800
const ACCESSORY = 46

function rectsWith(caretTop, boxRect) {
  return {
    [BOX]: boxRect || BOX_RECT,
    [CARET_CELL]: { top: caretTop, bottom: caretTop + 24, height: 24, width: 12 },
  }
}

/** 与 scroll-reveal 同一口径把期望值算出来（⛔ 不在门禁里硬编码像素） */
function expectSwitch(caretY, winH, occupied, shrunk) {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  return sr.computeSwitchCaretDelta({ caretY, windowHeight: winH, occupiedHeight: occupied, topSafe: 0, windowShrunk: !!shrunk })
}

m.test('D1 切到符号面板：光标在可见带内 ⇒ 一 px 不动（切符号不再被顶到光标上部）', (c) => {
  const w = createWorld(rectsWith(300))
  try {
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.resetCalls()
    w.get().q.openSymbols()
    w.setPanelCaret(CARET_CELL)
    w.advance(600)
    const panelH = w.state().q.panelHeight
    c.ok(panelH > 0, '面板高度已量到（校正分母）')
    const dy = expectSwitch(300, WIN_H, panelH, false)
    c.eq(dy, 0, '前置：光标格 top=300 落在面板上方可见带内')
    c.eq(w.state().scrollByCalls.length, 0, '带内 ⇒ 切换校正一 px 都不动')
  } finally {
    w.cleanup()
  }
})

m.test('D2 切到符号面板时光标被面板盖住 ⇒ 只按实测格位置校正一次（增量与 switch 口径逐 px 一致）', (c) => {
  const w = createWorld(rectsWith(700))
  try {
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.resetCalls()
    w.get().q.openSymbols()
    w.setPanelCaret(CARET_CELL)
    w.advance(600)
    const panelH = w.state().q.panelHeight
    const dy = expectSwitch(700, WIN_H, panelH, false)
    c.ok(dy > 0, `前置：光标格 top=700 被面板（高 ${panelH}）挡住 ⇒ 期望推 ${dy}px`)
    c.eq(w.state().scrollByCalls.length, 1, '只校正一次')
    c.eq(w.state().scrollByCalls[0], dy, '增量 = 把光标行推到面板上方 44px（不是把整块顶到键盘上沿）')
    c.eq(w.state().scrollByTops[0].after, w.state().scrollByTops[0].before + dy, '校正真的改变了滚动位置（未被归因成用户滚动而吞掉）')
  } finally {
    w.cleanup()
  }
})

m.test('D3 切换后用户自己滑了屏 ⇒ 放弃校正（⛔ 迟到拽页面）', (c) => {
  const w = createWorld(rectsWith(700))
  try {
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.resetCalls()
    w.get().q.openSymbols()
    w.setPanelCaret(CARET_CELL)
    w.advance(100)
    w.get().kb.markUserTouch() // 校正还没跑，用户自己上手滑了
    w.advance(600)
    c.eq(w.state().scrollByCalls.length, 0, '手指已接管 ⇒ 放弃校正（⛔ 迟到拽页面）')
  } finally {
    w.cleanup()
  }
})

m.test('D4 切回系统键盘：用切换前实测的「光标相对框上沿偏移」平移定位，键盘弹稳后校正一次', (c) => {
  const w = createWorld(rectsWith(700))
  try {
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.get().q.openSymbols()
    w.setPanelCaret(CARET_CELL)
    w.setPanelBox(BOX)
    w.advance(600)
    w.resetCalls()
    w.emitKeyboard(300)
    w.get().q.backToKeyboard()
    // 平台回焦后把文本框放回原生位置附近（nativePos 归 0 ⇒ box.top=120）；随后校正把 caretY 推进可见带后停写
    w.platformScroll(0)
    w.advance(1500)
    const offset = Math.max(0, 700 - BOX_RECT.top) // 切换前实测：光标格相对框上沿
    const caretY = BOX_RECT.top + Math.min(offset, Math.max(0, BOX_RECT.height - 20))
    const dy = expectSwitch(caretY, WIN_H, 300 + ACCESSORY, false)
    c.eq(w.state().scrollByCalls.length, dy === 0 ? 0 : 1, `切回键盘后按实测偏移 ${offset} 校正（caretY=${caretY} ⇒ ${dy}px）`)
    if (dy !== 0) c.eq(w.state().scrollByCalls[0], dy, '键盘态校正增量与 switch 口径逐 px 一致（含 DOCK_ACCESSORY_HEIGHT=46）')
  } finally {
    w.cleanup()
  }
})

m.test('D5 拿不到锚点就不滚：键盘高始终为 0 ⇒ 重试后放弃；未交回光标格选择器 ⇒ 切换全程零滚动指令', (c) => {
  const w = createWorld(rectsWith(700))
  try {
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.get().q.openSymbols()
    w.setPanelCaret(CARET_CELL)
    w.advance(600)
    w.resetCalls()
    w.get().q.backToKeyboard()
    w.advance(4000)
    c.eq(w.state().scrollByCalls.length, 0, '键盘高始终为 0 ⇒ 宁可不滚也不盲滚（重试一拍后放弃）')
  } finally {
    w.cleanup()
  }
  const w2 = createWorld(rectsWith(700))
  try {
    w2.get().q.revealBoxReveal(BOX)
    w2.advance(1500)
    w2.resetCalls()
    w2.emitKeyboard(300)
    w2.get().q.openSymbols()
    w2.advance(600)
    w2.get().q.backToKeyboard()
    w2.advance(4000)
    c.eq(w2.state().scrollByCalls.length, 0, '编辑器没交回光标格 ⇒ 无实测锚点 ⇒ 切换全程 0 次滚动指令（M268 B3 同锁）')
  } finally {
    w2.cleanup()
  }
})

m.test('D6 关闭面板 / 结束编辑即撤销待执行的校正（旧定时器不许迟到拽页面）', (c) => {
  const w = createWorld(rectsWith(700))
  try {
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.resetCalls()
    w.get().q.openSymbols()
    w.setPanelCaret(CARET_CELL)
    w.get().q.closePanel()
    w.advance(4000)
    c.eq(w.state().scrollByCalls.length, 0, 'closePanel 撤销面板态校正定时器')
  } finally {
    w.cleanup()
  }
  const w2 = createWorld(rectsWith(700))
  try {
    w2.get().q.revealBoxReveal(BOX)
    w2.advance(1500)
    w2.get().q.openSymbols()
    w2.setPanelCaret(CARET_CELL)
    w2.advance(600)
    w2.resetCalls()
    w2.emitKeyboard(300)
    w2.get().q.backToKeyboard()
    w2.get().q.finishKeyboard()
    w2.advance(4000)
    c.eq(w2.state().scrollByCalls.length, 0, 'finishKeyboard 撤销键盘态校正定时器')
  } finally {
    w2.cleanup()
  }
})

/* ==========================================================================================
 * E 组：打字防遮挡第二拍（症状 C 的正向锁）
 * ======================================================================================== */

m.test('E1 D-367 回车单一所有者：不按盒底推、不事后拉回 baseTop（平台滚到何处 JS 都不反向回拽）；手指滑屏同样 0 写入', (c) => {
  const w = createWorld({ [BOX]: { top: 120, bottom: 700, height: 580, width: 320 } })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.emitKeyboard(300)
    w.get().kb.scrollTo(400)
    w.platformScroll(400)
    w.advance(500)
    w.resetCalls()

    // ① 末尾回车、平台没动视口：零 scrollBy、零 scrollTo（不再按盒底 700 推，也不重复写回）
    const t0 = w.state().text
    const withNl = t0 + '\n'
    w.state().text = withNl
    w.get().q.textareaBridge.onDockInput(withNl.length, withNl)
    w.advance(900)
    c.eq(w.state().scrollByCalls.length, 0, 'D-364：末尾回车不再按外框盒底发 scrollBy（外框含内边距/提示行）')
    c.eq(w.state().scrollToCalls.length, 0, '平台未把视口挪走（偏离 <48px）⇒ 一 px 不写')

    // ② D-367：中段回车后平台原生自动滚屏（无论 20px 还是 260px 大位移），JS 零反向拉回、零盒底轻推
    w.get().kb.scrollTo(420)
    w.platformScroll(420)
    w.advance(400)
    w.resetCalls()
    const baseTop = w.top()
    c.eq(baseTop, 420, '前置：回车前真实位置 420')
    const src1 = w.state().text
    const midPos = 6
    const midEnter = src1.slice(0, midPos) + '\n' + src1.slice(midPos)
    w.state.text = midEnter
    w.get().q.textareaBridge.onDockInput(midPos + 1, midEnter)
    w.advance(40)
    w.platformScroll(baseTop - 260) // 平台自动滚到它的 cursorSpacing 安全位置
    w.advance(1200) // 覆盖旧守卫全部拍点（120~840ms）与更晚窗口
    c.eq(w.top(), baseTop - 260, '平台放到安全位置后保持在那里，JS 不再拉回 baseTop（消除先跳再拉回双跳）')
    c.eq(w.state().scrollToCalls.length, 0, '回车链路全程 0 次 scrollTo 回拽')
    c.eq(w.state().scrollByCalls.length, 0, '回车链路全程 0 次 scrollBy 盒底强推')

    // ③ 平台只微动 20px（旧守卫 <48px 死区不拉）与大拽（旧守卫拉回）在新契约下行为一致：一律 0 写入
    w.resetCalls()
    const src2 = w.state().text
    w.state.text = src2 + '\n'
    w.get().q.textareaBridge.onDockInput(w.state.text.length, w.state.text)
    w.advance(20)
    w.platformScroll(baseTop - 240) // 模拟原生托底到安全位
    w.advance(1000)
    c.eq(w.top(), baseTop - 240, '小幅原生贴合位置同样不被 JS 改动（与偏移大小无关，行为确定）')
    c.eq(w.state().scrollToCalls.length, 0, '小偏移场景同样 0 次 scrollTo')

    // ④ 回车后用户手指滑屏：JS 零程序写入
    w.resetCalls()
    const t2 = w.state().text
    const withNl3 = t2 + '\n'
    w.state.text = withNl3
    w.get().q.textareaBridge.onDockInput(withNl3.length, withNl3)
    w.advance(50)
    w.fingerScroll(260)
    w.advance(900)
    c.eq(w.top(), 260, '回车后用户手指滑屏 ⇒ 位置保持 260')
    c.eq(w.state().scrollToCalls.length, 0, '手指接管后 0 次程序滚动')
  } finally {
    w.cleanup()
  }
})

m.test('E2 中段插入仍一 px 不滚（⛔ 不估算光标行：D-218/D-362 结论在 D-363 之后仍成立）', (c) => {
  const w = createWorld({ [BOX]: { top: 120, bottom: 700, height: 580, width: 320 } })
  try {
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().q.revealBoxReveal(BOX)
    w.advance(1500)
    w.emitKeyboard(300)
    w.resetCalls()
    // 先把基线建立成「长题干」（一次末尾粘贴，允许它自己推一次）
    const long = BASE_TEXT.repeat(3)
    w.state().text = long
    w.get().q.textareaBridge.onDockInput(long.length, long)
    w.advance(1500)
    w.resetCalls()
    const mid = Math.floor(long.length * 0.7)
    const next = long.slice(0, mid) + 'Y' + long.slice(mid)
    w.state().text = next
    w.get().q.textareaBridge.onDockInput(mid + 1, next)
    w.advance(3000)
    c.eq(w.state().scrollByCalls.length, 0, '非末尾编辑没有任何可信锚点 ⇒ 不滚')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * F 组：源码红线（跳板式的旧做法一律不许回来）
 * ======================================================================================== */

m.test('F1 视图层只重建变化槽位（元素身份缓存）+ 四处页面把光标格选择器交回 dock', (c) => {
  const ed = bare('src/components/dock-panel-editor.tsx')
  c.ok(ed.includes('if (view.rebuilt || slotsRef.current.length !== view.capacity)'), '结构变化/容量变化才全量重建槽位')
  c.ok(/for \(let n = 0; n < view\.changed\.length; n \+= 1\)/.test(ed) && ed.includes('slotsRef.current[i] = buildSlot(i)'), '常规按键只重建 view.changed 列出的槽位')
  c.ok(ed.includes('caretSelectorRef') && ed.includes('panelCaretSelectorRef') || ed.includes('caretSelectorRef.current ='), '光标格选择器交回调用方（空文本时置 null ⇒ 无锚点不滚）')
  c.ok(bare('src/pages/detail/index.tsx').includes('dock-panel-editor'), '详情页仍用自绘面板视图')
  const sites = [
    ['src/components/answer-solution-editor.tsx', /caretSelectorRef=\{symbolDock\.panelCaretSelectorRef\}/],
    ['src/pages/memory/edit.tsx', /caretSelectorRef=\{contentSymbolDock\.panelCaretSelectorRef\}/],
  ]
  for (const [rel, re] of sites) c.ok(re.test(read(rel)), `${rel} 接上 panelCaretSelectorRef`)
  c.eq((read('src/pages/detail/index.tsx').match(/caretSelectorRef=\{qSymbolDock\.panelCaretSelectorRef\}/g) || []).length, 2, '详情页题干两处都接上 panelCaretSelectorRef')
})

m.test('F2 触摸归因接线 + 打字第二拍在源码里落位', (c) => {
  const kb = bare('src/lib/use-keyboard-avoid.ts')
  c.ok(kb.includes('markUserTouch') && kb.includes('lastUserTouchAtRef.current = Date.now()'), 'useKeyboardAvoid 暴露 markUserTouch 并记录触点时间')
  c.ok(kb.includes('getUserTouchAt') && kb.includes('getScrollTop'), '暴露 getUserTouchAt / getScrollTop 给 dock 做归因与漂移检查')
  c.ok(/if \(now >= programmaticScrollUntilRef\.current && \(touchedRecently \|\| inUserEpisode\)\)/.test(kb), 'onScroll 只在「有触点」或「仍在用户惯性里」时归作用户滚动')
  const ksv = bare('src/components/ui/keyboard-scroll-view.tsx')
  c.eq((ksv.match(/kb\.markUserTouch\?\.\(\)/g) || []).length, 2, 'KeyboardScrollView 的 touchstart/touchmove 都打时间戳')
  c.ok(ksv.includes('onTouchStart={handleTouchStart as never}') && ksv.includes('onTouchMove={handleTouchMove as never}') && ksv.includes('restTouchStart?.(e)') && ksv.includes('restTouchMove?.(e)'),
    '接线顺带链式调用调用方原有触摸回调（不吃外部 handler）')
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(dock.includes('const probe = (followUp: boolean)'), '打字防遮挡探两拍（第二拍带漂移判定）')
  c.ok(dock.includes('if (!followUp || after === before) return'), '位置未被挪动 ⇒ 不追加第二拍')
  c.ok(dock.includes('TYPING_SETTLE_PROBE_MS') && dock.includes('Math.abs(cur - after) < 2'), '第二拍只在真实位置漂移 ≥ 2px 时重量')
  c.ok(dock.includes('computeSwitchCaretDelta') && dock.includes('schedulePanelCaretCorrect') && dock.includes('scheduleKeyboardCaretCorrect'), '切换态两条校正在 dock 里落位')
})

m.test('F3 ⛔ 旧做法不许请回（D-212~D-218 / D-354 / D-361 / D-362 结论在 D-363 之后仍成立）', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  const sr = bare('src/lib/scroll-reveal.ts')
  const ed = bare('src/components/dock-panel-editor.tsx')
  const layout = bare('src/utils/panel-text-layout.ts')
  const ksv = bare('src/components/ui/keyboard-scroll-view.tsx')
  c.ok(!/estimateCaretLine|caretCharEm|CARET_LINE_HEIGHT_RATIO/.test(sr + dock + layout), '不估算光标行 / 不按字符宽度反算')
  c.ok(!/holdScroll|cancelScrollHold|KB_SCROLL_ID/.test(dock + sr + ksv), '不用锁滚动位 / 固定容器 id 兜底')
  c.ok(!/onDockLineChange|onLineChange|nativeLineRef|buildPanelLines|panelCaretSlot/.test(dock + ed + layout), '不再缓存行高 / 按行切块 / 镜像槽位')
  c.ok(!layout.includes(ZWSP) && !ed.includes(ZWSP) && !/u200b/i.test(layout + ed), '空位格不用零宽字符（字面量与转义写法都不许）')
  const textTags = read('src/components/dock-panel-editor.tsx').match(/<Text\b[\s\S]*?>/g) || []
  c.ok(textTags.every((t) => !/onClick/.test(t)), 'M18 红线：槽位 <Text> 不绑 onClick')
})

export default m
