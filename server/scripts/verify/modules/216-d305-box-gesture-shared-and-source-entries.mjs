// 模块 216：D-305 看板手势共享模块 + 来源页并列入口 + 题号输入框框内渲染（P-144）
//
// ── 触发（思傅 2026-12-22）───────────────────────────────────────────────────
//   ① 题答同传来源页「点击拍照/相册」与「从资料库选择文件」应是并列关系、相同样式，
//      不能把资料库做成小按钮塞进拍照虚线框里；
//   ② 题号输入的占位文案与输入文字跑到输入框外；
//   ③ 题答同传拖框时调整线不跟手（自动分题正常），要求按模块化设计抽共享模块复用。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 纯函数真跑：box-drag（applyBoxDrag 移动/拖四边/拖四角/换算/夹紧/无效输入、sameBox、常量）
//   A2 共享模块：box-gesture（BoxHandles / BoxDragLayer / useBoxDrag / useBoxHandDraw 契约）
//   A3 看板接线：自动分题 + 题答同传都复用共享模块，实时框由 drag.box 渲染（split 用 liveBoxFor），
//      不再各自定义 DragMode/CORNERS/HANDLES/measureStage
//   A4 recognize：来源页空态两块并列同款卡片；题号输入去 alwaysEmbed + 块级宽高 + overflow hidden
//   B1 旧门禁同步：M60/M128/M196/M208/M209/M210/M212/M215
//   C1 文档闭环：P-144 六栏 + T/D/X + M216 / 台账 D-305 / 报告 / 规则 04 / MEMORY / 日志 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M216', 'D-305 看板手势共享与来源页输入修复（P-144）')

const ROOT = path.resolve(process.cwd(), '..')
const GROUPS = 'src/lib/question-box-groups.ts'
const BOX_DRAG = 'src/lib/box-drag.ts'
const GESTURE = 'src/components/box-gesture.tsx'
const AUTO_BOARD = 'src/components/auto-split-board.tsx'
const SPLIT_BOARD = 'src/components/split-region-board.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-144-看板手势共享与来源页并列输入修复-D305.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-305-看板手势共享与来源页输入修复-20261222.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-22.md'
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

const eqBox = (c, got, exp, label) => c.eq(JSON.stringify(got), JSON.stringify(exp), label)

