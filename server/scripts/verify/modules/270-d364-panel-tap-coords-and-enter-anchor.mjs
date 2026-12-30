// 模块 270：D-364（思傅 2026-12-30 复测开发版 2026.12.30.2）
//
// 症状 A（iOS 符号面板态点字定位失效、光标被钉死在文本末尾）：
//   D-363 容器 `onClick` 只信 `e.target.id` 前缀匹配，iOS 真机上 `e.target` 常是原生内部节点
//   （id 不匹配、dataset 为空）⇒ 旧代码兜底 `onSelectPos(文本长度)`，每次点按都跳文末。
//   修法：三层互备、**永不兜底落文末**：
//     ① `target.dataset.slot` / `target.id` 候选槽位（非空位格 li>=0 才可信）；
//     ② 容器 `onTouchEnd`（`changedTouches[0].clientX/clientY` 视口坐标）+ `onClick` 兜底
//        共用 `selectAll('.槽位公共静态类')` 实测全部槽位矩形 → `resolvePanelTapSlot` 二维命中；
//     ③ 仍解不出（点空白且离正文远、无坐标等）⇒ 保持原光标，**绝不调 onSelectPos(文本长度)**。
//     每个 `<Text>` 挂恒定静态类名（下标类 + 公共类）+ `data-slot`，不随按键内容变化，
//     元素身份缓存与「每键只重建 ≤2 格」预算不破；`caretSelectorRef` 交回类选择器。
//
// 症状 B（安卓下部回车后页面跳到文本框上部其他位置）：
//   微信换行时容器自己把视口拽向文本框顶（减小 scrollTop、内容下移），旧 probe 只按外框盒底
//   轻推且 `dy===0` 提前 return（连第二拍都不排）⇒ 跳走无人管。中段回车更是直接 return。
//   修法：回车（含粘贴/替换文本里含 \n 或 \r）走**视口锚点守卫**（`scheduleEnterGuard`）：
//     记下回车前真实滚动位 baseTop，在 120/320/560ms 三拍里仅当 |cur-baseTop|>=48px 且无手指触点、
//     键盘仍在、未失焦、不在程序护栏内时才 `kb.scrollTo(baseTop)` 拉回；不做行号/字宽估算、
//     零选择器查询、不碰 `scrollBy` 盒底轻推，非回车输入保持 D-360/D-363 原口径。
//
// ⛔ 红线保持：`<Text>` 零事件（M18）、槽位组件类型恒定 `<Text>`、key 固定 `s${i}`、空位空字符串、
//    不请回 estimateCaretLine / holdScroll / 光标行估算。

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

