// 模块 249：D-341 iOS 复习本从详情返回「跳到列表最后」（返回路径未对齐首页）
//
// 现象（思傅 2026-12-27 真机）：iOS 复习本进入题目详情 → 返回本层，界面跳到列表最后；
// 首页正常、安卓正常。
//
// 根因（复习本与首页返回路径的 3 处缺口）：
//   1) 复习本 load() 从未传 pages → 每次 init()/返回都只重拉第 1 页（首页 D-268 用
//      `pages: inboxPageRef.current` 保住已翻页数）；
//   2) 复习本返回时非 silent → loading 骨架替换列表（ScrollView 内容塌缩），
//      残留的旧 scrollTop 在 iOS 被钳到最大 ⇒ 看起来「跳到最后/底部」；
//   3) 复习本 scrollToItemById 只量一次、滚到题顶，节点未就绪即放弃（首页 D-289 已
//      改为「锚点偏移 + 节点未就绪重试 + 连续稳定轮次」闭环，并被手指触摸取消）。
//
// 锁死：复习本返回与首页同口径（pages 保翻页 / 返回静默 / 闭环恢复 / 触摸与隐藏取消）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M249', 'D-341 复习本详情返回滚动还原（对齐首页：保翻页 + 静默 + 闭环）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const bare = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const SUBJECT = 'src/pages/subject/index.tsx'
const INDEX = 'src/pages/index/index.tsx'
const LOG = 'docs/design/method/decision-log.md'

m.test('D-341：复习本 load 透传 pages，init 保翻页数并在返回时静默刷新', async (c) => {
  const src = bare(SUBJECT)
  c.ok(/const \{ subjectId, keyword: kw, tag, page: p = 1, pages, since, silent \} = opts/.test(src),
    '复习本 load 须接 pages 参数')
  c.ok(/await inboxList\.replace\(\{[\s\S]{0,900}\bpages,/.test(src),
    'replace 须收到 pages（否则返回时列表缩回第 1 页）')
  c.ok(/pages:\s*inboxList\.pageRef\.current\s*\|\|\s*1/.test(src),
    'init 的列表加载须传 pages: inboxList.pageRef.current（与首页同口径）')
  c.ok(/const restoring = !!pendingRestoreIdRef\.current/.test(src) && /silent:\s*restoring/.test(src),
    '从详情返回的那次加载须静默（⛔ 骨架屏塌缩把 iOS 滚动位清掉）')
})

m.test('D-341：复习本返回滚动改闭环（锚点偏移 + 节点未就绪重试 + 稳定轮次）', async (c) => {
  const src = bare(SUBJECT)
  c.ok(/RESTORE_MAX_ATTEMPTS\s*=\s*25/.test(src) && /RESTORE_STABLE_ROUNDS\s*=\s*3/.test(src) && /RESTORE_SETTLE_MS\s*=\s*180/.test(src),
    '须与首页同参数（25 次 / 稳定 3 轮 / 180ms）')
  c.ok(/const scrollToItemById = \(id: string, anchor = restoreAnchorRef\.current, attempt = 0, stable = 0\)/.test(src),
    'scrollToItemById 须为带锚点/重试/稳定轮次的闭环')
  c.ok(/const delta = \(it\.top - sv\.top\) - anchor/.test(src),
    '须按「离开时的视觉偏移」还原（不是滚到题顶）')
  c.ok(/if \(!so \|\| !sv \|\| !it[\s\S]{0,220}RESTORE_SETTLE_MS\)/.test(src),
    '节点未渲染/高度为 0 时须重试而不是直接放弃')
  c.ok(/leaveScrollTopRef\.current = scrollRef\.current/.test(src) && /restoreAnchorRef\.current = Math\.max\(0, Math\.round\(offset\)\)/.test(src),
    'handleOpen 离开前须记录原始 scrollTop 与目标题视觉偏移')
  c.ok(/if \(leaveScrollTopRef\.current > 0\) setScrollTop\(leaveScrollTopRef\.current\)/.test(src),
    'useDidShow 须先还原离开时的原始滚动位')
})

m.test('D-341：恢复过程可被用户手势/离开页面取消，不跟用户抢滚动条', async (c) => {
  const src = bare(SUBJECT)
  c.ok(/useDidHide\(\(\) => \{\s*restoreCancelledRef\.current = true/.test(src),
    'useDidHide 须取消恢复闭环')
  c.ok(/id="list-scroll"[\s\S]{0,300}onTouchStart=\{\(\) => \{\s*restoreCancelledRef\.current = true/.test(src),
    '列表滚动区触摸须取消恢复闭环')
  c.ok(/if \(restoreCancelledRef\.current\) return/.test(src),
    '闭环每轮须检查取消标记')
})

m.test('D-341：首页同口径机制仍在（防复习本对齐后首页被回退）', async (c) => {
  const idx = bare(INDEX)
  c.ok(/pages:\s*inboxPageRef\.current/.test(idx), '首页仍须传 pages 保翻页')
  c.ok(/leaveScrollTopRef\.current > 0\) setScrollTop\(leaveScrollTopRef\.current\)/.test(idx),
    '首页仍须先还原原始滚动位')
})

m.test('D-341：台账在场', async (c) => {
  const log = read(LOG)
  c.ok(/## D-341/.test(log), 'decision-log 须有 D-341')
})

export default m
