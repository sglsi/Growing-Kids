// 模块 236：D-325 QA-21 v1.14 / OPS-22 v1.1 / QA-23 v1.2 / SRS-24 v1.9
//           —— 按当前实现回写 + 历史沿革归附录
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「继续下一批 21–24」，范围按编号顺序确认为
//   GK-QA-21 / GK-OPS-22 / GK-QA-23 / GK-SRS-24；
//   沿用 D-319 口径「只移历史沿革」：正文陈述当前规范/流程/口径，
//   版本变更与决策来源归附录，各模块关键流程与门禁锚点保留。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 QA-21 v1.14：阅读约定 + 224/1693 分层口径（17/231+37/416+170/1046）
//      + 静态绑 D 号 163/170 + 附录 A/B + 变更记录（历史沿革）
//   A2 OPS-22 v1.1：阅读约定 + 附录 D + 变更记录（历史沿革）
//      + 三档分级/四道门/三条硬门/提案单模板/决策台账保留
//   A3 QA-23 v1.2：阅读约定 + §0.1 当前工程口径速查（M18 11 条 / 224/1693）
//      + §5/§6 历史快照标注 + 附录 A + 变更记录（历史沿革）+ F01–F12 保留
//   A4 SRS-24 v1.9：阅读约定 + §0.1 当前态口径速查 + 附录 B
//      + 变更记录（历史沿革）+ §2.5/F1–F4/候选 M12/B0–B6 保留
//   B1 旧门禁仍成立：M16 / M235 / M234
//   C1 文档闭环：变更记录版本行 / 台账 D-325 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M236', 'D-325 QA-21 v1.14 / OPS-22 v1.1 / QA-23 v1.2 / SRS-24 v1.9 按当前实现回写 + 历史沿革归附录')

const ROOT = path.resolve(process.cwd(), '..')
const QA21 = 'docs/design/GK-QA-21-分模块验证测试报告.md'
const OPS22 = 'docs/design/GK-OPS-22-方法论治理与设计准入规程.md'
const QA23 = 'docs/design/GK-QA-23-小程序功能测试与缺陷修复报告.md'
const SRS24 = 'docs/design/GK-SRS-24-方法论落地指引-顶层路线与操作流程.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const mod = (f) => fs.readFileSync(path.join(ROOT, 'server/scripts/verify/modules', f), 'utf8').replace(/\r\n/g, '\n')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const q21 = read(QA21)
const o22 = read(OPS22)
const q23 = read(QA23)
const s24 = read(SRS24)

const hist = (s) => s.includes('## 变更记录（历史沿革）') || s.includes('### 附录 A：历史沿革与变更记录')

m.test('A1 QA-21 v1.14：224/1693 分层口径 + 静态绑 D 号 163/170 + 附录 A/B', (c) => {
  c.ok(/版本：v1\.14/.test(q21) && /日期：2026-12-24/.test(q21), 'QA-21 须为 v1.14 / 2026-12-24')
  c.ok(/正文陈述当前套件设计、执行方法与门禁口径/.test(q21) && /一律见\*\*附录 A \/ 附录 B\*\*/.test(q21),
    'QA-21 头部阅读约定须声明「正文纯套件设计 / 历史沿革归附录 A/B」')
  c.ok(q21.includes('224 模块 / 1693 条') && q21.includes('17 接口模块 / 231 条 + 37 命令门 / 416 条 + 170 静态模块 / 1046 条')
    && q21.includes('163/170（95.9%）'),
    '正文与头部须回写 224 模块/1693 条分层口径与静态绑 D 号 163/170')
  c.ok(q21.includes('### 附录 A：历史沿革与变更记录') && q21.includes('### 附录 B：历史沿革与决策来源索引')
    && /\|\s*v1\.14\s*\|\s*2026-12-24\s*\|/.test(q21),
    'QA-21 须有附录 A/B 与 v1.14 变更记录行')
  c.ok(!q21.includes('32 命令门 / 382 条') && !q21.includes('115 静态模块 / 709 条'),
    'QA-21 正文不得残留旧分层口径 32/382 或 115/709')
})

m.test('A2 OPS-22 v1.1：附录 D + 治理规程与 method:check 锚点保留', (c) => {
  c.ok(/版本：v1\.1/.test(o22) && /日期：2026-12-24/.test(o22), 'OPS-22 须为 v1.1 / 2026-12-24')
  c.ok(/正文陈述当前治理规程、三档分级、四道门与三条硬门/.test(o22) && /一律见\*\*附录 D\*\*/.test(o22),
    'OPS-22 头部阅读约定须声明「正文纯治理规程 / 历史沿革归附录 D」')
  c.ok(o22.includes('## 附录 D · 历史沿革与决策来源索引') && /\|\s*v1\.1\s*\|\s*2026-12-24\s*\|/.test(o22),
    'OPS-22 须有附录 D 与 v1.1 变更记录行')
  c.ok(o22.includes('## 2. 谁在什么时候用（三档分级）') && o22.includes('## 3. 四道门')
    && o22.includes('## 4. 三条硬门') && o22.includes('H1') && o22.includes('H2') && o22.includes('H3')
    && o22.includes('## 附录 A 提案单模板（复制即用）') && o22.includes('## 5. 决策台账'),
    '三档分级、四道门、三条硬门、提案单模板与决策台账须原样保留')
})

