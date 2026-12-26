// 模块 235：D-324 QA-17 v1.1 / OPS-18 v1.25 / OPS-19 v1.2 / SRS-20a v3.2 / SRS-20b v1.6
//           —— 按当前实现回写 + 历史沿革归附录
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「继续 17–20」，范围按编号顺序确认为
//   GK-QA-17 / GK-OPS-18 / GK-OPS-19 / GK-SRS-20a / GK-SRS-20b（20 两卷）；
//   沿用 D-319 口径「只移历史沿革」：正文陈述当前规范/流程/口径，
//   版本变更与决策来源归附录 C，各模块关键流程与门禁锚点保留。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 QA-17 v1.1：阅读约定 + §0 当前工程口径速查 + 54 基础 UI/37 业务组件
//      + 附录 C + 变更记录（历史沿革）+ §9 AI 协作边界保留
//   A2 OPS-18 v1.25：阅读约定 + §1.6 当前工程口径速查 + 附录 C
//      + 变更记录/追加记录（历史沿革）+ 风险条目编号与登记规则保留
//   A3 OPS-19 v1.2：阅读约定 + §0 当前已落地交付路由（C 路线+同机 PG+deep-root.cn）
//      + 历史选型论证标注 + 附录 C + 变更记录（历史沿革）
//   A4 SRS-20a v3.2 / 20b v1.6：阅读约定 + 附录 C + 变更记录（历史沿革）
//      + method-gates H1/H2/H3 锚点（准则集/间隔表/§7 文献 58 条）一字未动
//   B1 旧门禁仍成立：M16 / M234 / M233
//   C1 文档闭环：变更记录版本行 / 台账 D-324 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M235', 'D-324 QA-17 v1.1 / OPS-18 v1.25 / OPS-19 v1.2 / SRS-20a v3.2 / SRS-20b v1.6 按当前实现回写 + 历史沿革归附录')

const ROOT = path.resolve(process.cwd(), '..')
const QA17 = 'docs/design/GK-QA-17-工程与编码规范.md'
const OPS18 = 'docs/design/GK-OPS-18-风险与技术债登记册.md'
const OPS19 = 'docs/design/GK-OPS-19-交付路由方案.md'
const SRS20A = 'docs/design/GK-SRS-20a-科学学习方法论指引.md'
const SRS20B = 'docs/design/GK-SRS-20b-学习科学方法论指引.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const mod = (f) => fs.readFileSync(path.join(ROOT, 'server/scripts/verify/modules', f), 'utf8').replace(/\r\n/g, '\n')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const q17 = read(QA17)
const o18 = read(OPS18)
const o19 = read(OPS19)
const a20 = read(SRS20A)
const b20 = read(SRS20B)

const appendixC = (s) =>
  ['## 附录 C', '### C.1', '### C.2'].every((h) => s.includes(h)) &&
  s.includes('## 变更记录（历史沿革）')

m.test('A1 QA-17 v1.1：§0 当前工程口径 + 54/37 组件 + 附录 C + §9 AI 协作边界', (c) => {
  c.ok(/版本：v1\.1/.test(q17) && /日期：2026-12-24/.test(q17), 'QA-17 须为 v1.1 / 2026-12-24')
  c.ok(/正文陈述当前工程与编码规范/.test(q17) && /一律见\*\*附录 C\*\*/.test(q17),
    'QA-17 头部阅读约定须声明「正文纯规范 / 历史沿革归附录 C」')
  c.ok(q17.includes('## 0. 当前工程口径速查') && q17.includes('4 Tab / 15 页面')
    && q17.includes('224 模块 / 1693 条') && q17.includes('60s 硬顶')
    && q17.includes('5Mbps 出口封顶') && q17.includes("PRESET_ENGINE_VERSION='d291.1'")
    && q17.includes('2026.12.24.4'),
    '§0 须含当前工程口径速查（规模/门禁/60s/带宽/单一真源/开发版）')
  c.ok(q17.includes('基础件（**54 个**') && q17.includes('业务组件（**37 个**）')
    && q17.includes('## 9. 🔴 AI 协作边界') && q17.includes('QA-15（唯一真源 `pnpm verify:list`）'),
    '§2.1 须回写 54 基础 UI + 37 业务组件，§9 AI 协作边界与 §10 QA-15 同步行保留')
  c.ok(appendixC(q17) && /\|\s*v1\.1\s*\|\s*2026-12-24\s*\|/.test(q17),
    'QA-17 须有附录 C 与 v1.1 变更记录行')
})

m.test('A2 OPS-18 v1.25：§1.6 当前工程口径 + 附录 C + 风险条目与登记规则保留', (c) => {
  c.ok(/版本：v1\.26/.test(o18) && /日期：2026-12-26/.test(o18), 'OPS-18 须为 v1.26 / 2026-12-26（D-335 搜题口径统一）')
  c.ok(/正文陈述当前风险登记规则/.test(o18) && /一律见\*\*附录 C\*\*/.test(o18),
    'OPS-18 头部阅读约定须声明「正文纯风险登记 / 历史沿革归附录 C」')
  c.ok(o18.includes('### 1.6 当前工程口径速查') && o18.includes('同机 PG `gk` 17.11')
    && o18.includes('5Mbps 出口封顶') && o18.includes('04ce97bcb306')
    && o18.includes('物理删除') && o18.includes('auth/subject-merge.ts')
    && o18.includes('224 模块 / 1693 条'),
    '§1.6 须含当前工程口径速查（同机 PG/5Mbps/备份链/物理删除/身份/门禁）')
  c.ok(o18.includes('## 1. 登记规则') && o18.includes('## 2. 技术风险')
    && o18.includes('`R-算法-08`') && o18.includes('`R-上线-02`')
    && o18.includes('## 追加记录（2026-11-07 · P-011 / D-014 · 公共题库无条件开放）'),
    '登记规则、风险条目编号与追加记录须原样保留')
  c.ok(appendixC(o18) && /\|\s*v1\.25\s*\|\s*2026-12-24\s*\|/.test(o18),
    'OPS-18 须有附录 C 与 v1.25 变更记录行')
})

