// 模块 81：D-112 汇总导出筛选口径（取代 D-111）
//
// 症状（2026-11-20）：汇总导出页「包含已掌握题目」开关按了题目无变化；
// 思傅纠偏后拍板：开关筛的是**家长手标**的已掌握，范围恒在复习本内；
// 毕业就移出复习本、不在本里就不算，除非又重新移入。
//
// 最终口径（D-112，P-037 评审通过）：
//   · 范围恒为 in_review_book=true（毕业/暂停移出不算，重新移入才算）；
//   · mastered 恢复「家长手标已掌握」语义（推翻 D-095/D-096 的「不进入导出」降级）；
//   · include_mastered=false ⇒ 排除手标已掌握；true ⇒ 纳入；
//   · ids 白名单模式（详情页导出打印）不叠加任何主观/范围筛选；
//   · 手标不写回系统掌握判定，出本仍由连续做对走完档数决定。
//
// 本模块锁住：
//   A1 前端预览：恒 in_review_book + mastered 按开关；
//   A2 后端 queryRows 同口径、ids 分支不叠加、参数名兼容；
//   A3 面客文案回到「已掌握」且讲清两权分治；
//   A4 回归护栏：判定层未动、不宣称效果。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M81', 'D-112 汇总导出按复习本范围+手标掌握筛选')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

const SUMMARY = 'src/pages/summary/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const DOC_SVC = 'server/src/document/document.service.ts'
const DOC_CTRL = 'server/src/document/document.controller.ts'
const MATCH = 'server/src/shared/question-match.ts'
const REVIEW = 'server/src/timeline/review.ts'

m.test('A1 前端预览：恒 in_review_book + mastered 按开关', async (c) => {
  const s = read(SUMMARY)
  c.ok(/list\.filter\(\(it\) => it\.in_review_book\)/.test(s),
    '条件模式须恒筛 in_review_book=true（毕业/暂停移出不算）')
  c.ok(/if \(!includeMastered\) list = list\.filter\(\(it\) => !it\.mastered\)/.test(s),
    '开关关闭时须排除手标已掌握（mastered=true）')
  c.ok(!/\!includeMastered\)\s*list = list\.filter\(\(it\) => it\.in_review_book\)/.test(s),
    '旧口径 D-111（开关筛 in_review_book）须退场')
  c.ok(/manualIds/.test(s) && /byId\.get\(id\)/.test(s),
    '手动选中 ids 模式须保留，不套范围/掌握筛选')
})

m.test('A2 后端 queryRows 同口径，ids 分支不叠加，参数名兼容', async (c) => {
  const svc = read(DOC_SVC)
  c.ok(/q = q\.eq\('in_review_book', true\)/.test(svc), '条件分支须恒筛 in_review_book=true')
  c.ok(/if \(!params\.include_mastered\) q = q\.eq\('mastered', false\)/.test(svc),
    '开关关闭时须排除手标已掌握')
  c.ok(/if \(ids\.length\)[\s\S]{0,120}q = q\.in\('id', ids\)/.test(svc), 'ids 白名单分支须存在')
  const ctrl = read(DOC_CTRL)
  c.ok(/include_mastered: body\.include_mastered/.test(ctrl), '外部参数名 include_mastered 须保留兼容')
  const svcAll = svc.slice(svc.indexOf('private async queryRows'))
  const condIdx = svcAll.indexOf("q = q.eq('in_review_book', true)")
  const elseIdx = svcAll.indexOf('} else {')
  c.ok(condIdx > elseIdx, 'in_review_book 筛选须位于 else（条件收题）分支内，不在公共链')
})

m.test('A3 面客文案回到「已掌握」且讲清两权分治', async (c) => {
  const s = read(SUMMARY)
  const d = read(DETAIL)
  c.ok(/包含已掌握题目/.test(s), '汇总开关文案须回到「包含已掌握题目」')
  c.ok(!/包含已出本题目/.test(s), 'D-111 的「包含已出本题目」文案须退场')
  c.ok(/仅复习本内/.test(s) && /不含手标已掌握/.test(s), '空态提示须反映新口径')
  c.ok(/重新加入/.test(s), '空态提示须说明毕业移出后需重新加入')
  c.ok(/text-foreground\">已掌握<\/Text>/.test(d), '详情页开关文案须从「不进入导出」改回「已掌握」')
  c.ok(/不影响复习/.test(d) && /自动移出复习本/.test(d),
    '详情页须讲清「手标只影响导出、出本由系统判定」的两权分治')
})

m.test('A4 回归护栏：判定层未动、不宣称效果', async (c) => {
  c.ok(exists(MATCH) && /P0/.test(read(MATCH)), '判定层须仍在且未被替换')
  c.ok(exists(REVIEW), '复习/排程模块须仍在')
  const s = read(SUMMARY)
  c.ok(!/提高成绩|一定记住|科学最优|疗效|保证提升/.test(s), '面客文案不得承诺效果')
})

export default m
