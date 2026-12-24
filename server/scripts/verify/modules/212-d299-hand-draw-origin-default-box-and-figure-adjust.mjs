// 模块 212：D-299 自动分题手绘起点从按压处开始 + 点击兜底默认框 + 图形框常显题号 / 可拖动调边（P-140）
//
// ── 触发（思傅 2026-12-22 实测）──────────────────────────────────────────────
//   ① 手动加题选框应从手按压屏幕处开始，当前从图片最底部开始；
//   ② 没在屏幕上拖动出区域时，应在点击处默认给出一个选框，避免新用户不会操作；
//   ③ 给题目加图形时，新加的图形框也要能移动、调整大小；
//   ④ 图形左上角「图1 / 图2…」改为该分题的序号以方便区分，蓝色虚线框常显（旧版操作完成后消失）。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 看板手绘：measureStage Promise 形态（每次起手重测）、onAddStart 重测回填 / 校正起点 /
//      重放预览、onAddEnd 的 draggedOk 与 defaultAddBoxAt（defaultBoxAtPoint）、touchcancel 不落框、
//      占位起点、比例常量与提示文案
//   A2 看板图形：AutoFigureItem / figures / onAdjustFigure props、全题按页常显、蓝色虚线、
//      徽标为所属分题序号（无「图N」/ 无 pointerEvents none）、图形框手势层 + 选中手柄、
//      拖动 moveBoxBy / 拖边 resizeBoxByEdge / 拖角 fitAdjustedBox、自动选中新图形、点图形切题、
//      手势计数 catchMove 3 / onTouchStart 5
//   A3 recognize：handleAutoAdjustFigure（fitAdjustedBox 12 / 重框拒绝 / 序号防乱序 / 乐观写回 /
//      cropBoxHighRes temp / 失败回退上次已裁成框与图 / 不重跑识别）、autoBoardFigures 全量传看板、
//      handleAutoRemoveFigure 清两张表、保存仍追加 figureKeys
//   B1 纯函数真跑：defaultBoxAtPoint（居中、靠边夹紧、小页封顶、无效页空框）
//   B2 旧门禁同步：M196 / M207 / M208 / M209 / M210 / M211
//   C1 文档闭环：P-140 六栏 / 台账 D-299 / 报告 / 规则 04 / MEMORY / 手册 v3.7 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M212', 'D-299 自动分题手绘起点默认框与图形框调整（P-140）')

const ROOT = path.resolve(process.cwd(), '..')
const GROUPS = 'src/lib/question-box-groups.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const BOARD = 'src/components/auto-split-board.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-140-自动分题手绘起点默认框与图形框调整-D299.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-299-自动分题手绘起点默认框与图形框调整-20261222.md'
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