m.test('A1 纯函数真跑：applyBoxDrag 换算 / 移动 / 拖四边 / 拖四角 / 夹紧 / 无效输入', async (c) => {
  await loadTs(GROUPS, 'm216-question-box-groups.mjs')
  const mod = await loadTs(BOX_DRAG, 'm216-box-drag.mjs')
  c.ok(typeof mod.applyBoxDrag === 'function', '须导出 applyBoxDrag')
  c.ok(typeof mod.sameBox === 'function', '须导出 sameBox')
  c.eq(mod.BOX_MIN_PAGE_PX, 12, '最小边常量 12')
  c.eq(mod.BOX_DRAG_START_PX, 4, '起手阈值 4px')
  c.eq(JSON.stringify(mod.BOX_DRAG_CORNERS), JSON.stringify(['tl', 'tr', 'bl', 'br']), '四角集合')
  c.eq(JSON.stringify(mod.BOX_DRAG_EDGES), JSON.stringify(['t', 'b', 'l', 'r']), '四边集合')
  c.eq(mod.BOX_DRAG_HANDLES.length, 8, '手柄全集 8 个')

  const page = { w: 1000, h: 1000 }
  const disp = { w: 500, h: 500 } // 1 屏幕 px = 2 页 px
  const base = { x0: 100, y0: 100, x1: 300, y1: 200 }
  eqBox(c, mod.applyBoxDrag(base, 'move', 10, 20, page, disp), { x0: 120, y0: 140, x1: 320, y1: 240 }, '拖框移动按比例换算页像素')
  eqBox(c, mod.applyBoxDrag(base, 'l', -15, 0, page, disp), { x0: 70, y0: 100, x1: 300, y1: 200 }, '拖左边只动 x0')
  eqBox(c, mod.applyBoxDrag(base, 'r', 10, 0, page, disp), { x0: 100, y0: 100, x1: 320, y1: 200 }, '拖右边只动 x1')
  eqBox(c, mod.applyBoxDrag(base, 't', 0, -10, page, disp), { x0: 100, y0: 80, x1: 300, y1: 200 }, '拖上边只动 y0')
  eqBox(c, mod.applyBoxDrag(base, 'b', 0, 5, page, disp), { x0: 100, y0: 100, x1: 300, y1: 210 }, '拖下边只动 y1')
  eqBox(c, mod.applyBoxDrag(base, 'br', 10, 10, page, disp), { x0: 100, y0: 100, x1: 320, y1: 220 }, '拖右下角只动 x1/y1')
  eqBox(c, mod.applyBoxDrag(base, 'tl', -10, -10, page, disp), { x0: 80, y0: 80, x1: 300, y1: 200 }, '拖左上角只动 x0/y0')
  eqBox(c, mod.applyBoxDrag(base, 'move', -999, -999, page, disp), { x0: 0, y0: 0, x1: 200, y1: 100 }, '移动夹紧页内')
  eqBox(c, mod.applyBoxDrag(base, 'l', 999, 0, page, disp), { x0: 288, y0: 100, x1: 300, y1: 200 }, '拖边不越过对边（最小边 12）')
  eqBox(c, mod.applyBoxDrag(base, 'move', 10, 10, { w: 0, h: 0 }, disp), base, '页尺寸无效原样返回')
  eqBox(c, mod.applyBoxDrag(base, 'move', 10, 10, page, { w: 0, h: 0 }), base, '展示盒尺寸无效原样返回')
  c.ok(mod.sameBox(base, { ...base }), 'sameBox 四边相同返回 true')
  c.ok(!mod.sameBox(base, { ...base, x1: 301 }), 'sameBox 任一边不同返回 false')
})

