// 模块 207：D-294 自动分题手动补题 + 调框后按当前框重划隐藏文字 + 按钮整理（P-135）
//
// ── 触发（思傅 2026-12-20 实测反馈）────────────────────────────────────────
//   ① 自动分题操作区「裁出题图 / 调整题图」两个按钮几乎重复（保存时本来就按框自动裁），
//      「编辑裁剪」进入的整图编辑器还带「快速录入/自动分题/题答分传」切换条，像退回录入界面；
//   ② 分题数量不对时没有「加题」手段：最近列表第 1 题实际含 16、23 两道题，只分出一个框，
//      用户能拖框改范围但无法新增第 2 题；
//   ③ 用户拖框调整后，隐藏 OCR 文字仍是程序当初的分组结果（应按用户当前框重新划分）。
//   思傅拍板：裁出题图并入「调整题图」；图上手绘新框加题；题干仍留空、只把隐藏文字按当前框重划；
//   「编辑裁剪」改名「裁剪原图」并去掉功能切换条。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 后端：RecognizedTextRegion 类型 + recognize-exam 本地/VLM 两路下发 regions + 缓存 boxes-v6
//   B1 纯函数真跑：ocrTextForSegments（16/23 样板、多段跨页、同 y 按 x、缺失/空框/跨页隔离）
//   B2 前端接线：api regions 解析、recognize 状态/草稿/调框重划/手绘加题/保存重划（题干仍空）
//   B3 看板与编辑器：＋手动加题手绘层、手势层条件、按钮合并、裁剪原图、flowMode 仅快速录入
//   C1 文档闭环：P-135 六栏 / 台账 D-294 / 报告 / 规则 04 / MEMORY / 手册 v3.2 / 说明书

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M207', 'D-294 自动分题手动补题 + 调框按框重划隐藏文字 + 按钮整理（P-135）')

const ROOT = path.resolve(process.cwd(), '..')
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const OCR_TYPES = 'server/src/ocr/ocr.types.ts'
const GROUPS = 'src/lib/question-box-groups.ts'
const API = 'src/services/api.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const BOARD = 'src/components/auto-split-board.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-135-自动分题手动补题与按框重划文字-D294.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-294-自动分题手动补题与按框重划文字-20261221.md'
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

