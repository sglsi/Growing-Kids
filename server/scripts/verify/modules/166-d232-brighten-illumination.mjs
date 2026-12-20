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

// ── 2026-12-20 D-291 同步：
//   旧「按档 strength 0.5/0.65/0.78 + 固定文档曲线」全部退场，改锁统一局部纸面估计
//   与每图自适应黑白场（D-232 的教训「⛔ 固定阈值硬切伤字」仍成立）。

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

m.test('A1 真源：四档共用同一局部纸面估计（1/4 网格 maxFilter+boxBlur），不再按档设归一化力度', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_DS = 4\b/.test(s) &&
    /export const PRESET_DIL_DIV = 80\b/.test(s) && /export const PRESET_DIL_MIN = 3\b/.test(s) && /export const PRESET_DIL_MAX = 9\b/.test(s) &&
    /export const PRESET_BLUR_DIV = 25\b/.test(s) && /export const PRESET_BLUR_MIN = 7\b/.test(s) && /export const PRESET_BLUR_MAX = 15\b/.test(s),
    '🔴 D-291：纸面估计核参数统一成常量（膨胀 short/80 夹 3..9、平滑 short/25 夹 7..15，1/4 网格）')
  c.ok(/maxFilter\(small, gw, gh, kDil, t1, dil\)/.test(s) && /boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(s),
    '局部纸面背景须由 maxFilter（抹墨）+ boxBlur（抹纸纹）估计，四档同一实现')
  c.ok(!/illumStrength|normalizeIllumination|LOW_DOC_ILLUM_STRENGTH|lowMix/.test(s),
    '⛔ D-291：不许再按档设归一化力度（0.5/0.65/0.78）或按 lowF 分叉——固定力度正是「修一张坏另一张」的根因')
})

m.test('A2 ⛔ 不许退回任何固定强度/固定阈值硬压白', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(!/normalizeIllumination\(d, w, h, (?:0\.5|0\.65|0\.78|0\.9)/.test(s),
    '🔴 固定强度 0.5/0.65/0.78/0.9 全部退场：背景归一化在反射率域逐像素相除，无全局 strength 标量')
  c.ok(!/thetaHigh|applyDocumentCurve|REFLECT_WHITE_POINT/.test(s),
    '⛔ 固定白场/固定文档曲线（214/222/205/0.86）正是换图落点漂移的根因，不得回来')
})

m.test('B1 白场由本图纸面直方图众数左肩决定（非固定 214/222/205），锚点随图自适应', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/let modeB = b0/.test(s) && /for \(let b = b0; b <= b1; b\+\+\)/.test(s),
    '纸面峰须在 [PRESET_PAPER_LO, PRESET_PAPER_HI] 区间扫直方图众数')
  c.ok(/while \(leftB > b0 && sm\(leftB\) >= peak \* PRESET_SHOULDER_FRAC\) leftB--/.test(s) &&
    /if \(white < PRESET_PAPER_LO\) white = PRESET_PAPER_LO/.test(s),
    '白场须取纸面峰左肩密度降到峰值的 PRESET_SHOULDER_FRAC 处，并有下沿兜底')
  c.ok(/const inkTarget = n \* PRESET_INK_PCT/.test(s) || /n \* PRESET_INK_PCT/.test(s),
    '黑场须取反射率直方图 p1（每图自适应，不写死）')
})

m.test('C1 前端生成副本必须同步统一纸面估计', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export const PRESET_DS = 4\b/.test(s) &&
    /export const PRESET_DIL_DIV = 80\b/.test(s) &&
    /export const PRESET_BLUR_DIV = 25\b/.test(s) &&
    /maxFilter\(small, gw, gh, kDil, t1, dil\)/.test(s) &&
    /boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；两边估计器不同 = 预览与成品再次分裂')
})

m.test('D1 决策台账必须在场', (c) => {
  const log = read(DECISION)
  c.ok(/## D-232/.test(log), '`docs/design/method/decision-log.md` 缺 D-232')
})

export default m
