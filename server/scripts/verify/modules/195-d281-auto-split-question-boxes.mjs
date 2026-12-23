// 模块 195：D-281 —— 「自动分题」页：拍照后直接分题，框出每道题并编号，点框/序号对本题操作（P-122）
//
// ── 触发（思傅 2026-12-18 拍板）────────────────────────────────────────────────
//   「快速录入保持当前流程及功能不变，新开一个『自动分题』页，与题答分传、快速录入并列，
//     本次调研中的相应功能在这个页面实现，这个页面拍照后直接进行分题；
//     框的粒度为是一道题的框在一起，不是一道题的不框在一起，即一道大题中多道小题的框在一起，
//     各题之间无相互关系，不是一题的不框在一起；手动拖拽纠框放 P2」
//   调研报告：docs/reports/夸克式拍题分题框选-调研与方案-20261218.md
//
// ── 方案要点 ────────────────────────────────────────────────────────────────
//   A 后端：ocr-struct 记录逐题原文行归属（withLineMeta，不改变切题规则）；ocr-item-box 纯函数
//     把题映射回 OCR 行坐标（section/none 不出框；sub 并入上一主题同框；main 独立成框；
//     并入题内 figure/table 图形块；拿不准/无 page/行数不匹配一律不出框），
//     recognize-exam 单图本地结构化路径下发 items[].box（同框成员相同坐标）+ page，缓存键加 boxes-v1。
//   B 前端：api.recognizeAutoSplit（带 page + sourceKey/url）；lib/question-box-groups 纯函数；
//     AutoSplitBoard（照片叠加框 + 序号条 + 单题操作：编辑文字/看大图/裁出题图/移入移出收件箱/删除本题）；
//     recognize 页新增 auto「自动分题」Tab（拍照/选图确认后直接分题），快速录入分支保持原流程不变。
//   C 边界：不做手动拖拽纠框（P2）、不做拍照搜题/不动判定层、不改像素/预设/落库链路；
//     未调整/无框时退回原文字列表，零回归。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M195', 'D-281 自动分题页：拍照直接分题、一题一框+序号、单题操作')

const ROOT = path.resolve(process.cwd(), '..')
const STRUCT = 'server/src/ocr/ocr-struct.ts'
const HIER = 'server/src/ocr/ocr-hierarchy.ts'
const ITEM_BOX = 'server/src/ocr/ocr-item-box.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const OCR_TYPES = 'server/src/ocr/ocr.types.ts'
const GROUPS = 'src/lib/question-box-groups.ts'
const BOARD = 'src/components/auto-split-board.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const API = 'src/services/api.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-122-自动分题页-拍照直接分题与一题一框序号-D281.md'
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

/** 把相互引用的纯 TS 模块（ocr-hierarchy → ocr-struct → ocr-item-box）转到 server 下执行 */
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

m.test('A1 classifyQuestionLine：节标题/小题/主题/无题号 分类口径', async (c) => {
  const one = path.resolve(ROOT, ITEM_BOX)
  c.ok(fs.existsSync(one), `缺少 ${ITEM_BOX}`)
  const nonRel = [...code(ITEM_BOX).matchAll(/from\s+['"]([^'"]+)['"]/g)]
    .map((x) => x[1])
    .filter((x) => !x.startsWith('./'))
  c.ok(nonRel.length === 0, `ocr-item-box 运行期只允许相对依赖（实际外部依赖：${nonRel.join(',')}）`)
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm195-a1')
  const mod = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  c.ok(typeof mod.classifyQuestionLine === 'function' && typeof mod.resolveQuestionBoxes === 'function',
    '缺少 classifyQuestionLine / resolveQuestionBoxes 导出')
  const cls = mod.classifyQuestionLine
  c.ok(cls('一、选择题（每题5分）') === 'section', '一、/二、 属大题节标题（不是独立题目，不出框）')
  c.ok(cls('（一）基础题') === 'section', '（一） 属节标题')
  c.ok(cls('第一部分 听力') === 'section', '第一部分 属节标题')
  c.ok(cls('1. 下列哪个是正确的') === 'main', '裸阿拉伯 1. 属主题（独立成框）')
  c.ok(cls('2、解方程') === 'main', '裸阿拉伯 2、属主题')
  c.ok(cls('（1）求第一问') === 'sub', '（1） 属小题（并入上一主题同框）')
  c.ok(cls('(2) 化简') === 'sub', '(2) 属小题')
  c.ok(cls('① 第一空') === 'sub', '① 属小题')
  c.ok(cls('阅读下面的文字，完成各题') === 'none', '无题号行属 none')
})