async function loadTs(rel, name) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts
    .transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } })
    .outputText.replace(/from\s+['"]\.\/([\w-]+)['"]/g, "from './$1.mjs'")
    .replace(/import\s+['"]\.\/([\w-]+)['"]/g, "import './$1.mjs'")
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `m207-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 后端：OCR 文本行 regions 下发（本地+VLM）与缓存 boxes-v6', (c) => {
  const types = code(OCR_TYPES)
  c.ok(/export interface RecognizedTextRegion \{[\s\S]{0,200}text: string[\s\S]{0,120}box: \{ x0: number; y0: number; x1: number; y1: number \}[\s\S]{0,80}page_index: number/.test(types),
    'ocr.types 须声明 RecognizedTextRegion（text + 页像素 box + page_index）')
  const svc = code(OCR_SVC)
  const maps = (svc.match(/const regions: RecognizedTextRegion\[\] = loc\.text_regions\.map\(\(r\) => \(\{/g) || []).length
  c.ok(maps >= 2, `本地结构化与 VLM 两条路径都须把 text_regions 映射为 regions（实际 ${maps} 处）`)
  c.ok(/box: \{ x0: r\.box\[0\], y0: r\.box\[1\], x1: r\.box\[2\], y1: r\.box\[3\] \}/.test(svc)
    && /page_index: r\.page_index \?\? 0/.test(svc),
    'regions 映射须把 OcrBox 数组转 {x0,y0,x1,y1} 并带 page_index')
  const returns = (svc.match(/\{ \.\.\.base, regions, pages: res\.pages \} : \{ \.\.\.base, regions, page: res\.pages\[0\] \}/g) || []).length
  c.ok(returns >= 2, `两条路径的返回都须带上 regions（实际 ${returns} 处）`)
  c.ok(/regions\?: RecognizedTextRegion\[\]/.test(svc), 'recognizeImages / recognizeExam 返回类型须声明 regions?')
  const v6 = (svc.match(/refsFor\('exam', (?:imageKeys|urls), \{ extra: 'boxes-v7' \}\)/g) || []).length
  c.ok(v6 === 2 && !/extra: 'boxes-v5'/.test(svc), `exam 缓存键两处须升 boxes-v7（D-294 下发 regions；D-306 手写低置信行不参与出框；实际 ${v6} 处）`)
})

m.test('B1 纯函数真跑 ocrTextForSegments：按当前框重划（16/23、多段跨页、阅读序、边界）', async (c) => {
  const mod = await loadTs(GROUPS, 'groups')
  c.eq(typeof mod.ocrTextForSegments, 'function', 'question-box-groups 须导出 ocrTextForSegments')
  const B = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 })
  // 用户实测样张（16 与 23 上下同栏被并成一框）：区域故意乱序给出，仍须按 y→x 重排
  const regions = [
    { text: '23【问题提出】', box: B(40, 360, 300, 390), page_index: 0 },
    { text: '16、如图，在△ABC 中', box: B(40, 60, 300, 90), page_index: 0 },
    { text: '（1）如图 1，在菱形 ABCD 中', box: B(40, 400, 300, 430), page_index: 0 },
    { text: '若∠EFC=60°，DG=√3', box: B(40, 100, 300, 130), page_index: 0 },
    { text: '图 2', box: B(210, 500, 240, 515), page_index: 0 },
  ]
  const t16 = mod.ocrTextForSegments(regions, [{ box: B(20, 40, 330, 150), page_index: 0 }])
  c.eq(t16, '16、如图，在△ABC 中\n若∠EFC=60°，DG=√3', '只框 16 时须只取 16 的文本行并按 y→x 排序')
  const t23 = mod.ocrTextForSegments(regions, [{ box: B(20, 340, 330, 520), page_index: 0 }])
  c.eq(t23, '23【问题提出】\n（1）如图 1，在菱形 ABCD 中\n图 2',
    '只框 23 时须只取 23 的文本行（含右下图注，y 优先、x 次序）')
  // 同 y 不同 x：先左后右
  const rowRegions = [
    { text: '右', box: B(300, 500, 400, 520), page_index: 0 },
    { text: '左', box: B(100, 500, 200, 520), page_index: 0 },
  ]
  c.eq(mod.ocrTextForSegments(rowRegions, [{ box: B(50, 480, 420, 540), page_index: 0 }]), '左\n右',
    '同一行左右碎片须按 x 升序拼接')
  // 多段跨栏/跨页：各段只取各自页/各自框，段序即数组序
  const segRegions = [
    { text: '左栏 A', box: B(40, 100, 200, 130), page_index: 0 },
    { text: '右栏 B', box: B(700, 100, 900, 130), page_index: 0 },
    { text: '下页 C', box: B(40, 60, 200, 90), page_index: 1 },
    { text: '下页 D', box: B(700, 60, 900, 90), page_index: 1 },
  ]
  const multi = mod.ocrTextForSegments(segRegions, [
    { box: B(20, 80, 400, 200), page_index: 0 },
    { box: B(680, 40, 1000, 200), page_index: 0 },
    { box: B(20, 40, 400, 120), page_index: 1 },
  ])
  c.eq(multi, '左栏 A\n右栏 B\n下页 C', '多段须逐段按各自页取行、按段序拼接，不串栏不串页')
  // 边界：无 regions ⇒ null（保留原文字）；框内无行 ⇒ ''（框挪到空白处文字应为空）
  c.eq(mod.ocrTextForSegments([], [{ box: B(0, 0, 10, 10), page_index: 0 }]), null, '无 regions 数据须返回 null')
  c.eq(mod.ocrTextForSegments(undefined, [{ box: B(0, 0, 10, 10), page_index: 0 }]), null, 'regions 缺省须返回 null')
  c.eq(mod.ocrTextForSegments(regions, [{ box: B(900, 900, 980, 980), page_index: 0 }]), '', '框内无文本行须返回空串')
  c.eq(mod.ocrTextForSegments(regions, [{ box: B(20, 340, 330, 520), page_index: 1 }]), '', '页码范围不匹配不得取别页文字')
  // 中心点落框判定：行的中心在框内即取（哪怕边缘稍出框）
  c.eq(mod.ocrTextForSegments([{ text: '边缘行', box: B(10, 100, 120, 130), page_index: 0 }], [{ box: B(60, 90, 300, 200), page_index: 0 }]),
    '边缘行', '文本行中心落在框内即归本题（容忍行边缘略出框）')
})

m.test('B2 前端接线：regions 透传、调框重划、手绘加题、保存按框重划（题干仍空）', (c) => {
  const api = code(API)
  c.ok(/export interface AutoSplitRegion \{[\s\S]{0,160}text: string[\s\S]{0,160}box: \{ x0: number; y0: number; x1: number; y1: number \}[\s\S]{0,80}page_index: number/.test(api),
    'api.ts 须声明 AutoSplitRegion')
  c.ok(/regions: AutoSplitRegion\[\]/.test(api) && /regions\?: unknown/.test(api), 'AutoSplitResult 须带 regions，请求数据允许 regions?')
  c.ok(/const regions: AutoSplitRegion\[\] = Array\.isArray\(data\?\.regions\)/.test(api)
    && /return \{\s*items: collapsed,\s*regions,/.test(api),
    'recognizeAutoSplit 须归一 regions 并随结果返回')

  const r = code(RECOG)
  c.ok(/import \{[\s\S]{0,300}ocrTextForSegments, fitAdjustedBox,[\s\S]{0,200}from '@\/lib\/question-box-groups'/.test(r),
    'recognize 须引入 ocrTextForSegments / fitAdjustedBox')
  c.ok(/const \[autoRegions, setAutoRegions\] = useState<AutoSplitRegion\[\]>\(\[\]\)/.test(r),
    'recognize 须有 autoRegions 状态')
  c.ok(/autoRegions\?: AutoSplitRegion\[\]/.test(r) && /setAutoRegions\(Array\.isArray\(d\.autoRegions\) \? d\.autoRegions : \[\]\)/.test(r),
    '草稿恢复须带回 autoRegions（旧草稿缺省空数组）')
  c.ok(/setAutoRegions\(Array\.isArray\(result\.regions\) \? result\.regions : \[\]\)/.test(r),
    'runAutoSplit 须保存本次下发的 regions')
  c.ok(/setAutoPages\(\[\]\)\s*\n\s*setAutoActivePage\(0\)\s*\n\s*setAutoRegions\(\[\]\)/.test(r),
    'clearWorkspaceAfterSave 须清掉 autoRegions')
  c.ok(/autoRegions,\s*\n\s*\}\s*\n\s*const timer = setTimeout/.test(r)
    && /autoPages, autoActivePage, autoRegions\]/.test(r),
    '自动保存草稿须带上 autoRegions')

  // 调框：重划文字（同组收进代表题）+ 不重跑识别
  const adjStart = r.indexOf('const handleAutoAdjustBox = (gi: number, box: BoxRect, segIndex = 0) => {')
  const adjEnd = r.indexOf('const handleAutoAddBox = (raw: BoxRect) => {', adjStart)
  const adj = adjStart >= 0 && adjEnd > adjStart ? r.slice(adjStart, adjEnd) : ''
  c.ok(/const reassigned = ocrTextForSegments\(autoRegions, nextSegs\)/.test(adj)
    && /nextDraft\.question_content = i === group\.root \? reassigned : ''/.test(adj),
    'handleAutoAdjustBox 调框后须按新框（D-295：新分段框 nextSegs）重划隐藏文字（同组文字收进代表题）')
  c.ok(/if \(reassigned !== null\)/.test(adj), '无 regions 数据时须保留原文字（null 不清空）')
  c.ok(!/recognizeAutoSplit|runAutoSplit|setAutoPage/.test(adj), '调框重划不得重跑识别/改页尺寸')

  // 手动加题
  const addStart = r.indexOf('const handleAutoAddBox = (raw: BoxRect) => {')
  const addEnd = r.indexOf('const handleAutoEditConfirm = async', addStart)
  const add = addStart >= 0 && addEnd > addStart ? r.slice(addStart, addEnd) : ''
  c.ok(/fitAdjustedBox\(raw, dim, 12\)/.test(add), '手绘新框须按页尺寸夹紧并限制最小边')
  c.ok(/if \(existing\.some\(\(g\) => segmentsCropKey\(g\.segments\) === segmentsCropKey\(segs\)\)\)/.test(add),
    '与已有框完全重合须拒绝')
  c.ok(/const hitOld = existing\.some\(/.test(add) && /请拖四角缩小原框|原框如把新题也框进去了/.test(add),
    '新框与旧框重叠须提示把原框拖角缩小')
  c.ok(/const text = ocrTextForSegments\(autoRegions, segs\) \?\? ''/.test(add)
    && /question_content: text,/.test(add),
    '新题文字须按新框内的 OCR 文本行取')
  c.ok(/box,\s*\n\s*page_index: pi,/.test(add) && /selected: true,/.test(add),
    '新题须带当前页 box 且默认勾选')
  c.ok(/const nextDrafts = \[\.\.\.drafts, newDraft\]/.test(add) && /setDrafts\(nextDrafts\)/.test(add)
    && /const gi = nextGroups\.findIndex\(\(g\) => g\.members\.includes\(nextDrafts\.length - 1\)\)/.test(add)
    && /setAutoGroupIdx\(gi >= 0 \? gi : null\)/.test(add),
    '新题须追加进 drafts 并选中新框组')
  c.ok(/onAddBox=\{handleAutoAddBox\}/.test(r), 'recognize 须把 handleAutoAddBox 传给 AutoSplitBoard')

  // 保存：按当前分段框重划隐藏文字；题干仍留空（思傅决策：只重划隐藏文字）
  const saveStart = r.indexOf('if (mode === \'auto\') {')
  const saveEnd = r.indexOf('const picked = drafts.filter', saveStart)
  const save = saveStart >= 0 && saveEnd > saveStart ? r.slice(saveStart, saveEnd) : ''
  c.ok(/const reassigned = ocrTextForSegments\(autoRegions, g\.segments\)/.test(save)
    && /const ocrText = reassigned !== null/.test(save),
    'handleSave 须按当前分段框重划 ocr_text（regions 缺失才回退成员文字）')
  c.ok(/question: '',/.test(save) && /question_images: \[cropKeys\[gi\], \.\.\.figureKeys\],/.test(save),
    '题干仍留空，题面图仍是按框裁图（D-294 思傅拍板：只重划隐藏文字；D-298 起追加手绘图形 figureKeys）')
  c.ok(/ocr_text: ocrText,/.test(save), '重划后的文字须写入隐藏字段 ocr_text')
})

m.test('B3 看板与编辑器：手动加题手绘层、按钮合并、裁剪原图、flowMode 仅快速录入', (c) => {
  const b = code(BOARD)
  c.ok(/export type AutoGroupAction = 'edit' \| 'toggle' \| 'preview' \| 'delete' \| 'refine'/.test(b),
    'AutoGroupAction 须去掉 crop（裁出题图并入调整题图）')
  c.ok(/label="看大图"/.test(b) && /label="调整题图"/.test(b) && !/label="裁出题图"/.test(b),
    '操作条须保留看大图/调整题图，去掉重复的裁出题图')
  c.ok(/label="裁剪原图"/.test(b) && !/label="编辑裁剪"/.test(b),
    '照片操作区按钮须改名「裁剪原图」（D-294）')
  c.ok(/onAddBox\?: \(box: BoxRect\) => void/.test(b), 'AutoSplitBoard 须新增 onAddBox prop')
  c.ok(/label=\{adding \? '取消加题' : '＋ 手动加题'\}/.test(b), '须有「＋ 手动加题 / 取消加题」按钮')
  c.ok(/const \[adding, setAdding\] = useState\(false\)/.test(b), '须有 adding 状态')
  c.ok(/id="auto-split-stage"/.test(b), '照片展示盒须有 id 供手绘层换算位置')
  // D-305：手绘状态机抽到共享 box-gesture（useBoxHandDraw），clientToPage 在共享模块内
  const shared = code('src/components/box-gesture.tsx')
  c.ok(/const clientToPage = \(clientX: number, clientY: number\)/.test(shared)
    && /stageId: 'auto-split-stage'/.test(b), '手绘框须按展示盒比例换算成页像素（共享 useBoxHandDraw + stageId 接线）')
  c.ok(/catchMove\s*\n?\s*onTouchStart=\{onAddStart\}/.test(b.replace(/catchMove\s+onTouchStart/, 'catchMove\nonTouchStart'))
    && /onTouchMove=\{onAddMove\}/.test(b) && /onTouchEnd=\{onAddEnd\}/.test(b),
    '手绘层须挂 catchMove + touch 三事件（防页面滚动抢手势）')
  c.ok(/addRect \? \(/.test(b) && /borderStyle: 'dashed'/.test(b), '拖动时须绘制虚线实时预览框')
  c.ok(/const draggedOk = !!dragged/.test(shared)
    && /dragged\.x1 - dragged\.x0 >= BOX_MIN_PAGE_PX/.test(shared)
    && /dragged\.y1 - dragged\.y0 >= BOX_MIN_PAGE_PX/.test(shared)
    && /defaultBoxAtPoint\(at, \{ w: pw, h: ph \}, ratio\.w, ratio\.h, BOX_MIN_PAGE_PX\)/.test(b),
    'D-299：没拖动 / 框太小时改为在点击处生成默认选框（共享 useBoxHandDraw 保 draggedOk，看板夹紧调 defaultBoxAtPoint）')
  c.ok(/setAdding\(false\)\s*\n\s*onAddBox\?\.\(final\)/.test(b), '松手后须提交 onAddBox 并退出加题模式')
  c.ok(/active && activeGroup !== null && canAdjust && !adding/.test(b)
    && !/\(active\.segments\?\.length \?\? 1\) <= 1/.test(b),
    '加题手绘时须禁用选中框手势层（避免抢手势）；D-295 起不再按段数禁用')
  c.ok(/在照片上拖动，框住要补充的那道题/.test(b), '加题模式须有操作提示')
  c.ok(/隐藏文字同步按新框重划|按当前框重新划分/.test(b), '看板提示须写明调框后隐藏文字按新框重划')
  c.ok(/存入收件箱时按当前框裁图作为本题题图/.test(b), '看板提示须说明按当前框裁图入库')

  const r = code(RECOG)
  c.ok(/flowMode=\{editor && editor\.slot === 'paper'/.test(r),
    'D-294：flowMode 仅快速录入整图编辑器传（自动分题「裁剪原图」不再带功能切换条）')
  c.ok(/editor\.slot === 'paper' \|\| editor\.slot === 'auto'/.test(r) === false, '不得再给 auto 编辑器传切换条')
})

m.test('C1 文档闭环：P-135 六栏 / 台账 D-294 / 报告 / 规则 04 / MEMORY / 手册 v3.2 / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p) && /关联决策：\s*D-294/.test(p), 'P-135 须标已实施并关联 D-294')
  for (const h of ['① 判据', '② 归因', '③ 证据', '④ 算子', '⑤ falsifier', '⑥ 验收断言']) {
    c.ok(p.includes(h), `P-135 缺少六栏「${h}」`)
  }
  c.ok(read(DECISION).includes('## D-294'), 'decision-log.md 须有 D-294 条目')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/ocrTextForSegments/.test(rep) && /boxes-v6/.test(rep) && /未真机/.test(rep),
    '报告须记录 ocrTextForSegments / boxes-v6 / 未真机边界')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-294') && /ocrTextForSegments/.test(r4) && /手动加题/.test(r4),
    '规则 04 须记录 D-294 手动加题与按框重划文字')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-294') && mem.includes('ocrTextForSegments'), 'MEMORY.md 须记录 D-294')
  const srs = read(SRS03)
  c.ok(/v3\.2/.test(srs) && /D-294/.test(srs) && /手动加题/.test(srs), 'GK-SRS-03 须升版 v3.2 并写手动加题/按框重划')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/手动加题|手绘/.test(s) && /重划|重新划分/.test(s), `${label} 须说明手动加题与按框重划文字`)
  }
})

export default m
