// 模块 168：D-234 灰度/黑白/增强三档统一光照归一化 0.65（消块状阴影，不伤浅字）（2026-12-08）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅反馈：增亮档修好后背景黑块基本看不到，但「增强并锐化 / 灰度 / 黑白」处理完
//   仍有黑色块状阴影，要求参照增亮功能一起优化。
//
// ── 定因 ────────────────────────────────────────────────────────────────────
//   四档共用前置 normalizeIllumination，D-232 只把 brighten 抬到 0.65，其余三档仍 0.5
//   ⇒ 同样的光照不均在这三档残留。
//   ⚠️ 指标口径修正：拍照图四周 6% 常有纸外黑边，会把最暗格打到 176~196 造成假信号
//   （实测 exam 图最暗格全部来自右下黑边）；必须排除边缘，并用「格背景 top30% 均值」而非
//   90 分位（后者只看每格最亮处，对块状灰底偏乐观）。
//
// ── 参数网格（生产 /image/ocr-page fast）────────────────────────────────────
//   背景（最小格 min / 格间差 sp，越接近 255/0 越干净）：
//     gray    0.5: 218/38 → 0.65: 251/4  → 0.7: 254/1 → 0.85: 255/0
//     bw      0.5: 249/6  → 0.65: 255/0
//     enhance 0.5: 194/61 → 0.65: 222/33 → 0.7: 233/23 → 0.8: 247/8 → 0.85: 250/4
//   OCR（数学 690×584 / 26 锚点，同一 PNG 重复 3 次，3 次完全一致）：
//     gray    0.5 26/26 字符454 | 0.65 26/26 字符454（完全不变）
//     enhance 0.5 26/26 字符456 | 0.65 26/26 字符454 | 0.8 **23/26 字符401** | 0.85 26/26 字符454
//     bw      0.5 25/26 字符452 | 0.65 25/26 字符451（漏「花卉」为既有基线）
//   重阴影真实拍照 exam 1200×1600（含大量铅笔手写）：
//     gray 614→619、enhance 607→609、bw 609→612 字符（零劣化，笔迹未被洗掉）
//   🔴 enhance 0.8 为什么稳定掉段：该档没有文档曲线压白背景，背景要白必须大幅提增益 ⇒
//     高亮区先饱和截断，极浅印刷行（「面积 1600√3-1200」这行）对比被吃平，OCR 整段判为噪声。
//     0.85 该图侥幸 26/26 但视觉已明显变淡 ⇒ 同批参数不可作为「更白」的捷径。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 真源三档统一 0.65，⛔ 不许退回按档分流到 0.5
//   A2 ⛔ 不许给 enhance 单独抬到 ≥0.8（饱和吃浅字，实测稳定漏段）
//   B1 前端生成副本同步
//   C1 台账 D-234 在场且记录 0.8 掉段实测

// ── 2026-12-20 D-291 同步：
//   旧「0.65 统一 / 低对比 0.78」力度与各档专属曲线退场；四档共用一条反射率管线，
//   只在 PRESET_GAMMA 表（+ enhance 末尾锐化）不同。D-234「0.8 会饱和吃浅字」的教训保留。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M168', 'D-234 灰度/黑白/增强统一归一化 0.65（消阴影不伤浅字）')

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

m.test('A1 真源：四档共用同一条管线，仅 PRESET_GAMMA / enhance 锐化不同', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_GAMMA: Record<string, \[number, number\]> = \{\s*brighten: \[0\.95, 0\.95\],\s*enhance: \[1\.15, 1\.05\],\s*gray: \[0\.85, 0\.35\],\s*bw: \[1\.25, 1\.30\],\s*\}/.test(s),
    '🔴 D-291：四档唯一差异收进 PRESET_GAMMA（brighten 0.95+0.95s / enhance 1.15+1.05s / gray 0.85+0.35s / bw 1.25+1.30s）')
  c.ok(/const gammaPair = PRESET_GAMMA\[preset\]/.test(s) && /if \(!gammaPair\) return null/.test(s),
    '档位分发只查参数表，未知档直接放行（⛔ 不再按档写多套 if 分支）')
  c.ok(!/preset === 'gray'|preset === 'brighten'|preset === 'bw'/.test(s),
    '⛔ 除 enhance 末尾锐化外，不得再出现按档专属分支（gray/brighten/bw 不再单列管线）')
  c.ok(!/illumStrength|LOW_DOC_ILLUM_STRENGTH|normalizeIllumination/.test(s),
    '⛔ 旧「0.65 归一化 / 低对比 0.78」按档力度变量全部退场')
})

m.test('A2 ⛔ enhance 不许单独抬强度或走专属曲线（统一锚点四档一致）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(!/preset === 'enhance' \?/.test(s), '⛔ 别给 enhance 加私有光照/曲线分支')
  c.ok(!/if \(preset === 'gray'\)|if \(preset === 'brighten'\)|if \(preset === 'bw'\)/.test(s),
    '⛔ 旧三档早退分支必须已删除')
  c.ok(/PRESET_PAPER_LO = 0\.75\b/.test(s) && /PRESET_SHOULDER_FRAC = 0\.06\b/.test(s),
    '白/黑场由每图直方图锚点（纸面峰左肩 + p1）统一决定，四档共用一套参数')
  c.ok(!/applyDocumentCurve|stretchPercentileGray|applyLowContrastDocTone/.test(s),
    '⛔ 固定文档曲线（214/222/205）与百分位拉伸必须退场')
})

m.test('B1 前端生成副本必须同步统一参数表（手机预览与后端同一算法）', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export const PRESET_GAMMA: Record<string, \[number, number\]>/.test(s) &&
    /const gammaPair = PRESET_GAMMA\[preset\]/.test(s) &&
    /export const PRESET_PAPER_LO = 0\.75\b/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；副本落后 = 预览与成品分裂')
})

m.test('C1 决策台账 D-234 在场且记录 0.8 掉段实测', (c) => {
  const log = read(DECISION)
  c.ok(/## D-234/.test(log), '`docs/design/method/decision-log.md` 缺 D-234')
  const i = log.indexOf('## D-234')
  const seg = log.slice(i, i + 6000)
  c.ok(/0\.8/.test(seg) && /(整段|漏)/.test(seg),
    'D-234 必须写明 enhance 0.8 会稳定漏整段（否则后人会把它当「更白」的捷径重走）')
  c.ok(/(黑边|排除边缘|inset)/.test(seg),
    'D-234 必须写明指标口径：四周黑边会污染 gridMin，须排除 6% 边缘')
})

export default m
