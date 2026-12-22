// 模块 217：D-306 自动分题无效选框排查修复 + 选框手动删除（P-145）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   ① 自动分题分出了好多个无用选框（那张图已存进最近题目），要求查原因并修改；
//   ② 自动分题框能「＋ 手动加题」，也要能手动删除无用的框。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 纯函数真跑：parseQuestionNumber 认「23【问题提出】」「23[问题提出]」等题号+题型标题写法
//   A2 真实样张重放（d306-auto-split-ppsv3.json，生产 /ppsv3 原始输出）：
//      5 items、题16 框止于 441、题23 框止于 1243（不吃手写区 y≥1245）、无多段共享；
//      对照（score 全 1）仍会扩到 1600 且 7 段（证明是几何过滤生效）
//   A3 后端接线：ocr-item-box 可用行口径（BOX_LINE_MIN_SCORE=0.8 / FIGURE_LIKE_BLOCK_RE /
//      usableLine / detectColumns(..., usableLine) / weakBlocks）；ocr.service 缓存键 boxes-v7
//   A4 前端删框：BoxDragLayer.onDelete（框内右上角 × / stopPropagation / DANGER / catchMove）；
//      AutoSplitBoard.onRemoveSegment → BoxDragLayer onDelete；recognize 接线 + 多段删一段 / 唯一框删整题
//   B1 旧门禁同步：M195/M197/M198/M199/M206/M207 缓存键 boxes-v7
//   C1 文档闭环：P-145 六栏 + T/D/X + M217 / 台账 D-306 / 报告 / 规则 04 / MEMORY / 日志 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M217', 'D-306 自动分题无效选框修复与选框手动删除（P-145）')

const ROOT = path.resolve(process.cwd(), '..')
const HIER = 'server/src/ocr/ocr-hierarchy.ts'
const STRUCT = 'server/src/ocr/ocr-struct.ts'
const ITEM_BOX = 'server/src/ocr/ocr-item-box.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const GESTURE = 'src/components/box-gesture.tsx'
const AUTO_BOARD = 'src/components/auto-split-board.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const FIXTURE = 'server/scripts/verify/fixtures/d306-auto-split-ppsv3.json'
const PROPOSAL = 'docs/design/method/proposals/P-145-自动分题无效选框与手动删除选框-D306.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-306-自动分题无效选框与手动删除选框-20261223.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-23.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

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

