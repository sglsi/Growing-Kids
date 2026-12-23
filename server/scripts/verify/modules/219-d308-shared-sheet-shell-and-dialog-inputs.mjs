// 模块 219：D-308 共享弹层壳 BottomSheet / ModalDialog + 首页/复习本弹层收口 + 输入框统一（P-147）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   按《模块化差距排查分析报告-20261223》整改顺序第 1 项「先抽壳」实施：
//   BottomSheet、ModalDialog + 收口 index/subject 的「更多操作 / 选择分类」+ dialog 输入框换 FramedInput。
//   实施中按「基准侧核对」：只用好的替换次的，逐项保留 A/C 类差异化特性。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 共享壳：BottomSheet / ModalDialog 存在且接管遮罩、安全区、stopPropagation；三弹层与两 dialog 已迁移
//   A2 页面收口与差异保留：首页/复习本无内联底部壳；动作项/标题字号/上限/危险字/图片网格各自原样；
//      SubjectPickerSheet badge 形态还原「选择分类」（胶囊行+虚线清除+底部取消），check 形态保留高亮/空态
//   A3 输入框：三处原生 Input → FramedInput，且业务逻辑（canSave / 预览 / onClear）一行未改
//   B1 旧门禁同步：M103（安全区归 BottomSheet）/ M188（SubjectPickerSheet 转共享）/ M124（D-240 注释窗口）
//   C1 文档闭环：P-147 / 台账 D-308 / 报告 / 规则 04 / MEMORY / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M219', 'D-308 共享弹层壳（BottomSheet / ModalDialog）与弹层/输入框收口（P-147）')

const ROOT = path.resolve(process.cwd(), '..')
const BOTTOM = 'src/components/ui/bottom-sheet.tsx'
const MODAL = 'src/components/ui/modal-dialog.tsx'
const ACTION = 'src/components/action-sheet.tsx'
const SUBJECT_SHEET = 'src/components/subject-picker-sheet.tsx'
const FOLDER = 'src/components/folder-picker-sheet.tsx'
const RENAME = 'src/components/rename-dialog.tsx'
const BATCH = 'src/components/batch-rename-dialog.tsx'
const FILTER = 'src/components/filter-header.tsx'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

