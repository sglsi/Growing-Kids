// 模块 250：D-344 iOS ← → 微调会话状态机（真编译 use-caret.ts + hooks 替身 + 假时钟仿真）
//
// 背景（思傅 2026-12-27 真机三现象）：挪 0/1/2 格交替、手点位置后从末尾挪、手点新位置后仍按旧位挪。
// 根因：起点用猜测的 live.current + blur 晚于 tap 却被忽略 + 单发 cursor 概率生效。
// 修复：iOS 先等 blur.detail.cursor（失焦前真实光标）定基准 → 280ms 后同批 selection+cursor+focus 回焦。
//
// 本模块 A 组把真实 src/utils/use-caret.ts 编译后用 React hooks 替身驱动，模拟事件顺序断言；
// B 组检查接线与 D-226 护栏（平台判断只在 hook、组件只透传受控 nudgeSel、无触摸摆位）。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M250', 'D-344 iOS 微调会话：blur 真实 cursor 基准 + selection 同批回焦')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const bare = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

/** 用极简 React hooks 运行时把真实 useCaret() 跑起来（每次 setState 标记 dirty，外部 flush 同步重渲染） */
function createHarness(platform = 'ios') {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const loadTs = (code, requireMap) => {
    const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
    const mod = { exports: {} }
    new Function('exports', 'require', 'module', js)(mod.exports, (id) => {
      if (id in requireMap) return requireMap[id]
      throw new Error(`未 mock 的依赖: ${id}`)
    }, mod)
    return mod.exports
  }

  // 假时钟
  let now = 10000
  const timers = []
  let seq = 1
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const origNow = Date.now
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = seq++
    timers.push({ id, at: now + ms, fn })
    return id
  }
  globalThis.clearTimeout = (id) => {
    const i = timers.findIndex((t) => t.id === id)
    if (i >= 0) timers.splice(i, 1)
  }
  Date.now = () => now
  const advance = (ms) => {
    const end = now + ms
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      now = due.at
      timers.splice(timers.indexOf(due), 1)
      due.fn()
      flush()
    }
    now = end
  }

  // hooks 运行时
  let slots = []
  let cursorIdx = 0
  let dirty = false
  let output = null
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
    useCallback(fn) {
      cursorIdx++ // 本仿真不缓存闭包，每次 render 用最新闭包（等价于依赖每次变化）
      return fn
    },
    useEffect(fn) {
      cursorIdx++
      // 仅保存卸载清理函数
      return undefined
    },
  }

  const cd = loadTs(read('src/utils/caret-decision.ts'), {})
  const uc = loadTs(read('src/utils/use-caret.ts'), {
    react: reactShim,
    '@tarojs/taro': { default: { getSystemInfoSync: () => ({ platform }) } },
    './caret-decision': cd,
  })

  function flush() {
    let guard = 0
    do {
      dirty = false
      cursorIdx = 0
      output = uc.useCaret()
      guard++
    } while (dirty && guard < 20)
  }
  flush()

  const cleanup = () => {
    globalThis.setTimeout = origSetTimeout
    globalThis.clearTimeout = origClearTimeout
    Date.now = origNow
  }

  return {
    advance,
    cleanup,
    now: () => now,
    caret: () => output,
    track: (cur, val) => { output.track(cur, val); flush() },
    nudge: (dir, text) => { output.nudge(dir, text); flush() },
    blur: (cur) => { output.blur(cur); flush() },
  }
}

const TEXT = '0123456789abcdefghij' // 长度 20，用下标直接表示期望位置

m.test('仿真 1（治现象②）：用户在位置 5 后点 →，blur 晚于 tap 到达，起点取 blur cursor 而非旧值', async (c) => {
  const h = createHarness('ios')
  try {
    h.caret().track(undefined, TEXT) // 初始 live=-1（模拟刚进页面还没输入过）
    h.nudge(1, TEXT)                 // tap 先发生
    c.ok(h.caret().blurEdge === true && h.caret().focus === false, 'tap 后应立即进入 focus:false 边沿')
    c.ok(h.caret().nudgeSel === -1 && h.caret().cursor === -1, '失焦期 cursor/selection 必须撤为 -1（保证回焦 diff 下发）')
    h.advance(20)                    // 20ms 后 bindblur 到达，带来失焦前真实 cursor=5
    h.blur(5)
    c.ok(h.caret().blurEdge === true && h.caret().focus === false, 'blur 到达不得提前回焦，仍等键盘收起动画')
    h.advance(279)                   // blur 后 299ms（回焦计时 280ms 从 blur 起算，还差一点点）
    // 注意：advance 里 flush 可能在中间步进，补按精确步进验证
    h.caret() // 已是最新
    if (h.caret().focus !== true) {
      h.advance(1) // 正好到 blur 后 280ms
    }
    c.ok(h.caret().focus === true && h.caret().blurEdge === false, '边沿窗口后必须恢复 focus:true')
    c.eq(h.caret().cursor, 6, '回焦批 cursor 必须是 5+1=6')
    c.eq(h.caret().nudgeSel, 6, '回焦批 selection 必须同为 6（selection 通道保底）')
  } finally { h.cleanup() }
})

