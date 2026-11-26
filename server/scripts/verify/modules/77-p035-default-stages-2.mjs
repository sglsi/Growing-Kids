// 模块 77：P-035 默认毕业档数 5→2 + 排程显示跟随档数（D-105）
//
// 锁住用户真机反馈的修复：
//   A1 迁移 0036：把 users.review_graduate_stages 列默认值 5→2（幂等、不改存量行）
//   A2 后端默认档 2：normalizeGraduateStages 回退、buildReviewPlan 默认参数、service catch
//   A3 显示跟随：buildReviewPlan 的 schedule 按 stages 截取（选 2 只画 2 圈），间隔表常量未动
//   A4 前端文案不写死「五档」：排程/毕业/引导/协议文案跟随档数或中性
//   A5 边界：间隔表 [1,3,7,14,28] 未动、做错归零未动、CHECK(2,5) 未动、判定层未动
//   A6 宣称边界：提案须写明「不叫自适应/不宣称效果」，falsifier 可采集

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M77', 'P-035 默认档 2 + 排程显示跟随（D-105）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

const REVIEW = 'server/src/timeline/review.ts'
const SVC = 'server/src/timeline/timeline.service.ts'
const DETAIL = 'src/pages/detail/index.tsx'
const QUEUE = 'src/components/review-queue.tsx'
const GUIDE = 'src/pages/guide/index.tsx'
const AGREEMENT = 'src/constants/user-agreement.ts'
const PROPOSAL = 'docs/design/method/proposals/P-035-默认毕业档数改为快节奏2与排程显示跟随.md'

m.test('A1 迁移 0036：默认档 5→2，幂等、不改存量、不动约束', async (c) => {
  const f = 'migrations/0036_default_graduate_stages_2.sql'
  c.ok(exists(f), '须有迁移 0036')
  const sql = read(f)
  c.ok(/alter\s+column\s+review_graduate_stages\s+set\s+default\s+2/i.test(sql),
    '0036 须把列默认值改为 2')
  c.ok(!/update\s+users/i.test(sql), '0036 不得 UPDATE 存量用户行（只改 default，不动已选用户）')
  c.ok(!/delete\s+from/i.test(sql), '0036 不得删行')
  c.ok(!/drop\s+constraint/i.test(sql), '0036 不得动 CHECK(2,5) 约束')
})

m.test('A2 后端默认档 2（回退 / 参数 / catch 三处一致）', async (c) => {
  const rev = read(REVIEW)
  c.ok(/n === 5 \? 5 : 2/.test(rev), 'normalizeGraduateStages 须回退 2（显式 5 保留）')
  c.ok(/graduateStages:\s*GraduateStages = 2/.test(rev), 'buildReviewPlan 默认参数须 2')
  const svc = read(SVC)
  const at = svc.indexOf('private async graduateStages(')
  c.ok(at >= 0, 'service 须有 graduateStages 私有方法')
  const body = svc.slice(at, at + 600)
  c.ok(/return 2/.test(body), 'service catch 降级须回退 2（与库默认/参数一致）')
})

m.test('A3 显示跟随：schedule 按 stages 截取，间隔表常量未动', async (c) => {
  const rev = read(REVIEW)
  // D-112：schedule 改走 intervalsFor(stages)（精简=[7,28]/标准=主表），
  // 但"按 stages 截取前 N 档"的形状不变——原来直接在主表上 slice，现在在按档数取的表上 slice。
  c.ok(/const schedule[^=]*=\s*intervals\.slice\(0, stages\)\.map\(/.test(rev),
    'schedule 须按 stages 截取（选 2 只画 2 圈）——用户真机 bug 的直接修复')
  c.ok(/const intervals = intervalsFor\(stages\)/.test(rev),
    'D-112：schedule 的表须来自 intervalsFor(stages)（精简 7/28）')
  c.ok(!/const schedule[^=]*=\s*REVIEW_INTERVALS\.map\(/.test(rev),
    'schedule 不得再无条件画全部 5 档')
  c.ok(/REVIEW_INTERVALS\s*=\s*\[1,\s*3,\s*7,\s*14,\s*28\]\s*as const/.test(rev),
    '间隔表常量必须仍是 [1,3,7,14,28]（M8 硬锁，P-035 只截取不改表）')
  c.ok(/review_count:\s*0,/.test(rev), '做错归零必须未动（M15）')
})

m.test('A4 前端文案不写死「五档」', async (c) => {
  const detail = read(DETAIL)
  const queue = read(QUEUE)
  const guide = read(GUIDE)
  const agreement = read(AGREEMENT)
  // 排程/毕业文案跟随 total_stages
  c.ok(/\$\{plan\.total_stages\} 档已走完/.test(detail), 'planTextOf 毕业文案须跟随 total_stages')
  c.ok(/\$\{plan\.total_stages\} 档都做对了/.test(detail), '毕业卡文案须跟随 total_stages')
  // 用户可见面不得再出现写死的「五档」「1→3→7→14→28」
  for (const [name, txt] of [['detail', detail], ['queue', queue], ['guide', guide], ['agreement', agreement]]) {
    c.ok(!/五档|五个间隔|1→3→7→14→28/.test(txt.replace(/\/\/[^\n]*/g, '')),
      `${name} 用户可见文案不得写死「五档/五个间隔/1→3→7→14→28」`)
  }
})

m.test('A5 判定层与硬边界未动', async (c) => {
  c.ok(exists('server/src/shared/question-match.ts'), '判定层文件须仍在 server/src/shared/question-match.ts（本轮未动）')
  const rev = read(REVIEW)
  c.ok(/const graduated\s*=\s*count\s*>=\s*stages/.test(rev), '毕业判定须按所选档数')
  c.ok(/current:\s*inBook\s*&&\s*!paused\s*&&\s*i === count\s*&&\s*count < stages/.test(rev),
    '当前档判定须按 stages 截止（快节奏用户不会高亮第 3 档）')
})

m.test('A6 宣称边界：D 降维 + 可采集 falsifier', async (c) => {
  const p = read(PROPOSAL)
  c.ok(/不叫自适应|不宣称|无优劣证据/.test(p), '提案须写明宣称降级（不叫自适应/不宣称效果）')
  c.ok(/g\s*=\s*\.034|g\.034|精确零/.test(p), '提案须引用 Latimier 精确零证据')
  c.ok(/到期首次作答正确率/.test(p), 'falsifier 须是可采集量（到期首次作答正确率）')
  c.ok(/0\.2 SD/.test(p), 'falsifier 须有撤下阈值 0.2 SD')
})

export default m
