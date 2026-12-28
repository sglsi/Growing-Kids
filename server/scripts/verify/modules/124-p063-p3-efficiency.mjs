// 模块 124：P-063 P3 效率增强三件事（记住上次筛选 / 批量命名模板 / 常用符号个性化）
//
// 背景（思傅 2026-11-28：「继续进行 P3 的实施」）：
//   P0/P1/P2 已经把术语、引导、视觉理顺，P3 只做「少点几下」的效率增强，不新增学习行为：
//     ① 记住上次筛选：学科/时间段/含已掌握/显示全部年级这类「容器类」条件按上次恢复；
//        **关键词与标签不记**（临时意图 + 标签池随列表变化，记住了只会空页）。
//     ② 批量命名模板：一叠扫描件按 `{日期}/{序号}/{科目}/{原名}` 一次改齐，
//        扩展名永远保留，模板缺区分位时禁止提交。
//     ③ 常用符号个性化：按本机插入频次自动置顶「我常用」页签（D-172 起插过 1 个就出现）。
//
// 🔴 本模块不宣称任何学习效果；只锁「少点几下」的契约与三条安全边界：
//    失效记忆自动回落、扩展名不被吃掉、符号栏页签不因动态出现而跳页。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M124', 'P-063 P3 效率增强：筛选记忆 / 批量命名 / 常用符号')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** 去掉注释后的源码，避免「文档里写过的词」被当成实现 */
const code = (f) => read(f)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n')

/** 零依赖纯函数真编译加载（与 M101/M69 同款；不引 Taro/React） */
async function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(rel), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-m124-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href)
}

// ────────────────────────────────────────────────────────────
// A. 记住上次筛选
// ────────────────────────────────────────────────────────────

m.test('A1 记忆值必须过校验：脏值/失效值回落默认，不制造空列表', async (c) => {
  const { pickRemembered, pickRememberedFlag } = await loadTs('src/utils/filter-memory.ts', 'filter')
  c.eq(pickRemembered('sub-1', ''), 'sub-1', '正常字符串须原样恢复')
  c.eq(pickRemembered('  sub-1  ', ''), 'sub-1', '首尾空白要去掉（storage 回读可能带空格）')
  c.eq(pickRemembered('', 'all'), 'all', '空串＝从未记过，回落默认')
  c.eq(pickRemembered('   ', 'all'), 'all', '全空白视同没记过')
  c.eq(pickRemembered(null, 'all'), 'all', 'null 回落')
  c.eq(pickRemembered(undefined, 'all'), 'all', 'undefined 回落')
  c.eq(pickRemembered(7, 'all'), 'all', '数字等脏类型回落')
  c.eq(pickRemembered({ v: 'x' }, 'all'), 'all', '对象脏值回落')

  const allowed = ['', 'auto', 'week', 'all']
  c.eq(pickRemembered('week', 'all', allowed), 'week', '白名单内正常恢复')
  c.eq(pickRemembered('month', 'all', allowed), 'all', '白名单外回落（旧档位被删/拼错）')
  c.eq(pickRemembered('', 'all', allowed), 'all', '空串仍回落默认')
  c.eq(pickRemembered('sub-9', 'sub-1', []), 'sub-9', '空白名单＝不校验（学科 id 需等服务端列表）')

  c.eq(pickRememberedFlag(true, false), true, '布尔 true 正常恢复')
  c.eq(pickRememberedFlag(false, true), false, '布尔 false 正常恢复')
  c.eq(pickRememberedFlag('true', false), false, '字符串 "true" 不算开关（防脏数据把页面筛空）')
  c.eq(pickRememberedFlag(1, false), false, '数字 1 不算开关')
  c.eq(pickRememberedFlag(undefined, true), true, '未记过回落默认')
})