/** 有界假 React（顺序 hook 槽 + 依赖比较 + effect cleanup + 定时器世界），支持重渲染与元素引用对比 */
function createRuntime(renderFn) {
  let now = 50000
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

/** 把渲染树拍平成节点数组（跳过原始字符串/数组容器） */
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

const m = new Module('M270', 'D-364 面板点字三层定位（不兜底落文末、不绑 Text 事件）+ 安卓回车视口锚点守卫（拉回回车前真实滚动位）')

/* ==========================================================================================
 * A 组：resolvePanelTapSlot 纯函数真值表
 * ======================================================================================== */

m.test('A1 resolvePanelTapSlot：有效候选槽位按左/右半区定界；空位格候选不可信改走实测坐标；解不出返回 null（绝不回 text.length）', (c) => {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  // 构造 4 个字符 + 1 个光标格 + 大量空位（capacity = 64）
  const li = new Array(64).fill(-1)
  const ln = new Array(64).fill(-1)
  const ch = ['A', 'B', 'C', 'D']
  for (let i = 0; i < 4; i += 1) { li[i] = i; ln[i] = i + 1 }
  li[4] = 4; ln[4] = 4 // 光标格（长度 0）
  const rects = new Array(64).fill(null).map(() => ({ left: -500, top: -500, width: 0, height: 0 }))
  for (let i = 0; i < 4; i += 1) rects[i] = { left: 100 + i * 20, top: 200, width: 20, height: 24, right: 120 + i * 20, bottom: 224 }

  const base = { capacity: 64, caret: 4, li, ln, rects }
  // ① 候选槽位优先（即使 tapX 略偏也按该格中线判前/后）
  c.eq(layout.resolvePanelTapSlot({ ...base, candidateSlot: 1, tapX: 123, tapY: 210 })?.pos, 1, '候选槽 1（B）左半 ⇒ pos=1')
  c.eq(layout.resolvePanelTapSlot({ ...base, candidateSlot: 1, tapX: 138, tapY: 210 })?.pos, 2, '候选槽 1（B）右半 ⇒ pos=2')
  // ② 候选槽是空位（li=-1）⇒ 不信候选，走坐标命中：点 (70, 210) 离槽 0（left 100）最近 ⇒ 落字符 0 前 = pos 0
  const fromCoords = layout.resolvePanelTapSlot({ ...base, candidateSlot: 30, tapX: 70, tapY: 210 })
  c.eq(fromCoords?.slot, 0, '空位候选不可信 ⇒ 坐标命中第 0 槽')
  c.eq(fromCoords?.pos, 0, '点最左字左半 ⇒ pos=0（⛔ 绝不是文本长度 4）')
  // ③ 完全无候选（iOS target 归因失效）⇒ 坐标命中第 3 字右半 ⇒ pos=4；第 2 字左半 ⇒ pos=2
  c.eq(layout.resolvePanelTapSlot({ ...base, candidateSlot: undefined, tapX: 172, tapY: 212 })?.pos, 4, '坐标命中槽 3（D，mid=170，172 在右半）⇒ 落在 D 后 pos=4')
  c.eq(layout.resolvePanelTapSlot({ ...base, candidateSlot: undefined, tapX: 142, tapY: 212 })?.pos, 2, '坐标命中槽 2（C，mid=150，142 在左半）⇒ pos=2')
  // ④ 点在远离任何一行的留白区（纵向最近距离 > 28px）⇒ null（保持原光标，不跳文末）
  c.eq(layout.resolvePanelTapSlot({ ...base, candidateSlot: undefined, tapX: 150, tapY: 400 }), null, '远离正文的下方留白 ⇒ null（不兜底文末）')
  c.eq(layout.resolvePanelTapSlot({ ...base, candidateSlot: 50, tapX: undefined, tapY: undefined }), null, '候选是空位且无坐标 ⇒ null')
  // ⑤ rects 数量与 capacity 不一致（如 selectAll 少回）⇒ 不走坐标命中，只按有效候选或 null
  c.eq(layout.resolvePanelTapSlot({ ...base, rects: rects.slice(0, 10), candidateSlot: undefined, tapX: 110, tapY: 210 }), null, 'rects 长度不符且无候选 ⇒ null')
  c.eq(layout.resolvePanelTapSlot({ ...base, rects: rects.slice(0, 10), candidateSlot: 2, tapX: 100 })?.pos, 2, 'rects 长度不符但有有效候选 ⇒ 仍按候选落点（退化为字符前）')
})

/* ==========================================================================================
 * B 组：DockPanelEditor 真渲染 + 模拟 iOS 点按事件
 * ======================================================================================== */

function mountEditor(overrides = {}) {
  const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})
  const text = overrides.text ?? '0123456789abcdefghijklmnopqrstuvwxyz'
  let snap = { text, pos: overrides.pos ?? 30 }
  const selected = []
  const queries = []
  let now = 100000
  const origNow = Date.now
  Date.now = () => now

  // 合成矩形：每个有映射槽位按 li 排成 2 行（每行 20 字，16px 宽、24px 高）
  const rectsFor = (capacity, li) => {
    const out = []
    for (let i = 0; i < capacity; i += 1) {
      const k = li[i] ?? -1
      if (k < 0) { out.push({ left: -9999, top: -9999, width: 0, height: 0 }); continue }
      const left = 20 + (k % 20) * 16
      const top = 100 + Math.floor(k / 20) * 24
      out.push({ left, top, width: 16, height: 24, right: left + 16, bottom: top + 24 })
    }
    return out
  }

  let lastRects = []
  const taroMock = {
    createSelectorQuery: () => {
      const ops = []
      const q = {
        selectAll: (sel) => { ops.push({ all: true, sel }); return q },
        select: (sel) => { ops.push({ all: false, sel }); return q },
        boundingClientRect: (cb) => { if (ops.length) ops[ops.length - 1].cb = cb; return q },
        exec: () => {
          for (const op of ops) {
            if (op.all) op.cb?.(lastRects)
            else {
              const m = /-s(\d+)$/.exec(op.sel) || /-(\d+)$/.exec(op.sel)
              op.cb?.(m ? lastRects[Number(m[1])] : null)
            }
          }
          return []
        },
      }
      queries.push(q)
      return q
    },
  }

  // 模块只 transpile 一次，react 导入走 Proxy 转发到「当前 render 的 shim」（hook 顺序槽一致）
  const bufMap = new Map()
  let R = null
  const reactProxy = new Proxy({}, { get: (_t, p) => R?.[p] })
  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const Editor = loadTs(read('src/components/dock-panel-editor.tsx'), {
    react: reactProxy,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@tarojs/components': { View: 'View', Text: 'Text' },
    '@tarojs/taro': { __esModule: true, default: taroMock },
    '@/lib/utils': { cn: (...xs) => xs.filter(Boolean).join(' ') },
    '@/lib/theme': { BRAND_TEXT: '#16a34a' },
    '@/utils/panel-text-layout': layout,
  }, true).default

  const caretSelectorRef = { current: null }
  const rt = createRuntime((shim) => {
    R = shim
    // 计算本次视图（只为合成实测矩形：与组件内部同一格池算法）
    let b = bufMap.get(rt)
    if (!b) { b = layout.createPanelCellBuffer(); bufMap.set(rt, b) }
    const v = b.sync(snap.text, snap.pos)
    lastRects = rectsFor(v.capacity, v.li)
    rt._lastView = v
    return Editor({
      text: snap.text,
      pos: snap.pos,
      onSelectPos: (p) => { selected.push(p); snap = { ...snap, pos: p } },
      subscribe: undefined,
      getSnapshot: undefined,
      caretSelectorRef,
      placeholder: '请输入',
      ...overrides.extraProps,
    })
  })
  rt.mount()

  const getContainer = () => flatten(rt.get()).find((n) => typeof n.props?.onTouchEnd === 'function')
  const touchAt = (x, y, targetProps = {}) => {
    const c = getContainer()
    const ev = { changedTouches: [{ clientX: x, clientY: y }], target: targetProps }
    c.props.onTouchStart?.({ changedTouches: [{ clientX: x, clientY: y }] })
    now += 30
    c.props.onTouchEnd?.(ev)
  }

  return {
    rt,
    selected,
    queries,
    caretSelectorRef,
    touchAt,
    clickAt(x, y, targetProps = {}) {
      const c = getContainer()
      now += 500 // 越过 400ms 去重窗，模拟纯 click 路径
      c.props.onClick?.({ clientX: x, clientY: y, target: targetProps, stopPropagation() {} })
    },
    setSnap(text, pos) { snap = { text, pos }; rt.rerender() },
    updateProps(next) { snap = { text: next.text, pos: next.pos }; rt.rerender() },
    slotNodes() {
      const c = getContainer()
      return Array.isArray(c?.props.children) ? c.props.children : []
    },
    advance(ms) { rt.advance(ms); now += ms },
    cleanup() { rt.cleanup(); Date.now = origNow },
  }
}

