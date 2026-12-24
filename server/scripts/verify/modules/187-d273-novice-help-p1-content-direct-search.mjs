// 模块 187：D-273 新手帮助 P1 —— 11 主题内容 + 情境直达折叠 + 搜索升级（P-114）
//
// ── 背景 ────────────────────────────────────────────────────────────────────
//   GK-SRS-25（新手操作帮助与引导流程设计 v1.0）P1：帮助中心从 5 个主题扩到 11 个
//   （start/input/split/import-doc/edit/organize/review/export/library/memory/account），
//   每条补齐「做完的样子 / 常见卡点 / 常见问题 / 去这里」，搜索升级为归一化+同义词+权重，
//   页内问号带 topic 直达时只展开对应任务、其余收进「其他任务（N）」。
//   纯前端、纯静态：零网络、零写库、零个人信息。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 内容完整：11 个主题 id 齐全唯一，字段/条数/FAQ 下限
//   A2 字数上限：title ≤16 / lead ≤40 / steps ≤60 / done ≤30 / pitfalls ≤50
//   A3 路由有效：pages 与 go.route 均已在 app.config.ts 注册；TAB_ROUTES 与 tabBar.list 逐项一致
//   A4 文案合规：无 M16 禁用词 / 观察词 / 写死档位数字链 / 内部编号；零网络
//   A5 入口形态：help-entry 始终渲染「? 帮助」、保留 min-h-10，openHelp 带 ?topic=
//   A6 页面映射：6 页 HelpEntry topic 与页面主任务一致（recognize 随 mode 动态）
//   B1 搜索命中：20 个常见问法 ≥18 个命中且首条为期望主题
//   B2 空结果：tasks=[] 且 fallback 3 个（export/input/library）
//   B3 直达折叠：guide 合法 topic 校验 / 折叠 / 展开全部 / 推荐点击 / switchTab 分流
//   C1 台账：decision-log 含 D-273；P-114 在场；GK-SRS-25 状态已更新为 P1 已实施

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M187', 'D-273 新手帮助 P1（内容 + 直达 + 搜索）')

const ROOT = path.resolve(process.cwd(), '..')
const CONTENT = 'src/constants/help-content.ts'
const GUIDE = 'src/pages/guide/index.tsx'
const ENTRY = 'src/components/help-entry.tsx'
const CONFIG = 'src/app.config.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-114-新手帮助P1内容与直达搜索-D273.md'
const SRS25 = 'docs/design/GK-SRS-25-新手操作帮助与引导流程设计.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => {
    const i = l.indexOf('//')
    return i >= 0 ? l.slice(0, i) : l
  })
  .join('\n')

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

const EXPECT_TOPICS = [
  'start', 'input', 'split', 'import-doc', 'edit', 'organize',
  'review', 'export', 'library', 'memory', 'account',
]

m.test('A1 内容完整：11 个主题 id 齐全唯一，字段/条数/FAQ 下限', async (c) => {
  const { HELP_TASKS, HELP_TOPIC_IDS, HELP_TOPIC_LABEL, HELP_TOPIC_HINT } = await loadTs(CONTENT, 'm187-content')
  c.eq(HELP_TASKS.length, 11, '任务主题数必须为 11')
  const ids = HELP_TASKS.map((t) => t.topic)
  c.eq(new Set(ids).size, 11, '主题 id 不得重复')
  c.ok(EXPECT_TOPICS.every((id) => ids.includes(id)), '11 个主题 id 必须与 P-114 口径一致')
  c.ok(EXPECT_TOPICS.every((id) => HELP_TOPIC_IDS.includes(id)), 'HELP_TOPIC_IDS 导出须齐全')
  for (const t of HELP_TASKS) {
    c.ok(!!t.title && !!t.lead && !!t.done, `${t.topic} 缺 title/lead/done`)
    c.ok(Array.isArray(t.steps) && t.steps.length >= 3 && t.steps.length <= 5, `${t.topic} steps 须 3–5 步`)
    c.ok(Array.isArray(t.pitfalls) && t.pitfalls.length >= 2 && t.pitfalls.length <= 3, `${t.topic} pitfalls 须 2–3 条`)
    c.ok(Array.isArray(t.pages) && t.pages.length > 0, `${t.topic} pages 不得为空`)
    c.ok(Array.isArray(t.keywords) && t.keywords.length > 0, `${t.topic} keywords 不得为空`)
    c.ok(!!HELP_TOPIC_LABEL[t.topic] && !!HELP_TOPIC_HINT[t.topic], `${t.topic} 缺 label/hint`)
  }
  for (const id of ['input', 'review', 'export', 'library']) {
    const t = HELP_TASKS.find((x) => x.topic === id)
    c.ok(Array.isArray(t.faq) && t.faq.length >= 2, `${id} 至少要有 2 条 FAQ`)
  }
  for (const t of HELP_TASKS) {
    if (t.faq) {
      c.ok(t.faq.length <= 3, `${t.topic} FAQ 最多 3 条`)
      c.ok(t.faq.every((f) => !!f.q && !!f.a), `${t.topic} FAQ 问答不得为空`)
    }
  }
})

