// 模块 234：D-323 DD-13 v1.1 / DD-14 v1.2 / QA-15 v1.10 / QA-16 v1.51 —— 按当前实现回写 + 历史沿革归附录
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「继续，下一批是 13–16」，范围按编号顺序确认为
//   GK-DD-13 / GK-DD-14 / GK-QA-15 / GK-QA-16；沿用 D-319 口径「只移历史沿革」：
//   正文陈述当前规范/流程/口径，版本变更与决策来源归附录，各模块关键流程保留。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 DD-13 v1.1：阅读约定 + 同机 PG/5Mbps/49ms/60s 硬顶 + 当前生效优化清单
//      + 附录 C + 变更记录（历史沿革）
//   A2 DD-14 v1.2：阅读约定 + 录入四模式 + split 题答同传区域看板 + 60s/输入边界
//      + 附录 C（历史验收归 C.3）+ 变更记录（历史沿革）+ D-278 保持
//   A3 QA-15 v1.10：阅读约定 + 224 模块/1693 条分层 + 当前发布状态 + 附录 E
//      + 变更记录（历史沿革）
//   A4 QA-16 v1.51：阅读约定 + §1.0 当前运维口径速查 + 同机 PG 17.11 与
//      STORAGE_PUBLIC_BASE_URL=https://deep-root.cn + 附录 C + 变更记录（历史沿革）
//      + 门禁锚点（7 项隐私 / 6.1.9 / 6.1.10 / pg_stat_statements / checksum）保留
//   B1 门禁无隐藏依赖：M233 / M232 / M230 / M231 仍成立
//   C1 文档闭环：四份变更记录版本行 / 台账 D-323 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M234', 'D-323 DD-13 v1.1 / DD-14 v1.2 / QA-15 v1.10 / QA-16 v1.51 按当前实现回写 + 历史沿革归附录')

const ROOT = path.resolve(process.cwd(), '..')
const DD13 = 'docs/design/GK-DD-13-缓存与性能详细设计.md'
const DD14 = 'docs/design/GK-DD-14-错题提取流程详细设计.md'
const QA15 = 'docs/design/GK-QA-15-测试策略与用例设计.md'
const QA16 = 'docs/design/GK-QA-16-运维、发布与故障处置手册.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const mod = (f) => fs.readFileSync(path.join(ROOT, 'server/scripts/verify/modules', f), 'utf8').replace(/\r\n/g, '\n')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const d13 = read(DD13)
const d14 = read(DD14)
const q15 = read(QA15)
const q16 = read(QA16)

const appendixC = (s) =>
  ['## 附录 C', '### C.1', '### C.2'].every((h) => s.includes(h)) &&
  s.includes('## 变更记录（历史沿革）')

m.test('A1 DD-13 v1.1：同机 PG/5Mbps/49ms/60s 硬顶 + 当前生效优化清单 + 附录 C', (c) => {
  c.ok(/版本：v1\.1/.test(d13) && /日期：2026-12-24/.test(d13), 'DD-13 须为 v1.1 / 2026-12-24')
  c.ok(/正文陈述当前缓存与性能规范/.test(d13) && /演进沿革一律见\*\*附录 C\*\*/.test(d13),
    'DD-13 头部阅读约定须声明「正文纯规范 / 历史沿革归附录 C」')
  c.ok(d13.includes('42.192.36.120') && d13.includes('PostgreSQL 17.11') && d13.includes('5Mbps')
    && d13.includes('49ms') && d13.includes('Storage_PUBLIC_BASE_URL=https://deep-root.cn') === false
    && d13.includes('STORAGE_PUBLIC_BASE_URL=https://deep-root.cn'),
    '§1/§7 须回写同机 PG 17.11、5Mbps 出口、派生表 49ms 与公开 URL')
  c.ok(d13.includes('## 8. 当前生效优化清单') && d13.includes('## 10. 60s 硬顶与异步任务')
    && d13.includes('shouldUseImageJob()') && d13.includes('POST /api/jobs'),
    '§8 须为当前生效优化清单、§10 须含 60s 硬顶与异步任务')
  c.ok(appendixC(d13) && /\|\s*v1\.1\s*\|\s*2026-12-24\s*\|/.test(d13),
    'DD-13 须有附录 C 与 v1.1 变更记录行')
})

m.test('A2 DD-14 v1.2：录入四模式 + split 题答同传区域看板 + 60s/输入边界 + 附录 C', (c) => {
  c.ok(/版本：v1\.2/.test(d14) && /日期：2026-12-24/.test(d14), 'DD-14 须为 v1.2 / 2026-12-24')
  c.ok(/正文陈述当前录入四模式流程与数据结构/.test(d14) && /一律见\*\*附录 C\*\*/.test(d14),
    'DD-14 头部阅读约定须声明「正文纯流程 / 历史沿革归附录 C」')
  c.ok(d14.includes('### 2.1 录入四模式（当前）') && d14.includes("type Mode = 'paper' | 'split' | 'doc' | 'auto'")
    && d14.includes('自动分题') && d14.includes('题答同传') && d14.includes('⛔「题答分传」旧称'),
    '§2.1 须回写录入四模式与 ⛔ 旧称')
  c.ok(d14.includes('### 2.3 `split` 题答同传状态机') && d14.includes('split-regions.ts')
    && d14.includes('split-region-board.tsx') && d14.includes('storeSeqRowsToRegions')
    && d14.includes('D-278'),
    '§2.3 须为题答同传区域看板状态机且保留 D-278（M192 依赖）')
  c.ok(d14.includes('## 10. 当前上限与边界') && d14.includes('calc(100% - 1px)')
    && d14.includes('60s 硬顶') && d14.includes('#### C.3.1')
    && d14.includes('#### C.3.4'),
    '§10 须含当前边界与 60s/输入口径，历史验收归 C.3')
  c.ok(appendixC(d14) && /\|\s*v1\.2\s*\|\s*2026-12-24\s*\|/.test(d14),
    'DD-14 须有附录 C 与 v1.2 变更记录行')
})

