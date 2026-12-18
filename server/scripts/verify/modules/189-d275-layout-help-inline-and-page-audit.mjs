// 模块 189：D-275 布局整改 —— 「? 帮助」并入页头行 + 全站页面布局审校
//
// ── 背景 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-18：「? 帮助」不单独占一行，页面布局要符合软件布局的整体规范与美学要求，
//   同时检查项目中其它页面在布局上存在的问题。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 帮助入口：六页均不得再出现「单独一行右对齐的 HelpEntry」；入口保留「?」「帮助」与 min-h-10
//   A2 首页/资料库：帮助进入页头操作行（首页=标题行 + 登录左侧；资料库=固定顶栏左、主操作右）
//   A3 复习本/录入/汇总：帮助进入分段切换行/页首提示行；复习本「我的文档」用 organize
//   A4 题目详情：图片分支与题目分支都在页头行挂帮助；删除入口改用危险色 + 独立描边按钮
//   A5 固定栏/安全区：资料库顶栏改实测高度（不再写死 92）；汇总导出贴底条接安全区 + 足量底部留白
//   B1 学习手册：「为什么这样设计」改为无边框分节标题（不再是有空壳卡片的标题）
//   B2 记忆页：时间芯片 ≥32px、主行动卡去投影、批量入口改标准 SelectionBar
//   B3 页头标题：无独立导航标题的页面补 index/子页 config（记忆/我的/学习手册/隐私/协议/编辑/记录此刻/记忆详情）
//   C1 台账：decision-log 含 D-275；提案 P-116 已实施；规则 04 记录 D-275

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M189', 'D-275 布局整改：帮助并入页头 + 页面布局审校')

const ROOT = path.resolve(process.cwd(), '..')
const ENTRY = 'src/components/help-entry.tsx'
const INDEX = 'src/pages/index/index.tsx'
const LIB = 'src/pages/library/index.tsx'
const SUBJ = 'src/pages/subject/index.tsx'
const REC = 'src/pages/recognize/index.tsx'
const SUM = 'src/pages/summary/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const GUIDE = 'src/pages/guide/index.tsx'
const MEM = 'src/pages/memory/index.tsx'
const PROFILE = 'src/pages/profile/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSALS = 'docs/design/method/proposals'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => {
    const i = l.indexOf('//')
    return i >= 0 ? l.slice(0, i) : l
  })
  .join('\n')
const code = (f) => stripComments(read(f))
const pages = [INDEX, LIB, SUBJ, REC, SUM, DETAIL]