m.test('A2 字数上限：title ≤16 / lead ≤40 / steps ≤60 / done ≤30 / pitfalls ≤50', async (c) => {
  const { HELP_TASKS } = await loadTs(CONTENT, 'm187-len')
  const len = (s) => [...s].length
  const over = []
  for (const t of HELP_TASKS) {
    if (len(t.title) > 16) over.push(`${t.topic}.title=${len(t.title)}`)
    if (len(t.lead) > 40) over.push(`${t.topic}.lead=${len(t.lead)}`)
    if (len(t.done) > 30) over.push(`${t.topic}.done=${len(t.done)}`)
    t.steps.forEach((s, i) => { if (len(s) > 60) over.push(`${t.topic}.steps[${i}]=${len(s)}`) })
    t.pitfalls.forEach((s, i) => { if (len(s) > 50) over.push(`${t.topic}.pitfalls[${i}]=${len(s)}`) })
  }
  c.ok(over.length === 0, `字数超限：${over.join(', ')}`)
})

m.test('A3 路由有效：pages/go.route 已注册；TAB_ROUTES 与 tabBar.list 一致', async (c) => {
  const { HELP_TASKS, TAB_ROUTES } = await loadTs(CONTENT, 'm187-route')
  const cfg = read(CONFIG)
  const pagesBlock = cfg.slice(cfg.indexOf('pages: ['), cfg.indexOf('window: {'))
  c.ok(cfg.includes('pages: ['), 'app.config.ts 缺 pages 注册')
  const registered = new Set([...pagesBlock.matchAll(/'([^']+)'/g)].map((x) => x[1]))
  const tabBlock = cfg.slice(cfg.indexOf('tabBar:'), cfg.indexOf('list:', cfg.indexOf('tabBar:')) + 4000)
  const tabRoutes = [...tabBlock.matchAll(/pagePath:\s*'([^']+)'/g)].map((x) => x[1])
  c.eq([...TAB_ROUTES].sort().join(','), [...tabRoutes].sort().join(','), 'TAB_ROUTES 必须与 tabBar.list 逐项一致')
  for (const t of HELP_TASKS) {
    for (const p of t.pages) c.ok(registered.has(p), `${t.topic} pages 含未注册路由 ${p}`)
    if (t.go) {
      c.ok(registered.has(t.go.route), `${t.topic} go.route 未注册：${t.go.route}`)
      c.ok(/^[^/?#]/.test(t.go.route) && !t.go.route.includes('?'), `${t.topic} go.route 不得带前导 / 或 query`)
      c.eq(!!t.go.tab, TAB_ROUTES.includes(t.go.route), `${t.topic} go.tab 与 TAB_ROUTES 不一致`)
      c.ok(!!t.go.label, `${t.topic} go.label 不得为空`)
    }
  }
  c.ok(HELP_TASKS.some((t) => t.go && t.go.tab), '至少应有一条 tab 页「去这里」')
  c.ok(HELP_TASKS.some((t) => t.go && !t.go.tab), '至少应有一条非 tab 页「去这里」')
})

m.test('A4 文案合规：无禁用词/观察词/数字链/内部编号；零网络', (c) => {
  // 去掉注释后只检查用户可见内容（头部注释里的 M16/D-273 等编号不算文案）
  const s = stripComments(read(CONTENT))
  c.ok(!/提分|掌握度|智能水平|ZPD|打卡/.test(s), '帮助文案不得含 M16 禁用宣称词')
  c.ok(!/排行榜|勋章|段位/.test(s), '帮助文案不得含排名/勋章类观察词')
  c.ok(!/五档|五个间隔|1→3→7→14→28|快节奏/.test(s), '不得写死档位数字链')
  c.ok(!/D-\d+|P-\d+|M\d{2,}/.test(s), '用户可见内容不得出现内部编号')
  c.ok(!/Taro\.request\(|wx\.request\(|\bfetch\(/.test(s), '帮助内容源不得有网络调用')
  c.ok(!/课程|培训|付费课程|名师/.test(s), '不得含课程化/培训化措辞')
})

m.test('A5 入口形态：help-entry 始终渲染「? 帮助」、保留 min-h-10，openHelp 带 ?topic=', (c) => {
  const e = stripComments(read(ENTRY))
  c.ok(/min-h-10/.test(e), '入口热区须保留 40px（min-h-10）')
  c.ok(/>\?<\/Text>/.test(e) && />帮助<\/Text>/.test(e), '两个元素都在且「帮助」文字无条件渲染')
  c.ok(!/compact\s*\?\s*null/.test(e), 'compact 不得再隐藏「帮助」文字')
  c.ok(/Taro\.navigateTo\(\{ url: `\/pages\/guide\/index\$\{topic \? `\?topic=\$\{topic\}` : ''\}` \}\)/.test(e),
    'openHelp 必须直达手册并带 ?topic=')
  c.ok(!/Taro\.request\(|wx\.request\(|\bfetch\(/.test(e), '入口不得有网络请求')
})

m.test('A6 页面映射：6 页「?」topic 与页面主任务一致（recognize 随 mode 动态）', (c) => {
  const expect = [
    ['src/pages/index/index.tsx', '<HelpEntry topic="input"', '首页 → input'],
    ['src/pages/detail/index.tsx', '<HelpEntry topic="edit"', '详情页 → edit'],
    ['src/pages/subject/index.tsx', '<HelpEntry topic="review"', '复习本 → review'],
    ['src/pages/summary/index.tsx', '<HelpEntry topic="export"', '汇总页 → export'],
    ['src/pages/library/index.tsx', '<HelpEntry topic="library"', '资料库 → library'],
  ]
  for (const [f, needle, name] of expect) {
    const s = stripComments(read(f))
    c.ok(s.includes('import { HelpEntry }'), `${f} 须引入 HelpEntry`)
    c.ok(s.includes(needle), `${f} 的「?」主题应为 ${name}`)
  }
  const rec = stripComments(read('src/pages/recognize/index.tsx'))
  c.ok(/<HelpEntry topic=\{mode === 'split' \? 'split' : mode === 'doc' \? 'import-doc' : 'input'\} compact \/>/.test(rec),
    '录入页「?」必须随 mode 动态：split → split / doc → import-doc / 其他 → input')
})

m.test('B1 搜索命中：20 个常见问法 ≥18 个命中且首条为期望主题', async (c) => {
  const { searchHelpTasks } = await loadTs(CONTENT, 'm187-search')
  const cases = [
    ['打印', 'export'],
    ['导出', 'export'],
    ['怎么删', 'organize'],
    ['符号', 'edit'],
    ['根号', 'edit'],
    ['索引', 'library'],
    ['没反应', 'export'],
    ['收费吗', 'account'],
    ['复习怎么安排', 'review'],
    ['多图合成', 'library'],
    ['批量', 'library'],
    ['记一件事', 'memory'],
    ['登录', 'account'],
    ['容量', 'account'],
    ['导入文档', 'import-doc'],
    ['题答同传', 'split'],
    ['换手机', 'account'],
    ['识别不准', 'input'],
    ['找不到文件', 'import-doc'],
    ['勾选没反应', 'export'],
  ]
  let hit = 0
  const miss = []
  for (const [q, expect] of cases) {
    const r = searchHelpTasks(q)
    if (r.tasks.length && r.tasks[0].topic === expect) hit += 1
    else miss.push(`${q}→${r.tasks[0] ? r.tasks[0].topic : 'NONE'}（期望 ${expect}）`)
  }
  c.ok(hit >= 18, `20 个常见问法至少 18 个命中期望主题（当前 ${hit}/20：${miss.join('；')}）`)
  const all = searchHelpTasks('')
  c.eq(all.tasks.length, 11, '空查询应返回全部 11 个主题')
  c.ok(/t\.title/.test(read(CONTENT)) && /const fields: Array<\[string, number\]> = \[/.test(read(CONTENT)),
    '搜索须对 title/lead/steps/pitfalls/faq/keywords 分字段加权')
  c.ok(/HELP_SYNONYMS/.test(read(CONTENT)) && /导出: \['打印'/.test(read(CONTENT)), '须有同义词表')
})

m.test('B2 空结果：tasks=[] 且 fallback 固定 3 个（export/input/library）', async (c) => {
  const { searchHelpTasks } = await loadTs(CONTENT, 'm187-empty')
  const r = searchHelpTasks('zzzz不存在')
  c.eq(r.tasks.length, 0, '无结果时 tasks 必须为空')
  c.eq(r.fallback.join(','), 'export,input,library', 'fallback 必须是 export/input/library 三个')
  const r2 = searchHelpTasks('   ')
  c.eq(r2.tasks.length, 11, '纯空白按空查询处理（返回全部）')
})

m.test('B3 直达折叠：guide 合法 topic 校验/折叠/展开全部/推荐/switchTab 分流', (c) => {
  const g = stripComments(read(GUIDE))
  c.ok(/HELP_TOPIC_IDS as string\[\]\)\.includes\(rawTopic\)/.test(g), 'topic 必须校验合法性，未知 topic 不报错按默认处理')
  c.ok(/const folded = !q && !!focus && !showAll/.test(g), '折叠条件：无关键词 + 有合法 focus + 未展开全部')
  c.ok(/HELP_TASKS\.filter\(\(t\) => t\.topic === focus\)/.test(g), '折叠时只渲染 focus 对应任务卡')
  c.ok(/其他任务（\$\{othersCount\}）/.test(g) && /展开全部/.test(g) && /setShowAll\(true\)/.test(g),
    '其余任务必须收进「其他任务（N）」，并提供「展开全部」')
  c.ok(/searchHelpTasks\(keyword\)/.test(g), '搜索必须走 searchHelpTasks 纯函数')
  c.ok(/found\.fallback\.map/.test(g) && /pickFallback/.test(g) && /setKeyword\(''\)/.test(g),
    '无结果时必须列出 fallback 推荐，点击后清空关键词并展开该主题')
  c.ok(/TAB_ROUTES\.includes\(t\.go\.route\)/.test(g) && /Taro\.switchTab\(\{ url \}\)/.test(g) && /Taro\.navigateTo\(\{ url \}\)/.test(g),
    'tab 页只能 switchTab（不带 query），非 tab 页 navigateTo')
  c.ok(/已定位到：/.test(g), '直达时保留「已定位到」提示')
  c.ok(/\!q && SECTIONS\.map/.test(g), '设计来由五段仅无关键词时展示')
  c.ok(!/Taro\.request\(|wx\.request\(|\bfetch\(/.test(g), '手册页必须零网络请求')
  c.ok(/<Text className="block text-xl font-semibold text-foreground">学习手册<\/Text>/.test(g), '保留「学习手册」标题')
  c.ok(/你没找到答案？|没找到答案？/.test(g), '底部须有「没找到答案？」反馈入口')
})

m.test('C1 台账：decision-log 含 D-273；P-114 在场；GK-SRS-25 已标 P1 已实施', (c) => {
  const d = read(DECISION)
  c.ok(d.includes('## D-273'), 'decision-log.md 必须有 D-273 条目')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(!/状态：待批准/.test(p), 'P-114 提案状态须已更新（不再待批准）')
  const s = read(SRS25)
  c.ok(/P1 已实施|已实施（D-273）/.test(s), 'GK-SRS-25 须标注 P1 已实施（D-273）')
})

export default m
