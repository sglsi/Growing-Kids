// 模块 165：D-231 enhance 档锐化必须克制（降锐化 ≠ 加墨迹）（2026-12-08）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅对比「语文试卷原图 / 全能扫描王处理后」要求优化小程序图片效果，
//   并提出「先跑 OCR 实测再定」「先跑数学图基线」两步确认。
//
// ── 实测（生产 /image/ocr-page fast，26 锚点，D-200 那张 690×569 数学图）───
//   当前 enhance（锐化 0.375，slider=0.5）：25/26 漏「问题探究」，CER 0.033
//   v1/v2/v3「加文档曲线做墨迹加实」：24~26/26，CER 0.040~0.044 ⇒ ❌ 全部淘汰
//   v4「只把锐化降到 0.25」：26/26，CER 0.027 ⇒ ✅ 采用
//   放大看「问题探究」四个字：旧版被锐化成粘连墨团，v4 笔画分离可辨。
//
//   ⚠️ 反直觉但重要：**想让字更像扫描王的厚黑字，正确动作是降低锐化**，
//      不是加墨迹/二值化。D-200 已证 bw 硬二值会掉召回；本轮证 enhance 加曲线同样掉。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 新公式存在、旧公式不许回来（负向断言必须剥注释）
//   B enhance 分支不许再加文档曲线 / 二值化（防「墨迹加实」回退）
//   C 前端生成副本同步
//   D 决策台账与实测报告在场

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M165', 'D-231 enhance 锐化限幅（降锐化去粘连）')

const ROOT = path.resolve(process.cwd(), '..')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/试卷图片处理效果OCR对照实测-20261208.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

m.test('A1 真源必须用新锐化公式（s=0.5 → 0.25）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/Math\.min\(0\.45,\s*0\.10 \+ slider \* 0\.30\)/.test(s),
    '🔴 D-231：锐化公式必须是 `Math.min(0.45, 0.10 + slider * 0.30)` —— ' +
    's=0.5 从 0.375 降到 0.25，数学图锚点 25/26 → 26/26、CER 0.033 → 0.027')
})

m.test('A2 ⛔ 旧公式不得回来（0.15 + slider*0.45）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(!/0\.15 \+ slider \* 0\.45/.test(s),
    '🔴 D-231：旧公式 s=0.5 给出 0.375，把「问题探究」锐化成粘连墨团、锚点掉到 25/26')
  c.ok(!/Math\.min\(0\.6,/.test(s),
    '上限 0.6 是旧管线遗留；新上限 0.45，⛔ 别放回去')
})

m.test('B1 enhance 分支 ⛔ 不得加文档曲线 / 二值化（「墨迹加实」已实测淘汰）', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf("if (preset === 'enhance')")
  const j = s.indexOf("if (preset === 'bw')", i)
  c.ok(i > 0 && j > i, '找不到 enhance 分支边界（结构变了要同步本断言）')
  const branch = s.slice(i, j)
  c.ok(!/applyDocumentCurve\s*\(/.test(branch) && !/binarizeWhiteBgBlackInk\s*\(/.test(branch),
    '🔴 D-231：v1/v2/v3 三组「加文档曲线做墨迹加实」实测 CER 0.040~0.044，' +
    '全部劣于降锐化方案（0.027）；⛔ 别把二值化/强墨迹塞回 enhance')
})

m.test('C1 前端生成副本必须同步新公式', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/Math\.min\(0\.45,\s*0\.10 \+ slider \* 0\.30\)/.test(s),
    '🔴 D-200/D-231：前端副本由 `scripts/sync-preset-pixels.mjs` 生成；' +
    '两边公式不同 = 预览与成品又一次分裂')
})

m.test('D1 决策台账与实测报告必须在场', (c) => {
  const log = read(DECISION)
  c.ok(/## D-231/.test(log), '`docs/design/method/decision-log.md` 缺 D-231')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), '缺 D-231 的 OCR 对照实测报告')
  const rep = read(REPORT)
  c.ok(/问题探究/.test(rep) && /0\.027/.test(rep),
    '报告必须写明回归判据（问题探究命中、CER 0.027），否则下一个人会重走「加墨迹」的错路')
})

export default m
