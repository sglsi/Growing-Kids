// 模块 197：D-283 —— 自动分题 P2 其余项：多图/多页 page_index（R5）、VLM 近似框（R4）、
//            完整 ImageEditor 精修本题图（P2）、三处叠加层坐标/命中口径统一（R9）（P-124）
//
// ── 触发（思傅 2026-12-18）──────────────────────────────────────────────────
//   「P2 其余未选项也一起做了」——把 P-123 提案「不做」区与调研报告 §4 P2 / §5 剩余风险一次做完。
//
// ── 方案要点 ────────────────────────────────────────────────────────────────
//   A 后端：多图逐图打 page_index（layout/text_regions），全部有合法 page 才产 pages；
//     composeBoxesFromGroups 统一几何（每组行必须同页才出框，纵向带/图形块并入都在同页内），
//     输出 boxes[i]+boxPages[i]+pages；resolveVlmBoxes 按锚点文本（归一 ≥4 字、整行包含、
//     游标单调不复用、窗口 80 行）匹配 OCR 行 union 成框；缓存键升 boxes-v2。
//   B 前端：buildDraftBoxGroups 分组键含页前缀（可传 pageIndex 只取该页）；rect01ToBox 桥接
//     归一化框 ↔ 页像素框（题号提取候选框走 seqCropInitialRect 夹紧）；hitBoxCorner /
//     boxContainsPoint 共享给错题圈定；recognize 页多页 autoPages/autoActivePage + 页切换条 +
//     全局序号 groupNumbers；「调整题图」= cropBoxHighRes(temp) → 完整 ImageEditor 精修 →
//     handleAutoEditConfirm 写回同组 question_image_keys + 更新裁图缓存。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M197', 'D-283 自动分题 P2 其余项：多图分页 + VLM 近似框 + 题图精修 + 叠加层统一')

