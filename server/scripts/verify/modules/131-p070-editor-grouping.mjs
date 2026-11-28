// 模块 131：编辑器按图示重排 + 智能高清模式独占（P-070 / D-178）
//
// 思傅 2026-11-29 反馈两处与图示不符：
//   ① 左转、右转是同类操作，必须与裁剪同排成组，图示里行1=自动调正/智能高清/裁剪、
//      行2=左转/右转/四角拉框；旧顺序把裁剪放在两转之后 ⇒ 左转掉到行1末尾、右转掉到行2开头，
//      两转被拆到两排。本模块按源码渲染顺序锁死「裁剪在两转之前、两转紧邻」。
//   ② 进入智能高清面板（srPanelOpen）时只显示面板自身功能，上一级裁剪/左转/右转那组让位。
// 两处均为纯前端布局，真机观感仍由思傅验收。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M131', '编辑器按图示重排与智能高清独占（P-070）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const EDITOR = 'src/components/image-editor.tsx'

m.test('A1 裁剪在两转之前、左转右转紧邻同排（按图示）', (c) => {
  const s = read(EDITOR)
  const ui = s.slice(s.indexOf('  return ('))
  const gridStart = ui.indexOf('<View className="flex flex-row flex-wrap mb-2">')
  const gridEnd = ui.indexOf('</View>', ui.indexOf('enableSaveToInbox', gridStart))
  const grid = ui.slice(gridStart, gridEnd > gridStart ? gridEnd : gridStart + 3000)

  const posCrop = grid.indexOf("framing ? handleConfirmCrop : enterFraming")
  const posLeft = grid.indexOf('handleRotate(-1)')
  const posRight = grid.indexOf('handleRotate(1)')
  const posQuad = grid.indexOf("cornerMode === 'quad' ? confirmQuad : toggleCornerMode")

  c.ok(posCrop > -1 && posLeft > -1 && posRight > -1, '裁剪/左转/右转三个入口都在网格里')
  c.ok(posCrop < posLeft, `裁剪必须排在左转之前（图示行1第3格），实际 crop=${posCrop} left=${posLeft}`)
  c.ok(posLeft < posRight, `左转必须紧邻在右转之前（同排第1、2格），实际 left=${posLeft} right=${posRight}`)
  c.ok(posRight < posQuad, '两转必须在四角拉框之前，构成行2=左转/右转/四角拉框')
  // 左转 handle 到右转 handle 之间只允许右转 View 自身那 1 个 w-1/3；
  // 若中间插了第三格（裁剪/其它），计数会变成 2 ⇒ 两转被拆排。
  const between = grid.slice(posLeft, posRight)
  const cellCount = (between.match(/w-1\/3/g) || []).length
  c.ok(cellCount === 1, `左转与右转之间不得插入第三格，区间内 w-1/3 应恰好 1 个（右转自身），实际 ${cellCount}`)
  c.ok(/P-070 按思傅给的图示重排/.test(ui), '改动须有决策锚点')
})

m.test('A2 智能高清面板打开时上一级按钮组让位', (c) => {
  const s = read(EDITOR)
  const ui = s.slice(s.indexOf('  return ('))
  const gridStart = ui.indexOf('<View className="flex flex-row flex-wrap mb-2">')
  const guard = ui.slice(Math.max(0, gridStart - 60), gridStart)
  c.ok(/\{!srPanelOpen && \(\s*$/.test(guard), `按钮组必须由 !srPanelOpen 守门（面板打开即让位），实际=${JSON.stringify(guard.slice(-60))}`)
  c.ok(!/正在智能高清 ·/.test(ui), '不让位后新增 text-xs 提示会触发 V3 门禁——面板自身已有「智能高清」标题，无需重复提示')
  // 面板仍自带取消/确定，不让位后丢失出口
  const panel = ui.slice(ui.indexOf('{srPanelOpen && ('))
  c.ok(/onClick=\{cancelEnhancePanel\}/.test(panel), '智能高清面板取消出口仍在')
  c.ok(/onClick=\{onConfirmEnhance\}/.test(panel), '智能高清面板确定出口仍在')
  c.ok(/<RotateCcw size=\{20\} color=\{INK\} \/>/.test(ui) && /<RotateCw size=\{20\} color=\{INK\} \/>/.test(ui), '两转图标仍是同款墨色圆底，未回退')
})
export default m
