// 模块 183：D-269 汇总 10 题只出 8 题（figure_mode=none 空题干漏题）+ Word 答案 LaTeX 存储码
//
// ── 触发（思傅 2026-12-17 真机反馈）──────────────────────────────────────────
//   ① 复习本加 10 题 → 汇总生成 PDF 只有 8 题；导出 Word（含答案）同样只有 8 题，
//      末尾还多出一条没有题面的答案。
//   ② Word 答案里显示 \sqrt{13}、\frac{-3±\sqrt{5}}{2} 这类 LaTeX 存储码，家长看不懂。
//   定位（生产 documents + timeline_items）：
//     10 条 source_ids 里 `2e5fd3a0`、`cac6e4f6` 两条为 figure_mode='none'、question=''，
//     但 question_images 各有 1 张题面图、content.answer 有答案。
//     `resolveFigureMode` 按显式 none ⇒ withStem=true/withWhole=false；题干为空 ⇒
//     fetchImages 一个 question 单元都不产 ⇒ 该题从 PDF/Word 整条消失；但答案块仍照发
//     ⇒ Word 出现 8 题 + 两条无题面的「答案」（用户看到的“多出一道答案”）。
//     `combineIntoDocx` 文本块直接写 b.lines 原串，没走 latexToReadable（PDF 链走了）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 定档兜底：显式 none + 空题干 + 有整题图 ⇒ whole（有题干 none 仍纯文字，不误伤）
//   A2 合成路径：fetchImages 题面 0 单元不发孤儿子答案 + Word 文本块过 latexToReadable
//   B1 动态判定：四种边界（none+空题干+有图 / none+有题干 / none+空题干+无图 / 老数据推断）
//   B2 动态 LaTeX：\sqrt{13} → √13、\frac{-3±\sqrt{5}}{2} → (-3±√5)/2、幂等
//   C1 台账 D-269 + 提案 P-110 + 报告在场（含未真机口径）

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M183', 'D-269 汇总漏题（空题干 figure_mode=none）+ Word 答案 LaTeX 可读化')

const ROOT = path.resolve(process.cwd(), '..')
const FIG = 'server/src/shared/question-figure-mode.ts'
const PDF = 'server/src/pdf/pdf.service.ts'
const DOC = 'server/src/document/document.service.ts'
const LATEX = 'server/src/pdf/latex.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-110-汇总漏题兜底与Word答案LaTeX可读化-D269.md'
const REPORT = 'docs/reports/汇总漏题与Word答案LaTeX修复-D269-20261217.md'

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

m.test('A1 定档兜底：显式 none + 空题干 + 有整题图 ⇒ whole（有题干仍 none）', (c) => {
  const s = read(FIG)
  c.ok(/const rescueWhole = mode === 'none' && question\.trim\(\) === '' && wholeKeys\.length > 0/.test(s),
    '🔴 D-269：resolveFigureMode 必须对「显式 none + 空题干 + 有整题图」兜底为 whole（否则该题整条消失）')
  c.ok(/const resolved: FigureMode = .*rescueWhole \? 'whole' : mode/.test(s),
    'resolved 必须把 rescueWhole 映射为 whole（D-270 起 inline 优先链在其前）')
  c.ok(/mode: resolved/.test(s) && /withStem: resolved === 'inline' \|\| resolved === 'none'/.test(s) &&
    /withWhole: resolved === 'whole' \|\| resolved === 'page'/.test(s),
    '返回必须走 resolved（withStem/withWhole 与最终 mode 一致，不能同时为 true）')
})

