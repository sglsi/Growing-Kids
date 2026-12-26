// 模块 232：D-321 ADD-05 v1.5 / ADD-06 v1.2 / ADD-07 v1.2 / DD-08 v1.3 —— 按当前实现回写 + 历史沿革归附录
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「按以上要求继续进行 05-08 文档的更新」，范围按编号顺序确认为
//   GK-ADD-05 / GK-ADD-06 / GK-ADD-07 / GK-DD-08；沿用 D-319 口径「只移历史沿革」：
//   正文陈述当前规范/契约，版本变更与决策来源归附录 C，各模块关键流程保留。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 ADD-05 v1.5：阅读约定 + 30 表/迁移至 48/47 文件 + derived_change_marks +
//      D-230 subject-merge + 0046/0047/0048 + 备份链现行参数 + RPO/RTO 与 D-113 保持 + 附录 C
//   A2 ADD-06 v1.2：阅读约定 + 26 controller/126 处理器 + 60s 硬顶 + §5.16~5.19 +
//      零旧称 + 附录 C
//   A3 ADD-07 v1.2：阅读约定 + 191 调用点 + derived_change_marks 白名单 +
//      0041 令牌可吊销 + guardPolicy/guardPrivacy + 物理删除 + 附录 C
//   A4 DD-08 v1.3：阅读约定 + 4 Tab/15 页面 + 37 业务/54 ui + 12.7/12.8 坑位 + 附录 C
//   B1 旧门禁仍成立：M110 RPO/RTO、M83 D-113/日期 第N题、M227 零旧称
//   C1 文档闭环：四份变更记录版本行 / 台账 D-321 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M232', 'D-321 ADD-05 v1.5 / ADD-06 v1.2 / ADD-07 v1.2 / DD-08 v1.3 按当前实现回写 + 历史沿革归附录')

const ROOT = path.resolve(process.cwd(), '..')
const ADD05 = 'docs/design/GK-ADD-05-数据库设计说明书.md'
const ADD06 = 'docs/design/GK-ADD-06-接口规格说明书.md'
const ADD07 = 'docs/design/GK-ADD-07-安全与隐私设计说明书.md'
const DD08 = 'docs/design/GK-DD-08-前端详细设计.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const mod = (f) => fs.readFileSync(path.join(ROOT, 'server/scripts/verify/modules', f), 'utf8').replace(/\r\n/g, '\n')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const a05 = read(ADD05)
const a06 = read(ADD06)
const a07 = read(ADD07)
const d08 = read(DD08)

const appendixC = (s) =>
  ['## 附录 C', '### C.1', '### C.2'].every((h) => s.includes(h)) &&
  s.includes('## 变更记录（历史沿革）')

m.test('A1 ADD-05 v1.5：生产 30 表/迁移 48 + 派生表标记 + 备份链现行参数 + 附录 C', (c) => {
  c.ok(/版本：v1\.6/.test(a05) && /日期：2026-12-26/.test(a05), 'ADD-05 须为 v1.6 / 2026-12-26（D-335 搜题口径统一）')
  c.ok(/正文只陈述当前数据与规范/.test(a05) && /演进沿革一律见\*\*附录 C\*\*/.test(a05),
    'ADD-05 头部阅读约定须声明「正文纯规范 / 历史沿革归附录 C」')
  c.ok(a05.includes('30 张表') && a05.includes('已至 **48**') && a05.includes('47 个文件'),
    '头部现状校准须回写生产 30 表 / 迁移至 48 / 47 迁移文件')
  c.ok(a05.includes('derived_change_marks') && a05.includes('0046_derived_change_marks.sql')
    && a05.includes('0047_derived_marks_rowlevel.sql') && a05.includes('0048_source_mother_with_question_d300.sql'),
    '须含 derived_change_marks 第 29 行与 0046/0047/0048 迁移')
  c.ok(a05.includes('subject-merge.ts') && a05.includes('D-230'), '§4.2 须补 D-230 subject-merge.ts')
  c.ok(a05.includes('04ce97bcb306') && a05.includes('06:35') && a05.includes('周日 07:30')
    && a05.includes('1800s') && a05.includes('10800s') && a05.includes('49ms') && a05.includes('5Mbps'),
    '§12.1 须补备份链现行参数')
  c.ok(a05.includes('RPO（最多丢多久的数据）') && a05.includes('RTO（多久必须恢复）')
    && a05.includes('D-113') && a05.includes('日期 第N题'),
    'M110 RPO/RTO 与 M83 D-113/日期 第N题断言须保持')
  c.ok(appendixC(a05), 'ADD-05 须有附录 C 与变更记录（历史沿革）')
  c.ok(/\|\s*v1\.5\s*\|\s*2026-12-24\s*\|/.test(a05), 'ADD-05 变更记录须有 v1.5 行')
})

