// 模块 264：D-357 面板态自绘文本视图（取代镜像覆盖层）
//
// 锁定契约（思傅 2026-12-29 安卓手机实测反馈 + 拍板「面板态换成自绘文本视图」）：
// 1. 面板态不再在原生 textarea 上叠镜像层（真机：只能看到镜像层、点击误差大、边缘漏字、光标不显示）；
//    改为打开面板时原生输入框让位给 `DockPanelEditor` —— 同一时刻只有一份文字、没有层叠。
// 2. 自绘视图把「文本 + 光标」摊平成定长单元格（D-362 修订）：光标自己就是一格（品牌色加粗竖线字形），
//    单元格数组长度与顺序在编辑期间恒定（否则 Taro 重发整段 cn 数组，单次 setData 达 15.8KB）；
//    点字符按左右半区落点（字符级精度，不做像素坐标反算，折行交给排版引擎）。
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

const m = new Module('M264', 'D-357/D-362 面板态自绘文本视图：定长单元格（文本+光标格）、点击落点、三处条件替换、面板编辑零原生属性')

m.test('A1 buildPanelCells：文本 + 光标摊平成定长单元格（换行转 \\n 格、空格/制表符转不换行显示、代理对不拆、光标格随锚点插入）', (c) => {
  const text = 'ab c\n\n\t😀x'
  const cells = layout.buildPanelCells(text, 0)
  c.eq(cells.length, 10, '单元格数 = 码点字符数 + 1 个光标格')
  c.eq(cells[0].caret, true, 'pos 0 时第 0 格就是光标格')
  c.eq(cells[0].ch, layout.PANEL_CARET_GLYPH, '光标格显示光标字形')
  c.eq(cells[1].ch, 'a', '其后是首字符')
  c.eq(cells[3].ch, '\u00A0', '空格转不换行空格，避免被排版折叠')
  c.eq(cells[4].ch, 'c', '普通字符原样')
  c.eq(cells[5].ch, '\n', '换行符本身就是一个换行格（不再按行切块）')
  c.eq(cells[6].ch, '\n', '连续空行各占一格')
  c.eq(cells[7].ch, '\u00A0\u00A0\u00A0\u00A0', '制表符展开为 4 个不换行空格')
  c.eq(cells[8].ch, '😀', '代理对作为单个单元格')
  c.eq(cells[8].start, 7, 'emoji 单元格起始下标对齐原文')
  c.eq(cells[8].end, 9, 'emoji 单元格结束下标占 2 个 UTF-16 码元')
  c.eq(cells[9].ch, 'x', 'emoji 之后的字符下标仍对齐原文')
  c.eq(cells[9].start, 9, 'x 起始下标 9')
  c.eq(cells.filter((x) => x.caret).length, 1, '整篇只有 1 个光标格')

  const crlf = layout.buildPanelCells('a\r\nb', 1)
  c.eq(crlf.length, 4, 'a + 光标 + \\r\\n 格 + b')
  c.eq(crlf[1].caret, true, '锚点 1 时第 1 格是光标格')
  c.eq(crlf[2].ch, '\n', '\\r\\n 归一为单个换行格（不额外多一格）')
  c.eq(crlf[2].start, 1, 'CRLF 格起始下标 1')
  c.eq(crlf[2].end, 3, 'CRLF 格跨 \\r\\n 两个码元')

  const cr = layout.buildPanelCells('a\rb', 0)
  c.eq(cr[2].ch, '\n', '单独的 \\r 也归一为换行格')
  c.eq(cr[2].end, 2, '单个 \\r 只占一个码元')

  const empty = layout.buildPanelCells('', 0)
  c.eq(empty.length, 1, '空文本仍有 1 个单元格（光标格）')
  c.eq(empty[0].caret, true, '空文本唯一一格是光标格')
  c.eq(empty[0].start, 0, '空文本光标格锚点 0')

  const tail = layout.buildPanelCells('abc', 3)
  c.eq(tail.length, 4, '锚点在末尾时末尾补光标格')
  c.eq(tail[3].caret, true, '末尾格是光标格')
  c.eq(tail[3].start, 3, '末尾光标格锚点 = 文本长度')
  c.eq(layout.buildPanelCells('abc', 999).findIndex((x) => x.caret), 3, '越界锚点夹到文本末')
  c.eq(layout.buildPanelCells('abc', -5).findIndex((x) => x.caret), 0, '负锚点夹到文本首')
  const emoji = layout.buildPanelCells('😀x', 1)
  c.eq(emoji.findIndex((x) => x.caret), 1, '锚点落在代理对中间时吸附到下一个字符边界（不劈开 emoji）')
  c.eq(emoji[1].start, 2, '吸附后的光标锚点是真实码点边界 2')
})

