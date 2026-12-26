// 模块 231：D-320 SRS-02 v1.6 / SRS-03 v3.14 / ADD-04 v1.1 —— 按当前实现回写 + 历史沿革归附录
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「按以上要求继续进行 02-04 文档的更新」，范围确认为 GK-SRS-02 / GK-SRS-03 / GK-ADD-04；
//   沿用 D-319 口径「只移历史沿革」：正文保留关键流程/当前规范，版本变更与决策来源归附录。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 SRS-02 v1.6：阅读约定 + 4 Tab / 15 页面 / 54 基础 UI + 37 业务组件 /
//       TabBar selectedColor #0B7A55 / 无聊天与知识库页 / 输入框与 Android 边界 / 附录 B/C
//   A2 SRS-03 v3.14：阅读约定 + 正文无决策编号（变更记录保留）+ 录入四模式 +
//       清理重复段落与编号冲突 + 版本行 v3.14 / 变更记录历史沿革标注
//   A3 ADD-04 v1.1：阅读约定 + 4 Tab/15 页面 / 26 controller/126 处理器 /
//       同机 PG 17.11 / 5Mbps / 生产实况 / 附录 A/B/C（ADR 与演进路线归附录）
//   B1 旧门禁仍成立：M124/M125 断 SRS-02 符号栏口径；M227/M228/M229 断 SRS-03 v3.14
//   C1 文档闭环：三份变更记录版本行 / 台账 D-320 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M231', 'D-320 SRS-02 v1.6 / SRS-03 v3.14 / ADD-04 v1.1 按当前实现回写 + 历史沿革归附录')

const ROOT = path.resolve(process.cwd(), '..')
const SRS02 = 'docs/design/GK-SRS-02-交互与视觉设计规范.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const ADD04 = 'docs/design/GK-ADD-04-系统架构设计说明书.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const mod = (f) => fs.readFileSync(path.join(ROOT, 'server/scripts/verify/modules', f), 'utf8').replace(/\r\n/g, '\n')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const s02 = read(SRS02)
const s03 = read(SRS03)
const a04 = read(ADD04)

m.test('A1 SRS-02 v1.6：当前规范回写 + 历史沿革归附录 B/C', (c) => {
  c.ok(/版本：v1\.6/.test(s02) && /日期：2026-12-24/.test(s02), 'SRS-02 须为 v1.6 / 2026-12-24')
  c.ok(/正文只陈述\*\*当前规范\*\*/.test(s02) && /演进沿革一律见\*\*附录 B \/ 附录 C\*\*/.test(s02),
    'SRS-02 头部阅读约定须声明「正文纯规范 / 历史沿革归附录」')
  const body = s02.slice(s02.indexOf('## 1. '), s02.indexOf('## 附录 A'))
  c.ok(body.includes('### 2.1 TabBar（4 个）') && body.includes('### 2.2 页面树（15 个）'),
    '§2 信息架构须回写 4 Tab / 15 页面')
  c.ok(body.includes('#0B7A55') && body.includes('⛔ 智能客服') && body.includes('doc-editor'),
    '§2 须更正 TabBar selectedColor、标注客服页已删、补 doc-editor')
  c.ok(body.includes('54 个 shadcn 风格组件') && body.includes('**业务组件**（37 个'),
    '§11 组件库须回写 54 基础 UI + 37 业务组件')
  c.ok(body.includes('calc(100% - 1px)') && body.includes('自绘占位') && body.includes('alwaysEmbed')
    && body.includes('image-measure.ts') && body.includes('preset-pixels.ts'),
    '§5/§7 须含 Android 输入/占位边界与图片/像素单一真源')
  c.ok(body.includes('`Network.request` 必显式 timeout ≤55s') && body.includes('60s 硬顶'),
    '§8/§10 须含 60s 硬顶')
  c.ok(!/\[DP\]-\d{3}/.test(body) && !body.includes('2026-10-24 思傅定，松绿偏深偏灰'),
    '正文不得残留决策编号与品牌色沿革细节（归附录 C）')
  for (const h of ['## 附录 A', '## 附录 B', '## 附录 C', '### C.1', '### C.2', '### C.3', '### C.4']) {
    c.ok(s02.includes(h), `SRS-02 须有 ${h}`)
  }
  c.ok(/\|\s*v1\.6\s*\|\s*2026-12-24\s*\|/.test(s02), 'SRS-02 附录 B 须有 v1.6 变更行')
})

