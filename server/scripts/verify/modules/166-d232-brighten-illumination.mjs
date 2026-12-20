// 模块 166：D-232 brighten 档光照归一化力度单独 0.65（去块状阴影，不伤字）（2026-12-08）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅给「语文 周测 答案 小程序增亮 20261204.jpg」：增亮成品背景不干净、
//   中下部有明显黑色块状阴影；且手机切滤镜预览变慢（另案，待真机耗时日志）。
//
// ── 定因 ────────────────────────────────────────────────────────────────────
//   所有档共用前置 normalizeIllumination(d,w,h,0.5)，力度 0.5 拉不平原图明暗梯度
//   （右上角 199 → 左下角 122）；增亮档文档曲线 thetaHigh=214 只压白 ≥214 的像素，
//   落在 184~213 的留在灰区 ⇒ 块状阴影。量化：8×8 网格 gridmin 185 / spread 70。
//   用户成品与当前真源重渲染图逐格一致（差 ≤2）⇒ 是算法问题，不是旧包。
//
// ── 参数网格（生产 /image/ocr-page fast，语文 1080×1499 + 数学 690×569 / 26 锚点）──
//   ❌ 降 thetaHigh 214→190：阴影 gridmin 185→204，但数学图掉到 24/26，
//      漏「问题探究」「花卉」，CER 0.029→0.069 —— 硬切中间调伤浅色笔迹（D-200 同向）。
//   ✅ 抬归一化力度 0.5→0.65：gridmin 185→202 / spread 70→53，
//      数学图 26/26 不丢、CER 0.027（比改前 brighten 的 0.029 还略好）。
//   差别：归一化是等比抬增益、保留层次；压阈值是硬切中间调，必然伤字。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A brighten 用 0.65、其它档仍 0.5（负向断言剥注释）
//   B 不许用降 thetaHigh 修阴影（会被误当成"更白"的捷径）
//   C 前端生成副本同步
//   D 决策台账在场

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M166', 'D-232 brighten 光照归一化 0.65（去阴影不伤字）')

const ROOT = path.resolve(process.cwd(), '..')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

m.test('A1 真源：brighten 用 0.65 归一化力度（D-234 起三档统一 0.65）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/const illumStrength = (?:preset === 'brighten' \? 0\.65 : 0\.5|0\.65|preset !== 'gray' && lowF > 0 \? LOW_DOC_ILLUM_STRENGTH : 0\.65)/.test(s),
    '🔴 D-232/D-234：brighten 常规链 0.65 —— 消块状阴影；D-287 起低对比非 gray 支路用 LOW_DOC_ILLUM_STRENGTH(0.78)，gray/高对比仍 0.65，⛔ 不许退回 0.5')
  c.ok(/normalizeIllumination\(d, w, h, illumStrength, illumAdaptive\)/.test(s),
    '前置归一化必须吃这个按档力度变量（D-255 起还带 adaptive 参数），而不是写死 0.5')
})

m.test('A2 ⛔ 不许退回全局写死 0.5 / 0.9', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(!/normalizeIllumination\(d, w, h, 0\.5\)/.test(s),
    '🔴 全局写死 0.5 = 回到块状阴影；0.9 = 洗掉浅色笔迹（D-200 教训）')
  c.ok(!/normalizeIllumination\(d, w, h, 0\.9\)/.test(s), '⛔ 0.9 不许回来')
})

m.test('B1 brighten 由 D-265 反射率链接管（旧 214 文档曲线已退场）；⛔ 不许用降 thetaHigh 修阴影', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf("if (preset === 'brighten')")
  const j = s.indexOf("if (preset === 'gray')", i)
  c.ok(i > 0 && j > i, '找不到 brighten 分支边界（结构变了要同步本断言）')
  const branch = s.slice(i, j)
  // 🔴 D-265（2026-12-16）：brighten 改走反射率归一化 + 墨迹加深（背景净化），
  //    D-232 的文档曲线(214/90/0.55/30)随之退场；D-232 的教训（⛔ 压阈值修阴影会掉字）仍锁。
  c.ok(/applyReflectanceBrighten\(d, n, w, h, slider, lowMix\)/.test(branch),
    '🔴 D-265/D-267：brighten 必须走反射率归一化链 applyReflectanceBrighten（固定白点 214 已被实测取代；低对比加成走 lowMix 参数）')
  c.ok(!/applyDocumentCurve\(g, n, (?:214|190|170|180|200)\b/.test(branch),
    '⛔ D-232：thetaHigh 降到 190/170 实测数学图掉到 24/26、CER 0.069；214 硬压白也被 D-265 取代（阴影/背透压不净）')
  c.ok(!/applyDocumentCurve\(g, n, (?:190|170|180|200)\b/.test(s),
    '⛔ 全源不许出现 190/170/180/200 论文档曲线（D-232 实测掉字）')
})

m.test('C1 前端生成副本必须同步按档力度', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/const illumStrength = (?:preset === 'brighten' \? 0\.65 : 0\.5|0\.65|preset !== 'gray' && lowF > 0 \? LOW_DOC_ILLUM_STRENGTH : 0\.65)/.test(s) &&
    /normalizeIllumination\(d, w, h, illumStrength, illumAdaptive\)/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；' +
    '两边力度不同 = 手机预览与后端成品又一次分裂')
})

m.test('D1 决策台账必须在场', (c) => {
  const log = read(DECISION)
  c.ok(/## D-232/.test(log), '`docs/design/method/decision-log.md` 缺 D-232')
})

export default m
