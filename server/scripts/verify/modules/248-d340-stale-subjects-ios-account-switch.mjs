// 模块 248：D-340 iOS 复习本改学科「显示成功实则未分类」（跨账号陈旧学科 state）
//
// 根因链（思傅 2026-12-27 反馈，生产日志实证）：
//   1) iOS 微信 tab 页实例常驻内存：登录/切号不重建复习本页面，页面级 subjects state
//      还留着登录前匿名账号的学科列表；
//   2) 复习本 init() 的 subsTask 原先有 `if (subjects.length > 0) return` 一次拉取守卫
//      ⇒ 登录合并同名学科并删掉匿名学科行（D-230）后，旧 state 里全是已删除 id；
//   3) 选旧学科 → PUT /api/timeline/:id 传旧 id → 后端 resolveSubject 按 M03 口径
//      **静默降级为 null**（200 返回 subject_id:null，仅打 WARN「学科 id 不可用」）；
//   4) 前端拿 200 就按 sub.name 报「已归为「数学」」⇒ 用户看到成功，实际落库未分类。
//   首页正常是因为首页 load() 每次无条件 fetchSubjects；安卓无此现象是页面被重建掩盖了。
//
// 锁死四件事：
//   · 复习本 subjects 每次显示都后台刷新（⛔ 不得再出现「非空即跳过」）；
//   · 首页/复习本改分类必须比对服务端返回的 subject_id（降级 ⇒ 失败提示 + 刷新列表）；
//   · 识别页 ensureSubjects/refreshSubjects 同样不得按非空短路；
//   · 台账 D-340 在场。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M248', 'D-340 跨账号陈旧学科 state：复习本刷新 + 写后按返回值判成败')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const bare = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const SUBJECT = 'src/pages/subject/index.tsx'
const INDEX = 'src/pages/index/index.tsx'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const LOG = 'docs/design/method/decision-log.md'

m.test('D-340：复习本 subjects 每次显示都拉新（⛔ 一次拉取守卫）', async (c) => {
  const src = bare(SUBJECT)
  const s = src.indexOf('const subsTask = (async () => {')
  const e = src.indexOf('const sumTask', s)
  c.ok(s > 0 && e > s, '须存在 init 的 subsTask')
  const task = s > 0 && e > s ? src.slice(s, e) : ''
  c.ok(!/subjects\.length\s*>\s*0\)\s*return/.test(task),
    '🔴 复习本 subsTask 不得再用「subjects 非空就 return」短路（iOS tab 页常驻会留旧账号学科）')
  c.ok(/fetchSubjects\(\)/.test(task) && /setSubjects\(subs\)/.test(task),
    '每次显示都须 fetchSubjects 并回写 state')
  c.ok(/cacheSet\('subj:list', subs\)/.test(task), '刷新后须回写 subj:list 缓存')
})

m.test('D-340：复习本改分类以服务端返回 subject_id 为准（失效不得报成功）', async (c) => {
  const src = bare(SUBJECT)
  const s = src.indexOf('const applySubject = async (sub: Subject | null) => {')
  const e = src.indexOf('const handleMoreRemoveReview', s)
  c.ok(s > 0 && e > s, '须存在复习本 applySubject')
  const fn = s > 0 && e > s ? src.slice(s, e) : ''
  c.ok(/const updated = await updateTimeline\(/.test(fn), '须接住 updateTimeline 返回值')
  c.ok(/updated\.subject_id !== sub\.id/.test(fn),
    '🔴 传了非空学科却返回 null（M03 静默降级）必须识别，不能按 sub.name 报成功')
  c.ok(/所选分类已失效/.test(fn), '降级须给失败提示')
  c.ok(/fetchSubjects\(\)/.test(fn) && /setSubjects\(subs\)/.test(fn),
    '降级后须立刻刷新学科列表，清掉陈旧 state')
})

m.test('D-340：首页改分类同样以服务端返回值为准', async (c) => {
  const src = bare(INDEX)
  const s = src.indexOf('const applySubject = async (sub: Subject | null) => {')
  const e = src.indexOf('const openMore', s)
  c.ok(s > 0 && e > s, '须存在首页 applySubject')
  const fn = s > 0 && e > s ? src.slice(s, e) : ''
  c.ok(/const updated = await updateTimeline\(/.test(fn), '须接住 updateTimeline 返回值')
  c.ok(/degraded = !!sub && updated\.subject_id !== sub\.id/.test(fn),
    '须比对返回 subject_id 识别降级（防兜底逻辑失灵）')
  c.ok(/所选分类已失效/.test(fn) && /fetchSubjects\(\)/.test(fn),
    '降级须提示并刷新学科列表')
})

m.test('D-340：识别页不再按「subjects 非空」跳过刷新', async (c) => {
  const src = bare(RECOGNIZE)
  c.ok(!/subjects\.length\s*>\s*0/.test(src),
    '⛔ 识别页不得再有「subjects 非空即跳过」守卫（旧账号学科 id 不能用于写入）')
  c.ok(/const refreshSubjects = async/.test(src), '须有 refreshSubjects 每次现拉')
  c.ok(/void refreshSubjects\(\)/.test(src), '挂载即无条件刷新（不因已加载跳过）')
  c.ok(/const ensureSubjects = async \(\): Promise<Subject\[\]> => refreshSubjects\(\)/.test(src),
    'ensureSubjects 须委托 refreshSubjects（写前现拉，不用旧 state）')
})

m.test('D-340：台账在场并写明 iOS 常驻页原则', async (c) => {
  const log = read(LOG)
  c.ok(/## D-340/.test(log), 'decision-log 须有 D-340')
  c.ok(/常驻|跨账号|陈旧/.test(log), '须记录跨账号陈旧 state 根因')
})

export default m
