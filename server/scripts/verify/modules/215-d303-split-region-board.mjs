// 模块 215：D-303 题答分传改为按题号存储框选区域（看板 / 隐藏文字 / 图形 / 手动加题）（P-143）
//
// ── 触发（思傅 2026-12-22）──────────────────────────────────────────────────
//   「题答分传主要是支持对同一页面、不同页面中题目和答案进行批量输入，可将之前的由文字输入题干的
//     操作流程，调整为自动分题中的存储框选区域的相关流程（按题号存储框选的区域，文字隐藏存储），
//     同时支持用户对框选区域进行调整、增加题目图形、删除框选区域、用户手动增加题目等操作」
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 纯函数真跑：split-regions（create / upsert 按题号合并保留图形 / adjust 夹紧重划 /
//      addSegment 去重与上限 / attachSplitFigure / remove 题目删空整题移除 / rescale /
//      pageIndexes / summarize）
//   A2 看板静态契约：split-region-board（三色框、选中手势层 moveBoxBy/四角/四边 resizeBoxByEdge、
//      手绘层 catchMove + defaultBoxAtPoint、题号条、操作条按钮、图形缩略图预览/× 移除、
//      无文字输入）
//   A3 recognize 接线：SplitRegionBoard 全 props 接线；旧 BoardEntry 裁剪 OCR 面板移除；
//      handleSeqApply 走 storeSeqRowsToRegions +「存入区域」；handleSaveSplit 分段高分裁图
//      （单段 box / 多段 segments，temp:true）与保存口径（题图+图形 / 答案图 / ocr_text /
//      question_label / source_image_key(s) / figure_mode:'whole' / 缺题目框禁用）；
//      runPageOcr / handlePageImgEdited 缩放与重划
//   B1 旧门禁同步：M36 / M53 / M59 / M60 / M61 / M62 / M64 / M72 / M78 / M80 / M86 / M89 /
//      M95 / M101 / M128 / M145 / M197 / M201
//   （D-311 起看板壳 / chip / 页签条迁到 split-board-shell，A2 改断言共享壳 + 传参差异）
//   C1 文档闭环：P-143 六栏 / 台账 D-303 / 报告 / 规则 04 / MEMORY / 日志 / help-content /
//      手册 v3.10 / 说明书 md+html（3.3 与 12.1 速查）

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M215', 'D-303 题答分传按题号存储框选区域（P-143）')

const ROOT = path.resolve(process.cwd(), '..')
const SPLIT_LIB = 'src/lib/split-regions.ts'
const BOX_DRAG = 'src/lib/box-drag.ts'
const HAND_GESTURE = 'src/components/box-gesture.tsx'
const GROUPS = 'src/lib/question-box-groups.ts'
const BOARD = 'src/components/split-region-board.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const API = 'src/services/api.ts'
const HELP = 'src/constants/help-content.ts'
const PROPOSAL = 'docs/design/method/proposals/P-143-题答分传按题号存储框选区域-D303.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-303-题答分传按题号存储框选区域-20261222.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-22.md'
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