async function loadTs(rel, name) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts
    .transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } })
    .outputText.replace(/from\s+['"]\.\/([\w-]+)['"]/g, "from './$1.mjs'")
    .replace(/import\s+['"]\.\/([\w-]+)['"]/g, "import './$1.mjs'")
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `m212-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 看板手绘：每次起手重测展示盒（起点从按压处开始）+ 未拖动 / 过小落点击处默认选框', (c) => {
  // D-305：手绘状态机抽到共享 useBoxHandDraw（自动分题 / 题答同传共用），断言改盯共享模块 + 看板接线
  const b = code(BOARD)
  const shared = code('src/components/box-gesture.tsx')
  c.ok(/const handDraw = useBoxHandDraw<'question' \| 'figure'>\(\{[\s\S]{0,220}stageId: 'auto-split-stage'/.test(b),
    'D-305：看板须用共享 useBoxHandDraw 并传 stageId = auto-split-stage')
  c.ok(/const measureStage = \(\): Promise<\{ left: number; top: number; width: number; height: number \} \| null> =>\s*\n\s*new Promise\(\(resolve\) => \{/.test(shared),
    'D-299：measureStage 须改为 Promise（量到位就 resolve 最新 rect，量不到退回 stageRef）')
  c.ok(/Taro\.createSelectorQuery\(\)\s*\n\s*\.select\(`#\$\{cfgRef\.current\.stageId\}`\)\s*\n\s*\.boundingClientRect\(\)\s*\n\s*\.exec\(\(res: any\) => \{/.test(shared),
    'measureStage 须按注入的 stageId 量 boundingClientRect（自动分题 / 题答同传共用）')
  c.ok(/resolve\(stageRef\.current\)/.test(shared), '量不到时须退回 stageRef（不阻塞起手）')
  c.ok(/const st = \{ clientX: cx, clientY: cy, start: clientToPage\(cx, cy\) \|\| undefined, fresh: false \}/.test(shared),
    'onAddStart 须先用现有量测占位并标记 fresh=false（拖动立刻有反应）')
  c.ok(/void measureStage\(\)\.then\(\(\) => \{[\s\S]{0,160}if \(addStartRef\.current !== st\) return[\s\S]{0,120}st\.fresh = true[\s\S]{0,120}st\.start = at[\s\S]{0,160}applyAddPreview\(st, mv\.clientX, mv\.clientY\)/.test(shared),
    '每次起手须重测展示盒位置并校正起点、按最后触点重放预览（修从图片最底部开始）')
  c.ok(/const defaultAddBoxAt = \(at: \{ x: number; y: number \}, figMode: boolean\): BoxRect \| null => \{[\s\S]{0,200}const ratio = figMode \? FIGURE_BOX_RATIO : QUESTION_BOX_RATIO[\s\S]{0,120}defaultBoxAtPoint\(at, \{ w: pw, h: ph \}, ratio\.w, ratio\.h, BOX_MIN_PAGE_PX\)/.test(b),
    '须有 defaultAddBoxAt：按题目 / 图形两套比例调用 defaultBoxAtPoint')
  c.ok(/const QUESTION_BOX_RATIO = \{ w: 0\.56, h: 0\.14 \}/.test(b) && /const FIGURE_BOX_RATIO = \{ w: 0\.34, h: 0\.22 \}/.test(b),
    '题目默认框 56%×14%、图形默认框 34%×22%')
  c.ok(/import \{[^}]*defaultBoxAtPoint[^}]*\} from '@\/lib\/question-box-groups'/.test(read(BOARD)),
    '看板须从 question-box-groups 引入 defaultBoxAtPoint')
  c.ok(/const draggedOk = !!dragged\s*\n\s*&& dragged\.x1 - dragged\.x0 >= BOX_MIN_PAGE_PX\s*\n\s*&& dragged\.y1 - dragged\.y0 >= BOX_MIN_PAGE_PX/.test(shared),
    'onAddEnd 须用 draggedOk（拖动框够大才算拖出框）')
  c.ok(/if \(draggedOk && dragged\) \{\s*\n\s*cfgRef\.current\.onCommit\(dragged, m\)/.test(shared),
    '拖出有效框须直接提交（加题 / 加图形按 mode 分发到 commitAddBox）')
  c.ok(/const placeAtTouch = \(at: \{ x: number; y: number \} \| null\) => \{[\s\S]{0,120}const box = at \? cfgRef\.current\.defaultBox\(at, m\) : null[\s\S]{0,140}if \(!box\) \{[\s\S]{0,320}cfgRef\.current\.onCommit\(box, m\)/.test(shared),
    '未拖出有效框须在点击处落默认选框（mode 区分加题 / 加图形）')
  c.ok(/if \(!m \|\| !cfgRef\.current\.enabled \|\| e\?\.type === 'touchcancel' \|\| !st\) return/.test(shared), 'touchcancel 不落框')
  c.ok(/if \(st\.fresh && st\.start\) \{[\s\S]{0,80}placeAtTouch\(st\.start\)[\s\S]{0,80}return/.test(shared)
    && /void measureStage\(\)\.then\(\(\) => \{[\s\S]{0,140}if \(addStartRef\.current !== null\) return[\s\S]{0,160}placeAtTouch\(clientToPage\(st\.clientX, st\.clientY\) \|\| st\.start \|\| null\)/.test(shared),
    '量测已回来直接按起点落框；还没回来（快速点一下）等重测回来再按点击处落默认框')
  c.ok(/mode === 'figure' \? '请先在照片上点一下或拖出图形范围' : '请先在照片上点一下或拖出题目范围'/.test(b),
    '页尺寸未就绪时仍保留点击提示（题目 / 图形两套文案）')
  c.ok(/从按压处开始/.test(b) && /直接点一下会在点击处生成默认选框/.test(b),
    '提示文案须说明「从按压处开始」与「直接点一下会在点击处生成默认选框」')
})

m.test('A2 看板图形：全题蓝框常显 + 所属分题序号徽标 + 图形框可拖动 / 拖四角四边调大小', (c) => {
  const b = code(BOARD)
  c.ok(/export interface AutoFigureItem \{\s*\n\s*gi: number\s*\n\s*fi: number\s*\n\s*figure: AutoFigure\s*\n\}/.test(b),
    '须导出 AutoFigureItem（gi 所属题组 + fi 图形下标 + figure）')
  c.ok(/figures\?: AutoFigureItem\[\]/.test(b)
    && /onAdjustFigure\?: \(gi: number, figureIndex: number, box: BoxRect\) => void/.test(b),
    '看板 props 须为 figures?: AutoFigureItem[] 与 onAdjustFigure')
  c.ok(/const figureItems = figures \|\| \[\]/.test(b)
    && /figureItems\.filter\(\(it\) => it && it\.figure && it\.gi === activeGroup\)\.sort\(\(a, b\) => a\.fi - b\.fi\)/.test(b),
    '须派生 figureItems 与按 fi 升序的 activeGroupFigures')
  c.ok(/\{canPlace\s*\n\s*\? figureItems\.map\(\(entry\) => \{/.test(b)
    && /if \(!entry \|\| !entry\.figure\) return null\s*\n\s*const f = entry\.figure\s*\n\s*if \(f\.page_index !== \(pageIndex \?\? 0\)\) return null/.test(b),
    'D-299：全部题目图形按所在页常显（不再限定选中题 / 加图形模式）')
  c.ok(/circledNumber\(groupNo\(entry\.gi\)\)/.test(b) && !/\{`图\$\{fi \+ 1\}`\}/.test(b) && !/pointerEvents: 'none'/.test(b),
    'D-299：图形徽标为所属分题序号（circledNumber(groupNo(gi))），不再标「图N」，框体可交互（无 pointerEvents none）')
  c.ok(/borderStyle: 'dashed'/.test(b) && /borderColor: FIGURE_COLOR/.test(b)
    && /const FIGURE_COLOR = '#2563EB'/.test(b),
    '图形框常显蓝色虚线（FIGURE_COLOR #2563EB）')
  c.ok(/key=\{`figure-\$\{entry\.gi\}-\$\{entry\.fi\}`\}/.test(b) && /catchMove\s*\n\s*onTouchStart=\{\(e\) => onFigDragStart\(entry\.gi, entry\.fi, 'move', e\)\}/.test(b)
    && /onTouchMove=\{onFigDragMove\}\s*\n\s*onTouchEnd=\{onFigDragEnd\}\s*\n\s*onTouchCancel=\{onFigDragEnd\}/.test(b),
    '图形框须可手势操作（catchMove + 拖动移动 / 抬手提交）')
  c.ok(/zIndex: isSel \? 5 : 4/.test(b) && /zIndex: 6/.test(b) && /zIndex=\{3\}/.test(b)
    && /zIndex = 3/.test(code('src/components/box-gesture.tsx')),
    '层级：题目手势层 3（共享 BoxDragLayer 默认值，看板传 3）< 图形框 4 / 选中 5 < 手绘层 6')
  c.ok(/const canAdjustFigure = !!onAdjustFigure && !busy && canPlace/.test(b)
    && /const onFigDragStart = \(gi: number, fi: number, mode: BoxDragMode, e: any\) => \{[\s\S]{0,120}if \(!canAdjustFigure\) return/.test(b)
    && /if \(activeGroup !== gi\) onSelectGroup\(gi\)/.test(b)
    && /setFigSel\(\{ gi, fi \}\)/.test(b),
    'onFigDragStart 须带模式（move / 手柄）、点图形选中并切到所属题')
  c.ok(/const figDragApi = useBoxDrag<\{ gi: number; fi: number \}>\(\{[\s\S]{0,260}onCommit: \(target, box\) => onAdjustFigure\?\.\(target\.gi, target\.fi, box\)/.test(b),
    'D-305：图形框拖动须走共享 useBoxDrag，抬手提交 onAdjustFigure(target.gi, target.fi, box)')
  c.ok(/if \(mode === 'move'\) return moveBoxBy\(startBox, ddx, ddy, pageDim\)/.test(code('src/lib/box-drag.ts'))
    && /return resizeBoxByEdge\(startBox, mode, ddx, ddy, pageDim, minPx\)/.test(code('src/lib/box-drag.ts'))
    && /return fitAdjustedBox\(raw, pageDim, minPx\)/.test(code('src/lib/box-drag.ts')),
    '图形拖动仍分别走 moveBoxBy（移动）/ resizeBoxByEdge（四边）/ fitAdjustedBox（四角）（共享 applyBoxDrag）')
  c.ok(/suppressClickRef\.current = true/.test(code('src/components/box-gesture.tsx'))
    && /cfgRef\.current\.onCommit\(d\.target, final\)/.test(code('src/components/box-gesture.tsx')),
    '抬手提交目标（gi / fi 由看板 onCommit 映射），并短暂抑制补发 click')
  c.ok(/const isSel = !!selectedFig && selectedFig\.gi === entry\.gi && selectedFig\.fi === entry\.fi/.test(b)
    && /\{isSel \? \(|isSel \? \(/.test(b)
    && /<BoxHandles[\s\S]{0,160}color="rgba\(37, 99, 235, 0\.9\)"[\s\S]{0,200}onStart=\{\(mode, e\) => onFigDragStart\(entry\.gi, entry\.fi, mode, e\)\}/.test(b),
    '选中图形须显示四角 / 四边手柄（共享 BoxHandles，蓝底）并可拖动手柄调大小')
  c.ok(/const isEdge = isEdgeH \|\| isEdgeV[\s\S]{0,120}const reach = isEdge \? 12 : 14/.test(code('src/components/box-gesture.tsx'))
    && /backgroundColor: color/.test(code('src/components/box-gesture.tsx'))
    && /width: isEdgeH \? 32 : 3/.test(code('src/components/box-gesture.tsx')),
    '手柄样式：四角蓝底方块 + 四边白细条（未选中无手柄）')
  c.ok(/const figGrowRef = useRef<\{ gi: number \| null; count: number \}>\(\{ gi: null, count: 0 \}\)/.test(b)
    && /if \(prev\.gi === activeGroup && list\.length > prev\.count\) \{[\s\S]{0,260}if \(target\) setFigSel\(\{ gi: target\.gi, fi: target\.fi \}\)/.test(b),
    'D-299：新加入的图形须自动选中（可直接拖动 / 拖角边调大小）')
  c.ok(/const selectedFig = figSel && figureItems\.some\(\(it\) => it && it\.gi === figSel\.gi && it\.fi === figSel\.fi\) \? figSel : null/.test(b),
    '选中的图形须仍存在（否则不显示手柄）')
  c.ok(/figDragApi\.clearDrag\(\)[\s\S]{0,120}\[pageIndex, imageSrc\]/.test(b) && /setFigSel\(null\)[\s\S]{0,80}\[pageIndex, imageSrc\]/.test(b),
    '切页 / 换图须清掉图形选中与拖动状态')
  c.ok((b.match(/catchMove/g) || []).length === 2, 'D-305：看板内 catchMove 2 处（图形框 + 手绘层；题目手势层在共享 BoxDragLayer）')
  c.ok((b.match(/onTouchStart=/g) || []).length === 2, 'D-305：看板内 onTouchStart 2 处（图形框体 + 手绘层）；题目手势层与手柄在共享模块内')
  c.ok(/setAdding\(false\)[\s\S]{0,420}setAddingFigure\(true\)/.test(b) && /if \(addingFigure\) \{[\s\S]{0,260}setAddingFigure\(false\)/.test(b)
    && /handDraw\.resetAdd\(\)/.test(b),
    '加图形与加题模式互斥（切换时清图形选中并重置手绘状态 resetAdd）')
  c.ok(/本题图形 \{activeGroupFigures\.length\} 张/.test(b) && /onRemoveFigure\(activeGroup, fi\)/.test(b),
    '本题图形缩略图与移除口径保持不变')
})

m.test('A3 recognize：handleAutoAdjustFigure 重裁新框（乐观写回 / 序号防乱序 / 失败回退）+ 全量图形传看板', (c) => {
  const r = code(RECOG)
  const start = r.indexOf('const handleAutoAdjustFigure = (gi: number, figureIndex: number, raw: BoxRect) => {')
  const end = r.indexOf('const handleAutoRemoveFigure', start)
  c.ok(start > 0 && end > start, '须有 handleAutoAdjustFigure（位于 handleAutoRemoveFigure 之前）')
  const body = r.slice(start, end)
  c.ok(/const pi = autoActivePage\s*\n\s*const groups = buildDraftBoxGroups\(drafts, pi\)[\s\S]{0,160}const list = rootDraft\?\.auto_figures \|\| \[\]\s*\n\s*const cur = list\[figureIndex\]\s*\n\s*if \(!cur \|\| cur\.page_index !== pi\) return/.test(body),
    '须按当前页取题组与图形（越界 / 跨页不处理）')
  c.ok(/const box = fitAdjustedBox\(raw, dim, 12\)/.test(body) && /if \(!\(box\.x1 - box\.x0 >= 12 && box\.y1 - box\.y0 >= 12\)\) return/.test(body),
    '调整后的图形框须先 fitAdjustedBox（最小边 12）夹紧')
  c.ok(/const sameBox = \(a: BoxRect, b: BoxRect\) => \([\s\S]{0,160}\)/.test(body) && /if \(sameBox\(box, cur\.box\)\) return/.test(body),
    '框未变须直接返回（不重裁）')
  c.ok(/const dup = list\.some\(\(f, k\) => k !== figureIndex && !!f && f\.page_index === pi && sameBox\(f\.box, box\)\)[\s\S]{0,160}这个范围和本题另一张图形重合了，请挪开一点/.test(body),
    '与本题同页另一张图形重合须拒绝并提示')
  c.ok(/const rect = boxToCropRect\(box, dim\)/.test(body), '须按新框归一化 boxToCropRect')
  c.ok(/const commitKey = `\$\{group\.root\}:\$\{figureIndex\}`/.test(body)
    && /const seq = \(figureAdjustSeqRef\.current\[commitKey\] \|\| 0\) \+ 1[\s\S]{0,80}figureAdjustSeqRef\.current\[commitKey\] = seq/.test(body),
    '须用 `${group.root}:${figureIndex}` 记序号（只认最后一次裁图）')
  c.ok(/setDrafts\(\(prev\) => prev\.map\(\(d, i\) => \([\s\S]{0,160}auto_figures: \(d\.auto_figures \|\| \[\]\)\.map\(\(f, k\) => \([\s\S]{0,120}sameBox\(f\.box, cur\.box\) \? \{ \.\.\.f, box \} : f/.test(body),
    '须先乐观写回新框（松手后框立即停在新位置）')
  c.ok(/const res = await cropBoxHighRes\(\{ image_url: srcUrl, box: rect, temp: true \}\)/.test(body),
    '重裁须走 cropBoxHighRes temp: true')
  c.ok(/if \(figureAdjustSeqRef\.current\[commitKey\] !== seq\) return/.test(body)
    && /figureCommittedRef\.current\[commitKey\] = \{ box, key: res\.key, url: res\.url \}/.test(body),
    '裁图回来须校验序号并记录已裁成的框与图')
  c.ok(/sameBox\(f\.box, box\)\s*\n\s*\? \{ \.\.\.f, box, key: res\.key, url: res\.url \}/.test(body),
    '裁图成功须替换该图形的 key / url（框与图配套）')
  c.ok(/const committed = figureCommittedRef\.current\[commitKey\]\s*\n\s*const fallback = committed && committed\.key === cur\.key \? committed : \{ box: cur\.box, key: cur\.key, url: cur\.url \}/.test(body),
    '裁图失败须回退到上次已裁成的框与图（key 一致才用缓存）')
  c.ok(/title: '图形重新裁剪失败'/.test(body) && /confirmText: '重试'/.test(body)
    && /if \(res2\.confirm\) handleAutoAdjustFigure\(gi, figureIndex, box\)/.test(body),
    '裁图失败须给出可重试的提示（重试按刚调整的框重新裁）')
  c.ok(!/recognizeAutoSplit|runAutoSplit/.test(body) && !/question_image_keys/.test(body),
    '调整图形不得重跑识别、不改题图 / 隐藏文字')
  const rs = r.indexOf('const handleAutoRemoveFigure = (gi: number, figureIndex: number) => {')
  const re = r.indexOf('const handleAutoEditConfirm', rs)
  c.ok(rs > 0 && re > rs, '须有 handleAutoRemoveFigure')
  const rm = r.slice(rs, re)
  c.ok(/figureAdjustSeqRef\.current = \{\}\s*\n\s*figureCommittedRef\.current = \{\}/.test(rm),
    '移除图形后图形下标前移，须清空按序号记的两张表')
  c.ok(/const figureAdjustSeqRef = useRef<Record<string, number>>\(\{\}\)/.test(r)
    && /const figureCommittedRef = useRef<Record<string, \{ box: BoxRect; key: string; url: string \}>>\(\{\}\)/.test(r),
    '识别页须有 figureAdjustSeqRef / figureCommittedRef')
  c.ok(/const autoBoardFigures = autoPageGroups\.flatMap\(\(g, gi\) => \{[\s\S]{0,140}const list = drafts\[g\.root\]\?\.auto_figures \|\| \[\]\s*\n\s*return list\.map\(\(figure, fi\) => \(\{ gi, fi, figure \}\)\)/.test(r),
    'D-299：autoBoardFigures 须遍历当前页全部题组代表成员的 auto_figures（带 gi / fi）')
  c.ok(/figures=\{autoBoardFigures\}/.test(r) && /onAdjustFigure=\{handleAutoAdjustFigure\}/.test(r),
    'AutoSplitBoard 须接 figures={autoBoardFigures} 与 onAdjustFigure={handleAutoAdjustFigure}')
  c.ok(!/autoActiveFigures/.test(r), '旧的选中题图形派生 autoActiveFigures 须移除')
  c.ok(/question_images: \[cropKeys\[gi\], \.\.\.figureKeys\],/.test(r),
    '保存仍按 [cropKeys[gi], ...figureKeys] 追加图形')
})

m.test('B1 纯函数真跑：defaultBoxAtPoint 默认选框（居中 / 夹紧 / 最小边 / 无效页）', async (c) => {
  const mod = await loadTs(GROUPS, 'groups')
  const page = { w: 1000, h: 800 }
  const def = mod.defaultBoxAtPoint({ x: 500, y: 400 }, page, 0.56, 0.14, 12)
  c.ok(def.x1 - def.x0 === 560 && def.y1 - def.y0 === 112 && def.x0 === 220 && def.y0 === 344,
    '题目默认框：页中心 1000×800 → 560×112 居中于点击点（220,344,780,456）')
  c.ok(def.x0 <= 500 && 500 <= def.x1 && def.y0 <= 400 && 400 <= def.y1, '默认框须包含点击点')
  const fig = mod.defaultBoxAtPoint({ x: 300, y: 200 }, page, 0.34, 0.22, 12)
  c.ok(fig.x1 - fig.x0 === 340 && fig.y1 - fig.y0 === 176 && fig.x0 === 130 && fig.y0 === 112,
    '图形默认框：1000×800 → 340×176 居中于点击点')
  const edge = mod.defaultBoxAtPoint({ x: 995, y: 5 }, page, 0.56, 0.14, 12)
  c.ok(edge.x1 === 1000 && edge.y0 === 0 && edge.x0 >= 0 && edge.y1 <= 800 && edge.x1 > edge.x0 && edge.y1 > edge.y0,
    '靠边点击须夹紧页内')
  const tiny = mod.defaultBoxAtPoint({ x: 10, y: 10 }, { w: 20, h: 10 }, 0.56, 0.14, 12)
  c.ok(tiny.x1 - tiny.x0 === 12 && tiny.y1 - tiny.y0 === 10 && tiny.x0 >= 0 && tiny.x1 <= 20
    && tiny.x0 <= 10 && 10 <= tiny.x1 && tiny.y0 === 0 && tiny.y1 === 10,
    '小页默认框须按最小边封顶整页并包含点击点')
  const n = mod.defaultBoxAtPoint({ x: 12.6, y: 7.4 }, page, 0.56, 0.14, 12)
  c.ok(Number.isInteger(n.x0) && Number.isInteger(n.y0) && Number.isInteger(n.x1) && Number.isInteger(n.y1),
    '默认框四边须取整（与手绘框整数口径一致）')
  c.ok(JSON.stringify(mod.defaultBoxAtPoint({ x: 1, y: 2 }, { w: 0, h: 0 })) === JSON.stringify({ x0: 0, y0: 0, x1: 0, y1: 0 })
    && JSON.stringify(mod.defaultBoxAtPoint({ x: 1, y: 2 }, undefined)) === JSON.stringify({ x0: 0, y0: 0, x1: 0, y1: 0 }),
    '页尺寸无效 / 缺失时返回空框（调用方拒绝）')
  c.ok(/export function defaultBoxAtPoint\(/.test(read(GROUPS))
    && read(GROUPS).indexOf('export function defaultBoxAtPoint(') < read(GROUPS).indexOf('export function hitBoxCorner('),
    'defaultBoxAtPoint 须导出于 question-box-groups.ts（位于 hitBoxCorner 之前）')
})

m.test('B2 旧门禁同步：M196 / M207 / M208 / M209 / M210 / M211', (c) => {
  const readMod = (id) => read(`server/scripts/verify/modules/${id}`)
  const m196 = readMod('196-d282-auto-box-adjust-and-temp-crop.mjs')
  c.ok(m196.includes('catchMove') && m196.includes('length === 2') && m196.includes('BoxDragLayer') && m196.includes('D-305'),
    'M196 手势计数须同步为 2 并注明 D-305（题目手势层收进共享 BoxDragLayer）')
  const m207 = readMod('207-d294-manual-add-box-and-text-reassign.mjs')
  c.ok(m207.includes('defaultBoxAtPoint') && m207.includes('draggedOk') && m207.includes('D-299'),
    'M207 手绘框断言须同步 D-299 默认选框（draggedOk + defaultBoxAtPoint）')
  const m208 = readMod('208-d295-segment-box-per-segment-adjust.mjs')
  c.ok(m208.includes('catchMove') && m208.includes('length === 2'), 'M208 catchMove 计数须同步为 2（D-305）')
  const m209 = readMod('209-d296-box-edge-drag-adjust.mjs')
  c.ok(m209.includes('catchMove') && m209.includes('BoxDragLayer') && m209.includes('D-305'),
    'M209 须按 D-305 共享模块口径改写手柄/拖动断言（BoxDragLayer + 手柄样式在 box-gesture）')
  const m210 = readMod('210-d297-box-handle-style-crop-like.mjs')
  c.ok(m210.includes('catchMove') && m210.includes('length === 2') && m210.includes('onTouchStart') && m210.includes('D-305'),
    'M210 手势计数须同步为 2 并注明 D-305（手柄样式在共享 BoxHandles）')
  const m211 = readMod('211-d298-add-figure-to-question.mjs')
  c.ok(m211.includes('AutoFigureItem') && m211.includes('onAdjustFigure') && m211.includes('D-299'),
    'M211 须同步 D-299（AutoFigureItem / onAdjustFigure / 题号徽标）')
})

m.test('C1 文档闭环：P-140 六栏 / 台账 D-299 / 报告 / 规则 04 / MEMORY / 手册 v3.7 / 说明书', (c) => {
  const p = read(PROPOSAL)
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-140 须含六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-140 ④ 须写 T/D/X 算子')
  c.ok(p.includes('M212'), 'P-140 须引用 M212')
  c.ok(read(DECISION).includes('## D-299') && read(DECISION).includes('P-140'), 'decision-log 须记 D-299')
  const rep = read(REPORT)
  c.ok(rep.includes('D-299') && rep.includes('handleAutoAdjustFigure') && rep.includes('defaultBoxAtPoint'),
    '报告须写明 D-299 实现要点')
  const rule = read(RULE04)
  c.ok(rule.includes('D-299') && rule.includes('defaultBoxAtPoint') && rule.includes('handleAutoAdjustFigure'),
    '规则 04 须记 D-299 与 defaultBoxAtPoint / handleAutoAdjustFigure')
  c.ok(read(MEMORY).includes('D-299'), 'MEMORY 须记 D-299')
  c.ok(read(LOG).includes('D-299'), '当日日志须记 D-299')
  const srs = read(SRS03)
  c.ok(/v3\.7/.test(srs) && srs.includes('D-299') && srs.includes('按压处') && srs.includes('所属分题序号'),
    'GK-SRS-03 须升版 v3.7 并写明按压处 / 所属分题序号')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    // D-316：说明书版本头随最新决策更新为 2026-12-24（原 2026-12-23，D-306 起）
    c.ok(s.includes('从按压处开始') && s.includes('所属分题序号') && s.includes('2026-12-24'),
      `${label} 须写从按压处开始 / 所属分题序号 / 2026-12-24（D-316 起）`)
  }
})

export default m
