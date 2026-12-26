// 模块 230：D-319 SRS-01 v1.3 —— 按当前实现回写 + 历史沿革收敛到附录 C（思傅口径「只移历史沿革」）
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「根据当前项目的实际情况和最新需求，更新项目的需求文档，文档中过程类的内容都放入到附录中」
//   口径经确认为「只移历史沿革」：各模块「关键流程」保留在正文四段式内，仅把版本变更/决策来源/
//   排期沿革类历史记录归入附录。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 版本 v1.3 / 2026-12-24；正文十章齐全，各模块「关键流程」保留在四段式内
//   A2 历史沿革收敛到附录 C：正文无 [DP]-NNN 决策编号 / 无「当前排期」/ 无口述落地日期；
//      附录 A/B/C 齐全，C.1~C.4 含方法论、排期沿革（D-242/P-105）与 D-267~D-318 演进索引
//   A3 最新需求回写：4 Tab / 15 页面、删除客服与知识库前端页、新手帮助与 doc-editor、
//      录入四模式（快速录入/自动分题/题答同传/导入文档）、整卷图片随文字入库、物理删除、
//      同机 PG 与 5Mbps、⛔「题答分传」禁用说法与术语更新
//   B1 旧门禁仍成立：M94 断「登录失败不得阻塞使用」（正文 §3 保留）
//   C1 文档闭环：附录 B v1.3 行 / 变更记录 v1.3 / 台账 D-319 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M230', 'D-319 SRS-01 v1.3 正文纯需求 + 历史沿革归附录 C')

const ROOT = path.resolve(process.cwd(), '..')
const SRS01 = 'docs/design/GK-SRS-01-软件需求规格说明书.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const M94 = 'server/scripts/verify/modules/94-d135-anon-auth-upload.mjs'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const text = read(SRS01)
// 正文 = 附录 A 之前（去掉头部元信息行，避免版本状态行的「覆盖至 D-318」误判）
const body = text.slice(text.indexOf('## 1. 文档目的与读者'), text.indexOf('## 附录 A'))
const appendixC = text.slice(text.indexOf('## 附录 C'))

m.test('A1 版本 v1.3 / 2026-12-24；正文十章齐全 + 各模块关键流程保留四段式内', (c) => {
  c.ok(/版本：v1\.4/.test(text) && /日期：2026-12-26/.test(text), 'SRS-01 须为 v1.4 / 2026-12-26（D-335 搜题口径统一）')
  for (let i = 1; i <= 10; i++) {
    c.ok(new RegExp(`^## ${i}\\. `, 'm').test(text), `正文须有第 ${i} 章`)
  }
  // 四段式：功能点表 + 关键流程 + 异常与边界 + 验收标准
  const flowCount = (body.match(/\*\*关键流程\*\*/g) || []).length
  c.ok(flowCount >= 8, `各模块「关键流程」须保留在正文四段式内（实测 ${flowCount} 处）`)
  const section = (n) => {
    const start = text.indexOf(`### 5.${n} `)
    return text.slice(start, text.indexOf('\n### 5.', start + 5) > 0 ? text.indexOf('\n### 5.', start + 5) : text.indexOf('\n---', start))
  }
  for (let n = 1; n <= 9; n++) {
    const s = section(n)
    c.ok(s.includes('**关键流程**') && s.includes('**异常与边界**') && s.includes('**验收标准**'),
      `5.${n} 须保持四段式（关键流程 / 异常与边界 / 验收标准）`)
  }
})

