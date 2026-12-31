// 模块 277：D-371 真机黑匣子诊断版（思傅 2026-12-31：D-370 后「两个故障现象依旧，未解决」）
//
// 背景：D-362~D-370 九轮「回车跳屏 / 数学符号→系统键盘落点」修正全都在 JS 滚动层猜测，
// 真机无变化。停止盲改，先交一版**纯诊断**构建：详情页挂「诊」按钮，把关键事件写入内存环形缓冲，
// 一键复制发给开发，用真实事件序列定位（本模块只锁诊断基础设施本身，业务行为零改动）。
//
// 本模块钉死：
//   A. input-trace 模块：带相对时间戳入队 / 环形上限 800 / 循环对象不抛 / 复制文本含构建角标与事件数 / reset 清空；
//   B. 全局注入与面板：dev-trace-panel 把 trace 注入 globalThis.__gkTrace；面板有复制(setClipboardData)/清空/关闭；
//      detail 两条编辑分支各挂一次 <DevTracePanel />；detail 包 page.setData 记录路径与大小、监听 windowResize；
//   C. 埋点覆盖：use-keyboard-avoid（kb.scroll/to/by/reveal）、use-symbol-dock（dock.open/back/back.run/focusAt/input、
//      ta.focus/blur/input/diff、swap.tick/q/write、overlay.tick、probe）、detail（ta.onInput）、answer-solution-editor（ans.onInput）；
//   D. 不破坏可测性/红线：三个业务文件都不 import 'input-trace'（走 globalThis 注入，门禁 mock 加载器不新增依赖）；
//      detail/答案编辑器不接 onLineChange；use-keyboard-avoid 仍无 onScroll 回写 state、无 syncScrollState；
//      use-symbol-dock 仍无 runBeat / KEYBOARD_CARET_CORRECT_BEATS_MS；ui/textarea.tsx 零改动；不触碰 `@/network`。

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

const m = new Module('277', 'D-371 真机黑匣子诊断版：输入/滚动事件采集 + 全局注入 + 详情页诊断面板')

m.test('A1 input-trace 纯函数：时间戳入队、环形上限 800、循环对象不抛、头部带角标与事件数、reset', (c) => {
  const mod = loadTs(read('src/lib/input-trace.ts'), {
    '@tarojs/taro': { default: { getSystemInfoSync: () => ({ platform: 'android', SDKVersion: '3.18.3', model: 'TEST' }), getWindowInfo: () => ({ windowHeight: 700, screenHeight: 800 }) } },
    '@/build-meta': { BUILD_META: { label: 'LABEL-TEST' } },
  })
  mod.traceReset()
  mod.trace('a', { x: 1 })
  const cyc = {}
  cyc.self = cyc
  mod.trace('b', cyc)
  const txt = mod.traceCopyText()
  c.ok(txt.startsWith('# gk-trace LABEL-TEST'), '头部第一段是构建角标（真机回传据此确认版本）')
  c.ok(txt.includes('android/TEST') && txt.includes('SDK 3.18.3') && txt.includes('events=2'), '头部含平台/型号/SDK/事件数')
  c.ok(/\n\d+ a \{"x":1\}/.test(txt), '事件带毫秒相对时间戳与 JSON 负载')
  c.ok(txt.includes('b [unserializable]'), '循环引用不抛，退化为标记串')
  for (let i = 0; i < 900; i++) mod.trace('n', { i })
  c.eq(mod.traceCopyText().split('\n').length - 1, 800, '环形缓冲上限 800 条（丢最旧）')
  mod.traceReset()
  c.ok(mod.traceCopyText().includes('events=0'), 'reset 清空事件')
})

m.test('B1 面板与注入：globalThis.__gkTrace = trace；复制 setClipboardData / 清空 traceReset / 关闭；仅打开后面板才轮询', (c) => {
  const panel = read('src/components/dev-trace-panel.tsx')
  c.ok(panel.includes('__gkTrace') && panel.includes('= trace') && panel.includes('__gkTraceText'), '模块加载即把 trace/读文本挂到 globalThis（业务 hook 靠它埋点，零 import）')
  c.ok(panel.includes('setClipboardData') && panel.includes('traceCopyText()'), '复制按钮把全文写剪贴板')
  c.ok(panel.includes('traceReset()'), '清空按钮调用 traceReset')
  c.ok(panel.includes("if (!open) return") && panel.includes('setInterval'), '面板收起不轮询（仅打开后 700ms 刷新）')
  c.ok(panel.includes('>诊<'), '悬浮入口是 28px「诊」小按钮，尽量不挡操作')
})

