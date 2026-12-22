// 模块 209：D-296 自动分题选框四条边可调（四角之外四条边也能拖拽改大小）（P-137）
//
// ── 触发（思傅 2026-12-21）──────────────────────────────────────────────────
//   自动分题页手动纠框当前只能拖四角小方块改大小；思傅要求：
//   「将自动分题功能中选框调整由当前的4角调整扩展能够对四条边也能够调整」。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 看板：DragMode 增 t/b/l/r、EDGES/HANDLES、onDragMove 拖边走 resizeBoxByEdge、
//      每段手势层渲染四角+四边中点手柄（居中/尺寸/共用起手与提交）、旧链路不变、文案
//   A2/B1 纯函数真跑：resizeBoxByEdge 各边只动本边、对边/另一轴不动、向对边拖穿截停在最小边、
//      拉出页外夹紧、取整、minSide 生效、无效页原样返回
//   B2 旧门禁同步：M196/M208 已改 handle 手柄变量、resizeBoxByEdge 导入与四角或四条边文案
//   C1 文档闭环：P-137 六栏 / 台账 D-296 / 报告 / 规则 04 / MEMORY / 手册 v3.4 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M209', 'D-296 自动分题选框四条边可调（四角之外四条边也能拖拽改大小）（P-137）')

const ROOT = path.resolve(process.cwd(), '..')
const GROUPS = 'src/lib/question-box-groups.ts'
const BOARD = 'src/components/auto-split-board.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-137-自动分题选框拖边改大小-D296.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-296-自动分题选框四条边可调-20261221.md'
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
  const out = path.join(dir, `m209-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 看板：DragMode 增四条边 + EDGES/HANDLES + 拖边走 resizeBoxByEdge + 边手柄居中', (c) => {
  const b = code(BOARD)
  c.ok(/type DragMode = 'move' \| 'tl' \| 'tr' \| 'bl' \| 'br' \| 't' \| 'b' \| 'l' \| 'r'/.test(b),
    'DragMode 须含四条边 t/b/l/r')
  c.ok(/const CORNERS: DragMode\[\] = \['tl', 'tr', 'bl', 'br'\]/.test(b), '保留四角手柄集合 CORNERS')
  c.ok(/const EDGES: DragMode\[\] = \['t', 'b', 'l', 'r'\]/.test(b), '新增四边手柄集合 EDGES')
  c.ok(/const HANDLES: DragMode\[\] = \[\.\.\.CORNERS, \.\.\.EDGES\]/.test(b), '手柄全集 HANDLES = 四角 + 四边')
  c.ok(/import \{[\s\S]{0,160}resizeBoxByEdge,[\s\S]{0,120}\} from '@\/lib\/question-box-groups'/.test(b),
    '须引入纯函数 resizeBoxByEdge')
  c.ok(/d\.mode === 't' \|\| d\.mode === 'b' \|\| d\.mode === 'l' \|\| d\.mode === 'r'/.test(b),
    'onDragMove 须分派四条边模式')
  c.ok(/nb = resizeBoxByEdge\(b, d\.mode, ddx, ddy, pageDim, MIN_BOX_PAGE_PX\)/.test(b),
    '拖边须走 resizeBoxByEdge（最小边与页内夹紧统一口径）')
  c.ok(/if \(d\.mode === 'move'\) \{\n\s*nb = moveBoxBy\(b, ddx, ddy, pageDim\)\n\s*\} else if \(/.test(b),
    '移动/拖边/拖角三分支清晰，move 仍走 moveBoxBy')
  c.ok(/fitAdjustedBox\(raw, pageDim, MIN_BOX_PAGE_PX\)/.test(b), '四角原链 fitAdjustedBox 须保留')
  c.ok(/HANDLES\.map\(\(handle\) => \{/.test(b), '手势层手柄须按 HANDLES 渲染（四角+四边）')
  c.ok(/onTouchStart=\{\(e\) => onDragStart\(activeGroup, segIdx, handle, e\)\}/.test(b),
    '手柄起手须带 handle 模式与段下标（拖边/拖角/移框共用链路）')
  c.ok(/const isEdgeH = handle === 't' \|\| handle === 'b'/.test(b)
    && /const isEdgeV = handle === 'l' \|\| handle === 'r'/.test(b),
    '须区分横向（t/b）与纵向（l/r）边手柄')
  c.ok(/pos\.left = '50%'/.test(b) && /pos\.marginLeft = -18/.test(b)
    && /pos\.top = '50%'/.test(b) && /pos\.marginTop = -18/.test(b),
    '边手柄热区须沿所在边中点居中（left/top 50% + 负 margin -18）')
  c.ok(/const reach = isEdge \? 12 : 14/.test(b)
    && /width: isEdgeH \? 36 : isEdgeV \? 24 : 28/.test(b)
    && /height: isEdgeV \? 36 : isEdgeH \? 24 : 28/.test(b)
    && /backgroundColor: 'transparent'/.test(b),
    '外层透明热区：横边 36×24、竖边 24×36、四角 28×28（D-297 起视觉由内层手柄承担）')
  c.ok(/width: isEdgeH \? 32 : 3/.test(b) && /height: isEdgeV \? 32 : 3/.test(b)
    && /backgroundColor: '#fff'/.test(b),
    'D-297：边手柄视觉为 32×3 白色细条（同图片裁剪框边手柄）')
  c.ok(/width: 18/.test(b) && /height: 18/.test(b) && /borderWidth: 3/.test(b)
    && /borderColor: '#fff'/.test(b) && /backgroundColor: 'rgba\(16, 185, 129, 0\.9\)'/.test(b),
    'D-297：四角视觉为 18×18 白边 3px + 半透明绿底方块（同图片裁剪框角手柄）')
  c.ok((b.match(/onTouchStart=/g) || []).length === 5,
    'D-299：onTouchStart 5 处（题目框体层 + 题目手柄 + 图形框层 + 图形手柄 + 手绘层）')
  c.ok((b.match(/catchMove/g) || []).length === 3, 'D-299：catchMove 3 处（题目手势层 + 图形手势层 + 加题层）')
  c.ok(/if \(mode !== 'move'\) e\?\.stopPropagation\?\.\(\)/.test(b),
    '手柄起手须 stopPropagation，防父手势层覆盖为 move')
  c.ok(/onAdjustBox\?\.\(d\.gi, final, d\.si\)/.test(b),
    '拖边与拖角共用抬手提交 onAdjustBox(gi, final, si)')
  c.ok(/拖四角或四条边改范围/.test(b) && /拖四角或四条边改大小/.test(b),
    '文案须写明拖四角或四条边改范围/改大小')
})

m.test('A2/B1 纯函数真跑：resizeBoxByEdge 只动被拖边 / 对边不动 / 最小边截停 / 页内夹紧 / 取整', async (c) => {
  const mod = await loadTs(GROUPS, 'groups')
  const fn = mod.resizeBoxByEdge
  c.ok(typeof fn === 'function', '须导出 resizeBoxByEdge')
  const page = { w: 1000, h: 1000 }
  const base = { x0: 100, y0: 100, x1: 300, y1: 200 }
  const eq = (got, exp, label) => c.eq(JSON.stringify(got), JSON.stringify(exp), label)

  eq(fn(base, 'l', -30, 0, page), { x0: 70, y0: 100, x1: 300, y1: 200 }, '拖左边：只改 x0，另三边不动')
  eq(fn(base, 'r', 40, 0, page), { x0: 100, y0: 100, x1: 340, y1: 200 }, '拖右边：只改 x1')
  eq(fn(base, 't', 0, -25, page), { x0: 100, y0: 75, x1: 300, y1: 200 }, '拖上边：只改 y0')
  eq(fn(base, 'b', 0, 30, page), { x0: 100, y0: 100, x1: 300, y1: 230 }, '拖下边：只改 y1')

  eq(fn(base, 'l', 999, 0, page), { x0: 288, y0: 100, x1: 300, y1: 200 }, '左边向右拖穿：x0 截停 x1-12、右边不动')
  eq(fn(base, 'r', -999, 0, page), { x0: 100, y0: 100, x1: 112, y1: 200 }, '右边向左拖穿：x1 截停 x0+12、左边不动')
  eq(fn(base, 't', 0, 999, page), { x0: 100, y0: 188, x1: 300, y1: 200 }, '上边向下拖穿：y0 截停 y1-12、下边不动')
  eq(fn(base, 'b', 0, -999, page), { x0: 100, y0: 100, x1: 300, y1: 112 }, '下边向上拖穿：y1 截停 y0+12、上边不动')

  eq(fn(base, 'l', -999, 0, page), { x0: 0, y0: 100, x1: 300, y1: 200 }, '左边拉出页外：x0 夹到 0、右边不动')
  eq(fn(base, 'r', 999, 0, page), { x0: 100, y0: 100, x1: 1000, y1: 200 }, '右边拉出页外：x1 夹到页宽')
  eq(fn(base, 't', 0, -999, page), { x0: 100, y0: 0, x1: 300, y1: 200 }, '上边拉出页外：y0 夹到 0')
  eq(fn(base, 'b', 0, 999, page), { x0: 100, y0: 100, x1: 300, y1: 1000 }, '下边拉出页外：y1 夹到页高')

  const frac = fn(base, 'l', -10.6, 0, page)
  c.ok(Number.isInteger(frac.x0) && Number.isInteger(frac.y0) && Number.isInteger(frac.x1) && Number.isInteger(frac.y1),
    '结果须为整数页像素')
  eq(fn(base, 'b', 0, 9.4, page), { x0: 100, y0: 100, x1: 300, y1: 209 }, '小数位移取整')
  eq(fn(base, 'l', 999, 0, page, 30), { x0: 270, y0: 100, x1: 300, y1: 200 }, 'minSide 参数生效（30）')
  eq(fn(base, 'l', -30, 0, { w: 0, h: 0 }), base, '页尺寸无效原样返回')

  eq(fn(base, 'l', -30, 50, page), { x0: 70, y0: 100, x1: 300, y1: 200 }, '拖左右边时 dy 不影响上下边')
  eq(fn(base, 't', 50, -25, page), { x0: 100, y0: 75, x1: 300, y1: 200 }, '拖上下边时 dx 不影响左右边')
})

m.test('B2 旧门禁同步：M196/M208 已改 handle 手柄变量、resizeBoxByEdge 导入与四角或四条边文案', (c) => {
  const m196 = read('server/scripts/verify/modules/196-d282-auto-box-adjust-and-temp-crop.mjs')
  const m208 = read('server/scripts/verify/modules/208-d295-segment-box-per-segment-adjust.mjs')
  c.ok(m196.includes('resizeBoxByEdge') && m196.includes('onDragStart\\(activeGroup, segIdx, handle, e\\)'),
    'M196 须同步 resizeBoxByEdge 导入与 handle 手柄断言')
  c.ok(m208.includes('onDragStart\\(activeGroup, segIdx, handle, e\\)')
    && m208.includes('每段都能单独拖动、拖四角或四条边改大小'),
    'M208 须同步 handle 手柄与四角或四条边文案')
})

m.test('C1 文档闭环：P-137 六栏 / 台账 D-296 / 报告 / 规则 04 / MEMORY / 手册 v3.4 / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p) && /关联决策：\s*D-296/.test(p), 'P-137 须标已实施并关联 D-296')
  for (const h of ['① 判据', '② 归因', '③ 证据', '④ 算子', '⑤ falsifier', '⑥ 验收断言']) {
    c.ok(p.includes(h), `P-137 缺少六栏「${h}」`)
  }
  c.ok(read(DECISION).includes('## D-296'), 'decision-log.md 须有 D-296 条目')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/四条边/.test(rep) && /未真机/.test(rep), '报告须记录四条边与未真机边界')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-296') && /四条边/.test(r4), '规则 04 须记录 D-296 四条边')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-296') && /四条边/.test(mem), 'MEMORY.md 须记录 D-296 四条边')
  const srs = read(SRS03)
  c.ok(/v3\.4/.test(srs) && /D-296/.test(srs) && /四条边/.test(srs), 'GK-SRS-03 须升版 v3.4 并写四条边')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/四条边/.test(s), `${label} 须写明四条边可调`)
  }
})

export default m
