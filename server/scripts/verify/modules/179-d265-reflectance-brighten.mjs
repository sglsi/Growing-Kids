// 模块 179：D-265 增亮档「反射率归一化 + 轻度墨迹加深」（背景净化，仅 brighten）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-16 对标「三中 九上 数学 月考 202612 答案」前 5 页（其他软件处理效果）：
//   「背景近乎无杂」为目标、文字仍喜欢旧增亮（现增亮）的黑度。
//   旧 brighten 链（normalizeIllumination 0.65+自适应 → gamma → 文档曲线 214/90/0.55）
//   在固定白点 214 以下的浅灰阴影/背透处留灰块（背景带 <250 1.75–5.00%，目标 1.20–2.54%）。
//   离线原型（除法反射率 bg = maxFilter+boxBlur）背景 <250 → 0.00–0.01%，
//   再加一步轻度墨迹加深 out=255·(out/255)^(1+k)（k=0.75）恢复文字黑度；OCR 快速引擎
//   本实现真跑 1822 字符 / 51 锚点（旧增亮 1792 / 51），无劣化。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 真源常量：白点 0.86 / 基 gamma 0.85 / 墨迹加深斜率 1.5 / 对比斜率 0.30
//   A2 applyReflectanceBrighten：1/4 网格 maxFilter+boxBlur 估纸面 → r/bg/t →
//      gamma LUT（⛔ 逐像素 Math.pow）→ 对比 → writeGrayToRgba
//   A3 仅 brighten 走新链；gray/enhance/bw 原链与 normalizeIllumination 本体未动
//   B1 前端生成副本同步（preset:sync 产物含同一实现）
//   C1 台账 D-265 + 实测数字在场（含「未真机」标注）

// ── 2026-12-20 D-291 同步：
//   旧 D-265「brighten 专属反射率链 + 固定白点 0.86」已并入统一引擎（四档同一反射率管线），
//   本模块改锁统一反射率域常量 / 自适应黑白场 / 2048 LUT；D-265 历史实测保留在台账。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M179', 'D-265 增亮档反射率归一化 + 轻度墨迹加深（背景净化，仅 brighten）')

const ROOT = path.resolve(process.cwd(), '..')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-107-增亮档反射率归一化与墨迹加深-D265.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

const reflFn = (s) => {
  const i = s.indexOf('export function applyReflectanceBrighten')
  const j = s.indexOf('export function applyPresetPixels', i)
  return i > 0 && j > i ? s.slice(i, j) : ''
}

m.test('A1 真源锚点常量：反射率域 [0,1.25]、纸面峰区间 [0.75,1.08]、左肩 0.06、墨迹 p1、最小跨度 0.08（D-291 统一）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_R_MAX = 1\.25\b/.test(s),
    '🔴 D-291：反射率值域上限 1.25（g/bg 理论可达 >1；超出夹到末桶=白）')
  c.ok(/export const PRESET_PAPER_LO = 0\.75\b/.test(s) && /export const PRESET_PAPER_HI = 1\.08\b/.test(s),
    '纸面峰搜索区间 [0.55,1.08]：低于 LO 是阴影/墨，高于 HI 是过曝高光')
  c.ok(/export const PRESET_SHOULDER_FRAC = 0\.06\b/.test(s),
    '白场取纸面峰左肩密度降到峰值 6% 处（每图自适应，替代旧固定白点 0.86 / 固定 214 曲线）')
  c.ok(/export const PRESET_INK_PCT = 0\.01\b/.test(s) && /export const PRESET_MIN_SPAN = 0\.08\b/.test(s),
    '黑场取反射率 p1；最小跨度 0.08 防全图同色除零/过冲')
})

