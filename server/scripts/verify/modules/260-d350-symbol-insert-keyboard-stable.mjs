// 模块 260：D-350 插数学符号「不主动收键盘 + 不跳动 + 符号栏不被顶出」验证
//
// 背景（思傅 2026-12-28）：选好光标位置后点数学符号，软键盘隐藏再显示，文本框随键盘收放
// 上下调整位置，上方符号面板跟着跑且长文本时被顶出屏幕，连点输入被打断、易输错。
// 根因：D-225 留下的 hideKeyboard→60ms→focusAt（M162 旧断言锁死）+ blur 立即清零键盘高
// 导致一屏 bottomPadding 瞬间塌陷 + 插符号回焦触发 reveal 重滚 + reveal 只保框不保上方符号栏
// + focusAt 已聚焦 false→true 边沿（D-345 安卓 BUG-03 根因）。
//
// 本模块 A 组真编译 src/utils/use-caret.ts 跑 insertAt 状态；
// B 组真编译 src/lib/use-keyboard-avoid.ts + scroll-reveal.ts 跑 reveal 数值与防顶出夹取；
// C 组锁接线契约。⛔ 真机键盘与光标落点仍需思傅真机验收，本模块绿 ≠ 真机已解决。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M260', 'D-350 插符号不收键盘与防跳/符号栏防顶出')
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
    throw new Error(`M260 未 mock 的依赖: ${id}`)
  }, mod)
  return mod.exports
}

/**
 * 通用 React hooks 替身 + 假时钟运行时。
 * 先建共享 reactShim 对象（编译后的模块持有该引用），再用 factory(reactShim) 加载模块并启动。
 */
function createHookRuntime(taroMock, loadWithReact) {
  let now = 10000
  const timers = []
  let seq = 1
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const origNow = Date.now
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = seq++
    timers.push({ id, at: now + Number(ms || 0), fn })
    return id
  }
  globalThis.clearTimeout = (id) => {
    const i = timers.findIndex((t) => t.id === id)
    if (i >= 0) timers.splice(i, 1)
  }
  Date.now = () => now

  const slots = []
  const mountedEffects = new Set()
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
      cursorIdx++
      return fn
    },
    useEffect(fn) {
      const i = cursorIdx++
      if (!mountedEffects.has(i)) {
        mountedEffects.add(i)
        fn()
      }
      return undefined
    },
  }

  // 先让编译后的 hook 拿到同一个 reactShim 引用，再执行首次渲染
  let hookFn = null
  const runtimeApi = {
    run: (fn) => { hookFn = fn },
    flush: () => {
      let guard = 0
      do {
        dirty = false
        cursorIdx = 0
        output = hookFn(reactShim)
        guard++
      } while (dirty && guard < 20)
    },
    advance: (ms) => {
      const end = now + ms
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        now = due.at
        timers.splice(timers.indexOf(due), 1)
        due.fn()
        runtimeApi.flush()
      }
      now = end
      runtimeApi.flush()
    },
  }

  // factory 返回待执行的 hook 调用函数后，执行首次渲染
  hookFn = loadWithReact(reactShim)
  runtimeApi.flush()

  // act 语义：调用返回对象的任意方法后自动 flush，保证下一次读取拿到最新渲染快照
  const proxiedOut = new Proxy({}, {
    get(_target, prop) {
      const v = output?.[prop]
      if (typeof v !== 'function') return v
      return (...args) => {
        const ret = v(...args)
        runtimeApi.flush()
        return ret
      }
    },
  })

  return {
    out: () => proxiedOut,
    advance: runtimeApi.advance,
    cleanup: () => {
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      Date.now = origNow
    },
  }
}

function createCaretHarness(platform) {
  return createHookRuntime(null, (reactShim) => {
    const cd = loadTs(read('src/utils/caret-decision.ts'), {})
    const uc = loadTs(read('src/utils/use-caret.ts'), {
      react: reactShim,
      '@tarojs/taro': { default: { getSystemInfoSync: () => ({ platform }) } },
      './caret-decision': cd,
    })
    return (shim) => uc.useCaret()
  })
}