m.test('B2 详情页挂载与页面级采集：两条编辑分支各挂一次 DevTracePanel；setData 包装记录键数与大小；windowResize', (c) => {
  const detail = read('src/pages/detail/index.tsx')
  c.eq((detail.match(/<DevTracePanel \/>/g) || []).length, 2, '图片条目分支与普通分支各挂一次')
  c.ok(detail.includes("tr('sd'") && detail.includes('orig.call(this, data, cb)'), 'page.setData 包装后原样透传（不改变行为）')
  c.ok(detail.includes("tr('win.resize'"), '监听 windowResize（看键盘是否改变 windowHeight）')
  c.ok(detail.includes("tr('ta.onInput'") && detail.includes("tr('page.mount'"), '输入框 onInput 与页面挂载都入队')
  c.ok(!detail.includes('onLineChange'), '不接 onLineChange（M268 源码锁保持）')
  c.ok(!detail.includes('setTraceMeta'), '元信息改为复制时现读（页面不新增导入）')
})

m.test('C1 use-keyboard-avoid 埋点：kb.scroll / kb.to / kb.by / kb.reveal / kb.h / kb.overlay / kb.evt，经本地 tr() 不 import', (c) => {
  const kb = read('src/lib/use-keyboard-avoid.ts')
  for (const tag of ["tr('kb.scroll'", "tr('kb.to'", "tr('kb.by'", "tr('kb.reveal'", "tr('kb.rep'", "tr('kb.overlay'", "tr('kb.evt'"]) {
    c.ok(kb.includes(tag), '含埋点 ' + tag)
  }
  c.ok(kb.includes("globalThis as unknown as { __gkTrace?") && !kb.includes('input-trace'), 'tr() 读 globalThis，不 import input-trace（门禁 mock 零新增依赖）')
})

m.test('C2 use-symbol-dock 埋点：面板开/切回/回焦/输入/切换单次校正/占位释放/打字探针', (c) => {
  const dock = read('src/lib/use-symbol-dock.ts')
  for (const tag of ["tr('dock.open'", "tr('dock.back'", "tr('dock.back.run'", "tr('dock.focusAt'", "tr('ta.focus'", "tr('ta.blur'", "tr('ta.input'", "tr('ta.diff'", "tr('swap.tick'", "tr('swap.q'", "tr('swap.write'", "tr('overlay.tick'", "tr('probe'", "tr('reveal.center'"]) {
    c.ok(dock.includes(tag), '含埋点 ' + tag)
  }
  c.ok(dock.includes("globalThis as unknown as { __gkTrace?") && !dock.includes('input-trace'), 'tr() 读 globalThis，不 import input-trace')
})

m.test('C3 答案框埋点：answer-solution-editor 的 ans.onInput（含尾部字符，用于识别回车）', (c) => {
  const sol = read('src/components/answer-solution-editor.tsx')
  c.ok(sol.includes("tr('ans.onInput'") && sol.includes('tail: e.detail.value.slice(-2)'), '记录长度/光标/尾两字符')
  c.ok(sol.includes("globalThis as unknown as { __gkTrace?") && !sol.includes('input-trace'), '同样走 globalThis，不 import')
  c.ok(!sol.includes('onLineChange'), '不接 onLineChange（M268 源码锁保持）')
})