m.test('A2 ADD-06 v1.2：26/126 规模 + 60s 硬顶 + §5.16~5.19 + 零旧称 + 附录 C', (c) => {
  c.ok(/版本：v1\.3/.test(a06) && /日期：2026-12-26/.test(a06), 'ADD-06 须为 v1.3 / 2026-12-26（D-335 搜题口径统一）')
  c.ok(/正文陈述当前契约与规范/.test(a06) && /演进沿革一律见\*\*附录 C\*\*/.test(a06),
    'ADD-06 头部阅读约定须声明「正文纯契约 / 历史沿革归附录」')
  c.ok(a06.includes('26 个 controller / 126 个处理器'), '头部须回写 26 controller / 126 处理器')
  c.ok(a06.includes('timeout ≤55s') && a06.includes('202 + 轮询') && a06.includes('POST /api/jobs')
    && a06.includes('.order(\'id\', { ascending: false })'),
    '§1 须含 60s 硬顶、202 异步与稳定排序')
  c.ok(a06.includes('### 5.16 jobs') && a06.includes('### 5.17 library/folders')
    && a06.includes('### 5.18 account / curriculum') && a06.includes('### 5.19 接口侧近期纪律'),
    '须新增 §5.16~5.19（jobs / 文件夹树 / account+curriculum / 接口纪律）')
  c.ok(a06.includes('subject-merge.ts') && a06.includes('question_image_keys') && a06.includes('题答同传')
    && !a06.includes('题答分传'), '§5.19/§5.9 须含 D-230/D-278/题答同传且零旧称')
  c.ok(appendixC(a06), 'ADD-06 须有附录 C 与变更记录（历史沿革）')
  c.ok(/\|\s*v1\.2\s*\|\s*2026-12-24\s*\|/.test(a06), 'ADD-06 变更记录须有 v1.2 行')
})

m.test('A3 ADD-07 v1.2：191 调用点 + 令牌可吊销 + 隐私串行 + 物理删除 + 附录 C', (c) => {
  c.ok(/版本：v1\.2/.test(a07) && /日期：2026-12-24/.test(a07), 'ADD-07 须为 v1.2 / 2026-12-24')
  c.ok(/正文陈述当前安全规范与合规口径/.test(a07) && /演进沿革一律见\*\*附录 C\*\*/.test(a07),
    'ADD-07 头部阅读约定须声明「正文纯规范 / 历史沿革归附录」')
  c.ok(a07.includes('191 处调用点') && a07.includes('derived_change_marks'),
    '§3.2 须回写 191 调用点与 derived_change_marks 白名单')
  c.ok(a07.includes('token_version') && a07.includes('0041 / D-152') && a07.includes('silentRelogin()')
    && a07.includes('subject-merge.ts'),
    '§1/§2 须补令牌可吊销、严格模式与 D-230 subject-merge')
  c.ok(a07.includes('guardPolicy') && a07.includes('guardPrivacy') && a07.includes('GK_PRIVACY_CHECK')
    && a07.includes('物理删除、无回收站'),
    '§6/§7 须补隐私串行纪律与物理删除口径')
  c.ok(appendixC(a07), 'ADD-07 须有附录 C 与变更记录（历史沿革）')
  c.ok(/\|\s*v1\.2\s*\|\s*2026-12-24\s*\|/.test(a07), 'ADD-07 变更记录须有 v1.2 行')
})

m.test('A4 DD-08 v1.3：4 Tab/15 页面 + 37/54 组件 + 12.7/12.8 坑位 + 附录 C', (c) => {
  c.ok(/版本：v1\.3/.test(d08) && /日期：2026-12-24/.test(d08), 'DD-08 须为 v1.3 / 2026-12-24')
  c.ok(/正文陈述当前前端结构与规范/.test(d08) && /演进沿革一律见\*\*附录 C\*\*/.test(d08),
    'DD-08 头部阅读约定须声明「正文纯结构 / 历史沿革归附录」')
  c.ok(d08.includes('15 个页面路径') && d08.includes('37 个 + ui/ 基础件 54 个')
    && d08.includes('### 2.1 TabBar（4 个）') === false,
    '§3 须回写 15 页面 / 37 业务 + 54 ui')
  c.ok(d08.includes('calc(100% - 1px)') && d08.includes('自绘占位')
    && d08.includes('### 12.7 ⚠️ Android 原生 input') && d08.includes('### 12.8 ⚠️ 60s 硬顶')
    && d08.includes('image-measure.ts') && d08.includes('preset-pixels.ts'),
    '§12.7/12.8 须含 Android 输入错位/自绘占位与 60s 硬顶/图片像素真源')
  c.ok(d08.includes('⛔ 不要再注册回来') && d08.includes('题答同传') && d08.includes('guide'),
    '§4 须标注客服页已删、录入四模式/题答同传与新手帮助 guide')
  c.ok(appendixC(d08), 'DD-08 须有附录 C 与变更记录（历史沿革）')
  c.ok(/\|\s*v1\.3\s*\|\s*2026-12-24\s*\|/.test(d08), 'DD-08 变更记录须有 v1.3 行')
})

m.test('B1 旧门禁仍成立：M110 RPO/RTO、M83 D-113、M227 零旧称', (c) => {
  c.ok(mod('110-db-gc-lock-index-hardening.mjs').includes('RPO（最多丢多久的数据）')
    && mod('110-db-gc-lock-index-hardening.mjs').includes('RTO（多久必须恢复）'),
    'M110 须仍锁 ADD-05 RPO/RTO')
  c.ok(mod('83-title-no-subject-prefix.mjs').includes('日期 第N题'), 'M83 须仍锁 D-113 口径')
  c.ok(mod('227-d316-rename-and-seq-input-explicit-geometry.mjs').includes("const OLD = '题答分传'"),
    'M227 须仍锁 ADD-06 零旧称')
})

m.test('C1 文档闭环：四份变更记录版本行 / 台账 D-321 / 当日日志', (c) => {
  const dec = read(DECISION)
  c.ok(dec.includes('## D-321') && dec.includes('v1.5') && dec.includes('v1.2') && dec.includes('v1.3'),
    'decision-log 须记 D-321（ADD-05 v1.5 / ADD-06 v1.2 / ADD-07 v1.2 / DD-08 v1.3）')
  const log = read(LOG)
  c.ok(log.includes('D-321') && log.includes('v1.5') && log.includes('v1.3'),
    '当日日志须记 D-321')
})

export default m