function createKbHarness(rects, windowHeight = 800) {
  const kbListeners = new Set()
  const taroMock = {
    onKeyboardHeightChange: (cb) => kbListeners.add(cb),
    offKeyboardHeightChange: (cb) => kbListeners.delete(cb),
    getWindowInfo: () => ({ windowHeight }),
    getSystemInfoSync: () => ({ windowHeight }),
    createSelectorQuery: () => {
      const q = {
        sels: [],
        select(sel) { q.sels.push(sel); return q },
        boundingClientRect() { return q },
        exec(cb) { cb(q.sels.map((s) => rects[s] || null)) },
      }
      return q
    },
  }
  const h = createHookRuntime(taroMock, (reactShim) => {
    const sr = loadTs(read('src/lib/scroll-reveal.ts'), {})
    const mod = loadTs(read('src/lib/use-keyboard-avoid.ts'), {
      react: reactShim,
      '@tarojs/taro': { default: taroMock },
      './scroll-reveal': sr,
    })
    return (shim) => mod.useKeyboardAvoid(120)
  })
  return {
    ...h,
    emitKeyboard: (height) => { kbListeners.forEach((cb) => cb({ height })); h.advance(0) },
  }
}

const TEXT = '0123456789abcdefghij'

m.test('A1 安卓已聚焦插符号：全程不走 focus:false 边沿，cursor 落位且 400ms 用过即撤', async (c) => {
  const h = createCaretHarness('android')
  try {
    h.out().focusAt(5, TEXT)
    h.advance(400)
    c.eq(h.out().focus, true, '前置应为聚焦态')
    const next = TEXT.slice(0, 5) + '×' + TEXT.slice(5)
    h.out().insertAt(6, next)
    c.eq(h.out().focus, true, '插入下发瞬间 focus 必须保持 true')
    for (const step of [1, 5, 14, 10]) {
      h.advance(step)
      c.eq(h.out().focus, true, `插入后推进 ${step}ms 时 focus 不得变 false（BUG-03 根因）`)
    }
    c.eq(h.out().cursor, 6, '插入后 cursor 应落在符号之后（位置 6）')
    c.eq(h.out().quietFocus, true, '插符号回焦保护窗内 quietFocus 应为 true')
    h.advance(500)
    c.eq(h.out().cursor, -1, 'cursor 释放定时器到期后必须撤为 -1（D-225 护栏不破）')
    c.eq(h.out().quietFocus, false, '保护窗 450ms 结束后 quietFocus 必须恢复 false')
  } finally {
    h.cleanup()
  }
})

m.test('A2 安卓已聚焦连点 4 个符号：focus 全程保持 true、光标逐次后移', async (c) => {
  const h = createCaretHarness('android')
  try {
    h.out().focusAt(2, TEXT)
    h.advance(400)
    let cur = TEXT
    let pos = 2
    const seen = []
    for (const sym of ['+', '×', '≤', '√']) {
      cur = cur.slice(0, pos) + sym + cur.slice(pos)
      pos += 1
      h.out().insertAt(pos, cur)
      h.advance(25)
      c.eq(h.out().focus, true, '连点过程中 focus 不允许掉为 false')
      seen.push(h.out().cursor)
    }
    c.eq(JSON.stringify(seen), JSON.stringify([3, 4, 5, 6]), '连点 4 次光标应依次落在 3/4/5/6')
  } finally {
    h.cleanup()
  }
})

m.test('A3 安卓 blur 先到（已失焦）时 insertAt 补回 focus:true 恢复输入态', async (c) => {
  const h = createCaretHarness('android')
  try {
    h.out().focusAt(5, TEXT)
    h.advance(400)
    h.out().blur(5)
    h.advance(0)
    c.eq(h.out().focus, false, 'blur 后应先处于失焦态')
    h.out().insertAt(6, TEXT.slice(0, 5) + '+' + TEXT.slice(5))
    c.eq(h.out().focus, true, 'blur 已发生时 insertAt 必须补回 focus:true')
    c.eq(h.out().cursor, 6, 'blur 后补聚焦也要带目标 cursor=6')
  } finally {
    h.cleanup()
  }
})

