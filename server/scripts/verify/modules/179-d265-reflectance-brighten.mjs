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

m.test('A1 真源常量：白点 0.86、基 gamma 0.85、墨迹加深斜率 1.5、对比斜率 0.30', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const REFLECT_WHITE_POINT = 0\.86\b/.test(s),
    '🔴 D-265：白点 t=0.86 —— 5 页实测最优；⛔ 不许回到固定 thetaHigh=214 的硬压白')
  c.ok(/export const REFLECT_BASE_GAMMA = 0\.85\b/.test(s),
    'D-265：反射率空间基础 gamma 0.85（与离线原型一致）')
  c.ok(/export const REFLECT_INK_DEEPEN_SLOPE = 1\.5\b/.test(s),
    'D-265：墨迹加深斜率 1.5 ⇒ s=0.5 时 k=0.75（实测恢复旧增亮文字黑度）')
  c.ok(/export const REFLECT_CONTRAST_SLOPE = 0\.30\b/.test(s),
    'D-265：对比斜率 0.30 ⇒ s=0.5 时 1.15')
})

m.test('A2 applyReflectanceBrighten：网格估纸面 → 反射率白点 → gamma LUT → 对比', (c) => {
  const s = stripComments(read(TRUTH))
  const fn = reflFn(s)
  c.ok(!!fn, '缺少 export function applyReflectanceBrighten')
  if (!fn) return
  c.ok(/const DS = 4\b/.test(fn), '纸面估计必须在 1/4 降采样网格做（与前序归一化同口径，性能同量级）')
  c.ok(/maxFilter\(small, gw, gh, kDil, t1, dil\)/.test(fn) &&
    /boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(fn),
    '🔴 局部纸面 bg 必须由 maxFilter（抹墨）+ boxBlur（抹纸纹）估计 —— 硬阈值白化会把阴影切成黑块（已实测）')
  c.ok(/const kDil = odd\(Math\.max\(5, Math\.min\(15, Math\.round\(shortS \/ 30\)\)\)\)/.test(fn) &&
    /const kBlur = odd\(Math\.max\(15, Math\.min\(41, Math\.round\(shortS \/ 8\)\)\)\)/.test(fn),
    '核公式须与 normalizeIllumination 同一套（kDil≈short/30、kBlur≈short/8，范围 5..15 / 15..41）')
  c.ok(/\(255 \* g\[i\]\) \/ \(\(bgv > 1 \? bgv : 1\) \* REFLECT_WHITE_POINT\)/.test(fn),
    '🔴 反射率白点 x = clip(g / (bg·0.86), 0, 1)，白场随局部纸面走')
  c.ok(/gammaLutApply\(gammaLut, u\)/.test(fn) && !/Math\.pow/.test(fn),
    '🔴 必须走 2048 项 gamma LUT（D-233/M167），⛔ 逐像素 Math.pow')
  c.ok(/const gamma = REFLECT_BASE_GAMMA \* \(1 \+ inkK\) \* \(1 \+ REFLECT_LOW_CONTRAST_GAMMA_BOOST \* lowMix\)/.test(fn) &&
    /const inkK = slider \* REFLECT_INK_DEEPEN_SLOPE/.test(fn) &&
    /const contrast = 1 \+ slider \* REFLECT_CONTRAST_SLOPE/.test(fn),
    '滑杆映射：净 gamma=0.85·(1+1.5s)、对比=1+0.30s（s=0.5 ⇒ 1.4875 / 1.15）')
  c.ok(/\(v - 128\) \* contrast \+ 128/.test(fn), '必须做对比 (v-128)·contrast+128')
  c.ok(/writeGrayToRgba\(d, g, n\)/.test(fn), '必须写回灰阶（与旧 brighten 输出口径一致）')
})

