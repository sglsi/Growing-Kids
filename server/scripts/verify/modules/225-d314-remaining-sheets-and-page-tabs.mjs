// 模块 225：D-314 弹层壳与页切换条剩余收口（BottomSheet 收尾 + BoardTabs labelClass）（P-153）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   模块化差距排查整改顺序 0–6 项（D-307~D-313）已全部落地后复查遗留：
//   ① P0-5 后段（D-308 报告明确留后续）：detail OCR 面板、batch-process-sheet、
//      material-picker、pdf-page-picker 仍各自手写「fixed 遮罩 + rounded-t-2xl 底部面板」；
//   ② P1-3 后段：识别页自动分题多页页签条仍是手写 chip 循环，未走 shared BoardTabs。
//
// ── 基准侧核对（报告 §零 / §4.3）────────────────────────────────────────────
//   P0-5：以 D-308 BottomSheet 为基准（安全区 + stopPropagation + 默认层级 200）；
//         四处迁移保留各自差异：material-picker maxHeight 70% / batch-process 88vh + 忙碌守卫 /
//         pdf-page-picker zIndex 250 + 纯黑遮罩 rgba(0,0,0,0.45) + 纯白面板 #FFFFFF /
//         detail OCR 纯黑遮罩 rgba(0,0,0,0.4) + 68vh + 纵向 flex + overflow hidden。
//         合法例外不硬套壳：image-editor 主界面底部操作条、智能高清无蒙板抽屉（拍板无遮罩）；
//         policy-consent 居中弹窗、filter-header 整页筛选不是底部抽屉。
//   P1-3：三套中两套胶囊条已由 D-311 BoardTabs 统一；识别页自动分题页签条本轮并入 BoardTabs，
//         字号差异用 labelClass 显式传入（text-xs 保留）；缩略图条 #boardPageStrip（D-181 受控居中 +
//         识别状态角标 + ＋续加）是唯一实现且承载识别页业务，留在页面不强行抽 PageStrip。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 共享壳差异参数：BottomSheet 增 overlayColor（默认暖棕 rgba(40,36,30,0.45)，style 可覆盖）
//   A2 四处弹层迁移与差异保留：material-picker / batch-process-sheet / pdf-page-picker /
//      detail renderOcrSheet 全部走 BottomSheet，各自差异与业务一行不丢
//   A3 合法例外保留：image-editor 底部操作条与无蒙板高清抽屉不得强套 BottomSheet
//   A4 页切换条收口：BoardTabs 增 labelClass（默认 text-sm）；识别页 auto 页签条走 BoardTabs
//      且 labelClass 显式保留 text-xs；缩略图条仍在页面且 D-181 受控居中不丢
//   B1 旧门禁同步：M103（detail 安全区归壳）/ M197（页切换条走 BoardTabs）
//   C1 文档闭环：P-153 / 台账 D-314 / 报告 / 规则 04 / MEMORY / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M225', 'D-314 弹层壳与页切换条剩余收口（BottomSheet 收尾 + BoardTabs labelClass，P-153）')

const ROOT = path.resolve(process.cwd(), '..')
const BOTTOM = 'src/components/ui/bottom-sheet.tsx'
const MATERIAL = 'src/components/material-picker.tsx'
const BATCH = 'src/components/batch-process-sheet.tsx'
const PDF_PICK = 'src/components/pdf-page-picker.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const EDITOR = 'src/components/image-editor.tsx'
const SHELL = 'src/components/split-board-shell.tsx'
const RECOG = 'src/pages/recognize/index.tsx'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

m.test('A1 共享壳差异参数：BottomSheet 支持 overlayColor（默认暖棕，调用方可保留纯黑遮罩）', (c) => {
  const b = read(BOTTOM)
  c.ok(b.includes('overlayColor?: string'), 'BottomSheetProps 须增 overlayColor?: string')
  c.ok(b.includes("overlayColor = 'rgba(40,36,30,0.45)'"), 'overlayColor 默认值须为暖棕 rgba(40,36,30,0.45)（与 D-308 既有遮罩色一致）')
  c.ok(b.includes('backgroundColor: overlayColor'), '遮罩 backgroundColor 须使用 overlayColor 参数')
  c.ok(b.includes('zIndex = 200'), 'BottomSheet 默认层级仍为 200')
  c.ok(b.includes('16 + getSafeAreaInsets().bottom'), 'BottomSheet 安全区公式 16 + safe.bottom 不变')
  c.ok(b.includes('...style'), '面板 style 合并顺序不变（调用方可覆盖背景等差异）')
})