m.test('A4 iOS insertAt：回焦批同发 cursor + nudgeSel + focus:true，400ms 同撤且不被连点吞掉', async (c) => {
  const h = createCaretHarness('ios')
  try {
    h.out().focusAt(5, TEXT)
    h.advance(400)
    h.out().insertAt(7, TEXT.slice(0, 6) + '÷' + TEXT.slice(6))
    c.eq(h.out().focus, false, 'iOS 已聚焦时需一次受控失焦边沿定位')
    h.advance(20)
    c.eq(h.out().focus, true, '20ms 后必须回焦 focus:true')
    c.eq(h.out().cursor, 7, 'iOS 回焦 cursor 必须为 7')
    c.eq(h.out().nudgeSel, 7, 'iOS 回焦 selection(nudgeSel) 必须同为 7')
    h.advance(50)
    h.out().insertAt(8, 'a'.repeat(8) + 'x')
    h.advance(20)
    c.eq(h.out().focus, true, '第二次插入仍须回到 focus:true')
    c.eq(h.out().cursor, 8, '第二次插入 cursor 必须落到新位 8')
    c.eq(h.out().nudgeSel, 8, '第二次插入 nudgeSel 必须落到新位 8')
    h.advance(400)
    c.eq(h.out().cursor, -1, '400ms 后 cursor 撤为 -1')
    c.eq(h.out().nudgeSel, -1, '400ms 后 nudgeSel 撤为 -1')
  } finally {
    h.cleanup()
  }
})

m.test('A5 安卓已聚焦 ← → nudge（BUG-03）：全程 focus:true 无 false 边沿、位置逐格准确', async (c) => {
  const h = createCaretHarness('android')
  try {
    h.out().focusAt(5, TEXT)
    h.advance(400)
    for (const dir of [1, 1, -1, 1]) {
      h.out().nudge(dir, TEXT)
      for (const step of [5, 15, 10]) {
        h.advance(step)
        c.eq(h.out().focus, true, '安卓微调连点推进中 focus 不允许变 false（BUG-03）')
      }
      c.eq(h.out().nudgeSel, -1, '安卓 nudge 仍不得下发 selection')
    }
  } finally {
    h.cleanup()
  }
})

m.test('B1 reveal 不带 keepSelector：短框原避让位移逐像素不变（回归保护）', async (c) => {
  const rects = { '#box': { top: 180, bottom: 600, height: 420 } }
  const h = createKbHarness(rects, 800)
  try {
    h.emitKeyboard(340)
    h.out().reveal('#box')
    h.advance(320)
    // desired = 600 - (800 - 340 - 16) = 156；min(156, top=180) = 156
    c.eq(h.out().scrollTop, 156, '原短框 reveal 位移应保持 156px')
  } finally {
    h.cleanup()
  }
})

m.test('B2 reveal 带 keepSelector：位移被符号栏护栏夹取，符号栏不被顶出屏幕', async (c) => {
  const rects = {
    '#box': { top: 180, bottom: 600, height: 420 },
    '#sym': { top: -110, bottom: 100, height: 210 },
  }
  const h = createKbHarness(rects, 800)
  try {
    h.emitKeyboard(340)
    h.out().reveal('#box', { keepSelector: '#sym' })
    h.advance(320)
    // 原 desired=156，但护栏上限 = floor(sym.bottom=100 − REVEAL_KEEP_TOP_GAP=8) = 92
    c.eq(h.out().scrollTop, 92, 'scrollTop 增量必须夹为 92（符号栏底边停在屏幕顶下 8px，而不被推出屏幕）')
  } finally {
    h.cleanup()
  }
})

m.test('B3 keepSelector 不伤害正常避让：符号栏本就在安全位置时位移照旧', async (c) => {
  const rects = {
    '#box': { top: 180, bottom: 600, height: 420 },
    '#sym': { top: 40, bottom: 250, height: 210 },
  }
  const h = createKbHarness(rects, 800)
  try {
    h.emitKeyboard(340)
    h.out().reveal('#box', { keepSelector: '#sym' })
    h.advance(320)
    c.eq(h.out().scrollTop, 156, '符号栏空间充足时不应削减正常 reveal 位移')
  } finally {
    h.cleanup()
  }
})

m.test('B4 真实键盘收起事件 onKeyboardHeightChange(0) 仍立即清零 keyboardHeight 状态', async (c) => {
  const h = createKbHarness({}, 800)
  try {
    h.emitKeyboard(340)
    c.eq(h.out().keyboardHeight, 340, '键盘弹起 340 应被记录')
    h.emitKeyboard(0)
    c.eq(h.out().keyboardHeight, 0, '真实键盘收起事件仍须立即清零，底部不留永久空白')
  } finally {
    h.cleanup()
  }
})

