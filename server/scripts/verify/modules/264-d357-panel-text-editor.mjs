// 模块 264：D-357 面板态自绘文本视图（取代镜像覆盖层）
//
// 锁定契约（思傅 2026-12-29 安卓手机实测反馈 + 拍板「面板态换成自绘文本视图」）：
// 1. 面板态不再在原生 textarea 上叠镜像层（真机：只能看到镜像层、点击误差大、边缘漏字、光标不显示）；
//    改为打开面板时原生输入框让位给 `DockPanelEditor` —— 同一时刻只有一份文字、没有层叠。
// 2. 自绘视图把文本切成行 / 字符 token：光标是排版流里的真实色条（brand 色、4rpx 宽），
//    必然与文字对齐可见；点字符按左右半区落点（字符级精度，不做像素坐标反算，折行交给排版引擎）。
// 3. 面板打开期间不再向原生下发 cursor/focus：面板内插删/回车/微调/点字定位全部只改页面文本 state，
//    不创建定时器、不触发键盘；关闭面板/切回系统键盘由页面 `open` 条件换回原生 `<Textarea>`。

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
  const req = (spec) => {
    if (spec in mocks) return mocks[spec]
    throw new Error(`未 mock 的依赖: ${spec}`)
  }
  new Function('require', 'module', 'exports', js)(req, mod, mod.exports)
  return mod.exports
}

const layout = loadTs(read('src/utils/panel-text-layout.ts'), {})

const m = new Module('M264', 'D-357 面板态自绘文本视图：行/字符 token 排版、光标槽位、点击落点、三处条件替换、面板编辑零原生属性')

m.test('A1 buildPanelLines：按 \\n / \\r\\n 切行、空格与制表符转不换行显示、代理对不拆、空行保留', (c) => {
  const text = 'ab c\n\n\t😀x'
  const lines = layout.buildPanelLines(text)
  c.eq(lines.length, 3, '应有 3 行（含中间空行）')
  c.eq(lines[0].start, 0, '第 0 行起点 0')
  c.eq(lines[0].end, 4, '第 0 行换行符下标 4')
  c.eq(lines[0].chars.length, 4, '第 0 行 4 个字符 token')
  c.eq(lines[0].chars[2].ch, '\u00A0', '空格转不换行空格，避免被排版折叠')
  c.eq(lines[0].chars[2].start, 2, '空格 token 保留原下标 2')
  c.eq(lines[1].start, 5, '空行起点 5（紧接第一个 \\n）')
  c.eq(lines[1].end, 5, '空行 end = start')
  c.eq(lines[1].chars.length, 0, '空行 0 个字符 token')
  c.eq(lines[2].start, 6, '第 2 行起点 6')
  c.eq(lines[2].end, text.length, '最后一行 end = 文本长度')
  c.eq(lines[2].chars[0].ch, '\u00A0\u00A0\u00A0\u00A0', '制表符展开为 4 个不换行空格')
  c.eq(lines[2].chars[1].ch, '😀', '代理对作为单个 token 渲染')
  c.eq(lines[2].chars[1].start, 7, 'emoji token 起始下标 7')
  c.eq(lines[2].chars[1].end, 9, 'emoji token 结束下标 9（占 2 个 UTF-16 码元）')
  c.eq(lines[2].chars[2].start, 9, 'emoji 之后的字符下标仍对齐原文')

  const crlf = layout.buildPanelLines('a\r\nb\r\n')
  c.eq(crlf.length, 3, '\\r\\n 切出 2 行内容 + 末尾空行')
  c.eq(crlf[0].chars.length, 1, 'CRLF 的 \\r 不进入字符 token')
  c.eq(crlf[0].end, 2, 'CRLF 行的 end 指向 \\n 下标 2')
  c.eq(crlf[1].start, 3, '下一行起点跳过 \\r\\n 到 3')
  c.eq(crlf[2].start, 6, '末尾空行起点 = 文本长度')

  const empty = layout.buildPanelLines('')
  c.eq(empty.length, 1, '空文本仍有一行')
  c.eq(empty[0].chars.length, 0, '空文本行 0 字符')
  c.eq(empty[0].start, 0, '空文本行起点 0')
})