m.test('A3 QA-15 v1.10：224/1693 分层 + 当前发布状态 + 附录 E', (c) => {
  c.ok(/版本：v1\.13/.test(q15) && /日期：2026-12-27/.test(q15), 'QA-15 须为 v1.13 / 2026-12-27（D-346 发布前文档同步）')
  c.ok(/正文陈述当前测试策略、分层记账与门禁规范/.test(q15) && /演进沿革一律见\*\*附录 E\*\*/.test(q15),
    'QA-15 头部阅读约定须声明「正文纯策略 / 历史沿革归附录 E」')
  c.ok(q15.includes('17 接口模块/231 条 + 37 命令门/416 条 + 170 静态模块/1046 条')
    && q15.includes('224 / 1693') && q15.includes('163 个（95.9%）'),
    '§0/§1.1/§1.3 须回写 224 模块/1693 条实测分层与绑 D 号数')
  c.ok(q15.includes('### 7.3 当前发布状态（2026-12-24') && q15.includes('2026.12.24.4')
    && q15.includes('14 通过 / 2 已知警告 / 阻断 0'),
    '§7.3 须回写当前发布状态（开发版 2026.12.24.4）')
  c.ok(q15.includes('## 附录 E · 历史沿革与决策来源索引') && q15.includes('### E.1')
    && q15.includes('### E.2') && q15.includes('### 附录 A：变更记录（历史沿革）')
    && /\|\s*v1\.10\s*\|\s*2026-12-24\s*\|/.test(q15),
    'QA-15 须有附录 E 与 v1.10 变更记录行')
})

m.test('A4 QA-16 v1.51：§1.0 当前运维口径 + 同机 PG 17.11 + 公开 URL + 附录 C + 门禁锚点', (c) => {
  c.ok(/版本：v1\.52/.test(q16) && /日期：2026-12-26/.test(q16), 'QA-16 须为 v1.52 / 2026-12-26（D-335 搜题口径统一）')
  c.ok(/正文陈述当前运维、发布与故障处置规范/.test(q16) && /演进沿革一律见\*\*附录 C\*\*/.test(q16),
    'QA-16 头部阅读约定须声明「正文纯规范 / 历史沿革归附录 C」')
  c.ok(q16.includes('### 1.0 当前运维口径速查') && q16.includes('5Mbps')
    && q16.includes('换 dist 六步') && q16.includes('60s 硬顶')
    && q16.includes("PRESET_ENGINE_VERSION='d291.1'") && q16.includes('04ce97bcb306')
    && q16.includes('subject-merge.ts'),
    '§1.0 须含当前运维口径速查（带宽/换 dist/60s/像素握手/备份链/身份）')
  c.ok(q16.includes('同机 PostgreSQL `gk` 17.11') && q16.includes('STORAGE_PUBLIC_BASE_URL=https://deep-root.cn'),
    '§1 须订正同机 PG 17.11 与公开 URL')
  c.ok(q16.includes('#### 4.5.4 为什么恰好是这 7 项') && q16.includes('4.5.4.2 已拍板')
    && q16.includes('当前状态：7 项') && /6\.1\.9/.test(q16) && /6\.1\.10/.test(q16)
    && q16.includes('pg_stat_statements') && q16.includes('checksum 变更只警告不阻断'),
    '门禁锚点（7 项隐私 / 6.1.9 / 6.1.10 / pg_stat_statements / checksum）须原样保留')
  c.ok(appendixC(q16) && /\|\s*v1\.51\s*\|\s*2026-12-24\s*\|/.test(q16),
    'QA-16 须有附录 C 与 v1.51 变更记录行')
})

m.test('B1 旧门禁仍成立：M233 / M232 / M230 / M231', (c) => {
  c.ok(mod('233-d322-dd09-dd10-dd11-dd12-current-writeback-and-history-to-appendix.mjs').includes('M233'),
    'M233 须仍锁 09-12 文档')
  c.ok(mod('232-d321-add05-add06-add07-dd08-current-writeback-and-history-to-appendix.mjs').includes('M232')
    && mod('230-d319-srs01-v13-body-pure-and-history-to-appendix.mjs').includes('M230')
    && mod('231-d320-srs02-srs03-add04-current-writeback-and-history-to-appendix.mjs').includes('M231'),
    'M232/M230/M231 须仍成立')
})

m.test('C1 文档闭环：四份变更记录版本行 / 台账 D-323 / 当日日志', (c) => {
  const dec = read(DECISION)
  c.ok(dec.includes('## D-323') && dec.includes('DD-13 v1.1') && dec.includes('DD-14 v1.2')
    && dec.includes('QA-15 v1.10') && dec.includes('QA-16 v1.51'),
    'decision-log 须记 D-323 四份文档版本')
  const log = read(LOG)
  c.ok(log.includes('D-323') && log.includes('DD-13') && log.includes('QA-16'),
    '当日日志须记 D-323')
})

export default m
