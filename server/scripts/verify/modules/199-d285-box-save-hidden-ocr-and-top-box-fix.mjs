// 模块 199：D-285 —— 自动分题实测第二轮：卷首题被 OCR 漏检首行仍须出框 + 按框裁图入库 + 隐藏 OCR（P-126）
//
// ── 触发（思傅 2026-12-19 15:49）──────────────────────────────────────────────
//   「刚又测试了一次，这次在上面框出/标序号是4道题，第1道题还是未框选出来，下部的识别结果中显示检测出5道，
//    请再次检查；先不用OCR文字存储题目，可用识别出的方框来存储各道题目，以省去用户对每道题核对、排版、
//    切图等流程，这些识别出的文字内容可随题目一起进行存储，不显示到前端，可做为后续的检索依据，
//    以及用户再次点击文字识别时可直接给出识别结果」
//
// ── 根因（实测样张 PPSV3 原图已存 fixtures/d285-auto-split-ppsv3.json）────────────
//   1) 新拍的 828x1171 样张里 PP-StructureV3 漏检顶题首行（`6、若a为整数，关于x的不等式组…`
//      整行没进 text_regions），但版面块 bbox [58,64,748,151] 仍覆盖整道顶题。
//      结构化顶题变成无题号首项（首行 `4x-a<0`，kind=none）⇒ resolveQuestionBoxes 不出框；
//      又因「（二）」裸节标题被当短碎片并进顶题，文字/框范围都被污染。
//   2) 自动分题仍展示 OCR 文字卡片并要求核对/勾选/保存文字；用户要求改为按框入库：
//      每题用框内高清裁图作为题面图，OCR 文字只作隐藏字段随题保存（不展示、可检索、
//      详情页点图片「识别」直接取回上次结果）。
//
// ── 修复 ────────────────────────────────────────────────────────────────────
//   后端 ocr-struct：裸节标题（（二）/一、）不再并入上一题（单独断题不入题）；块首纯标点短噪点跳过。
//   后端 ocr-item-box：composeBoxesFromGroups 版面文本块外扩（块内全部 OCR 行属于本题组时并入块 bbox，
//     覆盖被漏检的顶题首行）；resolveQuestionBoxes 首项无题号但具题目特征（≥2 个选项行或 ≥3 行+数学符号+≥8 汉字）
//     兜底成主题出框。exam 缓存升 boxes-v5。
//   后端 timeline：content.ocr_text 落库（buildPayload）＋ 关键词检索（content->>ocr_text.ilike）＋
//     withUrls 剥离（不随列表/详情返回）＋ GET /api/timeline/:id/ocr-text 按需取回。
//   前端 recognize：自动分题有框时隐藏文字卡片/导出 Word/编辑文字入口；点「存入收件箱」逐框
//     cropBoxHighRes(temp:true) 裁图 → question_images=[框裁图]、question=''、figure_mode='whole'、
//     ocr_text=本题 OCR 文字 → 批量落库后清工作区返回。
//   前端 detail：点图片「识别」先 fetchQuestionOcrText(item.id) 直接展示已存文字（不再跑 OCR），取不到再回退实时 OCR。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M199', 'D-285 自动分题实测第二轮：卷首漏检行仍出框 + 按框裁图入库 + 隐藏 OCR（P-126）')