m.test('A2 panelCaretSlot：锚点落行/落后槽位（换行前后、代理对吸附到 token 边界）', (c) => {
  const lines = layout.buildPanelLines('ab\ncd')
  const slot = (p) => layout.panelCaretSlot(lines, p)
  c.eq(JSON.stringify(slot(0)), JSON.stringify({ line: 0, charIndex: 0 }), 'pos 0 在第 0 行首')
  c.eq(JSON.stringify(slot(1)), JSON.stringify({ line: 0, charIndex: 1 }), 'pos 1 在 b 前')
  c.eq(JSON.stringify(slot(2)), JSON.stringify({ line: 0, charIndex: 2 }), 'pos 2 = 换行符下标 → 第 0 行末')
  c.eq(JSON.stringify(slot(3)), JSON.stringify({ line: 1, charIndex: 0 }), 'pos 3 = 换行后首字符 → 第 1 行首')
  c.eq(JSON.stringify(slot(4)), JSON.stringify({ line: 1, charIndex: 1 }), 'pos 4 在 d 前')
  c.eq(JSON.stringify(slot(5)), JSON.stringify({ line: 1, charIndex: 2 }), 'pos 5 = 文本末 → 第 1 行末')
  c.eq(JSON.stringify(slot(99)), JSON.stringify({ line: 1, charIndex: 2 }), '越界锚点夹到末行末')
  c.eq(JSON.stringify(slot(-3)), JSON.stringify({ line: 0, charIndex: 0 }), '负数锚点夹到首行首')

  const emoji = layout.buildPanelLines('a😀b')
  c.eq(JSON.stringify(layout.panelCaretSlot(emoji, 2)), JSON.stringify({ line: 0, charIndex: 2 }), '代理对中间下标吸附到 token 边界（不拆半个 emoji）')
  const empty = layout.buildPanelLines('')
  c.eq(JSON.stringify(layout.panelCaretSlot(empty, 0)), JSON.stringify({ line: 0, charIndex: 0 }), '空文本光标槽位为第 0 行第 0 槽')
})

m.test('A3 panelTapBoundary：点字符左半落字符前、右半落字符后；坐标缺失落字符前', (c) => {
  c.eq(layout.panelTapBoundary(99, 80, 40, 10, 11), 10, '中线左侧落字符前')
  c.eq(layout.panelTapBoundary(100, 80, 40, 10, 11), 11, '正好中线落字符后')
  c.eq(layout.panelTapBoundary(120, 80, 40, 10, 11), 11, '中线右侧落字符后')
  c.eq(layout.panelTapBoundary(undefined, 80, 40, 10, 13), 10, '拿不到触点坐标兜底落字符前')
  c.eq(layout.panelTapBoundary(95, 80, 0, 10, 11), 10, '测量宽度为 0 兜底落字符前')
  c.eq(layout.panelTapBoundary(95, undefined, 40, 10, 11), 10, '拿不到矩形兜底落字符前')
})

