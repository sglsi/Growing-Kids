// 模块 87：D-120 / P-041 多图合成滚动修复 + 加回热区修复（L1 呈现层，不改合成业务）
//
// 绑定思傅 2026-11-21 报障两项：
//   ① 上传多图后底部「开始合成」按钮不显示、界面无法上下移动 → 流程卡死；
//   ② 移除图片进暂存框后点「＋」加回无反应。
// 根因：
//   ① 全屏排序页 ScrollView 只有 flex:1，flex column 下 min-height:auto 被网格撑开，
//      scroll-y 失效且突破 fixed 高度，把底部按钮挤出视口；
//   ② 加回只有 18×18 角标可点（<44px 触控标准），且角标在横向 ScrollView 里点不中。
// 锁住：根容器明确高度 + ScrollView minHeight:0；整块缩略图可点 + 角标纯装饰不双触发。
// 边界：不碰合成业务（doCombine / 页序 / 上传 / 两段确认）、不改判定层/排程。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M87', 'D-120 多图合成滚动与加回热区修复')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 排序页根容器有明确高度（fixed 全屏不被内容撑破）', async (c) => {
  const s = read('src/pages/library/index.tsx')
  // 全屏排序页根容器：position:fixed + height:100vh
  const anchor = s.indexOf('composeVisible && (')
  c.ok(anchor >= 0, '须存在多图合成排序页')
  const seg = s.slice(anchor, anchor + 600)
  c.ok(/position: 'fixed'/.test(seg) && /height: '100vh'/.test(seg), '全屏根容器须有明确 100vh 高度')
  c.ok(/flexDirection: 'column'/.test(seg), '根容器须为纵向 flex')
})

m.test('C2 图片网格 ScrollView 有 minHeight:0（scroll-y 才能生效、底部按钮不被挤出）', async (c) => {
  const s = read('src/pages/library/index.tsx')
  c.ok(/scrollY=\{!dragging\}\s+style=\{\{ flex: 1, minHeight: 0, padding: '12px 16px' \}\}/.test(s),
    '网格 ScrollView 须 flex:1 + minHeight:0（覆盖 flex item 默认 min-height:auto）')
})

m.test('C3 加回热区：整块缩略图可点 + 角标纯装饰不双触发', async (c) => {
  const s = read('src/pages/library/index.tsx')
  const anchor = s.indexOf('已移除 {removedItems.length} 张')
  c.ok(anchor >= 0, '须存在下部暂存框')
  const seg = s.slice(anchor, anchor + 1400)
  c.ok(/width: 56, height: 56/.test(seg), '暂存缩略图须放大到 56×56（≥44px 触控标准）')
  // 父 View 统一承载 restoreCompose 点击
  c.ok(/onClick=\{\(\) => restoreCompose\(it\.id\)\}/.test(seg), '整块缩略图须可点加回')
  // 角标 pointerEvents:none 纯装饰，避免与父级双触发重复加回
  c.ok(/pointerEvents: 'none'/.test(seg), '＋ 角标须为纯装饰（pointerEvents:none），避免双触发')
  c.ok(!/width: 18, height: 18/.test(seg), '旧 18×18 角标热区须退场')
  // 恢复逻辑仍完整回写原位，不多字段丢失
  c.ok(/next\.splice\(Math\.min\(it\.fromIndex, next\.length\)/.test(s), '恢复仍须加回到原位')
})

m.test('C4 同类隐患：OCR 诊断弹层滚动约束 + 已选图删除角标放大', async (c) => {
  const s = read('src/pages/recognize/index.tsx')
  c.ok(/<ScrollView scrollY style=\{\{ flex: 1, minHeight: 0, padding: 16/.test(s),
    'OCR 诊断弹层 ScrollView 须补 flex:1 + minHeight:0（长文本可滚不被裁）')
  // D-303：识别页题答分传缩略图移到区域看板，图形移除角标同样须放大到 28×28
  const board = read('src/components/split-region-board.tsx')
  c.ok(/width: 28,[\s\S]{0,40}height: 28,[\s\S]{0,40}borderRadius: 999/.test(board), '已选图删除角标须放大到 28×28')
})

m.test('C5 边界：合成业务与判定层未被 UI 修复吞掉', async (c) => {
  const s = read('src/pages/library/index.tsx')
  c.ok(/confirmed \? \(\) => void doCombine\(\) : confirmCompose/.test(s), '两段确认（确定→合成）仍在')
  c.ok(/scrollY=\{!dragging\}/.test(s), '拖拽锁滚动仍在')
  c.ok(/if \(confirmed \|\| composeBusy\) return/.test(s), '复核态禁用删除/恢复仍在')
  c.ok(/LEAN_INTERVALS = \[7, 28\]/.test(read('server/src/timeline/review.ts')), '排程间隔常量未动')
  c.ok(fs.existsSync(path.join(ROOT, 'server/src/shared/question-match.ts')), '判定层文件未动')
})

export default m
