// 模块 242：D-333 PDF 里的图形也按 Word 居中（题干左对齐）
//
// ── 触发（思傅 2026-12-26）────────────────────────────────────────────────────
//   「PDF 里的图形也按 Word 居中」——D-332 已把 Word 单图段落改为「图形居中、题干/答案左对齐」，
//   但 PDF 版式（question-block-layout.ts）仍把所有行 x=0 左对齐。
//
// ── 口径（D-333）────────────────────────────────────────────────────────────
//   ① 仅「题干内嵌图形」（RowInput.figure=true 且 kind=question）的行水平居中：
//      单张图形行 x = (bin.width - 行宽)/2；同题多图形并排行整体居中（cells 相对偏移不变）。
//   ② 题干整题裁图（figure 未标）、题干文字/文本块位图、答案图、题号/解析标签、做题空白
//      一律保持 x=0 左对齐（与 Word 的 CENTER/LEFT 判定同源：都只看 figure）。
//   ③ allowSplit（含答案跨页）与旧模式（练习卷整块压缩）两条路径都要居中，
//      压缩后按压缩后的宽度重新居中（保持中心与页面中线重合）。
//   ④ 不改 pdf.service 的绘制坐标公式（仍是 PAGE_MARGIN + r.x + c.x）——
//      layout 只把居中行的 r.x 算好，绘制层零改动；D-332 的 Word 对齐保持不变。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M242', 'D-333 PDF 图形居中（与 Word 同口径）')

const ROOT = path.resolve(process.cwd(), '..')
const LAYOUT = 'server/src/pdf/question-block-layout.ts'
const PDF = 'server/src/pdf/pdf.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-26.md'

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

const near = (a, b) => Math.abs(a - b) < 1e-6

m.test('A1 版式动态：单张题干图形居中，其余行左对齐', async (c) => {
  const { layoutQuestionBlocks } = await loadTs(LAYOUT, 'd333-layout')
  const bin = { width: 520, height: 740 }
  const pages = layoutQuestionBlocks([
    {
      key: 'q1',
      label: '1',
      rows: [
        { key: 'q1:title', width: 120, height: 20, kind: 'label' },
        { key: 'q1#q0', width: 300, height: 200, kind: 'question' }, // 整题裁图（非图形）
        { key: 'q1#inline-1', width: 260, height: 160, kind: 'question', figure: true },
        { key: 'q1#a0', width: 300, height: 180, kind: 'answer' },
        { key: 'q1#space', width: 1, height: 24, kind: 'space' },
      ],
    },
  ], bin, { allowSplit: true })
  const rows = pages[0].blocks[0].rows
  const byKey = (k) => rows.find((r) => r.key === k)
  c.ok(near(byKey('q1:title').x, 0), '题号标签保持左对齐')
  c.ok(near(byKey('q1#q0').x, 0), '题干整题裁图（非图形）保持左对齐')
  c.ok(near(byKey('q1#a0').x, 0), '答案图保持左对齐')
  c.ok(near(byKey('q1#space').x, 0), '做题空白保持左对齐')
  const fig = byKey('q1#inline-1')
  c.ok(near(fig.width, 260), '图形行宽不被放大（只缩不放）')
  c.ok(near(fig.x + fig.width / 2, bin.width / 2), '单张题干图形必须水平居中（行中心 = 页面中线）')
})

m.test('A2 版式动态：同题多图形并排行整体居中，cells 相对排版不变', async (c) => {
  const { layoutQuestionBlocks } = await loadTs(LAYOUT, 'd333-layout')
  const bin = { width: 520, height: 740 }
  const pages = layoutQuestionBlocks([
    {
      key: 'q1',
      label: '1',
      rows: [
        { key: 'q1#inline-1', width: 200, height: 150, kind: 'question', figure: true },
        { key: 'q1#inline-2', width: 200, height: 150, kind: 'question', figure: true },
      ],
    },
  ], bin, { allowSplit: true })
  const row = pages[0].blocks[0].rows[0]
  c.ok(row.cells && row.cells.length === 2, '同题两张图形仍并排（D-272 保持）')
  c.ok(near(row.cells[0].x, 0), '并排行第 1 格相对偏移仍为 0')
  c.ok(near(row.cells[1].x, row.cells[0].width + 10), '并排行格间距仍为 10pt')
  c.ok(near(row.x + row.width / 2, bin.width / 2), '并排行整体水平居中')
  c.ok(near(row.x + row.cells[0].x, (bin.width - row.width) / 2), '第 1 格起点 = 居中起点')
})

m.test('A3 旧模式（不跨页）也居中，整块压缩后中心仍与页面中线重合', async (c) => {
  const { layoutQuestionBlocks } = await loadTs(LAYOUT, 'd333-layout')
  const bin = { width: 520, height: 300 }
  const pages = layoutQuestionBlocks([
    {
      key: 'q1',
      label: '1',
      rows: [
        { key: 'q1#q0', width: 300, height: 100, kind: 'question' },
        { key: 'q1#inline-1', width: 260, height: 160, kind: 'question', figure: true },
        { key: 'q1#a0', width: 300, height: 200, kind: 'answer' },
      ],
    },
  ], bin, { allowSplit: false, maxRowHeightRatio: 1 })
  const rows = pages[0].blocks[0].rows
  const byKey = (k) => rows.find((r) => r.key === k)
  c.ok(near(byKey('q1#q0').x, 0), '旧模式：整题裁图左对齐')
  const fig = byKey('q1#inline-1')
  c.ok(fig.x > 0 && near(fig.x + fig.width / 2, bin.width / 2), '旧模式：题干图形居中（含整块压缩后重算）')
  c.ok(near(byKey('q1#a0').x, 0), '旧模式：答案图左对齐')
})

m.test('B1 源接线：布局按 figure 判居中；PDF 绘制沿用 r.x；Word 对齐不变', (c) => {
  const layout = read(LAYOUT)
  const pdf = read(PDF)
  c.ok(/center: r\.figure === true && r\.kind === 'question'/.test(layout),
    '单行居中判定必须是「figure=true 且 kind=question」')
  c.ok(/f\.center \? Math\.max\(0, \(bin\.width - placedWidth\) \/ 2\) : 0/.test(layout),
    'allowSplit 路径必须按居中标志计算 x')
  c.ok(/f\.center \? Math\.max\(0, \(bin\.width - w\) \/ 2\) : 0/.test(layout),
    '旧模式路径也必须按居中标志计算 x')
  c.ok(/kind: role,\s*\n\s*width: bestPlan\.width,\s*\n\s*height: bestPlan\.height,\s*\n\s*cells: bestPlan\.cells,[\s\S]{0,120}center: true/.test(layout),
    '同题多图形并排行必须整体居中')
  c.ok(/x: PAGE_MARGIN \+ r\.x \+ c\.x/.test(pdf), 'PDF 绘制仍用 r.x + c.x（布局算好偏移，绘制层零重复逻辑）')
  c.ok(/figure: u\.figure === true/.test(pdf) && /alignment: s\.figure \? AlignmentType\.CENTER : AlignmentType\.LEFT/.test(pdf),
    'D-332 的 figure 标记与 Word CENTER/LEFT 判定必须保持')
})

m.test('C1 台账 D-333 / 当日日志', (c) => {
  c.ok(/## D-333/.test(read(DECISION)), 'decision-log 须有 D-333 条目')
  c.ok(fs.existsSync(path.join(ROOT, LOG)) && /D-333/.test(read(LOG)), '当日日志 2026-12-26.md 须记录 D-333')
})

export default m