m.test('A3 QA-23 v1.2：§0.1 当前工程口径 + 附录 A + F01–F12 与历史快照标注', (c) => {
  c.ok(/版本：v1\.2/.test(q23) && /日期：2026-12-24/.test(q23), 'QA-23 须为 v1.2 / 2026-12-24')
  c.ok(/正文陈述当前前端功能测试模块划分/.test(q23) && /一律见\*\*附录 A\*\*/.test(q23),
    'QA-23 头部阅读约定须声明「正文纯功能测试 / 历史执行归附录 A」')
  c.ok(q23.includes('### 0.1 当前工程口径速查') && q23.includes('M18 现为 11 条')
    && q23.includes('224 模块 / 1693 条') && q23.includes('2026.12.24.4'),
    '§0.1 须含当前工程口径速查（M18 11 条 / 224/1693 / 开发版）')
  c.ok(q23.includes('## 5. 首轮执行结果（历史快照，2026-10-30）')
    && q23.includes('### F01 首页（收件箱）') && q23.includes('### F12 跨模块红线（已自动化，M18）')
    && q23.includes('## 8. 发版前手工 UAT 清单（真机，逐条勾）')
    && q23.includes('## 附录 A · 历史沿革与决策来源索引')
    && /\|\s*v1\.2\s*\|\s*2026-12-24\s*\|/.test(q23),
    '§5 历史快照标注、F01–F12、§8 UAT 清单、附录 A 与 v1.2 变更行须在')
})

m.test('A4 SRS-24 v1.9：§0.1 当前态 + 附录 B + 方法论正文原样保留', (c) => {
  c.ok(/版本：v1\.9/.test(s24) && /日期：2026-12-24/.test(s24), 'SRS-24 须为 v1.9 / 2026-12-24')
  c.ok(/正文陈述当前方法论落地路线、操作流程与度量纪律/.test(s24) && /一律见\*\*附录 B\*\*/.test(s24),
    'SRS-24 头部阅读约定须声明「正文纯落地路线 / 历史沿革归附录 B」')
  c.ok(s24.includes('### 0.1 当前态口径速查') && s24.includes('GK-SRS-20a` v3.2')
    && s24.includes('GK-OPS-22` v1.1') && s24.includes('2026.12.24.4'),
    '§0.1 须含当前态口径速查（上游三卷版本 / M16 / 开发版）')
  c.ok(s24.includes('## 附录 B · 历史沿革与决策来源索引')
    && s24.includes('### 2.5') && s24.includes('#### 2.5.7 候选准则 M12')
    && s24.includes('F1–F4') && s24.includes('B0–B6')
    && s24.includes('## 附录 A 一页速查（可打印贴墙）')
    && /\|\s*v1\.9\s*\|\s*2026-12-24\s*\|/.test(s24),
    '附录 B、§2.5 采纳漏斗 / 候选 M12 / F1–F4 / B0–B6 / 附录 A 与 v1.9 变更行须在')
})

m.test('B1 旧门禁仍成立：M16 / M235 / M234', (c) => {
  c.ok(mod('16-method-gates.mjs').includes('M16')
    && mod('235-d324-qa17-ops18-ops19-srs20a20b-current-writeback-and-history-to-appendix.mjs').includes('M235')
    && mod('234-d323-dd13-dd14-qa15-qa16-current-writeback-and-history-to-appendix.mjs').includes('M234'),
    'M16 / M235 / M234 须仍成立')
})

m.test('C1 文档闭环：四份变更记录版本行 / 台账 D-325 / 当日日志', (c) => {
  c.ok(hist(q21) && hist(o22) && hist(q23) && hist(s24), '四份文档变更记录须标「历史沿革」')
  const dec = read(DECISION)
  c.ok(dec.includes('## D-325') && dec.includes('QA-21 v1.14') && dec.includes('OPS-22 v1.1')
    && dec.includes('QA-23 v1.2') && dec.includes('SRS-24 v1.9'),
    'decision-log 须记 D-325 四份文档版本')
  const log = read(LOG)
  c.ok(log.includes('D-325') && log.includes('QA-21') && log.includes('OPS-22') && log.includes('SRS-24'),
    '当日日志须记 D-325')
})

export default m
