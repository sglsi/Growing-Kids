// 模块 83：D-113 标题去学科前缀 + 序号全局按日（L1 显示口径修正）
//
// 背景（思傅 2026-11-20 截图）：卡片已有「数学 ›」学科徽章，标题却显示
// 「未分类 2026-11-20 第1题」——旧口径 nextTitle 把学科写进标题且是入库快照，
// 改学科后不刷新，同一张卡两个口径。D-113 去掉学科前缀，标题与学科解耦。
//
// 本模块锁住：
//   C1 nextTitle 口径：返回 `${day} 第N题`，不含学科名 / 未分类；
//   C2 序号全局按日：countItemsOn 不再按 subject_id 分组，seqCache key 只有 day；
//   C3 清洗脚本同口径：backfill key = 用户+日、标题无学科前缀、∅ 学科无特殊分支；
//   C4 回退护栏：软删计数仍在（不撞号）、批量分配器仍在（不全部第1题）；
//   C5 文档与台账同步：数据库设计说明书 + D-113 台账。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M83', 'D-113 标题去学科前缀+序号全局按日')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const SVC = 'server/src/timeline/timeline.service.ts'
const BACKFILL = 'server/scripts/backfill-titles.mjs'
const DBDOC = 'docs/design/GK-ADD-05-数据库设计说明书.md'
const LOG = 'docs/design/method/decision-log.md'

m.test('C1 nextTitle 返回「日期 第N题」，不含学科前缀', async (c) => {
  const s = read(SVC)
  // 取 nextTitle 函数体窗口
  const i = s.indexOf('private async nextTitle(')
  c.ok(i > 0, '须有 nextTitle 方法')
  const body = s.slice(i, i + 700)
  c.ok(/return `\$\{day\} 第\$\{seq\}题`/.test(body),
    '标题须为 `${day} 第${seq}题`，不带学科')
  c.ok(!/subjectName/.test(body), 'nextTitle 不得再引用学科名')
  c.ok(!/未分类/.test(body), 'nextTitle 不得再写「未分类」前缀')
  c.ok(!/第\$\{seq\}题`/.test(body.replace(/return `\$\{day\} 第\$\{seq\}题`/, '')),
    '不得残留带学科前缀的旧 return')
})

m.test('C2 序号全局按日：不再按 subject_id 分组', async (c) => {
  const s = read(SVC)
  const i = s.indexOf('private async countItemsOn(')
  c.ok(i > 0, '须有 countItemsOn 方法')
  const body = s.slice(i, i + 700)
  c.ok(!/subject_id/.test(body), 'countItemsOn 不得再按 subject_id 过滤（标题已不带学科）')
  c.ok(/\.eq\('user_id', userId\)/.test(body), '仍须按 user_id 隔离')
  // seqCache key 只有 day（不再拼 subjectId）
  const call = s.slice(s.indexOf('private async nextTitle('), s.indexOf('private async countItemsOn('))
  c.ok(/const key = day\b/.test(call), '批量分配器 key 须只有 day')
  c.ok(!/key = `\$\{day\}\|/.test(call), 'key 不得再拼 subjectId')
})

m.test('C3 清洗脚本同口径：用户+日分组、无学科前缀、无未分类分支', async (c) => {
  const b = read(BACKFILL)
  c.ok(/const key = `\$\{r\.user_id\}\|\$\{day\}`/.test(b),
    '回填分组 key 须为用户+日（全局）')
  c.ok(/const title = `\$\{day\} 第\$\{seq\}题`/.test(b), '回填标题须无学科前缀')
  c.ok(!/subject_name/.test(b) && !/left join subjects/.test(b),
    '回填不得再 join subjects 取学科名')
  c.ok(!/'未分类'/.test(b), '回填不得再有「未分类」分支')
  c.ok(/where t\.id = v\.id/.test(b), '仍须按 id 精确更新（不误伤其它列）')
})

m.test('C4 回退护栏：软删计数 + 批量分配器仍在', async (c) => {
  const s = read(SVC)
  c.ok(/不过滤 deleted_at/.test(s) || /含软删条目/.test(s), '软删条目仍须计数（防删后撞号）')
  const call = s.slice(s.indexOf('private async nextTitle('), s.indexOf('private async countItemsOn('))
  c.ok(/seqCache\?\.get\(key\)/.test(call) && /seqCache\?\.set\(key, seq\)/.test(call),
    '批量入库内存分配器须保留（防一页卷子全叫第1题）')
})

m.test('C5 文档与台账同步 D-113', async (c) => {
  const dbdoc = read(DBDOC)
  c.ok(/D-113/.test(dbdoc) && /日期 第N题/.test(dbdoc), '数据库设计说明书须记 D-113 新口径')
  const log = read(LOG)
  c.ok(/## D-113/.test(log), '决策台账须有 D-113')
})

export default m