m.test('仿真 2（治现象③）：微调后用户手点到新位置 12，再点 ← 必须从 12 算而不是旧位置', async (c) => {
  const h = createHarness('ios')
  try {
    h.nudge(1, TEXT); h.advance(20); h.blur(4); h.advance(300) // 先挪一次：4→5
    c.eq(h.caret().cursor, 5, '第一次微调落 5')
    // 用户在已聚焦的原生框里手点到了位置 12（iOS 无 focus 事件、无 input 事件 → live 仍以为在 5）
    h.advance(700) // 等 400ms 撤 cursor/selection 完成
    c.eq(h.caret().cursor, -1, '400ms 后 cursor 应已用过即撤')
    c.eq(h.caret().nudgeSel, -1, '400ms 后 selection 应已撤掉')
    h.nudge(-1, TEXT) // 点 ←
    h.advance(25)
    h.blur(12)        // blur 带来真实位置 12
    h.advance(281)
    c.ok(h.caret().focus === true, '第二次微调键盘必须回来')
    c.eq(h.caret().cursor, 11, '目标必须是新选的 12-1=11，不能是旧 live 的 4')
    c.eq(h.caret().nudgeSel, 11, 'selection 同步落在 11')
  } finally { h.cleanup() }
})

m.test('仿真 3（治现象①）：连点 3 次只落一次回焦、位置精确累加 3 格，不被迟到 blur 回声打乱', async (c) => {
  const h = createHarness('ios')
  try {
    h.nudge(1, TEXT) // t=0，第一次 →
    h.advance(20); h.blur(10) // t=20，base=10 → target=11
    h.advance(20); h.nudge(1, TEXT) // t=40，第二次 →，累加为 12
    h.advance(40); h.nudge(1, TEXT) // t=80，第三次 →，累加为 13（不得重启 280ms 计时）
    h.blur(10) // 迟到的重复 blur 回声（不应把目标拉回 11，也不应取消定时器）
    c.ok(h.caret().focus === false, '回焦前不得偷跑')
    h.advance(220) // t=300，正好距 blur 280ms（若被连点重启计时则此刻不会回焦）
    c.ok(h.caret().focus === true, '回焦计时不得被连点无限推迟')
    c.eq(h.caret().cursor, 13, '三次右移必须精确落在 13')
    // 回焦后余波内再来一次迟到 blur 回声（带旧值 10）：不得把 focused 打回 false
    h.advance(30)
    h.blur(10)
    c.ok(h.caret().focus === true, '回焦后余波内的迟到 blur 回声不得把聚焦状态打回 false')
  } finally { h.cleanup() }
})

m.test('仿真 4：blur 先于 tap 到达（桥乱序）→ 160ms 兜底用刚记录的 blur cursor 作基准', async (c) => {
  const h = createHarness('ios')
  try {
    h.blur(8) // blur 先于 tap：正常分支记录 live.current=8
    h.nudge(1, TEXT)
    h.advance(159)
    c.ok(h.caret().focus === false, '160ms 兜底前尚未结算')
    h.advance(1) // t=160：兜底用 live.current=8 → target=9，启动 280ms 回焦
    h.advance(280)
    c.ok(h.caret().focus === true, '兜底路径也必须回焦')
    c.eq(h.caret().cursor, 9, '乱序场景落点应为 8+1=9')
  } finally { h.cleanup() }
})

m.test('仿真 5：安卓 nudge 走原路径，不进 blurEdge、绝不下发 selection', async (c) => {
  const h = createHarness('android')
  try {
    h.blur(3) // 已知光标在 3
    h.nudge(1, TEXT)
    c.ok(h.caret().blurEdge === false, '安卓不得出现 blurEdge=true')
    c.ok(h.caret().nudgeSel === -1, '安卓不得下发 selection')
    c.eq(h.caret().cursor, 4, '安卓 cursor 应为 4')
    c.ok(h.caret().focus === true, '安卓保持聚焦')
  } finally { h.cleanup() }
})