m.test('A2 合成路径：PDF/Word 文本块都过 LaTeX 可读化，且题面无单元不发孤儿子答案', (c) => {
  const pdf = read(PDF)
  const doc = read(DOC)
  c.ok(/const heading = latexToReadable\(b\.heading \|\| ''\)/.test(pdf) && /latexToReadable\(rawLine \|\| ''\)/.test(pdf),
    '🔴 D-269：Word 文本块（heading 与 lines）必须过 latexToReadable，⛔ 直接写 b.lines 存储码')
  c.ok(/const readable = latexToReadable\(rawLine \|\| ''\)[\s\S]{0,160}?readable\.split\('\\n'\)/.test(pdf),
    '必须先整体可读化再按 \\n 切段（行间公式展开后不能断行截断）')
  c.ok(/const unitStart = units\.length/.test(pdf) && /if \(units\.length === unitStart\) continue/.test(pdf),
    '🔴 D-269：includeAnswers 分支题面 0 单元必须 continue，不得产出孤儿子答案')
  c.ok(/if \(includeAnswers\) \{/.test(pdf), 'keep `if (includeAnswers) {`（M75 契约）')
  c.ok(/if \(decision\.withStem && stem\)/.test(pdf) && /if \(decision\.withWhole\)/.test(pdf),
    'D-269 不得拆掉 M114 的定档分支形态')
  c.ok(/const readable = latexToReadable\(text \|\| ''\)/.test(doc) && /readable\.split\('\\n'\)/.test(doc),
    'document.service 文本段落链同源可读化须保留（两链同口径）')
})

m.test('B1 动态判定：none 空题干有整题图被兜底；none 有题干/空题干无图不误伤', async (c) => {
  const FM = await loadTs(FIG, 'question-figure-mode-d269')
  const rescue = FM.resolveFigureMode({ figure_mode: 'none', question: '', question_images: ['k'] })
  c.ok(rescue.mode === 'whole' && !rescue.withStem && rescue.withWhole,
    'none + 空题干 + 有题面图必须走 whole（题面图进卷）')
  const stay = FM.resolveFigureMode({ figure_mode: 'none', question: '题干文字', question_images: ['k'] })
  c.ok(stay.mode === 'none' && stay.withStem && !stay.withWhole,
    '有题干的显式 none 必须保持纯文字（不误伤 M114 四档判定）')
  const noImg = FM.resolveFigureMode({ figure_mode: 'none', question: '   ', question_images: [] })
  c.ok(noImg.mode === 'none' && noImg.withStem && !noImg.withWhole, '无图的 none 保持 none')
  const legacy = FM.resolveFigureMode({ question: '题干', question_images: ['k'] })
  c.ok(legacy.mode === 'whole' && !legacy.explicit, '老数据无 figure_mode 推断不变')
  const legacyInline = FM.resolveFigureMode({
    question: '如图 [图1]', question_images: ['k'], question_inline_figures: [{ slot: 1, file_key: 'f' }],
  })
  c.ok(legacyInline.mode === 'inline', '老数据有 [图N]+inline 图源推断 inline 不变')
})

m.test('B2 动态 LaTeX：\sqrt{13} / \frac{-3±\sqrt{5}}{2} 转可读、幂等', async (c) => {
  const { latexToReadable } = await loadTs(LATEX, 'latex-d269')
  const a = latexToReadable('\\sqrt{13}')
  const b = latexToReadable('\\frac{-3±\\sqrt{5}}{2}')
  c.eq(a, '√13', '\\sqrt{13} 必须转成 √13')
  c.ok(!/\\sqrt|\\frac/.test(b) && /√5/.test(b) && /^\(-3±√5\)\/2$/.test(b), `分数答案须转可读：${b}`)
  c.eq(latexToReadable(a), a, '可读化幂等')
  c.eq(latexToReadable('-1或½'), '-1或½', '普通文本原样保留')
})

m.test('C1 台账 D-269 + 提案 P-110 + 报告在场（含根因与未真机口径）', (c) => {
  const d = read(DECISION)
  const i = d.indexOf('## D-269')
  c.ok(i > 0, '`docs/design/method/decision-log.md` 缺 D-269 条目')
  const sec = i > 0 ? d.slice(i, i + 5000) : ''
  c.ok(/figure_mode/.test(sec) && /10/.test(sec) && /8/.test(sec), 'D-269 须写明 10 题出 8 题与 figure_mode 空题干根因')
  c.ok(/LaTeX|可读化/.test(sec) && /M183/.test(sec), 'D-269 须写明 Word LaTeX 存储码根因与门禁 M183')
  c.ok(/未真机|真机复验|未验收/.test(sec), 'D-269 必须写清真机验收状态')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
})

export default m