m.test('A2 四处弹层迁移 BottomSheet 并保留差异（material-picker / batch-process / pdf-page-picker / detail OCR）', (c) => {
  // material-picker：maxHeight 70% + 文件夹浏览/科目筛选/加载错误空态保留
  const mat = read(MATERIAL)
  c.ok(mat.includes("from '@/components/ui/bottom-sheet'"), 'material-picker 须引入 BottomSheet')
  c.ok(mat.includes('<BottomSheet onClose={onClose} maxHeight="70%">'), 'material-picker 须走 BottomSheet 并保留 maxHeight 70%')
  c.ok(!mat.includes('fixed inset-0') && !mat.includes('rounded-t-2xl'), 'material-picker 不得再手写遮罩/底部面板壳')
  c.ok(mat.includes('folderPathRows(folders, currentFolderId)') && mat.includes('childFolders.length > 0'),
    'material-picker 文件夹浏览（面包屑 + 直属子文件夹）保留')
  c.ok(mat.includes('onClick={() => { onSelect(d); onClose() }}') && mat.includes('setReloadKey((k) => k + 1)'),
    'material-picker 选资料后关闭与失败重试保留')
  c.ok(mat.includes('emptyHint') && mat.includes('加载失败：{error}'), 'material-picker 空态/错误态文案保留')

  // batch-process-sheet：88vh + 忙碌时点遮罩不关闭 + 预览/批量编辑/替换原图保留
  const bat = read(BATCH)
  c.ok(bat.includes("from '@/components/ui/bottom-sheet'"), 'batch-process-sheet 须引入 BottomSheet')
  c.ok(bat.includes('<BottomSheet onClose={() => { if (!busy) onCancel() }} maxHeight="88vh">'),
    'batch-process-sheet 须走 BottomSheet 且保留 88vh 与忙碌守卫')
  c.ok(!bat.includes('fixed inset-0') && !bat.includes('rounded-t-2xl'), 'batch-process-sheet 不得再手写遮罩/底部面板壳')
  c.ok(!bat.includes('getSafeAreaInsets'), 'batch-process-sheet 不再自己算安全区（归 BottomSheet）')
  c.ok(bat.includes("uploadFile(p.editedPath as string, { purpose: 'temp' })")
    && bat.includes("setPreviewError(`手动调整页上传失败：${msg.slice(0, 60)}`)"),
    'batch-process-sheet D-280 调整页上传与失败提示保留')
  c.ok(bat.includes('<PagePreviewViewer') && bat.includes('PROCESS_PRESET_OPTIONS.map'), 'batch-process-sheet 预览查看器与四档预设保留')
  c.ok(bat.includes("maxHeight: '66vh'"), 'batch-process-sheet 滚动区 66vh 保留')

  // pdf-page-picker：zIndex 250 + 纯黑遮罩 + 纯白面板 + 三列网格/按题号定位/加载后续页保留
  const pdf = read(PDF_PICK)
  c.ok(pdf.includes("from '@/components/ui/bottom-sheet'"), 'pdf-page-picker 须引入 BottomSheet')
  c.ok(/<BottomSheet[\s\S]{0,160}zIndex=\{250\}[\s\S]{0,80}overlayColor="rgba\(0,0,0,0\.45\)"[\s\S]{0,120}style=\{\{ backgroundColor: '#FFFFFF' \}\}/.test(pdf),
    'pdf-page-picker 须保留 zIndex 250 / 纯黑遮罩 0.45 / 纯白面板 #FFFFFF')
  c.ok(!pdf.includes('fixed inset-0') && !pdf.includes('absolute left-0 right-0 bottom-0'), 'pdf-page-picker 不得再手写遮罩/底部面板壳')
  c.ok(pdf.includes("width: '33.333%'") && pdf.includes('加载后续页') && pdf.includes('按题号定位'),
    'pdf-page-picker 三列网格 / 加载后续页 / 按题号定位保留')
  c.ok(/e\.stopPropagation\(\)\s*\n\s*onPreview\(p\.url\)/.test(pdf), 'pdf-page-picker 看大图阻止冒泡保留（不误进裁剪）')

  // detail OCR 面板：zIndex 200 + 纯黑遮罩 0.4 + 68vh + 纵向 flex 保留
  const detail = read(DETAIL)
  const sheet = detail.slice(detail.indexOf('const renderOcrSheet'), detail.indexOf('// ---------- P-034'))
  c.ok(detail.includes("from '@/components/ui/bottom-sheet'"), 'detail 须引入 BottomSheet')
  c.ok(/<BottomSheet[\s\S]{0,120}zIndex=\{200\}[\s\S]{0,120}overlayColor="rgba\(0,0,0,0\.4\)"/.test(sheet),
    'detail OCR 面板须走 BottomSheet，保留 zIndex 200 与纯黑遮罩 0.4')
  c.ok(sheet.includes("style={{ height: '68vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}"),
    'detail OCR 面板 68vh + 纵向 flex + overflow hidden 保留')
  c.ok(!sheet.includes("position: 'fixed'") && !sheet.includes('rounded-t-2xl') && !sheet.includes('paddingBottom: getSafeAreaInsets().bottom'),
    'detail OCR 面板不得再手写壳/安全区')
  c.ok(!detail.includes('getSafeAreaInsets'), 'detail 不再直接引用 getSafeAreaInsets（安全区归 BottomSheet 与 bottomBarPadding）')
  c.ok(sheet.includes('识别文字（解答图）') && sheet.includes('WrongqOcrPanel')
    && sheet.includes("onPasteToEntry={(t) => applyOcrText(t, 'append')}")
    && sheet.includes("onReplaceToEntry={(t) => applyOcrText(t, 'replace')}"),
    'detail OCR 面板标题/面板组件/两条写入回调保留')
})