m.test('A1 帮助入口：六页不再占独立行；入口保留 ?/帮助 与 40px 热区', (c) => {
  for (const f of pages) {
    const s = code(f)
    c.ok(!/justify-end[^"]*">\s*<HelpEntry/.test(s), `${f} 的 HelpEntry 仍在 justify-end 独占一行`)
  }
  const e = code(ENTRY)
  c.ok(/min-h-10/.test(e), '入口须保留 40px 点击热区')
  c.ok(/>\?<\/Text>/.test(e) && />帮助<\/Text>/.test(e), '入口须保留「?」与「帮助」两段文字')
  c.ok(/rounded-full/.test(e) && /border-border/.test(e), '入口为描边胶囊次级按钮，不抢主操作')
  c.ok(!/style=\{\{ color: BRAND_TEXT \}\}>帮助/.test(e), '「帮助」文字不再品牌色，只留 ? 为强调色')
})

m.test('A2 首页 / 资料库：帮助嵌入页头操作行', (c) => {
  const idx = code(INDEX)
  const iTitle = idx.indexOf('成长学童')
  const iHelp = idx.indexOf('<HelpEntry topic="input"')
  const iAuth = idx.indexOf('onClick={handleAuthTap}')
  c.ok(iTitle > 0 && iHelp > iTitle && iAuth > iHelp, '首页：帮助须在标题右侧、登录入口左侧同一行')
  c.ok(!/成长学童<\/Text>\s*<Text[^>]*>\s*拍照 \/ 相册录入/.test(idx), '首页：副标题已移出标题行，不再被右侧按钮挤压')
  c.ok(/flex flex-row items-center gap-2/.test(idx) && /flex-1/.test(idx.slice(iTitle - 200, iTitle + 80)),
    '首页：标题行须为单行 flex 布局')

  const lib = code(LIB)
  const topStart = lib.indexOf('id="gk-topbar"')
  const topEnd = lib.indexOf('<ScrollView scrollY', topStart)
  const libHelp = lib.indexOf('<HelpEntry topic="library"')
  c.ok(topStart > 0 && libHelp > topStart && libHelp < topEnd, '资料库：帮助须在固定顶栏操作行内（不在列表滚动区）')
  c.ok(lib.indexOf('justify-between') > topStart, '资料库：顶栏首行改为两端布局（左帮助、右操作）')
  c.ok(/rounded-xl bg-brand px-3 h-10"[\s\S]{0,60}onClick=\{handleUpload\}/.test(lib),
    '资料库：导入主操作按钮高度须 ≥40px')
})

m.test('A3 复习本 / 录入 / 汇总：帮助进分段切换行与页首提示行', (c) => {
  const subj = code(SUBJ)
  const topStart = subj.indexOf('id="gk-topbar"')
  const helpReview = subj.indexOf('<HelpEntry topic="review"')
  const helpOrg = subj.indexOf('<HelpEntry topic="organize"')
  const nextBlock = subj.indexOf('{view === \'subject\' ? (', topStart)
  c.ok(topStart > 0 && helpReview > topStart && helpReview < nextBlock, '复习本：review 帮助须在顶栏（分段 Tab 行）内')
  c.ok(helpOrg > topStart && helpOrg < nextBlock, '复习本：我的文档视图须直达 organize 帮助')
  c.ok(/flex-1/.test(subj.slice(topStart, helpReview)), '复习本：分段 Tab 须 flex-1 与帮助同排')

  const rec = code(REC)
  const seg = rec.indexOf('<SegmentedTabs<Mode>')
  const recHelp = rec.indexOf("<HelpEntry topic={mode === 'split' ? 'split' : mode === 'doc' ? 'import-doc' : 'input'} compact />")
  c.ok(seg > 0 && recHelp > seg && recHelp - seg < 1200, '录入页：帮助须紧跟模式切换 SegmentedTabs 同一行')
  c.ok(!/SegmentedTabs<Mode>\s*\n\s*className="mb-4"/.test(rec), '录入页：mb-4 移入包裹行，不再只挂在 Tab 上')

  const sum = code(SUM)
  const hint = sum.indexOf('选好范围后，在底部选用途和格式导出')
  const sumHelp = sum.indexOf('<HelpEntry topic="export"')
  c.ok(hint > 0 && sumHelp > hint && sumHelp - hint < 160, '汇总页：帮助须与页首提示文字同排')
})

m.test('A4 题目详情：双分支都有帮助；删除入口改危险色独立按钮', (c) => {
  const d = code(DETAIL)
  const helps = d.match(/<HelpEntry topic="edit"/g) || []
  c.eq(helps.length, 2, '题目详情须在图片分支与题目分支各挂一处帮助')
  const firstHelp = d.indexOf('<HelpEntry topic="edit"')
  const secondHelp = d.indexOf('<HelpEntry topic="edit"', firstHelp + 1)
  const branchStart = d.indexOf('if (item && item.kind === \'image\')')
  c.ok(branchStart > 0 && firstHelp > branchStart && firstHelp < secondHelp, '两处帮助须在各自分支之前（图片分支在前、题目分支在后）')
  c.ok(secondHelp > branchStart && d.indexOf('已掌握</Text>', secondHelp) > secondHelp, '题目分支帮助须在「已掌握」卡片之前')
  c.ok(/>删除这条记录</.test(d), '删除入口文案保留')
  const delBlock = d.slice(d.indexOf('删除这条记录') - 260, d.indexOf('删除这条记录') + 60)
  c.ok(/style=\{\{ color: DANGER \}\}/.test(delBlock), '删除入口文字须用危险色（不得用品牌绿）')
  c.ok(/h-10 rounded-xl border border-border/.test(delBlock), '删除入口须为独立描边按钮且点击高度 40px')
  c.ok(/min-h-10 px-1 text-xs text-primary"[\s\S]{0,80}onClick=\{toggleReviewBook\}/.test(d),
    '已加入复习本 toggle 须补 min-h-10 热区（不再只有 16px 文字高）')
})

m.test('A5 固定栏与安全区：资料库实测顶栏高度；汇总贴底条接安全区 + 留足底部空白', (c) => {
  const lib = code(LIB)
  c.ok(/id="gk-topbar"/.test(lib), '资料库顶栏须有可测量 id')
  c.ok(/paddingTop: headerH/.test(lib), '资料库滚动区须用实测 headerH 留白')
  c.ok(!/paddingTop: 92/.test(lib), '资料库不得再写死 92px（会被顶栏压住）')
  c.ok(/measureHeader/.test(lib) && /select\('#gk-topbar'\)/.test(lib), '资料库须在挂载/切换选择态时实测顶栏高度')
  c.ok(/\[sel\.selecting\]/.test(lib), '进入/退出批量选择须重测（顶栏行高会变）')

  const sum = code(SUM)
  c.ok(/paddingBottom: `\$\{bottomBarPadding\(\)\}px`/.test(sum), '汇总贴底导出条须接 bottomBarPadding（避开 iOS 安全区）')
  c.ok(/180 \+ getSafeAreaInsets\(\)\.bottom/.test(sum), '汇总滚动内容底部留白须 ≥ 贴底条高度（约 156px + 安全区）')
  c.ok(!/className="px-4 pt-4 pb-32"/.test(sum), '汇总内容不得只留 pb-32（128px < 贴底条约 156px）')
})

m.test('B1 学习手册：「为什么这样设计」改为无边框分节标题', (c) => {
  const g = code(GUIDE)
  c.ok(!/rounded-2xl border border-border p-4">\s*<Text className="block text-sm font-semibold text-foreground">为什么这样设计/.test(g),
    '不得再有「只有标题的空卡片」')
  c.ok(/<View className="mt-8 mb-1">\s*<Text className="block text-base font-semibold text-foreground">为什么这样设计/.test(g),
    '应改为无边框分节标题（与下方 SECTIONS 同级）')
  c.ok(/mt-1 py-2/.test(g) && /className="py-2" onClick=\{\(\) => setShowFaq/.test(g), '可点折叠文案须补 ≥32px 热区')
})

m.test('B2 记忆页：时间芯片 32px+ / 主行动卡去投影 / 批量入口改 SelectionBar', (c) => {
  const s = code(MEM)
  c.ok(/rounded-full px-3 h-8 flex flex-row items-center/.test(s), '时间筛选芯片高度须 ≥32px（h-8）')
  c.ok(!/boxShadow/.test(s), '主行动卡不得带投影（纸感规范：rest 态无阴影）')
  c.ok(/<SelectionBar[\s\S]{0,120}enterLabel="批量选择"/.test(s), '批量入口须走标准 SelectionBar 描边按钮')
  c.ok(!/>\s*批量\s*<\/View>/.test(s), '不得再用 12px 裸文字「批量」作入口')
})

m.test('B3 导航标题：无独立标题的页面补齐页面 config', (c) => {
  const expect = [
    ['src/pages/memory/index.config.ts', '记忆'],
    ['src/pages/profile/index.config.ts', '我的'],
    ['src/pages/guide/index.config.ts', '学习手册'],
    ['src/pages/privacy/index.config.ts', '隐私政策'],
    ['src/pages/agreement/index.config.ts', '用户协议'],
    ['src/pages/doc-editor/index.config.ts', '编辑文档'],
  ]
  for (const [f, title] of expect) {
    c.ok(fs.existsSync(path.join(ROOT, f)), `${f} 须存在`)
    if (fs.existsSync(path.join(ROOT, f))) {
      c.ok(read(f).includes(`navigationBarTitleText: '${title}'`), `${f} 标题须为「${title}」`)
    }
  }
  // 已注册子页：记录此刻 / 记忆详情（与 index 同目录，按 Taro 约定取同名 .config.ts）
  for (const [f, title] of [['src/pages/memory/edit.config.ts', '记录此刻'], ['src/pages/memory/detail.config.ts', '记忆详情']]) {
    c.ok(fs.existsSync(path.join(ROOT, f)) && read(f).includes(`navigationBarTitleText: '${title}'`), `${f} 标题须为「${title}」`)
  }
})

m.test('C1 台账：D-275 登记、P-116 已实施、规则 04 记录', (c) => {
  const dec = read(DECISION)
  c.ok(/^## D-275/m.test(dec), 'decision-log 须有 D-275 条目')
  const prop = fs.readdirSync(path.join(ROOT, PROPOSALS)).find((f) => f.startsWith('P-116') && f.endsWith('.md'))
  c.ok(!!prop, '提案目录须有 P-116')
  if (prop) {
    const p = read(path.join(PROPOSALS, prop))
    c.ok(/提案号：\s*P-116/.test(p), 'P-116 须含提案号')
    c.ok(/状态：\s*(已批准|已实施)/.test(p), 'P-116 状态须为已批准/已实施')
    c.ok(/关联决策：\s*D-275/.test(p), 'P-116 须关联 D-275')
  }
  c.ok(/D-275/.test(read(RULE04)), '规则 04 须记录 D-275 布局约束')
})

export default m
