// 模块 188：D-274 我的文档文件功能对齐资料库（GK-SRS-26 P1/P2/P3）
//
// ── 背景 ────────────────────────────────────────────────────────────────────
//   GK-SRS-26（v1.0）对齐设计：资料库是「素材」的家，我的文档是「成品」的家；
//   两套存储不合并，只把资料库那套文件管理语法原样搬给「我的文档」：
//     P1 标题搜索（只按文件名）+ 清空搜索 + 无结果/空文件夹/空库三态
//     P2 无限层级目录（面包屑 / 子文件夹行 / 新建 / 管理当前目录 / 文件夹 ⋯）、
//        页内菜单（替代两级原生 actionSheet）、共享目录选择抽屉
//     P3 批量栏三按钮（移动到… / 批量命名 / 删除选中）、共享纯函数、文案同步
//   纯前端；后端零改动（parent_id / keyword / move / 删除提升均已存在）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 搜索：docKeyword + placeholder「搜索文件名」+ confirm/清空 + 请求带 keyword
//   A2 目录树：面包屑 folderPathOf + 子文件夹 childFolders + 文件夹 ⋯ 三项 + 删除文案
//   A3 菜单/弹层：页内菜单顺序；不再有 Taro.showActionSheet 嵌套；批量栏三按钮同序
//   A4 共享：两页同时 import folder-tree 与 FolderPickerSheet；不各留一份实现
//   A5 边界：我的文档不出现导入/合成/索引/归属学科/批量处理；只用 document* 接口
//   B1 纯函数：subtreeIds / folderTreeRows 防成环、孤立不丢、folderPathOf 环安全
//   B2 状态：搜索/筛选/切目录清选择；批量失败 toast 含「份失败」不回滚
//   B3 回归：资料库保留搜索/BatchRenameDialog/FolderPickerSheet/childFolders
//   C1 台账：decision-log 含 D-274；P-115 在场；GK-SRS-26 已实施状态

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M188', 'D-274 我的文档文件功能对齐资料库（P1/P2/P3）')

const ROOT = path.resolve(process.cwd(), '..')
const SUBJECT = 'src/pages/subject/index.tsx'
const LIBRARY = 'src/pages/library/index.tsx'
const TREE = 'src/lib/folder-tree.ts'
const PICKER = 'src/components/folder-picker-sheet.tsx'
const SHEET = 'src/components/action-sheet.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSALS = 'docs/design/method/proposals'
const SRS26 = 'docs/design/GK-SRS-26-复习本我的文档文件功能对齐资料库设计.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => {
    const i = l.indexOf('//')
    return i >= 0 ? l.slice(0, i) : l
  })
  .join('\n')

const slice = (s, from, to) => {
  const a = s.indexOf(from)
  if (a < 0) return ''
  const b = s.indexOf(to, a + from.length)
  return b > a ? s.slice(a, b) : ''
}

async function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const src = read(rel)
  const js = ts.transpileModule(src, {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 搜索：标题关键词 + placeholder + 确认/清空 + 请求带 keyword', (c) => {
  const s = stripComments(read(SUBJECT))
  c.ok(/useState\(''\)\s*\/\/\s*D-274|const \[docKeyword, setDocKeyword\] = useState\(''\)/.test(s), '须有 docKeyword 状态')
  c.ok(/placeholder="搜索文件名"/.test(s), 'placeholder 须为「搜索文件名」')
  c.ok(!/搜索资料名称或内容/.test(s), '我的文档搜索框不得抄资料库的「或内容」口径（成品无正文索引）')
  c.ok(/confirmType="search"/.test(s), '搜索框须支持键盘搜索键')
  c.ok(/onConfirm=\{\(\) => applyDocKeyword\(docKeyword\)\}/.test(s), '回车须触发标题搜索')
  c.ok(/onClick=\{\(\) => applyDocKeyword\(''\)\}/.test(s), '清空须触发重置搜索')
  const apply = slice(s, 'const applyDocKeyword =', 'const handleFolderDialogConfirm')
  c.ok(apply.length > 0, 'applyDocKeyword 须存在')
  c.ok(/selDocs\.exit\(\)/.test(apply), '搜索/清空须退出选择态（防跨视图误删）')
  c.ok(/loadDocs\(\{ keyword: next, silent: true \}\)/.test(apply), '搜索须带 keyword 重载')
  const load = slice(read(SUBJECT), 'const loadDocs = async', '// ---------- P-036 D2：我的文档文件夹')
  c.ok(/const kw = \(opts\.keyword !== undefined \? opts\.keyword : docKeyword\)\.trim\(\)/.test(load),
    'loadDocs 须支持显式 keyword 且默认取当前 state（避免闭包旧值）')
  c.ok(/keyword: kw \|\| undefined/.test(load), 'fetchDocuments 请求须透传 keyword')
  c.ok(/keyword: kw \}\)/.test(load), '列表缓存 key 须带 keyword（避免串列表）')
  c.ok(/没有匹配的资料/.test(s) && /清空搜索/.test(s), '无结果须给「没有匹配的资料」+「清空搜索」')
  c.ok(/只按文件名匹配/.test(s), '无结果提示须说明只按文件名匹配')
  c.ok(/这个文件夹还是空的/.test(s) && /回全部资料/.test(s), '空文件夹须给独立空态与「回全部资料」')
  c.ok(/去汇总生成/.test(s), '根目录空库须给「去汇总生成」主动作')
})

