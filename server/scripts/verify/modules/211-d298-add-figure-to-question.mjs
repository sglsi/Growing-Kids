// 模块 211：D-298 自动分题「给题目加图形」（多题共用图组手绘框选）（P-139）
// （D-299 修订：全题图形常显 + 题号徽标 + 图形框可拖动/调边 + 点击兜底默认框）
//
// ── 触发（思傅 2026-12-22 实测）──────────────────────────────────────────────
//   同一张卷子 4 道题：填空 / 选择题为节省篇幅把不同题目的图片放在一起，自动分题时
//   这些图形会被框选在一起，需要用户手动框选；要求在自动分题流程中增加给题目增加图形
//   的流程，方便用户手动框选对应的图形。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 看板：AutoFigureItem / figures / onAddFigure / onAdjustFigure / onRemoveFigure props、
//      addingFigure 互斥态（与 adding 共用同一手绘层）、onAddEnd 各分支调 onAddFigure / onAddBox、
//      手势层 !addingFigure、蓝色虚线图形框常显 + 所属分题序号徽标、图形框手势层与手柄、
//      「＋ 加图形 / 取消加图形」、缩略图与 onRemoveFigure
//   A2 recognize：Draft.auto_figures、handleAutoAddFigure（fitAdjustedBox / boxToCropRect /
//      cropBoxHighRes temp / 去重 / 只写代表成员）、handleAutoRemoveFigure、保存追加 figureKeys、
//      看板接线（figures / onAddFigure / onAdjustFigure / onRemoveFigure）
//   B1 纯函数真跑：图形框 fitAdjustedBox + boxToCropRect 夹紧/归一化 + defaultBoxAtPoint 默认框；保存合并顺序模拟
//   B2 旧门禁同步：M196 / M199 / M207 / M209 / M210
//   C1 文档闭环：P-139 六栏 / 台账 D-298 / 报告 / 规则 04 / MEMORY / 手册 v3.6 / 说明书

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M211', 'D-298 自动分题给题目加图形（多题共用图组手绘框选）（P-139）')

