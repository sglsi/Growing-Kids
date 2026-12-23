// 模块 85：D-118 / P-039 首页与复习本「失败显示暂无」错误态（L1 呈现层，不改学习行为）
//
// 背景（思傅 2026-11-21）：首页/复习本加载失败时，原来只 toast 后撤骨架，
// 列表为空就落到「收件箱/复习本还是空的」——失败被伪装成「暂无」，
// 与 D-111「开关按了没反应」同源：用户以为数据丢了。
// 本模块锁住修法契约，防回退：
//   C1 组件层：EmptyState 有 error 分支（红标题+重试），AsyncBoundary 优先级 error>loading>empty；
//   C2 首页：load 有 loadError 状态机（开始清/成功清/失败且无数据才置），空分支前先判 loadError；
//   C3 复习本：同上，重试回调带当前筛选参数；
//   C4 边界：有缓存/旧列表时静默保留的历史权衡不变（不得一失败就盖列表）；
//   C5 立项同步：提案 P-039 + 台账 D-118。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M85', 'D-118 首页/复习本加载失败显式错误态')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))
const HOOK = 'src/lib/use-inbox-list.ts'

m.test('C1 反馈组件：EmptyState error 分支 + AsyncBoundary 优先级', async (c) => {
  const es = read('src/components/ui/feedback/empty-state.tsx')
  c.ok(/error\?: boolean/.test(es), 'EmptyState 须有 error prop')
  c.ok(/error \? 'text-destructive'/.test(es), 'error 态标题须用 destructive 色（非伪装空态）')
  c.ok(/actionLabel && onAction/.test(es), '错误态须能渲染重试动作')
  const ab = read('src/components/ui/feedback/async-boundary.tsx')
  const iErr = ab.indexOf('if (errorMsg)'), iLoad = ab.indexOf('if (loading)'), iEmpty = ab.indexOf('if (empty)')
  c.ok(iErr >= 0 && iErr < iLoad && iLoad < iEmpty, '优先级须 error > loading > empty > content')
})

m.test('C2 首页：loadError 状态机 + 空态前判错', async (c) => {
  const s = read('src/pages/index/index.tsx')
  c.ok(/const inboxList = useInboxList<TimelineItem>\(\)/.test(s) && /const loadError = inboxList\.loadError/.test(s),
    '首页须接入共享 useInboxList 的 loadError 状态（D-309）')
  const hook = read(HOOK)
  c.ok(/const \[loadError, setLoadError\] = useState\(false\)/.test(hook), '共享 hook 须有 loadError 状态')
  c.ok(/setLoadError\(false\)/.test(hook), '加载开始/成功须清错误标记')
  c.ok(/if \(!hadCache\) \{[\s\S]{0,160}if \(itemsRef\.current\.length === 0\) setLoadError\(true\)/.test(hook),
    '仅「无缓存且无列表数据」才置错（有缓存静默保留）')
  c.ok(/\) : loadError \? \([\s\S]{0,400}title="加载失败"[\s\S]{0,200}actionLabel="重试"[\s\S]{0,160}onAction=\{\(\) => void load\(/.test(s),
    '空态分支前须先渲染错误态卡片（带重试）')
  c.ok(/收件箱还是空的/.test(s), '真空文案仍保留（错误态不吞掉真 air 态）')
})

m.test('C3 复习本：loadError 状态机 + 重试带筛选参数', async (c) => {
  const s = read('src/pages/subject/index.tsx')
  c.ok(/const inboxList = useInboxList<TimelineItem>\(\)/.test(s) && /const loadError = inboxList\.loadError/.test(s),
    '复习本须接入共享 useInboxList 的 loadError 状态（D-309）')
  c.ok(/await inboxList\.replace\(\{/.test(s), '复习本 load 须委托共享 hook（错误态由 hook 统一管理）')
  c.ok(/\) : loadError \? \([\s\S]{0,600}title="加载失败"[\s\S]{0,300}subjectId: activeSubject, keyword, tag: activeTag/.test(s),
    '错误态重试须带当前筛选参数（subjectId/keyword/tag）')
  c.ok(/复习本还是空的/.test(s), '真空文案仍保留')
})

m.test('C4 边界：错误态不得覆盖旧列表', async (c) => {
  // 渲染次序：loading ? 骨架 : items.length ? 列表 : loadError ? 错误 : 空态
  // ——旧列表优先于错误态，保证写操作后 silent 刷新失败不塌列表。
  const home = read('src/pages/index/index.tsx')
  const hList = home.indexOf('inbox.length ? (')
  const hErr = home.indexOf('loadError ? (')
  c.ok(hList >= 0 && hErr > hList, '首页：旧列表分支须在错误态之前（不盖旧数据）')
  const subj = read('src/pages/subject/index.tsx')
  const iList = subj.indexOf('items.length ? (')
  const iErr = subj.indexOf('loadError ? (')
  c.ok(iList >= 0 && iErr > iList, '复习本：列表分支须在错误态之前（不盖旧数据）')
})

m.test('C5 立项同步：提案 P-039 + 台账 D-118', async (c) => {
  c.ok(exists('docs/design/method/proposals/P-039-UI修改完善P0-P3全量收敛与反馈层.md'), '须有 P-039 提案')
  const log = read('docs/design/method/decision-log.md')
  c.ok(/## D-118 ·/.test(log), '台账须有 D-118')
})

export default m
