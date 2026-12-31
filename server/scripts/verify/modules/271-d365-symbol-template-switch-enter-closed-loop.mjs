// 模块 271：D-365（思傅 2026-12-30 真机复测开发版 2026.12.30.3 三项剩余症状）
//
// 思傅原话：
//   「安卓手机当前是时好时坏，有时能显示在光标所在位置，有时显示在文本框的其他位置；
//     iOS 中在镜像层输入模式下，光标被固定在文本框的结尾的故障已消除；
//     连删、回车卡顿效果能好一些，但数学符号输入卡的比较厉害（之前是好的），
//     「⌨ 系统键盘」和数学符号切换显示时好时坏，靠运气」
//
// 本模块把三个剩余根因的修复钉死（并配负样本脚本证明退回旧写法必红）：
//  A. 数学符号/公式模板卡顿：
//     旧间隙缓冲右空位仅 max(6, min(48, len/12))（120 字题干只 ~10 格，连插十来个符号就整池重排），
//     且插入差分用 `src.slice(p)` 去比旧尾——所有「光标在片段中间」的公式模板（17/17）tailKept 恒 false
//     ⇒ 点一下重排 200+ 格。D-365 改为 64 起步空位 + 按 `prevPos` 定位插入段、`splitAtPos` 定光标格内落点，
//     `insertCellsBlock` 一次连续写入 ≤ n+1 格。
//  B. 「⌨ 系统键盘」⇄「数学符号」切换靠运气：
//     旧实现切回键盘前查 `activeMeasureSelectorRef`（ui/Textarea 内部 #gk-ta-box-*，面板态根本没挂载）
//     ⇒ 偏移快照永远 null；切回后又把 `const boxSel` 在调度瞬间缓存，新框重挂载换随机 id ⇒ 640ms 后必查空。
//     D-365 改用面板根壳 `panelBoxSelectorRef` 测偏移，键盘侧每拍**现读** `activeMeasureSelectorRef.current`，
//     多拍（520/780/1040ms）闭环、最多 2 次写入、代际令牌作废迟到回调。
//  C. 安卓回车跳位时好时坏：
//     旧守卫三拍（120/320/560）读 `getScrollTop()`（scrollTo 乐观值），原生吞掉指令时也误判「已恢复」；
//     `setScrollTop(baseTop)` 与 state 同值时 React bailout ⇒ 不发 `scroll-top`；且 `baseTop` 可能已被平台
//     在 `bindinput` 前拽脏。D-365 改为读 `getNativeScrollTop()` 闭环重发、`getPreBurstScrollTop()` 取爆发前
//     锚点、`scrollTo` 同值时 36ms 两步微推强制下发 `scroll-top`、5 拍覆盖至 840ms，让位规则一条不少。
//
// ⛔ 红线保持：`<Text>` 零事件、`ui/textarea` 零改动、不估算光标行、不用 holdScroll、守卫零选择器查询。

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

/** 假 React 运行时（顺序槽位 + 依赖比较 + effect cleanup + 定时器世界），支持插槽历史记录 */
function createRuntime(renderFn) {
  let now = 80000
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
    mount() { try { flush() } catch (err) { this.cleanup(); throw err } },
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

function flatten(node, out = []) {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const n of node) flatten(n, out)
    return out
  }
  out.push(node)
  flatten(node.props?.children, out)
  return out
}

const m = new Module('M271', 'D-365 公式模板/符号连插零重排 + 切换态新框现读多拍校正 + 安卓回车原生闭环守卫')

/* ==========================================================================================
 * A 组：真实公式模板与符号连插（纯格池 + 真实 applySnippetAt 口径）
 * ======================================================================================== */

