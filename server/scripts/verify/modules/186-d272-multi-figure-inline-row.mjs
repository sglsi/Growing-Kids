// 模块 186：D-272 同一题多幅图片并排排列（PDF 逐题版式 + Word 无边框表格）
//
// ── 触发（思傅 2026-12-17 真机）──────────────────────────────────────────────
//   「一道题中有多幅图时，可并排排列这些图片，不用竖排，如新生成的 15 道中的第 3 题、第 12 题」
//   生产实物（15 题汇总 PDF）：第 3 题 3 张内嵌切图竖排占近整页；第 13 题（3 张）同样竖排。
//
// ── 修复口径（D-272 / P-113）───────────────────────────────────────────────
//   ① question-block-layout：RowInput 加 figure?: boolean（仅真实图片标 true，文本块位图不标）；
//      新增 planImageRow（等行高、不放大、不超宽；行高 < 72pt 或 < 单张竖排高度 50% 返回 null）；
//      区块内连续题干（question）的多张 figure 贪心并排成一行（PlacedRow.cells），答案（answer）
//      与其余行原样单行（思傅 2026-12-17 修订：答案不用并排，只题目中的图片并排）；
//      allowSplit / 旧模式均按「视觉行」排版，非 split 模式压缩时 cells 等比同步压缩。
//   ② pdf.service PDF：rows 标 figure: !isTextUnit(u)；draw 循环支持 r.cells（逐格计算位置/面积）。
//   ③ pdf.service Word：仅连续题干图片缓冲成组（答案直接 pushSingle 竖排），组内用 planImageRow 并排，
//      写入无边框表格（Table/TableRow/TableCell，TableBorders.NONE，列宽含 gap）；
//      并排缩得太小或表格写失败回退原单图段落；答案图直接 pushSingle 竖排；text 文本块前 flush 缓冲。
//   ④ 未改库数据、未改接口/前端。
//
//   ⚠️ D-332 修订（2026-12-26）：figure 仅标题干内嵌切图（figure=true）；Word 并排缓冲
//      改由 canJoinFigureRow 按「同题 + figure=true」判定，换题必 flush（不同题目绝不并排）；
//      对齐改为图形居中、题干整题裁图/答案图左对齐。本模块 A2/A3 断言已随 D-332 同步。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 契约：RowInput.figure + PlacedRow.cells + planImageRow 导出与阈值常量
//   A2 PDF 链：figure 标记 + cells 绘制分支
//   A3 Word 链：Table/TableBorders.NONE + 缓冲冲刷 + planImageRow + 回退单图
//   B1 并排动态：3 图并排一行、等高、x 递增不重叠、总宽 ≤ bin.width
//   B2 角色口径：question 组并排、answer 组保持单图竖排（不并为并行）
//   B3 阈值：宽图不硬并排（planImageRow=null）；永不放大（h ≤ 最小原图高）
//   B4 位置/跨页：含 cells 的视觉行不越界、不重叠；allowSplit 跨页保持原文顺序
//   C1 台账 D-272 + 提案 P-113 + 报告在场

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M186', 'D-272 同一题多幅图片并排排列（PDF/Word）')

const ROOT = path.resolve(process.cwd(), '..')
const LAYOUT = 'server/src/pdf/question-block-layout.ts'
const PDF = 'server/src/pdf/pdf.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-113-同一题多幅图片并排排列-D272.md'
const REPORT = 'docs/reports/同一题多幅图片并排排列-D272-20261217.md'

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

m.test('A1 契约：figure 标记 / PlacedCell / planImageRow / 阈值常量', (c) => {
  const s = read(LAYOUT)
  c.ok(/figure\?: boolean/.test(s), 'RowInput 必须新增 figure?: boolean 标记真实图片行')
  c.ok(/export interface PlacedCell/.test(s) && /cells\?: PlacedCell\[\]/.test(s),
    'PlacedRow 必须支持 cells（多图并排行内各图）')
  c.ok(/export function planImageRow/.test(s) && /export interface ImageRowPlan/.test(s),
    '必须导出可复用的 planImageRow（PDF pt / Word px 共用）')
  c.ok(/export const MIN_IMAGE_ROW_HEIGHT_PT = 72/.test(s) &&
    /export const MIN_IMAGE_ROW_HEIGHT_RATIO = 0\.5/.test(s),
    '并排可读阈值须为 72pt 且不低于单张竖排高度 50%')
  c.ok(/const minOrigH = Math\.min\(\.\.\.imgs\.map\(\(i\) => i\.height\)\)/.test(s) &&
    /Math\.min\(maxHeight, minOrigH, avail \/ ratioSum\)/.test(s),
    'planImageRow 行高必须受原图最小高/最大高/可用宽约束（不放大、不超宽）')
})

