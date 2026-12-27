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

m.test('仿真 4：blur 先于 tap 到达（桥乱序）→ 120ms 兜底用刚记录的 blur cursor 作基准', async (c) => {
  const h = createHarness('ios')
  try {
    h.blur(8) // blur 先于 tap：正常分支记录 live.current=8
    h.nudge(1, TEXT)
    h.advance(119)
    c.ok(h.caret().focus === false, '120ms 兜底前尚未结算')
    h.advance(1) // t=120：兜底用 live.current=8 → target=9，启动 280ms 回焦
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
