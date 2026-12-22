// 模块 206：D-293 自动分题跨栏 / 跨页题分段框选（P-134）
//
// ── 触发（思傅 2026-12-20 实测）────────────────────────────────────────────
//   自动分题遇到跨栏/跨页题，按框裁图会把两栏里的其他题目一并框入：
//     · 新加入的题目中的第 1 题（图中题目标号为 25）——框横跨中右栏，框进 24/26；
//     · 第 4 题（图中题目标号为 23）——框横跨左中栏，框进 21/22/24/25。
//   要求：对这类题采取**分段框选**，每段只框本题在该页该栏的部分，其他题不被框入；
//   裁出题图时再把各段拼成一张完整题图。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 合成三栏纯函数真跑：跨栏/跨页题分段、单栏题不误切、邻栏图块不并入、同栏图块并入
//   A2 真实三栏样张（生产最近 6 题 21~26，ppsv3 真实输出）重放：Q23/Q25 各 2 段、Q26 不被拉宽
//   B1 后端下发与缓存：box_segments 回填（本地+VLM）、exam 缓存键 boxes-v5
//   B2 后端分段裁图：CropBoxDto.segments、cropByBoxSegments（上限/缓存/白隙拼接/temp）
//   C1 前端分段纯函数真跑：segmentsCropKey / segmentsToCropRects / buildDraftBoxGroups
//   C2 前端接线：cropAutoGroupOnce（单/多段 temp）、拒整体拖、保存多页母卷、板面仅画本页分段
//   D1 文档闭环：P-134 六栏 / 台账 D-293 / 报告 / 规则 04 / MEMORY / 手册 v3.1 / 说明书

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M206', 'D-293 自动分题跨栏/跨页题分段框选（按页+栏切段出框与裁图纵向拼接）')

const ROOT = path.resolve(process.cwd(), '..')
const HIER = 'server/src/ocr/ocr-hierarchy.ts'
const STRUCT = 'server/src/ocr/ocr-struct.ts'
const ITEM_BOX = 'server/src/ocr/ocr-item-box.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const OCR_TYPES = 'server/src/ocr/ocr.types.ts'
const IMG_TYPES = 'server/src/image/image.types.ts'
const IMG_SVC = 'server/src/image/image.service.ts'
const GROUPS = 'src/lib/question-box-groups.ts'
const API = 'src/services/api.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const BOARD = 'src/components/auto-split-board.tsx'
const FIXTURE = 'server/scripts/verify/fixtures/d293-cross-column-ppsv3.json'
const PROPOSAL = 'docs/design/method/proposals/P-134-自动分题跨栏跨页分段框选-D293.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-293-自动分题跨栏跨页分段框选-20261220.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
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

