// 模块 184：D-270 题干有文字+图片时默认出卷按「文字+内嵌切图」，不显示原始输入整题图
//
// ── 触发（思傅 2026-12-17 真机）──────────────────────────────────────────────
//   「当题目的题干有文字和图片时，默认生成的汇总 pdf/word 文档，按这道题目中的文字和图片显示，
//    即不显示原始输入的图片（因为该图片中的内容已经转换为了文字及图片）」
//   生产实物：7 条 kind=question 为 figure_mode='whole' + 有题干文字 + question_inline_figures 非空
//   + 题干无 [图N] 锚点（历史回填遗留）⇒ 汇总 PDF/Word 走 whole，只印原始整题裁块，
//   用户校对过的文字与切图都不出现。
//
// ── 修复口径（D-270）─────────────────────────────────────────────────────────
//   ① question-figure-mode.resolveFigureMode：question.trim() 非空且 question_inline_figures 非空
//      ⇒ 无论存储 figure_mode（whole/none/page）一律 inline（文字+内嵌切图）；
//      无内嵌切图的题仍按原档位（whole 整题图兜底），D-269 空题干兜底不变。
//   ② 两条出卷链（pdf.service.fetchImages / document.service.questionParagraphs）：
//      不再「无 [图N] 就只出文字」——无锚点的内嵌切图按 slot 升序追加到题干文字之后
//      （与前端 questionRichHtml D-158 同口径）；DOCX 仍受 MAX_IMAGES_PER_QUESTION 上限。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 定档规则：文字+内嵌切图 ⇒ inline（覆盖 whole/none/page），无切图仍 whole
//   A2 PDF 链：无 [图N] 也切 run；未消费切图排序追加；旧 hasInlineFigure 门已移除
//   A3 DOCX 链：移除 !hasInlineFigure 早退；未消费切图排序追加且受图片上限约束
//   B1 动态定档：边界组合
//   B2 动态切段：无锚点仍返回整段文字（由链层补追切图）
//   C1 台账 D-270 + 提案 P-111 + 报告在场

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M184', 'D-270 题干文字+内嵌切图默认出卷（不显示原始整题图）')

const ROOT = path.resolve(process.cwd(), '..')
const FIG = 'server/src/shared/question-figure-mode.ts'
const RUNS = 'server/src/shared/inline-figure-runs.ts'
const PDF = 'server/src/pdf/pdf.service.ts'
const DOC = 'server/src/document/document.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-111-汇总默认文字加内嵌图不显示原始整题图-D270.md'
const REPORT = 'docs/reports/汇总默认文字加内嵌图-D270-20261217.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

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

m.test('A1 定档规则：题干文字+内嵌切图一律 inline（覆盖 whole/none/page）', (c) => {
  const s = read(FIG)
  c.ok(/const preferInline = question\.trim\(\) !== '' && figs\.length > 0/.test(s),
    '🔴 D-270：resolveFigureMode 必须定义「题干有文字 + 内嵌切图 ⇒ inline」')
  c.ok(/const resolved: FigureMode = preferInline \? 'inline' : rescueWhole \? 'whole' : mode/.test(s),
    'resolved 必须先走 preferInline，再走 D-269 的 rescueWhole（两者互不影响）')
  c.ok(/withStem: resolved === 'inline' \|\| resolved === 'none'/.test(s) &&
    /withWhole: resolved === 'whole' \|\| resolved === 'page'/.test(s),
    '文字与整题图互斥派生必须保持（inline 时 withStem=true / withWhole=false）')
})

m.test('A2 PDF 链：无 [图N] 也切 run，未消费的内嵌切图按 slot 升序追加', (c) => {
  const s = read(PDF)
  c.ok(!/if\s*\(\s*hasInlineFigure\(stem\)\s*\)/.test(s),
    '🔴 D-270：PDF 不得再以 hasInlineFigure(stem) 为门（无锚点会丢掉全部切图）')
  c.ok(/const stemRuns = splitQuestionRuns\(stem, \(slot\) => keyBySlot\.get\(slot\)\)/.test(s),
    'PDF 必须始终对题干切 run（无锚点得到单个文字 run）')
  c.ok(/consumedSlots\.add\(run\.slot\)/.test(s), '必须记录已被 [图N] 消费的 slot')
  c.ok(/\.filter\(\(s\) => !consumedSlots\.has\(s\)\)\.sort\(\(a, b\) => a - b\)/.test(s),
    '未消费切图必须按 slot 升序追加（与前端 D-158 同口径）')
  c.ok(/url: keyBySlot\.get\(slot\)!/.test(s) && /#inline-\$\{slot\}/.test(s),
    '未消费切图必须作为图片单元入卷（#inline-<slot>）')
})