m.test('A3 OPS-19 v1.2：当前已落地交付路由 + 历史选型标注 + 附录 C', (c) => {
  c.ok(/版本：v1\.2/.test(o19) && /日期：2026-12-24/.test(o19), 'OPS-19 须为 v1.2 / 2026-12-24')
  c.ok(/正文陈述当前已落地的交付路由与拓扑/.test(o19) && /一律见\*\*附录 C\*\*/.test(o19),
    'OPS-19 头部阅读约定须声明「正文纯当前路由 / 历史选型归附录 C」')
  c.ok(o19.includes('## 0. 当前已落地交付路由') && o19.includes('42.192.36.120')
    && o19.includes('deep-root.cn') && o19.includes('同机 **PostgreSQL `gk` 17.11**')
    && o19.includes('5Mbps 出口封顶') && o19.includes('PostgREST `:3001`')
    && o19.includes('wx.request') && o19.includes('AI 入口收起'),
    '§0 须回写当前已落地路由（C 路线+同机 PG+deep-root.cn+5Mbps+wx.request）')
  c.ok(o19.includes('## 0. 一句话结论（历史选型论证，2026-10-29）')
    && o19.includes('## 3.1 ⛔ B2 已被官方否决')
    && o19.includes('## 附录 C · 历史沿革与决策来源索引')
    && /\|\s*v1\.2\s*\|\s*2026-12-24\s*\|/.test(o19),
    '历史选型论证须标注备查，附录 C 与 v1.2 变更记录行须在')
})

m.test('A4 SRS-20a v3.2 / 20b v1.6：阅读约定 + 附录 C + method-gates 锚点未动', (c) => {
  c.ok(/版本：v3\.2/.test(a20) && /日期：2026-12-24/.test(a20), '20a 须为 v3.2 / 2026-12-24')
  c.ok(/正文陈述当前方法论准则/.test(a20) && /一律见\*\*附录 C\*\*/.test(a20), '20a 头部阅读约定须在')
  c.ok(appendixC(a20) && /\|\s*v3\.2\s*\|\s*2026-12-24\s*\|/.test(a20), '20a 须有附录 C 与 v3.2 变更记录行')
  c.ok(/版本：v1\.6/.test(b20) && /日期：2026-12-24/.test(b20), '20b 须为 v1.6 / 2026-12-24')
  c.ok(/正文陈述当前证据台账/.test(b20) && /一律见\*\*附录 C\*\*/.test(b20), '20b 头部阅读约定须在')
  c.ok(appendixC(b20) && /\|\s*v1\.6\s*\|\s*2026-12-24\s*\|/.test(b20), '20b 须有附录 C 与 v1.6 变更记录行')
  // method-gates H1 观测通道：20a 准则 ≥10、20b 第 7 章文献上界 58 未变
  const mIds = [...a20.matchAll(/^####\s*M(\d+)/gm)].map((x) => Number(x[1]))
  const start = b20.search(/^##\s*7\.\s*参考文献/m)
  const rest = start >= 0 ? b20.slice(start) : ''
  const next = rest.slice(3).search(/^##\s/m)
  const sec = next >= 0 ? rest.slice(0, next + 3) : rest
  const refMax = Math.max(0, ...[...sec.matchAll(/^(\d+)\.\s/gm)].map((x) => Number(x[1])))
  c.ok(mIds.length >= 10 && Math.max(...mIds) === 11 && refMax === 58,
    `method-gates 锚点须保持：20a 准则数 ${mIds.length}（最大 M${Math.max(...mIds)}）、20b 文献上界 ${refMax}`)
  c.ok(/1\s*→\s*3\s*→\s*7\s*→\s*14\s*→\s*28\s*天/.test(a20)
    && /1\s*→\s*3\s*→\s*7\s*→\s*14\s*→\s*28\s*天/.test(b20),
    '间隔表 1→3→7→14→28 天须在 20a/20b 逐字一致（method-gates H3 镜像）')
})

m.test('B1 旧门禁仍成立：M16 / M234 / M233', (c) => {
  c.ok(mod('16-method-gates.mjs').includes('M16')
    && mod('234-d323-dd13-dd14-qa15-qa16-current-writeback-and-history-to-appendix.mjs').includes('M234')
    && mod('233-d322-dd09-dd10-dd11-dd12-current-writeback-and-history-to-appendix.mjs').includes('M233'),
    'M16 / M234 / M233 须仍成立')
})

m.test('C1 文档闭环：五份变更记录版本行 / 台账 D-324 / 当日日志', (c) => {
  const dec = read(DECISION)
  c.ok(dec.includes('## D-324') && dec.includes('QA-17 v1.1') && dec.includes('OPS-18 v1.25')
    && dec.includes('OPS-19 v1.2') && dec.includes('SRS-20a v3.2') && dec.includes('SRS-20b v1.6'),
    'decision-log 须记 D-324 五份文档版本')
  const log = read(LOG)
  c.ok(log.includes('D-324') && log.includes('QA-17') && log.includes('OPS-19') && log.includes('20b'),
    '当日日志须记 D-324')
})

export default m