async function loadTs(rel, name) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts
    .transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } })
    .outputText.replace(/from\s+['"]\.\/([\w-]+)['"]/g, "from './$1.mjs'")
    .replace(/import\s+['"]\.\/([\w-]+)['"]/g, "import './$1.mjs'")
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `m206-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

const q = (i) => ({ question_content: `题${i}` })

m.test('A1 合成三栏纯函数：跨栏/跨页分段、单栏不误切、邻栏图块不并而同栏图块并入', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm206-a1')
  const { resolveQuestionBoxes } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const pages = [{ w: 1200, h: 800 }, { w: 1200, h: 800 }]
  const regions = [
    { text: '1. 第一题', box: [30, 60, 320, 90], page_index: 0 },
    { text: '2. 第二题', box: [30, 600, 320, 630], page_index: 0 },
    { text: '（1）第二题小题', box: [380, 60, 670, 90], page_index: 0 },
    { text: '3. 第三题', box: [380, 400, 670, 430], page_index: 0 },
    { text: '4. 第四题', box: [380, 640, 670, 670], page_index: 0 },
    { text: '（1）第四题小题', box: [730, 60, 1020, 90], page_index: 0 },
    { text: '5. 第五题', box: [730, 400, 1020, 430], page_index: 0 },
    { text: '6. 跨页题', box: [730, 650, 1020, 680], page_index: 0 },
    { text: '（1）跨页小题', box: [40, 50, 500, 80], page_index: 1 },
  ]
  const meta = { itemLines: regions.map((_, i) => [i]), lines: regions.map((r) => r.text) }
  // 图块 1 在 col2 与 col2 分段同栏（应并入）；图块 2 在 col3、中心落在 col2 题目 3 的纵向带内（邻栏不得并入），
  // 同时与 col3 题目 5 同栏（应并入）。
  const layout = [
    { type: 'figure', box: [380, 150, 650, 230], page_index: 0 },
    { type: 'figure', box: [740, 450, 960, 500], page_index: 0 },
  ]
  const items = meta.lines.map((_, i) => q(i))
  const res = resolveQuestionBoxes({ items, meta, regions, layout, pages })
  const segs = res.boxSegments || []
  c.ok(Array.isArray(res.boxPages) && res.boxPages.length === 9 && res.pages.length === 2,
    '多页结果须带 boxPages/pages')

  // 单栏题 0：单段（null），框只在左栏，不罩邻栏
  c.ok(segs[0] === null && res.boxes[0] && res.boxes[0].x1 <= 330 && res.boxes[0].x0 >= 20,
    '左栏单题须单段且框不超左栏')

  // 跨栏题（2. 左栏底 +（1）中栏顶）→ 2 段：各段只覆盖自己栏，不横跨两栏
  const s12 = segs[1]
  c.ok(Array.isArray(s12) && s12.length === 2 && segs[2] && segs[2].length === 2,
    '跨栏题（主+小题）须按栏分 2 段且成员共享分段')
  c.ok(s12 && s12[0].y0 === 600 && s12[0].y1 === 630 && s12[0].x1 <= 330 && s12[0].page_index === 0,
    `跨栏第 1 段须为左栏底行（实际 ${JSON.stringify(s12 && s12[0])}）`)
  c.ok(s12 && s12[1].x0 >= 375 && s12[1].y0 === 60 && s12[1].y1 === 230 && s12[1].page_index === 0,
    `跨栏第 2 段须为中栏顶行并并入同栏图块（实际 ${JSON.stringify(s12 && s12[1])}）`)
  c.ok(s12 && s12.every((sg) => !(sg.x0 < 330 && sg.x1 > 375)),
    '任一段都不得横跨两栏（否则会框入邻栏别题）')
  // 兼容字段：同页多段取并集
  c.ok(res.boxes[1] && res.boxes[1].x0 === 30 && res.boxes[1].x1 === 670 && res.boxes[1].y0 === 60 && res.boxes[1].y1 === 630,
    '同页多段兼容 box 取并集（旧字段兼容）')

  // 邻栏图块不并入：中栏题 3 的框不得被 col3 图块拉到 x>670 / y>430
  c.ok(segs[3] === null && res.boxes[3] && res.boxes[3].x1 === 670 && res.boxes[3].y1 === 430,
    `中栏题不得并入右栏图块（实际 ${JSON.stringify(res.boxes[3])}）`)
  // 同栏图块并入：右栏题 5 并入右栏图块到 y1=500
  c.ok(segs[6] === null && res.boxes[6] && res.boxes[6].y0 === 400 && res.boxes[6].y1 === 500,
    `同栏图块须并入（实际 ${JSON.stringify(res.boxes[6])}）`)

  // 跨页题（6. 在 page0 +（1）在 page1）→ 2 段各带 page_index；兼容 box 只能取首段，不拼两页坐标
  const s7 = segs[7]
  c.ok(Array.isArray(s7) && s7.length === 2 && segs[8] && segs[8].length === 2,
    '跨页同组须按页分 2 段且成员共享分段')
  c.ok(s7 && s7[0].page_index === 0 && s7[0].y0 === 650 && s7[1].page_index === 1 && s7[1].y0 === 50,
    `跨页两段须各带所在 page_index（实际 ${JSON.stringify(s7)}）`)
  c.ok(JSON.stringify(res.boxes[7]) === JSON.stringify({ x0: 730, y0: 650, x1: 1020, y1: 680 })
    && res.boxPages[7] === 0,
    '跨页题兼容 box 取首段（绝不把两页坐标并成框）')

  // 单栏保守：全宽长行页面 detectColumns 不认定多栏 ⇒ 不切段（与旧行为一致）
  const singleRegions = [
    { text: '1. 单栏第一题', box: [40, 60, 960, 90], page_index: 0 },
    { text: '（1）单栏小题', box: [40, 100, 960, 130], page_index: 0 },
  ]
  const singleMeta = { itemLines: [[0], [1]], lines: singleRegions.map((r) => r.text) }
  const single = resolveQuestionBoxes({
    items: [q(0), q(1)], meta: singleMeta, regions: singleRegions, page: { w: 1000, h: 800 },
  })
  c.ok(single.boxSegments && single.boxSegments.every((s) => s === null)
    && single.boxes[0] && single.boxes[0].y1 === 130,
    '常规单栏页不得误切多段（单段=旧行为）')
})

m.test('A2 真实三栏样张（生产最近 6 题 21~26）重放：Q23/Q25 各 2 段、Q26 不被邻栏图块拉宽', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm206-a2')
  const { orderRegionsForReading, structureLocalItems } = await import(pathToFileURL(paths[STRUCT]).href + '?t=' + Date.now())
  const { resolveQuestionBoxes } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const p = JSON.parse(read(FIXTURE))
  const rawRegions = (p.text_regions || []).filter((t) => (t.text || '').trim())
    .map((t) => ({ text: t.text, box: t.box, score: t.score ?? 0 }))
  const layout = (p.blocks || []).map((b) => ({ type: b.label ?? 'text', box: b.bbox, text: b.content }))
  const regions = orderRegionsForReading(rawRegions, layout)
  const rawText = regions.map((r) => r.text).join('\n')
  const struct = structureLocalItems(rawText, { regions, withLineMeta: true, minAvgLen: 12, confidence: 0.9 })
  const res = resolveQuestionBoxes({
    items: struct.items, meta: struct.lineMeta, regions, layout, page: { w: p.width, h: p.height },
  })
  const segs = res.boxSegments || []
  c.ok(p.width === 1600 && p.height === 1129 && p.text_regions.length === 111 && regions.length === 103 && layout.length === 20 && res.pages,
    `真实样张夹具须保持 1600×1129 / 111 行 / 20 版面块（实际 ${p.width}x${p.height}/${regions.length}/${layout.length}）`)

  // Q23（ITEM 7/8）：左栏底 + 中栏顶两段，不再是一个 x0:35..x1:1032 吞中栏的大框
  const s7 = segs[7]
  c.ok(Array.isArray(s7) && s7.length === 2 && JSON.stringify(s7[0]) === JSON.stringify({ x0: 35, y0: 925, x1: 523, y1: 1104, page_index: 0 })
    && JSON.stringify(s7[1]) === JSON.stringify({ x0: 570, y0: 25, x1: 1032, y1: 214, page_index: 0 }),
    `Q23 须分 2 段（实际 ${JSON.stringify(s7)}）`)
  c.ok(segs[8] && segs[8].length === 2, 'Q23 的小题 (2) 须与主题共享分段')
  // Q25（ITEM 12/13/14）：中栏底 + 右栏顶两段，不再横跨中右栏
  const s12 = segs[12]
  c.ok(Array.isArray(s12) && s12.length === 2 && JSON.stringify(s12[0]) === JSON.stringify({ x0: 555, y0: 938, x1: 1033, y1: 1049, page_index: 0 })
    && JSON.stringify(s12[1]) === JSON.stringify({ x0: 1094, y0: 24, x1: 1556, y1: 204, page_index: 0 }),
    `Q25 须分 2 段（实际 ${JSON.stringify(s12)}）`)
  c.ok(segs[13] && segs[13].length === 2 && segs[14] && segs[14].length === 2,
    'Q25 的成员须共享分段')
  // Q24（ITEM 9）单栏单段、框不被 Q23/Q25 分段影响
  c.ok(segs[9] === null && res.boxes[9] && res.boxes[9].x0 >= 540 && res.boxes[9].x1 <= 1040,
    `Q24 须保持单段中栏框（实际 ${JSON.stringify(res.boxes[9])}）`)
  // Q23 分段与 Q24 框不相交；Q25 分段与 Q24/Q26 框不相交
  const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
    * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
  c.ok(s7 && res.boxes[9] && s7.every((sg) => overlap(sg, res.boxes[9]) === 0),
    'Q23 两段不得与 Q24 框重叠（否则会框入 Q24）')
  c.ok(s12 && res.boxes[9] && s12.every((sg) => overlap(sg, res.boxes[9]) === 0),
    'Q25 两段不得与 Q24 框重叠')
  // Q26（ITEM 15~18）：不再被 Q24 的图块 [858..1029] 拉宽到 x0=858
  c.ok(segs[15] === null && res.boxes[15] && res.boxes[15].x0 === 1065 && res.boxes[15].x1 === 1553,
    `Q26 框须保持右栏 x0=1065（实际 ${JSON.stringify(res.boxes[15])}）`)
  const segCount = segs.filter((s) => Array.isArray(s) && s.length > 1).length
  c.ok(segCount === 5, `真实样张仅 Q23/Q25 相关 5 个 item 带多段（实际 ${segCount}）`)
})

m.test('B1 后端下发与缓存：box_segments 回填（本地+VLM）与 boxes-v5', (c) => {
  const types = read(OCR_TYPES)
  c.ok(/export interface RecognizedBoxSegment/.test(types) && /box_segments\?: RecognizedBoxSegment\[\]/.test(types),
    'ocr.types 须声明 RecognizedBoxSegment 与 RecognizedItem.box_segments')
  const itemBox = code(ITEM_BOX)
  c.ok(/export interface ItemBoxSegment extends ItemBox/.test(itemBox)
    && /function detectColumns\(/.test(itemBox) && /function columnOfRect\(/.test(itemBox),
    'ocr-item-box 须有 ItemBoxSegment / detectColumns / columnOfRect')
  c.ok(/boxSegments\[mi\] = valid\.length > 1/.test(itemBox),
    'composeBoxesFromGroups 须输出 boxSegments（单段 null）')
  const svc = code(OCR_SVC)
  const fills = (svc.match(/if \(segs && segs\.length > 1\) \{/g) || []).length
  c.ok(fills >= 2 && /struct\.items\[i\]\.box_segments = segs\.map/.test(svc)
    && /items\[i\]\.box_segments = segs\.map/.test(svc),
    'ocr.service 本地结构化与 VLM 两条路径都须回填 box_segments（段数>1）')
  const v5 = (svc.match(/extra: 'boxes-v7'/g) || []).length
  c.ok(v5 >= 2 && !/extra: 'boxes-v5'/.test(svc),
    `exam 缓存键两处须升 boxes-v7（D-306 起；实际 ${v5} 处 boxes-v7）`)
})

m.test('B2 后端分段裁图：CropBoxDto.segments + cropByBoxSegments（上限/缓存/白隙拼接/temp）', (c) => {
  const types = code(IMG_TYPES)
  c.ok(/image_url\?: string/.test(types) && /box\?: \{ x: number; y: number; w: number; h: number \}/.test(types),
    'CropBoxDto.image_url/box 须改可选（分段裁剪由 segments 提供）')
  c.ok(/segments\?: Array<\{[\s\S]{0,200}image_url\?: string[\s\S]{0,120}box: \{ x: number; y: number; w: number; h: number \}/.test(types),
    'CropBoxDto 须新增 segments（每段可带自己的 image_url/box/rotation）')
  const svc = read(IMG_SVC)
  c.ok(/if \(segs\.length > 1\) return this\.cropByBoxSegments\(userId, dto, segs, forwardHeaders\)/.test(svc),
    'cropByBox 段数>1 须分派 cropByBoxSegments')
  const at = svc.indexOf('private async cropByBoxSegments(')
  const body = at >= 0 ? svc.slice(at, at + 4200) : ''
  c.ok(at > 0, '须有私有 cropByBoxSegments 方法')
  c.ok(/const MAX_SEGMENTS = 8/.test(body) && /分段数量过多/.test(body), '分段上限 8 须有校验')
  c.ok(/const cache = new Map<string, Buffer>\(\)/.test(body) && /if \(!raw\) \{[\s\S]{0,160}await this\.fetchImage\(imageUrl, fwd\)/.test(body),
    '同来源图 URL 只 fetch 一次（内存缓存）')
  c.ok(/const SEGMENT_GAP = 16/.test(body) && /background: \{ r: 255, g: 255, b: 255, alpha: 1 \}/.test(body),
    '段间须 16px 白底拼接')
  c.ok(/const outW = Math\.max\(\.\.\.crops\.map/.test(body)
    && /crops\.reduce\(\(s, c\) => s \+ c\.height, 0\) \+ SEGMENT_GAP \* \(crops\.length - 1\)/.test(body),
    '拼合宽=最大段宽、高=Σ段高+16(n−1)')
  c.ok(/\.composite\(layers\)/.test(body) && /left: Math\.floor\(\(outW - c\.width\) \/ 2\)/.test(body),
    '须用 sharp.composite 水平居中纵向拼接')
  c.ok(/dto\.temp === true\s*\? await this\.ingestService\.ingestTemp\(stitched/.test(body)
    && /await this\.ingestService\.ingest\(stitched/.test(body),
    '拼接成品须按 temp 走 ingestTemp / ingest')
  c.ok(/\[crop-box\] uid=\$\{userId\} segments=\$\{crops\.length\}/.test(body), '须记录分段裁图日志')
})

m.test('C1 前端分段纯函数真跑：segmentsCropKey / segmentsToCropRects / buildDraftBoxGroups', async (c) => {
  const mod = await loadTs(GROUPS, 'groups')
  c.ok(typeof mod.segmentsCropKey === 'function' && typeof mod.segmentsToCropRects === 'function'
    && typeof mod.buildDraftBoxGroups === 'function', 'question-box-groups 须导出分段纯函数')
  const one = [{ box: { x0: 1, y0: 2, x1: 3, y1: 4 }, page_index: 0 }]
  c.eq(mod.segmentsCropKey(one), '0:1,2,3,4', '单段缓存键须与旧格式（页:x0,y0,x1,y1）一致')
  const two = [
    { box: { x0: 35, y0: 925, x1: 523, y1: 1104 }, page_index: 0 },
    { box: { x0: 570, y0: 25, x1: 1032, y1: 214 }, page_index: 1 },
  ]
  c.eq(mod.segmentsCropKey(two), '0:35,925,523,1104;1:570,25,1032,214',
    '多段缓存键须按顺序拼接并含页下标')

  const rects = mod.segmentsToCropRects(
    [
      { box: { x0: 100, y0: 200, x1: 300, y1: 400 }, page_index: 0 },
      { box: { x0: 40, y0: 80, x1: 200, y1: 160 }, page_index: 1 },
    ],
    [{ w: 1000, h: 1000 }, { w: 800, h: 400 }],
  )
  c.ok(Array.isArray(rects) && rects.length === 2
    && JSON.stringify(rects[0].rect) === JSON.stringify({ x: 0.1, y: 0.2, w: 0.2, h: 0.2 })
    && JSON.stringify(rects[1].rect) === JSON.stringify({ x: 0.05, y: 0.2, w: 0.2, h: 0.2 })
    && rects[0].page_index === 0 && rects[1].page_index === 1,
    '每段须按各自页尺寸归一化（0~1）')
  c.eq(mod.segmentsToCropRects(two, [{ w: 1600, h: 1129 }]), null,
    '任一段缺页尺寸须整体返回 null（不裁错页）')
  c.eq(mod.segmentsToCropRects(two, [{ w: 0, h: 0 }, { w: 1600, h: 1129 }]), null,
    '页尺寸非法须返回 null')

  const segA = [{ x0: 10, y0: 20, x1: 100, y1: 80, page_index: 0 }, { x0: 200, y0: 30, x1: 400, y1: 70, page_index: 1 }]
  const drafts = [
    { box: { x0: 10, y0: 20, x1: 400, y1: 80 }, box_segments: segA, page_index: 0 },
    { box: { x0: 10, y0: 20, x1: 400, y1: 80 }, box_segments: segA, page_index: 0 },
    { box: { x0: 50, y0: 300, x1: 200, y1: 360 }, page_index: 0 },
  ]
  const all = mod.buildDraftBoxGroups(drafts)
  c.ok(all.length === 2 && JSON.stringify(all[0].members) === '[0,1]'
    && all[0].segments.length === 2 && all[0].segments[0].page_index === 0 && all[0].segments[1].page_index === 1,
    '同分段序列的成员须归为一组并保留两段')
  c.ok(JSON.stringify(all[0].box) === JSON.stringify({ x0: 10, y0: 20, x1: 100, y1: 80 }),
    '跨页组兼容 box 须取首段（不拼两页坐标）')
  c.ok(all[1].segments.length === 1 && all[1].segments[0].page_index === 0
    && all[1].segments[0].box.x0 === 50,
    '旧数据无 box_segments 须退化为单段 [box]')
  const onPage0 = mod.buildDraftBoxGroups(drafts, 0)
  const onPage1 = mod.buildDraftBoxGroups(drafts, 1)
  c.ok(onPage0.length === 2 && onPage1.length === 0,
    'pageIndex 过滤须按首段所在页（跨页组只在起始页显示，不在两页各算一次）')
})

m.test('C2 前端接线：cropAutoGroupOnce 单/多段 temp、拒整体拖、保存多页母卷、板面只画本页分段', (c) => {
  const api = code(API)
  c.ok(/box_segments\?: Array<\{[^}]*page_index\?: number[^}]*\}>/.test(api.replace(/\s+/g, ' '))
    || /box_segments\?:/.test(api), 'api.ts RecognizeResult 须声明 box_segments?')
  c.ok(/box_segments: Array\.isArray\(raw\.box_segments\) \? raw\.box_segments : undefined/.test(api),
    'normalizeItem 须透传 box_segments')
  c.ok(/segments\?: Array<\{[\s\S]{0,160}image_url\?: string[\s\S]{0,100}box: \{ x: number; y: number; w: number; h: number \}/.test(api),
    'cropBoxHighRes 参数须支持 segments')
  const recog = code(RECOG)
  c.ok(/const cropAutoGroupOnce = async \(/.test(recog) && /const cacheKey = segmentsCropKey\(segments\)/.test(recog)
    && /segmentsToCropRects\(segments, dims\)/.test(recog),
    'recognize 须有 cropAutoGroupOnce（分段缓存键 + 分段归一化）')
  c.ok(/await cropBoxHighRes\(\{ image_url: urls\[0\], box: rects\[0\]\.rect, temp: true \}\)/.test(recog)
    && /segments: rects\.map\(\(r, i\) => \(\{ image_url: urls\[i\], box: r\.rect \}\)\),\s*temp: true/.test(recog),
    '单段走单框、多段走 segments，两路都 temp: true')
  c.ok(!/本题跨栏\/跨页已分段框选，请用「调整题图」精修/.test(recog)
    && /oldSegs\.map\(\(sg, i\) => \(\s*i === segAt \? \{ box: next, page_index: sg\.page_index \}/.test(recog),
    'D-295：多段题改为按段（segIndex）单独调整，不再拒绝整体拖动')
  c.ok(/const oldKey = segmentsCropKey\(oldSegs\)/.test(recog) && /autoCropCacheRef\.current\.delete\(oldKey\)/.test(recog),
    '纠框清缓存须按被替换前的分段键')
  c.ok(/const segPages: number\[\] = \[\]/.test(recog) && /for \(const pageNo of segPages\)/.test(recog)
    && /const \{ crop \} = await cropAutoGroupOnce\(g\)/.test(recog),
    'handleSave 须为每组涉及的全部页登记母卷并逐组取裁图')
  c.ok(/const pageNoRaw = Number\(g\.segments\[0\]\?\.page_index \?\? d\?\.page_index \?\? 0\)/.test(recog),
    '主来源页须取首段 page_index')
  c.ok(/<AutoSplitBoard[\s\S]{0,240}pageIndex=\{autoActivePage\}/.test(recog),
    'recognize 须把当前页下标传给 AutoSplitBoard')

  const board = code(BOARD)
  c.ok(/pageIndex\?: number/.test(board), 'AutoSplitBoard 须新增 pageIndex prop')
  c.ok(/const pageNo = pageIndex \?\? 0/.test(board) && /\.filter\(\(\{ s \}\) => s\.page_index === pageNo\)/.test(board),
    '板面须只画当前页的分段框')
  c.ok(/\.map\(\(s, idx\) => \(\{ s, idx \}\)\)/.test(board), 'D-295：分段须保留组内真实下标（跨页组回写一致）')
  c.ok(/shown\.map\(\(\{ s: seg, idx: segIdx \}, si\) =>/.test(board) && /key=\{`box-\$\{gi\}-\$\{segIdx\}`\}/.test(board),
    '分段框须按段渲染且 key 含分段真实下标')
  c.ok(/si === 0/.test(board) && /circledNumber\(groupNo\(gi\)\)/.test(board),
    '序号徽标只在首段显示')
  c.ok(/active && activeGroup !== null && canAdjust && !adding/.test(board)
    && /targets\.map\(\(\{ box: segBox, idx: segIdx \}\) =>/.test(board),
    'D-295：选中框手势层按段渲染（跨栏/跨页题每段都能单独拖动/改大小）')
  c.ok(/分段框|跨栏|跨页/.test(board) && /调整题图/.test(board),
    '板面提示须说明跨栏/跨页题按分段框出并可用「调整题图」精修')
})

m.test('D1 文档闭环：P-134 六栏 / 台账 D-293 / 报告 / 规则 04 / MEMORY / 手册 v3.1 / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p) && /关联决策：\s*D-293/.test(p), 'P-134 须标已实施并关联 D-293')
  for (const h of ['① 判据', '② 归因', '③ 证据', '④ 算子', '⑤ falsifier', '⑥ 验收断言']) {
    c.ok(p.includes(h), `P-134 缺少六栏「${h}」`)
  }
  c.ok(read(DECISION).includes('## D-293'), 'decision-log.md 须有 D-293 条目')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/boxes-v5/.test(rep) && /cropByBoxSegments/.test(rep) && /未真机/.test(rep),
    '报告须记录 boxes-v5 / cropByBoxSegments / 未真机边界')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-293') && /分段框/.test(r4) && /boxes-v5/.test(r4),
    '规则 04 须记录 D-293 分段框与 boxes-v5')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-293') && mem.includes('segmentsCropKey'), 'MEMORY.md 须记录 D-293')
  const srs = read(SRS03)
  c.ok(/v3\.1/.test(srs) && /D-293/.test(srs) && /跨栏/.test(srs), 'GK-SRS-03 须升版 v3.1 并写明跨栏/跨页分段')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/跨栏/.test(s) && /分段框/.test(s) && /调整题图/.test(s), `${label} 须说明跨栏/跨页分段框与调整题图`)
  }
})

export default m
