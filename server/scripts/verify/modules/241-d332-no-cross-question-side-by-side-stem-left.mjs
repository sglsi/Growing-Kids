// 模块 241：D-332 不同题目不得并排 + 图形居中 / 题干左对齐（Word）
//
// ── 触发（思傅 2026-12-26 复习本「我的文档」实测）────────────────────────────
//   「最新生成的多科 9 题含答案文档中，由同一页面裁剪下来的 5 道题目，最后 2 道题目进行了
//    并列排版，明显错误：同一道题目中的图形可并排，不同题目之间需按顺序排列；
//    图形可以放置在页面中间，题干应放置在页面左侧（当前有些题干内容也按中间位置放置了）」
//
// ── 根因 ─────────────────────────────────────────────────────────────────────
//   ① Word combineIntoDocx（pdf.service.ts）：pending 只按「连续 question 图片」缓冲，
//      不区分题目（groupKey）、也不区分图片种类 ⇒ 同页裁出的 5 道整题图全进同一缓冲，
//      尾部两张满足 planImageRow 就被排成无边框表格 → 不同题目被并排。
//   ② Word singleImageParagraph 对全部图片一律 AlignmentType.CENTER ⇒ 题干整题裁图
//      也被居中（PDF 路径逐行左对齐，无此问题）。
//
// ── 修复口径（D-332）─────────────────────────────────────────────────────────
//   ① SourceMeta 加 figure?: boolean：只有题干内嵌切图（#inline-N）标 true；
//      整题裁图（#qN）/ 答案图 / 图片素材都不是图形。
//   ② question-block-layout 导出纯函数 canJoinFigureRow(prevGroupKey, next)：
//      仅同一题目（groupKey 相同）且 role=question + figure=true 才可进并排行。
//   ③ Word 缓冲：canJoinFigureRow 不成立先 flushImages；非「题干图形」直接 pushSingle 顺排。
//   ④ Word 单图段落对齐：figure=true → CENTER，其余 → LEFT（题干裁图、答案图左对齐）。
//   ⑤ PDF rows 的 figure 标记改为 u.figure === true（整题裁图不参与并排）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 纯函数 canJoinFigureRow：同题图形 true；异题 / 答案 / 整题裁图 false
//   A2 源文件接线：inline 图形打 figure:true；Word 缓冲/对齐、PDF figure 标记
//   A3 版式动态：不同题 block 永不并排；同题多图形仍并排（D-272 保持）
//   B1 场景复演：同页裁出的 5 道整题图按 Word 缓冲逻辑逐张顺排，无任何并排
//   C1 台账 D-332 + 当日日志 + M186 同步

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M241', 'D-332 不同题目不得并排 + 图形居中/题干左对齐（Word）')

const ROOT = path.resolve(process.cwd(), '..')
const LAYOUT = 'server/src/pdf/question-block-layout.ts'
const PDF = 'server/src/pdf/pdf.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-26.md'
const M186 = 'server/scripts/verify/modules/186-d272-multi-figure-inline-row.mjs'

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

m.test('A1 纯函数 canJoinFigureRow：仅同题图形可并排', async (c) => {
  const { canJoinFigureRow } = await loadTs(LAYOUT, 'd332-layout')
  const fig = { groupKey: 'q1', role: 'question', figure: true }
  c.eq(canJoinFigureRow('q1', fig), true, '同题图形可进入并排行')
  c.eq(canJoinFigureRow('q1', { ...fig, groupKey: 'q2' }), false, '不同题目（groupKey 不同）绝不并排')
  c.eq(canJoinFigureRow('q1', { groupKey: 'q1', role: 'answer', figure: true }), false, '答案图即使 figure=true 也不并排')
  c.eq(canJoinFigureRow('q1', { groupKey: 'q1', role: 'question' }), false, '未标 figure（整题裁图）不并排')
  c.eq(canJoinFigureRow('q1', { groupKey: 'q1', role: 'question', figure: false }), false, 'figure=false 不并排')
  c.eq(canJoinFigureRow(null, fig), true, '空缓冲时同题图形可开新行')
  c.eq(canJoinFigureRow(null, { groupKey: 'q1', role: 'question' }), false, '空缓冲非图形不得开并排行')
})

m.test('A2 源文件接线：图形标记 / Word 缓冲 / 对齐 / PDF figure', (c) => {
  const s = read(PDF)
  const docxPart = s.slice(s.indexOf('async combineIntoDocx('), s.indexOf('/** 归档进文档页'))
  c.ok(/#inline-\$\{run\.slot\}[\s\S]{0,160}figure: true/.test(s) &&
    /#inline-\$\{slot\}[\s\S]{0,160}figure: true/.test(s),
    '内嵌切图（#inline-N）两处 push 必须标 figure: true')
  c.ok(!/#q\$\{i\}[\s\S]{0,120}figure: true/.test(s), '整题裁图（#qN）不得标 figure: true')
  c.ok(/figure\?: boolean/.test(s) && /figure: u\.figure/.test(s), 'SourceMeta 须带 figure 并透传给下游单元')
  c.ok(/figure: u\.figure === true/.test(s), 'PDF rows 必须仅题干图形标 figure（整题裁图不并排）')
  c.ok(/import \{[^}]*canJoinFigureRow[^}]*\} from '\.\/question-block-layout'/.test(s),
    'pdf.service 须从版式单真源引入 canJoinFigureRow')
  c.ok(/canJoinFigureRow\(pending\.length \? pending\[0\]\.groupKey : null, unit\)/.test(docxPart) &&
    /if \(!canJoin\) \{\s*flushImages\(\)/.test(docxPart),
    'Word 缓冲必须按 canJoinFigureRow 判定，不成立先 flush')
  c.ok(/unit\.role !== 'question' \|\| unit\.figure !== true\) \{\s*pushSingle\(unit\)/.test(docxPart),
    '非题干图形（整题裁图/答案图）必须单图顺排')
  c.ok(/alignment: s\.figure \? AlignmentType\.CENTER : AlignmentType\.LEFT/.test(docxPart),
    'Word 单图对齐必须按 figure 区分：图形居中、题干/答案左对齐')
})