m.test('A3 合法例外保留：image-editor 底部操作条与智能高清无蒙板抽屉不强行套 BottomSheet', (c) => {
  const ed = read(EDITOR)
  c.ok(!ed.includes("from '@/components/ui/bottom-sheet'"), 'image-editor 不得引入 BottomSheet（无蒙板抽屉/主界面操作条不是遮罩弹层）')
  c.ok(ed.includes('无蒙板') && ed.includes('z-[210]'), '智能高清底部抽屉无蒙板拍板说明与层级保留')
  c.ok(ed.includes('bg-card rounded-t-2xl') && ed.includes('88 + getSafeAreaInsets().bottom'),
    'image-editor 主界面底部操作条结构保留（含底部安全区预留）')
})

m.test('A4 页切换条收口：BoardTabs 增 labelClass；识别页 auto 页签条并入，thumbs 缩略图条留页面', (c) => {
  const shell = read(SHELL)
  c.ok(shell.includes("labelClass = 'block text-sm whitespace-nowrap'"), 'BoardTabs 须增 labelClass 参数（默认 text-sm）')
  c.ok(shell.includes('className={labelClass}'), 'BoardTabs 页签文字须使用 labelClass')
  c.ok(!shell.includes('className="block text-sm whitespace-nowrap"'), 'BoardTabs 不得把文字字号写死为 text-sm class')
  c.ok(shell.includes('labelClass?: string'), 'BoardTabs props 类型须声明 labelClass?: string')

  const recog = read(RECOG)
  c.ok(recog.includes("import { BoardTabs } from '@/components/split-board-shell'"),
    '识别页须引入共享 BoardTabs')
  const autoTab = recog.slice(recog.indexOf('autoPages.length > 1 ? ('), recog.indexOf('autoPages.length > 1 ? (') + 900)
  c.ok(/<BoardTabs[\s\S]{0,120}className="w-full mb-2"[\s\S]{0,120}labelClass="block text-xs whitespace-nowrap"/.test(autoTab),
    '识别页 auto 页签条须走 BoardTabs 且显式传 labelClass 保留 text-xs 差异')
  c.ok(autoTab.includes('items={autoPages.map((_, i) => ({')
    && autoTab.includes('key: `auto-page-${i}`')
    && autoTab.includes('label: `第 ${i + 1} 页`')
    && autoTab.includes('active: i === autoActivePage')
    && autoTab.includes('onTap: () => handleSwitchAutoPage(i)'),
    '识别页 auto 页签条项目（key/label/active/onTap）须完整映射到 BoardTabs')
  c.ok(!/<View\s*\n\s*key=\{`auto-page-\$\{i\}`\}/.test(recog), '识别页不得再手写 auto 页签 chip 循环')

  // 缩略图条 #boardPageStrip（thumbs）唯一实现，D-181 受控居中留在页面
  c.ok(recog.includes('id="boardPageStrip"') && recog.includes('scrollLeft={boardScrollLeft}')
    && recog.includes('const centerPageThumb = (i: number) =>'), 'thumbs 缩略图条与 D-181 受控居中保留（不为抽而抽）')
  c.ok(recog.includes('onClick={() => switchPage(i)}') && recog.includes('board-page-thumb-${i}'),
    'thumbs 缩略图条点击切页与角标 id 保留')
})

