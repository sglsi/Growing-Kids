// 模块 237：D-326 SRS-25 v1.4 / SRS-26 v1.2
//           —— 按当前实现回写 + 历史沿革归附录
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「继续 25–26」，范围按编号顺序确认为 GK-SRS-25 / GK-SRS-26；
//   沿用 D-319 口径「只移历史沿革」：正文陈述当前规范/流程/口径，
//   版本变更与决策来源归附录，各模块关键流程与门禁锚点保留。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 SRS-25 v1.4：阅读约定 + §0.1 当前态速查 + 附录 A（A.1/A.2/A.3）
//      + 变更记录（历史沿革）+ M187/M190/M191/M227 锚点保留（状态字样/实施记录标题/题答同传）
//   A2 SRS-26 v1.2：阅读约定 + §0.1 当前态速查 + 附录 A（A.1/A.2/A.3）
//      + 变更记录（历史沿革）+ M188 锚点（已实施 / D-274）与不做清单保留
//   B1 旧门禁仍成立：M187 / M188 / M190 / M191 / M227 / M236
//   C1 文档闭环：变更记录版本行 / 台账 D-326 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M237', 'D-326 SRS-25 v1.4 / SRS-26 v1.2 按当前实现回写 + 历史沿革归附录')

const ROOT = path.resolve(process.cwd(), '..')
const SRS25 = 'docs/design/GK-SRS-25-新手操作帮助与引导流程设计.md'
const SRS26 = 'docs/design/GK-SRS-26-复习本我的文档文件功能对齐资料库设计.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const mod = (f) => fs.readFileSync(path.join(ROOT, 'server/scripts/verify/modules', f), 'utf8').replace(/\r\n/g, '\n')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const s25 = read(SRS25)
const s26 = read(SRS26)

const appendixA = (s) =>
  ['## 附录 A · 历史沿革与决策来源索引', '### A.1', '### A.2', '### A.3', '## 变更记录（历史沿革）']
    .every((h) => s.includes(h))

m.test('A1 SRS-25 v1.4：§0.1 当前态 + 附录 A + M187/M190/M191/M227 锚点保留', (c) => {
  c.ok(/版本：v1\.4/.test(s25) && /日期：2026-12-24/.test(s25), 'SRS-25 须为 v1.4 / 2026-12-24')
  c.ok(/正文陈述当前帮助体系设计、11 个任务主题与五条主路径/.test(s25) && /一律见\*\*附录 A\*\*/.test(s25),
    'SRS-25 头部阅读约定须声明「正文纯设计 / 实施记录归附录 A」')
  c.ok(s25.includes('### 0.1 当前态口径速查') && s25.includes('11 个任务主题')
    && s25.includes('2026.12.18.3') && s25.includes('230,343 B')
    && s25.includes('题答同传') && !s25.includes('题答分传'),
    '§0.1 须含当前态速查（11 主题 / 开发版 / 3 图 / 题答同传），且不得出现旧词')
  c.ok(appendixA(s25) && /\|\s*v1\.4\s*\|\s*2026-12-24\s*\|/.test(s25),
    'SRS-25 须有附录 A（A.1/A.2/A.3）与 v1.4 变更记录行')
  // M187/M190/M191 锚点
  c.ok(/P1 已实施（D-273 \/ P-114）/.test(s25) && /P2 已实施（D-276 \/ P-117）/.test(s25)
    && /P3 已实施（D-277 \/ P-118）/.test(s25)
    && /实施记录（P1 \/ D-273/.test(s25) && /实施记录（P2 \/ D-276/.test(s25)
    && /实施记录（P3 \/ D-277/.test(s25),
    'P1/P2/P3 已实施状态字样与三期实施记录标题须保留（M187/M190/M191 锚点）')
  c.ok(s25.includes('## 5. 总体方案：六层帮助体系') && s25.includes('### 6.1 覆盖表')
    && s25.includes('### 7.1 路径 A：第一次进来的 3 分钟（L0 → L3）')
    && s25.includes('### 8.2 「去这里」的跳转规则'),
    '六层帮助体系、11 主题覆盖表、五条主路径与跳转规则须原样保留')
})

m.test('A2 SRS-26 v1.2：§0.1 当前态 + 附录 A + M188 锚点与不做清单保留', (c) => {
  c.ok(/版本：v1\.2/.test(s26) && /日期：2026-12-24/.test(s26), 'SRS-26 须为 v1.2 / 2026-12-24')
  c.ok(/正文陈述当前对齐裁决、目标界面与交互设计、文案与不做清单/.test(s26) && /一律见\*\*附录 A\*\*/.test(s26),
    'SRS-26 头部阅读约定须声明「正文纯对齐设计 / 实施记录归附录 A」')
  c.ok(s26.includes('### 0.1 当前态口径速查') && s26.includes('D-274 / P-115')
    && s26.includes('folder-tree.ts') && s26.includes('2026.12.17.6') && s26.includes('M188'),
    '§0.1 须含当前态速查（D-274/共享/folder-tree/开发版/门禁）')
  c.ok(appendixA(s26) && /\|\s*v1\.2\s*\|\s*2026-12-24\s*\|/.test(s26),
    'SRS-26 须有附录 A（A.1/A.2/A.3）与 v1.2 变更记录行')
  c.ok(/已实施/.test(s26) && s26.includes('D-274')
    && s26.includes('### 实施记录（v1.1，D-274 / P-115，2026-12-17）')
    && s26.includes('## 11. 不做清单（明确边界）')
    && s26.includes('## 3. 对齐裁决表'),
    'M188 锚点（已实施 / D-274 / 实施记录标题）与对齐裁决表、不做清单须原样保留')
})

m.test('B1 旧门禁仍成立：M187 / M188 / M190 / M191 / M227 / M236', (c) => {
  for (const [id, f] of [
    ['M187', '187-d273-novice-help-p1-content-direct-search.mjs'],
    ['M188', '188-d274-doc-files-align-library.mjs'],
    ['M190', '190-d276-novice-help-p2-onboarding-and-inline-help.mjs'],
    ['M191', '191-d277-novice-help-p3-figures-manual-sync-faq.mjs'],
    ['M227', '227-d316-rename-and-seq-input-explicit-geometry.mjs'],
    ['M236', '236-d325-qa21-ops22-qa23-srs24-current-writeback-and-history-to-appendix.mjs'],
  ]) {
    c.ok(mod(f).includes(id), `${id} 须仍成立`)
  }
})

m.test('C1 文档闭环：两份变更记录版本行 / 台账 D-326 / 当日日志', (c) => {
  c.ok(s25.includes('## 变更记录（历史沿革）') && s26.includes('## 变更记录（历史沿革）'),
    'SRS-25/26 变更记录须标「历史沿革」')
  const dec = read(DECISION)
  c.ok(dec.includes('## D-326') && dec.includes('SRS-25 v1.4') && dec.includes('SRS-26 v1.2'),
    'decision-log 须记 D-326 两份文档版本')
  const log = read(LOG)
  c.ok(log.includes('D-326') && log.includes('SRS-25') && log.includes('SRS-26'),
    '当日日志须记 D-326')
})

export default m