m.test('A2 PDF 链：只标真实图片 figure + 绘制支持 cells', (c) => {
  const s = read(PDF)
  // D-332 修订：figure 只标「题目图形」（题干内嵌切图 figure=true）；整题裁图/文本块/答案图不并排
  c.ok(/figure: u\.figure === true/.test(s), 'PDF rows 必须只给题目图形标 figure（D-332）')
  c.ok(/const cells = r\.cells && r\.cells\.length/.test(s) &&
    /PAGE_MARGIN \+ r\.x \+ c\.x/.test(s) &&
    /contentTop - \(r\.y \+ c\.y \+ c\.height\)/.test(s),
    'PDF 绘制循环必须支持 r.cells 并叠加行/格偏移')
  c.ok(/const flow = buildFlowRows\(b\.rows \|\| \[\], bin, maxH, rowGap\)/.test(s) === false,
    '布局分组逻辑只在 question-block-layout 单真源，不在 pdf.service 重写')
  const layout = read(LAYOUT)
  c.ok(/function buildFlowRows/.test(layout) &&
    /r\.figure && r\.kind === 'question'/.test(layout) &&
    /if \(!valid\(nx\) \|\| !nx\.figure \|\| nx\.kind !== 'question'\) break/.test(layout),
    '只有连续题干的 figure 行才并排（答案图不并排）')
})