function loadTemplates() {
  const src = read('src/components/math-symbol-bar.tsx')
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const out = []
  const re = /label:\s*'([^']+)',\s*insert:\s*'((?:[^'\\]|\\.)*)'/g
  let hit = re.exec(src)
  while (hit) {
    const insert = hit[2].replace(/\\u0001/g, core.CURSOR_MARK)
    if (insert.includes(core.CURSOR_MARK)) out.push({ label: hit[1], insert })
    hit = re.exec(src)
  }
  return { templates: out, core }
}

/** 格池不变量校验（与 M269 A1 同口径，额外断言光标格 li 与内容映射逐格可还原） */
function checkPoolInvariants(c, layout, v, text, pos, label) {
  const ref = layout.buildPanelCells(text, pos)
  const got = []
  for (let i = 0; i < v.capacity; i += 1) {
    if (i === v.caret) { got.push(layout.PANEL_CARET_GLYPH); continue }
    if (v.ch[i] !== layout.PANEL_PAD_CELL) got.push(v.ch[i])
  }
  c.eq(got.join('\x00'), ref.map((x) => x.ch).join('\x00'), `${label}：内容序列与整体重排逐格一致`)
  c.eq(v.ch[v.caret], layout.PANEL_CARET_GLYPH, `${label}：光标格在 view.caret`)
  c.eq(v.li[v.caret], v.pos, `${label}：光标格 li === pos`)
  let islands = 0
  let inPad = false
  let seenContent = false
  for (let i = 0; i < v.capacity; i += 1) {
    if (i === v.caret) continue
    if (v.ch[i] === layout.PANEL_PAD_CELL) {
      c.eq(v.li[i], -1, `${label}：空位格 li=-1`)
      if (seenContent) inPad = true
      continue
    }
    if (inPad) islands += 1
    inPad = false
    seenContent = true
    const slice = text.slice(v.li[i], v.ln[i])
    const want = /[\r\n]/.test(slice) ? '\n' : slice === ' ' ? ' ' : slice === '\t' ? '    ' : slice
    c.eq(v.ch[i], want, `${label}：槽 ${i} li/ln 映射还原正确`)
  }
  c.ok(islands <= 2, `${label}：正文间空位段 ${islands} ≤ 2（不出现第三段空位孤岛）`)
}

m.test('A1 17 个真实公式模板连续插入各 6 次：全程 0 重排、文本与内嵌光标位置精确、每次只改少量局部格', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const { templates, core } = loadTemplates()
  c.eq(templates.length, 17, '必须从 math-symbol-bar.tsx 提取到全部 17 个带 U+0001 的公式模板（防空集假绿）')

  const seed = '已知函数 f(x)=x²-2x+3 与三角形 ABC，其中 a≥0，试证明下列各式并求最大值：'
  let totalRebuilt = 0
  let maxCells = 0
  let sumCells = 0
  let count = 0

  for (const tpl of templates) {
    const buf = layout.createPanelCellBuffer()
    let text = seed
    let pos = 21 // 句子中段插入
    buf.sync(text, pos)
    for (let n = 0; n < 6; n += 1) {
      const r = core.applySnippetAt(text, pos, tpl.insert)
      text = r.next
      pos = r.caretPos
      const v = buf.sync(text, pos)
      count += 1
      if (v.rebuilt) totalRebuilt += 1
      maxCells = Math.max(maxCells, v.changed.length)
      sumCells += v.changed.length
      checkPoolInvariants(c, layout, v, text, pos, `${tpl.label}#${n + 1}`)
      c.ok(v.changed.length <= 40, `${tpl.label}#${n + 1} 本次局部变更 ${v.changed.length} 格 ≤ 40（远小于整池 ~200+ 格）`)
    }
  }
  c.eq(totalRebuilt, 0, `17 模板 × 6 次共 ${count} 次插入整体重排 ${totalRebuilt} 次（旧实现 102/102 全重排）`)
  c.ok(maxCells <= 40, `单次公式模板插入最大变更格数 ${maxCells} ≤ 40，平均 ${(sumCells / count).toFixed(2)} 格`)
})

m.test('A2 中段连续插 60 个单字符符号：0 重排、每次 ≤2 格变更；随后连删 20 次 0 重排 ≤2 格', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const syms = ['α', '√', '≥', 'π', '∑', '∞']
  const buf = layout.createPanelCellBuffer()
  const seed = '解：设函数 f(x)=ax²+bx+c（a≠0），由判别式与韦达定理可得，'
  let text = seed
  let pos = 12
  buf.sync(text, pos)
  let rebuilds = 0
  let maxIns = 0
  for (let n = 0; n < 60; n += 1) {
    const s = syms[n % syms.length]
    text = text.slice(0, pos) + s + text.slice(pos)
    pos += s.length
    const v = buf.sync(text, pos)
    if (v.rebuilt) rebuilds += 1
    maxIns = Math.max(maxIns, v.changed.length)
  }
  c.eq(rebuilds, 0, `连续插 60 个符号整体重排 ${rebuilds} 次（旧实现约 10 次一重排）`)
  c.ok(maxIns <= 2, `单字符符号连插每次最多改 ${maxIns} 格 ≤ 2`)

  for (let n = 0; n < 20; n += 1) {
    text = text.slice(0, pos - 1) + text.slice(pos)
    pos -= 1
    const v = buf.sync(text, pos)
    if (v.rebuilt) rebuilds += 1
    c.ok(v.changed.length <= 2, `连删第 ${n + 1} 次变更 ${v.changed.length} ≤ 2 格`)
  }
  c.eq(rebuilds, 0, '60 次插符号 + 20 次删除全程 0 整体重排')
  checkPoolInvariants(c, layout, buf.sync(text, pos), text, pos, '连插连删后')
})

m.test('A3 大段粘贴超空位预算仍干净整体重排一次，重排后紧接着连插恢复 0 重排', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const buf = layout.createPanelCellBuffer()
  let text = '起始：'
  let pos = text.length
  buf.sync(text, pos)
  text += '长'.repeat(300)
  pos = text.length
  const pv = buf.sync(text, pos)
  c.eq(pv.rebuilt, true, '300 字粘贴超出空位 ⇒ 整体重排一次（正确性优先）')
  checkPoolInvariants(c, layout, pv, text, pos, '大段粘贴后')
  // 把光标移到中段再连插（粘贴后光标在末尾，右空位同样已重置满额）
  pos = 30
  checkPoolInvariants(c, layout, buf.sync(text, pos), text, pos, '移动光标到 30')
  let ok = true
  for (let n = 0; n < 20; n += 1) {
    text = text.slice(0, pos) + 'α' + text.slice(pos)
    pos += 1
    const v = buf.sync(text, pos)
    if (v.rebuilt || v.changed.length > 2) ok = false
  }
  c.ok(ok, '重排后在新光标位连插 20 次 α 依然 0 重排、每次 ≤2 格')
})

