// 模块 210：D-297 自动分题选框手柄样式对齐图片裁剪框（P-138）
//
// ── 触发（思傅 2026-12-21）──────────────────────────────────────────────────
//   思傅反馈：「自动分题功能中选框调整的显示可参照图片裁剪功能中的显示样式，
//   现在的这种在边上加长方形的样式占比较大，不太美观」。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 看板：手柄改「外层透明热区 + 内层视觉」；四角 18×18 白边 3px + 半透明绿底方块，
//      四边中点 32×3 白色细条（贴框外 6px，同 image-editor 矩形裁剪框）；
//      热区 28×28 / 36×24 / 24×36 不缩水；HANDLES/onDragStart/onAdjustBox 旧链路不变
//   A2 边界：纯函数与 recognize 页本次不改（仍走 resizeBoxByEdge / ocrTextForSegments）
//   B1 旧门禁同步：M209 已改热区尺寸断言并新增 D-297 视觉断言
//   C1 文档闭环：P-138 六栏 / 台账 D-297 / 报告 / 规则 04 / MEMORY / 手册 v3.5 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M210', 'D-297 自动分题选框手柄样式对齐图片裁剪框（P-138）')

const ROOT = path.resolve(process.cwd(), '..')
const BOARD = 'src/components/auto-split-board.tsx'
const GROUPS = 'src/lib/question-box-groups.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-138-自动分题选框手柄对齐裁剪框样式-D297.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-297-自动分题选框手柄样式对齐裁剪框-20261221.md'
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