m.test('A2 复习本：只记学科与时间段，导航意图优先，失效学科自动回落', (c) => {
  const s = code('src/pages/subject/index.tsx')
  c.ok(/recallFilter<string>\(FILTER_KEYS\.reviewSubject, ''\)/.test(s), '学科须按上次恢复')
  c.ok(/recallFilter<RangeValue>\(FILTER_KEYS\.reviewRange, 'all', RANGE_VALUES\)/.test(s),
    '时间段须按上次恢复，并用 RANGE_VALUES 做白名单')
  c.ok(/navSubject \|\| recallFilter/.test(s), '首页点学科进来是一次性明确意图，须优先于记忆')
  c.ok(/rememberFilter\(FILTER_KEYS\.reviewSubject, patch\.subjectId\)/.test(s), '改学科须写记忆')
  c.ok(/rememberFilter\(FILTER_KEYS\.reviewRange, patch\.range\)/.test(s), '改时间段须写记忆')
  c.ok(/since: getSinceFromRange\(rememberedRange\)/.test(s),
    '恢复的时间段必须进首屏请求，否则先按「全部」拉一遍再被筛（列表闪一下）')
  c.ok(/!subs\.some\(\(s\) => s\.id === preset\)/.test(s), '上次筛的学科若已不存在，须校验出来')
  c.ok(/rememberFilter\(FILTER_KEYS\.reviewSubject, ''\)/.test(s), '失效学科须把记忆也改回「全部」')
  // 不记关键词与标签：容器类才记得，临时意图不记
  c.ok(!/rememberFilter\([^)]*keyword/.test(s), '⛔ 关键词不得写进记忆（打开就搜不到东西会成谜）')
  c.ok(!/rememberFilter\([^)]*tag/i.test(s), '⛔ 标签不得写进记忆（标签池随列表变化）')
})

m.test('A3 组卷页：时间段/学科/含已掌握三件都记，学科同样校验', (c) => {
  const s = code('src/pages/summary/index.tsx')
  c.ok(/recallFilter<RangeValue>\(FILTER_KEYS\.summaryRange, 'week', RANGE_VALUES\)/.test(s),
    '时间段须按上次恢复并过白名单')
  c.ok(/recallFilter<string>\(FILTER_KEYS\.summarySubject, ''\)/.test(s), '学科须按上次恢复')
  c.ok(/recallFlag\(FILTER_KEYS\.summaryMastered, false\)/.test(s), '含已掌握开关须按上次恢复')
  c.ok(/const pickRange = \(v: RangeValue\) => \{ setRange\(v\); rememberFilter\(FILTER_KEYS\.summaryRange, v\) \}/.test(s),
    '改时间段须写记忆（改完即记，不等到导出）')
  c.ok(/const pickSubject = \(id: string\) => \{ setActiveSubject\(id\); rememberFilter\(FILTER_KEYS\.summarySubject, id\) \}/.test(s),
    '改学科须写记忆')
  c.ok(/const pickIncludeMastered = \(v: boolean\) => \{ setIncludeMastered\(v\); rememberFilter\(FILTER_KEYS\.summaryMastered, v\) \}/.test(s),
    '改开关须写记忆')
  c.ok(/pickSubject\(''\)/.test(s), '失效学科回落「全部」（并顺手改掉记忆）')
})

m.test('A4 资料库：只记「显示全部年级」，不记文件夹与关键词', (c) => {
  const s = code('src/pages/library/index.tsx')
  c.ok(/recallFlag\(FILTER_KEYS\.libraryAllGrades, false\)/.test(s), '年级口径须按上次恢复')
  c.ok(/const effective = allGrades \? null : g/.test(s), '记忆为「全部」时不得又缩回本年级')
  c.ok(/void load\(\{ grade: effective \}\)/.test(s), '恢复的年级须进首屏请求')
  c.ok(/rememberFilter\(FILTER_KEYS\.libraryAllGrades, next === null\)/.test(s), '切换年级口径须写记忆')
  c.ok(!/rememberFilter\([^)]*(currentFolder|keyword)/.test(s),
    '⛔ 文件夹位置与关键词不记（进哪个目录是当次任务）')
  // 档位白名单来自 RANGE_OPTIONS，避免以后加档后记忆值失效
  const rp = code('src/components/range-picker.tsx')
  c.ok(/export const RANGE_VALUES: readonly RangeValue\[\] = RANGE_OPTIONS\.map\(\(o\) => o\.value\)/.test(rp),
    'RANGE_VALUES 必须由 RANGE_OPTIONS 派生（加档不失效）')
})

// ────────────────────────────────────────────────────────────
// B. 批量命名模板
// ────────────────────────────────────────────────────────────