m.test('A4 DockPanelEditor 组件级：boxSelectorRef 交回根壳固定 id 且卸载清 null；插公式模板只换 ≤ n+1 个元素引用', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const { templates, core } = loadTemplates()
  const boxSelectorRef = { current: null }
  const caretSelectorRef = { current: null }
  let snap = { text: '求证：当 x∈R 时，不等式恒成立。', pos: 8 }
  let R = null
  const reactProxy = new Proxy({}, { get: (_t, p) => R?.[p] })
  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const Editor = loadTs(read('src/components/dock-panel-editor.tsx'), {
    react: reactProxy,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@tarojs/components': { View: 'View', Text: 'Text' },
    '@tarojs/taro': { __esModule: true, default: {} },
    '@/lib/utils': { cn: (...xs) => xs.filter(Boolean).join(' ') },
    '@/lib/theme': { BRAND_TEXT: '#16a34a' },
    '@/utils/panel-text-layout': layout,
  }, true).default

  const rt = createRuntime((shim) => {
    R = shim
    return Editor({
      text: snap.text,
      pos: snap.pos,
      onSelectPos: () => {},
      boxSelectorRef,
      caretSelectorRef,
    })
  })
  rt.mount()
  try {
    c.ok(typeof boxSelectorRef.current === 'string' && boxSelectorRef.current.startsWith('#'), `boxSelectorRef 写入 id 选择器（${boxSelectorRef.current}）`)
    const rootView = flatten(rt.get()).find((n) => n.type === 'View' && n.props?.id)
    c.ok(!!rootView && `#${rootView.props.id}` === boxSelectorRef.current, '根壳 View 的 id 与 boxSelectorRef 选择器一致')

    const tpl = templates.find((t) => t.label === '分数')
    let maxChangedEls = 0
    for (let n = 0; n < 6; n += 1) {
      const beforeSlots = flatten(rt.get()).filter((el) => el.type === 'Text')
      const r = core.applySnippetAt(snap.text, snap.pos, tpl.insert)
      snap = { text: r.next, pos: r.caretPos }
      rt.rerender()
      const afterSlots = flatten(rt.get()).filter((el) => el.type === 'Text')
      let changedEls = 0
      for (let i = 0; i < afterSlots.length; i += 1) if (afterSlots[i] !== beforeSlots[i]) changedEls += 1
      maxChangedEls = Math.max(maxChangedEls, changedEls)
    }
    const totalSlots = flatten(rt.get()).filter((el) => el.type === 'Text').length
    c.ok(maxChangedEls <= 32 && maxChangedEls * 4 < totalSlots, `组件级连插 6 次「分数」模板，每次局部变更槽位元素引用最大 ${maxChangedEls} 个（≤32 且不足整池 ${totalSlots} 的 1/4，不整池重建）`)
  } finally {
    rt.cleanup()
  }
  c.eq(boxSelectorRef.current, null, '组件卸载后 effect cleanup 把 boxSelectorRef 清回 null（不留死选择器）')
})

/* ==========================================================================================
 * B 组：useKeyboardAvoid 原生位置追踪与同值 scrollTo 两步微推（真跑 hook）
 * ======================================================================================== */