m.test('A3 Word 链：仅连续题干图片缓冲 → 无边框表格并排（答案竖排、失败回退单图）', (c) => {
  const s = read(PDF)
  const docxPart = s.slice(s.indexOf('async combineIntoDocx('), s.indexOf('/** 归档进文档页'))
  c.ok(/Table, TableRow, TableCell, TableBorders, WidthType/.test(s),
    'Word 并排必须使用 docx 的 Table/TableRow/TableCell 等导出')
  c.ok(/const flushImages = \(\) => \{/.test(docxPart), 'Word 链必须有图片缓冲冲刷函数')
  // D-332 修订：Word 缓冲改由 canJoinFigureRow 判定（同题 + figure=true 才进并排；换题/非图形先 flush）
  c.ok(/canJoinFigureRow\(pending\.length \? pending\[0\]\.groupKey : null, unit\)/.test(docxPart) &&
    /if \(!canJoin\) \{\s*flushImages\(\)/.test(docxPart),
    'Word 并排缓冲必须按 canJoinFigureRow 判定，不满足先 flush（D-332）')
  c.ok(/unit\.role !== 'question' \|\| unit\.figure !== true\) \{\s*pushSingle\(unit\)/.test(docxPart),
    '答案/解析图片与整题裁图（非题目图形）不得进并排缓冲，必须直接走单图顺排段落')
  c.ok(/isTextUnit\(unit\)\) \{[\s\S]{0,120}flushImages\(\)/.test(docxPart),
    '文本块会打断连续性，进入文本块前必须冲刷已缓冲图片')
  c.ok(/borders: TableBorders\.NONE/.test(docxPart) && /columnWidths: cols/.test(docxPart) &&
    /alignment: AlignmentType\.CENTER/.test(docxPart),
    '并排表格须无边框、列宽含 gap、整体居中')
  c.ok(/planImageRow\([\s\S]{0,200}DOCX_MAX_W, DOCX_MAX_H, DOCX_ROW_GAP, DOCX_MIN_ROW_H/.test(docxPart),
    'Word 并排必须复用 planImageRow（px 口径，阈值 96px≈72pt）')
  c.ok(/const DOCX_MIN_ROW_H = Math\.round\(MIN_IMAGE_ROW_HEIGHT_PT \* \(96 \/ 72\)\)/.test(docxPart),
    'Word 并排行高下限须与 PDF 72pt 同口径换算')
  c.ok(/if \(table\) children\.push\(table\)[\s\S]{0,120}pushSingle\(group\[k\]\)/.test(docxPart),
    '表格写入失败必须回退竖排单图，不得丢图')
  c.ok(/const children: Array<Paragraph \| Table> = \[/.test(docxPart),
    'children 类型必须容纳 Table 节点')
})

m.test('B1 动态并排：3 张等比例图 → 一行 cells、等高、不重叠、总宽不超 bin', async (c) => {
  const { layoutQuestionBlocks, planImageRow } = await loadTs(LAYOUT, 'd272-layout')
  const bin = { width: 520, height: 740 }
  const blocks = [
    { key: 'q3', label: '第3题', rows: [
      { key: 'l', width: 100, height: 24, kind: 'label' },
      { key: 't', width: 1400, height: 350, kind: 'question' },
      { key: 'q3#inline-1', width: 256, height: 244, kind: 'question', figure: true },
      { key: 'q3#inline-2', width: 265, height: 255, kind: 'question', figure: true },
      { key: 'q3#inline-3', width: 305, height: 247, kind: 'question', figure: true },
    ] },
  ]
  const plan = planImageRow(blocks[0].rows.slice(2), bin.width, 740 * 0.6)
  c.ok(plan && plan.cells.length === 3, '3 张内嵌切图必须能并排（第3题场景）')
  c.ok(plan.cells.every((x) => Math.abs(x.height - plan.height) < 1e-6), '并排同一行必须等高（等比缩放）')
  c.ok(plan.cells.every((x) => x.height <= 244 + 1e-6), '并排行高不得放大原图（≤ 最小原图高）')
  let maxR = 0
  for (let i = 0; i < plan.cells.length; i += 1) {
    const x = plan.cells[i]
    c.ok(x.x >= maxR - 1e-6, `第 ${i + 1} 张起始 x 不得与前图重叠`)
    maxR = x.x + x.width
  }
  c.ok(maxR <= bin.width + 1e-6, '并排总宽不得超出可用宽')
  const pages = layoutQuestionBlocks(blocks, bin, { allowSplit: true })
  const rows = pages.flatMap((p) => p.blocks.flatMap((b) => b.rows))
  const merged = rows.find((r) => Array.isArray(r.cells))
  c.ok(!!merged && merged.cells.length === 3, '版式输出必须出现含 3 个 cells 的视觉行')
  c.eq(merged.key, 'q3#inline-1', '并排行 key 取首图 key（保持行顺序不变）')
  c.ok(rows.filter((r) => r.key.startsWith('q3#inline-')).length === 1, '3 张图只占一个视觉行')
  c.ok(rows[0].key === 'l' && rows[1].key === 't', '标签/题干文本行在并排行之前且顺序不变')
})

m.test('B2 角色口径：question 组并排、answer 组保持竖排（不并为并行）', async (c) => {
  const { layoutQuestionBlocks } = await loadTs(LAYOUT, 'd272-layout')
  const bin = { width: 520, height: 740 }
  const blocks = [
    { key: 'q1', label: '第1题', rows: [
      { key: 'l', width: 100, height: 24, kind: 'label' },
      { key: 'q#1', width: 260, height: 240, kind: 'question', figure: true },
      { key: 'q#2', width: 260, height: 240, kind: 'question', figure: true },
      { key: 'a#1', width: 260, height: 240, kind: 'answer', figure: true },
      { key: 'a#2', width: 260, height: 240, kind: 'answer', figure: true },
    ] },
  ]
  const pages = layoutQuestionBlocks(blocks, bin, { allowSplit: true })
  const rows = pages.flatMap((p) => p.blocks.flatMap((b) => b.rows))
  const grouped = rows.filter((r) => Array.isArray(r.cells))
  c.eq(grouped.length, 1, '只有题面 2 图并为 1 个并行；答案 2 图不得并排')
  c.ok(grouped[0].cells.every((x) => x.key.startsWith('q#')) && grouped[0].kind === 'question', '并行只含题面图')
  const ansRows = rows.filter((r) => r.key.startsWith('a#'))
  c.eq(ansRows.length, 2, '答案 2 张图必须各自单行（2 个视觉行）')
  c.ok(ansRows.every((r) => !r.cells && r.kind === 'answer'), '答案行不得带 cells')
  c.ok(ansRows.map((r) => r.key).join(',') === 'a#1,a#2', '答案图保持原顺序竖排（可跨页续排）')
  // 仅答案多图、无题面图：同样不得并排
  const onlyAns = layoutQuestionBlocks([{ key: 'q2', label: '', rows: [
    { key: 'a#3', width: 260, height: 240, kind: 'answer', figure: true },
    { key: 'a#4', width: 260, height: 240, kind: 'answer', figure: true },
  ] }], bin, { allowSplit: true }).flatMap((p) => p.blocks.flatMap((b) => b.rows))
  c.ok(onlyAns.length === 2 && onlyAns.every((r) => !r.cells), '纯答案多图也不并排')
  // 文本块不并排
  const rows2 = [
    { key: 't1', width: 1400, height: 300, kind: 'question' },
    { key: 't2', width: 1400, height: 300, kind: 'question' },
  ]
  const p2 = layoutQuestionBlocks([{ key: 'x', label: '', rows: rows2 }], bin, { allowSplit: true })
  const r2 = p2.flatMap((p) => p.blocks.flatMap((b) => b.rows))
  c.ok(r2.length === 2 && r2.every((r) => !r.cells), '未标 figure 的文本块位图不得被并排')
})

m.test('B3 阈值：宽图不硬并排；单张图保持原样', async (c) => {
  const { planImageRow, layoutQuestionBlocks } = await loadTs(LAYOUT, 'd272-layout')
  // 3 张 1500×300 宽图：并排后行高仅 ~33 < 72 → 拒绝
  const wide = [1, 2, 3].map((i) => ({ key: 'w' + i, width: 1500, height: 300 }))
  c.eq(planImageRow(wide, 520, 444), null, '并排缩到 72pt 以下的宽图必须回退竖排')
  // 2 张高图可并排
  const tall = [1, 2].map((i) => ({ key: 't' + i, width: 300, height: 400 }))
  const p = planImageRow(tall, 520, 444)
  c.ok(p && p.cells.length === 2 && p.height <= 400, '2 张正常图可并排且不放大')
  // 单张不并排
  c.eq(planImageRow([{ key: 's', width: 300, height: 300 }], 520, 444), null, '单张不进入并行')
  // 宽图在版式里保持各自单行
  const blocks = [{ key: 'q', label: '', rows: wide.map((w) => ({ ...w, kind: 'question', figure: true })) }]
  const rows = layoutQuestionBlocks(blocks, { width: 520, height: 740 }, { allowSplit: true })
    .flatMap((pg) => pg.blocks.flatMap((b) => b.rows))
  c.ok(rows.length === 3 && rows.every((r) => !r.cells), '不可并排的宽图必须保持竖排（一图一行）')
})

m.test('B4 跨页与旧模式：并行不拆、不越界不重叠；压缩时 cells 等比缩放', async (c) => {
  const { layoutQuestionBlocks } = await loadTs(LAYOUT, 'd272-layout')
  const bin = { width: 520, height: 400 }
  const blocks = []
  for (let i = 0; i < 4; i += 1) {
    blocks.push({ key: 'q' + i, label: '题' + i, rows: [
      { key: `l${i}`, width: 90, height: 24, kind: 'label' },
      { key: `f${i}a`, width: 250, height: 230, kind: 'question', figure: true },
      { key: `f${i}b`, width: 250, height: 230, kind: 'question', figure: true },
    ] })
  }
  const pages = layoutQuestionBlocks(blocks, bin, { allowSplit: true })
  const all = pages.flatMap((p) => p.blocks.flatMap((b) => b.rows))
  c.ok(all.filter((r) => r.cells).length === 4, '4 道双图题必须各成 1 个并行')
  let bad = false
  for (const p of pages) {
    const rs = p.blocks.flatMap((b) => b.rows)
    for (const r of rs) if (r.y < -0.01 || r.y + r.height > bin.height + 0.01) bad = true
    for (let i = 0; i < rs.length; i += 1) for (let j = i + 1; j < rs.length; j += 1) {
      const a = rs[i]; const b = rs[j]
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
      const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
      if (ox > 0.1 && oy > 0.1) bad = true
    }
  }
  c.ok(!bad, '并行分页后不得越界或重叠')
  c.ok(all.filter((r) => r.key.endsWith('a')).length === 4 &&
    all.filter((r) => r.key.endsWith('b')).length === 0, '并行只输出一行 key（首图），子图在 cells 里')

  // 旧模式（练习卷 allowSplit=false）超高压缩：cells 同步缩放且不越界
  const packed = layoutQuestionBlocks(blocks.slice(0, 1), bin)
  const rr = packed.flatMap((p) => p.blocks.flatMap((b) => b.rows))
  const g = rr.find((r) => r.cells)
  c.ok(!!g && g.cells.length === 2, '旧模式同样支持并行')
  const cellR = g.cells[1].x + g.cells[1].width
  c.ok(cellR <= bin.width + 1e-6 && g.height <= bin.height + 1e-6,
    '旧模式压缩后并行 cells 不得超出可用区')
  c.ok(g.cells.every((x) => x.height <= g.height + 1e-6), '压缩后 cells 高度不得超过行高')
})

m.test('C1 台账 D-272 / 提案 P-113 / 报告落盘', (c) => {
  c.ok(/## D-272/.test(read(DECISION)), 'decision-log 须有 D-272 条目')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '提案 P-113 须存在')
  c.ok(/关联决策：D-272/.test(read(PROPOSAL)), '提案须关联 D-272')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), '报告须存在')
})

export default m