m.test('A3 仅 brighten 走反射率链（常规图）；低对比图 D-286 先归一并走自适应文档色阶；gray/enhance/bw 与 normalizeIllumination 本体未动', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf("if (preset === 'brighten')")
  const j = s.indexOf("if (preset === 'gray')", i)
  c.ok(i > 0 && j > i, '找不到 brighten 早退分支（结构变了要同步本断言）')
  const branch = s.slice(i, j)
  c.ok(/if \(lowF > 0\) \{[\s\S]{0,160}normalizeIllumination\(d, w, h, LOW_DOC_ILLUM_STRENGTH, ILLUM_ADAPTIVE\)[\s\S]{0,160}applyLowContrastDocTone\(d, n, w, h, 'brighten', slider\)[\s\S]{0,40}return/.test(branch),
    '🔴 D-286/287：低对比图按 LOW_DOC_ILLUM_STRENGTH(0.78) 归一化后早退走自适应文档色阶（取代 D-267 加性加成，灰度不动）')
  c.ok(/applyReflectanceBrighten\(d, n, w, h, slider, lowMix\)/.test(branch),
    '🔴 D-265：常规图（lowF=0，lowMix=0）仍走 applyReflectanceBrighten，输出逐字节不变')
  // 常规路径不得在反射率链之后再叠旧链（文档曲线/自适应）：
  const after = branch.slice(branch.indexOf('applyReflectanceBrighten'))
  c.ok(!/applyDocumentCurve|stretchPercentileGray/.test(after),
    '⛔ brighten 常规路径不得再叠旧链文档曲线/百分位拉伸（旧链与新链会叠加）')
  // 其余三档保持旧链：共用前置段（brighten 早退之后、gray 分支之前）仍须有归一化调用
  c.ok(/const illumStrength = preset !== 'gray' && lowF > 0 \? LOW_DOC_ILLUM_STRENGTH : 0\.65/.test(s) &&
    /normalizeIllumination\(d, w, h, illumStrength, illumAdaptive\)/.test(s),
    '🔴 D-287：共用前置仅低对比非 gray 取 0.78，gray/高对比仍 0.65（D-232/234/255/258 取证未动）')
  const gray = s.slice(j, s.indexOf("if (preset === 'enhance')", j))
  c.ok(/stretchPercentileGray\(g, n\)/.test(gray) && /applyDocumentCurve\(g, n\)/.test(gray),
    'gray 档仍走 stretchPercentileGray + 默认文档曲线（未动）')
  const eh = s.slice(s.indexOf("if (preset === 'enhance')"), s.indexOf("if (preset === 'bw')"))
  c.ok(/applyDocumentCurve\(g, n, 222, 60, 0\.75, 20\)/.test(eh) && /sharpen3x3\(d, w, h, Math\.min\(0\.45, 0\.10 \+ slider \* 0\.24 \+ ENHANCE_LOW_CONTRAST_SHARPEN_LIFT \* lowMix\)\)/.test(eh),
    'enhance 档仍走 D-258 文档曲线 222/60/0.75/20 + 锐化 0.24（未动），D-267 追加 lowMix 加性项')
  c.ok(/applyDocumentBwPixels\(d, n, w, h, slider, lowMix\)/.test(s), 'bw 档仍走 applyDocumentBwPixels（D-267 追加 lowMix 加性项）')
  // normalizeIllumination 的关键结构仍在（未改本体）
  const norm = s.slice(s.indexOf('export function normalizeIllumination'), s.indexOf('export function stretchPercentileGray'))
  c.ok(/const gain = 1 \+ \(a - 1\) \* ls/.test(norm) && /boxBlur\(raw, gw, gh, kDil, t1, sMap\)/.test(norm),
    'normalizeIllumination 本体（D-255 自适应/双闸门/平滑）不得被本轮改动')
  c.ok(/export function applyDocumentCurve/.test(s) && /export function applyDocumentBwPixels/.test(s),
    'applyDocumentCurve / applyDocumentBwPixels 仍导出（其它档与外部调用依赖）')
})

m.test('B1 前端生成副本同步（同一实现 + 常量）', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export const REFLECT_WHITE_POINT = 0\.86\b/.test(s) &&
    /export function applyReflectanceBrighten/.test(s) &&
    /gammaLutApply\(gammaLut, u\)/.test(s) &&
    /applyReflectanceBrighten\(d, n, w, h, slider, lowMix\)/.test(s) &&
    /applyLowContrastDocTone\(d, n, w, h, 'brighten', slider\)/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；副本落后 = 手机预览与后端成品再次分裂（D-286 低对比支路也须同步）')
  c.ok(/const GAMMA_LUT_SIZE = 2048/.test(s), '前端副本的 2048 项 LUT 约束不变（D-233）')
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