function createKbWorld() {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = {
    text: '第一行已知条件与求解目标说明文字\n第二行推导过程与更多公式内容，继续补充使文本足够长\n第三行结尾',
    nativePos: 200,
    rectShiftY: 0,
    scrollToCalls: [],
    scrollByCalls: [],
    scrollTopHistory: [],
    ignoreScrollToCount: 0,
    kb: null,
    q: null,
  }
  const rects = {
    box: { top: 120, bottom: 520, height: 400, width: 320 },
    panelBox: { top: 120, bottom: 620, height: 500, width: 320 },
    caretCell: { top: 650, bottom: 674, height: 24, width: 14 },
  }

  const taroMock = {
    hideKeyboard: () => {},
    getSystemInfoSync: () => ({ platform: 'android', windowHeight: 800 }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    createSelectorQuery: () => {
      const ops = []
      const q = {
        select: (sel) => ({
          boundingClientRect: (cb) => {
            ops.push({ sel, cb })
            return { boundingClientRect() { return this } }
          },
        }),
        exec: (cb) => {
          const out = ops.map((op) => {
            const raw = state.resolveRect ? state.resolveRect(op.sel) : rects.box
            const r = raw
              ? { ...raw, top: raw.top + state.rectShiftY, bottom: raw.bottom + state.rectShiftY }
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
    if (state.scrollTopHistory[state.scrollTopHistory.length - 1] !== kb.scrollTop) {
      state.scrollTopHistory.push(kb.scrollTop)
    }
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
        if (state.ignoreScrollToCount > 0) {
          state.ignoreScrollToCount -= 1 // 平台吞掉这次指令：不回声、原生不动
          return
        }
        setTimeout(() => {
          state.rectShiftY -= (top - state.nativePos)
          state.nativePos = top
          kb.onScroll({ detail: { scrollTop: top } })
          rt.rerender()
        }, 24)
      },
      scrollBy: (dy) => {
        const before = kb.getScrollTop()
        kb.scrollBy(dy)
        const after = kb.getScrollTop()
        if (after !== before) {
          state.scrollByCalls.push(after - before)
          state.nativePos += after - before
          state.rectShiftY -= (after - before)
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
    return { kb, q }
  })
  rt.mount()

  return {
    rt,
    state,
    get: () => rt.get(),
    advance: (ms) => rt.advance(ms),
    emitKeyboard(h) { kbListeners.forEach((cb) => cb({ height: h })); rt.rerender() },
    platformScroll(top) { state.rectShiftY -= (top - state.nativePos); state.nativePos = top; state.kb.onScroll({ detail: { scrollTop: top } }); rt.rerender() },
    fingerScroll(top) { state.rectShiftY -= (top - state.nativePos); state.nativePos = top; state.kb.markUserTouch(); state.kb.onScroll({ detail: { scrollTop: top } }); rt.rerender() },
    cleanup: () => rt.cleanup(),
  }
}

m.test('B1 原生位置与乐观指令分离：scrollTo 后未回声时 getScrollTop 乐观为 500、getNativeScrollTop 仍为真实 200', (c) => {
  const w = createKbWorld()
  try {
    w.platformScroll(200)
    w.advance(200)
    w.get().kb.scrollTo(500) // 直接调 kb.scrollTo（不发原生回声）
    c.eq(w.get().kb.getScrollTop(), 500, 'getScrollTop 保持乐观指令值（M269 C1 / M269 scrollBy 契约不破）')
    c.eq(w.get().kb.getNativeScrollTop(), 200, 'getNativeScrollTop 只认原生 onScroll 回报（未被 scrollTo 污染）')
    w.platformScroll(500)
    c.eq(w.get().kb.getNativeScrollTop(), 500, '原生 onScroll 回报后 getNativeScrollTop 更新为 500')
  } finally {
    w.cleanup()
  }
})

m.test('B2 同值 scrollTo 强制两步下发：state 已是 420 时再 scrollTo(420)，受控值走出 […, 420, 419, 420]（原生必收 scroll-top）', (c) => {
  const w = createKbWorld()
  try {
    w.get().kb.scrollTo(420)
    w.platformScroll(420)
    w.advance(150)
    w.state.scrollTopHistory.length = 0
    // 模拟程序窗口内平台已把视口拽到 160（state 因窗口顺延仍停在 420）
    w.platformScroll(160)
    w.get().kb.scrollTo(420)
    w.advance(20) // nudge 第一拍（36ms 内）应为 419
    c.eq(w.get().kb.scrollTop, 419, '同值 scrollTo 第一拍先下发相差 1px 的微推值 419（打破 React 同值 bailout）')
    w.advance(30) // 越过 36ms 第二拍
    c.eq(w.get().kb.scrollTop, 420, '36ms 后落回精确目标值 420')
    c.eq(w.state.scrollTopHistory.slice(-2).join(','), '419,420', `受控 state 变更序列尾部恰为 [419,420]（实际 ${w.state.scrollTopHistory.join(',')}），两帧数据层不同、原生必收到命令`)
    // 对照：state 与目标不同时仍是一次直达，不多加微推
    w.state.scrollTopHistory.length = 0
    w.get().kb.scrollTo(600)
    w.rt.rerender()
    c.eq(w.state.scrollTopHistory.slice(-1).join(','), '600', '异值 scrollTo 仍单步直达 600，不多走微推')
  } finally {
    w.cleanup()
  }
})

m.test('B3 getPreBurstScrollTop：bindinput 前的连续拽屏取段首静止位；静止 ≥120ms 后取当前原生位', (c) => {
  const w = createKbWorld()
  try {
    w.platformScroll(420)
    w.advance(400) // 静止 400ms（距上次 onScroll > 120ms）
    // 平台抢在 bindinput 前连发 3 帧拽屏（间隔 20ms）
    w.platformScroll(380)
    w.advance(20)
    w.platformScroll(290)
    w.advance(20)
    w.platformScroll(170)
    w.advance(10) // bindinput 送达时刻（距最后一帧仅 10ms，爆发进行中）
    c.eq(w.get().kb.getNativeScrollTop(), 170, '前置：当前原生位已被拽到 170')
    c.eq(w.get().kb.getPreBurstScrollTop(), 420, '爆发进行中 ⇒ getPreBurstScrollTop 给出段首静止锚点 420（未被平台拽脏）')

    // 另一场景：滚动早已停下（新的一次拖拽在 400ms 前结束于 500）⇒ 返回当前原生位 500
    w.platformScroll(500)
    w.advance(400)
    c.eq(w.get().kb.getPreBurstScrollTop(), 500, '静止 ≥120ms 后返回当前原生位置 500（不误取上一次滚动的段首）')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * C 组：安卓回车守卫闭环（真跑 useKeyboardAvoid + useSymbolDock）
 * ======================================================================================== */

function setupEnterReady(w, targetTop = 420) {
  w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
  w.get().q.revealBoxReveal('#d365-native-box')
  w.advance(1500)
  w.emitKeyboard(300)
  w.get().kb.scrollTo(targetTop)
  w.platformScroll(targetTop)
  w.advance(500)
  w.state.scrollToCalls.length = 0
  w.state.scrollByCalls.length = 0
}

m.test('C1 D-372 回车单次回锚：原生向上拽走（scrollTop 变小）⇒ 110ms 后恰好 1 次 scrollTo 回锚；向下滚一 px 不写', (c) => {
  for (const delta of [-30, -250, 180]) {
    const w = createKbWorld()
    try {
      setupEnterReady(w, 420)
      const txt = w.state.text
      const mid = 6
      const next = txt.slice(0, mid) + '\n' + txt.slice(mid)
      // 平台抢在 bindinput 前先滚一半，随后 input 到达，再继续滚到目标
      w.platformScroll(420 - 20)
      w.state.text = next
      w.get().q.textareaBridge.onDockInput(mid + 1, next)
      w.advance(35)
      w.platformScroll(420 + delta)
      w.advance(1500)
      if (delta < 0) {
        c.eq(w.state.scrollToCalls.length, 1, 'delta=' + delta + '：原生向上拽走 ⇒ 恰好 1 次回锚 scrollTo')
        c.eq(w.state.scrollToCalls[0], 420, 'delta=' + delta + '：回锚到回车前段首锚点 420（D-372 真机 LOG: 1490.6→1287 / 1510→1321）')
        c.eq(w.get().kb.getNativeScrollTop(), 420, 'delta=' + delta + '：视口回到回车前位置，不再停在框上部')
      } else {
        c.eq(w.state.scrollToCalls.length, 0, 'delta=' + delta + '：原生向下滚（scrollTop 变大）⇒ 一 px 不写')
        c.eq(w.get().kb.getNativeScrollTop(), 420 + delta, 'delta=' + delta + '：视口停在原生放置的位置，无二次跳动')
      }
      c.eq(w.state.scrollByCalls.length, 0, 'delta=' + delta + '：回车链路 0 次 scrollBy')
    } finally {
      w.cleanup()
    }
  }
})

m.test('C2 晚至 700ms 的平台二次滚动同样 0 回拽（旧守卫 840ms 末拍会把位置拉飞），且不留残留定时器', (c) => {
  const w = createKbWorld()
  try {
    setupEnterReady(w, 400)
    w.state.text = w.state.text + '\n'
    w.get().q.textareaBridge.onDockInput(w.state.text.length, w.state.text)
    w.advance(660)
    w.platformScroll(400 - 240)
    w.advance(1200)
    c.eq(w.state.scrollToCalls.length, 0, '晚至 700ms 的滚动后跑满 1800ms 仍 0 次 scrollTo')
    c.eq(w.get().kb.getNativeScrollTop(), 160, '原生位置保持 160 不被拉回 400')
    w.get().q.textareaBridge.onDockBlur()
    w.advance(1500)
    c.eq(w.state.scrollToCalls.length, 0, '失焦后依旧 0 迟到写入（无悬挂守卫定时器）')
  } finally {
    w.cleanup()
  }
})

m.test('C3 回车拆除回拽不伤打字防遮挡：回车后紧接着末尾普通输入越界仍按原口径轻推；手指滑屏不受扰', (c) => {
  const w = createKbWorld()
  try {
    setupEnterReady(w, 420)
    // 把外框底放到键盘上方安全线之外（模拟末尾打字越界场景）
    w.state.resolveRect = () => ({ top: 60 - w.state.rectShiftY, bottom: 500 - w.state.rectShiftY, height: 440, width: 320 })
    const t1 = w.state.text
    w.state.text = t1 + 'x'
    w.get().q.textareaBridge.onDockInput(w.state.text.length, w.state.text)
    w.advance(60)
    c.ok(w.state.scrollByCalls.length >= 1, '末尾普通打字越界时打字探针仍然工作（scrollBy 被调用）')
    c.eq(w.state.scrollToCalls.length, 0, '打字探针走 scrollBy，不走回拽 scrollTo')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * D 组：切换态校正（面板根壳测偏移 + 键盘侧现读新框选择器 + 多拍兜底 + 代际取消）
 * ======================================================================================== */

m.test('D1 切回系统键盘：偏移取自面板根壳（旧 ui/Textarea 内部框已卸载查空也不影响），且按新挂载框的新选择器实测校正', (c) => {
  const w = createKbWorld()
  const OLD_SEL = '#gk-ta-box-OLD-1234'
  const NEW_SEL = '#gk-ta-box-NEW-9876'
  const PANEL_BOX = '#dke-test-box'
  const CARET_SEL = '.dke1234-s-20'
  try {
    // 原生框初始位置（未挂载于面板态时查询返回 null ⇒ dock 得到空矩形对象 {}）
    w.get().q.revealBoxReveal(OLD_SEL)
    w.advance(1500)
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 600, bottom: 624, height: 24, width: 14 }
      if (sel === PANEL_BOX) return { top: 120, bottom: 620, height: 500, width: 320 }
      if (sel === OLD_SEL) return null // 关键：面板态 ui/Textarea 内部 #gk-ta-box 未挂载 ⇒ 查不到
      if (sel === NEW_SEL) return { top: 260, bottom: 660, height: 400, width: 320 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(500)
    w.resetCallsDone = true
    w.state.scrollByCalls.length = 0

    w.get().q.backToKeyboard()
    // 120ms 后 focusAt 触发新框挂载 + ui/Textarea 回焦写入新的 measureSelector（随机新 id）
    w.advance(130)
    w.get().q.revealBoxReveal(NEW_SEL) // openRef=false 但 programmaticGuard 内直接 return，只更新 activeMeasureSelectorRef
    w.state.rectShiftY = 0 // 基准对齐：首拍实测时新框 top 恰为 260（无前置滚动回声偏移）
    // 制造切回键盘后光标偏出可见带：box.top=260 + offset(480 夹到 h-20=380)=640 ⇒ 超出键盘上方可见带
    w.advance(1600)

    const dockOffset = Math.max(0, 600 - 120) // = 480
    const clamped = Math.min(dockOffset, 400 - 20)
    const caretY = 260 + clamped // = 640
    const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
    const expectedDy = sr.computeSwitchCaretDelta({ caretY, windowHeight: 800, occupiedHeight: 300 + 46, topSafe: 0, windowShrunk: false })
    c.ok(expectedDy !== 0, `前置：按面板根壳测得的偏移 ${dockOffset} 在新框 top=260 上算出 caretY=${caretY}，期望非零增量 ${expectedDy}`)
    c.eq(w.state.scrollByCalls.length, 1, `键盘侧多拍校正在真实新选择器 ${NEW_SEL} 上**真的执行了**且只写一次（旧实现快照 null 或查死 id 必为 0 次）`)
    c.eq(w.state.scrollByCalls[0], expectedDy, '校正增量与 computeSwitchCaretDelta 口径逐 px 一致（含 DOCK_ACCESSORY_HEIGHT=46）')
  } finally {
    w.cleanup()
  }
})

m.test('D2 D-375 键盘侧有界复核：首次就绪带内只确认（0 写）；平台把框拽出带外 ⇒ 复核拍补写 1 次（封顶 2 次）', (c) => {
  const w = createKbWorld()
  const NEW_SEL = '#gk-ta-box-LATE-55'
  const PANEL_BOX = '#dke-late-box'
  const CARET_SEL = '.dke999-s-5'
  let boxTop = 300
  try {
    w.get().q.revealBoxReveal(NEW_SEL)
    w.advance(1500)
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    w.state.resolveRect = (sel) => {
      if (sel === CARET_SEL) return { top: 260, bottom: 284, height: 24, width: 14 } // offset = 60（贴首行附近）
      if (sel === PANEL_BOX) return { top: 200, bottom: 700, height: 500, width: 320 }
      if (sel === NEW_SEL) return { top: boxTop, bottom: boxTop + 400, height: 400, width: 320 }
      return null
    }
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(500)
    w.state.scrollByCalls.length = 0

    w.platformScroll(200)
    w.get().q.backToKeyboard()
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0
    // D-369 比例换算 60×(400/500)=48 ⇒ caretY = 300 + 48 = 348；但在无工具栏矩形时可见带底 = 800-346-8=446、阈值 434 ⇒ 仍在带内 ⇒ dy=0
    w.advance(760)
    c.eq(w.state.scrollByCalls.length, 0, '首次就绪复查：光标估算在可见带内 ⇒ 0 写入并收工')

    // D-375：首次带内只是「确认位」；平台把框拽出带外（boxTop=-120）⇒ 确认拍实测越界补写 1 次（封顶 2 次）
    boxTop = -120
    w.advance(1800)
    c.eq(w.state.scrollByCalls.length, 1, 'D-375：平台把框拽出带外 ⇒ 复核拍补写 1 次（封顶 2 次后收工）')
  } finally {
    w.cleanup()
  }
})

m.test('D2b D-370 首次就绪即越界：只写 1 次且参数 force，写完收工；平台再拽屏仍 0 追加写入', (c) => {
  const w = createKbWorld()
  const NEW_SEL = '#gk-ta-box-ONE-77'
  const PANEL_BOX = '#dke-one-box'
  const CARET_SEL = '.dke888-s-5'
  try {
    w.get().q.revealBoxReveal(NEW_SEL)
    w.advance(1500)
    w.emitKeyboard(300)
    w.get().q.openSymbols()
    const rectsFor = (top) => (sel) => {
      if (sel === CARET_SEL) return { top: 260, bottom: 284, height: 24, width: 14 }
      if (sel === PANEL_BOX) return { top: 200, bottom: 700, height: 500, width: 320 }
      if (sel === '.gk-dock-accessory-bar') return { top: 454, bottom: 500, height: 46, width: 360 }
      if (sel === NEW_SEL) return { top, bottom: top + 400, height: 400, width: 320 }
      return null
    }
    w.state.resolveRect = rectsFor(100) // 面板态量偏移用（offset 60）
    w.get().q.panelCaretSelectorRef.current = CARET_SEL
    w.get().q.panelBoxSelectorRef.current = PANEL_BOX
    w.advance(500)
    w.state.scrollByCalls.length = 0

    // 切回后新框在 720ms（D-372 首查＝原生落定后）时 box.top=400 ⇒ 换算偏移 48 ⇒ caretY=448 > 454-12=442 ⇒ dy=448-(454-44)=38
    w.state.resolveRect = rectsFor(400)
    w.platformScroll(200)
    w.get().q.backToKeyboard()
    w.get().q.revealBoxReveal(NEW_SEL)
    w.state.rectShiftY = 0
    w.advance(760)
    c.eq(w.state.scrollByCalls.length, 1, '首次就绪复查越界 ⇒ 恰好写 1 次')
    c.eq(w.state.scrollByCalls[0], 38, '写入增量与 computeSwitchCaretDelta 口径一致（含工具栏 46 与 44 余量）')

    // 平台随后再拽一次：单次口径不再补写
    w.state.rectShiftY = 0
    w.state.resolveRect = rectsFor(900)
    w.advance(1800)
    c.eq(w.state.scrollByCalls.length, 1, '写完即收工 ⇒ 平台后续拽屏不产生第 2 次写入')
  } finally {
    w.cleanup()
  }
})

m.test('D3 代际与用户接管：键盘校正途中用户碰屏 / 又切回面板 / 直接 finishKeyboard ⇒ 迟到拍一律作废', (c) => {
  for (const mode of ['touch', 'reopen', 'finish']) {
    const w = createKbWorld()
    const NEW_SEL = '#gk-ta-box-C-1'
    const PANEL_BOX = '#dke-c-box'
    const CARET_SEL = '.dke777-s-2'
    try {
      w.get().q.revealBoxReveal(NEW_SEL)
      w.advance(1500)
      w.emitKeyboard(300)
      w.get().q.openSymbols()
      w.state.resolveRect = (sel) => {
        if (sel === CARET_SEL) return { top: 700, bottom: 724, height: 24, width: 14 }
        if (sel === PANEL_BOX) return { top: 120, bottom: 620, height: 500, width: 320 }
        if (sel === NEW_SEL) return { top: 300, bottom: 700, height: 400, width: 320 }
        return null
      }
      w.get().q.panelCaretSelectorRef.current = CARET_SEL
      w.get().q.panelBoxSelectorRef.current = PANEL_BOX
      w.advance(500)
      w.state.scrollByCalls.length = 0

      w.get().q.backToKeyboard()
      w.get().q.revealBoxReveal(NEW_SEL)
      w.advance(200)
      if (mode === 'touch') w.fingerScroll(150) // 用户手指接管
      if (mode === 'reopen') { w.get().q.openSymbols(); w.advance(50); w.get().q.closePanel() }
      if (mode === 'finish') w.get().q.finishKeyboard()
      w.advance(2000)
      c.eq(w.state.scrollByCalls.length, 0, `${mode}：之后键盘侧校正全程 0 次迟到 scrollBy`)
    } finally {
      w.cleanup()
    }
  }
})

/* ==========================================================================================
 * E 组：源码红线与静态接线锁
 * ======================================================================================== */

m.test('E1 切换校正与回车守卫源码锁：每拍现读 activeMeasureSelectorRef、面板根壳测偏移、守卫原生闭环且无查询/估算', (c) => {
  const dock = bare('src/lib/use-symbol-dock.ts')
  c.ok(!dock.includes('KEYBOARD_CARET_CORRECT_DELAY_MS') && !dock.includes('PANEL_CARET_CORRECT_DELAY_MS '), '旧的单拍常量已移除')
  c.ok(dock.includes('PANEL_CARET_CORRECT_DELAYS_MS = [180, 360, 600]'), '面板侧有界多拍时刻常量存在')
  c.ok(!dock.includes('KEYBOARD_CARET_CORRECT_BEATS_MS') && !dock.includes('KEYBOARD_CARET_CORRECT_EXTRA_BEATS_MS') && !dock.includes('KEYBOARD_CORRECT_MAX_WRITES'),
    'D-370：键盘侧旧五拍强推常量已整体删除')
  c.ok(dock.includes('KEYBOARD_CARET_CORRECT_FIRST_MS = 720') && dock.includes('KEYBOARD_CARET_CORRECT_POLL_MS = 80') && dock.includes('KEYBOARD_CARET_CORRECT_DEADLINE_MS = 2500'),
    'D-370/D-372：单次校正节拍（首查 720ms＝原生落定后 / 就绪复查 80ms / 封顶 2500ms）')

  const iKb = dock.indexOf('const scheduleKeyboardCaretCorrect = useCallback')
  const kbBody = dock.slice(iKb, dock.indexOf('const publishPanel = useCallback'))
  const timerIdx = kbBody.indexOf('setTimeout(')
  const freshIdx = kbBody.indexOf('const querySel = activeMeasureSelectorRef.current || stableSel')
  c.ok(iKb >= 0 && timerIdx > 0 && freshIdx > timerIdx, '键盘侧选择器必须在 setTimeout 回调内部现读（⛔ 不许在调度瞬间缓存）')
  c.ok(kbBody.includes('swapCorrectGenRef.current'), '键盘侧校正带代际令牌校验（作废在途迟到回调）')
  c.eq((kbBody.match(/kbRef\.current\.scrollBy\(/g) || []).length, 1, '键盘侧只允许一处 scrollBy 调用（单次写入）')
  c.ok(!kbBody.includes('runBeat'), 'D-370：五拍 runBeat 递归已删除')

  const capBody = dock.slice(dock.indexOf('const capturePanelCaretOffset = useCallback'), iKb)
  c.ok(capBody.includes('panelBoxSelectorRef.current || activeMeasureSelectorRef.current'), '偏移快照优先用面板根壳 panelBoxSelectorRef（面板态必挂载）')
  c.ok(!capBody.includes('swapCaretOffsetRef.current = null'), '偏移实测偶发失败时保留既有快照，不清成 null')

  const dockBare = bare('src/lib/use-symbol-dock.ts')
  c.ok(!dockBare.includes('scheduleEnterGuard') && !dockBare.includes('ENTER_GUARD_BEATS_MS') && !dockBare.includes('computeEnterRestoreTop'), 'D-367：useSymbolDock 代码已彻底移除回车回拽守卫')
  c.ok(dockBare.includes('keyboardCursorSpacing: computeKeyboardCursorSpacing()'), 'controller 暴露 keyboardCursorSpacing 供页面 Textarea 对齐原生安全线')
})
m.test('E2 四处页面全部接上 boxSelectorRef，组件根壳 id 稳定，M18/零定时器/无临时探针红线保持', (c) => {
  c.eq((read('src/pages/detail/index.tsx').match(/boxSelectorRef=\{qSymbolDock\.panelBoxSelectorRef\}/g) || []).length, 2, '详情页题干两处接上 qSymbolDock.panelBoxSelectorRef')
  c.ok(/boxSelectorRef=\{symbolDock\.panelBoxSelectorRef\}/.test(read('src/components/answer-solution-editor.tsx')), '答案解析编辑器接上 panelBoxSelectorRef')
  c.ok(/boxSelectorRef=\{contentSymbolDock\.panelBoxSelectorRef\}/.test(read('src/pages/memory/edit.tsx')), '记忆卡编辑页接上 panelBoxSelectorRef')

  const ed = bare('src/components/dock-panel-editor.tsx')
  c.ok(ed.includes('id={boxId}') && ed.includes('boxSelectorRef.current = `#${boxId}`'), 'DockPanelEditor 根 View 固定 id 并写回 boxSelectorRef')
  c.ok(!/setTimeout|setInterval|useState\(/.test(ed), 'DockPanelEditor 零定时器、零自有 useState')
  const textTags = read('src/components/dock-panel-editor.tsx').match(/<Text\b[\s\S]*?>/g) || []
  c.ok(textTags.length > 0 && textTags.every((t) => !/onClick|onTouch/.test(t)), 'M18 红线：全部 <Text> 零点击/触摸事件')

  const kb = bare('src/lib/use-keyboard-avoid.ts')
  c.ok(kb.includes('const scrollTo = useCallback((top: number) => {') && kb.includes('SCROLL_COMMAND_NUDGE_MS'), 'scrollTo 签名契约与同值微推在源码落位')
  c.ok(kb.includes('nativeTopRef.current = top') && kb.includes('getNativeScrollTop'), 'onScroll 同步维护 nativeTopRef 并暴露 getNativeScrollTop')

  const ta = read('src/components/ui/textarea.tsx')
  c.ok(!ta.includes('D-364') && !ta.includes('D-365'), 'ui/textarea.tsx 保持零改动')
  c.ok(!/onDockInputImpl[\s\S]{0,200}estimateCaretLine/.test(bare('src/lib/use-symbol-dock.ts')), '无行估算回潮')
})

m.test('E3 src 目录无任何 D-365 临时调试钩子/渲染计数探针残留', (c) => {
  const scan = (dir) => {
    let hits = []
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      const rel = `${dir}/${name}`
      const st = fs.statSync(path.join(ROOT, rel))
      if (st.isDirectory()) hits = hits.concat(scan(rel))
      else if (/\.(ts|tsx)$/.test(name)) {
        const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8')
        if (/__gkD364|__d365|TEMP-D365/i.test(txt)) hits.push(rel)
      }
    }
    return hits
  }
  c.eq(scan('src').join(','), '', 'src 下不得残留 __gkD364 / __d365 / TEMP-D365 临时钩子')
})

export default m
