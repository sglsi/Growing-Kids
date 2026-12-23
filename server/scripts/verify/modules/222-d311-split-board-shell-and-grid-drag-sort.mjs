// 模块 222：D-311 看板壳与网格拖拽共享（split-board-shell + useGridDragSort）（P-150）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   按《模块化差距排查分析报告-20261223》整改顺序第 4 项「看板与拖拽」实施：
//   两个分题看板（auto-split-board / split-region-board）的几何、展示盒、卡片、chip、
//   横向页签条、框定位同构；page-sort-manager 与 library 多图合成的网格长按拖拽各写一份。
//   手势层（box-gesture）已共享，本轮再往上抽一层机制。
//
// ── 基准侧核对（报告 §零 P0-1 / P0-6）────────────────────────────────────────
//   P0-1 以 auto-split-board 为基准（功能超集 D-294/298/299/306），把 split 的 5 个分题回调
//        （onAddQuestion/onAddRegion/onDeleteQuestion/onRenameQuestion/onDeleteRegion）与
//        页签条 paddingY=2、font-semibold 保留在 split 看板；⛔ 以 split 抽壳。
//   P0-6 以 page-sort-manager 为基准（D-068 四项齐），合并前 diff library 4 处 onTouchEnd 无漏修；
//        library 专属（页混合/横图/待恢复区/maxPages/maxAddedImages/移入即暂存/enabled:!confirmed）
//        与 manager 专属（onAddImages/↑↓/切页）保留；library 本地 moveItem 换回 doc-pages#movePageItem。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 看板壳契约：useBoardStage（measureImageSize ⛔getImageInfo）/ boxRectStyle(minSide 10) /
//      BoardCard(Card 壳 + titleClass) / ActionChip(opacity disabled ? 0.5 : 1) /
//      BoardTabs(ScrollView scrollX + chip 样式 + paddingY 可调 + 空不渲染) / BoardStage(相对定位舞台)
//   A2 两看板接入与差异：auto（BoardCard 默认 font-medium / 手绘 6 / onSelectGroup / onAction 保留）、
//      split（font-semibold / paddingY={2} / 5 个分题回调 / liveBoxFor / 颜色 / untouched 保留 / 无 RegionChip）
//   A3 grid-drag.ts 真跑：hitCellIndex 命中 / 间隙最近中心 / 远处 -1 / 空数组 -1
//   A4 useGridDragSort 契约：selector/count/enabled/onMove/logTag、selectAll(selector)、dragActiveRef 去重、
//      clientX||pageX、rects 数量不符补量、longPressAtRef 400ms 吞 tap、endDrag 先 setDragging(false)、
//      handleCellClick 返回 boolean、enabled 守卫、vibrateShort 失败不阻塞
//   A5 两调用方差异：manager（'.page-sort-cell' / movePageItem / previewImage / 已选第 N 页 / ↑↓）、
//      library（'.compose-cell' / enabled !confirmed / moveCompose / setPreviewIndex / 待恢复区保留）
//   B1 旧门禁同步：M195/M196/M214/M215/M52/M86 含 D-311 并指向共享模块；离线 run-library-d068.cjs 引用 grid-drag
//   C1 文档闭环：P-150 / 台账 D-311 / 报告 / 规则 04 / MEMORY / 当日日志

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M222', 'D-311 看板壳与网格拖拽共享（split-board-shell + useGridDragSort，P-150）')

const ROOT = path.resolve(process.cwd(), '..')
const SHELL = 'src/components/split-board-shell.tsx'
const PURE = 'src/lib/grid-drag.ts'
const HOOK = 'src/lib/use-grid-drag-sort.ts'
const AUTO = 'src/components/auto-split-board.tsx'
const SPLIT = 'src/components/split-region-board.tsx'
const MGR = 'src/components/page-sort-manager.tsx'
const LIB = 'src/pages/library/index.tsx'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
// 只去「整行注释」：避免字符串里的 /* 被当块注释开头吞掉正文
const stripComments = (s) => s.replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '').replace(/^[ \t]*\/\/[^\n]*$/gm, '')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