m.test('A3 版式动态：不同题永不并排、同题图形仍可并排', async (c) => {
  const { layoutQuestionBlocks } = await loadTs(LAYOUT, 'd332-layout')
  const bin = { width: 520, height: 740 }
  // 两个不同题的整题裁图（figure 未标）：各自单行
  const twoQ = layoutQuestionBlocks([
    { key: 'q1', label: '1', rows: [{ key: 'q1#q0', width: 260, height: 200, kind: 'question' }] },
    { key: 'q2', label: '2', rows: [{ key: 'q2#q0', width: 260, height: 200, kind: 'question' }] },
  ], bin, { allowSplit: true }).flatMap((p) => p.blocks.flatMap((b) => b.rows))
  c.ok(twoQ.length === 2 && twoQ.every((r) => !r.cells), '不同题目的整题裁图必须各占一行（不得并排）')
  // 同题两张图形（figure=true）→ 并排保留
  const sameQ = layoutQuestionBlocks([
    { key: 'q1', label: '1', rows: [
      { key: 'q1#inline-1', width: 250, height: 220, kind: 'question', figure: true },
      { key: 'q1#inline-2', width: 250, height: 220, kind: 'question', figure: true },
    ] },
  ], bin, { allowSplit: true }).flatMap((p) => p.blocks.flatMap((b) => b.rows))
  c.ok(sameQ.length === 1 && sameQ[0].cells && sameQ[0].cells.length === 2, '同一道题的图形仍可并排（D-272 保持）')
  // 同题两张非图形（整题裁图 Figure 未标）→ 不并排
  const sameStem = layoutQuestionBlocks([
    { key: 'q1', label: '1', rows: [
      { key: 'q1#q0', width: 250, height: 220, kind: 'question' },
      { key: 'q1#q1', width: 250, height: 220, kind: 'question' },
    ] },
  ], bin, { allowSplit: true }).flatMap((p) => p.blocks.flatMap((b) => b.rows))
  c.ok(sameStem.length === 2 && sameStem.every((r) => !r.cells), '题干整题裁图不是图形，不得并排')
})

m.test('B1 场景复演：同页裁出 5 道题的整题图逐张顺排，无并排', async (c) => {
  const { canJoinFigureRow } = await loadTs(LAYOUT, 'd332-layout')
  // 复演 Word combineIntoDocx 缓冲逻辑：5 道不同题（#q0，figure 未标）
  const units = [1, 2, 3, 4, 5].map((n) => ({ groupKey: `q${n}`, role: 'question', figure: undefined }))
  const rows = []
  let pendingKeys = []
  const flush = () => {
    if (pendingKeys.length) {
      rows.push({ type: 'row', keys: pendingKeys })
      pendingKeys = []
    }
  }
  for (const u of units) {
    const join = canJoinFigureRow(pendingKeys.length ? pendingKeys[pendingKeys.length - 1] : null, u)
    if (!join) {
      flush()
      if (u.role !== 'question' || u.figure !== true) {
        rows.push({ type: 'single', key: u.groupKey })
        continue
      }
    }
    pendingKeys.push(u.groupKey)
  }
  flush()
  c.eq(rows.filter((r) => r.type === 'row').length, 0, '5 道不同题不得出现任何并排行')
  c.eq(rows.length, 5, '5 张整题图必须逐张单图顺排')
  c.ok(rows.map((r) => r.key).join(',') === 'q1,q2,q3,q4,q5', '顺序不得改变（q1→q5）')
  // 对照：同题 2 张图形仍进同一并排行
  const pk = []
  for (const u of [
    { groupKey: 'q1', role: 'question', figure: true },
    { groupKey: 'q1', role: 'question', figure: true },
  ]) {
    if (canJoinFigureRow(pk.length ? pk[pk.length - 1] : null, u)) pk.push(u.groupKey)
  }
  c.eq(pk.length, 2, '同题 2 张图形仍进同一并排行（D-272 保持）')
})

m.test('C1 台账 D-332 / 当日日志 / M186 同步', (c) => {
  c.ok(/## D-332/.test(read(DECISION)), 'decision-log 须有 D-332 条目')
  c.ok(fs.existsSync(path.join(ROOT, LOG)) && /D-332/.test(read(LOG)), '当日日志 2026-12-26.md 须记录 D-332')
  c.ok(/D-332/.test(read(M186)), 'M186 须注明 D-332 修订口径')
})

export default m
