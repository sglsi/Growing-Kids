// 模块 89：D-125 / P-043 操作草稿续接 + 边缘手势安全带（L1 前端体验层）
//
// 绑定思傅 2026-11-21 14:24 报障：裁剪时左滑移动裁剪框被系统判成「返回」、直接退出小程序，
// 再进来之前的操作全要重来一遍。两项诉求：①回来能接着做 ②能不能别被误判成退出。
//
// 锁的是契约，不锁实现细节：
//   C1 草稿层：版本/过期/体积保护齐全，写失败不抛；
//   C2 录入页：进页面恢复 + 防抖自动存 + 顶部明示（不悄悄恢复）+ 保存成功必须清（防重复入库）；
//   C3 边缘安全带：屏幕左右边缘起手不接管拖拽、就地提示（不硬抢系统手势），
//      且画布左右留白让「框线」本身站在手势带之外（D-126）；
//   C4 边界与诚实：平台限制写进代码注释（disableSwipeBack 自微信 7.0.5 失效、
//      enableAlertBeforeUnload 仅 Android），判定层/排程未被本轮改动。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M89', 'D-125 草稿续接与边缘手势安全带')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 草稿层：版本/过期/体积/静默失败', async (c) => {
  const s = read('src/lib/op-draft.ts')
  c.ok(/export function saveDraft/.test(s) && /export function loadDraft/.test(s) && /export function clearDraft/.test(s), '须有 存/读/清 三个入口')
  c.ok(/box\.v !== v/.test(s), '版本不符必须当作没有（旧结构不许把页面打崩）')
  c.ok(/DEFAULT_MAX_AGE_MS/.test(s) && /Date\.now\(\) - box\.at > maxAgeMs/.test(s), '须有过期判断')
  c.ok(/800 \* 1024/.test(s), '须有单 key 体积保护（Storage 上限 1MB）')
  c.ok(/catch \(e\) \{[\s\S]{0,120}return false/.test(s), '写失败必须静默返回 false，不许抛')
})

m.test('C2 录入页：恢复 + 自动存 + 明示 + 保存后清', async (c) => {
  const s = read('src/pages/recognize/index.tsx')
  c.ok(/loadDraft<RecogDraft>/.test(s), '进页面须读草稿')
  c.ok(/draftRestoredRef/.test(s), '恢复只允许跑一次（防重复覆盖用户新操作）')
  c.ok(/boardIdRef\.current = pages\.reduce/.test(s) && /splitQIdRef\.current = restoredQs\.reduce/.test(s),
    '恢复后 id 游标须推到最大值（来源页 + 区域题），避免新增撞 key')
  c.ok(/}, 400\)/.test(s) && /saveDraft\(RECOG_DRAFT_KEY/.test(s), '须防抖自动存草稿')
  c.ok(/已恢复上次未完成的录入/.test(s) && /handleDiscardDraft/.test(s), '恢复必须有明示 + 一键丢弃（不搞悄悄恢复）')
  const clears = (s.match(/clearDraft\(RECOG_DRAFT_KEY\)/g) || []).length
  c.ok(clears >= 4, `保存成功后必须清草稿（防把已入库的题再"恢复"出来重存），实得 ${clears} 处`)
  c.ok(/savedDraftsRef/.test(s), '「另存 Word」须用保存前钉住的快照（state 已清空）')
})

m.test('C3 边缘安全带走起手：不硬抢系统手势', async (c) => {
  const s = read('src/components/image-editor.tsx')
  // D-126：原来的断言锁死字面值 22 且只锁左边缘 —— 安卓实测抬到 30 且左右对称后必然假失败。
  // 改为锁「有安全带常量且不小于主流 ROM 边缘带」「左右两侧都守」「画布内移让框线出带」。
  const guard = s.match(/const EDGE_GUARD_PX = (\d+)/)
  c.ok(!!guard, '须定义边缘安全带宽度')
  c.ok(guard && Number(guard[1]) >= 28, `安全带须覆盖主流安卓边缘手势带（≥28px），实得 ${guard ? guard[1] : '缺失'}`)
  c.ok(/if \(t\.clientX <= EDGE_GUARD_PX \|\| t\.clientX >= winW - EDGE_GUARD_PX\)/.test(s), 'onTouchStart 须左右两侧都在该带内不接管（安卓两侧边缘都能返回）')
  c.ok(/贴屏幕左右边缘拖会被系统当成返回/.test(s), '贴边起手须就地提示一次（把平台限制变成可规避的操作）')
  c.ok(/lastEdgeTipAt/.test(s) && /8000/.test(s), '提示须节流，避免连续弹')
  // 画布留白：框线所在的屏幕位置必须离开手势带，否则「抓框线」这一步就落在带内。
  // 注意不能改成缩 crop —— 默认全图 {0,0,1,1}（D-084）会被强制裁边，那是更严重的回归。
  const pad = s.match(/const EDGE_SAFE_PADDING = (\d+)/)
  c.ok(!!pad && guard && Number(pad[1]) > Number(guard[1]), `画布左右留白须大于起手拦截阈值，实得 ${pad ? pad[1] : '缺失'}`)
  c.ok(/(?:sys\.windowWidth|win\.width) - EDGE_SAFE_PADDING \* 2/.test(s), '可用宽度须同步扣掉左右留白（否则图片算宽、溢出容器）')
  c.ok(/paddingLeft: EDGE_SAFE_PADDING, paddingRight: EDGE_SAFE_PADDING/.test(s), '预览画布须真正应用左右留白')
  c.ok(/DEFAULT_CROP: Rect = \{ x: 0, y: 0, w: 1, h: 1 \}/.test(s), '默认裁剪框仍须是全图（不许用缩裁剪框的办法换手势，D-084）')
})

m.test('C4 边界与诚实：平台限制写明，判定层未动', async (c) => {
  const lg = read('src/lib/leave-guard.ts')
  c.ok(/disableSwipeBack/.test(lg) && /7\.0\.5/.test(lg), '须写明 disableSwipeBack 自 7.0.5 起失效（不许对用户过度承诺）')
  c.ok(/仅 Android 生效/.test(lg), '须写明 enableAlertBeforeUnload 只对 Android 生效')
  c.ok(/LEAN_INTERVALS = \[7, 28\]/.test(read('server/src/timeline/review.ts')), '排程间隔常量仍在（本轮不碰排程）')
  c.ok(fs.existsSync(path.join(ROOT, 'server/src/shared/question-match.ts')), '判定层文件仍在')
  // 服务端一行没动：草稿只在本机 Storage 里，绝不参与入库口径
  c.ok(!/op-draft|leave-guard/.test(read('server/src/timeline/timeline.service.ts')), '服务端不得引用前端草稿模块（草稿不落库）')
})

export default m
