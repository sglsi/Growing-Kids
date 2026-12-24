// 模块 191：D-277 新手帮助 P3 —— 关键任务卡示意图 + manual-from-help 说明书同步 + FAQ 扩到 24 条（P-118）
//
// ── 背景 ────────────────────────────────────────────────────────────────────
//   GK-SRS-25 P3（§8.8 与说明书的关系 / §10 分期 P3）：
//   ① 关键任务卡配 1 张静态示意图（本实现选了 input 框选、export 汇总三入口、review 复习安排 3 张），
//      总体积 ≤300KB；
//   ② `scripts/manual-from-help.mjs` 以 help-content.ts 的 11 个任务为骨架生成说明书「附录 A：11 个任务照着做」，
//      `--check` 比对主题标题 / 步骤数 / 内容块；说明书 md + html 同步；
//   ③ 简报式 FAQ 从 21 条扩到 24 条（≥22），补齐 split / import-doc / memory 三个原空白主题。
//   纯前端静态与文档层：零网络、零接口、零库、零埋点。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 FAQ 扩充：合计 ≥22 条（24），11 个主题每主题至少 1 条，单主题 ≤3 条，q ≤26 字 / a ≤70 字
//   A2 示意图：3 张 PNG 存在且文件头合法、总体积 ≤300KB；guide 页引入并在步骤之前渲染（alt + caption）
//   A3 同步脚本：scripts/manual-from-help.mjs 存在且 `--check` 退出 0、输出 11 个任务主题 / 24 条 FAQ
//   A4 说明书一致：md/html 均含标记、11 个主题标题、`### A.N` 数量 11、FAQ 条数 24、目录有附录入口
//   B1 脚本入口：package.json 有 manual:sync / manual:check
//   B2 台账：GK-SRS-25 标 P3 已实施 + P3 实施记录；P-118 在场；decision-log 含 D-277；规则 04 含 D-277

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M191', 'D-277 新手帮助 P3（示意图 + 说明书同步脚本 + FAQ 扩充）')

const ROOT = path.resolve(process.cwd(), '..')
const CONTENT = 'src/constants/help-content.ts'
const GUIDE = 'src/pages/guide/index.tsx'
const SCRIPT_REL = 'scripts/manual-from-help.mjs'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'
const HELP_DIR = 'src/assets/help'
const FIGURES = ['flow-input.png', 'flow-export.png', 'flow-review.png']
const SRS25 = 'docs/design/GK-SRS-25-新手操作帮助与引导流程设计.md'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-118-新手帮助P3-示意图与说明书同步脚本与FAQ扩充-D277.md'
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