m.test('C1 插符号 hook：无 hideKeyboard、无 Taro 直接调用、走 caret.insertAt', (c) => {
  const ins = bare('src/lib/use-symbol-insert.ts')
  const body = ins.slice(0, ins.indexOf('export function useCaretNudge('))
  c.ok(!/hideKeyboard/.test(body), '⛔ useSymbolInsert 不得再调 hideKeyboard（收放键盘打断连点）')
  c.ok(!/\bTaro\b/.test(body), '插符号模块不应再直接调 Taro API（连 Taro.hideKeyboard 封装也不许）')
  c.ok(/caret\.insertAt\(pos \+ caretOffset, next\)/.test(body), '必须走共享 caret.insertAt 定位')
})

m.test('C2 Textarea 壳：blur 延迟清键盘高、quietFocus 跳过 reveal、内部 state 白名单不破', (c) => {
  const ta = bare('src/components/ui/textarea.tsx')
  c.ok(/KB_BLUR_CLEAR_DELAY_MS\s*=\s*350/.test(ta), 'blur 键盘高延迟清零常量须为 350ms')
  c.ok(/if \(!focusRef\.current\)[\s\S]{0,80}reportKeyboardHeight\?\.\(0\)/.test(ta), '延迟回调内必须确认仍未聚焦才清键盘高')
  c.ok(!/focusRef\.current = false;\s*revealBoxRef/.test(ta), 'handleBlur 不得再立即清零键盘高')
  c.ok(/if \(rb && !quietFocusRef\.current\)/.test(ta), '插符号回焦（quietFocus）时必须跳过 reveal 重滚')
  c.ok(/rb\.keepSelector \? \{ keepSelector: rb\.keepSelector \}/.test(ta), 'keepSelector 须透传给 reveal')
  const states = [...ta.matchAll(/const \[(\w+), set\w+\] = React\.useState/g)].map((x) => x[1])
  c.ok(states.every((s) => s === 'lockMin'), `ui/textarea 内部 state 仍只许 lockMin，实得 ${JSON.stringify(states)}`)
  c.ok(!/IS_IOS|PLATFORM|platform\s*===/.test(ta), 'ui/textarea 不许出现平台分支（D-226）')
})

m.test('C3 五处输入框与 AnswerSolutionEditor 全接线（holdKeyboard / quietFocus / keepSelector）', (c) => {
  const detail = bare('src/pages/detail/index.tsx')
  const memory = bare('src/pages/memory/edit.tsx')
  const sol = bare('src/components/answer-solution-editor.tsx')
  const count = (s, sub) => s.split(sub).length - 1
  c.eq(count(detail, 'quietFocus={qCaret.quietFocus}'), 2, '详情页题干 2 处须接 quietFocus')
  c.eq(count(detail, 'holdKeyboard={qSymOpen}'), 2, '详情页题干 2 处须接 holdKeyboard={qSymOpen}')
  c.eq(count(detail, "keepSelector: '#question-sym-bar'"), 2, '详情页题干 2 处 revealBox 须带符号栏 keepSelector')
  c.eq(count(detail, 'quietFocus={aCaret.quietFocus}'), 2, '详情页答案 2 处须接 quietFocus')
  c.eq(count(detail, 'holdKeyboard={aSymOpen}'), 2, '详情页答案 2 处须接 holdKeyboard={aSymOpen}')
  c.eq(count(detail, "keepSelector: '#answer-sym-bar'"), 2, '详情页答案 2 处 revealBox 须带符号栏 keepSelector')
  c.ok(memory.includes('holdKeyboard={contentSymOpen}') && memory.includes('quietFocus={contentCaret.quietFocus}') && memory.includes("keepSelector: '#memory-sym-bar'"), '记忆页内容框三件套须齐')
  c.ok(sol.includes('id="answer-sym-bar"') && sol.includes('onOpenChange={onSymbolOpenChange}'), 'AnswerSolutionEditor 内符号栏须给 id 与展开回调')
  c.ok(sol.includes('holdKeyboard={holdKeyboard}') && sol.includes('quietFocus={quietFocus}'), 'AnswerSolutionEditor 须把 holdKeyboard/quietFocus 透传给 Textarea')
  const bar = bare('src/components/math-symbol-bar.tsx')
  c.ok(bar.includes('onOpenChange?.(next)') && bar.includes('<View id={id} className="mb-2">'), '符号栏须上报展开状态并挂根 id')
})

export default m