m.test('A3 DOCX 链：移除无锚点早退，未消费切图排序追加且受图片上限约束', (c) => {
  const s = read(DOC)
  c.ok(!/if\s*\(\s*!hasInlineFigure\(question\)\)\s*return/.test(s),
    '🔴 D-270：DOCX 不得在无 [图N] 时早退（会只剩文字丢切图）')
  c.ok(/const rest = \[\.\.\.keyBySlot\.entries\(\)\]\.filter\(\(\[slot\]\) => !consumed\.has\(slot\)\)\.sort\(\(a, b\) => a\[0\] - b\[0\]\)/.test(s),
    'DOCX 未消费切图必须按 slot 升序追加')
  c.ok(/embedded >= MAX_IMAGES_PER_QUESTION/.test(s) && /this\.inlineFigureParagraph\(key\)/.test(s),
    'DOCX 追加切图必须走 inlineFigureParagraph 且受单题图片上限约束')
  c.ok(!/hasInlineFigure/.test(s), 'DOCX 不应再依赖 hasInlineFigure（无锚点也要出图）')
})

m.test('B1 动态定档：文字+切图→inline；只有整题图→whole；D-269 空题干兜底不变', async (c) => {
  const FM = await loadTs(FIG, 'question-figure-mode-d270')
  const figs = [{ slot: 1, file_key: 'f' }]
  for (const mode of ['whole', 'none', 'page', 'inline', undefined]) {
    const r = FM.resolveFigureMode({
      ...(mode ? { figure_mode: mode } : {}),
      question: '已知条件如图，求面积',
      question_images: ['raw'],
      question_inline_figures: figs,
    })
    c.ok(r.mode === 'inline' && r.withStem && !r.withWhole,
      `文字+内嵌切图（figure_mode=${String(mode)}）必须 inline`)
  }
  const markerFree = FM.resolveFigureMode({ figure_mode: 'whole', question: '文字题干（无锚点）', question_inline_figures: figs })
  c.ok(markerFree.mode === 'inline' && markerFree.withStem && !markerFree.withWhole,
    '无 [图N] 锚点的历史回填题也必须走 inline')
  const onlyWhole = FM.resolveFigureMode({ figure_mode: 'whole', question: '文字题干', question_images: ['raw'] })
  c.ok(onlyWhole.mode === 'whole' && !onlyWhole.withStem && onlyWhole.withWhole,
    '无内嵌切图、只有原始整题图 ⇒ 保持 whole（图不能丢）')
  const d269 = FM.resolveFigureMode({ figure_mode: 'none', question: '', question_images: ['raw'] })
  c.ok(d269.mode === 'whole' && !d269.withStem && d269.withWhole, 'D-269 空题干兜底保持 whole')
  const pure = FM.resolveFigureMode({ question: '纯文字题' })
  c.ok(pure.mode === 'none' && pure.withStem && !pure.withWhole, '纯文字题保持 none')
})

m.test('B2 动态切段：无锚点返回单文字段，有锚点原位成败切图段，缺图留标记文字', async (c) => {
  const RN = await loadTs(RUNS, 'inline-figure-runs-d270')
  const plain = RN.splitQuestionRuns('第一行\n第二行', () => undefined)
  c.ok(plain.length === 1 && plain[0].kind === 'text' && plain[0].text === '第一行\n第二行',
    '无 [图N] 必须返回完整文字段（切图由链层排序追加）')
  const marked = RN.splitQuestionRuns('如图 [图1] 所示', (s) => (s === 1 ? 'url1' : undefined))
  c.ok(marked.length === 3 && marked[1].kind === 'figure' && marked[1].slot === 1 && marked[1].ref === 'url1',
    '有 [图1] 且可解析 ⇒ 原位成败 figure 段')
  const missing = RN.splitQuestionRuns('如图 [图2] 所示', () => undefined)
  c.ok(missing.length === 1 && missing[0].kind === 'text' && missing[0].text.includes('[图2]'),
    '缺图时 [图N] 原样留在文字（fail-closed）')
})

m.test('C1 台账 D-270 + 提案 P-111 + 报告在场', (c) => {
  const d = read(DECISION)
  c.ok(d.includes('## D-270'), '`docs/design/method/decision-log.md` 缺 D-270 条目')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
})

export default m