m.test('B1 iOS 点按根因回归：target 是内部节点（id/dataset 全失）⇒ onTouchEnd 视口坐标二维命中，绝不落文末；合成 click 去重', (c) => {
  const h = mountEditor({ text: '0123456789abcdefghijklmnopqrstuvwxyz', pos: 30 })
  try {
    // 文本长度 36；点原文下标 5（字符 '5'，row 0 col 5 ⇒ left=100, width=16, mid=108, top=100..124）
    // 用 id 不匹配的 target 模拟 iOS 内部 sid 节点：id="wxs-internal-99"、无 dataset
    h.touchAt(102, 112, { id: 'wxs-internal-99' })
    c.eq(h.selected[h.selected.length - 1], 5, 'iOS 丢 target 归因时点「5」左半 ⇒ 落点 pos=5（⛔ 旧实现落 36 文末）')
    const countAfterTouch = h.selected.length
    // 30ms 后合成的 click（带 detail 但这里同样带 clientX/Y）不应重复触发
    const cNode = flatten(h.rt.get()).find((n) => typeof n.props?.onClick === 'function')
    cNode.props.onClick({ clientX: 102, clientY: 112, target: { id: 'wxs-internal-99' }, stopPropagation() {} })
    c.eq(h.selected.length, countAfterTouch, 'touchEnd 后 400ms 内的合成 click 被去重（只定位一次）')

    // 纯 click 路径（无触点，越过 400ms）且 target 也无 id：同样按坐标命中「j」（li=19? 换行影响由格池映射为准）
    h.clickAt(108 + 3 * 16 + 2, 112, {})
    const p2 = h.selected[h.selected.length - 1]
    c.ok(typeof p2 === 'number' && p2 >= 2 && p2 <= 5, `纯 click 坐标命中落点在左上方字符附近（pos=${p2}），不是文末 36`)
  } finally {
    h.cleanup()
  }
})

