// 模块 198：D-284 —— 自动分题实测问题修复：OCR 行按阅读序重排 + 开头噪点不成题 + 自动分题按框归并（P-125）
//
// ── 触发（思傅 2026-12-19）──────────────────────────────────────────────────
//   「自动分题当前只用一张图片测试了一下，效果不太理想…一是最上面的题目未检测出，二是页面中共有5道题，
//    上面的图示和序号显示为4道…4题的显示方框却又将1、2、3、4题的全部包括…而且下部的识别结果中却显示
//    检测出了7道…同时将最后1道中的2问连同题干一起拆分为3道题，你可用这幅图进行测试并修改」
//   样张：最近题目最新一条（blob 04e5…/display.webp，828×1171）的 PP-StructureV3 原始输出已存为
//   `server/scripts/verify/fixtures/d284-auto-split-ppsv3.json`（离线可重放）。
//
// ── 根因与修复 ──────────────────────────────────────────────────────────────
//   1) PPSV3 text_regions 是检测序不是阅读序（同行左右碎片/跨题碎片乱序）→ 顶题题号行被拆到后一题
//      （顶题变无框噪点）、上一题吞下一题首行、末题拆成 3 题、22 题框包住上面 1–3 题。
//      修：ocr-struct#orderRegionsForReading（按 layout 版面块阅读序 + 块内按 y 行分组、同行从左到右）；
//      ppsv3ToLocal 用重排后的 regions 生成 raw_text（与 text_regions 同序逐行对应）；缓存键升 boxes-v5。
//   2) 排序后开头仍有 `()\n4` 无中文短噪点单独成题（无框 item 被计数）；修：structureLocalItems 开头
//      无中文且 < 6 字碎片不入题（不丢已有题内容）。
//   3) 自动分题以「框 = 一道题 = 一个序号」呈现，但 structureLocalItems 为快速录入保留小题切分：
//      22 题（题干 + (1) + (2)）成 3 个 items → 识别结果计数 7 ≠ 5 框。修：前端纯函数
//      collapseAutoSplitItems（同框成员合并为一 item、题干与小题换行拼接；无框短噪点丢弃、实质无框文字保留；
//      整页无框原样返回），仅在 recognizeAutoSplit 结果上调用（快速录入 recognizePaper 不变）。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M198', 'D-284 自动分题实测修复：OCR 阅读序重排 + 首噪点不成题 + 按框归并（P-125）')

const ROOT = path.resolve(process.cwd(), '..')
const STRUCT = 'server/src/ocr/ocr-struct.ts'
const HIER = 'server/src/ocr/ocr-hierarchy.ts'
const ITEM_BOX = 'server/src/ocr/ocr-item-box.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const GROUPS = 'src/lib/question-box-groups.ts'
const API = 'src/services/api.ts'
const FIXTURE = 'server/scripts/verify/fixtures/d284-auto-split-ppsv3.json'
const PROPOSAL = 'docs/design/method/proposals/P-125-自动分题实测修复-OCR阅读序重排与按框归并-D284.md'
const DECISION = 'docs/design/method/decision-log.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'
const REPORT = 'docs/reports/自动分题实测修复-OCR阅读序与按框归并-D284-20261219.md'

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