async function loadTsGraph(files, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp', `graph-${tag}`)
  fs.mkdirSync(dir, { recursive: true })
  const outPaths = {}
  for (const rel of files) {
    const base = path.basename(rel).replace(/\.ts$/, '')
    const js = ts
      .transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } })
      .outputText.replace(/from\s+['"]\.\/([\w-]+)['"]/g, "from './$1.mjs'")
      .replace(/import\s+['"]\.\/([\w-]+)['"]/g, "import './$1.mjs'")
    const out = path.join(dir, `${base}.mjs`)
    fs.writeFileSync(out, js)
    outPaths[rel] = out
  }
  return outPaths
}

m.test('A1 纯函数真跑：parseQuestionNumber 认题号后直接跟题型标题（【 / [）', async (c) => {
  const paths = await loadTsGraph([HIER], 'm217-a1')
  const { parseQuestionNumber } = await import(pathToFileURL(paths[HIER]).href + '?t=' + Date.now())
  const r1 = parseQuestionNumber('23【问题提出】')
  c.eq(`${r1.kind}:${r1.num}`, 'arabic:23', '「23【问题提出】」须判为阿拉伯题号 23（D-306 根因）')
  const r2 = parseQuestionNumber('23[问题提出]')
  c.eq(`${r2.kind}:${r2.num}`, 'arabic:23', '「23[问题提出]」亦须判为阿拉伯题号 23')
  const r3 = parseQuestionNumber('16、如图，在△ABC 中')
  c.eq(`${r3.kind}:${r3.num}`, 'arabic:16', '常规「16、」不受影响')
  const r4 = parseQuestionNumber('（1）如图1，在菱形ABCD中')
  c.eq(`${r4.kind}:${r4.num}`, 'arabic:1', '括号小题「（1）」不受影响')
  const r5 = parseQuestionNumber('卷面整洁，书写工整')
  c.eq(`${r5.kind}:${r5.num}`, 'none:null', '普通文字不成题号')
  c.ok(/^16、/.test(r3.raw) && /^23【/.test(r1.raw), 'raw 为匹配到的题号片段')
})

m.test('A2 真实样张重放：手写低置信行不参与分栏与出框（题23 框不吃 y≥1245 手写区）', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm217-a2')
  const { parseQuestionNumber } = await import(pathToFileURL(paths[HIER]).href + '?t=' + Date.now())
  const { orderRegionsForReading, structureLocalItems } = await import(pathToFileURL(paths[STRUCT]).href + '?t=' + Date.now())
  const { resolveQuestionBoxes } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const p = JSON.parse(read(FIXTURE))
  const build = (scoreMode) => {
    const rawRegions = (p.text_regions || []).filter((t) => (t.text || '').trim())
      .map((t) => ({ text: t.text, box: t.box, score: scoreMode === 'raw' ? (t.score ?? 0) : 1 }))
    const layout = (p.blocks || []).map((b) => ({ type: b.label ?? 'text', box: b.bbox, text: b.content }))
    const regions = orderRegionsForReading(rawRegions, layout)
    const struct = structureLocalItems(regions.map((r) => r.text).join('\n'), {
      regions, withLineMeta: true, minAvgLen: 12, confidence: 0.9,
    })
    const res = resolveQuestionBoxes({
      items: struct.items, meta: struct.lineMeta, regions, layout, page: { w: p.width, h: p.height },
    })
    return { struct, res }
  }
  c.ok(p.width === 1200 && p.height === 1600 && (p.blocks || []).length === 23
    && (p.text_regions || []).length === 37,
    `样张夹具须保持 1200×1600 / 23 块 / 37 行（实际 ${p.width}x${p.height}/${(p.blocks || []).length}/${(p.text_regions || []).length}）`)
  const handwritten = (p.text_regions || []).filter((t) => (t.text || '').trim() && (t.score ?? 1) <= 0.75)
  const printed = (p.text_regions || []).filter((t) => (t.text || '').trim() && (t.score ?? 0) >= 0.9)
  c.ok(handwritten.length >= 5 && printed.length >= 10, '夹具须同时含手写低置信行与印刷高置信行')

  const { struct, res } = build('raw')
  c.eq(struct.items.length, 5, '题号修复后应切出 5 题（16 / 23【问题提出】 / （1）/（2）/（3））')
  c.ok(/^23【问题提出】/.test(struct.items[1].question_content), '第 2 题须为「23【问题提出】」')
  const segs = res.boxSegments || []
  c.eq(res.boxes.length, 5, '须有 5 个框（一题一框）')
  c.ok(res.boxes[0].y1 <= 450 && res.boxes[0].x0 >= 80 && res.boxes[0].x1 <= 1150,
    `题16 框须止于题面（实际 ${JSON.stringify(res.boxes[0])}）`)
  c.ok(res.boxes[1].y1 <= 1250 && res.boxes[1].y1 >= 1200 && res.boxes[1].x0 < 200,
    `题23 框须止于 y≤1250 不吃手写区（实际 ${JSON.stringify(res.boxes[1])}）`)
  c.ok(segs.every((s) => s === null || !Array.isArray(s) || s.length <= 1),
    `单栏页导出框不得再出现多段共享（实际 ${JSON.stringify(segs.map((s) => (Array.isArray(s) ? s.length : s)))}）`)

  // 对照：score 全当 1（等价过滤关闭）仍会把题23 拉到整页底 1600 并共享 7 段
  const ctrl = build('one')
  c.ok(ctrl.res.boxes.length === 5 && ctrl.res.boxes[1].y1 === 1600
    && (ctrl.res.boxSegments || []).some((s) => Array.isArray(s) && s.length >= 2),
    '对照（不过滤 score）须复现旧问题：题23 框扩到 1600 且多段共享（证明修复来自几何过滤）')
})

m.test('A3 后端接线：可用行口径与缓存键 boxes-v7', (c) => {
  const box = code(ITEM_BOX)
  c.ok(/export const BOX_LINE_MIN_SCORE = 0\.8/.test(box), '须导出 BOX_LINE_MIN_SCORE = 0.8')
  c.ok(/const FIGURE_LIKE_BLOCK_RE = \/figure\|image\|chart\|table\|picture\|seal\/i/.test(box), '图形类块正则须存在')
  c.ok(/function lineScoreOk\(/.test(box) && /if \(!Number\.isFinite\(sc\) \|\| sc <= 0\) return true/.test(box)
    && /return sc >= BOX_LINE_MIN_SCORE/.test(box), 'score 缺失/0 视为可用，否则须 ≥0.8')
  c.ok(/const usableLine = \(li: number\): boolean => \{/.test(box)
    && /blockReliable\[bi\] === true/.test(box), '低置信行仅按所属版面块有可靠行或图形类块放行')
  c.ok(/detectColumns\(lineRects, regions, pg, pi, usableLine\)/.test(box), 'detectColumns 须按 usableLine 过滤投影')
  c.ok(/if \(!isUsable\(i\)\) continue/.test(box), '投影循环须跳过不可用行')
  c.ok(/const strong = g\.lineIdxs\.filter\(\(li\) => usableLine\(li\)\)/.test(box)
    && /const useLines = strong\.length \? strong : g\.lineIdxs/.test(box), '组内选行用可用行，全组无可用行回退全部')
  c.ok(/const weakBlocks = new Set<number>\(\)/.test(box) && /!weakBlocks\.has\(bi\)/.test(box),
    '图形块整块无可靠行须记 weakBlocks 不并入')
  c.ok(!/lineUsableForBox/.test(box), '不得残留第一版一刀切过滤 lineUsableForBox')

  const svc = code(OCR_SVC)
  c.ok((svc.match(/extra: 'boxes-v7'/g) || []).length === 2, '自动分题两处缓存键须为 boxes-v7')
  c.ok(!/extra: 'boxes-v6'/.test(svc), '不得残留 boxes-v6')
})

m.test('A4 前端删框：共享 BoxDragLayer.onDelete + 看板透传 + 页面删一段/删整题', (c) => {
  const g = code(GESTURE)
  c.ok(/onDelete\?: \(\) => void/.test(g), 'BoxDragLayer 须有可选 onDelete')
  c.ok(/backgroundColor: DANGER/.test(g) && /from '@\/lib\/theme'/.test(g), '× 按钮底色用 DANGER 令牌，不硬编码')
  c.ok(/width: 24,\s*height: 24,\s*borderRadius: 12/.test(g) && /right: 18,\s*top: 18/.test(g),
    '× 按钮 24×24 圆，落在框内右上角（避开手柄热区）')
  c.ok(/e\?\.stopPropagation\?\.\(\)/.test(g) && /onDelete\(\)/.test(g), '点 × 须 stopPropagation 再回调')
  c.ok(/catchMove\s*\n\s*onClick=\{\(e\) => \{/.test(g), '× 按钮须 catchMove 防止拖动/穿透')

  const auto = code(AUTO_BOARD)
  c.ok(/onRemoveSegment\?: \(gi: number, segIndex: number\) => void/.test(auto), 'AutoSplitBoard 须有 onRemoveSegment 属性')
  c.ok(/onDelete=\{onRemoveSegment \? \(\) => onRemoveSegment\(activeGroup, segIdx\) : undefined\}/.test(auto),
    '看板须把 onRemoveSegment 接到 BoxDragLayer onDelete（带 activeGroup/segIdx）')
  c.ok(/右上角 × 可删除该框/.test(read(AUTO_BOARD)), '看板提示文案须说明 × 删框')

  const r = code(RECOG)
  const rawR = read(RECOG)
  c.ok(/onRemoveSegment=\{handleAutoRemoveSegment\}/.test(rawR), 'recognize 须向 AutoSplitBoard 传 onRemoveSegment')
  c.ok(/const handleAutoRemoveSegment = \(gi: number, segIndex: number\) => \{/.test(r), '页面须实现 handleAutoRemoveSegment')
  const start = r.indexOf('const handleAutoRemoveSegment = (gi: number, segIndex: number) => {')
  const end = r.indexOf('const handleAutoAddBox = (raw: BoxRect) => {', start)
  c.ok(start > 0 && end > start, '须能定位 handleAutoRemoveSegment 函数体')
  const fn = r.slice(start, end)
  c.ok(/if \(oldSegs\.length <= 1\) \{[\s\S]{0,80}handleAutoAction\('delete', gi\)/.test(fn),
    '唯一框须走 handleAutoAction(\'delete\', gi) 整题删除（带确认）')
  c.ok(/\.filter\(\(_, i\) => i !== at\)/.test(fn), '多段时只删被点的一段')
  c.ok(/autoCropCacheRef\.current\.delete\(oldKey\)/.test(fn), '删除后须清旧分段裁图缓存')
  c.ok(/const samePage = nextSegs\.every/.test(fn) && /compat\.x0 = sg\.box\.x0/.test(fn),
    '余段同页时兼容 box 取并集')
  c.ok(/box_segments: nextSegs\.length > 1 \? flat : undefined/.test(fn), '余段仅剩 1 段时清 box_segments')
  c.ok(/ocrTextForSegments\(autoRegions, nextSegs\)/.test(fn), '须按余段重划隐藏识别文字')
  c.ok(/setAutoGroupIdx\(gi\)/.test(fn) && /Taro\.showToast/.test(fn), '删后保持选中并给反馈')
  c.ok(/D-306：删除单个选框/.test(rawR), '页面须留 D-306 说明注释')
})

m.test('B1 旧门禁同步：M195/M197/M198/M199/M206/M207 缓存键 boxes-v7', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  for (const [label, f] of [
    ['M195', '195-d281-auto-split-question-boxes.mjs'],
    ['M197', '197-d283-multi-page-vlm-box-refine-and-overlay-unify.mjs'],
    ['M198', '198-d284-auto-split-reading-order-and-box-collapse.mjs'],
    ['M199', '199-d285-box-save-hidden-ocr-and-top-box-fix.mjs'],
    ['M206', '206-d293-cross-column-segment-boxes.mjs'],
  ]) {
    const s = mod(f)
    c.ok(s.includes('boxes-v7') && s.includes('D-306'), `${label} 须把自动分题缓存键断言升到 boxes-v7 并标 D-306`)
  }
  const m207 = mod('207-d294-manual-add-box-and-text-reassign.mjs')
  c.ok(m207.includes('boxes-v7') && m207.includes('D-306'), 'M207 自动分题处须升 boxes-v7 并标 D-306')
  c.ok(m207.includes('boxes-v6'), 'M207 历史报告断言（报告内容）须保留 boxes-v6，不得全局替换')
  const m211 = mod('211-d298-add-figure-to-question.mjs')
  c.ok(m211.includes('2026-12-23') && m211.includes('D-306'), 'M211 说明书版本头断言须随版本更新到 2026-12-23')
  const m212 = mod('212-d299-hand-draw-origin-default-box-and-figure-adjust.mjs')
  c.ok(m212.includes('2026-12-23') && m212.includes('D-306'), 'M212 说明书版本头断言须随版本更新到 2026-12-23')
})

m.test('C1 文档闭环：P-145 六栏 / 台账 D-306 / 报告 / 规则 04 / MEMORY / 日志 / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/提案号：\s*P-145/.test(p) && /状态：\s*已实施/.test(p) && /关联决策：\s*D-306/.test(p), 'P-145 须标已实施并关联 D-306')
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-145 缺少六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-145 ④ 须写 T / D / X 算子')
  c.ok(p.includes('M217'), 'P-145 须引用 M217')
  const dec = read(DECISION)
  c.ok(dec.includes('## D-306') && dec.includes('P-145') && dec.includes('boxes-v7'), 'decision-log 须记 D-306')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/未真机/.test(rep) && /boxes-v7/.test(rep) && /BOX_LINE_MIN_SCORE/.test(rep)
    && /handleAutoRemoveSegment/.test(rep) && /23【问题提出】/.test(rep),
    '报告须写明根因 / 可用行口径 / 缓存键 / 删框实现 / 未真机')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-306') && r4.includes('BOX_LINE_MIN_SCORE') && r4.includes('handleAutoRemoveSegment'),
    '规则 04 须记 D-306 与可用行 / 删框')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-306') && mem.includes('boxes-v7') && mem.includes('handleAutoRemoveSegment'), 'MEMORY 须记 D-306')
  const log = read(LOG)
  c.ok(log.includes('D-306') && log.includes('boxes-v7'), '当日日志须记 D-306')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('D-306') && s.includes('× 删除'), `${label} 须写 D-306 与框内右上角 × 删除`)
    c.ok(!s.includes('版本：2026-12-22（D-305 '), `${label} 版本头须更新到 2026-12-23（D-306）`)
  }
})

export default m