const ROOT = path.resolve(process.cwd(), '..')
const STRUCT = 'server/src/ocr/ocr-struct.ts'
const HIER = 'server/src/ocr/ocr-hierarchy.ts'
const ITEM_BOX = 'server/src/ocr/ocr-item-box.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const OCR_TYPES = 'server/src/ocr/ocr.types.ts'
const GROUPS = 'src/lib/question-box-groups.ts'
const KEYS = 'src/lib/recognize-image-keys.ts'
const BOARD = 'src/components/auto-split-board.tsx'
const WQ_EDITOR = 'src/components/wrongq-box-editor.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const API = 'src/services/api.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-124-自动分题P2其余项-多图分页与VLM近似框与题图精修与叠加层统一-D283.md'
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
  const js = ts.transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } }).outputText
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `verify-m197-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 后端接线：多图 page_index / pages 仅齐全时产 / boxes-v2 / VLM 路径接 resolveVlmBoxes', (c) => {
  const svc = code(OCR_SVC)
  const types = read(OCR_TYPES)
  c.ok(/export function resolveQuestionBoxes/.test(code(ITEM_BOX)) && /export function resolveVlmBoxes/.test(code(ITEM_BOX)),
    'ocr-item-box 须导出 resolveQuestionBoxes 与 resolveVlmBoxes')
  c.ok(/LocalOcrResult[\s\S]{0,600}pages\?: Array<\{ w: number; h: number \}>/.test(types),
    'LocalOcrResult 须带 pages（D-283 多图页尺寸）')
  c.ok(/interface LocalOcrTextRegion[\s\S]{0,900}page_index\?: number/.test(types)
    && /interface LocalOcrLayoutBlock[\s\S]{0,700}page_index\?: number/.test(types),
    'text_region 与 layout 块均须带 page_index')
  c.ok(/interface RecognizedItem[\s\S]{0,1800}page_index\?: number/.test(types), 'RecognizedItem 须带 page_index')

  c.ok(/layout: results\.flatMap\(\(r, pi\) => r\.layout\.map\(\(b\) => \(\{ \.\.\.b, page_index: pi \}\)\)\)/.test(svc)
    && /text_regions: results\.flatMap\(\(r, pi\) => r\.text_regions\.map\(\(t\) => \(\{ \.\.\.t, page_index: pi \}\)\)\)/.test(svc),
    'recognizeLocalByUrls 多图须逐图打 page_index')
  c.ok(/const allHavePage = results\.every\(\(r\) => !!r\.page && r\.page\.w > 0 && r\.page\.h > 0\)/.test(svc)
    && /results\.length > 1 && allHavePage \? \{ pages: results\.map\(\(r\) => r\.page as \{ w: number; h: number \}\) \} : \{\}/.test(svc),
    '多图仅在每页尺寸合法时产 pages')
  c.ok(/const localOut = \(loc: LocalOcrResult, struct: LocalStructResult\): ItemsOut =>/.test(svc)
    && /const multi = urls\.length > 1/.test(svc)
    && /\.\.\.\(multi \? \{ pages: loc\.pages \} : \{ page: loc\.page \}\)/.test(svc),
    'localOut 须按 multi 分派 pages/page')
  c.ok(/if \(multi\) struct\.items\[i\]\.page_index = res\.boxPages\?\.\[i\] \?\? 0/.test(svc),
    '多图须回填每题 page_index')
  c.ok(/const vlmOut = \(loc: LocalOcrResult, items: RecognizedItem\[\]\): ItemsOut =>/.test(svc)
    && /const res = resolveVlmBoxes\(\{[\s\S]{0,200}items,[\s\S]{0,100}regions: loc\.text_regions,[\s\S]{0,80}layout: loc\.layout,[\s\S]{0,100}\.\.\.\(multi \? \{ pages: loc\.pages \} : \{ page: loc\.page \}\)/.test(svc),
    'VLM 语义切分路径须调 resolveVlmBoxes（R4）')
  c.ok(/return vlmOut\(local, r\.items\)/.test(svc), 'VLM 切分结果须经 vlmOut 补框')
  const cacheV3 = (svc.match(/refsFor\('exam', (?:imageKeys|urls), \{ extra: 'boxes-v7' \}\)/g) || []).length
  c.ok(cacheV3 === 2 && !/boxes-v1/.test(svc), `exam 缓存键须升 boxes-v7（D-283 升 boxes-v2；D-284 重排 OCR 行；D-293 分段框；D-294 下发 regions；D-306 手写/低置信行不参与出框与分栏检测；实际 ${cacheV3} 处）`)
})

m.test('A2 resolveQuestionBoxes 多页：按页归属、同坐标不同页各自成框、跨页不出框、图形块同页并入', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm197-a2')
  const { resolveQuestionBoxes } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const pg = { w: 1000, h: 1000 }
  const q = (n) => ({ question_content: `题${n}` })

  // A2.1 多页：line1（page0）与 line2（page1）同坐标，必须各自成框且 boxPages 分别 0 / 1
  const regions = [
    { text: '1. 第一题', box: [40, 100, 600, 130], page_index: 0 },
    { text: '2. 第二题', box: [40, 200, 600, 230], page_index: 0 },
    { text: '1. 第二页第一题', box: [40, 200, 600, 230], page_index: 1 },
  ]
  const meta = { itemLines: [[0], [1], [2]], lines: regions.map((r) => r.text) }
  const res = resolveQuestionBoxes({ items: [q(0), q(1), q(2)], meta, regions, pages: [pg, pg] })
  c.ok(Array.isArray(res.pages) && res.pages.length === 2 && res.page === undefined, '多页须返回 pages 且不带单页 page')
  c.ok(JSON.stringify(res.boxPages) === '[0,0,1]', `boxPages 须按 page_index 标注（实际 ${JSON.stringify(res.boxPages)}）`)
  c.ok(res.boxes[0] && res.boxes[0].y0 === 100 && res.boxes[0].y1 === 130, 'page0 第一题框须取本页坐标')
  c.ok(res.boxes[1] && res.boxes[2] && JSON.stringify(res.boxes[1]) === JSON.stringify(res.boxes[2])
    && res.boxes[1].y0 === 200 && res.boxes[1].y1 === 230,
    '两页同坐标题须各出一框（坐标可相同，靠 page_index 区分）')

  // A2.2 单页兼容：page 参数仍返 page（= pages[0]），行为不变
  const single = resolveQuestionBoxes({ items: [q(0), q(1), q(2)], meta, regions: regions.map((r) => ({ ...r, page_index: undefined })), page: pg })
  c.ok(!!single.page && single.page.w === 1000 && single.pages.length === 1, '单页 page 须兼容返回（page = pages[0]）')
  c.ok(single.boxPages.every((p) => p === 0), '单页 boxPages 全 0')

  // A2.3 跨页同组（主题在某页、小题在另一页）→ 拿不准不出框，也不带 pages
  const regionsX = [
    { text: '1. 主题', box: [40, 100, 600, 130], page_index: 0 },
    { text: '（1）小题', box: [40, 140, 600, 170], page_index: 1 },
  ]
  const metaX = { itemLines: [[0], [1]], lines: regionsX.map((r) => r.text) }
  const cross = resolveQuestionBoxes({ items: [q(0), q(1)], meta: metaX, regions: regionsX, pages: [pg, pg] })
  c.ok(cross.boxes.length === 2 && cross.boxes.every((b) => b && b.y0 === 100 && b.y1 === 130)
    && cross.boxPages.every((p) => p === 0)
    && Array.isArray(cross.boxSegments) && cross.boxSegments.length === 2
    && cross.boxSegments.every((sg) => Array.isArray(sg) && sg.length === 2
      && sg[0].page_index === 0 && sg[1].page_index === 1 && sg[1].y0 === 140 && sg[1].y1 === 170),
    'D-293：跨页同组须按页分段出框（boxSegments 两段各带 page_index＝0/1），boxes 只取首段不得跨页拼坐标')

  // A2.4 任一页尺寸非法 → 整批不出框
  const badPages = resolveQuestionBoxes({ items: [q(0), q(1), q(2)], meta, regions, pages: [pg, { w: 0, h: 100 }] })
  c.ok(badPages.boxes.every((b) => b === null) && !badPages.pages, '任一页尺寸非法须整批不出框')

  // A2.5 图形块只并入同页的框（page1 图块不得并入 page0 框）
  const regionsF = [
    { text: '1. 第一页题', box: [40, 100, 600, 130], page_index: 0 },
    { text: '1. 第二页题', box: [40, 100, 600, 130], page_index: 1 },
  ]
  const metaF = { itemLines: [[0], [1]], lines: regionsF.map((r) => r.text) }
  const layoutF = [{ type: 'figure', box: [80, 150, 500, 190], page_index: 1 }]
  const resF = resolveQuestionBoxes({ items: [q(0), q(1)], meta: metaF, regions: regionsF, layout: layoutF, pages: [pg, pg] })
  c.ok(resF.boxes[0] && resF.boxes[0].y1 === 130, `page0 框不得并入 page1 图形块（实际 ${JSON.stringify(resF.boxes[0])}）`)
  c.ok(resF.boxes[1] && resF.boxes[1].y1 === 190, `page1 框须并入本页图形块（实际 ${JSON.stringify(resF.boxes[1])}）`)
})

m.test('A3 resolveVlmBoxes 近似框：锚点匹配、归一化、游标不复用、过短/跨页/无匹配不出框、图形块并入', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm197-a3')
  const { resolveVlmBoxes } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const pg = { w: 1000, h: 1000 }
  const regions = [
    { text: '第1题 下列哪个是正确的', box: [40, 100, 600, 130] },
    { text: 'A.1  B.2  C.3  D.4', box: [40, 140, 600, 168] },
    { text: '第2题 计算 1+1', box: [40, 200, 600, 230] },
    { text: '第3题 求面积', box: [40, 300, 600, 330] },
    { text: '第4题 解方程', box: [40, 400, 600, 430] },
  ]
  const res = resolveVlmBoxes({
    items: [
      { question_content: '第1题 下列哪个是正确的\nA.1 B.2 C.3 D.4' },
      { question_content: '第2题 计算 1+1' },
      { question_content: '第3题 求面积' },
    ],
    regions,
    page: pg,
  })
  c.ok(!!res.page && res.pages && res.pages.length === 1, '单页 VLM 近似框须返 page/pages')
  c.ok(JSON.stringify(res.boxes[0]) === JSON.stringify({ x0: 40, y0: 100, x1: 600, y1: 168 }),
    `第一题两行锚点须 union 成一个框（实际 ${JSON.stringify(res.boxes[0])}）`)
  c.ok(JSON.stringify(res.boxes[1]) === JSON.stringify({ x0: 40, y0: 200, x1: 600, y1: 230 }), '第二题锚点须命中对应 OCR 行')
  c.ok(JSON.stringify(res.boxes[2]) === JSON.stringify({ x0: 40, y0: 300, x1: 600, y1: 330 }), '第三题锚点须命中对应 OCR 行')

  // 游标只前进不复用：同一内容第二题不得复用同一行（不顶替）
  const dup = resolveVlmBoxes({
    items: [
      { question_content: '第1题 下列哪个是正确的' },
      { question_content: '第1题 下列哪个是正确的' },
    ],
    regions,
    page: pg,
  })
  c.ok(dup.boxes[0] && dup.boxes[0].y0 === 100, '首题正常命中')
  c.ok(dup.boxes[1] === null, '同一锚点不得被第二题复用（游标单调前进，不拿别题框顶替）')

  // 归一化（空白/标点）后 ≥4 字可命中
  const punct = resolveVlmBoxes({ items: [{ question_content: '第 2 题：计算 1+1。' }], regions, page: pg })
  c.ok(punct.boxes[0] && punct.boxes[0].y0 === 200, '锚点须按归一（去空白/标点、小写）匹配')

  // 过短锚点（<4 字）不作命中依据
  const shortRes = resolveVlmBoxes({ items: [{ question_content: '1. A' }, { question_content: 'A' }], regions, page: pg })
  c.ok(shortRes.boxes.every((b) => b === null) && !shortRes.pages, '归一后不足 4 字的锚点不得出框')

  // 无匹配 → 不出框，不编框
  const none = resolveVlmBoxes({ items: [{ question_content: '完全不存在的题目文字内容' }], regions, page: pg })
  c.ok(none.boxes[0] === null && !none.pages, '匹配不到任何 OCR 行不得编框')
  const noRegions = resolveVlmBoxes({ items: [{ question_content: '第2题 计算 1+1' }], regions: [], page: pg })
  c.ok(noRegions.boxes[0] === null && !noRegions.pages, '无 OCR 行时不出框')

  // 跨页命中行 → 不出框
  const regionsX = [
    { text: '第一题的内容文字', box: [40, 100, 600, 130], page_index: 0 },
    { text: '选项内容文字说明', box: [40, 140, 600, 170], page_index: 1 },
  ]
  const cross = resolveVlmBoxes({
    items: [{ question_content: '第一题的内容文字\n选项内容文字说明' }],
    regions: regionsX,
    pages: [pg, pg],
  })
  c.ok(cross.boxes[0] && cross.boxes[0].y0 === 100 && cross.boxes[0].y1 === 130
    && cross.boxSegments && cross.boxSegments[0] && cross.boxSegments[0].length === 2
    && cross.boxSegments[0][0].page_index === 0 && cross.boxSegments[0][0].y1 === 130
    && cross.boxSegments[0][1].page_index === 1 && cross.boxSegments[0][1].y0 === 140 && cross.boxSegments[0][1].y1 === 170,
    'D-293：跨页命中行须分段出框（两段各带 page_index），不得拼坐标成单框')
  // 页尺寸非法 → 不出框
  const badPage = resolveVlmBoxes({ items: [{ question_content: '第2题 计算 1+1' }], regions, pages: [{ w: 0, h: 10 }] })
  c.ok(badPage.boxes[0] === null && !badPage.pages, '页尺寸非法不得出框')

  // 图形块并入（复用 composeBoxesFromGroups 几何）
  const fig = resolveVlmBoxes({
    items: [{ question_content: '第2题 计算 1+1' }],
    regions,
    layout: [{ type: 'figure', box: [80, 240, 500, 280], page_index: 0 }],
    page: pg,
  })
  c.ok(fig.boxes[0] && fig.boxes[0].y1 === 280, `命中行下方同页图形块须并入框（实际 ${JSON.stringify(fig.boxes[0])}）`)

  // 多页：boxes 页归属经 boxPages 下发
  const multi = resolveVlmBoxes({
    items: [{ question_content: '第2题 计算 1+1' }],
    regions: [...regions.map((r) => ({ ...r, page_index: 0 })), { text: '另一页内容', box: [40, 50, 400, 80], page_index: 1 }],
    pages: [pg, pg],
  })
  c.ok(multi.pages && multi.pages.length === 2 && multi.boxPages[0] === 0 && multi.boxes[0].y0 === 200,
    '多页 VLM 近似框须回 pages 与 boxPages')
})

m.test('B1 buildDraftBoxGroups：多页分组键含页前缀、可只取某页、旧数据缺省按第 0 页', async (c) => {
  const mod = await loadTs(GROUPS, 'groups')
  const { buildDraftBoxGroups } = mod
  const same = { x0: 0, y0: 0, x1: 10, y1: 10 }
  const other = { x0: 5, y0: 5, x1: 20, y1: 20 }
  const items = [
    { box: same, page_index: 0 },
    { box: same, page_index: 1 },
    { box: same, page_index: 0 },
    { box: other, page_index: 1 },
  ]
  const all = buildDraftBoxGroups(items)
  c.ok(all.length === 3, `两页同坐标不得并组（实际 ${all.length} 组）`)
  c.ok(all[0].root === 0 && JSON.stringify(all[0].members) === '[0,2]', '同页同坐标才并组（members 仍为草稿全局下标）')
  c.ok(all[1].root === 1 && JSON.stringify(all[1].members) === '[1]', '第 1 页同坐标题独立成组')
  c.ok(all[2].root === 3 && JSON.stringify(all[2].members) === '[3]', '第 1 页另一题独立成组')
  const onlyP1 = buildDraftBoxGroups(items, 1)
  c.ok(onlyP1.length === 2 && onlyP1[0].root === 1 && onlyP1[1].root === 3, '传 pageIndex 须只取该页的题')
  const onlyP0 = buildDraftBoxGroups(items, 0)
  c.ok(onlyP0.length === 1 && JSON.stringify(onlyP0[0].members) === '[0,2]', '只取第 0 页')
  const legacy = buildDraftBoxGroups([{ box: same }, { box: { ...same } }])
  c.ok(legacy.length === 1 && JSON.stringify(legacy[0].members) === '[0,1]', '缺 page_index 按第 0 页归组（旧数据不变）')
  const nanPage = buildDraftBoxGroups([{ box: same, page_index: Number.NaN }, { box: { ...same }, page_index: 0 }])
  c.ok(nanPage.length === 1 && nanPage[0].members.length === 2, '非法 page_index 须夹回 0')
})

m.test('B2 rect01ToBox / boxToRect01：归一化框 ↔ 页像素框往返、夹紧、非法返回 null', async (c) => {
  const mod = await loadTs(GROUPS, 'groups-b2')
  const { rect01ToBox, boxToRect01, boxToCropRect } = mod
  const pg = { w: 1000, h: 1000 }
  const box = rect01ToBox({ x: 0.1, y: 0.2, w: 0.2, h: 0.2 }, pg)
  c.ok(!!box && JSON.stringify(box) === JSON.stringify({ x0: 100, y0: 200, x1: 300, y1: 400 }), '归一化框须换算为页像素框（取整）')
  const back = boxToRect01(box, pg)
  c.ok(!!back && Math.abs(back.x - 0.1) < 1e-9 && Math.abs(back.y - 0.2) < 1e-9 && Math.abs(back.w - 0.2) < 1e-9 && Math.abs(back.h - 0.2) < 1e-9,
    'boxToRect01 与 rect01ToBox 须往返一致')
  c.ok(JSON.stringify(boxToCropRect(box, pg)) === JSON.stringify(back), 'boxToCropRect 与 boxToRect01 同一口径')
  const clamp = rect01ToBox({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, pg)
  c.ok(JSON.stringify(clamp) === JSON.stringify({ x0: 900, y0: 900, x1: 1000, y1: 1000 }), '越界归一化框须夹紧页内')
  c.ok(rect01ToBox({ x: 0, y: 0, w: 0, h: 0.2 }, pg) === null, '宽为 0 的框无效')
  c.ok(rect01ToBox({ x: Number.NaN, y: 0, w: 0.2, h: 0.2 }, pg) === null, '非数值框无效')
  c.ok(rect01ToBox({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { w: 0, h: 1000 }) === null, '页尺寸无效返回 null')
  c.ok(rect01ToBox({ x: 1.2, y: 0.1, w: 0.2, h: 0.2 }, pg) === null, '完全在页外的夹紧后退化须返回 null')
  c.ok(boxToRect01({ x0: 10, y0: 10, x1: 10, y1: 20 }, pg) === null, '退化像素框返回 null')
  c.ok(boxToRect01({ x0: 1200, y0: 10, x1: 1300, y1: 20 }, pg) === null, '页外像素框夹紧后退化返回 null')
})

m.test('B3 hitBoxCorner / boxContainsPoint：角点命中与框内命中（错题圈定与自动分题共用）', async (c) => {
  const mod = await loadTs(GROUPS, 'groups-b3')
  const { hitBoxCorner, boxContainsPoint } = mod
  const box = { x0: 100, y0: 100, x1: 300, y1: 200 }
  c.ok(hitBoxCorner(box, 100, 100, 10) === 'tl' && hitBoxCorner(box, 300, 100, 10) === 'tr'
    && hitBoxCorner(box, 100, 200, 10) === 'bl' && hitBoxCorner(box, 300, 200, 10) === 'br', '四角须分别命中 tl/tr/bl/br')
  c.ok(hitBoxCorner(box, 106, 106, 10) === 'tl', '半径内须命中角点')
  c.ok(hitBoxCorner(box, 112, 112, 10) === null, '半径外不命中角点')
  c.ok(hitBoxCorner(box, 200, 150, 10) === null, '框中心不命中角点')
  c.ok(hitBoxCorner(box, 100, 100, 0) === 'tl', '半径 0 仅精确角点命中')
  c.ok(boxContainsPoint(box, 150, 150) === true && boxContainsPoint(box, 100, 100) === true
    && boxContainsPoint(box, 300, 200) === true, '框内/边界须命中')
  c.ok(boxContainsPoint(box, 99, 100) === false && boxContainsPoint(box, 301, 200) === false, '框外须不命中')
  c.ok(boxContainsPoint(box, 95, 95, 5) === true && boxContainsPoint(box, 94, 94, 5) === false, 'pad 容差按页像素外扩（含边界）')
})

m.test('B4 wrongq-box-editor 复用共享坐标/命中函数（R9：不再本地各写一套）', (c) => {
  const wq = code(WQ_EDITOR)
  c.ok(/import \{[\s\S]{0,160}fitAdjustedBox,[\s\S]{0,80}hitBoxCorner,[\s\S]{0,80}boxContainsPoint,[\s\S]{0,80}type PageBox,[\s\S]{0,80}\} from '@\/lib\/question-box-groups'/.test(wq),
    '错题圈定须从 question-box-groups 引入共享函数与 PageBox')
  c.ok(/export type \{ PageBox \}/.test(wq) && !/export interface PageBox/.test(wq), 'PageBox 只从共享模块再导出，不得本地另定义')
  c.ok(/const fit = \(b: PageBox\): PageBox => fitAdjustedBox\(b, \{ w: pw, h: ph \}, MIN_PAGE_PX\)/.test(wq),
    '夹紧须复用 fitAdjustedBox（最小边口径统一）')
  c.ok(/const inBox = \(b: PageBox, px: number, py: number, pad = 0\) => boxContainsPoint\(b, px, py, pad\)/.test(wq),
    '框内命中须复用 boxContainsPoint')
  c.ok(/const hitCorner = \(b: PageBox, dx: number, dy: number\): Corner \| null =>\s*hitBoxCorner\(b, dx, dy, CORNER_HIT \* s\) as Corner \| null/.test(wq),
    '角点命中须复用 hitBoxCorner')
})

m.test('B5 前端：多页自动分题 + 题图精修 ImageEditor + 题号提取候选框夹紧 + 板面全局序号', (c) => {
  const r = code(RECOG)
  const api = code(API)
  const b = code(BOARD)

  // 多图选择与多页状态
  c.ok(/const MAX_AUTO_PAGES = 9/.test(r), '自动分题多图上限须为 9 张')
  c.ok(/const multi = slot === 'auto'/.test(r) && /count: multi \? MAX_AUTO_PAGES : 1/.test(r), '仅自动分题页可选多张')
  // D-310：多图统一由 src/lib/image-pick.ts 的 pickImages 归一（path 已是 1600 副本）；单张仍走单图编辑器
  c.ok(/if \(!multi \|\| picked\.files\.length === 1\) \{[\s\S]{0,160}setEditor\(\{ slot, src: entry\.path \}\)/.test(r),
    '单张仍进单图编辑器（原流程不变）')
  c.ok(/const entries = picked\.files\.map\(\(f\) => f\.path\)/.test(r)
    && /setAutoPages\(entries\.map\(\(src\) => \(\{ src, sourceKey: '', sourceUrl: '' \}\)\)\)/.test(r),
    '多张须归一后直接多页分题（entries 取各自 path）')
  c.ok(/void runAutoSplit\(entries\)/.test(r), '多张选图后须直接自动分题')
  c.ok(/const runAutoSplit = async \(pathOrPaths\?: string \| string\[\]\) =>/.test(r)
    && /recognizeAutoSplit\(list\.length === 1 \? list\[0\] : list, sid\)/.test(r),
    'runAutoSplit 须支持批量（单张仍传字符串）')
  c.ok(/const nextPages: AutoSplitPage\[\] = list\.map\(\(src, i\) => \(\{[\s\S]{0,260}sourceKey: result\.sourceKeys\[i\] \|\| ''[\s\S]{0,120}sourceUrl: result\.sourceUrls\[i\] \|\| ''[\s\S]{0,160}page: \(result\.pages && result\.pages\[i\]\) \|\| \(list\.length === 1 \? result\.page : undefined\),/.test(r),
    '多页须按上传顺序重建每页来源（key/url/page）')
  c.ok(/if \(autoPages\.length > 1\) \{[\s\S]{0,420}void runAutoSplit\(nextPages\.map\(\(p\) => p\.src\)\)/.test(r),
    '多页时单图编辑器只改当前页并整批重分题')
  c.ok(/const restoredAutoPages: AutoSplitPage\[\] = Array\.isArray\(d\.autoPages\) && d\.autoPages\.length/.test(r)
    && /d\.autoImage[\s\S]{0,160}\[\{[\s\S]{0,220}src: d\.autoImage/.test(r),
    '草稿恢复须优先多页列表，旧草稿 autoImage 兜底单页')
  c.ok(/autoPages,\s*\n\s*autoActivePage,[\s\S]{0,220}autoRegions,\s*\n\s*\}\s*\n\s*const timer = setTimeout/.test(r)
    && /\[mode, paperImage, drafts, docName, docUrl, boardPages, splitQuestions, activePage, autoImage, autoPage, autoSourceUrl, autoPages, autoActivePage, autoRegions\]/.test(r),
    '自动保存草稿须带上多页列表、当前页与 OCR 文本行（D-294）')

  // 页切换与全局序号
  c.ok(/const handleSwitchAutoPage = \(i: number\) => \{[\s\S]{0,200}setAutoActivePage\(i\)[\s\S]{0,80}setAutoGroupIdx\(null\)/.test(r),
    '须有 handleSwitchAutoPage（切页清选中态）')
  // D-314：页切换胶囊条收口到共享 BoardTabs（原手写块与 BoardTabs 逐属性同构；text-xs 由 labelClass 保留）
  c.ok(/autoPages\.length > 1[\s\S]{0,240}<BoardTabs[\s\S]{0,420}onTap: \(\) => handleSwitchAutoPage\(i\)/.test(r)
    && /label: `第 \$\{i \+ 1\} 页`/.test(r), '多页时须渲染页切换条（D-314 走共享 BoardTabs）')
  c.ok(/labelClass="block text-xs whitespace-nowrap"/.test(r), '页切换条须保留 text-xs 字号差异（labelClass 显式传）')
  c.ok(!/key=\{`auto-page-\$\{i\}`\}/.test(r), '识别页不得再手写页切换 chip 循环（D-314 收口 BoardTabs）')
  c.ok(/const autoAllGroups = buildDraftBoxGroups\(drafts\)/.test(r)
    && /const autoPageGroups = buildDraftBoxGroups\(drafts, autoActivePage\)/.test(r)
    && /const autoGroupNumbers = autoPageGroups\.map\(\(g\) => autoAllGroups\.findIndex\(\(ag\) => ag\.root === g\.root\) \+ 1\)/.test(r),
    '全局序号须跨页连续（autoAllGroups 定位当前页各组）')
  c.ok(/groupNumbers=\{autoGroupNumbers\}/.test(r)
    && /const autoBoxLabel = \(idx: number\): string => \{[\s\S]{0,400}第 \$\{Number\.isFinite\(pageNo\) && pageNo >= 0 \? pageNo \+ 1 : 1\} 页 \$\{seq\}/.test(r),
    '多页时卡片序号须带「第 N 页」前缀')
  c.ok(/const cacheKey = segmentsCropKey\(segments\)/.test(r)
    && /const oldKey = segmentsCropKey\(oldSegs\)/.test(r)
    && /autoCropCacheRef\.current\.delete\(oldKey\)/.test(r),
    '裁图缓存键须按分段（页+框）生成（D-293：segmentsCropKey；D-295：按旧分段键清缓存）')

  // 调整题图（完整 ImageEditor）
  c.ok(/if \(action === 'refine'\) \{[\s\S]{0,200}setAutoEditImg\(\{ members: group\.members\.slice\(\), gi, page: autoActivePage, cacheKey, url: crop\.url \}\)/.test(r),
    '「调整题图」须先裁出本题图（temp），再交完整编辑器精修')
  c.ok(/const handleAutoEditConfirm = async \(result: string \| CropUploaded\) => \{[\s\S]{0,320}question_image_keys: \[up\.key\]/.test(r),
    '精修确认须把结果写回同组题目的题图')
  c.ok(/autoCropCacheRef\.current\.set\(t\.cacheKey, \{ key: up\.key, url: up\.url \}\)/.test(r)
    && /setAutoActivePage\(t\.page\)/.test(r), '精修后须更新裁图缓存并回到原页/原组')
  c.ok(/\{autoEditImg \? \([\s\S]{0,260}<ImageEditor[\s\S]{0,120}src=\{autoEditImg\.url\}[\s\S]{0,140}enableSaveToInbox=\{false\}[\s\S]{0,120}confirmText="用这张图"[\s\S]{0,160}onConfirm=\{\(p\) => void handleAutoEditConfirm\(p\)\}[\s\S]{0,160}onConfirmUploaded=\{\(r\) => void handleAutoEditConfirm\(r\)\}/.test(r),
    '题图精修须挂完整 ImageEditor（不直接落库，随题保存）')
  c.ok(/export type AutoGroupAction = 'edit' \| 'toggle' \| 'preview' \| 'delete' \| 'refine'/.test(b), 'AutoSplitBoard 须有 refine 动作（D-294：crop 已并入 refine）')
  c.ok(/<ActionChip label="调整题图" onTap=\{\(\) => onAction\('refine', activeGroup\)\} \/>/.test(b), '选中框操作条须有「调整题图」')
  c.ok(/groupNumbers\?: number\[\]/.test(b) && /const groupNo = \(gi: number\): number => \{/.test(b)
    && /circledNumber\(groupNo\(gi\)\)/.test(b), 'AutoSplitBoard 须支持全局序号 groupNumbers')

  // 题号提取候选框走同一坐标口径（R9）
  c.ok(/const stemBox = rect01ToBox\(r\.stemRect, pageDim\)/.test(r) && /segmentsToCropRects\(segments, dims\)/.test(r),
    '题号提取候选框须经 rect01ToBox → segmentsToCropRects/boxToCropRect 夹紧（R9 统一坐标口径）')
  c.ok(/onAdjustRegion=\{handleSplitAdjustRegion\}/.test(r) && /onAddRegion=\{handleSplitAddRegion\}/.test(r),
    '题答同传区域框统一走看板调整（D-303 取代旧 seqCropInitialRect 裁剪预置框）')

  // api 与 D-278 图片 key 工具
  c.ok(/export interface AutoSplitResult \{[\s\S]{0,260}pages\?: Array<\{ w: number; h: number \}>[\s\S]{0,240}sourceKey: string[\s\S]{0,80}sourceUrl: string[\s\S]{0,120}sourceKeys: string\[\][\s\S]{0,80}sourceUrls: string\[\]/.test(api),
    'AutoSplitResult 须带 pages/sourceKeys/sourceUrls')
  c.ok(/page_index: typeof raw\.page_index === 'number' \? raw\.page_index : undefined/.test(api), 'normalizeItem 须透传 page_index')
  c.ok(/rawPages\.length === ups\.length && rawPages\.every\(Boolean\)/.test(api), 'pages 仅在逐页尺寸齐全时采用')
})

m.test('B6 attachSourceImageKeys 多页：按 page_index 各挂各页来源图 key', async (c) => {
  const mod = await loadTs(KEYS, 'keys')
  const { attachSourceImageKeys } = mod
  const keys = ['k0', 'k1', 'k2']
  const items = [
    { question_content: 'a', page_index: 0 },
    { question_content: 'b', page_index: 1 },
    { question_content: 'c' },
    { question_content: 'd', page_index: 2, question_image_keys: ['existing'] },
  ]
  const out = attachSourceImageKeys(items, keys)
  c.ok(JSON.stringify(out[0].question_image_keys) === '["k0"]', 'page_index 0 挂第 0 张来源图')
  c.ok(JSON.stringify(out[1].question_image_keys) === '["k1"]', 'page_index 1 挂第 1 张来源图')
  c.ok(JSON.stringify(out[2].question_image_keys) === '["k0"]', '缺 page_index 按第 0 页')
  c.ok(JSON.stringify(out[3].question_image_keys) === '["existing"]', '已有题面图 key 保持不变')
  c.ok(items[0].question_image_keys === undefined, '不得就地改原对象（纯函数）')
  const oob = attachSourceImageKeys([{ question_content: 'e', page_index: 5 }], keys)
  c.ok(oob[0].question_image_keys === undefined, '页下标缺 key 时不挂（不拿别页图顶替）')
  const single = attachSourceImageKeys([{ question_content: 'a' }, { question_content: 'b', page_index: 1 }], 'solo')
  c.ok(JSON.stringify(single[0].question_image_keys) === '["solo"]' && JSON.stringify(single[1].question_image_keys) === '["solo"]',
    '单张 key 沿用原行为（所有缺图题挂同一张）')
  const empty = attachSourceImageKeys([{ question_content: 'a' }], [])
  c.ok(empty[0].question_image_keys === undefined, '空 key 数组不挂')
  const blank = attachSourceImageKeys([{ question_content: 'a' }], '  ')
  c.ok(blank[0].question_image_keys === undefined, '空白 key 不挂')
})

m.test('C1 台账与文档：P-124 / D-283 / 规则 04 / MEMORY / 手册 v2.3 / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p) && /关联决策：\s*D-283/.test(p), 'P-124 须标已实施并关联 D-283')
  c.ok(read(DECISION).includes('## D-283'), 'decision-log.md 须有 D-283 条目')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-283'), '规则 04 须记录 D-283')
  c.ok(/page_index|多页/.test(r4) && /resolveVlmBoxes|近似框/.test(r4) && /rect01ToBox|调整题图/.test(r4),
    '规则 04 须写明 page_index/近似框/坐标统一与调整题图口径')
  c.ok(read(MEMORY).includes('D-283'), 'MEMORY.md 须记录 D-283')
  const srs = read(SRS03)
  c.ok(/v2\.3/.test(srs) && /D-283/.test(srs), 'GK-SRS-03 须升版至 v2.3 并记录 D-283')
  c.ok(/多张/.test(srs) && /调整题图/.test(srs), '手册须说明多张一次分题与调整题图')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/多张/.test(s) && /调整题图/.test(s), `${label} 须写入多张分题与调整题图`)
  }
})

export default m