/* ==================== 参数扫描（B 标准版 Day 1 · D-346） ==================== */

const clampPos = (p, len) => Math.max(0, Math.min(len, p))

/**
 * 按时间线驱动一串微调点击（模拟真实用户：原生的 blur 只在「新会话」失焦一次；
 * 会话中连点不产生新 blur；settled 记录每次 focus：false→true 的回焦落点）。
 * steps: [{ at, dir, value? }]，at 为相对起点毫秒。
 */
function runTaps({ k, staleLive = null, steps, text = TEXT, blurDelay = 20 }) {
  const h = createHarness('ios')
  if (staleLive !== null) h.track(staleLive, undefined)
  let t = 0
  let nativePos = k
  let pending = null // { at, cursor }
  const settled = []
  let prevFocus = h.caret().focus
  const stepTo = (target) => {
    while (t < target) {
      h.advance(1)
      t += 1
      const c = h.caret()
      if (c.focus && !prevFocus) {
        settled.push({ at: t, pos: c.cursor, sel: c.nudgeSel })
        if (c.cursor >= 0) nativePos = c.cursor // 回焦后原生光标落在目标位，下次新会话的 blur 以此为准
      }
      prevFocus = c.focus
    }
  }
  const deliverDue = (until) => {
    while (pending && pending.at <= until) {
      stepTo(pending.at)
      const p = pending
      pending = null
      h.blur(p.cursor)
      prevFocus = h.caret().focus
    }
  }
  for (const st of steps) {
    deliverDue(st.at)
    stepTo(st.at)
    const wasActive = h.caret().blurEdge === true
    h.nudge(st.dir, st.value || text)
    if (!wasActive) pending = { at: t + blurDelay, cursor: nativePos }
  }
  let guard = 0
  while (guard++ < 5000) {
    if (pending) { deliverDue(pending.at); continue }
    if (h.caret().blurEdge === true) { stepTo(t + 1); continue }
    break
  }
  return { h, settled, last: () => settled[settled.length - 1] }
}

m.test('扫描①：手选位置 k∈{0,5,len} 后第 1 次点 ←/→，基准取真实手选位而非过期 live', async (c) => {
  for (const k of [0, 5, TEXT.length]) {
    for (const dir of [-1, 1]) {
      const stale = k === 0 ? 7 : k === TEXT.length ? 3 : 17
      const r = runTaps({ k, staleLive: stale, steps: [{ at: 0, dir }], blurDelay: 20 })
      try {
        const exp = clampPos(k + dir, TEXT.length)
        const last = r.last()
        const tag = `k=${k} dir=${dir}`
        c.ok(!!last, `${tag} 必须有回焦结算`)
        if (last) {
          c.eq(last.pos, exp, `${tag} 回焦 cursor 须为 ${exp}`)
          c.eq(last.sel, exp, `${tag} 回焦 selection 须为 ${exp}`)
        }
      } finally { r.h.cleanup() }
    }
  }
})

m.test('扫描②：连点间隔 δ∈{0,30,80,119,120,121,200,300,600}ms，两次 → 精确净移 2 格', async (c) => {
  for (const delta of [0, 30, 80, 119, 120, 121, 200, 300, 600]) {
    const r = runTaps({
      k: 5,
      staleLive: 18,
      steps: [{ at: 0, dir: 1 }, { at: delta, dir: 1 }],
      blurDelay: 20,
    })
    try {
      c.ok(r.settled.length >= 1 && r.settled.length <= 2, `δ=${delta} 应只产生 1~2 次回焦，实际 ${r.settled.length}`)
      const last = r.last()
      c.eq(last && last.pos, 7, `δ=${delta} 最终落点须为 5+2=7`)
      c.eq(last && last.sel, 7, `δ=${delta} selection 须为 7`)
    } finally { r.h.cleanup() }
  }
})