m.test('B1 旧门禁同步：M103（detail 安全区归 BottomSheet）/ M197（页切换条走 BoardTabs）', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  const m103 = mod('103-d144-safe-area-and-draft-exit.mjs')
  c.ok(m103.includes('D-314') && m103.includes('BottomSheet') && m103.includes('overlayColor'),
    'M103 C2 须同步 D-314（detail OCR 面板壳归 BottomSheet + overlayColor 断言）')
  c.ok(m103.includes("height: '68vh'"), 'M103 仍须锁 68vh 面板高度')
  const m197 = mod('197-d283-multi-page-vlm-box-refine-and-overlay-unify.mjs')
  c.ok(m197.includes('D-314') && m197.includes('BoardTabs') && m197.includes('labelClass'),
    'M197 B5 须同步 D-314（页切换条走 BoardTabs + labelClass 保留 text-xs）')
  const m219 = mod('219-d308-shared-sheet-shell-and-dialog-inputs.mjs')
  c.ok(m219.includes('BottomSheet') && m219.includes('16 + getSafeAreaInsets().bottom'),
    'M219（D-308）断言保持有效：BottomSheet 共享壳契约与安全区公式未被破坏')
})

m.test('C1 文档闭环：P-153 / 台账 D-314 / 报告 / 规则 04 / MEMORY / 当日日志', (c) => {
  const proposal = read('docs/design/method/proposals/P-153-弹层壳与页切换条剩余收口-D314.md')
  c.ok(proposal.includes('P-153') && proposal.includes('D-314') && proposal.includes('falsifier'),
    '提案 P-153 须含编号/决策号/falsifier')
  c.ok(proposal.includes('L1') && proposal.includes('L2') && proposal.includes('L3'), '提案须含 L1/L2/L3 判据')
  c.ok(proposal.includes('BottomSheet') && proposal.includes('BoardTabs'), '提案须写明 BottomSheet 与 BoardTabs 收口')
  const dec = read('docs/design/method/decision-log.md')
  c.ok(dec.includes('## D-314') && dec.includes('P-153'), '决策台账须登记 D-314（引用 P-153）')
  const report = read('docs/reports/D-314-弹层壳与页切换条剩余收口-20261223.md')
  c.ok(report.includes('基准侧核对') && report.includes('M225') && report.includes('未真机'),
    '报告须写明基准侧核对、门禁 M225 与未真机')
  const rule = read('.workbuddy/memory/rules/04-接口与前端.md')
  c.ok(rule.includes('D-314') && rule.includes('BottomSheet') && rule.includes('labelClass'),
    '规则 04 须登记 D-314')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(mem.includes('D-314') && mem.includes('M225'), 'MEMORY 须登记 D-314 与 M225')
  const log = read('.workbuddy/memory/2026-12-23.md')
  c.ok(log.includes('D-314') && log.includes('M225'), '当日日志须记录 D-314 与 M225')
})

export default m