m.test('B1 DockPanelEditor 组件契约：单一层无覆盖、排版流内真实光标色条、字符 token 可点定位、零定时器零聚焦', (c) => {
  const ed = bare('src/components/dock-panel-editor.tsx')
  c.ok(ed.includes('buildPanelLines') && ed.includes('panelCaretSlot') && ed.includes('panelTapBoundary'), '必须通过纯函数渲染行/字符 token 与光标槽位')
  c.ok(!/position:\s*['"](fixed|absolute)['"]/.test(ed), '⛔ 自绘视图不是叠在原生上的覆盖层（无 fixed/absolute）')
  c.ok(!ed.includes('pointerEvents'), '⛔ 无触摸穿透层（整层就是可点的唯一文本视图）')
  c.ok(!ed.includes('Textarea') && !ed.includes('DockCaretOverlay'), '⛔ 不嵌套原生 Textarea / 不引用旧覆盖层')
  c.ok(ed.includes('BRAND_TEXT') && ed.includes("height: '40rpx'") && ed.includes("width: '4rpx'"), '光标为品牌色真实色条（4rpx 宽、40rpx 高，随 rpx 缩放）')
  c.ok(ed.includes('className="w-full text-base text-foreground"') && ed.includes('lineHeight: 1.5'), '排版沿用 text-base + 行高 1.5（与原生内层同字号）')
  c.ok(ed.includes('onSelectPos') && ed.includes('Taro.createSelectorQuery') && ed.includes('stopPropagation') && ed.includes('panelTapBoundary'), '字符 token 点击：按该字符矩形中线算前后落点并阻止冒泡到整行')
  c.ok(ed.includes('onClick={() => onSelectPos(line.end)}'), '点行尾空白区域落点 = 该行末尾（换行符前）')
  c.ok(ed.includes('\u200B') || ed.includes('\\u200B'), '空行渲染零宽字符保持行高')
  c.ok(!/setTimeout|setInterval|useState\(/.test(ed), '不持有文本 state、不创建定时器（文本唯一真相源在页面）')
  c.ok(!/focusAt|hideKeyboard|\.focus\(|Taro\.hideKeyboard/.test(ed), '零聚焦零键盘动作')
  c.ok(ed.includes('SHELL_CLASS') && ed.includes('min-h-20 w-full rounded-md border border-input bg-background px-3 py-2'), '外壳沿用 ui/Textarea 同一套壳类名，进出面板位置连续')
  c.ok(ed.includes('className={cn(SHELL_CLASS, className)}') && ed.includes('style={style}'), '透传调用方 className/style（minHeight 等与原生框一致）')
  c.ok(ed.includes('placeholder') && ed.includes('text-muted-foreground'), '空文本显示与原生一致的占位提示')

  const ta = bare('src/components/ui/textarea.tsx')
  c.ok(ta.includes('min-h-20 w-full rounded-md border border-input bg-background px-3 py-2'), 'ui/Textarea 壳类名仍是自绘视图抄写的那一串')
  c.ok(!ed.includes('@/components/ui/textarea'), '自绘视图不 import 原生 Textarea（避免误嵌回原生层）')
})

m.test('B2 三处输入框条件替换 + 旧覆盖层彻底删除：open 时自绘视图、否则原生 Textarea', (c) => {
  c.ok(!fs.existsSync(path.join(ROOT, 'src/components/dock-caret-overlay.tsx')), '⛔ 旧镜像覆盖层组件已删除')
  const detail = bare('src/pages/detail/index.tsx')
  const sol = bare('src/components/answer-solution-editor.tsx')
  const memory = bare('src/pages/memory/edit.tsx')
  for (const [name, src] of [['详情页', detail], ['答案编辑器', sol], ['记忆页', memory]]) {
    c.ok(src.includes("import DockPanelEditor from '@/components/dock-panel-editor'"), `${name} 必须引入 DockPanelEditor`)
    c.ok(!src.includes('DockCaretOverlay'), `${name} 不得再引用旧覆盖层`)
    c.ok(!src.includes("style={{ position: 'relative' }}"), `${name} 不再用相对定位包裹层叠覆盖层`)
  }
  c.eq((detail.match(/<DockPanelEditor/g) || []).length, 2, '详情页题干两处都接自绘视图')
  c.eq((detail.match(/qSymbolDock\.open \? \(\s*<DockPanelEditor[\s\S]*?\) : \(\s*<Textarea/g) || []).length, 2, '详情页两处均为面板态 DockPanelEditor / 非面板态原生 Textarea')
  c.eq((detail.match(/text=\{qSymbolDock\.panelText\}/g) || []).length, 2, '详情页两处都传 panelText（实时文本）')
  c.eq((detail.match(/onSelectPos=\{qSymbolDock\.selectPanelPos\}/g) || []).length, 2, '详情页两处都接点字定位回调')
  c.ok(sol.includes('symbolDock?.open ? (') && sol.includes('text={symbolDock.panelText}') && sol.includes('onSelectPos={symbolDock.selectPanelPos}') && sol.includes(') : (\n          <Textarea'), '答案编辑器条件替换并透传 panelText/锚点回调')
  c.ok(memory.includes('contentSymbolDock.open ? (') && memory.includes('text={contentSymbolDock.panelText}') && memory.includes('onSelectPos={contentSymbolDock.selectPanelPos}') && memory.includes(') : (\n          <Textarea'), '记忆页条件替换并透传 panelText/锚点回调')
  c.eq((detail.match(/<Textarea/g) || []).length >= 2, true, '原生 Textarea 保留在非面板分支')
  const layer = bare('src/components/symbol-dock.tsx')
  c.ok(!layer.includes('DockPanelEditor'), '面板层 SymbolDockLayer 不渲染输入区（输入区在页面原位替换）')
})

m.test('B3 useSymbolDock 契约：暴露 selectPanelPos（纯状态、零原生下发）；面板编辑函数不再调 request/focus/keyboard', (c) => {
  const src = bare('src/lib/use-symbol-dock.ts')
  c.ok(/selectPanelPos:\s*\(pos: number\) => void/.test(src), 'SymbolDockController 必须暴露 selectPanelPos')
  c.ok(src.includes('panelText: read()'), 'panelText 继续实时读页面最新文本')
  c.ok(!src.includes('DockCaretOverlay') && !src.includes('panelBoxRect'), '不再残留覆盖层/定位数据引用')
  c.ok(!/\bisIOS\b|platform\s*===|getSystemInfoSync/.test(src), '零平台分支')
  c.ok(!/keyboardDelete|keyboardNewline|keyboardNudge|settleKeyboardOps|enqueueKeyboardOp/.test(src), '键盘态编辑队列/入口保持移除')

  const ins = src.slice(src.indexOf('const insertSymbol = useCallback'), src.indexOf('const deleteInPanel'))
  c.ok(ins.includes('caretRef.current.track(') && !/\.request\(|setTimeout|focusAt|hideKeyboard/.test(ins), 'insertSymbol：纯文本 + track，零原生属性/零定时器/零聚焦')
  const del = src.slice(src.indexOf('const deleteInPanel = useCallback'), src.indexOf('const nudgeInPanel'))
  c.ok(del.includes('.track(') && !/\.request\(|setTimeout|focusAt|hideKeyboard/.test(del), 'deleteInPanel：零原生属性/零定时器/零聚焦')
  const np = src.slice(src.indexOf('const nudgeInPanel = useCallback'), src.indexOf('const selectPanelPos'))
  c.ok(np.includes('.track(') && !/\.request\(|setTimeout|focusAt|hideKeyboard|Taro\./.test(np), 'nudgeInPanel：零原生属性/零定时器/零聚焦')
  const sp = src.slice(src.indexOf('const selectPanelPos = useCallback'), src.indexOf('const backToKeyboard'))
  c.ok(sp.includes('if (!openRef.current) return') && sp.includes('clampDockPos') && sp.includes('commitPanelPos(') && sp.includes('caretRef.current.track('), 'selectPanelPos：仅面板态生效、夹取锚点、commitPanelPos（D-358 快照+延后同步）+ track')
  c.ok(!/\.request\(|setTimeout|focusAt|hideKeyboard|Taro\./.test(sp), 'selectPanelPos：零原生下发/零定时器/零聚焦/零键盘')
  c.ok(src.indexOf('selectPanelPos,') > 0, 'hook 返回对象必须包含 selectPanelPos')
  const os = src.slice(src.indexOf('const openSymbols = useCallback'), src.indexOf('const insertSymbol'))
  c.ok(os.indexOf('reportBottomOverlay(') < os.indexOf('.detach(') && os.indexOf('.detach(') < os.indexOf('hideKeyboard'), 'openSymbols 顺序保持：先占位 → detach → hideKeyboard')
})

export default m