m.test('A2 SRS-03 v3.14：正文清理重复/编号冲突/决策编号，版本行与变更记录保留', (c) => {
  c.ok(/版本：v3\.14/.test(s03) && /日期：2026-12-24/.test(s03), 'SRS-03 版本须仍为 v3.14 / 2026-12-24')
  c.ok(/正文只陈述\*\*当前怎么用\*\*/.test(s03) && /变更记录（历史沿革）/.test(s03),
    'SRS-03 须有阅读约定并把变更记录标为历史沿革')
  const body = s03.slice(s03.indexOf('## 1. '), s03.indexOf('## 变更记录'))
  c.ok(body.includes('四种录入功能') && body.includes('快速录入 / 自动分题 / 题答同传 / 导入文档'),
    '§3 须为「四种录入功能」并与四模式一致')
  c.ok(!body.includes('拍整页再切题') && !body.includes('**方式一：拍整页再切题'),
    '§3 不得残留重复的「拍整页再切题」段落')
  c.ok(body.includes('**方式二：题答同传') && body.includes('**方式三：直接裁剪一道题')
    && body.includes('**方式四：只存图不识字'), '§3 录入方式编号须连续无冲突')
  c.ok(!/\bD-\d{3}\b/.test(body), 'SRS-03 正文（不含头部状态行/变更记录）不得出现决策编号')
  const head = s03.slice(0, s03.indexOf('## 1. '))
  c.ok(head.includes('覆盖至 D-318'), '头部状态行保留「覆盖至 D-318」封面口径')
  c.ok(/\|\s*v3\.14\s*\|\s*2026-12-24\s*\|/.test(s03) && s03.includes('D-318'),
    '变更记录须保留 v3.14 行与 D-318（M227/M228/M229 判据）')
})

m.test('A3 ADD-04 v1.1：架构事实回写 + ADR/演进归附录 A/B/C', (c) => {
  c.ok(/版本：v1\.2/.test(a04) && /日期：2026-12-26/.test(a04), 'ADD-04 须为 v1.2 / 2026-12-26（D-335 搜题口径统一）')
  c.ok(/正文只陈述\*\*当前架构\*\*/.test(a04) && /演进沿革一律见\*\*附录 B \/ 附录 C\*\*/.test(a04),
    'ADD-04 头部阅读约定须声明「正文纯架构 / 演进沿革归附录」')
  const body = a04.slice(a04.indexOf('## 1. '), a04.indexOf('## 附录 A'))
  c.ok(body.includes('4 Tab · 15 页面') && body.includes('26 controller / 126 处理器')
    && body.includes('54 个本地 shadcn 风格组件'), '§3/§4 须回写实际规模')
  c.ok(body.includes('PostgreSQL 17.11') && body.includes('5Mbps') && body.includes('42.192.36.120')
    && body.includes('deep-root.cn'), '§2.3/§5 须回写同机 PG 17.11 / 5Mbps / L3 / 自有域名')
  c.ok(body.includes('29 张业务表') && body.includes('45 条迁移') && body.includes('47 个迁移文件'),
    '§4/§5.1 须回写生产表数与迁移口径')
  c.ok(body.includes('**唯一对用户开放的搜题入口**') && body.includes('AI_PUBLIC_ENTRY=false')
    && body.includes('subject-merge.ts') && body.includes('物理删除'),
    '§6/§10 须回写个人主体搜题边界、subject-merge 与物理删除')
  c.ok(body.includes('sha256') && body.includes('install -o gk -g gk -m 644')
    && body.includes('calc(100% - 1px)') === false, '§5.1 须含换 dist 六步纪律；正文不混入前端输入细节')
  c.ok(!body.includes('## 11. 架构决策记录') && !body.includes('## 12. 演进路线'),
    'ADR 与演进路线须移出正文到附录 C')
  for (const h of ['## 附录 A', '## 附录 B', '## 附录 C', '### C.1', '### C.2', '### C.3', '### C.4']) {
    c.ok(a04.includes(h), `ADD-04 须有 ${h}`)
  }
  c.ok(a04.slice(a04.indexOf('## 附录 C')).includes('ADR-012') && a04.includes('**未采用**'),
    '附录 C.3 须承载 ADR-001~012 并标 ADR-006 未采用')
  c.ok(/\|\s*v1\.1\s*\|\s*2026-12-24\s*\|/.test(a04), 'ADD-04 附录 B 须有 v1.1 变更行')
})

m.test('B1 旧门禁仍成立：SRS-02 符号栏口径与 SRS-03 v3.14 版本断言', (c) => {
  c.ok(mod('124-p063-p3-efficiency.mjs').includes('我常用'), 'M124 须仍锁 SRS-02「我常用」')
  c.ok(mod('125-p065-library-index-entry.mjs').includes('≥1 个符号'), 'M125 须仍锁 SRS-02「≥1 个符号」')
  c.ok(mod('227-d316-rename-and-seq-input-explicit-geometry.mjs').includes('/版本：v3\\.14/')
    && mod('228-d317-android-input-scrollview-height-and-always-embed.mjs').includes('/版本：v3\\.14/')
    && mod('229-d318-custom-placeholder-overlay.mjs').includes('/版本：v3\\.14/'),
    'M227/M228/M229 须仍锁 SRS-03 v3.14')
})

m.test('C1 文档闭环：三份变更记录版本行 / 台账 D-320 / 当日日志', (c) => {
  const dec = read(DECISION)
  c.ok(dec.includes('## D-320') && dec.includes('v1.6') && dec.includes('v1.1') && dec.includes('附录 C'),
    'decision-log 须记 D-320（SRS-02 v1.6 / ADD-04 v1.1 / 附录 C）')
  const log = read(LOG)
  c.ok(log.includes('D-320') && log.includes('v1.6') && log.includes('v1.1'), '当日日志须记 D-320')
})

export default m