m.test('扫描③：连点 1/2/3/5 次同向、正反交替 (+1,-1,+1)、边界逐步夹取与跨会话连点', async (c) => {
  const cases = [
    { dirs: [1], gap: 30, k: 5, blur: 20 },
    { dirs: [1, 1], gap: 30, k: 5, blur: 20 },
    { dirs: [1, 1, 1], gap: 30, k: 5, blur: 20 },
    { dirs: [1, 1, 1, 1, 1], gap: 30, k: 5, blur: 20 },
    { dirs: [1, -1, 1], gap: 50, k: 5, blur: 20 },
    { dirs: [1, -1, 1, -1, 1, -1], gap: 50, k: 5, blur: 20 },
    { dirs: [1, 1, -1], gap: 50, k: 19, blur: 20 }, // 19→20→20→19（边界无效按键不累计）
    { dirs: [1, 1, 1], gap: 5, k: 5, blur: 30 }, // 三次都在 blur 前（基准未结算期累积）
    { dirs: [1, 1, 1], gap: 400, k: 5, blur: 20 }, // 每次跨越回焦成新会话
  ]
  for (const t of cases) {
    let exp = t.k
    for (const d of t.dirs) exp = clampPos(exp + d, TEXT.length)
    const steps = t.dirs.map((dir, i) => ({ at: i * t.gap, dir }))
    const r = runTaps({ k: t.k, staleLive: 0, steps, blurDelay: t.blur })
    try {
      const last = r.last()
      const tag = `dirs=${t.dirs.join(',')} gap=${t.gap} k=${t.k}`
      c.ok(!!last, `${tag} 必须有回焦结算`)
      c.eq(last && last.pos, exp, `${tag} 最终落点须为 ${exp}`)
      c.eq(last && last.sel, exp, `${tag} selection 须为 ${exp}`)
      // 任何一次结算都不能跳到范围外（防第 2 次 0 格 / 第 3 次 2 格类跳变）
      for (const s of r.settled) {
        c.ok(s.pos >= 0 && s.pos <= TEXT.length, `${tag} 结算落点越界: ${s.pos}`)
        c.eq(s.pos, s.sel, `${tag} 每次回焦 cursor 与 selection 必须同值`)
      }
    } finally { r.h.cleanup() }
  }
})

m.test('扫描④：blur 延迟 d∈{0,30,100,250,400}ms，晚于兜底仍须用真实 cursor 重锚定且从 blur 起算回焦', async (c) => {
  for (const d of [0, 30, 100, 250, 400]) {
    const r = runTaps({
      k: 5,
      staleLive: 18, // 过期 live：若兜底直接当基准会落 19
      steps: [{ at: 0, dir: 1 }],
      blurDelay: d,
    })
    try {
      c.eq(r.settled.length, 1, `d=${d} 应只结算一次`)
      const last = r.last()
      c.eq(last && last.pos, 6, `d=${d} 落点须为真实手选位 5+1=6（不得从过期 live 起算）`)
      c.eq(last && last.sel, 6, `d=${d} selection 须为 6`)
      c.eq(last && last.at, d + 280, `d=${d} 回焦时刻须为 blur 到达后 280ms`)
    } finally { r.h.cleanup() }
  }
})

m.test('扫描⑤：会话中 value 变长（模拟外部插入）后，长度夹取与后续点击按新文本计算', async (c) => {
  const h = createHarness('ios')
  try {
    h.track(18, undefined) // 过期 live
    h.nudge(1, TEXT) // 旧文本 len=20，光标在末尾 20，+1 待结算
    h.advance(10)
    const grown = `${TEXT}XYZ` // 外部插入 3 字符 → len=23
    h.nudge(1, grown) // 会话中再次点击，带着新 value
    h.advance(20) // t=30
    h.blur(20) // blur 携带失焦前真实 cursor=20（仍在 20）
    h.advance(279) // 回焦在 blur 后 280ms = t=310
    c.ok(h.caret().focus === false, '回焦前仍应为失焦边沿')
    h.advance(1)
    c.ok(h.caret().focus === true, '必须回焦')
    c.eq(h.caret().cursor, 22, '新长度 23 允许 20+2=22（旧长度 20 会被错截成 20）')
    c.eq(h.caret().nudgeSel, 22, 'selection 同步为 22')
  } finally { h.cleanup() }
})

m.test('扫描⑥：回焦后 500ms 余波内的迟到 blur 回声不得二次移动或打回失焦', async (c) => {
  const h = createHarness('ios')
  try {
    h.track(7, undefined)
    h.nudge(1, TEXT) // t=0
    h.advance(20)
    h.blur(5) // 真实手选位 5 → 目标 6
    h.advance(280) // t=300 回焦
    c.ok(h.caret().focus === true, '回焦后 focus 应为 true')
    c.eq(h.caret().cursor, 6, '回焦落点 6')
    h.advance(100) // t=400，在 500ms 余波内
    h.blur(5) // 迟到回声（携带旧 cursor=5）
    c.ok(h.caret().focus === true, '回声不得把 focus 打回 false')
    c.eq(h.caret().cursor, 6, '回声不得二次移动光标')
    c.eq(h.caret().nudgeSel, 6, '回声不得改写 selection')
    h.advance(399) // t=799，仍在余波内（回焦后 499ms）
    h.blur(5)
    c.ok(h.caret().focus === true, '余波最末（499ms）回声仍必须忽略')
  } finally { h.cleanup() }
})

