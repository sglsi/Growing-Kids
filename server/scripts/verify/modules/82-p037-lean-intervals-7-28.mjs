// 模块 82：D-112 精简 2 次间隔 7/28 + 档位排序（学习行为 L2 · P-037）
//
// 拍板（思傅 2026-11-20）：「快节奏2次」改名「精简2次」，两档间隔由 1/3 天
// 改为 7/28 天，并置于「标准5次」前面。做错归零仍次日（1 天）再来，标准5次不动。
//
// 关键防回归：显示（buildReviewPlan.schedule / firstReviewAt）与实际等待
// （advanceReview）必须都走 intervalsFor(stages) 同一张表，严禁"显示 7/28、
// 实际 1/3"的静默失败。主表 REVIEW_INTERVALS=[1,3,7,14,28] 是 M8 真相源，
// 由 M15 + method-gates H3 硬锁，本模块复核它未被 LEAN 表污染。
//
// 本模块锁住：
//   B1 双表共存：主表不动 + LEAN=[7,28] + intervalsFor 分流；
//   B2 显示同源：schedule 与 firstReviewAt 按档数取表；
//   B3 实际同源：advanceReview 做对等待按档数取表，做错归零固定 1 天；
//   B4 前端排序与文案：[2,5] + 「精简 2 次」；
//   B5 宣称边界与回归护栏。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M82', 'D-112 精简2次间隔7/28与档位排序')
const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(ROOT, '.tmp', 'verify-lean')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

const REVIEW = 'server/src/timeline/review.ts'
const SVC = 'server/src/timeline/timeline.service.ts'
const SUBJECT = 'src/pages/subject/index.tsx'
const AGREEMENT = 'src/constants/user-agreement.ts'
const GUIDE = 'src/pages/guide/index.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-037-汇总开关回归手标掌握与精简2次间隔7-28.md'

const DAY = 24 * 3600 * 1000
const daysFromNow = (iso, now = new Date()) => Math.round((new Date(iso).getTime() - now.getTime()) / DAY)

function compileCore() {
  fs.mkdirSync(TMP, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      'src/timeline/review.ts', '--outDir', TMP,
      '--module', 'commonjs', '--target', 'es2019', '--skipLibCheck', '--lib', 'es2019',
    ],
    { cwd: process.cwd(), stdio: 'pipe', encoding: 'utf8' },
  )
}

m.test('B1 双表共存：主表不动 + LEAN=[7,28] + intervalsFor 分流', async (c) => {
  const rev = read(REVIEW)
  c.ok(/REVIEW_INTERVALS\s*=\s*\[1,\s*3,\s*7,\s*14,\s*28\]\s*as const/.test(rev),
    'M8 主表必须仍是 [1,3,7,14,28]（H3 真相源，不得被 LEAN 污染）')
  c.ok(/LEAN_INTERVALS\s*=\s*\[7,\s*28\]\s*as const/.test(rev), '精简表须为 [7,28]')
  c.ok(/export function intervalsFor\(stages: GraduateStages\): readonly number\[\]/.test(rev),
    '须有按档数取表的 intervalsFor')
  c.ok(/normalizeGraduateStages\(stages\) === 2 \? LEAN_INTERVALS : REVIEW_INTERVALS/.test(rev),
    '分流须：2→精简表，5→主表')
})