m.test('B1 批量命名：扩展名永远保留，序号位数随总数走', async (c) => {
  const { buildBatchName, buildBatchNames, splitExtension } = await loadTs('src/utils/batch-name.ts', 'batchname')
  const now = new Date(2026, 10, 28, 10, 0, 0) // 本地 2026-11-28

  const items = [
    { name: '扫描件_001.jpg', subjectName: '数学' },
    { name: '扫描件_002.jpg', subjectName: '数学' },
    { name: '导数练习.pdf', subjectName: null },
  ]
  const names = buildBatchNames(items, '{日期}-{序号}', now)
  c.eq(names.length, 3, '一份资料一个名字')
  c.eq(names[0], '2026-11-28-01.jpg', '日期+序号：扩展名保留、序号两位')
  c.eq(names[1], '2026-11-28-02.jpg', '序号递增')
  c.eq(names[2], '2026-11-28-03.pdf', '不同扩展名各自保留（不吃掉、不串用）')

  const bySubject = buildBatchNames(items, '{科目}-{序号}-{原名}', now)
  c.eq(bySubject[0], '数学-01-扫描件_001.jpg', '科目/序号/原名三段都生效')
  c.eq(bySubject[2], '未分类-03-导数练习.pdf', '没学科写「未分类」，不空成「-03-」')

  c.eq(buildBatchName({ name: 'a.pdf' }, 99, 100, '{序号}', now), '100.pdf',
    '100 份时序号须三位（否则 0101 与 100 排不明白）')
  c.eq(buildBatchName({ name: 'a.pdf' }, 8, 9, '{序号}', now), '09.pdf', '单位数序号补零')

  c.eq(splitExtension('数学 · 12题 · 2026-11-27').ext, '', '无扩展名（归档名）不得被误切')
  c.eq(splitExtension('数学 · 12题 · 2026-11-27').base, '数学 · 12题 · 2026-11-27', '无扩展名原样保留')
  c.eq(splitExtension('图片合成_20261127.pdf').base, '图片合成_20261127', '常规扩展名被切开')
})