const TMP = path.join(ROOT, 'server/scripts/verify/.tmp')
async function loadTs(rel, outName) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts
    .transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } })
    .outputText.replace(/from\s+['"]\.\/([\w-]+)['"]/g, "from './$1.mjs'")
    .replace(/import\s+['"]\.\/([\w-]+)['"]/g, "import './$1.mjs'")
  fs.mkdirSync(TMP, { recursive: true })
  const out = path.join(TMP, outName)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

const BOX = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 })

m.test('A1 纯函数真跑：split-regions 建题 / 按题号合并 / 调框重划 / 去重上限 / 移除 / 缩放 / 汇总', async (c) => {
  await loadTs(GROUPS, 'question-box-groups.mjs')
  const mod = await loadTs(SPLIT_LIB, 'm215-split-regions.mjs')
  const dims = { 0: { w: 1000, h: 1400 }, 1: { w: 800, h: 1000 } }
  const regions = [
    { text: '甲题题干', box: BOX(100, 100, 400, 200), page_index: 0 },
    { text: '乙答案', box: BOX(100, 300, 400, 400), page_index: 0 },
    { text: '第二页文字', box: BOX(50, 60, 300, 160), page_index: 1 },
  ]
  c.eq(mod.MAX_SPLIT_QUESTIONS, 30, '题数上限应为 30')
  c.eq(mod.MAX_SPLIT_SEGMENTS, 9, '每题区域分段上限应为 9')
  c.eq(mod.MAX_SPLIT_FIGURES, 9, '每题图形上限应为 9')
  c.eq(mod.MIN_SPLIT_BOX, 12, '区域最小边应为 12')

  const q1 = mod.createSplitQuestion(1, ' 3 ', [{ box: BOX(100, 90, 400, 260), page_index: 0 }], [], [], regions)
  c.eq(q1.id, 1, 'create 保留 id')
  c.eq(q1.label, '3', 'create 题号去空白')
  c.ok(q1.ocrText.includes('甲题题干'), '题目框内 OCR 文字重划进隐藏文字')
  c.ok(!q1.ocrText.includes('乙答案'), '题目框外的答案文字不应进题目区隐藏文字')

  // upsert：同题号更新题/答区域并保留图形、未给答案框保留原答案框
  const withFig = { ...q1, figures: [{ key: 'k1', url: 'u1', box: BOX(10, 10, 60, 60), page_index: 0 }] }
  const up = mod.upsertSplitRegionSeeds(
    [withFig],
    [{ label: '3', pageIndex: 0, stemBox: BOX(100, 90, 400, 260), answerBox: BOX(100, 290, 400, 410) }],
    () => 99,
    dims,
    regions,
  )
  c.eq(up.updated, 1, '同题号应记为更新')
  c.eq(up.added, 0, '同题号不得新增')
  c.eq(up.list.length, 1, '同题号合并后仍 1 题')
  c.eq(up.list[0].answerSegments.length, 1, '同题号写入答案区域')
  c.eq(up.list[0].figures.length, 1, '同题号更新须保留已加图形')
  c.ok(up.list[0].ocrText.includes('甲题题干') && up.list[0].ocrText.includes('乙答案'), '题目+答案区域文字都重划')
  const up2 = mod.upsertSplitRegionSeeds(up.list, [{ label: '3', pageIndex: 0, stemBox: BOX(100, 90, 400, 260) }], () => 99, dims, regions)
  c.eq(up2.list[0].answerSegments.length, 1, '未提供 answerBox 时保留原答案区域')
  const add = mod.upsertSplitRegionSeeds(up.list, [{ label: '4', pageIndex: 0, stemBox: BOX(500, 500, 700, 700) }], () => 99, dims, regions)
  c.eq(add.added, 1, '新题号应追加一题')
  c.eq(add.list[1].id, 99, '新题 id 由 nextId 生成')
  c.eq(mod.upsertSplitRegionSeeds([], [{ label: 'x', pageIndex: 5, stemBox: BOX(1, 1, 50, 50) }], () => 1, dims, regions).added, 0, '页尺寸缺失应跳过')

  // 上限 30
  const full = Array.from({ length: 30 }, (_, i) => mod.createSplitQuestion(i + 1, String(i + 1), [{ box: BOX(10, 10, 100, 100), page_index: 0 }], [], [], regions))
  const capped = mod.upsertSplitRegionSeeds(full, [{ label: '31', pageIndex: 0, stemBox: BOX(200, 200, 300, 300) }], () => 31, dims, regions)
  c.eq(capped.added, 0, '满 30 题后不再追加')
  c.eq(capped.list.length, 30, '满 30 题后长度不变')

  // adjust：夹紧 + 最小边 + 重划文字 + 图形只改框
  const adjStem = mod.adjustSplitRegion(q1, 'stem', 0, BOX(-50, -50, 450, 200), dims, regions)
  c.ok(adjStem && adjStem.stemSegments[0].box.x0 === 0 && adjStem.stemSegments[0].box.y0 === 0, '题目框越界须夹紧页内')
  c.ok(adjStem.ocrText.includes('甲题题干'), '调框后按新框重划隐藏文字')
  const tiny = mod.adjustSplitRegion(q1, 'stem', 0, BOX(10, 10, 10, 10), dims, regions)
  c.ok(tiny && tiny.stemSegments[0].box.x1 - tiny.stemSegments[0].box.x0 === 12 && tiny.stemSegments[0].box.y1 - tiny.stemSegments[0].box.y0 === 12, '退化框须补到最小边 12')
  const qAns = mod.adjustSplitRegion(q1, 'answer', 0, BOX(100, 300, 400, 400), dims, regions)
  c.ok(qAns === null, '无答案段时答案 adjust 返回 null')
  const qFig = mod.adjustSplitRegion(withFig, 'figure', 0, BOX(500, 500, 700, 700), dims, regions)
  c.ok(qFig && qFig.figures[0].box.x0 === 500 && qFig.stemSegments[0].box.x0 === 100, '图形 adjust 只改图形框、不动题目框')
  c.eq(mod.adjustSplitRegion(withFig, 'figure', 5, BOX(1, 1, 50, 50), dims, regions), null, '图形下标无效返回 null')
  c.eq(mod.adjustSplitRegion(q1, 'stem', 0, BOX(1, 1, 50, 50), {}, regions), null, '页尺寸缺失返回 null')

  // 附加分段：同页重复框跳过；上限 9
  const sameSeg = mod.addSplitRegionSegment(q1, 'stem', { box: BOX(100, 90, 400, 260), page_index: 0 }, dims, regions)
  c.ok(sameSeg === q1, '同页同框重复添加应原样返回')
  const addSeg = mod.addSplitRegionSegment(q1, 'stem', { box: BOX(500, 500, 700, 700), page_index: 1 }, dims, regions)
  c.eq(addSeg.stemSegments.length, 2, '跨页补题目框应追加分段')
  c.eq(mod.splitQuestionPageIndexes(addSeg).join(','), '0,1', '涉及页下标去重升序')
  let many = q1
  for (let i = 0; i < 12; i++) many = mod.addSplitRegionSegment(many, 'answer', { box: BOX(10 + i * 30, 600, 30 + i * 30, 640), page_index: 0 }, dims, regions)
  c.eq(many.answerSegments.length, 9, '答案区域最多 9 段')
  const addAns = mod.addSplitRegionSegment(q1, 'answer', { box: BOX(100, 300, 400, 400), page_index: 0 }, dims, regions)
  c.eq(addAns.answerSegments.length, 1, '可加答案区域（同页/不同页）')
  c.ok(addAns.ocrText.includes('乙答案'), '加答案区域后其文字进隐藏文字')

  // 图形：无 key 拒 / 上限 9
  c.ok(mod.attachSplitFigure(q1, { key: '', url: 'u', box: BOX(1, 1, 40, 40), page_index: 0 }) === q1, '无 key 图形应拒绝')
  const figAdded = mod.attachSplitFigure(q1, { key: 'k2', url: 'u2', box: BOX(1, 1, 40, 40), page_index: 0 })
  c.eq(figAdded.figures.length, 1, 'attachSplitFigure 追加图形')
  let figs9 = q1
  for (let i = 0; i < 11; i++) figs9 = mod.attachSplitFigure(figs9, { key: `k${i}`, url: `u${i}`, box: BOX(1, 1, 40 + i, 40), page_index: 0 })
  c.eq(figs9.figures.length, 9, '每题最多 9 张图形')

  // remove：图形只删该张；答案删空保留题；题目删空整题移除
  const rmFig = mod.removeSplitRegion(figs9, 'figure', 0, regions)
  c.ok(rmFig && rmFig.figures.length === 8, '删图形只移除该张')
  const rmAns = mod.removeSplitRegion(addAns, 'answer', 0, regions)
  c.ok(rmAns && rmAns.answerSegments.length === 0 && rmAns.stemSegments.length === 1, '答案框删空保留本题')
  c.ok(mod.removeSplitRegion(q1, 'stem', 0, regions) === null, '题目区域删空 → 整题移除（null）')
  const twoStem = mod.addSplitRegionSegment(q1, 'stem', { box: BOX(500, 500, 700, 700), page_index: 0 }, dims, regions)
  const rmOne = mod.removeSplitRegion(twoStem, 'stem', 0, regions)
  c.ok(rmOne && rmOne.stemSegments.length === 1, '多段题目框删一段保留本题')
  c.ok(mod.removeSplitRegion(q1, 'figure', 3, regions) === q1, '删除无效下标原样返回')

  // 缩放：只缩放指定页，换算比例并夹紧
  const scaled = mod.rescaleSplitQuestionPage(addSeg, 0, { w: 1000, h: 1400 }, { w: 500, h: 700 })
  c.ok(scaled.stemSegments[0].box.x1 === 200 && scaled.stemSegments[0].box.y1 === 130, '目标页区域按比例缩放')
  c.eq(scaled.stemSegments[1].box.x0, 500, '其它页区域不缩放')
  c.ok(mod.rescaleSplitQuestionPage(addSeg, 0, { w: 0, h: 0 }, { w: 500, h: 700 }) === addSeg, '无效尺寸不缩放')

  // 汇总
  const sum = mod.summarizeSplitQuestions([
    up.list[0],
    { ...q1, stemSegments: [] },
    figs9,
  ])
  c.eq(sum.questions, 3, '汇总题数')
  c.eq(sum.figures, up.list[0].figures.length + figs9.figures.length, '汇总图形总数')
  c.eq(sum.missingStem, 1, '汇总缺题目框题数')
  c.ok(sum.hiddenChars > 0 && sum.stemSegments === 2 && sum.answerSegments === 1, '汇总分段与隐藏字数')
})

m.test('A2 看板：三色区域框 / 拖动与四边手柄 / 手绘默认框 / 操作条与图形缩略图 / 无文字输入', (c) => {
  const b = code(BOARD)
  const raw = read(BOARD)
  c.ok(/export interface SplitRegionBoardProps \{[\s\S]*onSwitchPage: \(i: number\) => void[\s\S]*onAdjustRegion: \(qid: number, kind: SplitRegionKind, index: number, box: BoxRect\) => void[\s\S]*onAddQuestion: \(box: BoxRect\) => void[\s\S]*onAddRegion: \(qid: number, kind: 'stem' \| 'answer', box: BoxRect\) => void[\s\S]*onAddFigure: \(qid: number, box: BoxRect\) => void[\s\S]*onDeleteRegion: \(qid: number, kind: SplitRegionKind, index: number\) => void[\s\S]*onDeleteQuestion: \(qid: number\) => void[\s\S]*onRenameQuestion: \(qid: number\) => void/.test(b),
    '看板须提供完整 props（切页/调整/加题/加区域/加图形/删除/改题号）')
  c.ok(/区域看板（\$\{questions\.length\} 题）/.test(raw), '看板标题须为「区域看板（N 题）」')
  c.ok(raw.includes("from '@/components/split-board-shell'") && /useBoardStage\(imageSrc, curPage\)/.test(b),
    'D-311：展示盒几何 / 卡片 / 页签条须走共享 split-board-shell（useBoardStage(imageSrc, curPage)）')
  c.ok(/const ANSWER_COLOR = '#C2410C'/.test(b) && /const FIGURE_COLOR = '#2563EB'/.test(b), '答案橙 / 图形蓝配色')
  c.ok(/borderStyle: \(kind === 'answer' \|\| kind === 'figure'\) \? 'dashed' : 'solid'/.test(b), '题目实线、答案与图形虚线')
  const hand = code(HAND_GESTURE)
  const dragLib = code(BOX_DRAG)
  c.ok(/circledNumber\(qi \+ 1\)/.test(b) && /renderBox\(q, 'answer', idx, liveBoxFor\(q\.id, 'answer', idx, s\.box\), '答'\)/.test(b), '题目框带题序号、答案框标「答」')
  c.ok(/import \{[\s\S]{0,60}BoxDragLayer,[\s\S]{0,60}useBoxDrag,[\s\S]{0,60}useBoxHandDraw[\s\S]{0,60}\} from '@\/components\/box-gesture'/.test(b),
    'D-305：选框手势（拖动层 / 手柄 / 手绘层）须复用共享模块 box-gesture')
  c.ok(/const drag = useBoxDrag<ActiveRegion>\(\{[\s\S]{0,220}onCommit: \(reg, box\) => onAdjustRegion\(reg\.qid, reg\.kind, reg\.index, box\)/.test(b),
    '拖框 / 拖边 / 拖角须走 useBoxDrag，抬手提交 onAdjustRegion')
  c.ok(/const handDraw = useBoxHandDraw<AddMode>\(\{[\s\S]{0,200}stageId: 'split-region-stage'[\s\S]{0,200}defaultBox: defaultBoxAt[\s\S]{0,200}onCommit: commitAdd/.test(b),
    '手绘层须走 useBoxHandDraw（stageId = split-region-stage，落框走 commitAdd）')
  c.ok(/defaultBoxAtPoint\(at, \{ w: pw, h: ph \}, ratio\.w, ratio\.h, BOX_MIN_PAGE_PX\)/.test(b), '只点一下须在点击处生成默认框')
  c.ok(/const liveBoxFor = \(qid: number, kind: SplitRegionKind, index: number, box: BoxRect\): BoxRect => \{[\s\S]{0,220}d\.target\.qid === qid && d\.target\.kind === kind && d\.target\.index === index \? d\.box : box/.test(b),
    'D-305：拖动中框线须用实时框渲染（liveBoxFor 按 qid/kind/index 匹配，拖时跟手）')
  c.ok(/renderBox\(q, 'stem', idx, liveBoxFor\(q\.id, 'stem', idx, s\.box\), badge\)/.test(b)
    && /renderBox\(q, 'figure', idx, liveBoxFor\(q\.id, 'figure', idx, f\.box\), circledNumber\(qi \+ 1\)\)/.test(b),
    '题目区 / 图形框渲染也须取 liveBoxFor（否则只有透明层在动）')
  c.ok(/<BoxDragLayer[\s\S]{0,200}box=\{liveActiveBox\}[\s\S]{0,420}onDragStart=\{\(mode: BoxDragMode, e: any\) => drag\.startDrag\(activeReg, liveActiveBox, mode, e\)\}/.test(b),
    '选中区域手势层须用共享 BoxDragLayer，并传 liveActiveBox 作实时框')
  c.ok(/drag\.drag\.target\.qid === activeReg\.qid && drag\.drag\.target\.kind === activeReg\.kind/.test(b),
    '选中区域实时框须与当前选中区域对齐（qid/kind/index 全等）')
  c.ok(/catchMove\s*\n\s*onTouchStart=\{handDraw\.onAddStart\}/.test(b), '手绘层须 catchMove 防滚动并接 useBoxHandDraw 起手')
  // 共享模块侧：8 个手柄 + 拖框/拖边/拖角分支
  c.ok(/const BOX_DRAG_CORNERS: BoxDragMode\[\] = \['tl', 'tr', 'bl', 'br'\]/.test(dragLib)
    && /const BOX_DRAG_EDGES: BoxDragMode\[\] = \['t', 'b', 'l', 'r'\]/.test(dragLib)
    && /const BOX_DRAG_HANDLES: BoxDragMode\[\] = \[\.\.\.BOX_DRAG_CORNERS, \.\.\.BOX_DRAG_EDGES\]/.test(dragLib),
    '共享纯函数须提供 8 个手柄（四角 + 四条边）')
  c.ok(/if \(mode === 'move'\) return moveBoxBy\(startBox, ddx, ddy, pageDim\)/.test(dragLib)
    && /return resizeBoxByEdge\(startBox, mode, ddx, ddy, pageDim, minPx\)/.test(dragLib)
    && /return fitAdjustedBox\(raw, pageDim, minPx\)/.test(dragLib),
    '共享 applyBoxDrag：拖框走 moveBoxBy、拖边走 resizeBoxByEdge、拖角走 fitAdjustedBox')
  c.ok(/catchMove\s*\n\s*onTouchStart=\{\(e\) => onDragStart\('move', e\)\}/.test(hand)
    && /onTouchMove=\{onDragMove\}/.test(hand) && /onTouchEnd=\{onDragEnd\}/.test(hand),
    '共享拖动层须 catchMove 防滚动并接 onTouchMove / onTouchEnd / onTouchCancel')
  c.ok(/Taro\.createSelectorQuery\(\)\s*\n\s*\.select\(`#\$\{cfgRef\.current\.stageId\}`\)/.test(hand) && /clientToPage/.test(hand),
    '手绘坐标须按展示盒实测换算（stageId 注入，自动分题 / 题答分传共用）')
  for (const kw of ['改题号', '＋ 补题目框', '＋ 加答案框', '＋ 加图形', '删除所选区域', '删除本题', '＋ 手动加题', '隐藏文字']) {
    c.ok(b.includes(kw), `看板操作条须含「${kw}」`)
  }
  c.ok(/Taro\.previewImage\(\{ urls: \[f\.url\], current: f\.url \}\)/.test(b), '图形缩略图可点开预览')
  c.ok(/onDeleteRegion\(activeQuestion\.id, 'figure', fi\)/.test(b), '图形缩略图可点 × 移除')
  c.ok(/onAddFigure\(activeQid, box\)/.test(b) && /onAddRegion\(activeQid, mode, box\)/.test(b) && /onAddQuestion\(box\)/.test(b), '手绘落框按模式分发到加题/加区域/加图形')
  c.ok(!/<TextInput|components\/input|placeholderText|type="text"/.test(b), '看板不得出现文字输入框（题干文字隐藏）')
  c.ok(!/text-xs/.test(raw), '看板不得含 text-xs（D-302 口径）')
})

m.test('A3 recognize：看板接线 / 旧裁剪 OCR 面板移除 / 存入区域 / 分段高分保存 / 缩放重划', (c) => {
  const r = code(RECOG)
  const raw = read(RECOG)
  c.ok(/import SplitRegionBoard from '@\/components\/split-region-board'/.test(r), 'recognize 须引入 SplitRegionBoard')
  c.ok(/from '@\/lib\/split-regions'/.test(r) && /upsertSplitRegionSeeds/.test(r) && /adjustSplitRegion/.test(r)
    && /addSplitRegionSegment/.test(r) && /attachSplitFigure/.test(r) && /removeSplitRegion/.test(r)
    && /rescaleSplitQuestionPage/.test(r) && /summarizeSplitQuestions/.test(r) && /splitQuestionPageIndexes/.test(r),
    'recognize 须使用 split-regions 全套纯函数')
  // 旧题答分传裁剪/OCR 面板移除
  for (const dead of ['const startCrop', 'runEntryOcr', 'appendSegmentsToEntry', 'handleSeqCropConfirm', 'appendSeqRowsToBoard', 'handleBoardExport', 'boardValidItems', 'setBoard(', 'seqCropping']) {
    c.ok(!r.includes(dead), `旧题答分传实现「${dead}」须已移除`)
  }
  // 看板接线
  c.ok(/<SplitRegionBoard[\s\S]{0,600}pages=\{boardPages\.map[\s\S]{0,600}activePage=\{activePage\}[\s\S]{0,300}busy=\{boardBusy \|\| saving\}[\s\S]{0,300}questions=\{splitQuestions\}[\s\S]{0,300}onSwitchPage=\{switchPage\}[\s\S]{0,300}onAdjustRegion=\{handleSplitAdjustRegion\}[\s\S]{0,300}onAddQuestion=\{handleSplitAddQuestion\}[\s\S]{0,300}onAddRegion=\{handleSplitAddRegion\}[\s\S]{0,300}onAddFigure=\{[\s\S]{0,120}handleSplitAddFigure[\s\S]{0,120}\}[\s\S]{0,300}onDeleteRegion=\{handleSplitDeleteRegion\}[\s\S]{0,300}onDeleteQuestion=\{handleSplitDeleteQuestion\}[\s\S]{0,300}onRenameQuestion=\{handleSplitRenameQuestion\}/.test(r),
    'SplitRegionBoard 须接入全部 props')
  c.ok(/const handleSplitAdjustRegion = \(qid: number, kind: SplitRegionKind, index: number, raw: BoxRect\) =>/.test(r)
    && /const handleSplitAddQuestion = \(raw: BoxRect\) =>/.test(r)
    && /const handleSplitAddRegion = \(qid: number, kind: 'stem' \| 'answer', raw: BoxRect\) =>/.test(r)
    && /const handleSplitAddFigure = async \(qid: number, raw: BoxRect\) =>/.test(r)
    && /const handleSplitDeleteRegion = \(qid: number, kind: SplitRegionKind, index: number\) =>/.test(r)
    && /const handleSplitDeleteQuestion = \(qid: number\) =>/.test(r)
    && /const handleSplitRenameQuestion = \(qid: number\) =>/.test(r),
    '看板各回调处理函数须齐全')
  c.ok(/kind === 'figure'[\s\S]{0,1600}cropBoxHighRes\(\{ image_url: page\.url, box: rect, temp: true \}\)/.test(r)
    && /splitFigureSeqRef\.current\[seqKey\]/.test(r) && /title: '图形重新裁剪失败'/.test(r)
    && /if \(res2\.confirm\) handleSplitAdjustRegion\(qid, 'figure', index, box\)/.test(r),
    '图形调整须重裁 temp 并序号防乱序、失败回退并可重试')
  c.ok(/splitQuestions\.length >= MAX_SPLIT_QUESTIONS/.test(r) && /list\.length >= MAX_SPLIT_SEGMENTS/.test(r) && /q\.figures\.length >= MAX_SPLIT_FIGURES/.test(r), '加题/补框/加图形须校验上限')
  c.ok(/Taro\.showModal\(\{[\s\S]{0,300}editable: true/.test(r) && /placeholderText:\s*'如 3 或 一6；留空 = 不设题号'/.test(r), '改题号须弹可编辑输入（留空 = 不设题号）')
  // 题号提取 → 定位即标注进区域看板（D-303 两步流程 → D-315 定位即标注）
  c.ok(/const storeSeqRowsToRegions = \([\s\S]{0,160}\): \{ added: number; updated: number \} =>[\s\S]{0,2200}upsertSplitRegionSeeds\(\s*splitQuestionsRef\.current/.test(r),
    '题号定位结果须经 storeSeqRowsToRegions 按题号 upsert 进区域看板（D-315 读最新 ref）')
  c.ok(/storeSeqRowsToRegions\(rows, \{ pageId: page\.id, dim: \{ w: pw, h: ph \}, segments: segs \}\)/.test(r),
    'D-315：定位成功即写入区域看板（显式传本次页尺寸/段落，避免首跑 OCR 后 state 未刷新）')
  c.ok(r.includes('已标注 ${storedN} 题到区域看板'), 'D-315：定位提示须说明已标注到区域看板')
  c.ok(!/const handleSeqApply = /.test(r) && !/存入区域（\{seqRows/.test(r), 'D-315：定位即标注后不得再有「待存入」按钮（旧两步流程下线）')
  c.ok(r.includes('已标注：题目区') && !r.includes('（待存入）'), 'D-315：列表状态须为已标注，不得再写待存入')
  c.ok(r.includes("revealRecognitionResult('#split-region-board')") && r.includes('id="split-region-board"'), 'D-315：定位标注后须滚到区域看板让框可见')
  c.ok(/storeSeqRowsToRegions\(nextRows, \{ pageId: task\.pageId/.test(r), 'D-315：补全图形后同样把新框写回区域看板')
  // runPageOcr / 换图后的缩放与重划
  const ocrAt = r.indexOf('const runPageOcr')
  c.ok(ocrAt >= 0 && /rescaleSplitQuestionPage[\s\S]{0,400}recalcSplitQuestionText/.test(r.slice(ocrAt, ocrAt + 5200)), '本页文字识别后须按页尺寸缩放区域并重划隐藏文字')
  const editAt = r.indexOf('const handlePageImgEdited')
  c.ok(editAt >= 0 && /rescaleSplitQuestionPage/.test(r.slice(editAt, editAt + 2600)), '换图后须按新页尺寸缩放区域')
  // 保存
  const saveAt = r.indexOf('const handleSaveSplit = async')
  c.ok(saveAt >= 0, '须有 handleSaveSplit')
  const save = r.slice(saveAt, saveAt + 4200)
  c.ok(/if \(!splitQuestions\.length\)/.test(save) && /const missing = splitQuestions\.filter\(\(q\) => !q\.stemSegments\.length\)\.length/.test(save), '保存前须校验非空与每题有题目区域')
  c.ok(/await guardPolicy\('存入收件箱'\)/.test(save), '保存须走 guardPolicy(存入收件箱)')
  c.ok(/segmentsToCropRects\(segments, dims\)/.test(save), '保存须用 segmentsToCropRects 归一化各段')
  c.ok(/rects\.length === 1\s*\n?\s*\? await cropBoxHighRes\(\{ image_url: pageUrls\[rects\[0\]\.page_index\], box: rects\[0\]\.rect, temp: true \}\)/.test(save)
    && /segments: rects\.map\(\(r\) => \(\{ image_url: pageUrls\[r\.page_index\], box: r\.rect \}\)\)[\s\S]{0,80}temp: true/.test(save),
    '保存须按当前框分段高分裁图（单段 box / 多段 segments，temp:true）')
  c.ok(/question_images: \[\.\.\.stemKeys, \.\.\.figureKeys\]/.test(save) && /answer_images: answerKeys/.test(save), '题目区+图形 → question_images；答案区 → answer_images')
  c.ok(/question: ''/.test(save) && /ocr_text: q\.ocrText/.test(save) && /question_inline_figures: \[\]/.test(save), '题干留空、隐藏 OCR 文字随题保存')
  c.ok(/figure_mode: 'whole' as const/.test(save), 'figure_mode 须为 whole')
  c.ok(/const label = String\(q\.label \|\| ''\)\.trim\(\)/.test(save) && /\.\.\.\(label \? \{ question_label: label \} : \{\}\)/.test(save), '题号须写入 question_label')
  c.ok(/for \(const pi of splitQuestionPageIndexes\(q\)\)[\s\S]{0,220}boardPages\[pi\]\?\.sourceKey[\s\S]{0,900}source_image_key: srcKeys\[0\], source_image_keys: srcKeys/.test(save),
    '来源页母卷 key 须按涉及页去重写入 source_image_key(s)（D-300）')
  c.ok(/await createTimelineBatch\(payloads\)/.test(save) && /nudgeLoginIfAnonymous\(\)/.test(save), '保存须走 createTimelineBatch + 匿名提示')
  // 底部汇总
  c.ok(/const splitSummary = summarizeSplitQuestions\(splitQuestions\)/.test(r), '须有 splitSummary 汇总')
  c.ok(/splitSummary\.missingStem > 0/.test(raw) && /有 \{splitSummary\.missingStem\} 题没有题目区域，请在看板补框或删除本题/.test(raw), '缺题目框须禁用保存并提示')
  c.ok(/存入收件箱（\$\{splitQuestions\.length\}）/.test(raw), '底部保存按钮须显示「存入收件箱（N）」')
  c.ok(/splitSummary\.questions\} 题 · 题框\{splitSummary\.stemSegments\}/.test(raw) && /隐藏字\{splitSummary\.hiddenChars\}/.test(raw), '底部须显示区域/图形/隐藏字汇总')
  // API 类型
  const api = read(API)
  c.ok(/figure_mode\?: 'inline' \| 'whole' \| 'none' \| 'page'/.test(api) && /raw_ocr_text\?: string/.test(api), 'api.ts 须补 figure_mode / raw_ocr_text 类型')
})

m.test('B1 旧门禁同步：题答分传相关断言按 D-303 口径修订', (c) => {
  const modDir = path.join(ROOT, 'server/scripts/verify/modules')
  const names = {
    M36: '36-', M53: '53-', M59: '59-', M60: '60-', M61: '61-', M62: '62-',
    M64: '64-', M72: '72-', M78: '78-', M80: '80-', M86: '86-', M89: '89-',
    M95: '95-', M101: '101-', M128: '128-', M145: '145-', M197: '197-', M201: '201-',
  }
  const texts = {}
  for (const [id, prefix] of Object.entries(names)) {
    const f = fs.readdirSync(modDir).find((x) => x.startsWith(prefix))
    c.ok(!!f, `${id} 模块文件须存在`)
    texts[id] = f ? fs.readFileSync(path.join(modDir, f), 'utf8') : ''
  }
  c.ok(texts.M53.includes('SplitRegionBoard') && texts.M53.includes('handleSplitAdjustRegion') && texts.M53.includes('segmentsToCropRects'), 'M53 须改锁区域看板与分段裁图')
  c.ok(texts.M53.includes('D-303'), 'M53 须标注 D-303')
  c.ok(texts.M59.includes('D-303') && texts.M59.includes('stemSegments') && texts.M59.includes('segments: rects'), 'M59 A4 须锁分段区域裁图拼接')
  c.ok(texts.M62.includes('手动加题') || texts.M62.includes('handleSplitAddQuestion'), 'M62 须锁手动加题/调整/删除新流程')
  c.ok(texts.M64.includes('不许再用 ActionSheet 列页码') && texts.M64.includes('question_label: label'), 'M64 须同步为存入区域口径')
  c.ok(texts.M86.includes('SplitRegionBoard'), 'M86 须改为看板图优先')
  c.ok(texts.M95.includes('ocr_text') && texts.M95.includes('隐藏'), 'M95 须改为隐藏文字随题保存')
  c.ok(texts.M101.includes('setSplitQuestions([])'), 'M101 C5 须同步 setSplitQuestions')
  c.ok(texts.M128.includes('D-303：按题号提取'), 'M128 A4 须同步新题号提取标题')
  c.ok(texts.M145.includes('onConfirmUploaded') && /2/.test(texts.M145), 'M145 B3 须同步 onConfirmUploaded 数 2')
  c.ok(texts.M197.includes('handleSplitAdjustRegion') && texts.M197.includes('handleSplitAddRegion'), 'M197 须锁看板回调')
  c.ok(texts.M201.includes('sourceKey: up'), 'M201 须同步 BoardPage.sourceKey')
  c.ok(texts.M80.includes('WrongqOcrPanel') && texts.M80.includes('D-303'), 'M80 须改锁识别页无文字勾选面板（D-303）')
  c.ok(texts.M60.includes('存入区域'), 'M60 须改锁「存入区域」')
  c.ok(texts.M61.includes('handleSplitDeleteQuestion') || texts.M61.includes('删除本题'), 'M61 须改锁按题删除')
  c.ok(texts.M72.includes('cropBoxHighRes') && texts.M72.includes('D-303'), 'M72 须同步 recognize 高分裁图调用数')
  c.ok(texts.M78.includes('segments'), 'M78 须同步多段 segments 断言')
  c.ok(texts.M89.includes('splitQIdRef') && texts.M89.includes('restoredQs'), 'M89 草稿恢复须锁 splitQIdRef')
  c.ok(texts.M36.includes("ocr_text: q.ocrText") || texts.M36.includes('question: '), 'M36 须同步保存契约')
})

m.test('C1 文档闭环：P-143 六栏 / 台账 D-303 / 报告 / 规则 04 / MEMORY / 日志 / help-content / 手册 v3.10 / 说明书', (c) => {
  const p = read(PROPOSAL)
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-143 须含六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-143 ④ 须写 T/D/X 算子')
  c.ok(p.includes('M215'), 'P-143 须引用 M215')
  c.ok(read(DECISION).includes('## D-303') && read(DECISION).includes('P-143'), 'decision-log 须记 D-303（P-143）')
  const rep = read(REPORT)
  c.ok(rep.includes('D-303') && rep.includes('split-regions') && rep.includes('split-region-board') && rep.includes('cropBoxHighRes'),
    '报告须写明 D-303 实现要点')
  const rule = read(RULE04)
  c.ok(rule.includes('D-303') && rule.includes('split-regions') && rule.includes('split-region-board') && rule.includes('handleSaveSplit'),
    '规则 04 须记 D-303 与 split-regions / split-region-board / handleSaveSplit')
  c.ok(read(MEMORY).includes('D-303'), 'MEMORY 须记 D-303')
  c.ok(read(LOG).includes('D-303'), '当日日志须记 D-303')
  const help = read(HELP)
  const hs = help.slice(help.indexOf("topic: 'split'"), help.indexOf("topic: 'import-doc'"))
  c.ok(hs.includes('区域看板') && hs.includes('标到区域看板') && hs.includes('＋ 手动加题') && hs.includes('识别本页文字'),
    '学习手册 split 主题须改为区域看板流程（D-315：定位后选框直接标到区域看板）')
  c.ok(!/逐题裁剪|勾选需要的段落|加入题干/.test(hs), '学习手册 split 主题不得保留旧逐题裁剪/勾段落入题干文案')
  const srs = read(SRS03)
  c.ok(/v3\.10/.test(srs) && /v3\.11/.test(srs) && srs.includes('D-303') && srs.includes('D-315') && srs.includes('区域看板') && srs.includes('存入收件箱'),
    'GK-SRS-03 须升版 v3.11（D-315）并写明区域看板')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    const st = s.indexOf(label.endsWith('md') ? '### 3.3 方式三：题答分传' : '<h3 id="h14">3.3 方式三：题答分传')
    const en = s.indexOf(label.endsWith('md') ? '### 3.4 方式四' : '<h3 id="h15">3.4 方式四')
    const sec = st >= 0 && en > st ? s.slice(st, en) : ''
    c.ok(sec.includes('按题号定位，选框直接标到区域看板') && sec.includes('区域看板') && sec.includes('＋ 手动加题')
      && sec.includes('＋ 加答案框') && sec.includes('删除所选区域') && sec.includes('改题号'),
      `${label} 3.3 须写区域看板新流程`)
    c.ok(!sec.includes('逐题裁剪') && !sec.includes('加入题目') && !sec.includes('裁剪入题'), `${label} 3.3 不得保留旧逐题裁剪文案`)
    c.ok(s.includes('D-303 题答分传改为按题号存储框选区域'), `${label} 版本头须写 D-303`)
    c.ok(s.includes('D-315'), `${label} 版本头须写 D-315（定位即标注 + 输入框复用 ui/input）`)
    c.ok(s.includes('题号提取「定位」后选框直接标到区域看板'), `${label} 12.1 速查表须更新题答分传行（D-315）`)
  }
})

export default m