m.test('A1 共享壳：BottomSheet / ModalDialog 接管遮罩、安全区与阻止冒泡；组件均已迁移', (c) => {
  const bottom = read(BOTTOM)
  c.ok(/export default function BottomSheet\(/.test(bottom), 'BottomSheet 须默认导出')
  c.ok(bottom.includes('export interface BottomSheetProps'), 'BottomSheet 须导出 Props 类型')
  c.ok(bottom.includes('fixed inset-0 flex items-end justify-center'), 'BottomSheet 遮罩须 fixed 贴底居中')
  c.ok(bottom.includes('w-full rounded-t-2xl bg-background'), 'BottomSheet 面板须统一底部抽屉外观')
  c.ok(bottom.includes('16 + getSafeAreaInsets().bottom'), 'BottomSheet 须统一让开 iOS 底部安全区')
  c.ok(bottom.includes('stopPropagation'), 'BottomSheet 面板内须阻止冒泡（点面板不关闭）')
  c.ok(/zIndex\s*=\s*200/.test(bottom), 'BottomSheet 默认层级须为 200（压过底部悬浮条与固定头）')
  c.ok(/maxHeight/.test(bottom) && /className/.test(bottom), 'BottomSheet 须允许调用方传 maxHeight / className（保留各弹层密度差异）')

  const modal = read(MODAL)
  c.ok(/export default function ModalDialog\(/.test(modal), 'ModalDialog 须默认导出')
  c.ok(modal.includes('alignItems') && modal.includes('justifyContent'), 'ModalDialog 须居中布局')
  c.ok(modal.includes('stopPropagation'), 'ModalDialog 卡片内须阻止冒泡')
  c.ok(modal.includes('rgba(0,0,0,0.45)'), 'ModalDialog 遮罩沿用对话框既有遮罩色')
  c.ok(/zIndex\s*=\s*200/.test(modal), 'ModalDialog 默认层级须为 200')

  const action = read(ACTION)
  c.ok(action.includes("from '@/components/ui/bottom-sheet'") && action.includes('<BottomSheet'), 'ActionSheet 须基于 BottomSheet')
  c.ok(!action.includes('rounded-t-2xl'), 'ActionSheet 不得再自带手写底部抽屉壳')

  const subj = read(SUBJECT_SHEET)
  c.ok(subj.includes("from '@/components/ui/bottom-sheet'") && subj.includes('<BottomSheet'), 'SubjectPickerSheet 须基于 BottomSheet')
  c.ok(!subj.includes('rounded-t-2xl'), 'SubjectPickerSheet 不得再手写底部抽屉壳')

  const folder = read(FOLDER)
  c.ok(folder.includes("from '@/components/ui/bottom-sheet'") && folder.includes('<BottomSheet'), 'FolderPickerSheet 须基于 BottomSheet')
  c.ok(folder.includes('zIndex={300}'), 'FolderPickerSheet 须保留 zIndex=300（二级抽屉层级不被降级）')
  c.ok(folder.includes('folderTreeRows(folders, excludeId)') && folder.includes('根目录（未归类）'), 'FolderPickerSheet 业务内容不得丢')

  const rename = read(RENAME)
  const batch = read(BATCH)
  c.ok(rename.includes("from '@/components/ui/modal-dialog'") && rename.includes('<ModalDialog'), 'RenameDialog 须基于 ModalDialog')
  c.ok(batch.includes("from '@/components/ui/modal-dialog'") && batch.includes('<ModalDialog'), 'BatchRenameDialog 须基于 ModalDialog')
  c.ok(rename.includes('className="p-5"') && batch.includes('className="p-5"'), '两对话框保留既有 p-5 内边距')
})

m.test('A2 页面收口与差异保留：首页/复习本无内联弹层；各自动作与形态原样保留', (c) => {
  const idx = read(INDEX)
  const subj = read(SUBJECT)
  for (const [name, s] of [['首页', idx], ['复习本', subj]]) {
    c.ok(s.includes("from '@/components/action-sheet'"), `${name}须引入共享 ActionSheet`)
    c.ok(s.includes("from '@/components/subject-picker-sheet'"), `${name}须引入共享 SubjectPickerSheet`)
    c.ok(!s.includes('bg-background rounded-t-2xl p-4'), `${name}不得再手写底部抽屉壳`)
    c.ok(!s.includes('getSafeAreaInsets'), `${name}不再自己算底部安全区（由 BottomSheet 统一负责）`)
    c.ok(/variant="badge"/.test(s) && /title="选择分类"/.test(s), `${name}「选择分类」须用 SubjectPickerSheet 的 badge 形态`)
    c.ok(/<SubjectPickerSheet[\s\S]{0,700}subject/.test(s) && /onSelect=/.test(s), `${name}须把 subjects 与 onSelect 接到共享组件`)
  }

  // 首页：更多操作保留加入/移出复习本分支、标题 text-sm、图片动作网格（不主动 closeMore，与原行为一致）
  c.ok(idx.includes('titleClassName="text-sm"'), '首页「更多操作」标题保留 text-sm')
  c.ok(idx.includes("label: '修改分类'") && idx.includes("'移出复习本'") && idx.includes("'加入复习本'")
    && idx.includes("'删除'"), '首页「更多操作」须保留 修改分类 / 移出或加入复习本 / 删除')
  c.ok(idx.includes("from '@/components/ui/button'") === false, '首页移除不再使用的 Button 引入（内联弹层已删）')
  c.ok(idx.includes("{ label: '删除', icon: <Trash2 size={18} color={DANGER} />"), '首页删除项保留红色垃圾桶图标（不强制红字，保留原差异）')
  c.ok(/onClick=\{\(\) => openEditor\(moreItem, action\)\}/.test(idx), '首页图片动作网格点击行为不得改（原不 closeMore）')
  c.ok(!/IMAGE_ACTIONS\.map/.test(idx.split('{moreItem && (')[0]), '图片动作网格仅在 ActionSheet children 内使用')

  // 复习本：更多操作保留暂停这题、80vh、text-base 默认、危险红字、动作网格后 closeMore
  c.ok(subj.includes('maxHeight="80vh"'), '复习本「更多操作」须保留 80vh 上限')
  c.ok(subj.includes('暂停这题（保留排程）'), '复习本须保留「暂停这题（保留排程）」入口（P-034 / M74）')
  c.ok(subj.includes("label: '移出复习本'") && subj.includes("label: '修改分类'"), '复习本须保留 移出复习本 / 修改分类')
  c.ok(subj.includes("danger: true"), '复习本删除项须保留 danger（红色文字）')
  c.ok(subj.includes("{ openEditor(moreItem, action); closeMore() }"), '复习本图片动作网格点击后须关闭更多操作（原行为）')
  c.ok(!/titleClassName="text-sm"/.test(subj), '复习本「更多操作」标题保持默认 text-base（不跟随首页）')

  // ActionSheet 兼容旧调用 + 扩展项
  const action = read(ACTION)
  c.ok(action.includes('icon?: React.ReactNode') && action.includes('onSelect?: () => void'), 'ActionSheetItem 须支持 icon / onSelect')
  c.ok(/children/.test(action) && /titleClassName/.test(action) && /maxHeight/.test(action), 'ActionSheet 须支持 children / titleClassName / maxHeight')
  c.ok(/onPick\?\.\(i\)/.test(action), 'ActionSheet 须继续兼容 onPick(index) 老调用')
  c.ok(action.includes("it.danger ? 'text-destructive' : 'text-foreground'"), 'ActionSheet danger 项保留 destructive 文字色')

  // SubjectPickerSheet 双形态与高亮不降级
  const picker = read(SUBJECT_SHEET)
  c.ok(/variant\?: 'check' \| 'badge'/.test(picker) && /variant = 'check'/.test(picker), 'SubjectPickerSheet 须支持 check/badge 双形态且默认 check')
  c.ok(picker.includes("from '@/components/subject-badge'"), 'badge 形态须保留 SubjectBadge 胶囊行')
  c.ok(picker.includes('border-dashed border-border') && picker.includes('未分类 / 清除'), 'badge 形态须保留虚线清除行')
  c.ok(picker.includes('Check size={16} color={BRAND_TEXT}') && picker.includes('border-brand-line bg-brand-soft'), 'check 形态须保留当前项高亮与勾选')
  c.ok(picker.includes('currentId = null') && picker.includes("title = '归属学科'"), 'check 形态默认值须保持库内原调用兼容')
})

m.test('A3 输入框统一：三处旧原生 Input → FramedInput，业务与交互不被改动', (c) => {
  for (const [f, name] of [[RENAME, 'RenameDialog'], [BATCH, 'BatchRenameDialog'], [FILTER, 'FilterHeader']]) {
    const s = read(f)
    c.ok(!/from '@tarojs\/components'[^\n]*\bInput\b/.test(s), `${name}不得再直接引入原生 Input`)
    c.ok(!/<Input\b/.test(s), `${name}不得再渲染原生 Input`)
    c.ok(s.includes("from '@/components/ui/framed-input'") && /<FramedInput/.test(s), `${name}须使用 FramedInput`)
  }
  const rename = read(RENAME)
  c.ok(rename.includes('maxlength={maxLength}') && rename.includes('onConfirm={() => { if (canSave) handleConfirm() }}'),
    'RenameDialog 须保留最大长度与回车提交')
  c.ok(rename.includes('await onConfirm(trimmed)'), 'RenameDialog 提交 trim 后的值不变')
  const batch = read(BATCH)
  c.ok(/const canSave = template\.trim\(\)\.length > 0 && unique && !dup && !busy/.test(batch), 'BatchRenameDialog 提交条件不得改')
  c.ok(batch.includes('await onConfirm(template.trim(), names)'), 'BatchRenameDialog 提交已生成名字不得改')
  c.ok(batch.includes('maxlength={80}') && batch.includes('onConfirm={() => { if (canSave) void handleConfirm() }}'),
    'BatchRenameDialog 最大长度与回车提交保留')
  const filter = read(FILTER)
  c.ok(filter.includes('onClear') && filter.includes('onKeywordChange(\'\')'), 'FilterHeader 清空语义与 onClear 优先级保留')
  c.ok(filter.includes('bg-muted px-3 h-9'), 'FilterHeader 保留 bg-muted 搜索胶囊外层')
  c.ok(filter.includes('placeholder={placeholder}') && filter.includes('confirmType="search"'), 'FilterHeader 占位与回车搜索保留')
})

m.test('B1 旧门禁同步：M103 / M188 / M124 已按 D-308 修订（语义不降级）', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  const m103 = mod('103-d144-safe-area-and-draft-exit.mjs')
  c.ok(m103.includes('D-308') && m103.includes('BottomSheet') && m103.includes('不得再手写底部抽屉壳'),
    'M103 C2 须同步 D-308（安全区归 BottomSheet + 页面不得回写内联壳）')
  const m188 = mod('188-d274-doc-files-align-library.mjs')
  c.ok(m188.includes('BottomSheet') && m188.includes('D-308'), 'M188 A4 须同步 BottomSheet 壳')
  c.ok(/SubjectPickerSheet[\s\S]{0,120}共用|不再属于资料库专属动作/.test(m188) && !/BatchProcessSheet', 'SubjectPickerSheet'\]/.test(m188),
    'M188 A5 须说明 SubjectPickerSheet 已转共享，同时仍禁用其余资料库专属动作')
  const m124 = mod('124-p063-p3-efficiency.mjs')
  c.ok(m124.includes('D-240') && /fav\\\.length\[\\s\\S\]\{0,300\}/.test(m124), 'M124 C2 须修正被注释撑爆的跨注释窗口（语义不变）')
})

m.test('C1 文档闭环：P-147 / 台账 D-308 / 报告 / 规则 04 / MEMORY / 日志 / 说明书边界', (c) => {
  const proposal = read('docs/design/method/proposals/P-147-共享弹层壳与弹层输入框收口-D308.md')
  c.ok(proposal.includes('P-147') && proposal.includes('D-308') && proposal.includes('falsifier'), '提案 P-147 须含编号/决策号/falsifier')
  c.ok(proposal.includes('L1') && proposal.includes('L2') && proposal.includes('L3'), '提案须含 L1/L2/L3 判据')
  const dec = read('docs/design/method/decision-log.md')
  c.ok(dec.includes('## D-308') && dec.includes('P-147'), '决策台账须登记 D-308（引用 P-147）')
  const report = read('docs/reports/D-308-共享弹层壳与弹层输入框收口-20261223.md')
  c.ok(report.includes('基准侧核对') && report.includes('M219'), '报告须写明基准侧核对与门禁')
  const rule = read('.workbuddy/memory/rules/04-接口与前端.md')
  c.ok(rule.includes('D-308') && rule.includes('BottomSheet'), '规则 04 须登记 D-308')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(mem.includes('D-308'), 'MEMORY 须登记 D-308')
  const log = read('.workbuddy/memory/2026-12-23.md')
  c.ok(log.includes('D-308') && log.includes('M219'), '当日日志须记录 D-308 与 M219')
})

export default m