const ROOT = path.resolve(process.cwd(), '..')
const STRUCT = 'server/src/ocr/ocr-struct.ts'
const HIER = 'server/src/ocr/ocr-hierarchy.ts'
const ITEM_BOX = 'server/src/ocr/ocr-item-box.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const TL_SVC = 'server/src/timeline/timeline.service.ts'
const TL_CTL = 'server/src/timeline/timeline.controller.ts'
const TL_TYPES = 'server/src/timeline/timeline.types.ts'
const GROUPS = 'src/lib/question-box-groups.ts'
const API = 'src/services/api.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const BOARD = 'src/components/auto-split-board.tsx'
const FIXTURE = 'server/scripts/verify/fixtures/d285-auto-split-ppsv3.json'
const PROPOSAL = 'docs/design/method/proposals/P-126-自动分题按框入库与卷首漏检框修复-隐藏OCR随题保存-D285.md'
const DECISION = 'docs/design/method/decision-log.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'
const REPORT = 'docs/reports/自动分题按框入库与卷首漏检框修复-隐藏OCR随题保存-D285-20261219.md'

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
  const out = path.join(dir, `verify-m199-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

const overlap = (a, b) => {
  const w = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
  const h = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
  return w * h
}

m.test('A1 后端接线：裸节标题断题 + 块首噪点跳过 + 版面块外扩/首项兜底 + 缓存 boxes-v5', (c) => {
  const st = code(STRUCT)
  const ib = code(ITEM_BOX)
  const svc = code(OCR_SVC)
  c.ok(/function isSectionHeaderLine\(line: string\): boolean/.test(st) && /isMajorKind\(p\.kind\)/.test(st),
    'ocr-struct 须识别裸节标题（一、/（二））断题且不入题')
  c.ok(/function isNoiseOnlyLine\(line: string\): boolean/.test(st) && /!curLines\.length && isNoiseOnlyLine\(ln\)/.test(st),
    '结构切题须跳过块首纯标点短噪点（如 `）`）')
  c.ok(/isSectionHeaderLine\(ln\)\) \{\s*\n\s*flushBlock\(\)\s*\n\s*continue/.test(st),
    '裸节标题须 flushBlock 后跳过（不得并入上一题）')
  c.ok(/const expandById = new Map<number, \{ rect: ItemBox; pageIdx: number \}>\(\)/.test(ib)
    && /all\.every\(\(x\) => groupSet\.has\(x\)\)/.test(ib),
    'composeBoxesFromGroups 须对「本题组独占的版面文本块」并入块 bbox（覆盖漏检行）')
  c.ok(/function looksLikeUnnumberedQuestion\(text: string\): boolean/.test(ib)
    && /kind === 'none' && i === 0 && groups\.length === 0 && looksLikeUnnumberedQuestion\(itemTextOf\(i\)\)/.test(ib),
    'resolveQuestionBoxes 须对无题号但具题目特征的卷首项兜底出框')
  const v4 = (svc.match(/refsFor\('exam', (?:imageKeys|urls), \{ extra: 'boxes-v7' \}\)/g) || []).length
  c.ok(v4 === 2 && !/boxes-v3/.test(svc), `exam 缓存键须升 boxes-v7（D-306 起；实际 ${v4} 处）`)
})

m.test('A2 第二轮实测样张重放：漏检顶题首行仍框出顶题，5 题 ↔ 5 框互不重叠、裸节标题不污染', async (c) => {
  const fixture = JSON.parse(read(FIXTURE))
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm199-a2')
  const { orderRegionsForReading, structureLocalItems } = await import(pathToFileURL(paths[STRUCT]).href + '?t=' + Date.now())
  const { resolveQuestionBoxes, classifyQuestionLine } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const mod = await loadTs(GROUPS, 'groups-a2')

  const raws = fixture.text_regions
  const rawRegions = raws.filter((t) => (t.text || '').trim().length > 0).map((t) => ({ text: t.text, box: t.box, score: t.score ?? 0 }))
  const layout = fixture.blocks.map((b) => ({ type: b.label || 'text', box: b.bbox, text: b.content }))
  const ordered = orderRegionsForReading(rawRegions, layout)
  const rawText = ordered.map((x) => x.text).join('\n')
  const struct = structureLocalItems(rawText, { regions: ordered, withLineMeta: true })
  c.ok(struct.quality.count === 7, `样张应切出 7 个结构项（实际 ${struct.quality.count}）`)
  c.ok(struct.items[0].question_content.startsWith('4x-a<0'), '顶题首项须保留（OCR 漏检首行但其余碎片在）')
  c.ok(!/（二）/.test(struct.items[0].question_content), '裸节标题「（二）」不得并入顶题文字')
  c.ok(classifyQuestionLine(struct.lineMeta.lines[struct.lineMeta.itemLines[0][0]] || '') === 'none',
    '顶题首行无题号（正是需要兜底的真实形状）')

  const page = { w: fixture.width, h: fixture.height }
  const res = resolveQuestionBoxes({ items: struct.items, meta: struct.lineMeta, regions: ordered, layout, page })
  c.ok(res.boxes.length === 7 && res.boxes.every(Boolean), '7 个结构项须全部出框（顶题不能再无框）')
  const b0 = res.boxes[0]
  c.ok(b0.x0 <= 60 && b0.y0 >= 55 && b0.y0 <= 70 && b0.x1 >= 740 && b0.y1 >= 145 && b0.y1 <= 165,
    `顶题框须外扩到版面块覆盖整道题（含漏检首行宽度；实际 ${JSON.stringify(b0)}）`)
  c.ok(JSON.stringify(res.boxes[4]) === JSON.stringify(res.boxes[5])
    && JSON.stringify(res.boxes[4]) === JSON.stringify(res.boxes[6]), '末题题干与 (1)(2) 须同框同坐标')
  const roots = [res.boxes[0], res.boxes[1], res.boxes[2], res.boxes[3], res.boxes[4]]
  let overlapped = false
  for (let i = 0; i < roots.length; i++) {
    for (let j = i + 1; j < roots.length; j++) if (overlap(roots[i], roots[j]) > 0) overlapped = true
  }
  c.ok(!overlapped, '5 道题的框须互不重叠')

  const items = struct.items.map((it, i) => ({ ...it, box: res.boxes[i] || undefined, page_index: 0 }))
  const collapsed = mod.collapseAutoSplitItems(items)
  c.ok(collapsed.length === 5, `自动分题按框归并后应为 5 题（实际 ${collapsed.length}）`)
  const groups = mod.buildDraftBoxGroups(collapsed)
  c.ok(groups.length === 5 && groups.every((g) => g.members.length === 1), '归并后 5 框 ↔ 5 题一一对应')
})

m.test('A3 卷首无题号兜底边界：短噪点/卷头/无数学特征的长文字不出框', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm199-a3')
  const { structureLocalItems } = await import(pathToFileURL(paths[STRUCT]).href + '?t=' + Date.now())
  const { resolveQuestionBoxes } = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const page = { w: 1000, h: 2000 }
  // 纯标题（无选项/无数学符号）→ 不兜底出框
  const headerRegions = [
    { text: '高一数学期末练习卷（2026年秋季学期用）', box: [40, 40, 600, 68], score: 0.95 },
    { text: '1.第一道题的题干内容足够长', box: [40, 100, 600, 128], score: 0.95 },
  ]
  const hStruct = structureLocalItems(headerRegions.map((r) => r.text).join('\n'), { regions: headerRegions, withLineMeta: true })
  const hRes = resolveQuestionBoxes({ items: hStruct.items, meta: hStruct.lineMeta, regions: headerRegions, page })
  c.ok(hRes.boxes[0] === null, '只有标题文字（非题目特征）的卷首项不得编框')
  c.ok(!!hRes.boxes[1], '正常带题号主题仍须出框')
  // 选项行特征 → 兜底出框
  const qRegions = [
    { text: '4x-a<0 有负整数解，则整数 a 的个数为', box: [40, 40, 600, 70], score: 0.95 },
    { text: 'A.4', box: [40, 76, 120, 100], score: 0.95 },
    { text: 'B 3', box: [140, 76, 220, 100], score: 0.95 },
    { text: 'D.1', box: [400, 76, 480, 100], score: 0.95 },
    { text: '5.下一道题题干', box: [40, 160, 600, 190], score: 0.95 },
  ]
  const qStruct = structureLocalItems(qRegions.map((r) => r.text).join('\n'), { regions: qRegions, withLineMeta: true })
  const qRes = resolveQuestionBoxes({ items: qStruct.items, meta: qStruct.lineMeta, regions: qRegions, page })
  c.ok(!!qRes.boxes[0] && qRes.boxes[0].y1 <= 100, '带 ≥2 个选项行的无题号卷首题须兜底出框')
  c.ok(JSON.stringify(qRes.boxes[0]) !== JSON.stringify(qRes.boxes[1]), '兜底框不得与下一题同框')
})

m.test('A4 隐藏 OCR 存储/检索/剥离/按需取回接线', (c) => {
  const types = read(TL_TYPES)
  const svc = code(TL_SVC)
  const ctl = code(TL_CTL)
  c.ok(/ocr_text\?: string/.test(types) && /隐藏 OCR 文本/.test(types), 'QuestionContent 须声明 ocr_text（隐藏检索层）')
  c.ok(/typeof c\.ocr_text === 'string' && c\.ocr_text \? \{ ocr_text: c\.ocr_text \}/.test(svc),
    'buildPayload 须把 ocr_text 随题落库')
  // D-334 修订：关键词检索改走 buildKeywordOrFilter（形近字变体 + 语法安全化），
  //   断言从「裸 ilike 字符串模板」改为「字段清单含 ocr_text 且走统一过滤构造」。
  c.ok(/'content->>ocr_text'/.test(svc) && /buildKeywordOrFilter\(KEYWORD_SEARCH_FIELDS/.test(svc),
    '关键词检索须覆盖隐藏 ocr_text（D-334 改走 search-keyword 统一构造）')
  c.ok(/delete visibleContent\.ocr_text/.test(svc) && /enriched\.content = visibleContent as typeof enriched\.content/.test(svc),
    'withUrls 须剥离 ocr_text（不随列表/详情下发前端）')
  c.ok(/async getHiddenOcrText\(userId: string, id: string\): Promise<string>/.test(svc), '须提供隐藏 OCR 取回服务方法')
  c.ok(/@Get\(':id\/ocr-text'\)/.test(ctl) && /getHiddenOcrText\(userId, id\)/.test(ctl),
    '须提供 GET /api/timeline/:id/ocr-text 按需取回隐藏文字')
})

m.test('B1 前端：自动分题按框入库（裁图作题图、文字只作隐藏字段）+ 隐藏文字卡片/导出/编辑文字入口', (c) => {
  const r = code(RECOG)
  const api = code(API)
  const b = code(BOARD)
  c.ok(/if \(mode === 'auto'\) \{\s*\n\s*const boxGroups = buildDraftBoxGroups\(drafts\)/.test(r),
    'handleSave 须在自动分题模式优先走按框入库')
  c.ok(/const \{ crop \} = await cropAutoGroupOnce\(g\)/.test(r)
    && /await cropBoxHighRes\(\{ image_url: urls\[0\], box: rects\[0\]\.rect, temp: true \}\)/.test(r),
    '按框入库须逐组经 cropAutoGroupOnce（单段/多段分段拼接，全部 temp:true）裁出本题图')
  c.ok(/question_images: \[cropKeys\[gi\], \.\.\.figureKeys\]/.test(r) && /question: '',[\s\S]{0,500}ocr_text: ocrText/.test(r),
    '每题的题面图须是框裁图，question 留空（不展示 OCR 文字），OCR 文字放 ocr_text 隐藏字段')
  c.ok(/figure_mode: 'whole' as const/.test(r), '按框入库须标 figure_mode=whole（整题图出卷）')
  c.ok(/createTimelineBatch\(payloads\)/.test(r) && /已存入收件箱 \$\{payloads\.length\} 题/.test(r),
    '按框入库须批量落库并提示题数')
  c.ok(/!\(mode === 'auto' && autoAllGroups\.length > 0\)/.test(r),
    '自动分题有框时须隐藏 OCR 文字卡片（不展示/不核对文字）')
  c.ok(/textHidden=\{autoAllGroups\.length > 0\}/.test(r), '须把 textHidden 传给 AutoSplitBoard 隐藏「编辑文字」')
  c.ok(/\{!\(mode === 'auto' && autoAllGroups\.length > 0\) \? \([\s\S]{0,420}导出 Word/.test(r),
    '自动分题按框模式底部操作条须隐藏「导出 Word」')
  c.ok(/textHidden = false/.test(b) && /\{!textHidden \? <ActionChip label="编辑文字"/.test(b),
    'AutoSplitBoard 须支持 textHidden 隐藏「编辑文字」入口')
  c.ok(/export async function fetchQuestionOcrText\(id: string\): Promise<string>/.test(api)
    && /\/api\/timeline\/\$\{id\}\/ocr-text/.test(api),
    'api.ts 须提供 fetchQuestionOcrText（按需取回隐藏文字）')
  c.ok(/ocr_text\?: string/.test(api), '前端 TimelineContentPayload 须允许 ocr_text 字段')
})

m.test('B2 详情页「识别」优先给出已存隐藏 OCR 文字，不跑 OCR；取不到才回退', (c) => {
  const d = code(DETAIL)
  c.ok(/fetchQuestionOcrText/.test(d), '详情页须引入 fetchQuestionOcrText')
  const ocrFn = d.slice(d.indexOf('const handleOcrImage = async'), d.indexOf('const applyOcrText'))
  const posStored = ocrFn.indexOf('fetchQuestionOcrText(item.id)')
  const posWarm = ocrFn.indexOf('await warmupQuiet()')
  const posOcr = ocrFn.indexOf('ocrPage(url')
  c.ok(posStored >= 0 && posStored < posWarm && posWarm < posOcr,
    'handleOcrImage 须先取隐藏 OCR 文字（命中即展示 return），未命中再 warmup + 实时 OCR')
  c.ok(/setOcrSegments\(segs\)[\s\S]{0,80}return/.test(ocrFn), '隐藏文字命中须直接 setOcrSegments 并返回（不发起 OCR）')
})

m.test('C1 台账与文档：P-126 / D-285 / 规则 04 / MEMORY / 手册 v2.5 / 说明书 md+html / 报告', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const prop = read(PROPOSAL)
  c.ok(/状态：已实施（D-285/.test(prop) && /关联决策：D-285/.test(prop), 'P-126 须标已实施并关联 D-285')
  const dec = read(DECISION)
  c.ok(/## D-285（2026-12-19）：/.test(dec), 'decision-log 须有 D-285')
  c.ok(/D-285/.test(read(RULE04)), '规则 04 须记录 D-285')
  c.ok(/D-285/.test(read(MEMORY)), 'MEMORY.md 须记录 D-285')
  const srs = read(SRS03)
  c.ok(/版本：v(?:2\.[5-9]|3\.\d+)/.test(srs) && /\| v2\.5 \| 2026-12-19 \|/.test(srs), 'GK-SRS-03 须含 v2.5 变更记录（当前版本 ≥ v2.5，D-286 续升 v2.6）')
  const md = read(MANUAL_MD)
  const html = read(MANUAL_HTML)
  c.ok(/按框.*入库|框内图片.*存为/.test(md), '说明书 md 须说明自动分题按框入库')
  c.ok(/按框.*入库|框内图片.*存为/.test(html), '说明书 html 须同步按框入库说明')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
})

export default m