async function loadTs(rel, name) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } }).outputText
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `verify-m198-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

const overlap = (a, b) => {
  const w = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
  const h = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
  return w * h
}

m.test('A1 后端接线：orderRegionsForReading + ppsv3ToLocal 同序重排 + 首噪点丢弃 + 缓存 boxes-v5', (c) => {
  const st = code(STRUCT)
  const svc = code(OCR_SVC)
  c.ok(/export function orderRegionsForReading<T extends \{ box\?: unknown \}>/.test(st),
    'ocr-struct 须导出 orderRegionsForReading（按版面块阅读序 + 块内行序重排，不改坐标/不增删）')
  c.ok(/const regions = orderRegionsForReading\(rawRegions, layout\)/.test(svc),
    'ppsv3ToLocal 须先对 text_regions 按阅读序重排（raw_text 与 text_regions 同序）')
  c.ok(/const rawFromRegions = regions\.map\(\(x\) => x\.text\)\.join\('\\n'\)/.test(svc)
    && /text_regions: regions,\n    layout,/.test(svc),
    'raw_text 须由重排后的 regions 生成，layout 与 text_regions 同源顺序')
  c.ok(/const layout: LocalOcrLayoutBlock\[\] = \(r\.blocks \?\? \[\]\)\.map/.test(svc),
    'ppsv3ToLocal 须先构造 layout 再重排（版面块顺序即阅读序）')
  c.ok(/else if \(!meaningful && !\/\[\\u4e00-\\u9fa5\]\/\.test\(b\.text\) && b\.text\.replace\(\/\\s\+\/g, ''\)\.length < 6\) \{\s*\n\s*continue/.test(st),
    'structureLocalItems 须丢弃开头无中文且 < 6 字的短噪点（不单独成题）')
  const v3 = (svc.match(/refsFor\('exam', (?:imageKeys|urls), \{ extra: 'boxes-v6' \}\)/g) || []).length
  c.ok(v3 === 2 && !/boxes-v2/.test(svc), `exam 缓存键须升 boxes-v6（D-294 起；实际 ${v3} 处）`)
})

m.test('A2 实测样张重放：阅读序重排 → 7 items 全部有框且互不重叠 → 按框归并 5 题', async (c) => {
  const fixture = JSON.parse(read(FIXTURE))
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm198-a2')
  const { orderRegionsForReading, structureLocalItems } = await import(pathToFileURL(paths[STRUCT]).href + '?t=' + Date.now())
  const { resolveQuestionBoxes } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const mod = await loadTs(GROUPS, 'groups-a2')

  const rawRegions = fixture.text_regions
    .filter((t) => (t.text || '').trim().length > 0)
    .map((t) => ({ text: t.text, box: t.box, score: t.score ?? 0 }))
  const layout = fixture.blocks.map((b) => ({ type: b.label || 'text', box: b.bbox, text: b.content }))
  const ordered = orderRegionsForReading(rawRegions, layout)
  c.ok(ordered.length === rawRegions.length, '重排不得增删区域')
  const idx = (needle) => ordered.findIndex((x) => String(x.text).includes(needle))
  c.ok(idx('6、若a为整数') >= 0 && idx('6、若a为整数') < idx('{2x≤2+3x'), '同一行左右碎片须按左→右（题号行在前）')
  c.ok(idx('6.若关于x的方程') >= 0 && idx('6.若关于x的方程') < idx('=1无解'), '第 6 题题号行须排在其同行的分式碎片之前')
  c.ok(idx('5.如图') >= 0 && idx('5.如图') < idx('x=8.则'), '第 5 题题号行须在其续行之前')
  c.ok(idx('（1）降价8元') > idx('每天就能多售出2件'), '末题 (1) 小问须在大题题干之后')

  const rawText = ordered.map((x) => x.text).join('\n')
  const struct = structureLocalItems(rawText, { regions: ordered, withLineMeta: true })
  c.ok(struct.quality.count === 7, `重排后应切出 7 个结构项（开头噪点不成题；实际 ${struct.quality.count}）`)
  c.ok(/^6、若a为整数/.test(struct.items[0].question_content), '第 1 项须是顶题（6、若a为整数…），不得被拆成无框噪点')
  c.ok(/^22\.小明/.test(struct.items[4].question_content) && /^（1）降价8元/.test(struct.items[5].question_content)
    && /^（2）小明希望/.test(struct.items[6].question_content), '末题结构仍为 22 题干 + (1) + (2) 三项（快速录入层级不变）')

  const page = { w: fixture.width, h: fixture.height }
  const res = resolveQuestionBoxes({ items: struct.items, meta: struct.lineMeta, regions: ordered, layout, page })
  c.ok(res.boxes.length === 7 && res.boxes.every(Boolean), '重排后 7 项须全部有框（不再出现无框顶题）')
  const [b0, b1, b2, b3, b4, b5, b6] = res.boxes
  c.ok(b0.y0 >= 50 && b0.y0 <= 70 && b0.y1 >= 145 && b0.y1 <= 165, `顶题框须位于页面上部且不含节标题（实际 y ${b0.y0}-${b0.y1}）`)
  c.ok(b1.y0 >= 190 && b1.y1 <= 470 && b2.y0 >= 470, `第 5 题框不得吞入第 6 题首行（b1 y ${b1.y0}-${b1.y1} / b2 y0 ${b2.y0}）`)
  c.ok(b3.y0 >= 555 && b3.y1 <= 790 && b4.y0 >= 800, '16 题与 22 题框须各守本区')
  c.ok(JSON.stringify(b4) === JSON.stringify(b5) && JSON.stringify(b4) === JSON.stringify(b6), '22 题干与 (1)(2) 须同框同坐标')
  const roots = [b0, b1, b2, b3, b4]
  let overlapped = false
  for (let i = 0; i < roots.length; i++) {
    for (let j = i + 1; j < roots.length; j++) if (overlap(roots[i], roots[j]) > 0) overlapped = true
  }
  c.ok(!overlapped, '5 道题的框须互不重叠（22 题框不得包住上面 1–3 题）')

  const items = struct.items.map((it, i) => ({ ...it, box: res.boxes[i] || undefined, page_index: 0 }))
  const collapsed = mod.collapseAutoSplitItems(items)
  c.ok(collapsed.length === 5, `自动分题按框归并后应为 5 题（实际 ${collapsed.length}）`)
  c.ok(/^6、若a为整数/.test(collapsed[0].question_content), '第 1 题须为顶题')
  const last = collapsed[4].question_content
  c.ok(last.includes('22.小明') && last.includes('（1）降价8元') && last.includes('（2）小明希望'),
    '末题须把题干与 (1)(2) 合并为一条（不再拆成 3 题）')
  const groups = mod.buildDraftBoxGroups(collapsed)
  c.ok(groups.length === 5 && groups.every((g) => g.members.length === 1), '归并后 5 框 ↔ 5 题一一对应')
})

m.test('A3 structureLocalItems：开头无中文短噪点丢弃，不丢已有题内容', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT], 'm198-a3')
  const { structureLocalItems } = await import(pathToFileURL(paths[STRUCT]).href + '?t=' + Date.now())
  const plain = structureLocalItems('()\n4\n1.第一道题的题干内容足够长\n2.第二道题的题干内容也足够长', { minAvgLen: 6, withLineMeta: true })
  c.ok(plain.items.length === 2 && /^1\.第一道题/.test(plain.items[0].question_content),
    `开头 ()/4 噪点不得成题（实际 ${plain.items.length} 题，首题：${plain.items[0]?.question_content?.slice(0, 12)}）`)
  const withCjk = structureLocalItems('第Ⅱ卷非选择题\n1.第一道题的题干内容足够长', { minAvgLen: 6 })
  c.ok(withCjk.items.length === 2 || /第Ⅱ卷/.test(withCjk.items[0].question_content),
    '开头含中文的标题段不得被当作短噪点静默丢弃（保持原结构行为）')
})

m.test('B1 collapseAutoSplitItems：同框合并（题干+小题）、无框短噪点丢弃、实质无框保留、整页无框原样返回', async (c) => {
  const { collapseAutoSplitItems, buildDraftBoxGroups } = await loadTs(GROUPS, 'groups-b1')
  const box = { x0: 10, y0: 10, x1: 90, y1: 90 }
  const raw = [
    { question_content: '4\n()', question_image_keys: [] },
    { question_content: '22.题干', question_image_keys: ['k1'], level: 1, parent_index: null, box, page_index: 0 },
    { question_content: '这是一道没有框但文字实质完整的题', question_image_keys: [] },
    { question_content: '（1）第一小问', question_image_keys: ['k1', 'k2'], level: 2, parent_index: 1, box, page_index: 0 },
    { question_content: '（2）第二小问', wrong_answer: '错答', question_image_keys: [], level: 2, parent_index: 1, box, page_index: 0 },
    { question_content: '另一页同坐标题', question_image_keys: [], box: { ...box }, page_index: 1 },
  ]
  const out = collapseAutoSplitItems(raw)
  c.ok(out.length === 3, `应得 3 条（合并 1 + 保留实质无框 1 + 另一页 1；实际 ${out.length}）`)
  c.ok(out[0].question_content === '22.题干\n（1）第一小问\n（2）第二小问', '同框成员须按序用换行拼接题干与小题')
  c.ok(out[0].level === 1 && out[0].parent_index === null, '合并后 level=1、parent_index=null')
  c.ok(JSON.stringify(out[0].question_image_keys) === JSON.stringify(['k1', 'k2']), '题图 key 须去重合并')
  c.ok(out[0].wrong_answer === '错答', '成员非空作答/答案字段须保留')
  c.ok(out[1].question_content === '这是一道没有框但文字实质完整的题', '无框但实质文字须保留（不静默丢内容）')
  c.ok(out[2].question_content === '另一页同坐标题', '不同页同坐标不得并组（多图口径不变）')
  const noBox = [{ question_content: '未定位文字一' }, { question_content: '()' }]
  const noBoxOut = collapseAutoSplitItems(noBox)
  c.ok(noBoxOut.length === 2 && noBoxOut[0].question_content === '未定位文字一', '整页无框须原样返回（无框降级仍可编辑）')
  const single = collapseAutoSplitItems([{ question_content: '单独一题', box }])
  c.ok(single.length === 1 && single[0].question_content === '单独一题', '单成员组原样保留')
  c.ok(buildDraftBoxGroups(out).length === 2 && buildDraftBoxGroups(out).every((g) => g.members.length === 1), '归并后每个框只对应一个成员（无框实质条目不参与分组）')
  c.ok(collapseAutoSplitItems([]).length === 0, '空输入返回空数组')
})

m.test('B2 前端接线：仅 recognizeAutoSplit 调 collapseAutoSplitItems，快速录入 recognizePaper 不变', (c) => {
  const api = code(API)
  c.ok(/import \{ collapseAutoSplitItems \} from '@\/lib\/question-box-groups'/.test(api), 'api.ts 须引入 collapseAutoSplitItems')
  c.ok(/const withKeys = pages \? attachSourceImageKeys\(items, keys\) : attachSourceImageKeys\(items, ups\[0\]\.key\)[\s\S]{0,1800}const collapsed = collapseAutoSplitItems\(withKeys\)/.test(api),
    'recognizeAutoSplit 须在挂来源图后按框归并（D-294 中间穿插 regions 归一）')
  c.ok(/return \{\s*\n\s*items: collapsed,/.test(api), 'recognizeAutoSplit 须返回归并后的 items')
  const rp = api.slice(api.indexOf('export async function recognizePaper('), api.indexOf('export interface AutoSplitResult'))
  c.ok(rp.length > 0 && !/collapseAutoSplitItems/.test(rp), 'recognizePaper（快速录入）不得调用按框归并（流程/结果不变）')
})

m.test('C1 台账与文档：P-125 / D-284 / 规则 04 / MEMORY / 手册 v2.4 / 说明书 md+html / 报告', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const prop = read(PROPOSAL)
  c.ok(/状态：已实施（D-284/.test(prop) && /关联决策：D-284/.test(prop), 'P-125 须标已实施并关联 D-284')
  const dec = read(DECISION)
  c.ok(/## D-284（2026-12-19）：/.test(dec) && /D-284/.test(dec), 'decision-log 须有 D-284')
  c.ok(/D-284/.test(read(RULE04)), '规则 04 须记录 D-284')
  c.ok(/D-284/.test(read(MEMORY)), 'MEMORY.md 须记录 D-284')
  const srs = read(SRS03)
  c.ok(/版本：v(?:2|3)\.\d+/.test(srs) && /\| v2\.4 \| 2026-12-19 \|/.test(srs), 'GK-SRS-03 须含 v2.4 变更记录（当前版本持续续升 v2.5/v2.6…）')
  const md = read(MANUAL_MD)
  const html = read(MANUAL_HTML)
  c.ok(/识别结果.*与框.*一一对应|一框一题/.test(md), '说明书 md 须说明自动分题一框一题/计数与框一致')
  c.ok(/一框一题/.test(html), '说明书 html 须同步')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
})

export default m