m.test('B2 dataset.slot 与 id 前缀候选可用；空位格 dataset 不劫持；点远离正文的留白保持原光标（0 次回调）', (c) => {
  const text = 'abcdefghij'
  const h = mountEditor({ text, pos: 5 })
  try {
    const slots = h.slotNodes()
    // 找 li 对应原文下标 7 的槽位：用 caretSelectorRef / 静态类名确定 uid 前缀
    c.ok(typeof h.caretSelectorRef.current === 'string' && h.caretSelectorRef.current.startsWith('.'), `caretSelectorRef 是类选择器（${h.caretSelectorRef.current}）`)
    const cls = h.caretSelectorRef.current.slice(1)
    const mCls = /^(.*)-s-(\d+)$/.exec(cls)
    c.ok(!!mCls, `类选择器形如 .<uid>-s-<槽位>（实际 cls=${cls}）`)
    const uid = mCls[1]

    // 每个非空位槽的 data-slot 必须与下标一致；找一个原文第 7 字所在槽位
    const target = slots.find((s) => s.props?.className?.includes(`${uid}-s`) && s.props.children === 'g')
    c.ok(!!target, "渲染树里能找到内容为 g（原文下标 6）的槽位")
    const slotIdx = target.props['data-slot']
    c.eq(target.props.id, `${uid}-${slotIdx}`, '槽位 id 保持 `${uid}-${i}`（M265 锁）')
    // 左半 → pos 7；右半 → pos 8（通过 dataset.slot 直接候选，无需坐标也能中）
    const cNode = flatten(h.rt.get()).find((n) => typeof n.props?.onTouchEnd === 'function')
    cNode.props.onTouchEnd({ changedTouches: [{ clientX: 0, clientY: 0 }], target: { dataset: { slot: String(slotIdx) } } })
    // clientX=0 离矩形太远但候选有效：panelTapBoundary tapX=0 < left ⇒ start
    c.eq(h.selected[h.selected.length - 1], 6, 'dataset.slot 字符串数字解析正确，左半落原文下标 6')

    // 空位槽 dataset.slot 指向空位（li=-1），坐标也在远处 ⇒ 不采纳空位候选，保持原光标
    h.advance(500)
    const before = h.selected.length
    cNode.props.onTouchEnd({ changedTouches: [{ clientX: 3000, clientY: 4000 }], target: { dataset: { slot: String(h.rt._lastView.capacity - 1) } } })
    c.eq(h.selected.length, before, '空位候选 + 坐标远离正文 ⇒ 不触发 onSelectPos（保持当前光标）')
  } finally {
    h.cleanup()
  }
})

m.test('B3 滑动超阈值不挪光标；<Text> 零事件；元素身份缓存与每键 ≤2 格变更不被 D-364 类名改动破坏', (c) => {
  const h = mountEditor({ text: '0123456789abcdefghijklmnopqrstuvwxyz'.repeat(3), pos: 60 })
  try {
    const cont = flatten(h.rt.get()).find((n) => typeof n.props?.onTouchEnd === 'function')
    // 手指按下后滑了 60px 再抬手 ⇒ 视为滚屏，不动光标
    cont.props.onTouchStart({ changedTouches: [{ clientX: 50, clientY: 200 }] })
    h.advance(60)
    cont.props.onTouchEnd({ changedTouches: [{ clientX: 110, clientY: 200 }], target: {} })
    c.eq(h.selected.length, 0, '手指横向滑屏 60px（>12px 阈值）抬手不移动光标')

    const tags = flatten(h.rt.get()).filter((n) => n.type === 'Text')
    c.ok(tags.length > 50 && tags.every((t) => !t.props.onClick && !t.props.onTouchStart && !t.props.onTouchEnd),
      `M18 红线：全部 ${tags.length} 个 <Text> 零点击/触摸事件`)

    // 中段连续删除 15 次：统计每次渲染槽位元素引用复用率（只有 view.changed 对应的元素换了引用）
    let text = '0123456789abcdefghijklmnopqrstuvwxyz'.repeat(3)
    let pos = 60
    for (let step = 0; step < 15; step += 1) {
      const beforeSlots = h.slotNodes()
      const nextText = text.slice(0, pos - 1) + text.slice(pos)
      pos -= 1
      text = nextText
      // 同时驱动 props（无外部 subscribe 时走 fallbackRef，需把 text/pos 作为 props 更新）
      // 用内部 snapshot 不可变更新：这里直接通过组件 props 更新触发重渲染
      h.updateProps({ text, pos })
      const afterSlots = h.slotNodes()
      let sameRef = 0
      for (let i = 0; i < afterSlots.length; i += 1) if (afterSlots[i] === beforeSlots[i]) sameRef += 1
      const changedEls = afterSlots.length - sameRef
      c.ok(changedEls <= 2, `中段第 ${step + 1} 次删除只重建 ${changedEls} 个槽位元素（≤2，静态类名/data-slot 未破坏元素身份缓存）`)
    }
  } finally {
    h.cleanup()
  }
})