m.test('A2 目录树：面包屑 + 子文件夹行 + 文件夹 ⋯ + 删除文案', (c) => {
  const s = stripComments(read(SUBJECT))
  c.ok(/folderPathOf\(docFolders, activeFolder === 'root' \? null : activeFolder\)/.test(s), '面包屑须用 folderPathOf 生成路径')
  c.ok(/childFolders\(docFolders, activeFolder === 'root' \? null : activeFolder\)/.test(s), '子文件夹须用共享 childFolders 过滤排序')
  c.ok(/全部资料/.test(s), '面包屑根节点须写「全部资料」')
  c.ok(/＋ 新建文件夹/.test(s), '须有「＋ 新建文件夹」入口')
  c.ok(/管理当前目录/.test(s), '非根目录须有「管理当前目录」入口')
  c.ok(/createDocumentFolder\(value, activeFolder === 'root' \? null : activeFolder\)/.test(s),
    '新建文件夹须建在当前目录下（activeFolder）')
  const menu = slice(s, 'const FOLDER_MENU_ITEMS', 'const handleFolderMenuPick')
  c.ok(/重命名/.test(menu) && /移动到…/.test(menu) && /删除文件夹/.test(menu), '文件夹 ⋯ 须含 重命名/移动到…/删除文件夹')
  c.ok(/不会删除文件/.test(s), '删除文件夹确认文案须说明不会删除文件')
  c.ok(/移到上一级/.test(s), '删除文件夹确认文案须说明内容移到上一级')
  c.ok(!/文件夹管理/.test(s), '旧的平铺 badge +「文件夹管理」actionSheet 入口须移除')
  c.ok(!/docFolders\.map\(\(f\) => \(/.test(s), '不得再把全部文件夹平铺成 badge')
  c.ok(/goDocFolder\('root'\)/.test(s) && /goDocFolder\(f\.id\)/.test(s), '面包屑/子文件夹点击须走 goDocFolder')
  const del = slice(s, 'const handleFolderDelete =', 'const handleFolderPickerPick =')
  c.ok(/deleteDocumentFolder\(f\.id\)/.test(del), '删除文件夹须调 deleteDocumentFolder')
  c.ok(/if \(activeFolder === f\.id\) setActiveFolder\(f\.parent_id \|\| 'root'\)/.test(del),
    '删当前目录须回到父级（父级不存在回根目录）')
  c.ok(/promoted_docs/.test(del), '删除后 toast 须带提升数量')
})

m.test('A3 菜单/弹层：页内菜单顺序 + 无原生嵌套 + 批量栏三按钮', (c) => {
  const s = stripComments(read(SUBJECT))
  c.ok(!/Taro\.showActionSheet/.test(s), '我的文档不得再用原生 Taro.showActionSheet（两级嵌套会被微信吞）')
  c.ok(/from '@\/components\/action-sheet'/.test(s), '卡片/文件夹菜单须用页内 ActionSheet 组件')
  const items = slice(s, 'const docMenuItems =', 'const handleDocMore')
  c.ok(items.length > 0, 'docMenuItems 须存在')
  const order = ['编辑内容', '重命名', '移动到文件夹…', '删除'].map((k) => items.indexOf(k))
  c.ok(order.every((i) => i >= 0), '卡片 ⋯ 须含 编辑内容/重命名/移动到文件夹…/删除')
  c.ok(order[0] < order[1] && order[1] < order[2] && order[2] < order[3], '卡片 ⋯ 顺序须为 编辑内容?(可编辑)/重命名/移动到文件夹…/删除')
  c.ok(/\/\\\.docx\?\$\/i\.test\(d\.title\)/.test(items), '编辑内容仅对可编辑格式出现')
  const pick = slice(s, 'const handleDocMenuPick =', 'const docSubjectLabel')
  c.ok(/setRenameDoc\(d\)/.test(pick) && /kind: 'doc'/.test(pick) && /handleDocSingleDelete\(d\)/.test(pick),
    '菜单项须落到页内弹层（RenameDialog / FolderPickerSheet / 删除确认）')
  c.ok(/handleDocMore/.test(s) && /setDocMenu\(d\)/.test(s), '卡片 ⋯ 须打开页内菜单')
  c.ok(/<ActionSheet/.test(s), '须渲染 ActionSheet')
  c.ok(/<FolderPickerSheet/.test(s), '须渲染共享 FolderPickerSheet')
  c.ok(/<BatchRenameDialog/.test(s), '须渲染共享 BatchRenameDialog')
  const bar = slice(s, "{view === 'docs' && selDocs.selecting && (", '</BottomActionBar>')
  c.ok(bar.length > 0, '我的文档批量选择底部栏须存在')
  const b1 = bar.indexOf('label="移动到…"')
  const b2 = bar.indexOf('label="批量命名"')
  const b3 = bar.indexOf('label="删除选中"')
  c.ok(b1 >= 0 && b2 >= 0 && b3 >= 0 && b1 < b2 && b2 < b3, '批量栏三按钮顺序须为 移动到… / 批量命名 / 删除选中')
  c.ok(/kind: 'batch'/.test(bar) && /setBatchRenameTargets\(/.test(bar), '移动到… 须走批量目录选择；批量命名须设目标')
})

m.test('A4 共享：两页同引 folder-tree 与 FolderPickerSheet，不各留一份', (c) => {
  const sub = stripComments(read(SUBJECT))
  const lib = stripComments(read(LIBRARY))
  for (const [name, s] of [['我的文档', sub], ['资料库', lib]]) {
    c.ok(/from '@\/lib\/folder-tree'/.test(s), `${name} 须 import @/lib/folder-tree`)
    c.ok(/from '@\/components\/folder-picker-sheet'/.test(s), `${name} 须 import FolderPickerSheet`)
    c.ok(!/function folderTreeRows\s*\(/.test(s), `${name} 不得再保留本地 folderTreeRows 实现`)
    c.ok(!/function subtreeIds\s*\(/.test(s), `${name} 不得再保留本地 subtreeIds 实现`)
  }
  c.ok(/<FolderPickerSheet/.test(lib), '资料库须改用共享 FolderPickerSheet（不再内联抽屉）')
  c.ok(/把「\$\{folderPicker\.name\}」移动到/.test(sub) && /把「\$\{folderPicker\.name\}」移动到/.test(lib),
    '两页抽屉标题文案须一致')
  const picker = read(PICKER)
  c.ok(/folderTreeRows\(folders, excludeId\)/.test(picker), '共享抽屉须用 folderTreeRows 排除子树')
  c.ok(/根目录（未归类）/.test(picker), '共享抽屉须有根目录行')
  // D-308：安全区收口到共享 BottomSheet 壳（FolderPickerSheet 不再是直接写在组件里的公式）
  c.ok(picker.includes("from '@/components/ui/bottom-sheet'"), '共享抽屉须基于 BottomSheet 壳')
  c.ok(read('src/components/ui/bottom-sheet.tsx').includes('getSafeAreaInsets().bottom'),
    '共享 BottomSheet 须让开 iOS 安全区')
  c.ok(read(SHEET).includes("from '@/components/ui/bottom-sheet'"), '页内菜单须基于 BottomSheet（安全区由壳负责）')
  const tree = read(TREE)
  c.ok(/export function folderPathOf/.test(tree) && /export function subtreeIds/.test(tree)
    && /export function childFolders/.test(tree) && /export function folderTreeRows/.test(tree),
    'folder-tree 须导出 4 个纯函数')
  c.ok(!/from '@tarojs|from 'react'/.test(tree), 'folder-tree 须零依赖（可被门禁编译真跑）')
})

m.test('A5 边界：我的文档不出现资料库专属动作，只用 document* 接口', (c) => {
  const s = stripComments(read(SUBJECT))
  // D-308：SubjectPickerSheet 已扩为首页/复习本/资料库共用的学科选择组件（badge/check 两形态），
  // 不再属于资料库专属动作，故从禁用名单移除；其余资料库专属动作仍严格禁止。
  const banned = ['建立索引', '归属学科', '多图合成', '批量处理', '导入文件', '选择图片', '选择文档',
    'reindexLibraryDoc', 'uploadFile', 'combineLibraryImages', 'BatchProcessSheet']
  for (const w of banned) c.ok(!s.includes(w), `我的文档视图不得出现资料库专属动作：${w}`)
  c.ok(!/moveLibraryDocToFolder|moveLibraryFolder|fetchLibraryFolders/.test(s), '我的文档不得调用 library 文件夹接口')
  c.ok(/moveDocumentToFolder/.test(s) && /moveDocumentFolder/.test(s) && /deleteDocumentFolder/.test(s),
    '须使用 document* 文件夹接口')
  c.ok(/from '@\/components\/folder-picker-sheet'/.test(s) && !/from '@\/pages\/library/.test(s),
    '只能复用共享 FolderPickerSheet，不得引资料库页面')
  c.ok(/subject_scope === 'mixed'/.test(s) && !/updateDocument\(.*subject_id/.test(s),
    '成品学科保持只读（导出时自动判定）')
})

m.test('B1 纯函数：subtreeIds / folderTreeRows 防成环、孤立不丢、folderPathOf 环安全', async (c) => {
  const { folderPathOf, subtreeIds, childFolders, folderTreeRows } = await loadTs(TREE, 'm188-tree')
  const folders = [
    { id: 'a', name: '期中复习', parent_id: null },
    { id: 'b', name: '模拟卷', parent_id: 'a' },
    { id: 'c', name: '压轴题', parent_id: 'b' },
    { id: 'd', name: '专项', parent_id: 'a' },
    { id: 'e', name: '语文', parent_id: null },
    { id: 'o', name: '孤儿', parent_id: 'missing' },
  ]
  const subA = [...subtreeIds(folders, 'a')].sort().join(',')
  c.eq(subA, 'a,b,c,d', 'subtreeIds 须含自身与全部后代（不含兄弟/孤立）')
  c.eq([...subtreeIds(folders, 'c')].join(','), 'c', '叶子子树只有自身')

  const excluded = folderTreeRows(folders, 'a').map((r) => r.folder.id)
  c.ok(!['a', 'b', 'c', 'd'].some((id) => excluded.includes(id)), '移动文件夹时须排除自身子树（防成环）')
  c.ok(excluded.includes('e') && excluded.includes('o'), '排除子树时兄弟与孤立文件夹仍须可选')

  const rows = folderTreeRows(folders)
  const byId = Object.fromEntries(rows.map((r) => [r.folder.id, r.depth]))
  c.eq(rows.length, 6, 'folderTreeRows 须覆盖全部 6 个文件夹，一个不丢')
  c.eq(byId.a, 0, '根级深度 0')
  c.eq(byId.b, 1, '一级子目录深度 1')
  c.eq(byId.c, 2, '二级子目录深度 2')
  c.eq(byId.d, 1, 'a 的另一个子目录深度 1')
  c.eq(byId.e, 0, '另一个根目录深度 0')
  c.eq(byId.o, 0, '孤立文件夹（parent 不存在）须挂到根级，不能消失')

  const kids = childFolders(folders, 'a').map((f) => f.id)
  c.eq(kids.length, 2, 'childFolders 只返回直属子级')
  c.ok(kids.includes('b') && kids.includes('d') && !kids.includes('c'), 'childFolders 不含孙级')
  const roots = childFolders(folders, null).map((f) => f.id)
  c.ok(roots.includes('a') && roots.includes('e') && roots.includes('o'), '根级子文件夹须含孤立项')
  const sorted = childFolders(folders, 'a')
  c.ok(sorted[0].name.localeCompare(sorted[1].name, 'zh-CN') < 0, 'childFolders 须按名称 zh-CN 排序')

  c.eq(folderPathOf(folders, 'c').map((f) => f.id).join(','), 'a,b,c', 'folderPathOf 须返回 根→当前 路径')
  c.eq(folderPathOf(folders, null).length, 0, '根目录路径为空')
  c.eq(folderPathOf(folders, 'nope').length, 0, '不存在的目录返回空路径')

  const cyc = [
    { id: 'x', name: 'X', parent_id: 'y' },
    { id: 'y', name: 'Y', parent_id: 'x' },
  ]
  const p = folderPathOf(cyc, 'x')
  c.ok(p.length <= 32, 'folderPathOf 遇环须有限终止（不递归卡死）')
  const cycRows = folderTreeRows(cyc)
  c.ok(Array.isArray(cycRows), 'folderTreeRows 遇纯环数据须安全返回数组')
  const cycSelf = [
    { id: 's', name: '自环', parent_id: 's' },
    { id: 'k', name: 'K', parent_id: null },
  ]
  const selfRows = folderTreeRows(cycSelf, 's').map((r) => r.folder.id)
  c.ok(!selfRows.includes('s') && selfRows.includes('k'), '自环目录排除自身后不影响其它目录')
})

m.test('B2 状态：搜索/筛选/切目录清选择；批量失败如实提示且不回滚', (c) => {
  const s = stripComments(read(SUBJECT))
  const segs = [
    ['applyDocKeyword', 'const applyDocKeyword =', 'const handleFolderDialogConfirm'],
    ['goDocFolder', 'const goDocFolder =', 'const applyDocKeyword ='],
    ['resolve', 'const handleFolderPickerPick =', 'const measureHeader'],
    ['batchRename', 'const handleDocsBatchRenameConfirm =', 'const goSummary'],
  ]
  c.ok(slice(s, segs[3][1], segs[3][2]).includes('selDocs.exit()'), '批量命名结束须退出选择态')
  c.ok(slice(s, segs[2][1], segs[2][2]).includes('selDocs.exit()'), '批量移动结束须退出选择态')
  c.ok(/onValueChange=\{\(v\) => \{ setDocFilter\(v\); selDocs\.exit\(\) \}\}/.test(s), '切换格式筛选须清空选择态')
  c.ok(/onClick=\{\(\) => \{ selDocs\.exit\(\); setDocSubject\(''\) \}\}/.test(s), '切换学科筛选须清空选择态')
  const pick = slice(s, segs[2][1], segs[2][2])
  c.ok(/已移动 \$\{ok\} 份，\$\{failed\} 份失败/.test(pick), '批量移动部分失败须如实提示「N 份失败」')
  c.ok(/failed \+= 1/.test(pick) && !/rollback|revert/.test(pick), '逐条失败计数且不回滚已成功项')
  const rn = slice(s, segs[3][1], segs[3][2])
  c.ok(/已改 \$\{ok\} 份，\$\{failed\} 份失败/.test(rn), '批量改名部分失败须如实提示「N 份失败」')
  c.ok(/setBatchRenameTargets\(docs\.filter\(\(d\) => selDocs\.selected\.has\(d\.id\)\)\)/.test(s),
    '批量命名目标须为当前勾选的成品')
  c.ok(/setFolderPicker\(\{\s*kind: 'batch'/.test(pick) || /kind: 'batch', id: '', name: `选中的 \$\{selDocs\.count\} 份`/.test(s),
    '批量移动须带选中的 ids')
})

m.test('B3 回归：资料库保留搜索/批量命名/目录层级行为', (c) => {
  const lib = stripComments(read(LIBRARY))
  c.ok(/placeholder="搜索资料名称或内容"/.test(lib), '资料库搜索框口径不得被改')
  c.ok(/<BatchRenameDialog/.test(lib), '资料库批量命名须保留')
  c.ok(/BatchRenameDialog/.test(lib) && /setBatchRenameTargets/.test(lib), '资料库批量命名绑定须保留')
  c.ok(/childFolders\(folders, currentFolderId\)/.test(lib), '资料库子文件夹行须用共享 childFolders')
  c.ok(/folderPathOf\(folders, currentFolderId\)/.test(lib), '资料库面包屑须保留')
  c.ok(/DELETE|删除文件夹/.test(lib) && /不会删除文件/.test(lib), '资料库文件夹删除文案保持')
  c.ok(/FolderPickerSheet/.test(lib) && /handleFolderPickerPick/.test(lib), '资料库移动选择器须走共享抽屉')
  const tree = read(TREE)
  c.ok(!/library|document|LibDoc|DocItem/i.test(tree.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
    '共享纯函数不得依赖任一页的业务类型')
})

m.test('C1 台账：D-274 登记、提案 P-115、GK-SRS-26 已实施', (c) => {
  const dec = read(DECISION)
  c.ok(/^## D-274/m.test(dec), 'decision-log 须有 D-274 条目')
  const prop = fs.readdirSync(path.join(ROOT, PROPOSALS)).find((f) => f.startsWith('P-115') && f.endsWith('.md'))
  c.ok(!!prop, '提案目录须有 P-115')
  if (prop) {
    const p = read(path.join(PROPOSALS, prop))
    c.ok(/提案号：\s*P-115/.test(p), 'P-115 须含提案号')
    c.ok(/状态：\s*(已批准|已实施)/.test(p), 'P-115 状态须为已批准/已实施')
    c.ok(/关联决策：\s*D-274/.test(p), 'P-115 须关联 D-274')
  }
  const srs = read(SRS26)
  c.ok(/已实施/.test(srs), 'GK-SRS-26 状态须更新为已实施')
  c.ok(/D-274/.test(srs), 'GK-SRS-26 须登记实施决策号 D-274')
})

export default m
