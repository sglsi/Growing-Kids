// 模块 196：D-282 —— 自动分题 P2 手动拖拽纠框 + R8 临时裁图回收（P-123）
//
// ── 触发（思傅 2026-12-18）──────────────────────────────────────────────────
//   「进行风险处理，然后进行P2实施」；范围选择 P2 ＝ 手动拖拽纠框。
//   R8（调研 §5）：自动分题「看大图 / 裁出题图」调 crop-box 走正式 ingest ⇒ 每次裁图
//   永久占一份引用计数，未保存就留下收不走（ref_count≥1 GC 扫不到）的孤儿对象。
//
// ── 方案要点 ────────────────────────────────────────────────────────────────
//   A 风险 R8：CropBoxDto.temp?: boolean → cropByBox temp=true 走 ingestTemp（tmp/、ref_count=0，
//     24h 未保存由既有孤儿 GC 回收）；缺省仍 ingest 不变。timeline 写路径 promoteTempContent
//     在 create/createBatch（buildPayload）与 update 把 content 内 tmp/ key 转正为常驻资产
//     （images / question_images / answer_images / inline_figures / answer_attachments）。
//     前端 api.cropBoxHighRes 加 temp 参数，自动分题裁图传 temp: true。
//   B P2 纠框：question-box-groups 纯函数 moveBoxBy / fitAdjustedBox；AutoSplitBoard 仅选中框挂
//     手势层（静态 catchMove；框体移动 / 四角手柄改大小；4px 阈值；抬手 onAdjustBox 提交；
//     80ms 抑制补发 click；未选中框纯 onClick 不拦滚动）；recognize handleAutoAdjustBox 写回
//     同组全部成员（同坐标仍同框同序号）、页内校验、重合拒绝、删旧裁图缓存；只改框，不动文字、
//     不重跑识别。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M196', 'D-282 自动分题 P2 手动纠框 + R8 临时裁图回收')

const ROOT = path.resolve(process.cwd(), '..')
const IMG_TYPES = 'server/src/image/image.types.ts'
const IMG_SVC = 'server/src/image/image.service.ts'
const TL_SVC = 'server/src/timeline/timeline.service.ts'
const API = 'src/services/api.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const GROUPS = 'src/lib/question-box-groups.ts'
const BOARD = 'src/components/auto-split-board.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-123-自动分题手动纠框与临时裁图回收-D282.md'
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

