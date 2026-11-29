// 模块 133：自动调正不许裁边 + 重置后不得自动重跑（P-071 / D-183）
//
// 思傅 2026-11-29 真机反馈两处：
//   ① 自动调正完成后，边框和贴边文字被裁掉一部分 —— 根因是 `straighten()` 没传
//      `keepFullCanvas`，`dewarpBuffer` 走「按内容包络裁」分支；自动检测出的四角
//      比纸面略内缩（Canny 边缘常落在墨线内侧）就把页边切掉。实测 910×1287 页图
//      内缩 3% 的四角：默认只留 88.3% 像素，keepFullCanvas 留 110%（含 2% 边距）。
//   ② 自动调正效果不理想 → 点「重置」→ 回到原图后又自动调正一次，退不回原状。
//      两条成因都要堵：effect 因 naturalW 变化重放 autoAction；以及在途请求回来覆盖预览。
//
// 本模块为静态契约（源码级），配合 .tmp 实测脚本可复核数值。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M133', '自动调正不裁边 + 重置不重跑（P-071）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const SERVICE = 'server/src/image/image.service.ts'
const EDITOR = 'src/components/image-editor.tsx'

m.test('A1 自动调正：自动检测路径必须保留全画布，手动四角仍按框裁', (c) => {
  const s = read(SERVICE)
  const at = s.indexOf('async straighten(')
  c.ok(at > 0, '找到 straighten() 入口')
  const body = s.slice(at, at + 3200)
  c.ok(
    /keepFullCanvas:\s*!manualCorners/.test(body),
    'straighten() 必须传 keepFullCanvas: !manualCorners——自动检测的四角是机器猜的，裁边会切掉页边框与贴边文字',
  )
  c.ok(/auto:\s*true/.test(body), '自动检测仍开启')
  c.ok(/D-183/.test(body), '改动须有决策锚点 D-183，便于追溯')
  // 手动四角是用户意图，不能一起改成全画布（否则拉框后不裁掉背景）
  // 注：只对「代码」断言，注释里会引用 keepFullCanvas: true 作说明，不能误判
  const codeOnly = body
    .split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
    .join('\n')
  c.ok(!/keepFullCanvas:\s*true/.test(codeOnly), '不得对手动四角也强制全画布：用户拉框就是要按框裁')
})

m.test('A2 自动执行 AI 只跑一次（重置不得重放 autoAction）', (c) => {
  const s = read(EDITOR)
  c.ok(/const autoActionDoneRef = useRef\(''\)/.test(s), '需要 autoActionDoneRef 记住已执行的组合')
  const eff = s.slice(s.indexOf('// 打开后自动执行指定 AI 处理'), s.indexOf('}, [visible, autoAction, naturalW, previewError])'))
  const tokenAt = eff.indexOf('const autoToken =')
  const readyAt = eff.indexOf('if (!naturalW)')
  c.ok(tokenAt > -1 && readyAt > -1, 'effect 内既有就绪判断也有去重令牌')
  c.ok(readyAt < tokenAt, '去重判断必须在「尺寸就绪」之后，否则首帧未就绪会把动作误记成已执行')
  c.ok(/if \(autoActionDoneRef\.current === autoToken\) return/.test(eff), '同一 src|action|框 必须直接返回，不得重放')
  c.ok(/autoActionDoneRef\.current = autoToken/.test(eff), '执行前打标记')
  // 打开新图要清标记，否则第二次打开同一张图不再自动处理
  const openEff = s.slice(s.indexOf('// 打开/换图：复位所有状态并加载'), s.indexOf('}, [visible, src, cropKey])'))
  c.ok(/autoActionDoneRef\.current = ''/.test(openEff), '换图/重新打开必须清空标记，保证下次打开仍按需自动处理')
})

m.test('A3 重置作废在途请求并清 AI 产物态', (c) => {
  const s = read(EDITOR)
  const at = s.indexOf('const handleReset = () => {')
  c.ok(at > 0, '找到 handleReset')
  const body = s.slice(at, at + 1200)
  c.ok(/aiSeqRef\.current \+= 1/.test(body), '重置必须自增 aiSeqRef，作废仍在路上的 AI 请求')
  c.ok(/setAiBusy\(false\)/.test(body), '重置要放开 busy，否则按钮一直转圈')
  c.ok(/hideLoadingSafe\(\)/.test(body), '重置要收掉 loading 遮罩')
  c.ok(/setModeThumbs\(\{\}\)/.test(body), '重置要清掉五模式预览缩略图')
  c.ok(/setEnhanceBase\(''\)/.test(body), '重置要清掉增强底稿')
  c.ok(/setEraseStack\(\[\]\)/.test(body), '重置要清掉去手写步骤栈')
  c.ok(/setSrPanelOpen\(false\)/.test(body), '重置要关掉智能高清面板')
  // 落盘前必须校验代次
  c.ok(/if \(myRun !== aiSeqRef\.current\) \{/.test(s), 'AI 结果落盘（setCurrentSrc）前必须校验代次，作废的那一发不许覆盖预览')
})

m.test('A4 换图同样作废在途请求', (c) => {
  const s = read(EDITOR)
  const openEff = s.slice(s.indexOf('// 打开/换图：复位所有状态并加载'), s.indexOf('}, [visible, src, cropKey])'))
  c.ok(/aiSeqRef\.current \+= 1/.test(openEff), '换图/重开也要作废上一张图在途的 AI 请求')
})

export default m
