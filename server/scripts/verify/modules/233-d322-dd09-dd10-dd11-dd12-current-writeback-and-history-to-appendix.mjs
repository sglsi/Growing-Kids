// 模块 233：D-322 DD-09 v1.2 / DD-10 v1.1 / DD-11 v1.1 / DD-12 v1.1 —— 按当前实现回写 + 历史沿革归附录
//
// ── 触发（思傅 2026-12-24）──────────────────────────────────────────────────
//   「继续进行 09-12 文档的更新」，范围按编号顺序确认为
//   GK-DD-09 / GK-DD-10 / GK-DD-11 / GK-DD-12；沿用 D-319 口径「只移历史沿革」：
//   正文陈述当前规范/算法/契约，版本变更与决策来源归附录 C，各模块关键流程保留。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 DD-09 v1.2：阅读约定 + 26 controller/126 处理器 + 同机 PG 拓扑 + subject-merge.ts
//      + §15 60s 硬顶与换 dist 六步 + 附录 C
//   A2 DD-10 v1.1：阅读约定 + 三条单一真源 + §5.9 D-291 反射率统一管线/D-292 握手
//      + §5.10 image-measure + §13 60s 硬顶 + 附录 C
//   A3 DD-11 v1.1：阅读约定 + §2.1 个人主体仅 mode=kb + §2.2 判定层 P0 六条硬闸
//      + 0021 review_events 唯一指标 + 附录 C
//   A4 DD-12 v1.1：阅读约定 + D-156 物理删除口径 + res.sendFile + 5Mbps + 备份链参数 + 附录 C
//   B1 门禁无隐藏依赖：M232/M230/M231 仍成立
//   C1 文档闭环：四份变更记录版本行 / 台账 D-322 / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M233', 'D-322 DD-09 v1.2 / DD-10 v1.1 / DD-11 v1.1 / DD-12 v1.1 按当前实现回写 + 历史沿革归附录')

const ROOT = path.resolve(process.cwd(), '..')
const DD09 = 'docs/design/GK-DD-09-后端详细设计.md'
const DD10 = 'docs/design/GK-DD-10-图像处理与OCR管线详细设计.md'
const DD11 = 'docs/design/GK-DD-11-AI与答案服务详细设计.md'
const DD12 = 'docs/design/GK-DD-12-存储与文件生命周期详细设计.md'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const mod = (f) => fs.readFileSync(path.join(ROOT, 'server/scripts/verify/modules', f), 'utf8').replace(/\r\n/g, '\n')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const d09 = read(DD09)
const d10 = read(DD10)
const d11 = read(DD11)
const d12 = read(DD12)

const appendixC = (s) =>
  ['## 附录 C', '### C.1', '### C.2'].every((h) => s.includes(h)) &&
  s.includes('## 变更记录（历史沿革）')

m.test('A1 DD-09 v1.2：26/126 规模 + 同机 PG + subject-merge + 60s 硬顶/换 dist 六步 + 附录 C', (c) => {
  c.ok(/版本：v1\.3/.test(d09) && /日期：2026-12-26/.test(d09), 'DD-09 须为 v1.3 / 2026-12-26（D-335 搜题口径统一）')
  c.ok(/正文陈述当前后端结构与规范/.test(d09) && /演进沿革一律见\*\*附录 C\*\*/.test(d09),
    'DD-09 头部阅读约定须声明「正文纯结构 / 历史沿革归附录 C」')
  c.ok(d09.includes('26 个 controller / 126 个处理器') && d09.includes('42.192.36.120')
    && d09.includes('PostgreSQL 17.11') && d09.includes('不是 supabase 云'),
    '头部/§2 须回写 26/126 规模与同机 PG 拓扑（D-248）')
  c.ok(d09.includes('auth/subject-merge.ts') && d09.includes('D-230') && d09.includes('M164'),
    '§9.1 须补 subject-merge.ts 唯一合并实现')
  c.ok(d09.includes('## 15. 60s 硬顶与异步任务') && d09.includes('shouldUseImageJob()')
    && d09.includes('15.1 换 dist 六步纪律') && d09.includes('D-257'),
    '§15 须含 60s 硬顶与换 dist 六步纪律')
  c.ok(appendixC(d09) && /\|\s*v1\.2\s*\|\s*2026-12-24\s*\|/.test(d09),
    'DD-09 须有附录 C 与 v1.2 变更记录行')
})