m.test('B2 批量命名：非法字符清洗、空模板不毁名、缺区分位必须拦', async (c) => {
  const { buildBatchName, buildBatchNames, sanitizeNamePart, templateKeepsUnique, hasDuplicateNames } =
    await loadTs('src/utils/batch-name.ts', 'batchname')
  const now = new Date(2026, 10, 28, 10, 0, 0)

  c.eq(sanitizeNamePart('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j', '路径分隔符与非法字符换成 -')
  c.eq(sanitizeNamePart('  多个   空格  '), '多个 空格', '连续空白压成一个、首尾去掉')
  c.eq(sanitizeNamePart('.隐藏.'), '隐藏', '首尾的点去掉（Windows 不允许名字以点结尾）')
  c.ok(sanitizeNamePart('x'.repeat(120)).length <= 60, '基名截到 60 字符，不逼近字段上限')

  c.eq(buildBatchName({ name: '原名甲.pdf' }, 0, 1, '', now), '原名甲.pdf',
    '空模板退回原名（含扩展名），绝不生成空名')
  c.eq(buildBatchName({ name: 'a/b.pdf' }, 0, 1, '{原名}', now), 'a-b.pdf',
    '原名里的斜杠会被清洗，不会当成目录')
  c.eq(buildBatchName({ name: 'x.pdf' }, 0, 1, '///', now), 'x.pdf',
    '模板全是非法字符时退回原名，不产出空串')

  c.ok(templateKeepsUnique('{日期}-{序号}'), '{序号} 算区分位')
  c.ok(templateKeepsUnique('{原名}'), '{原名} 算区分位')
  c.ok(!templateKeepsUnique('{日期}-{科目}'), '只有日期+科目不算区分位（整批会同名）')
  c.ok(!templateKeepsUnique(''), '空模板不算')

  const same = buildBatchNames([{ name: 'a.pdf' }, { name: 'b.pdf' }], '{日期}', now)
  c.eq(same[0], same[1], '模板无区分位时确实会重名（所以 UI 必须禁用提交）')
  c.ok(hasDuplicateNames(same), '重名检测须能发现')
  c.ok(!hasDuplicateNames(['a.pdf', 'b.pdf']), '不重名时不误报')
})

m.test('B3 弹层与资料库接线：预览即结果、缺区分位禁用、逐条统计成败', (c) => {
  const dlg = code('src/components/batch-rename-dialog.tsx')
  c.ok(/buildBatchNames\(items, template\)/.test(dlg), '预览必须用真实生成结果（不是示例）')
  c.ok(/const canSave = template\.trim\(\)\.length > 0 && unique && !dup && !busy/.test(dlg),
    '提交条件＝非空 + 有区分位 + 不重名')
  c.ok(/<Button className="w-full h-10 rounded-xl" disabled=\{!canSave\}/.test(dlg)
    || /disabled=\{!canSave\}/.test(dlg), '缺区分位/重名时主按钮须禁用')
  c.ok(/await onConfirm\(template\.trim\(\), names\)/.test(dlg),
    '提交的是已生成的名字，避免跨零点日期变更导致「预览≠落库」')
  c.ok(/names\.slice\(0, PREVIEW_MAX\)/.test(dlg), '预览只取前几条，不撑爆弹层')

  const lib = code('src/pages/library/index.tsx')
  c.ok(/import BatchRenameDialog from '@\/components\/batch-rename-dialog'/.test(lib), '资料库须接入批量命名弹层')
  c.ok(/label="批量命名"/.test(lib), '批量操作栏须有「批量命名」入口')
  c.ok(/setBatchRenameTargets\(docs\.filter\(\(d\) => sel\.selected\.has\(d\.id\)\)\)/.test(lib),
    '入口只对当前选中项生效')
  c.ok(/await renameLibraryDoc\(targets\[i\]\.id, names\[i\]\)/.test(lib), '逐条走真实改名接口')
  c.ok(/ok \+= 1/.test(lib) && /failed \+= 1/.test(lib), '逐条统计成败，不被单条失败掩盖')
  c.ok(/已改 \$\{ok\} 份，\$\{failed\} 份失败/.test(lib), '半成功要如实告知')
  c.ok(/load\(\{ silent: true \}\)/.test(lib), '改完静默刷新，不跳回列表顶部')
})

// ────────────────────────────────────────────────────────────
// C. 常用符号个性化
// ────────────────────────────────────────────────────────────

m.test('C1 频次记录：脏数据丢弃、同符号合并、次数优先最近优先', async (c) => {
  const { normalizeSymbolUsage, bumpSymbolUsage, rankSymbolUsage, SYMBOL_FAV_MIN } =
    await loadTs('src/utils/symbol-usage.ts', 'symbol')

  const dirty = [
    { label: '≤', insert: '≤', count: 3, at: 10 },
    { label: '≤', insert: '≤', count: 5, at: 20 },  // 同 insert 取大
    { label: '', insert: 'x', count: 1, at: 10 },   // 缺 label
    { label: 'y', insert: '', count: 1, at: 10 },   // 缺 insert
    { label: 'z', insert: 'z', count: 0, at: 10 },  // 计数非正
    { label: 'w', insert: 'w', count: 1, at: 0 },   // 时间非法
    null, 'oops', 42,
  ]
  const clean = normalizeSymbolUsage(dirty)
  c.eq(clean.length, 1, '脏数据一律丢弃，同 insert 去重')
  c.eq(clean[0].count, 5, '同一 symbol 取较大计数')

  let list = bumpSymbolUsage([], '≤', '≤', 100)
  c.eq(list.length, 1, '首次插入新增一条')
  c.eq(list[0].count, 1, '首次计数为 1')
  list = bumpSymbolUsage(list, '≤', '≤', 200)
  c.eq(list[0].count, 2, '再次插入次数 +1')
  c.eq(list[0].at, 200, '最近使用时间刷新')
  list = bumpSymbolUsage(list, '≥', '≥', 210)
  c.eq(list[0].insert, '≤', '次数多者优先（2 > 1），不因最近用过就越过次数')
  list = bumpSymbolUsage(list, '≥', '≥', 220)
  c.eq(list[0].insert, '≥', '次数相同（2=2）按最近使用排在前面')
  const capped = bumpSymbolUsage(
    Array.from({ length: 3 }, (_, i) => ({ label: `s${i}`, insert: `s${i}`, count: 1, at: i + 1 })),
    '新', '新', 99, 3,
  )
  c.eq(capped.length, 3, '按上限截断，storage 不无限膨胀')

  c.eq(SYMBOL_FAV_MIN, 1, '阈值＝1（D-172 按思傅要求从 3 下调：插过一个就该能直接点到）')
  c.eq(rankSymbolUsage([]).length, 0, '一个都没插过时不显示「我常用」，页签与旧版完全一致')
  c.eq(rankSymbolUsage([{ label: 'a', insert: 'a', count: 1, at: 1 }]).length, 1,
    '插过 1 个不同符号就出现「我常用」')
  c.eq(rankSymbolUsage([
    { label: 'a', insert: 'a', count: 1, at: 2 },
    { label: 'b', insert: 'b', count: 1, at: 1 },
  ]).length, 2, '插过 2 个更该出现')
  const ranked = rankSymbolUsage([
    { label: 'a', insert: 'a', count: 1, at: 9 },
    { label: 'b', insert: 'b', count: 7, at: 1 },
    { label: 'c', insert: 'c', count: 3, at: 5 },
  ])
  c.eq(ranked.map((r) => r.insert).join(''), 'bca', '按次数降序，同次数按最近')
})

m.test('C2 符号栏：页签按标签定位不跳页，插入后先落字再记频次', (c) => {
  const s = code('src/components/math-symbol-bar.tsx')
  c.ok(/const \[pageKey, setPageKey\] = useState\('常用符号'\)/.test(s),
    '页签须按标签定位（下标定位会在「我常用」出现时整体错位）')
  c.ok(!/PAGES\[page\]/.test(s), '⛔ 不得再按下标取页内容（动态页签会跳页）')
  c.ok(/pages\.find\(\(g\) => g\.label === pageKey\) \|\| pages\[0\]/.test(s), '当前页按标签解析，找不到退回第一页')
  c.ok(/const fav = rankSymbolUsage\(usage\)/.test(s), '「我常用」由频次排序生成')
  // D-240 在 fav.length 与「我常用」菜单之间加了一段说明注释，放宽跨注释窗口（语义不变）
  c.ok(/fav\.length[\s\S]{0,300}\{?\s*label: '我常用'/.test(s), '够阈值才插入「我常用」页签（否则完全同旧版）')
  c.ok(/const handleInsert = \(c: Chip\) => \{\s*onInsertChip\(c\)\s*setUsage\(recordSymbolUse\(c\.label, c\.insert\)\)/.test(s),
    '🔴 必须先落字（onInsertChip）再记频次：插入与位置推进的时序不能被改写（D-351 SymbolGridContent）')
  c.ok(/readSymbolUsage\(\)/.test(s), '挂载时读本机频次（不联网、不进数据库）')
  const lib = code('src/lib/symbol-usage.ts')
  c.ok(/Taro\.setStorageSync\(KEY, next\)/.test(lib), '只存本机 storage')
  c.ok(!/Network|request|api/.test(lib), '⛔ 频次不上传后端（不属于学习数据）')
})

// ────────────────────────────────────────────────────────────
// D. 手册口径（P3 新增行为必须能被用户查到）
// ────────────────────────────────────────────────────────────

m.test('D1 手册与视觉规范回写到位，且不含禁用宣称词', (c) => {
  const manual = read('docs/design/GK-SRS-03-用户使用手册.md')
  c.ok(/批量命名/.test(manual), 'SRS-03 须写清批量命名怎么用')
  c.ok(/上次/.test(manual), 'SRS-03 须写清「按上次筛选」与怎么回到全部')
  c.ok(/我常用/.test(manual), 'SRS-03 须写清符号栏「我常用」来源与不跨设备')

  const srs02 = read('docs/design/GK-SRS-02-交互与视觉设计规范.md')
  c.ok(/我常用/.test(srs02), 'SRS-02 符号栏页签口径须同步（新增第五页签）')

  const hit = read('src/constants/help-content.ts') + manual
  c.ok(!/提分|掌握度|智能水平|ZPD|打卡/.test(hit), '禁用宣称词零命中（M16 口径）')
})

export default m