m.test('扫描⑦：回焦 400ms 后 cursor 与 nudgeSel 一起释放为 -1，blurEdge 保持 false', async (c) => {
  const h = createHarness('ios')
  try {
    h.track(7, undefined)
    h.nudge(1, TEXT) // t=0
    h.advance(20)
    h.blur(5) // 目标 6
    h.advance(280) // t=300 回焦
    c.ok(h.caret().focus === true && h.caret().blurEdge === false, '回焦批：focus=true 且 blurEdge=false')
    c.eq(h.caret().cursor, 6, '回焦时 cursor=6')
    c.eq(h.caret().nudgeSel, 6, '回焦时 nudgeSel=6')
    h.advance(399) // t=699
    c.eq(h.caret().cursor, 6, '400ms 前 cursor 仍在')
    c.eq(h.caret().nudgeSel, 6, '400ms 前 selection 仍在')
    h.advance(1) // t=700 释放
    c.eq(h.caret().cursor, -1, '400ms 后 cursor 撤销为 -1')
    c.eq(h.caret().nudgeSel, -1, '400ms 后 nudgeSel 撤销为 -1')
    c.ok(h.caret().blurEdge === false && h.caret().focus === true, '释放后 blurEdge=false、focus 保持 true')
  } finally { h.cleanup() }
})

/* ==================== B 组：源码契约与护栏 ==================== */

m.test('契约：平台判断只在 use-caret.ts；useCaretNudge 不先算位置；组件只透传受控 nudgeSel', async (c) => {
  const caret = bare('src/utils/use-caret.ts')
  const insert = bare('src/lib/use-symbol-insert.ts')
  const ta = bare('src/components/ui/textarea.tsx')
  const detail = read('src/pages/detail/index.tsx')
  const memory = read('src/pages/memory/edit.tsx')
  const sol = read('src/components/answer-solution-editor.tsx')

  c.ok(!/isIOS|getSystemInfoSync/.test(insert) && !/isIOS|getSystemInfoSync/.test(ta), '平台判断只许在 use-caret.ts')
  c.ok(/focusAt:\s*\(pos:\s*number,\s*value\?: string\)\s*=>\s*void/.test(caret), 'focusAt 须恢复两参纯 D-225 签名')
  c.ok(!/selectionStart|selectionEnd/.test(caret.replace(/selectionStart \/ selectionEnd/g, '')) || /nudgeSel/.test(caret), 'use-caret 内用受控状态 nudgeSel 表达选区')
  c.ok(/caret\.nudge\(direction,\s*read\(\)\)/.test(insert), 'useCaretNudge 只委托 caret.nudge')
  c.ok(/typeof nudgeSel === "number" && nudgeSel >= 0 \? \{ selectionStart: nudgeSel, selectionEnd: nudgeSel \} : undefined/.test(ta.replace(/\s+/g, ' ')),
    '组件 selection 只能由受控 nudgeSel 单行透传')
  c.ok(!/onTouchStart|IS_IOS|getSystemInfoSync/.test(ta), '组件仍不得有触摸摆位与平台判断')
  c.eq((detail.match(/nudgeSel=\{[qa]Caret\.nudgeSel\}/g) || []).length, 4, '详情页 4 处输入框须传 nudgeSel')
  c.ok(/nudgeSel=\{contentCaret\.nudgeSel\}/.test(memory) && /nudgeSel=\{nudgeSel\}/.test(sol), '记忆页与答案组件须透传 nudgeSel')
})

m.test('台账：D-344 在场并保留历史条目与诚实边界', async (c) => {
  const log = read('docs/design/method/decision-log.md')
  c.ok(/## D-344/.test(log) && /blur 晚于 `tap`|blur.*晚于.*tap/.test(log), 'D-344 须记录官方 blur 晚于 tap 时序')
  for (const d of ['D-211', 'D-218', 'D-225', 'D-339', 'D-343']) {
    c.ok(log.includes(`## ${d}`), `历史 ${d} 条目不许删`)
  }
})

export default m