m.test('D1 红线不回潮：onScroll 仍零回写、无 runBeat/五拍、无回车回拽；ui/textarea.tsx 零改动', (c) => {
  const bareOf = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const kb = bareOf('src/lib/use-keyboard-avoid.ts')
  const dock = bareOf('src/lib/use-symbol-dock.ts')
  const ta = read('src/components/ui/textarea.tsx')
  c.ok(!/onScroll[\s\S]{0,1800}setScrollTop\(/.test(kb), 'onScroll 仍不写 scrollTop state')
  c.ok(!kb.includes('syncScrollState') && !kb.includes('scrollSyncTimerRef') && !kb.includes('holdScroll'), 'D-362/D-369 回写与 holdScroll 未请回')
  const kbSwap = dock.slice(dock.indexOf('const scheduleKeyboardCaretCorrect'), dock.indexOf('const publishPanel'))
  c.ok(kbSwap.length > 200 && !kbSwap.includes('runBeat') && !dock.includes('KEYBOARD_CARET_CORRECT_BEATS_MS') && !dock.includes('KEYBOARD_CORRECT_MAX_WRITES'), '键盘侧仍旧单次写入口径（面板侧 D-366 runBeat 保留）')
  c.ok(dock.includes('KEYBOARD_CARET_CORRECT_FIRST_MS = 720') && dock.includes('SWITCH_NATIVE_MIN_HEIGHT_RATIO = 0.4'), 'D-370 常量保留（首查 720 为 D-372 调整）')
  c.ok(!ta.includes('D-371') && !ta.includes('__gkTrace') && !ta.includes('input-trace'), 'ui/textarea.tsx 零埋点零改动')
})

m.test('C4 D-374 kb.scroll 采样降噪：u/p 标志变化 / 方向反转 / 250ms 周期才入队；业务滚动状态仍每帧更新', (c) => {
  const src = read('src/lib/use-keyboard-avoid.ts')
  c.ok(src.includes('export const SCROLL_TRACE_SAMPLE_MS = 250'), '采样周期常量 SCROLL_TRACE_SAMPLE_MS = 250')
  const reactMock = {
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useCallback: (fn) => fn,
    useEffect: () => {},
  }
  const mod = loadTs(src, {
    react: reactMock,
    '@tarojs/taro': { default: {} },
    './scroll-reveal': { computeRevealScroll: () => ({ scrollTop: 0, changed: false }) },
  })
  const events = []
  const prevTrace = globalThis.__gkTrace
  const origNow = Date.now
  globalThis.__gkTrace = (tag, data) => { if (tag === 'kb.scroll') events.push(data) }
  let t = 10000
  Date.now = () => t
  try {
    const kb = mod.useKeyboardAvoid(120)
    // 1) 同向连续拖动 12 帧 × 30ms（360ms）：只记 2 条（首帧 + 250ms 周期帧），旧口径 12 条
    for (let i = 0; i < 12; i++) {
      t += 30
      kb.onScroll({ detail: { scrollTop: 100 + i * 20 } })
    }
    c.eq(events.length, 2, '12 帧同向连续滚动（360ms）只入队 2 条（首帧 + 周期帧）')
    c.ok(events[0].top === 100 && events[0].u === 0 && events[0].p === 0, '首帧必记（flags 由空变化）')
    c.ok(events[1].top === 280, '其后按 250ms 周期采样（第 10 帧 t=10300，距首帧 270ms）')
    // 2) 方向反转：立即入队
    t += 30
    kb.onScroll({ detail: { scrollTop: 280 } })
    c.eq(events.length, 3, '方向反转立即入队（不等 250ms）')
    c.eq(events[2].top, 280, '反转那条是当帧位置')
    // 3) 用户触点后滚动：u 标志 0→1 立即入队
    kb.markUserTouch()
    t += 30
    kb.onScroll({ detail: { scrollTop: 260 } })
    c.eq(events.length, 4, 'u 标志变化立即入队')
    c.eq(events[3].u, 1, '该条 u=1')
    // 4) 同向 30ms 帧不再入队
    t += 30
    kb.onScroll({ detail: { scrollTop: 240 } })
    c.eq(events.length, 4, '标志/方向未变且距上次 <250ms 不入队')
    // 5) 再过 250ms 周期帧入队
    t += 260
    kb.onScroll({ detail: { scrollTop: 220 } })
    c.eq(events.length, 5, '距上次 ≥250ms 的周期帧入队')
    c.eq(events[4].top, 220, '周期帧位置为当帧值')
    // 6) 降噪不碰业务：原生位置 ref 仍逐帧更新
    c.eq(kb.getNativeScrollTop(), 220, 'getNativeScrollTop 反映最后一帧（业务状态不吃采样）')
    c.ok(src.indexOf('nativeTopRef.current = top') < src.indexOf('const prog = now < programmaticScrollUntilRef.current'), '业务状态更新在采样闸门之前')
  } finally {
    Date.now = origNow
    globalThis.__gkTrace = prevTrace
  }
})

export default m