/** 把零依赖 .ts 纯函数文件转成 CommonJS 后真执行（grid-drag 契约用真跑而非正则） */
function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const src = read(rel)
  const js = ts.transpileModule(src, {
    compilerOptions: { module: 1, target: ts.ScriptTarget.ES2020, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-m222-${tag}.cjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  delete require.cache[require.resolve(out)]
  return require(out)
}

m.test('A1 看板壳契约：useBoardStage / boxRectStyle / BoardCard / ActionChip / BoardTabs / BoardStage', (c) => {
  c.ok(exists(SHELL), 'src/components/split-board-shell.tsx 缺失')
  const raw = read(SHELL)
  const s = stripComments(raw)
  for (const exp of ['useBoardStage', 'boxRectStyle', 'BoardCard', 'ActionChip', 'BoardTabs', 'BoardStage']) {
    c.ok(new RegExp(`export function ${exp}\\b`).test(s), `须导出 ${exp}`)
  }
  c.ok(/export interface BoardStageGeometry/.test(s) && /export interface BoardTabItem/.test(s),
    '须导出 BoardStageGeometry 与 BoardTabItem 类型')
  // 几何：量自然尺寸走 measureImageSize（D-229），⛔ getImageInfo
  c.ok(/export function useBoardStage\(imageSrc: string, page\?: \{ w: number; h: number \}\): BoardStageGeometry/.test(s),
    'useBoardStage 签名须 (imageSrc, page?) => BoardStageGeometry')
  c.ok(/measureImageSize\(imageSrc\)/.test(s), 'useBoardStage 须用 measureImageSize 量自然尺寸')
  c.ok(!/getImageInfo/.test(s), '看板壳不得裸调 getImageInfo（D-229 webp 量不到）')
  c.ok(/Math\.max\(240, getWindowSize\(\)\.width - 64\)/.test(s), '展示盒宽须为 Math.max(240, 窗宽-64)')
  c.ok(/nat\.w > 0 && nat\.h > 0 \? nat\.h \/ nat\.w : page && page\.w > 0 && page\.h > 0 \? page\.h \/ page\.w : 0\.75/.test(s),
    'aspectH 须按 自然比例 → page 比例 → 0.75 回退')
  c.ok(/const dispH = Math\.round\(dispW \* aspectH\)/.test(s), 'dispH 须 Math.round(dispW * aspectH)')
  c.ok(/const sx = pw > 0 \? dispW \/ pw : 0/.test(s) && /const sy = ph > 0 \? dispH \/ ph : 0/.test(s),
    'sx/sy 须按 pw/ph 换算且除零保护')
  c.ok(/const canPlace = !!imageSrc && pw > 0 && ph > 0/.test(s), 'canPlace 须要求有图且 pw/ph > 0')
  c.ok(/return \{ dispW, dispH, pw, ph, sx, sy, canPlace \}/.test(s), 'useBoardStage 须返回 7 个字段')
  // 框定位
  c.ok(/export function boxRectStyle\(box: BoxRect, sx: number, sy: number, minSide = 10\)/.test(s),
    'boxRectStyle 须默认 minSide = 10（手绘预览传 6）')
  c.ok(/width: Math\.max\(minSide, Math\.round\(\(box\.x1 - box\.x0\) \* sx\)\)/.test(s)
    && /height: Math\.max\(minSide, Math\.round\(\(box\.y1 - box\.y0\) \* sy\)\)/.test(s),
    '框宽高须 Math.max(minSide, Math.round(…))，不外溢成 0 尺寸')
  c.ok(/left: Math\.round\(box\.x0 \* sx\)/.test(s) && /top: Math\.round\(box\.y0 \* sy\)/.test(s),
    '框 left/top 须 Math.round(x0*sx / y0*sy)')
  // BoardCard
  c.ok(/<Card className="rounded-2xl border-border p-4 mb-4">/.test(s), 'BoardCard 须沿用 Card rounded-2xl border-border p-4 mb-4')
  c.ok(/titleClass = 'block text-sm font-medium text-foreground'/.test(s), 'BoardCard 默认标题 class 须为 font-medium（auto 基准）')
  // ActionChip
  c.ok(/export function ActionChip\(\{[\s\S]{0,200}label,[\s\S]{0,80}onTap,[\s\S]{0,80}danger = false,[\s\S]{0,80}disabled = false/.test(s),
    'ActionChip 须含 label/onTap/danger=false/disabled=false')
  c.ok(/if \(!disabled\) onTap\(\)/.test(s), 'ActionChip 禁用态不得触发 onTap')
  c.ok(/opacity: disabled \? 0\.5 : 1/.test(s), 'ActionChip 禁用态透明度须统一 0.5（RegionChip 0.45 属漂移）')
  c.ok(/height: 34/.test(s) && /borderRadius: 10/.test(s) && /var\(--brand-soft\)/.test(s) && /var\(--brand-line\)/.test(s),
    'ActionChip 样式须为 height 34 / radius 10 / 品牌软底与描边')
  c.ok(/danger \? 'rgba\(168, 50, 31, 0\.06\)' : 'var\(--brand-soft\)'/.test(s)
    && /danger \? 'rgba\(168, 50, 31, 0\.25\)' : 'var\(--brand-line\)'/.test(s),
    'ActionChip danger 配色须保留')
  // BoardTabs
  c.ok(/export function BoardTabs\(\{[\s\S]{0,80}items,[\s\S]{0,80}className = 'w-full mt-2',[\s\S]{0,60}paddingY = 4/.test(s),
    'BoardTabs 须 items/className 默认 w-full mt-2/paddingY 默认 4')
  c.ok(/if \(!items\.length\) return null/.test(s), 'BoardTabs items 为空须返回 null（原序号条无 0 项渲染）')
  c.ok(/<ScrollView scrollX className=\{className\} style=\{\{ whiteSpace: 'nowrap' \}\}>/.test(s),
    'BoardTabs 须 ScrollView scrollX 横向滚动')
  c.ok(/paddingTop: paddingY, paddingBottom: paddingY/.test(s), 'BoardTabs 须支持 paddingY 可调')
  c.ok(/height: 32/.test(s) && /borderRadius: 10/.test(s), '页签 chip 须 height 32 / radius 10')
  c.ok(/backgroundColor: it\.active \? BRAND : '#fff'/.test(s), '页签选中须品牌色 / 未选白底（M86 C2 口径）')
  c.ok(/borderColor: it\.active \? BRAND : '#ece8e0'/.test(s), '页签描边须品牌色 / #ece8e0')
  c.ok(/[\s\S]{0,400}key=\{it\.key\}/.test(s) && /onClick=\{it\.onTap\}/.test(s), '页签项须用 it.key 与 it.onTap')
  // BoardStage
  c.ok(/export function BoardStage\(\{[\s\S]{0,160}id,[\s\S]{0,80}imageSrc,[\s\S]{0,80}dispW,[\s\S]{0,80}dispH/.test(s),
    'BoardStage 须 id/imageSrc/dispW/dispH/children')
  c.ok(/<View id=\{id\} style=\{\{ width: dispW, height: dispH, position: 'relative' \}\}>/.test(s),
    'BoardStage 内盒须相对定位（M86 C2 口径）')
  c.ok(/mode="aspectFit"/.test(s) && /borderRadius: 8/.test(s), 'BoardStage 图片须 aspectFit + borderRadius 8')
  c.ok(/<View className="flex flex-row justify-center">/.test(s), 'BoardStage 外盒须居中')
})

m.test('A2 两看板接入并保留差异：auto 基准 / split 5 回调与字重 paddingY', (c) => {
  const aRaw = read(AUTO)
  const sRaw = read(SPLIT)
  const a = stripComments(aRaw)
  const s = stripComments(sRaw)
  // auto：接入壳 + 保留自身
  c.ok(/from '@\/components\/split-board-shell'/.test(aRaw), '自动分题看板须 import split-board-shell')
  c.ok(/const \{ dispW, dispH, pw, ph, sx, sy, canPlace \} = useBoardStage\(imageSrc, page\)/.test(a),
    '自动分题须 useBoardStage(imageSrc, page)')
  c.ok(/<BoardCard title="拍照自动分题" hint="拍完自动分题并编号">/.test(a),
    '自动分题 BoardCard 须保留标题与提示文案')
  c.ok(/<BoardStage id="auto-split-stage" imageSrc=\{imageSrc\} dispW=\{dispW\} dispH=\{dispH\}>/.test(a),
    '自动分题须走 BoardStage id=auto-split-stage')
  c.ok(/const rect = boxRectStyle\(liveBox, sx, sy\)/.test(a), '自动分题框定位须 boxRectStyle(liveBox, sx, sy)')
  c.ok(/\.\.\.boxRectStyle\(addRect, sx, sy, 6\)/.test(a), '自动分题手绘预览须 boxRectStyle(addRect, sx, sy, 6)（最小边 6）')
  c.ok(/<BoardTabs/.test(a) && /onTap: \(\) => onSelectGroup\(gi\)/.test(a), '自动分题序号条须走 BoardTabs 且点击 onSelectGroup(gi)')
  c.ok(/<ActionChip/.test(a), '自动分题操作条须用共享 ActionChip')
  c.ok(/useBoxDrag[<(]/.test(a) && /useBoxHandDraw[<(]/.test(a) && /<BoxDragLayer/.test(a),
    '自动分题手势层须保留 box-gesture（D-305 不回退）')
  c.ok(/onAction\('edit'/.test(a) && /onAction\('preview'/.test(a) && /onAction\('refine'/.test(a) && /onAction\('delete'/.test(a),
    '自动分题 4 个操作回调须保留')
  // auto：不得残留本地实现
  c.ok(!/measureImageSize\(/.test(a) && !/getImageInfo/.test(a), '自动分题不得再量自然尺寸（已迁 shell）')
  c.ok(!/function ActionChip\b/.test(a), '自动分题不得再定义本地 ActionChip')
  c.ok(!/<ScrollView\b/.test(a) && !/<\/Card>/.test(a), '自动分题不得再手写 ScrollView 页签条 / 裸 Card 收尾（须走 BoardTabs / BoardCard）')
  // split：接入壳 + 保留自身
  c.ok(/from '@\/components\/split-board-shell'/.test(sRaw), '题答分传看板须 import split-board-shell')
  c.ok(/const \{ dispW, dispH, pw, ph, sx, sy, canPlace \} = useBoardStage\(imageSrc, curPage\)/.test(s),
    '题答分传须 useBoardStage(imageSrc, curPage)（多页用 curPage 比例）')
  c.ok(/区域看板（\$\{questions\.length\} 题）/.test(s), '题答分传 BoardCard 标题须保留「区域看板（N 题）」')
  c.ok(/hint="按题号存储框选区域 · 文字隐藏随题保存"/.test(s), '题答分传 BoardCard hint 须保留')
  c.ok(/titleClass="block text-sm font-semibold text-foreground"/.test(s),
    '题答分传标题字重须显式 font-semibold（auto 默认 font-medium 不被覆盖）')
  c.ok(/<BoardTabs[\s\S]{0,120}className="w-full mb-2"[\s\S]{0,80}paddingY=\{2\}/.test(s),
    '题答分传多页页签条须 BoardTabs className=w-full mb-2 paddingY={2}')
  c.ok(/<BoardStage id="split-region-stage" imageSrc=\{imageSrc\} dispW=\{dispW\} dispH=\{dispH\}>/.test(s),
    '题答分传须走 BoardStage id=split-region-stage')
  c.ok(/const rect = boxRectStyle\(box, sx, sy\)/.test(s), '题答分传框定位须 boxRectStyle(box, sx, sy)')
  c.ok(/\.\.\.boxRectStyle\(handDraw\.addRect, sx, sy, 6\)/.test(s), '题答分传手绘预览须最小边 6')
  c.ok(/<ActionChip/.test(s) && !/RegionChip/.test(sRaw), '题答分传操作条须用 ActionChip（RegionChip 全删）')
  c.ok(/circledNumber\(i \+ 1\)/.test(s), '题答分传题号条须保留 circledNumber 序号')
  c.ok(/q\.answerSegments\.length[\s\S]{0,40}题|答\$\{q\.answerSegments\.length\}/.test(s) && /图\$\{q\.figures\.length\}/.test(s),
    '题答分传题号条须保留 ·答N ·图N 角标')
  for (const cb of ['onAddQuestion', 'onAddRegion', 'onDeleteQuestion', 'onRenameQuestion', 'onDeleteRegion']) {
    c.ok(new RegExp(`\\b${cb}\\b`).test(s), `题答分传须保留分题回调 ${cb}（P0-1 5 回调并入）`)
  }
  c.ok(/onSwitchPage\(i\)/.test(s), '题答分传多页切换 onSwitchPage 须保留')
  c.ok(/const liveBoxFor\b|liveBoxFor =/.test(s), '题答分传 liveBoxFor 实时预览框须保留')
  c.ok(/ANSWER_COLOR = '#C2410C'/.test(s) && /FIGURE_COLOR = '#2563EB'/.test(s),
    '题答分传解答/图形配色须保留')
  c.ok(/const renderBox = |renderBox\(/.test(s) && /borderWidth: isRegActive \? 2\.5 : 1\.5/.test(s),
    '题答分传 renderBox 与选中/未选边宽 2.5/1.5 须保留')
  // split：不得残留本地实现
  c.ok(!/measureImageSize\(/.test(s) && !/getImageInfo/.test(s), '题答分传不得再量自然尺寸')
  c.ok(!/function RegionChip\b/.test(s), '题答分传不得再定义本地 RegionChip')
  c.ok(!/<ScrollView\b/.test(s) && !/<\/Card>/.test(s), '题答分传不得再手写 ScrollView 页签条 / 裸 Card 收尾')
})

m.test('A3 grid-drag.ts 纯函数真跑：命中 / 间隙最近中心 / 远处 -1 / 空 -1', (c) => {
  c.ok(exists(PURE), 'src/lib/grid-drag.ts 缺失')
  const s = stripComments(read(PURE))
  c.ok(/export interface GridCellRect/.test(s) && /export interface GridTouchLike/.test(s),
    '须导出 GridCellRect 与 GridTouchLike')
  c.ok(/export function hitCellIndex\(rects: GridCellRect\[\], x: number, y: number\): number/.test(s),
    'hitCellIndex 签名须 (rects, x, y) => number')
  c.ok(!/from '@tarojs|from 'react'/.test(s), 'grid-drag 须零依赖（门禁/离线脚本可直接编译真跑）')
  let mod = null
  try {
    mod = loadTs(PURE, 'grid-drag')
    c.ok(typeof mod.hitCellIndex === 'function', '编译后可调用 hitCellIndex')
  } catch (e) {
    c.ok(false, `编译执行失败：${e.message}`)
  }
  if (mod) {
    const hit = mod.hitCellIndex
    const rects = [
      { left: 0, top: 0, right: 100, bottom: 100 },
      { left: 120, top: 0, right: 220, bottom: 100 },
      { left: 240, top: 0, right: 340, bottom: 100 },
      { left: 0, top: 120, right: 100, bottom: 220 },
    ]
    c.ok(hit(rects, 50, 50) === 0, '矩形内命中：第 1 格 → 0')
    c.ok(hit(rects, 270, 40) === 2, '矩形内命中：第 3 格 → 2')
    c.ok(hit(rects, 110, 50) === 0 || hit(rects, 110, 50) === 1, '格子间隙：按最近中心兜底命中相邻格')
    c.ok(hit([], 10, 10) === -1, '空矩形数组返回 -1（不抛错）')
    c.ok(typeof hit(rects, 9999, 9999) === 'number' && hit([{ left: 0, top: 0, right: 100, bottom: 100 }], 9999, 9999) === -1,
      '单格远处空白返回 -1（超过 1.6 格宽）')
  }
})

m.test('A4 useGridDragSort 契约：量格 / 起拖落位 / 去重 / 吞 tap / 滚动解锁', (c) => {
  c.ok(exists(HOOK), 'src/lib/use-grid-drag-sort.ts 缺失')
  const s = stripComments(read(HOOK))
  c.ok(/export interface GridDragSortParams/.test(s), '须导出 GridDragSortParams')
  for (const f of ['selector: string', 'count: number', 'enabled\\?: boolean', 'onMove: \\(from: number, to: number\\) => void', 'logTag\\?: string']) {
    c.ok(new RegExp(f).test(s), `GridDragSortParams 须含 ${f}`)
  }
  c.ok(/export function useGridDragSort\(params: GridDragSortParams\)/.test(s), '须导出 useGridDragSort(params)')
  c.ok(/const \{ selector, count, enabled = true, onMove, logTag = '\[grid-drag\]' \} = params/.test(s),
    'enabled 默认 true / logTag 默认 [grid-drag]')
  c.ok(/selectAll\(cfgRef\.current\.selector\)\.boundingClientRect\(\)/.test(s),
    'measureCells 须 selectAll(cfgRef.current.selector)（不得写死 .compose-cell / .page-sort-cell）')
  c.ok(/if \(!cfgRef\.current\.enabled\) return/.test(s), 'beginDrag 须受 enabled 守卫（合成复核态禁拖）')
  c.ok(/void Taro\.vibrateShort\(\)\.catch\(/.test(s) && /cfgRef\.current\.logTag/.test(s),
    'vibrateShort 不可用须被 catch 且带 logTag，不阻塞排序')
  c.ok(/dragActiveRef\.current = true/.test(s) && /if \(!dragActiveRef\.current\) return/.test(s),
    'dragActiveRef 须用于防多祖先重复 touchend 造成重复落位')
  c.ok(/if \(dragFrom === null \|\| !dragActiveRef\.current\) return/.test(s), 'updateDragTarget 须先判活跃态')
  c.ok(/ev\.touches\?\.\[0\] \|\| ev\.changedTouches\?\.\[0\]/.test(s), '触摸点须兼容 touches 与 changedTouches')
  c.ok(/typeof t\.clientX === 'number' \? t\.clientX : t\.pageX/.test(s)
    && /typeof t\.clientY === 'number' \? t\.clientY : t\.pageY/.test(s),
    '坐标须兼容 clientX/Y 与 pageX/Y 两种口径')
  c.ok(/if \(!rects\.length \|\| rects\.length !== cfgRef\.current\.count\) \{ measureCells\(\); return \}/.test(s),
    'rects 缺失或数量与 count 不符须现场补量（首次拖动不空转）')
  c.ok(/const hit = hitCellIndex\(rects, x, y\)/.test(s) && /if \(hit >= 0 && hit !== dragTo\) setDragTo\(hit\)/.test(s),
    '落点须走 hitCellIndex 且命中变化才 setDragTo')
  // endDrag：先解锁滚动，再落位，且只落一次
  const endIdx = s.indexOf('const endDrag = () => {')
  c.ok(endIdx > 0, 'endDrag 须存在')
  if (endIdx > 0) {
    const blk = s.slice(endIdx, endIdx + 520)
    c.ok(/setDragging\(false\)/.test(blk) && blk.indexOf('setDragging(false)') < blk.indexOf('if (!dragActiveRef.current) return'),
      'endDrag 须先无条件 setDragging(false)（快按快放也不卡页面滚动）')
    c.ok(/if \(dragTo !== null && dragTo !== dragFrom\)[\s\S]{0,120}cfgRef\.current\.onMove\(dragFrom, dragTo\)[\s\S]{0,60}clearDrag\(\)/.test(blk),
      'endDrag 须仅在拖到别的格子时 onMove 并 clearDrag（长按没动保持待落点）')
  }
  // handleCellClick：boolean 语义 + 400ms 吞 tap
  const hIdx = s.indexOf('const handleCellClick = (index: number): boolean => {')
  c.ok(hIdx > 0, 'handleCellClick 须返回 boolean')
  if (hIdx > 0) {
    const blk = s.slice(hIdx, hIdx + 620)
    c.ok(/Date\.now\(\) - longPressAtRef\.current < 400/.test(blk), '长按补发 tap 吞掉须有 400ms 时间窗')
    c.ok(/return true/.test(blk) && /return false/.test(blk), 'handleCellClick 须区分消费(true)与普通点击(false)')
    c.ok(/if \(index !== dragFrom\) cfgRef\.current\.onMove\(dragFrom, index\)/.test(blk),
      '点目标格落位须 onMove(dragFrom, index)（自己点自己不落位）')
  }
  c.ok(/const onCellTouchStart = \(\) => \{\s*longPressedRef\.current = false\s*\}/.test(s),
    'onCellTouchStart 须清上一轮长按标记')
  c.ok(/export \{ hitCellIndex, type GridCellRect, type GridTouchLike \} from '@\/lib\/grid-drag'/.test(s),
    'hook 须 re-export grid-drag 纯函数与类型')
  for (const ret of ['dragFrom', 'dragTo', 'dragging', 'dragPoint', 'measureCells', 'clearDrag', 'beginDrag', 'updateDragTarget', 'endDrag', 'handleCellClick', 'onCellTouchStart']) {
    c.ok(new RegExp(`\\b${ret}[,}]`).test(s.slice(s.indexOf('return {'))), `useGridDragSort 须返回 ${ret}`)
  }
})

m.test('A5 两调用方差异：manager 基准 / library 合成专属保留 / 无本地重复实现', (c) => {
  const mgr = stripComments(read(MGR))
  const lib = stripComments(read(LIB))
  // manager
  c.ok(/from '@\/lib\/use-grid-drag-sort'/.test(read(MGR)), '页面管理须引入共享 useGridDragSort')
  c.ok(/selector: '\.page-sort-cell'/.test(mgr), "页面管理 selector 须为 '.page-sort-cell'")
  c.ok(/count: pages\.length/.test(mgr), '页面管理 count 须为 pages.length')
  c.ok(/onMove: \(from, to\) => setPages\(\(prev\) => movePageItem\(prev, from, to\)\)/.test(mgr),
    '页面管理落位须走 movePageItem（不得各写一份 moveItem）')
  c.ok(/logTag: '\[page-sort\]'/.test(mgr), "页面管理 logTag 须为 '[page-sort]'")
  c.ok(/if \(handleSortClick\(index\)\) return/.test(mgr) && /Taro\.previewImage/.test(mgr),
    '页面管理普通点击须仍走 Taro.previewImage（先消费调序点击）')
  c.ok(/onTouchStart=\{onCellTouchStart\}/.test(mgr) && /onLongPress=\{\(\) => beginDrag\(idx\)\}/.test(mgr)
    && /onClick=\{\(\) => handleCellClick\(idx\)\}/.test(mgr),
    '页面管理格子须接 onCellTouchStart / beginDrag / handleCellClick')
  c.ok(/scrollY=\{!dragging\}/.test(mgr) && /dragging && dragPoint/.test(mgr),
    '页面管理拖拽期间须锁滚动 + 跟手浮层（M214 A3 口径）')
  c.ok(/已选第 \{dragFrom \+ 1\} 页/.test(mgr), '页面管理「已选第 N 页」提示须保留')
  c.ok(/movePageItem\(prev, dragFrom, dragFrom - 1\)/.test(mgr) && /movePageItem\(prev, dragFrom, dragFrom \+ 1\)/.test(mgr),
    '页面管理 ↑↓ 按钮须保留（manager 专属）')
  c.ok(/onAddImages/.test(mgr), '页面管理加页入口 onAddImages 须保留（manager 专属）')
  c.ok(!/function hitCellIndex/.test(mgr) && !/const measureCells =/.test(mgr) && !/const beginDrag =/.test(mgr)
    && !/interface CellRect/.test(mgr) && !/interface TouchLike/.test(mgr),
    '页面管理不得再保留本地拖拽实现（hitCellIndex/measureCells/beginDrag/CellRect/TouchLike）')
  // library 合成
  c.ok(/from '@\/lib\/use-grid-drag-sort'/.test(read(LIB)), '资料库合成须引入共享 useGridDragSort')
  c.ok(/from '@\/lib\/doc-pages'/.test(read(LIB)) && /movePageItem/.test(lib),
    '资料库合成须复用 doc-pages#movePageItem（D-311 收口本地 moveItem）')
  c.ok(!/const moveItem =/.test(lib), '资料库不得再保留本地 moveItem')
  c.ok(/const moveCompose = \(from: number, to: number\) => setComposeItems\(\(prev\) => movePageItem\(prev, from, to\)\)/.test(lib),
    '资料库 moveCompose 须走 movePageItem')
  c.ok(/selector: '\.compose-cell'/.test(lib) && /count: composeItems\.length/.test(lib), "资料库 selector 须 '.compose-cell' 且 count=composeItems.length")
  c.ok(/enabled: !confirmed/.test(lib), '资料库合成复核态禁拖须经 enabled: !confirmed 传参（D-311 保留）')
  c.ok(/onMove: \(from, to\) => moveCompose\(from, to\)/.test(lib) && /logTag: '\[compose\]'/.test(lib),
    '资料库落位须走 moveCompose 且 logTag=[compose]')
  c.ok(/if \(handleSortClick\(index\)\) return/.test(lib) && /setPreviewIndex\(index\)/.test(lib),
    '资料库普通点击须仍进预览 setPreviewIndex(index)（先消费调序点击）')
  c.ok(/onLongPress=\{\(\) => \{ if \(!confirmed\) beginDrag\(idx\) \}\}/.test(lib),
    '资料库长按起拖须再守一次 !confirmed（复核态不响应长按）')
  c.ok(/scrollY=\{!dragging\}/.test(lib) && /dragging && dragPoint && dragFrom !== null/.test(lib),
    '资料库拖拽须锁滚动 + 跟手浮层保留')
  c.ok(/removedItems/.test(lib) && /const restoreCompose =/.test(lib) && /next\.splice\(Math\.min\(it\.fromIndex, next\.length\), 0,/.test(lib),
    '资料库待恢复区 removedItems/restoreCompose 及其原下标插入须保留（library 专属）')
  c.ok(/const nudgeCompose = \(index: number, delta: number\) => moveCompose\(index, index \+ delta\)/.test(lib),
    '资料库精确 ±1 的 nudgeCompose 须保留')
  c.ok((lib.match(/clearDrag\(\)/g) || []).length >= 3, '资料库须保留 clearDrag 调用点（选图/移除/确认/关合成）')
  c.ok(!/function hitCellIndex/.test(lib) && !/const measureCells =/.test(lib) && !/const beginDrag =/.test(lib)
    && !/interface CellRect/.test(lib) && !/interface TouchLike/.test(lib),
    '资料库不得再保留本地拖拽实现（hitCellIndex/measureCells/beginDrag/CellRect/TouchLike）')
})

m.test('B1 旧门禁与离线脚本同步：M195/M196/M214/M215/M52/M86 + run-library-d068.cjs', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  for (const [f, label] of [
    ['195-d281-auto-split-question-boxes.mjs', 'M195 B2'],
    ['196-d282-auto-box-adjust-and-temp-crop.mjs', 'M196 B3'],
    ['214-d301-doc-editor-page-manager.mjs', 'M214 A3'],
    ['215-d303-split-region-board.mjs', 'M215 A2'],
    ['52-library-folders-and-preview.mjs', 'M52 A8'],
    ['86-p040-recognition-image-first.mjs', 'M86 C2'],
  ]) {
    const s = mod(f)
    c.ok(s.includes('D-311') && (s.includes('split-board-shell') || s.includes('use-grid-drag-sort') || s.includes('grid-drag')),
      `${label} 须同步 D-311 并指向 split-board-shell / use-grid-drag-sort / grid-drag`)
  }
  const m214 = mod('214-d301-doc-editor-page-manager.mjs')
  c.ok(m214.includes('D-311') && m214.includes('page-sort-cell') && m214.includes('use-grid-drag-sort'),
    'M214 A3 须断言页面管理 selector 参数并指向 use-grid-drag-sort')
  const m52 = mod('52-library-folders-and-preview.mjs')
  c.ok(m52.includes('grid-drag.ts') && m52.includes('span * 1.6'), 'M52 A8 须断言纯函数落在 lib/grid-drag.ts')
  const dyn = read('dynamic-tests/run-library-d068.cjs')
  c.ok(dyn.includes("'grid-drag.ts'") && dyn.includes("'folder-tree.ts'"),
    '离线脚本须从 lib/grid-drag.ts + lib/folder-tree.ts 加载纯函数（D-274/D-311 迁出后）')
  c.ok(dyn.includes('放大仅查看；旋转 / 裁剪 / 调整会写入合成结果'), '离线脚本文案断言须对齐 D-279 现行口径')
})

m.test('C1 文档闭环：P-150 / 台账 D-311 / 报告 / 规则 04 / MEMORY / 当日日志', (c) => {
  const proposal = read('docs/design/method/proposals/P-150-看板壳与网格拖拽共享-D311.md')
  c.ok(proposal.includes('P-150') && proposal.includes('D-311') && proposal.includes('falsifier'),
    '提案 P-150 须含编号/决策号/falsifier')
  c.ok(proposal.includes('L1') && proposal.includes('L2') && proposal.includes('L3'), '提案须含 L1/L2/L3 判据')
  c.ok(proposal.includes('SplitBoardShell') || proposal.includes('split-board-shell'), '提案须写明看板壳模块')
  c.ok(proposal.includes('useGridDragSort'), '提案须写明拖拽 hook')
  const dec = read('docs/design/method/decision-log.md')
  c.ok(dec.includes('## D-311') && dec.includes('P-150'), '决策台账须登记 D-311（引用 P-150）')
  const report = read('docs/reports/D-311-看板壳与网格拖拽共享-20261223.md')
  c.ok(report.includes('基准侧核对') && report.includes('M222') && report.includes('未真机'),
    '报告须写明基准侧核对、门禁 M222 与未真机')
  c.ok(report.includes('split-board-shell') && report.includes('useGridDragSort'), '报告须写明共享壳与拖拽 hook')
  const rule = read('.workbuddy/memory/rules/04-接口与前端.md')
  c.ok(rule.includes('D-311') && rule.includes('split-board-shell') && rule.includes('useGridDragSort'),
    '规则 04 须登记 D-311')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(mem.includes('D-311') && mem.includes('useGridDragSort'), 'MEMORY 须登记 D-311')
  const log = read('.workbuddy/memory/2026-12-23.md')
  c.ok(log.includes('D-311') && log.includes('M222'), '当日日志须记录 D-311 与 M222')
})

export default m