m.test('A2 resolveQuestionBoxes：同题（大题+小题）同框、异题不合并、卷头/节标题不框、图形块并入、拿不准不下发', async (c) => {
  const paths = await loadTsGraph([HIER, STRUCT, ITEM_BOX], 'm195-a2')
  const boxMod = await import(pathToFileURL(paths[ITEM_BOX]).href + '?t=' + Date.now())
  const structMod = await import(pathToFileURL(paths[STRUCT]).href + '?t=' + Date.now())
  const { resolveQuestionBoxes } = boxMod
  const { structureLocalItems } = structMod

  // 一页典型练习：卷头 / 节标题 / 主题 / 主题续行 / 主题 / 节标题 / 大题(含 2 小题) / 独立题
  const lines = [
    '高一数学练习卷',            // 0 卷头
    '一、选择题（每题5分）',     // 1 节标题
    '1. 下列哪个是正确的',       // 2 主题（续行在 3）
    'A. 1 B. 2 C. 3 D. 4',      // 3 续行
    '2. 计算 1+1',              // 4 主题
    '三、解答题（共20分）',      // 5 节标题
    '18. 阅读下面的材料，完成各题', // 6 主题（含 8/9 小题）
    '（1）求第一问',             // 7 小题
    '（2）求第二问',             // 8 小题
    '19. 下一道题',              // 9 主题
  ]
  const ys = [40, 100, 160, 194, 260, 330, 420, 480, 520, 600]
  const regions = lines.map((text, i) => ({ text, box: [40, ys[i], 600, ys[i] + 28], score: 0.95 }))
  const rawText = lines.join('\n')
  const page = { w: 1000, h: 2000 }

  const struct = structureLocalItems(rawText, { regions, withLineMeta: true })
  c.ok(Array.isArray(struct.lineMeta?.itemLines) && struct.lineMeta.itemLines.length === struct.items.length,
    'structureLocalItems(withLineMeta) 须返回与 items 等长的 itemLines')
  c.ok(struct.lineMeta.lines.length === regions.length, 'lineMeta.lines 须与 text_regions 同数量（一一对应）')
  const items = struct.items
  c.ok(items.length === 9, `样张应切出 9 题（实际 ${items.length}）`)
  c.ok(items[0].question_content.startsWith('高一数学练习卷'), 'item0 为卷头（无题号）')
  c.ok(items[4].question_content.startsWith('三、解答题'), 'item4 为节标题')
  c.ok(JSON.stringify(struct.lineMeta.itemLines[2]) === '[2,3]' && JSON.stringify(struct.lineMeta.itemLines[6]) === '[7]'
    && JSON.stringify(struct.lineMeta.itemLines[7]) === '[8]',
    'itemLines 须记录每道题的原始行下标（含续行；不受 linkHierarchy 改写影响）')

  const layout = [
    // 属于第 1 题（item2）下方、下一题（item3，line4 y=260）之前的图形块
    { type: 'figure', box: [80, 228, 500, 256], text: '' },
    // 右栏远端图形块：横向不同栏，不得并入 item2
    { type: 'figure', box: [800, 228, 950, 256], text: '' },
  ]
  const res = resolveQuestionBoxes({ items, meta: struct.lineMeta, regions, layout, page })
  c.ok(!!res.page && res.page.w === 1000 && res.page.h === 2000, '合法 page 须透传')
  c.ok(res.boxes.length === items.length, 'boxes 须与 items 等长')
  const B = res.boxes

  // 卷头 / 节标题不出框
  c.ok(B[0] === null && B[1] === null && B[4] === null, '卷头与节标题（不是题）不得出框')

  // item2：1. 含续行 A.1 B.2 与题下图块；右栏远端图块不并入
  c.ok(!!B[2] && B[2].x0 === 40 && B[2].y0 === 160 && B[2].x1 === 600 && B[2].y1 === 256,
    `item2 框须合并续行(194..222)与题下图(228..256)且不含右栏图（实际 ${JSON.stringify(B[2])}）`)

  // item3（2.）独立一框，不与 item2 合并、也不被 item2 覆盖
  c.ok(!!B[3] && B[3].x0 === 40 && B[3].y0 === 260 && B[3].x1 === 600 && B[3].y1 === 288,
    `item3 须独立成框（实际 ${JSON.stringify(B[3])}）`)
  c.ok(JSON.stringify(B[2]) !== JSON.stringify(B[3]), '不同题不得共用同一框')

  // 大题 18（item5）与两道小题（item6/7）同框：union(lines[6..8])
  const expectBig = { x0: 40, y0: 420, x1: 600, y1: 548 }
  for (const idx of [5, 6, 7]) {
    c.ok(JSON.stringify(B[idx]) === JSON.stringify(expectBig),
      `大题与小题须同框同坐标：item${idx} 实际 ${JSON.stringify(B[idx])}`)
  }
  // 独立题 19（item8）与大题不合并
  c.ok(!!B[8] && B[8].x0 === 40 && B[8].y0 === 600 && B[8].x1 === 600 && B[8].y1 === 628
    && JSON.stringify(B[8]) !== JSON.stringify(B[5]), '独立题 19 须独立成框（各题之间无相互关系，不框在一起）')

  // 降级：无 page / 行数不匹配 / 无 lineMeta / 全部无有效框 → 全 null 且不带 page
  const noPage = resolveQuestionBoxes({ items, meta: struct.lineMeta, regions, layout })
  c.ok(noPage.boxes.every((b) => b === null) && !noPage.page, '无 page 不得下发框')
  const badRegions = resolveQuestionBoxes({ items, meta: struct.lineMeta, regions: regions.slice(0, -1), layout, page })
  c.ok(badRegions.boxes.every((b) => b === null) && !badRegions.page, '行与 text_regions 数量不一致须整页降级')
  const noMeta = resolveQuestionBoxes({ items, meta: undefined, regions, layout, page })
  c.ok(noMeta.boxes.every((b) => b === null) && !noMeta.page, '无 lineMeta 不得下发框')
  const unnumbered = structureLocalItems('只有一段没有题号的文字，不属于任何一道题。', {
    regions: [{ text: '只有一段没有题号的文字，不属于任何一道题。', box: [0, 0, 500, 30], score: 0.9 }],
    withLineMeta: true,
  })
  const noQ = resolveQuestionBoxes({
    items: unnumbered.items,
    meta: unnumbered.lineMeta,
    regions: [{ text: '只有一段没有题号的文字，不属于任何一道题。', box: [0, 0, 500, 30], score: 0.9 }],
    page,
  })
  c.ok(noQ.boxes.every((b) => b === null), '无题号内容不得编框（D-020）')
  // 空行/无有效坐标：出框须夹紧在页内且合法
  c.ok(B.every((b) => b === null || (b.x0 >= 0 && b.y0 >= 0 && b.x1 <= page.w && b.y1 <= page.h && b.x1 > b.x0 && b.y1 > b.y0)),
    '所有框须夹紧在页内且非退化')
})