/* ==========================================================================================
 * C 组：computeEnterRestoreTop 真值表 + 安卓回车守卫边界（真跑 hook）
 * ======================================================================================== */

m.test('C1 computeEnterRestoreTop 真值表：偏移 <48px 不动、>=48px（含反向）回 baseTop、非有限值不写、下限为 0', (c) => {
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  c.eq(sr.ENTER_JUMP_RESTORE_MIN_PX, 48, '回车跳变阈值 48px（约 2 行，行内 1 行自适应不误判）')
  c.eq(sr.computeEnterRestoreTop(420, 420), null, '位置没动 ⇒ 不写')
  c.eq(sr.computeEnterRestoreTop(396, 420), null, '上移 24px（一行内）⇒ 不写')
  c.eq(sr.computeEnterRestoreTop(444, 420), null, '下移 24px ⇒ 不写')
  c.eq(sr.computeEnterRestoreTop(160, 420), 420, '被平台往上拽走 260px ⇒ 拉回 420')
  c.eq(sr.computeEnterRestoreTop(700, 420), 420, '被往下拽走 280px ⇒ 拉回 420')
  c.eq(sr.computeEnterRestoreTop(160, -10), 0, 'baseTop 异常负值 ⇒ 兜底 0')
  c.eq(sr.computeEnterRestoreTop(NaN, 420), null, 'NaN ⇒ 不写')
})

/** 为回车守卫建独立世界（避免与其它测试共享 hook 状态） */
function createEnterWorld() {
  const core = loadTs(read('src/utils/symbol-dock-core.ts'), {})
  const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const kbListeners = new Set()
  const state = { text: '0123456789abcdefghij', scrollByCalls: [], scrollToCalls: [], kb: null, q: null }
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
    return (() => {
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
      return { kb, q }
    })()
  })
  rt.mount()
  return {
    rt,
    state,
    get: () => rt.get(),
    advance: (ms) => rt.advance(ms),
    emitKeyboard(h) { kbListeners.forEach((cb) => cb({ height: h })); rt.rerender() },
    top: () => state.kb.getScrollTop(),
    cleanup: () => rt.cleanup(),
  }
}

m.test('C2 回车守卫让位边界：键盘收起 / 失焦 / 打开面板 / 程序护栏 / <48px 微动 ⇒ 一律不拉回；含换行的中段替换也触发守卫', (c) => {
  const w = createEnterWorld()
  try {
    const boxSel = '#d270-box'
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.get().q.revealBoxReveal(boxSel)
    w.advance(1500)
    w.emitKeyboard(300)
    w.state.kb.scrollTo(400)
    w.rt.advance(400)
    const baseTop = w.top()
    c.eq(baseTop, 400, '前置滚动位 400')

    // ① 平台微动 20px（<48px）⇒ 三拍零写入
    w.state.text += '\n'
    w.get().q.textareaBridge.onDockInput(w.state.text.length, w.state.text)
    w.rt.advance(30)
    w.state.kb.onScroll({ detail: { scrollTop: baseTop - 20 } })
    w.rt.advance(700)
    c.eq(w.state.scrollToCalls.length, 0, '偏离 20px（<48px）三拍均不写 scrollTo')

    // ② 键盘高度归零（收起键盘）⇒ 即使偏离 260px 也不拉回
    w.state.kb.scrollTo(400)
    w.rt.advance(400)
    w.state.text += '\n'
    w.get().q.textareaBridge.onDockInput(w.state.text.length, w.state.text)
    w.emitKeyboard(0)
    w.rt.advance(20)
    w.state.kb.onScroll({ detail: { scrollTop: 140 } })
    w.rt.advance(700)
    c.eq(w.state.scrollToCalls.length, 0, '键盘收起后偏离 260px 也不拉回（守卫让位）')
    w.emitKeyboard(300)

    // ③ 回车后失焦（onDockBlur）⇒ 定时器清理，后续零拉回
    w.state.kb.scrollTo(400)
    w.rt.advance(400)
    w.state.text += '\n'
    w.get().q.textareaBridge.onDockInput(w.state.text.length, w.state.text)
    w.get().q.textareaBridge.onDockBlur()
    w.state.kb.onScroll({ detail: { scrollTop: 120 } })
    w.rt.advance(800)
    c.eq(w.state.scrollToCalls.length, 0, 'onDockBlur 立即撤销守卫（0 次迟到拉回）')

    // ④ 粘贴/替换文本（前后缀差值含 \n，非纯末尾输入）也走守卫；普通字符插入走原口径（不进守卫）
    // 重新聚焦确保 focusedRef=true、keyboardHeight>0
    w.get().q.textareaBridge.onDockFocus({ detail: { height: 300 } })
    w.rt.advance(700)
    w.state.kb.scrollTo(380)
    w.rt.advance(400)
    w.state.scrollToCalls.length = 0
    w.state.scrollByCalls.length = 0
    const src = w.state.text
    const replaced = src.slice(0, 4) + 'X\nY' + src.slice(6)
    w.state.text = replaced
    w.get().q.textareaBridge.onDockInput(7, replaced) // cursor 谎报为 7
    w.rt.advance(30)
    w.state.kb.onScroll({ detail: { scrollTop: 380 - 150 } })
    w.rt.advance(100)
    c.eq(w.top(), 380, '中段替换选区里含换行符 ⇒ 同样进守卫拉回 baseTop=380（不依赖 cursor）')
    c.eq(w.state.scrollByCalls.length, 0, '回车/含换行替换全程零 scrollBy 盒底轻推')
  } finally {
    w.cleanup()
  }
})