m.test('A2 DD-10 v1.1：三条单一真源 + D-291 统一管线/D-292 握手 + image-measure + 60s 硬顶 + 附录 C', (c) => {
  c.ok(/版本：v1\.1/.test(d10) && /日期：2026-12-24/.test(d10), 'DD-10 须为 v1.1 / 2026-12-24')
  c.ok(/正文陈述当前算法与管线规范/.test(d10) && /演进沿革一律见\*\*附录 C\*\*/.test(d10),
    'DD-10 头部阅读约定须声明「正文纯算法 / 历史沿革归附录 C」')
  c.ok(d10.includes('server/src/shared/preset-pixels.ts') && d10.includes('src/lib/image-measure.ts')
    && d10.includes("PRESET_ENGINE_VERSION = 'd291.1'") && d10.includes('preset:check'),
    '头部须登记三条单一真源与 D-292 版本握手')
  c.ok(d10.includes('### 5.9 预设像素引擎（单一真源，D-291 统一管线）')
    && d10.includes('反射率') && d10.includes('PRESET_PAPER_LO=0.75')
    && d10.includes('PRESET_LUT_SIZE') === false && d10.includes('2048 项色阶 LUT')
    && d10.includes('⛔ 再按 lowF') && d10.includes('D-292 版本握手'),
    '§5.9 须陈述 D-291 反射率统一管线、每图自适应锚点与 D-292 握手')
  c.ok(d10.includes('### 5.10 图片尺寸量取（唯一实现，D-229）')
    && d10.includes('getImageInfo') && d10.includes('hideLoadingSafe()')
    && d10.includes('## 13. 60s 硬顶与异步任务'),
    '§5.10 须含 image-measure 真源、§13 须含 60s 硬顶')
  c.ok(appendixC(d10) && /\|\s*v1\.1\s*\|\s*2026-12-24\s*\|/.test(d10),
    'DD-10 须有附录 C 与 v1.1 变更记录行')
})

m.test('A3 DD-11 v1.1：个人主体仅 mode=kb + 判定层 P0 六条硬闸 + 0021 唯一指标 + 附录 C', (c) => {
  c.ok(/版本：v1\.2/.test(d11) && /日期：2026-12-26/.test(d11), 'DD-11 须为 v1.2 / 2026-12-26（D-335 搜题口径统一）')
  c.ok(/正文陈述当前检索与判定规范/.test(d11) && /演进沿革一律见\*\*附录 C\*\*/.test(d11),
    'DD-11 头部阅读约定须声明「正文纯规范 / 历史沿革归附录 C」')
  c.ok(d11.includes('### 2.1 个人主体下的可见性') && d11.includes('requireAiEnabled')
    && d11.includes('只放行 `mode=kb`') && d11.includes('requireUserId'),
    '§2.1 须回写个人主体仅 mode=kb 对用户可见')
  c.ok(d11.includes('### 2.2 判定层红线') && d11.includes('server/src/shared/question-match.ts')
    && d11.includes('P0 六条硬闸串联否决') && d11.includes('举证倒置')
    && d11.includes('向量库 / Reranker / LLM 兜底') && d11.includes('0021 review_events'),
    '§2.2 须含判定层 P0 六条硬闸、举证倒置与 0021 唯一够格指标')
  c.ok(d11.includes('⛔ 宣称命中提升 / 误判归零 / 全覆盖') && d11.includes('P-013 / P-014'),
    '§2.2 须含禁宣称为与已证伪路线')
  c.ok(appendixC(d11) && /\|\s*v1\.1\s*\|\s*2026-12-24\s*\|/.test(d11),
    'DD-11 须有附录 C 与 v1.1 变更记录行')
})

m.test('A4 DD-12 v1.1：D-156 物理删除 + res.sendFile + 5Mbps + 备份链参数 + 附录 C', (c) => {
  c.ok(/版本：v1\.1/.test(d12) && /日期：2026-12-24/.test(d12), 'DD-12 须为 v1.1 / 2026-12-24')
  c.ok(/正文陈述当前存储与生命周期规范/.test(d12) && /演进沿革一律见\*\*附录 C\*\*/.test(d12),
    'DD-12 头部阅读约定须声明「正文纯规范 / 历史沿革归附录 C」')
  c.ok(d12.includes('条目删除即物理删除（D-156') && d12.includes('releaseMany')
    && d12.includes('无回收站') && d12.includes('只对真删行'),
    '§5.1/§5.3 须含物理删除口径与只对真删行 releaseMany')
  c.ok(d12.includes('res.sendFile') && d12.includes('5Mbps')
    && d12.includes('04ce97bcb306') && d12.includes('49ms') && d12.includes('06:35'),
    '§6.2/§10 须含 res.sendFile、5Mbps 出口与备份链现行参数')
  c.ok(appendixC(d12) && /\|\s*v1\.1\s*\|\s*2026-12-24\s*\|/.test(d12),
    'DD-12 须有附录 C 与 v1.1 变更记录行')
})

m.test('B1 旧门禁仍成立：M232 / M230 / M231', (c) => {
  c.ok(mod('232-d321-add05-add06-add07-dd08-current-writeback-and-history-to-appendix.mjs').includes('M232'),
    'M232 须仍锁 05-08 文档')
  c.ok(mod('230-d319-srs01-v13-body-pure-and-history-to-appendix.mjs').includes('M230')
    && mod('231-d320-srs02-srs03-add04-current-writeback-and-history-to-appendix.mjs').includes('M231'),
    'M230/M231 须仍成立')
})

m.test('C1 文档闭环：四份变更记录版本行 / 台账 D-322 / 当日日志', (c) => {
  const dec = read(DECISION)
  c.ok(dec.includes('## D-322') && dec.includes('DD-09 v1.2') && dec.includes('DD-10 v1.1')
    && dec.includes('DD-11 v1.1') && dec.includes('DD-12 v1.1'),
    'decision-log 须记 D-322 四份文档版本')
  const log = read(LOG)
  c.ok(log.includes('D-322') && log.includes('DD-09') && log.includes('DD-12'),
    '当日日志须记 D-322')
})

export default m