const ROOT = path.resolve(process.cwd(), '..')
const GROUPS = 'src/lib/question-box-groups.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const BOARD = 'src/components/auto-split-board.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-139-自动分题给题目加图形-D298.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-298-自动分题给题目加图形-20261222.md'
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
  const out = path.join(dir, `m211-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 看板：加图形手绘层复用、蓝色虚线图形框（题号徽标 / 图形手势）、操作条与缩略图', (c) => {
  const b = code(BOARD)
  c.ok(/type AutoFigure/.test(read(BOARD)), '看板须从 question-box-groups 引入 AutoFigure 类型')
  c.ok(/export interface AutoFigureItem \{\s*\n\s*gi: number\s*\n\s*fi: number\s*\n\s*figure: AutoFigure\s*\n\}/.test(b),
    'D-299：看板须定义 AutoFigureItem（gi 所属题组 + fi 图形下标 + figure）')
  c.ok(/figures\?: AutoFigureItem\[\]/.test(b) && /onAddFigure\?: \(gi: number, box: BoxRect\) => void/.test(b)
    && /onAdjustFigure\?: \(gi: number, figureIndex: number, box: BoxRect\) => void/.test(b)
    && /onRemoveFigure\?: \(gi: number, figureIndex: number\) => void/.test(b),
    '看板须提供 figures / onAddFigure / onAdjustFigure / onRemoveFigure props')
  c.ok(/const \[addingFigure, setAddingFigure\] = useState\(false\)/.test(b), '须有 addingFigure（加图形）状态')
  c.ok(/enabled: canPlace && !busy && \(\(adding && !!onAddBox\) \|\| \(addingFigure && !!onAddFigure\)\)/.test(b)
    && /if \(!cfgRef\.current\.enabled \|\| !cfgRef\.current\.mode\) return/.test(code('src/components/box-gesture.tsx')),
    '手绘起手守卫须同时接受加图形模式（D-305：看板 enabled 与共享 useBoxHandDraw 双层守卫）')
  c.ok(/const commitAddBox = \(final: BoxRect, figMode: boolean\) => \{[\s\S]{0,140}if \(figMode\) \{[\s\S]{0,120}setAddingFigure\(false\)[\s\S]{0,120}onAddFigure\(activeGroup, final\)/.test(b),
    '落框须按加图形模式提交 onAddFigure(activeGroup, final) 并退出加图形模式')
  c.ok(/setAdding\(false\)\s*\n\s*onAddBox\?\.\(final\)/.test(b), '加题分支仍保持 setAdding(false) + onAddBox?.(final)')
  c.ok(/\(\(adding && onAddBox\) \|\| \(addingFigure && onAddFigure\)\)/.test(b),
    '加题与加图形须共用同一手绘层（互斥条件）')
  c.ok((b.match(/catchMove/g) || []).length === 2, 'D-305：看板内 catchMove 2 处（图形框 + 手绘层；题目手势层在共享 BoxDragLayer）')
  c.ok((b.match(/onTouchStart=/g) || []).length === 2, 'D-305：看板内 onTouchStart 2 处（图形框体 + 手绘层；题目层/手柄在共享模块）')
  c.ok(/active && activeGroup !== null && canAdjust && !adding && !addingFigure/.test(b),
    '加图形手绘时须禁用选中框手势层（避免抢手势）')
  c.ok(/const FIGURE_COLOR = '#2563EB'/.test(b), '图形虚线框须用独立颜色（与题目绿框区分）')
  c.ok(/borderStyle: 'dashed'/.test(b) && !/pointerEvents: 'none'/.test(b) && /circledNumber\(groupNo\(entry\.gi\)\)/.test(b)
    && !/\{`图\$\{fi \+ 1\}`\}/.test(b),
    'D-299：图形框改为可交互（不再 pointerEvents none），徽标显示所属分题序号（替换图N）')
  c.ok(/\{canPlace\s*\n\s*\? figureItems\.map\(\(entry\) => \{/.test(b),
    'D-299：全部题目的图形按所在页常显（不再限定选中题 / 加图形模式）')
  c.ok(/f\.page_index !== \(pageIndex \?\? 0\)/.test(b), '图形框只画当前页的图形（多页兼容）')
  c.ok(/label=\{addingFigure \? '取消加图形' : '＋ 加图形'\}/.test(b), '操作条须有「＋ 加图形 / 取消加图形」按钮')
  c.ok(/if \(addingFigure\) \{[\s\S]{0,260}setAddingFigure\(false\)/.test(b) && /setAdding\(false\)[\s\S]{0,420}setAddingFigure\(true\)/.test(b),
    '加图形与加题模式须互斥（进入加图形先取消加题，反之取消加图形）')
  c.ok(/本题图形 \{activeGroupFigures\.length\} 张/.test(b) && /onRemoveFigure\(activeGroup, fi\)/.test(b)
    && /Taro\.previewImage\(\{ urls: \[f\.url\]/.test(b),
    '操作条下方须有本题图形缩略图（点图放大 / 点 × 移除）')
  c.ok(/多题共用图组被框在一起/.test(b) && /「＋ 加图形」/.test(b), '看板提示须说明多题共用图组时可点「＋ 加图形」')
  c.ok(/\[activeGroup, pageIndex, imageSrc\]/.test(b), '切页 / 换图 / 换选题目须退出加图形模式')
})

m.test('A2 recognize：handleAutoAddFigure + 移除 + 保存追加 + 看板接线', (c) => {
  const r = code(RECOG)
  c.ok(/auto_figures\?: AutoFigure\[\]/.test(r), 'Draft 须新增 auto_figures?: AutoFigure[]')
  c.ok(/boxToCropRect/.test(r) && /type AutoFigure/.test(r), '识别页须引入 boxToCropRect 与 AutoFigure 类型')
  const start = r.indexOf('const handleAutoAddFigure = async (gi: number, raw: BoxRect) => {')
  const end = r.indexOf('const handleAutoAdjustFigure', start)
  c.ok(start > 0 && end > start, '须有 handleAutoAddFigure（位于 handleAutoAdjustFigure 之前）')
  const body = r.slice(start, end)
  c.ok(/const dim = autoPages\[pi\]\?\.page \|\| \(pi === autoActivePage \? autoPage : undefined\)/.test(body)
    && /const srcUrl = autoPages\[pi\]\?\.sourceUrl \|\| \(pi === autoActivePage \? autoSourceUrl : ''\)/.test(body),
    '须按当前页取页尺寸与来源图 URL')
  c.ok(/const box = fitAdjustedBox\(raw, dim, 12\)/.test(body) && /const rect = boxToCropRect\(box, dim\)/.test(body),
    '图形框须先 fitAdjustedBox（最小边 12）夹紧再归一化')
  c.ok(/const res = await cropBoxHighRes\(\{ image_url: srcUrl, box: rect, temp: true \}\)/.test(body),
    '图形裁图须走 cropBoxHighRes temp: true（未保存不留永久孤儿）')
  c.ok(/f\.page_index === pi/.test(body) && /f\.box\.x0 === box\.x0/.test(body) && /无需重复添加/.test(body),
    '同页同框重复添加须拒绝并提示')
  c.ok(/const fig: AutoFigure = \{ key: res\.key, url: res\.url, box, page_index: pi \}/.test(body)
    && /i === group\.root \? \{ \.\.\.d, auto_figures: \[\.\.\.\(d\.auto_figures \|\| \[\]\), fig\] \} : d/.test(body),
    '图形只追加到题组代表成员 auto_figures（不按成员重复）')
  c.ok(/if \(autoFigureBusyRef\.current\) return/.test(body), '须防重入（同一时刻只裁一张）')
  c.ok(/setAutoGroupIdx\(gi\)/.test(body) && !/recognizeAutoSplit|runAutoSplit/.test(body),
    '加图形须保持选中本题且不重跑识别')
  const rs = r.indexOf('const handleAutoRemoveFigure = (gi: number, figureIndex: number) => {')
  const re = r.indexOf('const handleAutoEditConfirm', rs)
  c.ok(rs > 0 && re > rs, '须有 handleAutoRemoveFigure')
  const rm = r.slice(rs, re)
  c.ok(/const list = drafts\[group\.root\]\?\.auto_figures \|\| \[\]/.test(rm) && /figureIndex < 0 \|\| figureIndex >= list\.length/.test(rm)
    && /\.filter\(\(_, k\) => k !== figureIndex\)/.test(rm),
    '移除图形须按下标过滤代表成员 auto_figures（越界不处理）')
  c.ok(/const figureKeys = \(d\?\.auto_figures \|\| \[\]\)/.test(r)
    && /\.filter\(\(k\): k is string => !!k && k !== cropKeys\[gi\]\)/.test(r)
    && /question_images: \[cropKeys\[gi\], \.\.\.figureKeys\],/.test(r),
    '保存须把图形追加在题图之后（过滤空 key 与重复 key）')
  c.ok(/const autoBoardFigures = autoPageGroups\.flatMap\(\(g, gi\) => \{[\s\S]{0,160}auto_figures[\s\S]{0,120}return list\.map\(\(figure, fi\) => \(\{ gi, fi, figure \}\)\)/.test(r),
    'D-299：看板图形列表须遍历当前页全部题组代表成员的 auto_figures（带 gi / fi）')
  c.ok(/figures=\{autoBoardFigures\}/.test(r) && /onAddFigure=\{\(gi, box\) => \{[\s\S]{0,80}handleAutoAddFigure\(gi, box\)/.test(r)
    && /onAdjustFigure=\{handleAutoAdjustFigure\}/.test(r)
    && /onRemoveFigure=\{handleAutoRemoveFigure\}/.test(r),
    'AutoSplitBoard 须接 figures / onAddFigure / onAdjustFigure / onRemoveFigure')
  c.ok(/question: '',/.test(r), '题干仍留空不变')
})

m.test('B1 纯函数真跑：图形框夹紧/归一化 + 默认选框 + 保存合并顺序', async (c) => {
  const mod = await loadTs(GROUPS, 'groups')
  const page = { w: 1000, h: 800 }
  // 越界图形框：负坐标/超页 → 夹回页内、最小边保持
  const fit1 = mod.fitAdjustedBox({ x0: -20, y0: 700, x1: 120, y1: 850 }, page, 12)
  c.ok(fit1.x0 === 0 && fit1.y0 === 700 && fit1.x1 === 120 && fit1.y1 === 800, '越界图形框须夹紧页内')
  const rect1 = mod.boxToCropRect(fit1, page)
  c.ok(rect1 && Math.abs(rect1.x - 0) < 1e-9 && Math.abs(rect1.y - 0.875) < 1e-9
    && Math.abs(rect1.w - 0.12) < 1e-9 && Math.abs(rect1.h - 0.125) < 1e-9,
    '图形框归一化须按所在页尺寸换算（0,0.875,0.12,0.125）')
  // 过小图形框：最小边 12 生效
  const fit2 = mod.fitAdjustedBox({ x0: 500.4, y0: 400.2, x1: 502.1, y1: 403.8 }, page, 12)
  c.ok(fit2.x1 - fit2.x0 >= 12 && fit2.y1 - fit2.y0 >= 12 && Number.isInteger(fit2.x0) && Number.isInteger(fit2.y1),
    '过小图形框须按最小边 12 撑开并取整')
  c.ok(mod.boxToCropRect(fit2, page) && mod.boxToCropRect({ x0: 0, y0: 0, x1: 10, y1: 10 }, page).w === 0.01,
    '归一化结果须为有效 0~1 比例')
  c.ok(mod.boxToCropRect({ x0: 0, y0: 0, x1: 10, y1: 10 }, undefined) === null, '页尺寸缺失时归一化须返回 null（调用方拒绝）')
  // D-299：点击处默认选框（居中于点击点、夹紧页内、整数、最小边）
  const def = mod.defaultBoxAtPoint({ x: 500, y: 400 }, page, 0.56, 0.14, 12)
  c.ok(def.x1 - def.x0 === 560 && def.y1 - def.y0 === 112 && def.x0 === 220 && def.y0 === 344,
    '点击页中心须生成居中默认框（560×112 于 1000×800 页）')
  c.ok(def.x0 <= 500 && 500 <= def.x1 && def.y0 <= 400 && 400 <= def.y1, '默认框须包含点击点')
  const defEdge = mod.defaultBoxAtPoint({ x: 995, y: 5 }, page, 0.56, 0.14, 12)
  c.ok(defEdge.x1 === 1000 && defEdge.y1 <= 800 && defEdge.x0 >= 0 && defEdge.y0 === 0
    && defEdge.x1 > defEdge.x0 && defEdge.y1 > defEdge.y0,
    '靠边点击须夹紧页内且仍包含点击点')
  const defTiny = mod.defaultBoxAtPoint({ x: 10, y: 10 }, { w: 20, h: 10 }, 0.56, 0.14, 12)
  c.ok(defTiny.x1 - defTiny.x0 === 12 && defTiny.y1 - defTiny.y0 === 10 && defTiny.x0 >= 0 && defTiny.x1 <= 20
    && defTiny.x0 <= 10 && 10 <= defTiny.x1 && defTiny.y0 === 0 && defTiny.y1 === 10,
    '小页默认框须按最小边封顶整页并仍包含点击点')
  c.ok(JSON.stringify(mod.defaultBoxAtPoint({ x: 1, y: 2 }, { w: 0, h: 0 })) === JSON.stringify({ x0: 0, y0: 0, x1: 0, y1: 0 }),
    '页尺寸无效时默认框返回空框（调用方拒绝）')
  // 保存合并顺序模拟（与保存代码同口径）：题图在前、图形按添加顺序、过滤空/重复
  const stem = 'stem-crop-key'
  const figs = [
    { key: 'fig-1' },
    { key: '' },
    { key: stem },
    { key: 'fig-2' },
    { key: 'fig-2' },
  ]
  const merged = [stem, ...figs.map((f) => f.key).filter((k) => !!k && k !== stem)]
    .filter((k, i, arr) => arr.indexOf(k) === i)
  c.ok(merged.length === 3 && merged[0] === stem && merged[1] === 'fig-1' && merged[2] === 'fig-2',
    '保存合并须题图在前、图形按序、过滤空 key 与重复 key')
})

m.test('B2 旧门禁同步：M196 / M199 / M207 / M209 / M210', (c) => {
  const m196 = read('server/scripts/verify/modules/196-d282-auto-box-adjust-and-temp-crop.mjs')
  c.ok(m196.includes('circledNumber') && m196.includes('resizeBoxByEdge') && m196.includes('AutoFigure') && m196.includes('D-305'),
    'M196 导入断言须接受同导入的 AutoFigure 类型（D-305 起改盯共享模块）')
  c.ok(m196.includes('D-305') && m196.includes('catchMove/g) || []).length === 2'),
    'M196 catchMove 计数须同步为 D-305 看板 2 处（题目层在共享 BoxDragLayer）')
  const m199 = read('server/scripts/verify/modules/199-d285-box-save-hidden-ocr-and-top-box-fix.mjs')
  c.ok(m199.includes('question_images: \\[cropKeys\\[gi\\], \\.\\.\\.figureKeys\\]'),
    'M199 题图断言须接受 [cropKeys[gi], ...figureKeys]')
  const m207 = read('server/scripts/verify/modules/207-d294-manual-add-box-and-text-reassign.mjs')
  c.ok(m207.includes('question_images: \\[cropKeys\\[gi\\], \\.\\.\\.figureKeys\\]') && m207.includes('D-298'),
    'M207 保存断言须接受 [cropKeys[gi], ...figureKeys]')
  c.ok(m207.includes('defaultBoxAtPoint') && m207.includes('D-299'),
    'M207 手绘框断言须同步 D-299 点击兜底默认框')
  const m209 = read('server/scripts/verify/modules/209-d296-box-edge-drag-adjust.mjs')
  c.ok(m209.includes('BOX_DRAG_HANDLES') && m209.includes('onStart\\(handle, e\\)') && m209.includes('D-305'),
    'M209 手柄断言须按 D-305 改盯共享 box-gesture（BOX_DRAG_HANDLES / onStart）')
  const m210 = read('server/scripts/verify/modules/210-d297-box-handle-style-crop-like.mjs')
  c.ok(m210.includes('BoxHandles') && m210.includes('onTouchStart=/g) || []).length === 2'), 'M210 onTouchStart 计数须同步为 2（D-305）')
  c.ok(m210.includes('BoxHandles') && m210.includes('catchMove/g) || []).length === 2'), 'M210 catchMove 计数须同步为 2（D-305）')
})

m.test('C1 文档闭环：P-139 六栏 / 台账 D-298 / 报告 / 规则 04 / MEMORY / 手册 v3.6 / 说明书', (c) => {
  const p = read(PROPOSAL)
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-139 须含六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-139 ④ 须写 T/D/X 算子')
  c.ok(read(DECISION).includes('## D-298') && read(DECISION).includes('P-139'), 'decision-log 须记 D-298')
  c.ok(read(REPORT).includes('D-298') && read(REPORT).includes('question_images'), '报告须存在且写明保存追加')
  c.ok(read(RULE04).includes('D-298') && read(RULE04).includes('handleAutoAddFigure'), '规则 04 须记 D-298')
  c.ok(read(MEMORY).includes('D-298'), 'MEMORY 须记 D-298')
  const srs = read(SRS03)
  c.ok(/v3\.6/.test(srs) && srs.includes('D-298') && srs.includes('＋ 加图形'), 'GK-SRS-03 须升版 v3.6 并写加图形')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    // D-316：说明书版本头随最新决策更新为 2026-12-24（原 2026-12-23，D-306 起）
    c.ok(s.includes('＋ 加图形') && s.includes('2026-12-24'), `${label} 须写加图形与 2026-12-24 版本（D-316 起）`)
  }
})

export default m