/* ==========================================================================================
 * D 组：源码红线锁（防回潮）
 * ======================================================================================== */

m.test('D1 源码锁：ui/textarea 零改动语义、<Text> 零事件、无文末兜底、无 estimateCaretLine/holdScroll 回潮、守卫无选择器查询与 cursor 依赖', (c) => {
  const ed = bare('src/components/dock-panel-editor.tsx')
  const dock = bare('src/lib/use-symbol-dock.ts')
  const sr = bare('src/lib/scroll-reveal.ts')
  const ta = read('src/components/ui/textarea.tsx')

  c.ok(!ed.includes('onSelectPos(v.text.length)') && !ed.includes('onSelectPos(src.length)'), '组件内绝不出现「兜底 onSelectPos(文本长度)」')
  c.ok(ed.includes('onTouchEnd={handleContainerTouchEnd}') && ed.includes('onClick={handleContainerTap}') && ed.includes('data-slot={i}'),
    'onTouchEnd 主路径 + onClick 兜底 + data-slot 三件套齐在')
  c.ok(ed.includes('selectAll(`.${slotAllClass}`)') && ed.includes('resolvePanelTapSlot'), 'selectAll 实测全部槽位矩形 + 纯函数二维命中')
  c.ok(ed.includes('TOUCH_MOVE_TOLERANCE_PX = 12') && ed.includes('TAP_DEDUP_MS = 400'), '滑屏阈值 12px 与 click 去重 400ms 常量在')
  c.ok(!/setTimeout|setInterval|useState\(/.test(ed), 'DockPanelEditor 自身零定时器、零 useState（文本真相在 store/props）')

  const iGuard = dock.indexOf('const scheduleEnterGuard = useCallback')
  c.ok(iGuard >= 0, 'scheduleEnterGuard 存在')
  const guardBody = dock.slice(iGuard, dock.indexOf('const onDockInputImpl'))
  c.ok(!guardBody.includes('createSelectorQuery') && !guardBody.includes('queryRects'), '回车守卫零选择器查询（不用外框盒底当光标锚点）')
  c.ok(!guardBody.includes('estimateCaretLine') && !guardBody.includes('scrollBy('), '回车守卫不做行估算、不走 scrollBy 盒底轻推')
  c.ok(dock.includes("insertedText.includes('\\n') || insertedText.includes('\\r')"), 'Enter 分支按「差值插入文本含换行符」判定（含中段回车/粘贴换行）')
  c.ok(sr.includes('computeEnterRestoreTop') && !sr.includes('estimateCaretLine') && !sr.includes('export function holdScroll'), 'scroll-reveal 导出 computeEnterRestoreTop 且未请回行估算')
  c.ok(ta.includes('min-h-20 w-full rounded-md border border-input bg-background px-3 py-2') && !ta.includes('D-364'), 'ui/Textarea 保持原样未改')
})

export default m