async function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(rel), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 FAQ 扩充：合计 25 条（≥22），11 主题每主题 ≥1 条、单主题 ≤3 条，问答简短', async (c) => {
  const { HELP_TASKS, HELP_TOPIC_IDS } = await loadTs(CONTENT, 'm191-faq')
  const len = (s) => [...s].length
  let total = 0
  for (const t of HELP_TASKS) {
    const f = t.faq || []
    c.ok(f.length >= 1, `${t.topic} 至少要有 1 条 FAQ（11 个主题全覆盖）`)
    c.ok(f.length <= 3, `${t.topic} FAQ 最多 3 条`)
    total += f.length
    for (const x of f) {
      c.ok(!!x.q && !!x.a, `${t.topic} FAQ 问答不得为空`)
      c.ok(len(x.q) <= 26, `${t.topic} FAQ 问句超 26 字：${x.q}`)
      c.ok(len(x.a) <= 70, `${t.topic} FAQ 答句超 70 字：${x.q}`)
    }
  }
  c.ok(total >= 22, `简报式 FAQ 合计须 ≥22 条（当前 ${total}）`)
  c.eq(total, 25, 'D-316 同步：当前学习手册 FAQ 合计 25 条（D-277 时为 24，后新增 1 条）')
  c.eq(HELP_TOPIC_IDS.length, 11, '主题数保持 11 个')
  for (const id of ['split', 'import-doc', 'memory']) {
    const t = HELP_TASKS.find((x) => x.topic === id)
    c.ok(Array.isArray(t.faq) && t.faq.length >= 1, `${id} 须有 FAQ（D-316 同步：split 已 2 条）`)
  }
  // 文案合规（沿用 M187 A4 / H2 口径）
  const s = stripComments(read(CONTENT))
  c.ok(!/提分|掌握度|智能水平|ZPD|打卡|排行榜|勋章|段位/.test(s), '新增 FAQ 不得含禁用宣称词/观察词')
  c.ok(!/D-\d+|P-\d+|M\d{2,}/.test(s), '用户可见内容不得出现内部编号')
  c.ok(!/Taro\.request\(|wx\.request\(|\bfetch\(/.test(s), '帮助内容源不得有网络调用')
})

m.test('A2 示意图：3 张 PNG 合法且总计 ≤300KB；guide 步骤前渲染（alt + caption）', (c) => {
  const dir = path.join(ROOT, HELP_DIR)
  c.ok(fs.existsSync(dir), `缺少目录 ${HELP_DIR}`)
  const pngs = fs.readdirSync(dir).filter((f) => f.endsWith('.png'))
  c.eq(pngs.sort().join(','), FIGURES.slice().sort().join(','), '示意图必须恰为 3 张（flow-input/export/review）')
  let total = 0
  for (const f of FIGURES) {
    const p = path.join(dir, f)
    c.ok(fs.existsSync(p), `缺少示意图 ${HELP_DIR}/${f}`)
    const buf = fs.readFileSync(p)
    c.ok(buf.length > 10 * 1024, `${f} 体积异常（${buf.length} B），可能是占位/损坏文件`)
    // PNG 魔数 89 50 4E 47
    c.ok(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47, `${f} 不是合法 PNG`)
    total += buf.length
  }
  c.ok(total <= 300 * 1024, `3 张示意图总体积须 ≤300KB（当前 ${total} B）`)

  const g = stripComments(read(GUIDE))
  c.ok(/import \{ View, Text, ScrollView, Image \} from '@tarojs\/components'/.test(g), 'guide 须引入 Taro Image')
  c.ok(/import helpInputImg from '@\/assets\/help\/flow-input\.png'/.test(g), 'guide 须引入 flow-input.png')
  c.ok(/import helpExportImg from '@\/assets\/help\/flow-export\.png'/.test(g), 'guide 须引入 flow-export.png')
  c.ok(/import helpReviewImg from '@\/assets\/help\/flow-review\.png'/.test(g), 'guide 须引入 flow-review.png')
  c.ok(/const HELP_FIGURES: Partial<Record<HelpTopic, \{ src: string; alt: string; caption: string \}>> = \{/.test(g),
    'guide 须有 HELP_FIGURES 映射（topic → src/alt/caption）')
  const keys = [...g.matchAll(/^  (input|export|review): \{$/gm)].map((x) => x[1])
  c.eq(keys.join(','), 'input,export,review', 'HELP_FIGURES 须覆盖 input / export / review 三个关键任务')
  c.eq((g.match(/alt: '/g) || []).length, 3, '每张示意图都要有 alt 文字说明')
  c.eq((g.match(/caption: '图：/g) || []).length, 3, '每张示意图都要有图注 caption')
  // 渲染：TaskCard 内取 fig，lead 之后、steps 之前
  c.ok(/const fig = HELP_FIGURES\[t\.topic\]/.test(g), 'TaskCard 须按 topic 取示意图')
  c.ok(/<Image className="block w-full" src=\{fig\.src\} mode="widthFix" ariaLabel=\{fig\.alt\} \/>/.test(g),
    '示意图须用 Image widthFix 渲染并带 ariaLabel')
  const leadIdx = g.indexOf('{t.lead}</Text>')
  const figIdx = g.indexOf('{fig ? (')
  const stepsIdx = g.indexOf('{t.steps.map')
  c.ok(leadIdx > 0 && figIdx > leadIdx, '示意图须在「一句话」之后渲染')
  c.ok(stepsIdx > figIdx, '示意图须在「步骤」之前渲染')
  c.ok(/rounded-xl border border-border overflow-hidden/.test(g), '示意图容器须沿用圆角 + 描边令牌')
  c.ok(!/Taro\.request\(|wx\.request\(|\bfetch\(/.test(g), '手册页必须零网络请求')
  // Taro 默认把图片内联成 base64 写进页面 JS；这里关掉内联，3 张图独立成 dist/assets/help/*.png
  const cfg = read('config/index.ts')
  c.ok(/imageUrlLoaderOption: \{[\s\S]{0,400}limit: 0/.test(cfg), 'mini 配置须关闭图片内联（imageUrlLoaderOption.limit: 0）')
  c.ok(/name: \(filePath: string\) => path\.relative\(path\.resolve\(__dirname, '\.\.', 'src'\), filePath\)/.test(cfg),
    'Windows 下须显式 name 返回相对 src 的产物路径（Taro 4.1.9 对 limit:0 未剥离绝对路径）')
})

m.test('A3 同步脚本：manual-from-help.mjs 存在，--check 通过且输出 11 主题 / 24 条 FAQ', (c) => {
  const p = path.join(ROOT, SCRIPT_REL)
  c.ok(fs.existsSync(p), `缺少同步脚本 ${SCRIPT_REL}`)
  const s = read(SCRIPT_REL)
  c.ok(/--check/.test(s), '脚本须支持 --check 只校验模式')
  c.ok(/HELP_TASKS/.test(s), '脚本须从 help-content.ts 的 HELP_TASKS 生成')
  c.ok(/help-tasks:start/.test(s) && /help-tasks:end/.test(s), '脚本须用 help-tasks 首尾标记定位附录区块')
  c.ok(!/fetch\(|https?:\/\//.test(s), '同步脚本不得联网')
  let out = ''
  let okRun = false
  try {
    out = execFileSync(process.execPath, [p, '--check'], { cwd: ROOT, encoding: 'utf8' })
    okRun = true
  } catch (e) {
    out = `${e.stdout || ''}${e.stderr || ''}`
  }
  c.ok(okRun, `manual-from-help.mjs --check 须退出 0（输出：${out.trim().slice(0, 300)}）`)
  c.ok(/说明书附录与学习手册一致/.test(out), '--check 输出须明确「一致」')
  c.ok(/11 个任务主题/.test(out) && /25 条 FAQ/.test(out), '--check 输出须包含 11 个任务主题与 25 条 FAQ')
})

m.test('A4 说明书一致：md/html 均有附录 A、11 主题标题、24 条 FAQ、目录入口', async (c) => {
  const { HELP_TASKS } = await loadTs(CONTENT, 'm191-manual')
  const faqTotal = HELP_TASKS.reduce((n, t) => n + (t.faq ? t.faq.length : 0), 0)
  const md = read(MANUAL_MD)
  const html = read(MANUAL_HTML)
  for (const [name, text] of [['md', md], ['html', html]]) {
    c.ok(text.includes('<!-- help-tasks:start -->') && text.includes('<!-- help-tasks:end -->'), `${name} 须有附录 A 首尾标记`)
    c.ok(text.includes('附录 A：11 个任务照着做'), `${name} 须有附录 A 标题`)
    for (const t of HELP_TASKS) {
      c.ok(text.includes(t.title), `${name} 缺主题标题：${t.title}`)
    }
  }
  c.eq((md.match(/^### A\.\d+ /gm) || []).length, 11, 'md 附录须有 11 个任务小节')
  c.eq((html.match(/<h3 id="help-appendix-\d+">/g) || []).length, 11, 'html 附录须有 11 个任务小节')
  c.eq((md.match(/^- \*\*问\*\*：/gm) || []).length, faqTotal, `md 附录 FAQ 条数须等于学习手册（${faqTotal}）`)
  c.eq((html.match(/<strong>问<\/strong>：/g) || []).length, faqTotal, `html 附录 FAQ 条数须等于学习手册（${faqTotal}）`)
  c.ok(md.includes('## 附录 A：11 个任务照着做（与「学习手册」同源）'), 'md 附录标题须与脚本生成一致')
  c.ok(md.includes('(#附录-a11-个任务照着做与学习手册同源)'), 'md 目录须有附录 A 锚点')
  c.ok(html.includes('<a href="#help-appendix">附录 A：11 个任务照着做</a>'), 'html 目录须有附录 A 入口')
  c.ok(html.includes('<h2 id="help-appendix">附录 A：11 个任务照着做（与「学习手册」同源）</h2>'), 'html 附录标题须与脚本生成一致')
  c.ok(html.includes('版本 2026-12-18'), 'html 页脚版本须随附录更新')
})

m.test('B1 脚本入口：package.json 有 manual:sync / manual:check', (c) => {
  const pkg = JSON.parse(read('package.json'))
  c.ok(/scripts\/manual-from-help\.mjs$/.test(pkg.scripts['manual:sync'] || ''), '须有 manual:sync 脚本')
  c.ok(/scripts\/manual-from-help\.mjs --check$/.test(pkg.scripts['manual:check'] || ''), '须有 manual:check 脚本')
})

m.test('B2 台账：GK-SRS-25 P3 已实施 + 实施记录；P-118 / D-277 / 规则 04 在场', (c) => {
  const srs = read(SRS25)
  c.ok(/P3 已实施/.test(srs), 'GK-SRS-25 头部状态须含「P3 已实施」')
  c.ok(/实施记录（P3 \/ D-277/.test(srs), 'GK-SRS-25 须有 P3 实施记录')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：已实施|状态：已批准/.test(p), 'P-118 提案状态须为已批准/已实施')
  const d = read(DECISION)
  c.ok(d.includes('## D-277'), 'decision-log.md 须有 D-277 条目')
  const r = read(RULE04)
  c.ok(r.includes('D-277'), '规则 04 须记录 D-277')
  c.ok(r.includes('manual-from-help'), '规则 04 须写明 manual-from-help 同步约束')
})

export default m