m.test('B2 显示同源：schedule 与 firstReviewAt 按档数取表', async (c) => {
  const rev = read(REVIEW)
  c.ok(/const intervals = intervalsFor\(stages\)\s*\n\s*const schedule[^=]*=\s*intervals\.slice\(0, stages\)\.map\(/.test(rev),
    'schedule 须走 intervalsFor(stages)，不能无条件用主表')
  c.ok(/export function firstReviewAt\(now: Date = new Date\(\), stages: GraduateStages = 2\)/.test(rev),
    'firstReviewAt 须接受档数参数（默认 2 与系统默认一致）')
  c.ok(/const days = intervalsFor\(stages\)\[0\]/.test(rev), '首档须按档数取 intervalsFor(stages)[0]')
})

m.test('B3 实际同源：advanceReview 做对按档数等待，做错归零固定 1 天', async (c) => {
  const rev = read(REVIEW)
  c.ok(/export const WRONG_RESET_DAYS = 1/.test(rev), '做错归零须固定 1 天（M15 红线，不随档数变）')
  c.ok(/next_review_at: new Date\(now\.getTime\(\) \+ WRONG_RESET_DAYS \* DAY_MS\)/.test(rev),
    'wrong 分支须用 WRONG_RESET_DAYS')
  // advanceReview 函数体内：从 wrong 分支结束到 waitDays 之间取局部窗口，
  // 避免匹配到 buildReviewPlan 里同名的 const intervals（274 行）
  const advBody = rev.slice(rev.indexOf('export function advanceReview'))
  c.ok(/const intervals = intervalsFor\(stages\)[\s\S]{0,600}const waitDays = intervals\[nextCount\]/.test(advBody),
    '做对等待须走 intervalsFor(stages)，与 schedule 同源')

  // 纯函数实算（零依赖单编）：显示 7/28 与实际等待必须一致
  compileCore()
  const R = await import(`file://${path.join(TMP, 'review.js').replace(/\\/g, '/')}`)
  const now = new Date()
  // 精简 2 档：首档 7 天；第 0 档做对后等 28 天；第 1 档做对即毕业（next=null）
  c.eq(R.firstReviewAt(now, 2).slice(0, 10), new Date(now.getTime() + 7 * DAY).toISOString().slice(0, 10),
    '精简档首档须 7 天')
  const plan2 = R.buildReviewPlan({ in_review_book: true, review_count: 0 }, now, 2)
  c.eq(plan2.schedule.map((s) => s.interval_days).join(','), '7,28', '精简 schedule 须显示 7/28')
  const adv0 = R.advanceReview({ review_count: 0 }, 'correct', now, 2)
  c.eq(daysFromNow(adv0.next_review_at, now), 28, '精简第 0 档做对后实际等待须 28 天（与显示同源）')
  const adv1 = R.advanceReview({ review_count: 1 }, 'correct', now, 2)
  c.eq(adv1.next_review_at, null, '精简第 1 档做对即毕业')
  // 做错归零仍 1 天，不随档数变
  const wrong = R.advanceReview({ review_count: 1 }, 'wrong', now, 2)
  c.eq(daysFromNow(wrong.next_review_at, now), 1, '精简档做错归零仍须次日再来')
  // 标准 5 档：主表不变，首档 1 天、第 0 档做对后 3 天
  c.eq(R.firstReviewAt(now, 5).slice(0, 10), new Date(now.getTime() + 1 * DAY).toISOString().slice(0, 10),
    '标准档首档须仍是 1 天')
  const adv5 = R.advanceReview({ review_count: 0 }, 'correct', now, 5)
  c.eq(daysFromNow(adv5.next_review_at, now), 3, '标准档第 0 档做对后仍须 3 天')
})

m.test('B4 调用点传档数：三处首档排程与 review 提交都按用户档数', async (c) => {
  const svc = read(SVC)
  c.ok(/firstReviewAt\(\s*reviewOffsetDays[\s\S]{0,120}graduateStages,\s*\)/.test(svc) ||
    /firstReviewAt\([\s\S]{0,160}graduateStages,/.test(svc),
    'buildPayload 的 firstReviewAt 须传档数')
  const cnt = (svc.match(/firstReviewAt\(undefined, stages\)/g) || []).length
  c.ok(cnt >= 2, `addToReviewBook/restorePaused 的 firstReviewAt 须传档数（实测 ${cnt} 处）`)
  c.ok(/advanceReview\(item, result, new Date\(\), stages\)/.test(svc), 'review 提交须按用户档数推进')
  // create/createBatch 须查一次档数整批共用（不逐题查）
  c.ok(/const stages = await this\.graduateStages\(userId\)/.test(svc), '须查用户档数')
})

m.test('B5 前端排序与文案：[2,5] + 「精简 2 次」', async (c) => {
  const subj = read(SUBJECT)
  c.ok(/\(\[2,\s*5\] as const\)\.map\(/.test(subj), '档位顺序须 [2,5]（精简在前）')
  c.ok(!/\(\[5,\s*2\] as const\)/.test(subj), '旧顺序 [5,2] 须退场')
  // P-039/D-117：档数字面值收口到 labels.ts 单一真相源；subject 经 stageLabel() 取用。
  // 验证强度不降反升——锁住标签表字面值 + subject 引用，防两处漂移。
  const labels = read('src/constants/labels.ts')
  c.ok(/2:\s*'精简 2 次'/.test(labels) && /5:\s*'标准 5 次'/.test(labels), 'labels.ts 须定义「精简 2 次 / 标准 5 次」')
  c.ok(/stageLabel\(/.test(subj) && /constants\/labels/.test(subj), 'subject 须经 stageLabel() 取档位文案（单一真相源）')
  c.ok(!/'快节奏 2 次'/.test(subj) && !/'快节奏 2 次'/.test(labels), '「快节奏 2 次」文案须退场')
  for (const [name, f] of [['agreement', AGREEMENT], ['guide', GUIDE]]) {
    const txt = read(f).replace(/\/\/[^\n]*/g, '')
    c.ok(!/快节奏/.test(txt), `${name} 用户可见文案不得再出现「快节奏」`)
  }
})

m.test('B6 宣称边界与回归护栏', async (c) => {
  const p = read(PROPOSAL)
  c.ok(/不叫自适应|不得用于宣称效果|不承诺/.test(p), '提案须写明宣称降级')
  c.ok(/0\.2 SD/.test(p) && /到期首次作答正确率/.test(p), 'falsifier 须可采集且有阈值')
  c.ok(exists('server/src/shared/question-match.ts'), '判定层文件须仍在（本轮未动）')
  const subj = read(SUBJECT)
  c.ok(!/提高成绩|保证提升|科学最优/.test(subj.replace(/\/\/[^\n]*/g, '')), '面客文案不得承诺效果')
})

export default m