m.test('A2 panelTapBoundary：字符左/右半区决定落在字符前/后（拿不到坐标不猜）', (c) => {
  c.eq(layout.panelTapBoundary(99, 80, 40, 10, 11), 10, '中线左侧落字符前')
  c.eq(layout.panelTapBoundary(100, 80, 40, 10, 11), 11, '正好中线落字符后')
  c.eq(layout.panelTapBoundary(120, 80, 40, 10, 11), 11, '中线右侧落字符后')
  c.eq(layout.panelTapBoundary(undefined, 80, 40, 10, 13), 10, '拿不到触点坐标兜底落字符前')
  c.eq(layout.panelTapBoundary(95, 80, 0, 10, 11), 10, '测量宽度为 0 兜底落字符前')
  c.eq(layout.panelTapBoundary(95, undefined, 40, 10, 11), 10, '拿不到矩形兜底落字符前')
})

m.test('B1 DockPanelEditor 组件契约（D-362 定长槽位 + D-363 间隙缓冲/元素缓存）：单一层无覆盖、槽位不增删节点、每次按键只重建变化格、光标格随文字流、字符格可点定位、零定时器零聚焦', (c) => {
  const ed = bare('src/components/dock-panel-editor.tsx')
  c.ok(ed.includes('createPanelCellBuffer') && ed.includes('panelTapBoundary'), '必须用间隙缓冲格池渲染单元格，并用 panelTapBoundary 定点击落点')
  c.ok(!ed.includes('buildPanelCells'), 'D-363：视图不再逐字符整体重排（buildPanelCells 只作为格池的对照口径存在于纯函数层）')
  c.ok(!/position:\s*['"](fixed|absolute)['"]/.test(ed), '⛔ 自绘视图不是叠在原生上的覆盖层（无 fixed/absolute）')
  c.ok(!ed.includes('pointerEvents'), '⛔ 无触摸穿透层（整层就是可点的唯一文本视图）')
  c.ok(!ed.includes('<Textarea') && !ed.includes('@/components/ui/textarea') && !ed.includes('DockCaretOverlay'), '⛔ 不嵌套原生 Textarea / 不 import 原生输入框 / 不引用旧覆盖层')
  c.ok(ed.includes('BRAND_TEXT') && ed.includes("fontWeight: 'bold'"), '光标格为品牌色加粗竖线字形（随文字流位置走）')
  c.ok(layout.PANEL_CARET_GLYPH === '|', '光标字形用 ASCII `|`（模拟器实测 `▏` 会按全角豆腐块渲染，宽 16px 把后文顶开）')
  c.ok(ed.includes('whiteSpace') && ed.includes("'pre-wrap'"), '整篇文本在同一个行内流里排版（换行是 \\n 内容格，pre-wrap 保留换行）')
  c.ok(ed.includes('text-base text-foreground') && ed.includes('lineHeight: 1.5'), '排版沿用 text-base + 行高 1.5（与原生内层同字号；D-366 另加 min-w-0/break-all 防横溢出）')
  c.ok(ed.includes('onSelectPos') && ed.includes('Taro.createSelectorQuery') && ed.includes('stopPropagation') && ed.includes('panelTapBoundary'), '字符格点击：按该字符矩形中线算前后落点并阻止冒泡到容器')
  c.ok(ed.includes('onClick={handleContainerTap}') && ed.includes('onTouchEnd={handleContainerTouchEnd}') && ed.includes('target?.id') && ed.includes('dataset?.slot'),
    'M18 合规 + D-364：点击/抬手由外层 <View> 捕获，dataset.slot、target.id 与视口坐标三路解析槽位')
  c.ok(!ed.includes('onSelectPos(v.text.length)') && ed.includes('resolvePanelTapSlot') && ed.includes('selectAll(`'),
    'D-364 铁律：⛔ 点空白/解不出时绝不兜底落文本末尾（真机 iOS 光标钉死文末根因），用 selectAll 实测矩形做坐标命中兜底')
  c.ok(ed.includes('data-slot={i}') && ed.includes('className={`text-base text-foreground ${slotPrefix}-${i} ${slotAllClass}`}'),
    'D-364：槽位挂恒定静态类名与 data-slot（只随槽位下标、不随按键内容变化，不破坏元素身份缓存）')
  c.ok(ed.includes('`.${slotPrefix}-${view.caret}`'), "D-364：caretSelectorRef 交回类选择器（原生 class 必下发，select 类选择器可查）")
  const textTags = ed.match(/<Text\b[\s\S]*?>/g) || []
  c.ok(textTags.every((t) => !/onClick|onTouchStart|onTouchEnd/.test(t)), 'M18 红线：<Text> 一律不绑 onClick/触摸事件（Taro 4.1.9 丢事件）')
  c.ok(layout.PANEL_PAD_CELL === '', 'D-363：空位格是空字符串（零宽空格是软断行机会，会把单词从中间劈开）')
  const ZWSP = String.fromCharCode(0x200b)
  c.ok(!ed.includes(ZWSP) && !/u200b/i.test(ed), '⛔ 视图源码里不存在任何零宽字符（字面量或转义写法都不许）')
  c.ok(layout.CELL_CAPACITY_STEP === 64 && ed.includes('view.capacity'), '容量档位仍为 64、只增不减（容量归格池维护，视图只读 view.capacity）')
  c.ok(!ed.includes('capacityRef'), 'D-363：视图不再自算容量（自算会与格池档位脱节 ⇒ 整段数组重下发）')
  c.ok(ed.includes('view.changed') && ed.includes('slotsRef'), 'D-363：只重建 view.changed 列出的槽位，其余槽位复用同一元素对象（Taro 不再逐格 diff）')
  c.ok(ed.includes('view.rebuilt'), '结构变化（整体重排）时才全量重建槽位；复用元素不得跨越结构变化')
  c.ok(ed.includes('caretSelectorRef'), 'D-363：把当前光标格选择器交回 dock，供切换态实测光标位置做校正')
  const slotsBody = ed.slice(ed.indexOf('const buildSlot'), ed.indexOf('const handleCellTap'))
  c.ok(slotsBody.includes('<Text') && !slotsBody.includes('<View'), '槽位一律是同一个 `<Text>` 组件类型（⛔ 不许把光标格换成 View，否则 Taro 重发整段数组）')
  c.ok(slotsBody.includes('key={`s${i}`}'), '槽位 key 固定为槽位下标（光标移动不换 key、不换序）')
  c.ok(!/setTimeout|setInterval|useState\(/.test(ed), '不持有文本 state、不创建定时器（文本唯一真相源在页面）')
  c.ok(!/focusAt|hideKeyboard|\.focus\(|Taro\.hideKeyboard/.test(ed), '零聚焦零键盘动作')
  c.ok(ed.includes('SHELL_CLASS') && ed.includes('min-h-20 w-full rounded-md border border-input bg-background px-3 py-2'), '外壳沿用 ui/Textarea 同一套壳类名，进出面板位置连续')
  c.ok(ed.includes('className={cn(SHELL_CLASS, className)}') && (ed.includes('style={style}') || ed.includes('...style')), '透传调用方 className/style（minHeight 等与原生框一致；D-366 叠加 flexDirection:column/minWidth:0 防横溢出）')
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