async function loadGroups(tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(GROUPS), { compilerOptions: { module: 99, target: 4, isolatedModules: true } }).outputText
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `verify-m196-groups-${tag}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 后端 crop-box：temp=true 走 ingestTemp 临时对象，缺省沿用正式 ingest', (c) => {
  const types = read(IMG_TYPES)
  c.ok(/temp\?: boolean/.test(types), 'CropBoxDto 须新增 temp?: boolean（注释说明未保存回收口径）')
  c.ok(/ref_count=0|ref_count = 0/.test(types), 'temp 注释须写明 ref_count=0 / 回收口径')
  const svc = code(IMG_SVC)
  c.ok(/const ing = dto\.temp === true\s*\?\s*await this\.ingestService\.ingestTemp\(cropBuf, 'image\/png'\)\s*:\s*await this\.ingestService\.ingest\(cropBuf, 'image\/png'\)/.test(svc),
    'cropByBox 须 temp=true → ingestTemp，缺省仍 ingest（已保存链路不变）')
  c.ok(/dto\.temp === true \? ' temp' : ''/.test(svc), 'crop-box 日志须标注 temp 便于排查')
})

m.test('A2 后端 timeline 保存写路径把 content 内 tmp/ key 转正为常驻资产', (c) => {
  const tl = code(TL_SVC)
  c.ok(/private async promoteTempKeys\(/.test(tl), '须有 promoteTempKeys')
  c.ok(/private async promoteTempContent\(/.test(tl), '须有 promoteTempContent')
  c.ok(/await this\.promoteTempContent\(dto\.content \|\| \{\}\)/.test(tl), 'buildPayload（create/createBatch）须先转正 content')
  c.ok(/mergedContent = await this\.promoteTempContent\(mergedContent\)/.test(tl), 'update 合并后须转正 content')
  for (const field of ['images', 'question_images', 'answer_images']) {
    c.ok(new RegExp(`next\\.${field} = await this\\.promoteTempKeys\\(c\\.${field}\\)`).test(tl), `content.${field} 须参与转正`)
  }
  c.ok(/next\.question_inline_figures = figs/.test(tl) && /next\.answer_attachments = arr/.test(tl),
    'question_inline_figures / answer_attachments 的 file_key 也须转正')
  c.ok(/startsWith\('tmp\/'\)/.test(tl), '只对 tmp/ 前缀 key 转正')
  c.ok(/if \(!hasTmp\) return keys/.test(tl), '无 tmp/ 时零额外 IO')
  // 顺序：update 里先转正、再写 payload.content
  const upIdx = tl.indexOf('mergedContent = await this.promoteTempContent(mergedContent)')
  const payIdx = tl.indexOf('if (mergedContent !== undefined) payload.content = mergedContent')
  c.ok(upIdx > 0 && payIdx > upIdx, 'update 须在写入 payload.content 之前完成转正')
})

m.test('A3 前端临时裁图接线：api 参数透传 + 自动分题裁图传 temp: true', (c) => {
  const api = code(API)
  const fn = api.slice(api.indexOf('export async function cropBoxHighRes'))
  c.ok(/temp\?: boolean/.test(fn), 'cropBoxHighRes 参数须含 temp?: boolean')
  c.ok(/data: params/.test(fn.slice(0, 800)), 'temp 随 params 透传给 /api/image/crop-box')
  const r = code(RECOG)
  c.ok(/await cropBoxHighRes\(\{ image_url: urls\[0\], box: rects\[0\]\.rect, temp: true \}\)/.test(r)
    && /cropBoxHighRes\(\{\s*segments: rects\.map\(\(r, i\) => \(\{ image_url: urls\[i\], box: r\.rect \}\)\),\s*temp: true,?\s*\}\)/.test(r),
    '自动分题「看大图 / 裁出题图」须传 temp: true（未保存不留永久孤儿；D-293：单段与多段分段拼接两条路都传）')
  c.ok(/D-282 未保存|D-282（R8）/.test(read(RECOG)), '接线处须写明 D-282（R8）原因')
})

m.test('B1 moveBoxBy：保持宽高、按页像素位移、夹紧页内', async (c) => {
  c.ok(fs.existsSync(path.join(ROOT, GROUPS)), `缺少 ${GROUPS}`)
  const mod = await loadGroups('a')
  const moveBoxBy = mod.moveBoxBy
  c.ok(typeof moveBoxBy === 'function', '须导出 moveBoxBy')
  const page = { w: 1000, h: 1000 }
  const moved = moveBoxBy({ x0: 100, y0: 100, x1: 300, y1: 200 }, 50, -20, page)
  c.ok(JSON.stringify(moved) === JSON.stringify({ x0: 150, y0: 80, x1: 350, y1: 180 }), '普通位移须保持宽高（dx/dy 换算为页像素）')
  const far = moveBoxBy({ x0: 100, y0: 100, x1: 300, y1: 200 }, 9999, 9999, page)
  c.ok(far.x1 === 1000 && far.y1 === 1000 && far.x1 - far.x0 === 200 && far.y1 - far.y0 === 100,
    '右/下越界须夹紧页内且宽高不变')
  const neg = moveBoxBy({ x0: 100, y0: 100, x1: 300, y1: 200 }, -9999, -9999, page)
  c.ok(neg.x0 === 0 && neg.y0 === 0 && neg.x1 === 200 && neg.y1 === 100, '左/上越界须夹紧到 0 且宽高不变')
  const bad = moveBoxBy({ x0: 10, y0: 10, x1: 10, y1: 20 }, 5, 5, page)
  c.ok(bad.x0 === 10 && bad.x1 === 10, '无效框原样返回（不编造框）')
  c.ok(moveBoxBy({ x0: 100, y0: 100, x1: 300, y1: 200 }, 10, 10, { w: 0, h: 0 }).x0 === 100, '页尺寸无效原样返回')
})

m.test('B2 fitAdjustedBox：拖角后夹紧页内、反向纠正、最小边限制、取整', async (c) => {
  const mod = await loadGroups('b')
  const fitAdjustedBox = mod.fitAdjustedBox
  c.ok(typeof fitAdjustedBox === 'function', '须导出 fitAdjustedBox')
  const page = { w: 1000, h: 1000 }
  const clamped = fitAdjustedBox({ x0: -20, y0: -5, x1: 1200, y1: 1500 }, page)
  c.ok(clamped.x0 === 0 && clamped.y0 === 0 && clamped.x1 === 1000 && clamped.y1 === 1000, '越界须夹紧页内')
  const reversed = fitAdjustedBox({ x0: 400, y0: 500, x1: 100, y1: 80 }, page)
  c.ok(reversed.x0 === 100 && reversed.x1 === 400 && reversed.y0 === 80 && reversed.y1 === 500, '反向拖动须自动纠正（x0<x1 / y0<y1）')
  const tiny = fitAdjustedBox({ x0: 10, y0: 10, x1: 12, y1: 12 }, page, 12)
  c.ok(tiny.x1 - tiny.x0 === 12 && tiny.y1 - tiny.y0 === 12, '过小框须扩到最小边（默认 12px）')
  const edge = fitAdjustedBox({ x0: 995, y0: 995, x1: 996, y1: 996 }, page, 12)
  c.ok(edge.x1 === 1000 && edge.x1 - edge.x0 === 12 && edge.y1 === 1000 && edge.y1 - edge.y0 === 12,
    '贴边小框须往页内扩足最小边')
  const frac = fitAdjustedBox({ x0: 10.6, y0: 20.2, x1: 100.4, y1: 200.8 }, page)
  c.ok(Number.isInteger(frac.x0) && Number.isInteger(frac.y0) && Number.isInteger(frac.x1) && Number.isInteger(frac.y1),
    '结果须为整数页像素（与同框坐标比较稳定一致）')
  const bad = fitAdjustedBox({ x0: 10, y0: 10, x1: 100, y1: 100 }, { w: 0, h: 0 })
  c.ok(bad.x0 === 10 && bad.x1 === 100, '页尺寸无效原样返回')
})

m.test('B3 AutoSplitBoard：仅选中框挂手势层（移动 + 四角改大小、抬手提交、未选中纯点击）', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, BOARD)), `缺少 ${BOARD}`)
  const b = code(BOARD)
  c.ok(/onAdjustBox\?: \(gi: number, box: BoxRect, segIndex\?: number\) => void/.test(b), '须有 onAdjustBox 回调（D-295：带分段下标 segIndex）')
  // D-305：拖框 / 手柄 / 手绘抽到共享模块 box-gesture + box-drag，看板只接线
  const shared = code('src/components/box-gesture.tsx')
  const dragLib = code('src/lib/box-drag.ts')
  c.ok(/import \{[\s\S]{0,80}circledNumber,[\s\S]{0,120}defaultBoxAtPoint[\s\S]{0,120}AutoFigure[\s\S]{0,120}BoxRect[\s\S]{0,120}DraftBoxGroup[\s\S]{0,120}\} from '@\/lib\/question-box-groups'/.test(b),
    '须从 question-box-groups 引入 circledNumber / defaultBoxAtPoint / AutoFigure / BoxRect / DraftBoxGroup')
  c.ok(/import \{[\s\S]{0,80}BoxDragLayer,[\s\S]{0,80}BoxHandles,[\s\S]{0,80}useBoxDrag,[\s\S]{0,80}useBoxHandDraw[\s\S]{0,80}\} from '@\/components\/box-gesture'/.test(b),
    'D-305：看板须复用共享手势模块 box-gesture（BoxDragLayer / BoxHandles / useBoxDrag / useBoxHandDraw）')
  c.ok(/import \{ BOX_MIN_PAGE_PX, type BoxDragMode \} from '@\/lib\/box-drag'/.test(b),
    'D-305：看板须复用共享纯函数 box-drag（最小边 / 拖拽模式）')
  c.ok(/const boxDrag = useBoxDrag<\{ gi: number; si: number \}>\(\{[\s\S]{0,260}onCommit: \(target, box\) => onAdjustBox\?\.\(target\.gi, box, target\.si\)/.test(b),
    '题目框拖动须走 useBoxDrag，抬手提交 onAdjustBox(target.gi, box, target.si)')
  c.ok(/const figDragApi = useBoxDrag<\{ gi: number; fi: number \}>\(\{[\s\S]{0,260}onCommit: \(target, box\) => onAdjustFigure\?\.\(target\.gi, target\.fi, box\)/.test(b),
    '图形框拖动须走 useBoxDrag，抬手提交 onAdjustFigure(target.gi, target.fi, box)')
  c.ok(/<BoxDragLayer[\s\S]{0,260}key=\{`handle-layer-\$\{activeGroup\}-\$\{segIdx\}`\}[\s\S]{0,320}box=\{liveBox\}[\s\S]{0,320}color="rgba\(16, 185, 129, 0\.9\)"[\s\S]{0,200}onDragStart=\{\(mode: BoxDragMode, e: any\) => onDragStart\(activeGroup, segIdx, mode, e\)\}/.test(b),
    '选中框手势层须用共享 BoxDragLayer（每段独立，拖动 move / 手柄传模式）')
  c.ok(/<BoxHandles[\s\S]{0,160}color="rgba\(37, 99, 235, 0\.9\)"[\s\S]{0,160}onStart=\{\(mode, e\) => onFigDragStart\(entry\.gi, entry\.fi, mode, e\)\}/.test(b),
    '图形框选中手柄须用共享 BoxHandles（蓝底方块 + 白细条）')
  c.ok(/const handDraw = useBoxHandDraw<'question' \| 'figure'>\(\{[\s\S]{0,200}stageId: 'auto-split-stage'[\s\S]{0,260}defaultBox: \(at, mode\) => defaultAddBoxAt\(at, mode === 'figure'\)[\s\S]{0,200}onCommit: \(box, mode\) => commitAddBox\(box, mode === 'figure'\)/.test(b),
    '手绘加题 / 加图形须走 useBoxHandDraw（stageId = auto-split-stage，落框走 commitAddBox）')
  c.ok(/const drag = boxDrag\.drag/.test(b) && /const figDrag = figDragApi\.drag/.test(b), '看板从两个 useBoxDrag 取实时拖动框')
  c.ok(/if \(!canAdjust \|\| activeGroup !== gi\) return/.test(b) && /if \(activeGroup !== gi\) onSelectGroup\(gi\)/.test(b),
    '未选中 / 不可调时不启动拖动；点图形切到所属题组')
  c.ok(/const liveBox = drag && drag\.target\.gi === gi && drag\.target\.si === segIdx \? drag\.box : seg\.box/.test(b),
    '题目分段渲染须按 drag.target 匹配实时框（拖动中框线跟手）')
  c.ok(/const liveBox = figDrag && figDrag\.target\.gi === entry\.gi && figDrag\.target\.fi === entry\.fi \? figDrag\.box : f\.box/.test(b),
    '图形框渲染须按 figDrag.target 匹配实时框')
  c.ok(/drag && drag\.target\.gi === activeGroup && drag\.target\.si === segIdx \? drag\.box : segBox/.test(b),
    '手势层实时位置须只跟本段（target.gi / target.si 全等）')
  // 共享模块侧：拖动状态机（起手阈值 / 换算 / 抬手提交 / 点击抑制）与手柄触控
  c.ok(/startBox: \{ \.\.\.box \}/.test(shared) && /applyBoxDrag\(/.test(shared), '手势模块起手须复制起始框并走 applyBoxDrag')
  c.ok(/Math\.hypot\(rawDx, rawDy\) < BOX_DRAG_START_PX/.test(shared), '小位移当点击（阈值防误触）')
  c.ok(/const nb = applyBoxDrag\(\s*\n\s*d\.startBox,\s*\n\s*d\.mode,\s*\n\s*rawDx,\s*\n\s*rawDy,/.test(shared), '屏幕位移须交给 applyBoxDrag 换算页像素')
  c.ok(/ddx = screenDx \* \(page\.w \/ display\.w\)/.test(dragLib) && /ddy = screenDy \* \(page\.h \/ display\.h\)/.test(dragLib),
    '共享纯函数：屏幕位移须按展示盒 / 页尺寸换算页像素')
  c.ok(/moveBoxBy\(startBox, ddx, ddy, pageDim\)/.test(dragLib)
    && /resizeBoxByEdge\(startBox, mode, ddx, ddy, pageDim, minPx\)/.test(dragLib)
    && /fitAdjustedBox\(raw, pageDim, minPx\)/.test(dragLib),
    '共享纯函数：移动 / 拖边 / 拖角分别走 moveBoxBy / resizeBoxByEdge / fitAdjustedBox')
  c.ok(/suppressClickRef\.current = true/.test(shared) && /cfgRef\.current\.onCommit\(d\.target, final\)/.test(shared),
    '抬手才提交 onCommit（带目标），并抑制补发 click')
  c.ok(/onTouchStart=\{\(e\) => onDragStart\('move', e\)\}/.test(shared) && /onTouchStart=\{\(e\) => onStart\(handle, e\)\}/.test(shared),
    '共享拖动层 / 手柄各自绑定 onTouchStart')
  c.ok((b.match(/catchMove/g) || []).length === 2, 'D-305：看板内 catchMove 2 处（图形框 + 手绘层；题目手势层在共享 BoxDragLayer 内）')
  c.ok(/拖动框可移位置|拖动框移动/.test(b) && /四角/.test(b), '须有选中后可拖动/四角提示')
  // D-311：展示盒几何抽到 split-board-shell（useBoardStage 内走 measureImageSize）
  c.ok(/measureImageSize\(imageSrc\)/.test(code('src/components/split-board-shell.tsx'))
    && /useBoardStage\(imageSrc, page\)/.test(b) && !/getImageInfo/.test(b),
    '展盒测量仍走 measureImageSize（D-229 不回退；D-311 收口到 useBoardStage）')
})

m.test('B4 recognize 页：handleAutoAdjustBox 写回同组同坐标、页内校验、重合拒绝、清缓存、不重跑识别', (c) => {
  const r = code(RECOG)
  c.ok(/const handleAutoAdjustBox = \(gi: number, box: BoxRect, segIndex = 0\) => \{/.test(r), '须有 handleAutoAdjustBox（D-295：带分段下标 segIndex）')
  const start = r.indexOf('const handleAutoAdjustBox = (gi: number, box: BoxRect, segIndex = 0) => {')
  const end = r.indexOf('const handleAutoAction = async', start)
  c.ok(start > 0 && end > start, 'handleAutoAdjustBox 须位于 handleAutoAction 之前')
  const body = r.slice(start, end)
  c.ok(/const groups = buildDraftBoxGroups\(drafts, autoActivePage\)/.test(body) && /const idxSet = new Set\(group\.members\)/.test(body),
    '须按当前页分组把新框写回同组全部成员')
  c.ok(/Math\.round\(box\.x0\)/.test(body) && /Math\.round\(box\.x1\)/.test(body), '新框须取整（同框坐标字符串一致）')
  c.ok(/next\.x1 > next\.x0 && next\.y1 > next\.y0/.test(body), '须拒绝退化框')
  c.ok(/dim && dim\.w > 0 && dim\.h > 0/.test(body) && /next\.x1 <= dim\.w && next\.y1 <= dim\.h/.test(body), '须校验框在页内（D-294：兼容多页取当前页尺寸）')
  c.ok(/const clash = groups\.some\(\(g, i\) => i !== gi && segmentsCropKey\(g\.segments\) === newKey\)/.test(body) && /完全重合/.test(body),
    '与别组框（分段序列）完全重合须拒绝并提示（不静默吞并两题）')
  c.ok(/autoCropCacheRef\.current\.delete\(/.test(body), '须清掉旧框的裁图缓存（新框重新裁）')
  c.ok(/box: \{ \.\.\.compat \}/.test(body) && /setAutoGroupIdx\(gi\)/.test(body), '须写回成员 box（兼容字段）并保持选中该组')
  c.ok(!/recognizeAutoSplit|runAutoSplit|setAutoPage/.test(body), '纠框不得重跑识别 / 改页尺寸')
  c.ok(/onAdjustBox=\{handleAutoAdjustBox\}/.test(r), '须把 handleAutoAdjustBox 传给 AutoSplitBoard')
  c.ok(/const reassigned = ocrTextForSegments\(autoRegions, nextSegs\)/.test(body)
    && /nextDraft\.question_content = i === group\.root \? reassigned : ''/.test(body),
    'D-294：调框后须按新框（D-295：新分段框 nextSegs）重新划分隐藏 OCR 文字（同组文字收进代表题）')
})

m.test('C1 台账与文档：P-123 / D-282 / 规则 04 / MEMORY / 手册 v2.2 / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p) && /关联决策：\s*D-282/.test(p), 'P-123 须标已实施并关联 D-282')
  c.ok(read(DECISION).includes('## D-282'), 'decision-log.md 须有 D-282 条目')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-282'), '规则 04 须记录 D-282')
  c.ok(/temp|临时/.test(r4) && /纠框|手动/.test(r4), '规则 04 须写明临时裁图与手动纠框口径')
  c.ok(read(MEMORY).includes('D-282'), 'MEMORY.md 须记录 D-282')
  const srs = read(SRS03)
  c.ok(/v2\.2/.test(srs) && /D-282/.test(srs), 'GK-SRS-03 须升版至 v2.2 并记录 D-282')
  c.ok(/拖动框|拖框|手动纠框/.test(srs) && /四角/.test(srs), '手册须说明拖动纠框与四角改范围')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/拖动/.test(s) && /四角/.test(s), `${label} 须说明拖动框 / 拖四角纠框`)
  }
})

export default m