m.test('A2 反射率管线：网格估纸面 → r=g/bg → 直方图锚点 → 2048 LUT（⛔ 逐像素 Math.pow）', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function applyPresetPixels')
  const fn = i >= 0 ? s.slice(i) : ''
  c.ok(/const DS = PRESET_DS/.test(fn), '纸面估计必须在 1/4 降采样网格做')
  c.ok(/maxFilter\(small, gw, gh, kDil, t1, dil\)/.test(fn) &&
    /boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(fn),
    '🔴 局部纸面 bg 必须由 maxFilter（抹墨）+ boxBlur（抹纸纹）估计')
  c.ok(/const r = gray\[base \+ x\] \/ \(bgv > 1 \? bgv : 1\)/.test(fn),
    '🔴 反射率 r = g / max(bg,1)：阴影乘性衰减在除法中抵消，不再用固定白点 0.86')
  c.ok(/const inkTarget = n \* PRESET_INK_PCT/.test(fn) &&
    /let inkLevel = binR\(inkB\)/.test(fn),
    '黑场 = 反射率直方图 p1；白场 = 纸面峰左肩（见 M166/M291）')
  c.ok(/const LUTN = PRESET_LUT_SIZE/.test(fn) && /255 \* Math\.pow\(t, gamma\)/.test(fn),
    '色阶必须在反射率域建 2048 项 LUT；⛔ 逐像素 Math.pow')
  c.ok(/d\[j\] = d\[j \+ 1\] = d\[j \+ 2\] = out/.test(fn), '必须写回灰阶（三通道同值）')
})

m.test('A3 四档同一反射率管线（不再 brighten 专属）；固定白点/曲线/二值化不得回来', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_GAMMA[\s\S]*?brighten: \[0\.95, 0\.95\]/.test(s),
    'brighten 只是 PRESET_GAMMA 表一行（0.95+0.95s），⛔ 不再有专属 applyReflectanceBrighten')
  c.ok(!/REFLECT_WHITE_POINT|REFLECT_BASE_GAMMA|REFLECT_INK_DEEPEN_SLOPE|applyReflectanceBrighten/.test(s),
    '🔴 D-291：固定白点 0.86 / 基 gamma 0.85 / 墨迹加深斜率 1.5 均已退场——它们是「换图落点漂移」的来源')
  c.ok(!/applyDocumentCurve|stretchPercentileGray|applyDocumentBwPixels|applyLowContrastDocTone|binarizeWhiteBgBlackInk/.test(s),
    '⛔ 旧固定文档曲线/百分位拉伸/低对比曲线/硬二值化都不得回到真源')
  c.ok(/if \(!gammaPair\) return null/.test(s), '档位只通过 PRESET_GAMMA 分发')
})

m.test('B1 前端生成副本同步（同一实现 + 常量）', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export const PRESET_R_MAX = 1\.25\b/.test(s) &&
    /export const PRESET_SHOULDER_FRAC = 0\.06\b/.test(s) &&
    /const r = gray\[base \+ x\] \/ \(bgv > 1 \? bgv : 1\)/.test(s) &&
    /export const PRESET_GAMMA[\s\S]*?brighten: \[0\.95, 0\.95\]/.test(s) &&
    /const LUTN = PRESET_LUT_SIZE/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；副本落后 = 手机预览与后端成品再次分裂')
})

m.test('C1 台账 D-265 + 提案 P-107 + 实测数字在场（含未真机标注）', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '缺少提案 P-107')
  const d = read(DECISION)
  const i = d.indexOf('## D-265')
  c.ok(i > 0, '`docs/design/method/decision-log.md` 缺 D-265 条目')
  const sec = i > 0 ? d.slice(i, i + 8000) : ''
  c.ok(/REFLECT_WHITE_POINT|0\.86/.test(sec) && /0\.75|墨迹加深/.test(sec),
    'D-265 必须记录白点 0.86 与墨迹加深 k=0.75')
  c.ok(/0\.00|0\.01/.test(sec) && /1822|51/.test(sec),
    'D-265 必须记录实测：背景带 <250 0.00–0.01%、OCR 1822 字符 / 51 锚点')
  c.ok(/未真机|真机/.test(sec), 'D-265 必须标注真机验收状态（未真机不宣称已上线可用）')
  c.ok(/A|替换/.test(sec) && /B|追加/.test(sec), 'D-265 必须记录「替换 vs 旧链后追加」的取舍依据')
})

export default m