m.test('A2 共享模块：BoxHandles / BoxDragLayer / useBoxDrag / useBoxHandDraw 契约', (c) => {
  const g = code(GESTURE)
  c.ok(/export function BoxHandles\(/.test(g) && /export function BoxDragLayer\(/.test(g), '须导出 BoxHandles / BoxDragLayer')
  c.ok(/export function useBoxDrag<T>\(/.test(g) && /export function useBoxHandDraw<M extends string>\(/.test(g),
    '须导出 useBoxDrag<T> 与 useBoxHandDraw<M>')
  // 手柄外观/热区
  c.ok(/BOX_DRAG_HANDLES\.map\(\(handle\) => \{/.test(g), '手柄按 BOX_DRAG_HANDLES 渲染')
  c.ok(/const reach = isEdge \? 12 : 14/.test(g), '热区外伸 边 12 / 角 14')
  c.ok(/width: isEdgeH \? 36 : isEdgeV \? 24 : 28/.test(g) && /height: isEdgeV \? 36 : isEdgeH \? 24 : 28/.test(g),
    '热区尺寸 横边 36×24 / 竖边 24×36 / 四角 28×28')
  c.ok(/width: isEdgeH \? 32 : 3/.test(g) && /height: isEdgeV \? 32 : 3/.test(g) && /backgroundColor: '#fff'/.test(g),
    '四边视觉 32×3 白细条')
  c.ok(/borderRadius: 4/.test(g) && /borderWidth: 3/.test(g) && /backgroundColor: color/.test(g),
    '四角视觉 18×18 白边 3px + 传入色底')
  c.ok(/pos\.left = '50%'/.test(g) && /pos\.marginLeft = -18/.test(g) && /pos\.top = '50%'/.test(g) && /pos\.marginTop = -18/.test(g),
    '边热区沿边中点居中（-18）')
  c.ok(/onTouchStart=\{\(e\) => onStart\(handle, e\)\}/.test(g), '手柄起手绑定 onStart(handle, e)')
  // 拖动层
  c.ok(/catchMove\s*\n\s*onTouchStart=\{\(e\) => onDragStart\('move', e\)\}/.test(g)
    && /onTouchMove=\{onDragMove\}/.test(g) && /onTouchEnd=\{onDragEnd\}/.test(g) && /onTouchCancel=\{onDragEnd\}/.test(g),
    'BoxDragLayer 须 catchMove 并接 onTouchStart(move)/Move/End/Cancel')
  c.ok(/zIndex = 3/.test(g) && /left: Math\.round\(box\.x0 \* sx\)/.test(g), '拖动层默认 zIndex 3 并按 box 实时定位')
  // 拖动状态机
  c.ok(/useState<\{ target: T; box: BoxRect \} \| null>\(null\)/.test(g), 'useBoxDrag 实时态记录 target + box')
  c.ok(/if \(mode !== 'move'\) e\?\.stopPropagation\?\.\(\)/.test(g), '手柄起手 stopPropagation')
  c.ok(/Math\.hypot\(rawDx, rawDy\) < BOX_DRAG_START_PX/.test(g), '小位移当点击（4px 阈值）')
  c.ok(/const nb = applyBoxDrag\(/.test(g) && /sameBox\(last, nb\)/.test(g), '拖动经 applyBoxDrag 计算并去抖')
  c.ok(/suppressClickRef\.current = true/.test(g) && /cfgRef\.current\.onCommit\(d\.target, final\)/.test(g),
    '抬手才提交 onCommit(target, final) 并抑制补发 click')
  // 手绘状态机
  c.ok(/\.select\(`#\$\{cfgRef\.current\.stageId\}`\)/.test(g) && /resolve\(stageRef\.current\)/.test(g),
    '手绘按注入 stageId 量展示盒，失败退回 stageRef')
  c.ok(/const st = \{ clientX: cx, clientY: cy, start: clientToPage\(cx, cy\) \|\| undefined, fresh: false \}/.test(g)
    && /if \(addStartRef\.current !== st\) return/.test(g),
    '每次起手重测展示盒并校正起点（fresh 标记）')
  c.ok(/const draggedOk = !!dragged/.test(g) && /cfgRef\.current\.defaultBox\(at, m\)/.test(g)
    && /Taro\.showToast\(\{ title: cfgRef\.current\.emptyHint\(m\), icon: 'none' \}\)/.test(g),
    '未拖够/过小落 defaultBox 默认框，落不了弹 emptyHint 提示')
  c.ok(/e\?\.type === 'touchcancel'/.test(g), 'touchcancel 不落框')
  c.ok(/const resetAdd = \(\) => \{/.test(g) && /clearSignatureRef/.test(g) && /\[mode, enabled, stageId\]/.test(g),
    'resetAdd / resetKey 变化清手绘 / 进入模式预量展示盒')
})

m.test('A3 看板接线：两看板复用共享模块 + 实时框由 drag.box 渲染（题答同传 liveBoxFor）', (c) => {
  const auto = code(AUTO_BOARD)
  const split = code(SPLIT_BOARD)
  for (const [label, b] of [['自动分题看板', auto], ['题答同传看板', split]]) {
    c.ok(/from '@\/components\/box-gesture'/.test(b), `${label}须从共享 box-gesture 引入手势`)
    c.ok(/useBoxDrag</.test(b) && /useBoxHandDraw</.test(b), `${label}须使用 useBoxDrag / useBoxHandDraw`)
    c.ok(/<BoxDragLayer/.test(b), `${label}选中层须用共享 BoxDragLayer`)
    c.ok(!/type DragMode =/.test(b) && !/const CORNERS:/.test(b) && !/const HANDLES:/.test(b) && !/const measureStage =/.test(b),
      `${label}不得再各自定义 DragMode / CORNERS / HANDLES / measureStage`)
  }
  c.ok(/import \{[\s\S]{0,80}BoxDragLayer,[\s\S]{0,80}BoxHandles,[\s\S]{0,80}useBoxDrag,[\s\S]{0,80}useBoxHandDraw[\s\S]{0,80}\} from '@\/components\/box-gesture'/.test(auto),
    '自动分题看板须引入 BoxHandles（图形选中手柄）')
  c.ok(/useBoxDrag<\{ gi: number; si: number \}>/.test(auto) && /onAdjustBox\?\.\(target\.gi, box, target\.si\)/.test(auto),
    '自动分题题目拖动提交 onAdjustBox(target.gi, box, target.si)')
  c.ok(/useBoxDrag<\{ gi: number; fi: number \}>/.test(auto) && /onAdjustFigure\?\.\(target\.gi, target\.fi, box\)/.test(auto),
    '自动分题图形拖动提交 onAdjustFigure(target.gi, target.fi, box)')
  c.ok(/const liveBox = drag && drag\.target\.gi === gi && drag\.target\.si === segIdx \? drag\.box : seg\.box/.test(auto)
    && /const liveBox = figDrag && figDrag\.target\.gi === entry\.gi && figDrag\.target\.fi === entry\.fi \? figDrag\.box : f\.box/.test(auto),
    '自动分题题目分段 / 图形框渲染须按 drag.target 匹配实时框')
  c.ok(/<BoxHandles[\s\S]{0,180}color="rgba\(37, 99, 235, 0\.9\)"/.test(auto), '自动分题图形手柄仍为蓝色')

  c.ok(/const drag = useBoxDrag<ActiveRegion>\(\{[\s\S]{0,220}onCommit: \(reg, box\) => onAdjustRegion\(reg\.qid, reg\.kind, reg\.index, box\)/.test(split),
    '题答同传拖动经 useBoxDrag 提交 onAdjustRegion(qid, kind, index, box)')
  c.ok(/const handDraw = useBoxHandDraw<AddMode>\(\{[\s\S]{0,180}stageId: 'split-region-stage'/.test(split),
    '题答同传手绘层走 useBoxHandDraw（stageId split-region-stage）')
  c.ok(/const liveBoxFor = \(qid: number, kind: SplitRegionKind, index: number, box: BoxRect\): BoxRect => \{[\s\S]{0,220}d\.target\.qid === qid && d\.target\.kind === kind && d\.target\.index === index \? d\.box : box/.test(split),
    '题答同传须有 liveBoxFor 按 qid/kind/index 匹配实时框')
  c.ok(/renderBox\(q, 'stem', idx, liveBoxFor\(q\.id, 'stem', idx, s\.box\), badge\)/.test(split)
    && /renderBox\(q, 'answer', idx, liveBoxFor\(q\.id, 'answer', idx, s\.box\), '答'\)/.test(split)
    && /renderBox\(q, 'figure', idx, liveBoxFor\(q\.id, 'figure', idx, f\.box\), circledNumber\(qi \+ 1\)\)/.test(split),
    '题答同传题目区 / 答案区 / 图形框三处渲染都必须取 liveBoxFor（否则拖动时框线不动）')
  c.ok(!/renderBox\(q, 'answer', idx, s\.box, '答'\)/.test(split), '⛔ 答案框不得再画静态 s.box')
  c.ok(/<BoxDragLayer[\s\S]{0,200}box=\{liveActiveBox\}[\s\S]{0,420}onDragStart=\{\(mode: BoxDragMode, e: any\) => drag\.startDrag\(activeReg, liveActiveBox, mode, e\)\}/.test(split),
    '题答同传选中层传 liveActiveBox，拖动起手带当前区域')
  c.ok(/drag\.drag\.target\.qid === activeReg\.qid && drag\.drag\.target\.kind === activeReg\.kind/.test(split),
    'liveActiveBox 须按选中区域 qid/kind/index 匹配')
})

m.test('A4 recognize：来源页入口收口（D-307）+ 题号输入框内渲染', (c) => {
  const r = code(RECOG)
  const raw = read(RECOG)
  // 来源页空态：D-307 统一收口为单一「添加图片」入口（两条路径收进 ActionSheet 菜单）
  const emptyStart = raw.indexOf('{!curPage ? (')
  const emptyEnd = raw.indexOf(') : (', emptyStart)
  c.ok(emptyStart > 0 && emptyEnd > emptyStart, '须能找到来源页空态分支')
  const empty = raw.slice(emptyStart, emptyEnd)
  c.ok((empty.match(/w-full h-36 rounded-xl/g) || []).length === 1, 'D-307：来源页空态收为单一「添加图片」入口卡片')
  c.ok(/onClick=\{\(\) => setAddSourceSheet\(true\)\}/.test(empty), 'D-307：空态卡片点击打开统一添加图片菜单')
  c.ok(/添加图片/.test(empty), 'D-307：来源页入口统一叫「添加图片」')
  c.ok(/<ActionSheet[\s\S]{0,500}拍照 \/ 相册选择[\s\S]{0,400}从资料库选择/.test(raw), 'D-307：添加图片菜单须含拍照/相册 与 资料库两条路径')
  c.ok(!/从资料库选择文件/.test(empty), 'D-307：旧的并列来源卡片须已收口')
  c.ok(!/选择作业图片/.test(empty), '旧文案「选择作业图片」须已替换')

  // 来源页已有图：看大图 → 图片优化；添加图片/资料库 合并为一个「添加图片」
  const srcStart = raw.indexOf('{!curPage ? (')
  const srcEnd = raw.indexOf('D-303：按题号提取 ——', srcStart)
  const src = raw.slice(srcStart, srcEnd)
  c.ok(/图片优化/.test(src) && !/>看大图</.test(src), 'D-307：来源页「看大图」须替换为「图片优化」')
  c.ok(/setPageEditImg\(\{ pageIdx: activePage, url: curPage\.url \}\)/.test(src), 'D-307：图片优化打开来源页全功能编辑器')
  c.ok(!/Taro\.previewImage\(\{ urls: boardPages/.test(raw), 'D-307：来源页不再用 previewImage 看大图')
  c.ok(!/>资料库</.test(src), 'D-307：来源页不再单列「资料库」按钮（并入添加图片菜单）')
  c.ok(!/>从 PDF 取页图</.test(raw) && !/>从资料库选择</.test(raw), 'D-307：题号提取不再重复放来源输入按钮')

  // 题号输入：D-307 走共享 FramedInput
  const cardStart = raw.indexOf('D-303：按题号提取 ——')
  const cardEnd = raw.indexOf('D-303：区域看板', cardStart)
  const card = raw.slice(cardStart, cardEnd)
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"/.test(card), 'D-307：题号输入走共享 FramedInput 且保留容器 id')
  c.ok(!/<FramedInput[\s\S]{0,400}\balwaysEmbed\b/.test(card),
    'D-316：不下发 alwaysEmbed（D-305 真机：同层渲染下占位/文字脱离边框）；改由 FramedInput 内层显式 height/lineHeight 落框内')
  c.ok(read('src/components/ui/framed-input.tsx').includes('height: innerHeight'), 'D-316：内层原生输入须显式高度')
  c.ok(/\{\.\.\.\(seqTopFocus \? \{ focus: true \} : \{\}\)\}/.test(card), '条件 focus 保留（focus={false} 会强制失焦）')
  c.ok(/adjustPosition=\{false\}/.test(card) && /cursorSpacing=\{24\}/.test(card), '键盘避让参数保留')
  c.ok(/value=\{seqInput\}/.test(card) && !/defaultValue\s*=/.test(card), '受控 value 保留且无 defaultValue')
  c.ok(/onFocus=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card)
    && /onBlur=\{\(\) => setSeqTopFocus\(false\)\}/.test(card), '聚焦 reveal / 失焦复位保留')
  c.ok(/placeholder="输入题号/.test(card), '占位文案保留')
  c.ok(/flushSync\(\(\) => setSeqInput\(next\)\)/.test(r), '受控上抛 flushSync 保留')
  c.ok(/当前题号：\{seqInput\}/.test(raw), '回显保留')
  c.ok((raw.match(/<FramedInput\b/g) || []).length === 2, 'D-307：题号提取与序号快选统一用同一个 FramedInput')
})

m.test('B1 旧门禁同步：M60 / M128 / M196 / M208 / M209 / M210 / M212 / M215', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  const m60 = mod('60-seq-input-sheet-and-library-source.mjs')
  c.ok(m60.includes('D-307') && m60.includes('FramedInput') && m60.includes('setAddSourceSheet'),
    'M60 须同步 D-307（共享 FramedInput + 来源页统一添加入口）')
  const m128 = mod('128-p067-word-source-and-caret.mjs')
  c.ok(m128.includes('D-307') && m128.includes('FramedInput') && m128.includes('framed-input.tsx'),
    'M128 A4 须同步 D-307（共享 FramedInput 框内渲染）')
  const m196 = mod('196-d282-auto-box-adjust-and-temp-crop.mjs')
  c.ok(m196.includes('BoxDragLayer') && m196.includes('useBoxDrag<') && m196.includes('D-305'),
    'M196 B3 须改盯共享手势模块与实时框')
  const m208 = mod('208-d295-segment-box-per-segment-adjust.mjs')
  c.ok(m208.includes('useBoxDrag<') && m208.includes('D-305'), 'M208 A1 须同步 useBoxDrag 目标带 si')
  const m209 = mod('209-d296-box-edge-drag-adjust.mjs')
  c.ok(m209.includes('BOX_DRAG_HANDLES') && m209.includes('D-305'), 'M209 A1 须改盯 box-drag / box-gesture 共享契约')
  const m210 = mod('210-d297-box-handle-style-crop-like.mjs')
  c.ok(m210.includes('BoxHandles') && m210.includes('D-305'), 'M210 A1 须改盯共享 BoxHandles 样式')
  const m212 = mod('212-d299-hand-draw-origin-default-box-and-figure-adjust.mjs')
  c.ok(m212.includes('useBoxHandDraw') && m212.includes('D-305'), 'M212 A1/A2 须改盯共享手绘与图形拖动')
  const m215 = mod('215-d303-split-region-board.mjs')
  c.ok(m215.includes('liveBoxFor') && m215.includes('D-305'), 'M215 A2 须断言 liveBoxFor 实时框')
})

m.test('C1 文档闭环：P-144 六栏 / 台账 D-305 / 报告 / 规则 04 / MEMORY / 日志 / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/提案号：\s*P-144/.test(p) && /状态：\s*已实施/.test(p) && /关联决策：\s*D-305/.test(p), 'P-144 须标已实施并关联 D-305')
  c.ok(/关联缺口：/.test(p), 'P-144 须写关联缺口')
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-144 缺少六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-144 ④ 须写 T / D / X 算子')
  c.ok(p.includes('M216'), 'P-144 须引用 M216')
  c.ok(read(DECISION).includes('## D-305') && read(DECISION).includes('P-144'), 'decision-log 须记 D-305')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/未真机/.test(rep) && /box-gesture/.test(rep) && /liveBoxFor/.test(rep) && /alwaysEmbed/.test(rep),
    '报告须写明共享模块 / liveBoxFor / 去 alwaysEmbed 与未真机边界')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-305') && r4.includes('box-gesture') && r4.includes('liveBoxFor') && r4.includes('alwaysEmbed'),
    '规则 04 须记 D-305 与共享模块 / liveBoxFor / alwaysEmbed')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-305') && mem.includes('box-gesture') && mem.includes('liveBoxFor'), 'MEMORY 须记 D-305')
  const log = read(LOG)
  c.ok(log.includes('D-305') && log.includes('liveBoxFor'), '当日日志须记 D-305')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('D-305') && s.includes('点击拍照 / 相册选择') && s.includes('从资料库选择文件'),
      `${label} 须写 D-305 与两块并列入口`)
    c.ok(!s.includes('选择作业图片'), `${label} 不得残留旧文案「选择作业图片」`)
  }
})

export default m