m.test('A3 后端接线：逐题行归属、单图 page、box 回填、缓存 boxes-v1、VLM/多图不产框', (c) => {
  const st = code(STRUCT)
  c.ok(/withLineMeta\?: boolean/.test(st), 'StructureOptions 须支持 withLineMeta')
  c.ok(/lineMeta\?: LocalStructLineMeta/.test(st), 'LocalStructResult 须带可选 lineMeta')
  c.ok(/interface LocalStructLineMeta[\s\S]{0,160}itemLines: number\[\]\[\][\s\S]{0,80}lines: string\[\]/.test(st),
    'LocalStructLineMeta 须含 itemLines/lines')
  c.ok(/const blocks: \{ text: string; lineIdxs: number\[\] \}\[\] = \[\]/.test(st), '切题时须同步记录每题行下标')
  c.ok(/lineIdxs: curLineIdxs/.test(st) && /prev\.lineIdxs = prev\.lineIdxs\.concat\(b\.lineIdxs\)/.test(st),
    '碎片合并时行归属须一并合并')
  c.ok(/opts\.withLineMeta[\s\S]{0,120}lineMeta: \{ itemLines: merged\.map\(\(m\) => m\.lineIdxs\), lines \}/.test(st),
    '须在 withLineMeta 时返回 lineMeta')

  const types = code(OCR_TYPES)
  c.ok(/page\?: \{ w: number; h: number \}/.test(types.slice(types.indexOf('export interface LocalOcrResult'))),
    'LocalOcrResult 须带 page（PPSV3 输入图尺寸）')
  const rawTypes = read(OCR_TYPES)
  const bi = rawTypes.indexOf('box?: { x0')
  const boxComment = bi >= 0 ? rawTypes.slice(Math.max(0, bi - 520), bi + 160) : ''
  c.ok(/D-281/.test(boxComment) && /共用/.test(boxComment), 'RecognizedItem.box 注释须写明 D-281 同题共用框口径')

  const svc = code(OCR_SVC)
  c.ok(/import \{ resolveQuestionBoxes, resolveVlmBoxes \} from '\.\/ocr-item-box'/.test(svc),
    'ocr.service 须接入 resolveQuestionBoxes 与 resolveVlmBoxes')
  c.ok(/const pw = Number\(r\.width\)[\s\S]{0,800}\.\.\.\(page \? \{ page \} : \{\}\)/.test(svc), 'ppsv3ToLocal 须透传 width/height 为 page')
  c.ok(/results\.length === 1 && results\[0\]\.page \? \{ page: results\[0\]\.page \} : \{\}/.test(svc),
    'recognizeLocalByUrls 仅单图才产 page（D-283：多图改产 pages）')
  c.ok(/results\.length > 1 && allHavePage \? \{ pages: results\.map\(\(r\) => r\.page as \{ w: number; h: number \}\) \} : \{\}/.test(svc),
    'D-283：多图且每页尺寸合法时须产 pages（下标 = page_index）')
  c.ok(/layout: results\.flatMap\(\(r, pi\) => r\.layout\.map\(\(b\) => \(\{ \.\.\.b, page_index: pi \}\)\)\)/.test(svc)
    && /text_regions: results\.flatMap\(\(r, pi\) => r\.text_regions\.map\(\(t\) => \(\{ \.\.\.t, page_index: pi \}\)\)\)/.test(svc),
    'D-283：多图须逐图打 page_index（layout 与 text_regions 均打）')
  c.ok(/withLineMeta: !!opts\.withBoxes/.test(svc), '仅 withBoxes 路径记录行归属')
  c.ok(/if \(!opts\.withBoxes\) return base/.test(svc) && /const multi = urls\.length > 1/.test(svc),
    'D-283：localOut/vlmOut 仅在 withBoxes 时产框，并按 multi 分派 pages/page')
  c.ok(/const res = resolveQuestionBoxes\(\{[\s\S]{0,220}meta: struct\.lineMeta,[\s\S]{0,160}regions: loc\.text_regions,[\s\S]{0,100}layout: loc\.layout,[\s\S]{0,100}\.\.\.\(multi \? \{ pages: loc\.pages \} : \{ page: loc\.page \}\)/.test(svc),
    '本地结构化产物须交给 resolveQuestionBoxes（含 layout 图形块与 page/pages）')
  c.ok(/if \(!b\) continue\s*\n\s*struct\.items\[i\]\.box = b/.test(svc), '解析出的框须回填到 items[].box')
  c.ok(/if \(multi\) struct\.items\[i\]\.page_index = res\.boxPages\?\.\[i\] \?\? 0/.test(svc),
    'D-283：多图须回填每题 page_index')
  c.ok(/if \(!res\.pages \|\| !res\.boxes\.some\(Boolean\)\) return base/.test(svc), '没有任一框时不下发 page/pages')
  c.ok(/const vlmOut = \(loc: LocalOcrResult, items: RecognizedItem\[\]\): ItemsOut =>/.test(svc)
    && /const res = resolveVlmBoxes\(\{[\s\S]{0,220}items,[\s\S]{0,160}regions: loc\.text_regions,[\s\S]{0,100}layout: loc\.layout/.test(svc),
    'D-283（R4）：VLM 语义切分路径须调 resolveVlmBoxes 产出近似框')
  c.ok(/return vlmOut\(local, r\.items\)/.test(svc), 'D-283（R4）：VLM 切分结果须经 vlmOut 补近似框')
  const examCalls = (svc.match(/recognizeImages\(urls, EXAM_TASK, \{ withBoxes: true \}\)/g) || []).length
  c.ok(examCalls === 2, 'recognizeExam 与 recognizeExamByUrls 均须开启 withBoxes（实际 ' + examCalls + '）')
  const extraCalls = (svc.match(/refsFor\('exam', (?:imageKeys|urls), \{ extra: 'boxes-v7' \}\)/g) || []).length
  c.ok(extraCalls === 2, 'exam 缓存键须为 boxes-v7（D-283 升 boxes-v2；D-284 因 OCR 行按阅读序重排再升 boxes-v4；D-293 分段框升 boxes-v5；D-294 下发 OCR 文本行 regions 升 boxes-v6；D-306 手写/低置信行不参与出框与分栏检测升 boxes-v7）（实际 ' + extraCalls + '）')
  c.ok(/async recognizeExam\([\s\S]{0,260}page\?: \{ w: number; h: number \}[\s\S]{0,120}pages\?: Array<\{ w: number; h: number \}>/.test(svc),
    'recognizeExam 返回类型须带 page 与 pages')
})

m.test('B1 question-box-groups 纯函数：按相同 box 归组、归一化裁图框、序号', async (c) => {
  c.ok(fs.existsSync(path.join(ROOT, GROUPS)), `缺少 ${GROUPS}`)
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(GROUPS), { compilerOptions: { module: 99, target: 4, isolatedModules: true } }).outputText
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, 'verify-m195-groups.mjs')
  fs.writeFileSync(out, js)
  const mod = await import(pathToFileURL(out).href + '?t=' + Date.now())
  const { buildDraftBoxGroups, boxToCropRect, circledNumber } = mod

  const big = { x0: 40, y0: 420, x1: 600, y1: 548 }
  const items = [
    { box: big }, // 0 大题（与 1、2 同框）
    { box: { ...big } },
    { box: big },
    {}, // 3 无框（卷头/节标题）
    { box: { x0: 40, y0: 600, x1: 600, y1: 628 } }, // 4 独立题
    { box: { x0: 100, y0: 100, x1: 100, y1: 200 } }, // 5 退化框（无效，忽略）
  ]
  const groups = buildDraftBoxGroups(items)
  c.ok(groups.length === 2, `应按相同 box 归为 2 组（实际 ${groups.length}）`)
  c.ok(groups[0].root === 0 && JSON.stringify(groups[0].members) === '[0,1,2]', '同框成员须归为一组（root=首个成员）')
  c.ok(groups[1].root === 4 && JSON.stringify(groups[1].members) === '[4]', '独立题各自成组，无框/退化框不参与')

  const rect = boxToCropRect({ x0: 100, y0: 200, x1: 300, y1: 400 }, { w: 1000, h: 1000 })
  c.ok(rect && Math.abs(rect.x - 0.1) < 1e-9 && Math.abs(rect.y - 0.2) < 1e-9 && Math.abs(rect.w - 0.2) < 1e-9 && Math.abs(rect.h - 0.2) < 1e-9,
    '归一化框须按页尺寸换算为 0~1')
  const clamped = boxToCropRect({ x0: -50, y0: 900, x1: 1200, y1: 1200 }, { w: 1000, h: 1000 })
  c.ok(clamped && clamped.x === 0 && clamped.y === 0.9 && clamped.w === 1 && Math.abs(clamped.h - 0.1) < 1e-9,
    '越界框须先夹紧到页内再归一化')
  c.ok(boxToCropRect(big, undefined) === null && boxToCropRect(big, { w: 0, h: 10 }) === null, '页尺寸无效须返回 null')
  c.ok(circledNumber(1) === '①' && circledNumber(20) === '⑳' && circledNumber(21) === '21', '序号 1→①…20→⑳，超出退回数字')
})

m.test('B2 AutoSplitBoard：照片叠加框 + 序号条 + 单题操作（手动纠框已按 D-282 接入，见 M196）', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, BOARD)), `缺少 ${BOARD}`)
  const b = code(BOARD)
  // D-311：展示盒几何抽到 split-board-shell（useBoardStage 内走 measureImageSize）
  const shell = code('src/components/split-board-shell.tsx')
  c.ok(/measureImageSize\(imageSrc\)/.test(shell) && !/getImageInfo/.test(shell)
    && /useBoardStage\(imageSrc, page\)/.test(b),
    '展示盒尺寸须用 measureImageSize（D-229，不用 getImageInfo；D-311 收口到 useBoardStage）')
  c.ok(!/getImageInfo/.test(b), '不得裸调 getImageInfo')
  c.ok(/onClick=\{\(e\) => \{[\s\S]{0,260}onSelectGroup\(gi\)/.test(b), '分题框须可点击选中（D-282：选中框手势层会先拦补发 click）')
  c.ok(/onTap: \(\) => onSelectGroup\(gi\)/.test(b), '序号条须可点击选中（D-311：序号条走 BoardTabs）')
  c.ok(/circledNumber\(groupNo\(gi\)\)/.test(b), '框与序号条须用同一序号（D-283：全局序号经 groupNumbers）')
  for (const label of ['编辑文字', '看大图', '调整题图', '删除本题']) {
    c.ok(new RegExp(`label="${label}"`).test(b), `操作条缺「${label}」`)
  }
  c.ok(!/label="裁出题图"/.test(b), 'D-294：「裁出题图」已并入「调整题图」，不再保留重复入口')
  c.ok(/activeAllSelected \? '移出收件箱' : '选入收件箱'/.test(b), '收件箱勾选按钮须按状态切换文案')
  c.ok(/点框或下方序号选中题目/.test(b), '须有「点框或序号选中本题」提示')
  c.ok(/含 \$\{active\.members\.length - 1\} 道小题，同框一起操作/.test(b), '同框多小题须明示一起操作')
  c.ok(/点击拍照 \/ 从相册选择/.test(b), '空态须提供拍照/选图入口')
  c.ok(/重拍 \/ 换图/.test(b) && /裁剪原图/.test(b) && /重新分题/.test(b), '须有重拍换图/裁剪原图（D-294 改名）/重新分题入口')
  c.ok(/onAdjustBox\?: \(gi: number, box: BoxRect, segIndex\?: number\) => void/.test(b), 'D-282（P2）：须支持手动纠框回调 onAdjustBox（D-295：带分段下标 segIndex；拖拽细节由 M196 / M208 锁）')
})

m.test('B3 recognize 页接入自动分题 Tab（快速录入流程不变）与 api/恢复/清空', (c) => {
  const r = code(RECOG)
  c.ok(/type Mode = 'paper' \| 'split' \| 'doc' \| 'auto'/.test(r), 'Mode 须新增 auto')
  c.ok(/\{ value: 'auto', label: '自动分题' \}/.test(r), '模式 Tab 须新增「自动分题」（与快速录入/题答分传并列）')
  // 快速录入保持不变：仍走 paper 分支、保留图片直存与识别文字按钮
  c.ok(/mode === 'paper' \? \(/.test(r) && /拍照存题 · 拍下试卷或作业，直接保存题目图片/.test(r), '快速录入分支须保留')
  c.ok(/以图片形式保存/.test(r) && /handleRecognizePaper/.test(r), '快速录入的「以图片形式保存 / 识别文字」流程不变')
  c.ok(/mode === 'auto' \? \(/.test(r) && /<AutoSplitBoard/.test(r), '须渲染 AutoSplitBoard 作为自动分题页')

  c.ok(/import AutoSplitBoard, \{ type AutoGroupAction \} from '@\/components\/auto-split-board'/.test(r), '须接入 AutoSplitBoard')
  c.ok(/import \{[\s\S]{0,260}buildDraftBoxGroups, segmentsCropKey, segmentsToCropRects,[\s\S]{0,200}from '@\/lib\/question-box-groups'/.test(r), '须接入分题框纯函数（D-293：分段框；D-294：按框重划文字 ocrTextForSegments）')
  c.ok(/recognizeAutoSplit/.test(r) && /const runAutoSplit = async \(pathOrPaths\?: string \| string\[\]\)/.test(r), '须有 runAutoSplit（D-283：可传单张/多张）')
  c.ok(/void runAutoSplit\(path\)/.test(r), '选图/编辑确认后须直接自动分题（无需再点识别文字）')
  c.ok(/const handleAutoAction = async \(action: AutoGroupAction, gi: number\)/.test(r), '须有单题操作处理')
  c.ok(/if \(action === 'edit'\)[\s\S]{0,200}revealRecognitionResult\(`#ocr-q-\$\{group\.root\}`\)/.test(r),
    '编辑文字须滚动到本题文字卡片')
  c.ok(/if \(action === 'toggle'\)[\s\S]{0,400}selected: !allSelected/.test(r), '选入/移出收件箱须作用于同框成员')
  c.ok(/if \(action === 'delete'\)[\s\S]{0,400}Taro\.showModal\([\s\S]{0,900}setAutoGroupIdx\(null\)/.test(r),
    '删除本题须确认并清理选中态')
  c.ok(/cropBoxHighRes\(\{ image_url: urls\[0\], box: rects\[0\]\.rect, temp: true \}\)/.test(r), '裁出题图/看大图须复用 crop-box 高分裁图（D-282：temp 临时对象，未保存不留孤儿；D-293：统一经 cropAutoGroupOnce）')
  c.ok(/action === 'preview'[\s\S]{0,160}Taro\.previewImage\(\{ urls: \[crop\.url\], current: crop\.url \}\)/.test(r),
    '看大图须走原生 previewImage（只查看）')
  c.ok(!/action === 'crop'/.test(r) && /const reassigned = ocrTextForSegments\(autoRegions, g\.segments\)/.test(r),
    'D-294：「裁出题图」动作并入「调整题图」，保存时按当前分段框重划隐藏 OCR 文字')
  c.ok(/segmentsToCropRects\(segments, dims\)/.test(r), '裁图框须按页尺寸逐段归一化（D-293）')
  c.ok(/groups=\{autoPage \? autoPageGroups : \[\]\}/.test(r), '无 page 时不显示叠加层（只画当前页分组）')
  c.ok(/autoCardStyle\(idx\)/.test(r) && /autoBoxLabel\(idx\)/.test(r), '自动分题页卡片须与选中框联动（高亮 + 同框序号）')
  c.ok(/autoImage\?: string/.test(read(RECOG)) && /autoPage\?: \{ w: number; h: number \}/.test(read(RECOG)),
    '草稿恢复结构须包含自动分题状态')
  c.ok(/autoPages\?: AutoSplitPage\[\]/.test(read(RECOG)) && /autoActivePage\?: number/.test(read(RECOG)),
    'D-283：草稿恢复结构须含多页列表与当前页（兼容旧单页字段兜底）')
  c.ok(/setAutoPages\(\[\]\)[\s\S]{0,400}autoCropCacheRef\.current\.clear\(\)/.test(r),
    '保存/清空工作区须清掉自动分题状态与裁图缓存')

  const api = code(API)
  c.ok(/export async function recognizeAutoSplit\(fileOrFiles: string \| string\[\], subjectId: string\)/.test(api),
    'api.ts 须新增 recognizeAutoSplit（D-283：支持单张或多张）')
  c.ok(/url: '\/api\/ocr\/recognize-exam'[\s\S]{0,260}data: \{ subject_id: subjectId, image_keys: keys \}/.test(api),
    'recognizeAutoSplit 须走现有 recognize-exam 接口（多图按上传顺序传 image_keys）')
  c.ok(/for \(const f of files\)[\s\S]{0,120}uploadFile\(f\)/.test(api), 'D-283：多图须串行上传（下标 = page_index）')
  c.ok(/rawPages\.length === ups\.length && rawPages\.every\(Boolean\)/.test(api), 'D-283：pages 仅在逐页尺寸齐全时采用')
  c.ok(/const withKeys = pages \? attachSourceImageKeys\(items, keys\)/.test(api), 'D-283：多图来源图 key 须按 page_index 各挂各页')
  c.ok(/const collapsed = collapseAutoSplitItems\(withKeys\)/.test(api),
    'D-284：自动分题结果须按框归并（同一框的题干+小题合并为一个 item、丢无框短噪点）')
  c.ok(/return \{[\s\S]{0,80}items: collapsed,[\s\S]{0,120}page,[\s\S]{0,60}pages,[\s\S]{0,80}sourceKeys: keys,[\s\S]{0,60}sourceUrls: urls,[\s\S]{0,60}sourceKey: ups\[0\]\.key,[\s\S]{0,60}sourceUrl: ups\[0\]\.url,/.test(api),
    'recognizeAutoSplit 须返回 items/page/pages/sourceKeys/sourceUrls（保留 sourceKey/sourceUrl 兼容）')
  c.ok(/export async function recognizePaper\(filePath: string, subjectId: string\)/.test(api), '快速录入使用的 recognizePaper 签名须保持')
})

m.test('C1 台账与文档：P-122 / D-281 / 规则 04 / MEMORY / 手册 / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p), 'P-122 提案须标已实施')
  c.ok(/关联决策：\s*D-281/.test(p), 'P-122 须关联 D-281')
  c.ok(read(DECISION).includes('## D-281'), 'decision-log.md 须有 D-281 条目')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-281'), '规则 04 须记录 D-281')
  c.ok(/自动分题/.test(r4) && /ocr-item-box|分题框/.test(r4), '规则 04 须写明自动分题/分题框口径')
  c.ok(read(MEMORY).includes('D-281'), 'MEMORY.md 须记录 D-281')
  const srs = read(SRS03)
  c.ok(/v2\.1/.test(srs) && /D-281/.test(srs), 'GK-SRS-03 须升版至 v2.1 并记录 D-281')
  c.ok(/自动分题/.test(srs), '手册须说明「自动分题」页')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/自动分题/.test(s), `${label} 须写入「自动分题」页`)
    c.ok(/点框|点序号|点下方序号/.test(s), `${label} 须说明点框/序号对本题操作`)
  }
})

export default m