m.test('A1 共享手柄：外观对齐裁剪框（四角 18×18 白边色底 / 四边 32×3 白细条）+ 透明热区不缩水（看板接线）', (c) => {
  // D-305：手柄渲染抽到共享 BoxHandles（自动分题 / 题答分传共用），断言改盯共享模块 + 看板接线
  const h = code('src/components/box-gesture.tsx')
  const b = code(BOARD)
  c.ok(/const reach = isEdge \? 12 : 14/.test(h), '外伸：边 12、角 14（热区居中覆盖手柄）')
  c.ok(/width: isEdgeH \? 36 : isEdgeV \? 24 : 28/.test(h)
    && /height: isEdgeV \? 36 : isEdgeH \? 24 : 28/.test(h),
    '外层热区尺寸：横边 36×24、竖边 24×36、四角 28×28')
  c.ok(/backgroundColor: 'transparent'/.test(h), '外层热区须透明（仅负责触摸，不占视觉）')
  c.ok(/pos\.left = '50%'/.test(h) && /pos\.marginLeft = -18/.test(h)
    && /pos\.top = '50%'/.test(h) && /pos\.marginTop = -18/.test(h),
    '边热区须沿所在边中点居中（left/top 50% + 负 margin -18）')
  c.ok(/width: isEdgeH \? 32 : 3/.test(h) && /height: isEdgeV \? 32 : 3/.test(h)
    && /backgroundColor: '#fff'/.test(h),
    'D-297：边视觉为 32×3 白色细条（竖边 3×32，同裁剪框边手柄）')
  c.ok(/left: isEdgeH \? 2 : handle === 'l' \? 3 : undefined/.test(h)
    && /right: handle === 'r' \? 3 : undefined/.test(h)
    && /top: isEdgeV \? 2 : handle === 't' \? 3 : undefined/.test(h)
    && /bottom: handle === 'b' \? 3 : undefined/.test(h),
    '边细条须居中于边热区并贴框外 6px（相对热区偏移 2 / 3）')
  c.ok(/left: 5/.test(h) && /top: 5/.test(h) && /width: 18/.test(h) && /height: 18/.test(h)
    && /borderRadius: 4/.test(h) && /borderWidth: 3/.test(h)
    && /borderColor: '#fff'/.test(h) && /backgroundColor: color/.test(h),
    'D-297：四角视觉为 18×18 白边 3px 圆角 4 + 半透明色底（居中于角，颜色由调用方传）')
  c.ok(!/const thick = isEdge \? 14 : 22/.test(h) && !/width: isEdgeH \? 30 : thick/.test(b),
    '旧的 30×14 / 14×30 粗描边长条须已移除')
  c.ok(/BOX_DRAG_HANDLES\.map\(\(handle\) => \{/.test(h), '手柄仍按 BOX_DRAG_HANDLES 全集渲染（四角 + 四边）')
  c.ok(/onTouchStart=\{\(e\) => onStart\(handle, e\)\}/.test(h), '手柄起手在热区上绑定 onStart(handle, e)')
  c.ok(/<BoxDragLayer[\s\S]{0,300}color="rgba\(16, 185, 129, 0\.9\)"[\s\S]{0,200}onDragStart=\{\(mode: BoxDragMode, e: any\) => onDragStart\(activeGroup, segIdx, mode, e\)\}/.test(b),
    '题目手势层须用共享 BoxDragLayer 并传品牌绿手柄色')
  c.ok(/<BoxHandles[\s\S]{0,160}color="rgba\(37, 99, 235, 0\.9\)"[\s\S]{0,200}onStart=\{\(mode, e\) => onFigDragStart\(entry\.gi, entry\.fi, mode, e\)\}/.test(b),
    '图形框选中手柄须用共享 BoxHandles 并传蓝色手柄色')
  c.ok(/onAdjustBox\?\.\(target\.gi, box, target\.si\)/.test(b), '抬手提交 onAdjustBox(target.gi, box, target.si) 不变')
  c.ok(/if \(mode !== 'move'\) e\?\.stopPropagation\?\.\(\)/.test(h), '手柄起手 stopPropagation 不变')
  c.ok((b.match(/onTouchStart=/g) || []).length === 2,
    'D-305：看板内 onTouchStart 2 处（图形框体 + 手绘加题层）；题目手势层与手柄在共享模块内')
  c.ok((b.match(/catchMove/g) || []).length === 2, 'D-305：看板内 catchMove 2 处（图形框 + 手绘层；题目层在共享 BoxDragLayer）')
  c.ok(/resizeBoxByEdge\(startBox, mode, ddx, ddy, pageDim, minPx\)/.test(code('src/lib/box-drag.ts')),
    '拖边仍走 resizeBoxByEdge（纯函数与夹紧口径不变）')
})

m.test('A2 边界：纯函数与 recognize 页本次不改（仍走 resizeBoxByEdge / ocrTextForSegments）', (c) => {
  const g = code(GROUPS)
  c.ok(/export function resizeBoxByEdge/.test(g), 'question-box-groups.ts 仍导出 resizeBoxByEdge')
  const r = code(RECOG)
  c.ok(/const handleAutoAdjustBox = \(gi: number, box: BoxRect, segIndex = 0\) => \{/.test(r),
    'recognize 调框函数签名不变（按段写回）')
  c.ok(/const reassigned = ocrTextForSegments\(autoRegions, nextSegs\)/.test(r),
    'recognize 仍按新分段框重划隐藏文字')
  c.ok(/segmentsCropKey\(oldSegs\)/.test(r) && /autoCropCacheRef\.current\.delete\(oldKey\)/.test(r),
    'recognize 仍按旧分段键清裁图缓存')
})

m.test('B1 旧门禁同步：M209 已改热区尺寸断言并新增 D-297 视觉断言', (c) => {
  const m209 = read('server/scripts/verify/modules/209-d296-box-edge-drag-adjust.mjs')
  c.ok(m209.includes('pos\\.marginLeft = -18') && m209.includes('pos\\.marginTop = -18'),
    'M209 须同步边热区负 margin -18')
  c.ok(m209.includes('width: isEdgeH \\? 36 : isEdgeV \\? 24 : 28')
    && m209.includes('height: isEdgeV \\? 36 : isEdgeH \\? 24 : 28'),
    'M209 须同步透明热区尺寸断言')
  c.ok(m209.includes('width: isEdgeH \\? 32 : 3') && m209.includes('D-297'),
    'M209 须补 D-297 边细条视觉断言')
  c.ok(!m209.includes('const thick = isEdge \\? 14 : 22'),
    'M209 旧 30×14 粗条断言须移除')
})

m.test('C1 文档闭环：P-138 六栏 / 台账 D-297 / 报告 / 规则 04 / MEMORY / 手册 v3.5 / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p) && /关联决策：\s*D-297/.test(p), 'P-138 须标已实施并关联 D-297')
  for (const h of ['① 判据', '② 归因', '③ 证据', '④ 算子', '⑤ falsifier', '⑥ 验收断言']) {
    c.ok(p.includes(h), `P-138 缺少六栏「${h}」`)
  }
  c.ok(read(DECISION).includes('## D-297'), 'decision-log.md 须有 D-297 条目')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/18×18/.test(rep) && /32×3/.test(rep) && /未真机/.test(rep),
    '报告须记录手柄尺寸与未真机边界')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-297') && /32×3/.test(r4), '规则 04 须记录 D-297 手柄样式')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-297') && /32×3/.test(mem), 'MEMORY.md 须记录 D-297')
  const srs = read(SRS03)
  c.ok(/v3\.5/.test(srs) && /D-297/.test(srs) && /白边绿底小方块/.test(srs),
    'GK-SRS-03 须升版 v3.5 并写手柄样式')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/白边绿底小方块/.test(s) && /白色细条/.test(s), `${label} 须写明手柄外观`)
  }
})

export default m
