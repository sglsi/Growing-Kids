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

m.test('A1 真源：三档统一 0.65，⛔ 不许退回按档 0.5', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/const illumStrength = preset !== 'gray' && lowF > 0 \? LOW_DOC_ILLUM_STRENGTH : 0\.65\b/.test(s),
    '🔴 D-234/D-287：gray 与高对比图（lowF=0）必须保持 0.65（黑块就是 0.5 拉不平原图梯度）；仅低对比非 gray 支路取 LOW_DOC_ILLUM_STRENGTH')
  c.ok(/export const LOW_DOC_ILLUM_STRENGTH = 0\.78\b/.test(s),
    'D-287：低对比支路归一化强度 0.78（D-255 上界，不得 ≥0.8）')
  c.ok(!/illumStrength\s*=\s*preset\s*===/.test(s),
    '⛔ 不许再按档分流到 0.5；D-234 实测统一 0.65 后 OCR 零劣化')
})

m.test('A2 ⛔ enhance 不许单独抬到 ≥0.8（饱和会吃掉极浅印刷行）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(!/illumStrength\s*=\s*[^;\n]*0\.8[05]?/.test(s),
    '🔴 实测 enhance 0.8 稳定漏「面积/1600/1200」整段（23/26，3 次重复一致）：' +
      '该档无文档曲线，背景要白只能大幅提增益 ⇒ 高亮先饱和、极浅印刷行对比被吃平。' +
      'enhance 的残留淡灰是本取舍的已知边界，⛔ 不许靠单独抬力度「修」')
  c.ok(!/preset === 'enhance' \? 0\.[89]/.test(s), '⛔ 别给 enhance 加私有力度分支')
})

m.test('B1 前端生成副本必须同步（手机预览与后端同一力度）', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/const illumStrength = preset !== 'gray' && lowF > 0 \? LOW_DOC_ILLUM_STRENGTH : 0\.65\b/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；副本落后 = 预览与成品分裂')
  c.ok(/normalizeIllumination\(d, w, h, illumStrength, illumAdaptive\)/.test(s), '调用点必须吃该变量')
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