m.test('A2 历史沿革收敛到附录 C：正文纯需求 + 附录 C.1~C.4 齐全', (c) => {
  c.ok(!/\b[DP]-\d{3}\b/.test(body), '正文（第 1~10 章）不得出现 [DP]-NNN 决策沿革编号（一律归附录）')
  c.ok(!body.includes('当前排期') && !body.includes('2026-10-24 的产品定位口述落地'),
    '正文不得残留「当前排期」与口述落地过程叙述')
  c.ok(!body.includes('D-242') && !body.includes('P-105') && !body.includes('D-243'),
    '正文不得残留排期/缺口沿革细节（归附录 C.2/C.3）')
  for (const h of ['## 附录 A', '## 附录 B', '## 附录 C']) {
    c.ok(text.includes(h), `须有 ${h}`)
  }
  for (const h of ['### C.1', '### C.2', '### C.3', '### C.4']) {
    c.ok(appendixC.includes(h), `附录 C 须有 ${h}`)
  }
  c.ok(appendixC.includes('D-242') && appendixC.includes('P-105') && appendixC.includes('GK-SRS-20a') && appendixC.includes('GK-SRS-20b'),
    '附录 C 须承载方法论依据（20a/20b）与排期沿革（D-242/P-105）')
  c.ok(appendixC.includes('D-267') && appendixC.includes('D-318'), '附录 C.4 须有 D-267~D-318 功能演进索引')
  c.ok(/正文只陈述\*\*当前需求\*\*/.test(text) && /演进沿革一律见\*\*附录 B \/ 附录 C\*\*/.test(text),
    '头部阅读约定须声明「正文纯需求 / 历史沿革归附录」')
})

m.test('A3 最新需求回写（4 Tab / 15 页面 / 录入四模式 / 物理删除 / 同机 PG / 术语）', (c) => {
  c.ok(body.includes('4 Tab / 15 页面') && body.includes('91 个组件源码文件') && body.includes('26 controller'),
    '§4 规模现状须回写为 4 Tab / 15 页面 / 91 组件 / 26 controller')
  c.ok(!body.includes('智能客服 + 知识库管理 | `pages/chat`'), '§4 不得残留已删除的智能客服/知识库管理前端行')
  c.ok(body.includes('pages/guide') && body.includes('pages/doc-editor'), '§4 须含新手帮助与文件内容编辑辅助页')
  for (const mode of ['快速录入', '自动分题', '题答同传', '导入文档']) {
    c.ok(body.includes(mode), `§5.4 录入须含模式「${mode}」`)
  }
  c.ok(body.includes('整卷识别图片随文字存入收件箱') && body.includes('母卷随分题保存'), '§5.4 须含整卷图片随文字入库与母卷')
  c.ok(body.includes('calc(100% - 1px)') && body.includes('自绘') && body.includes('alwaysEmbed'), '§5.4/§6 须含 Android 输入修复边界')
  c.ok(body.includes('删除一律**物理删除**') && body.includes('derived_change_marks'), '§7 须为物理删除口径并含派生标记表')
  c.ok(body.includes('同机 PostgreSQL 17') && body.includes('5Mbps'), '§6/§8 须更正为同机 PG 与 5Mbps 带宽')
  c.ok(body.includes('登录失败不得阻塞使用'), '§3 须保留「登录失败不得阻塞使用」（M94 判据）')
  c.ok(!body.includes('题答分传'), '正文不得出现「题答分传」旧称')
  const appendixA = text.slice(text.indexOf('## 附录 A'), text.indexOf('## 附录 B'))
  c.ok(appendixA.includes('⛔ 题答分传') && appendixA.includes('题答同传') && appendixA.includes('母卷') && appendixA.includes('自绘占位'),
    '附录 A 须记 ⛔ 禁用说法「题答分传」并登记新术语')
})

m.test('B1 旧门禁仍成立：M94 断言「登录失败不得阻塞使用」', (c) => {
  c.ok(read(M94).includes('登录失败不得阻塞使用'), 'M94 须仍锁「登录失败不得阻塞使用」')
})

m.test('C1 文档闭环：附录 B v1.3 / 变更记录 v1.3 / 台账 D-319 / 当日日志', (c) => {
  c.ok(/\|\s*v1\.3\s*\|\s*2026-12-24\s*\|/.test(text), '附录 B 须有 v1.3（2026-12-24）变更行')
  c.ok(text.slice(text.indexOf('## 变更记录')).includes('v1.3'), '变更记录须有 v1.3 行')
  const dec = read(DECISION)
  c.ok(dec.includes('## D-319') && dec.includes('v1.3') && dec.includes('附录 C'), 'decision-log 须记 D-319（v1.3 + 附录 C）')
  const log = read(LOG)
  c.ok(log.includes('D-319') && log.includes('v1.3') && log.includes('附录 C'), '当日日志须记 D-319')
})

export default m
