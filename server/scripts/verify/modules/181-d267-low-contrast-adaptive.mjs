// 模块 181：D-267 低对比度自适应门控（增亮/黑白/增强，灰度不动）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-17 真机：最新物理题图（timeline_items 669f11f6，661×711 低对比米黄试卷）
//   增亮/黑白「对文字处理过度」、增强并锐化「上半部可以但下半部模糊」、灰度「感觉可以」。
//   根因：D-258/D-265 参数按高对比白底图标定，低对比图（spread=74、无 ≥250 白像素）墨迹偏灰，
//   净 gamma 1.4875 / bw 0.85+105+1.12 / enhance 1.10 把字洗淡，下半部暗底更发虚。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 常量：阈值 100 / 范围 25 / 白底闸门 0.5 / 各档加性系数
//   A2 lowContrastFactor：原图直方图抽样（≤131072）、白底 ≥50% ⇒ 0、spread ≥100 ⇒ 0、否则 clamp
//   A3 接线：lowMix 在 normalizeIllumination 之前算；三档传 lowMix；gray 不引用 lowMix
//   A4 公式：brighten gamma 乘 (1+0.48·lowMix)、bw 三项加性、enhance 对比+锐化加性
//   B1 真跑：门控值行为 + 低对比 brighten 生效 / 滑块 0 不加成 / 高对比与白底等价 lowMix=0
//   C1 前端副本同步（preset:check 零差异）
//   D1 台账 D-267 + 提案 P-108 + 报告在场（含未真机标注）

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M181', 'D-267 低对比度自适应门控（增亮/黑白/增强，灰度不动）')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-181')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-108-低对比度自适应像素预设-D267.md'
const REPORT = 'docs/reports/低对比度自适应-D267-实测与OCR-20261217.md'
const SYNC = 'scripts/sync-preset-pixels.mjs'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

function loadTs(rel, fileName) {
  const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
  const src = read(rel)
  const js = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, fileName)
  fs.writeFileSync(file, js)
  return createRequire(path.join(ROOT, 'package.json'))(file)
}

function makeImg(w, h, paper, ink) {
  const n = w * h
  const d = new Uint8ClampedArray(n * 4)
  for (let i = 0; i < n; i++) {
    const x = i % w, y = Math.floor(i / w)
    const isInk = x >= Math.floor(w * 0.25) && x < Math.floor(w * 0.75) &&
      y >= Math.floor(h * 0.25) && y < Math.floor(h * 0.75) && ((x + y) % 2 === 0)
    const v = isInk ? ink : paper
    d[4 * i] = v; d[4 * i + 1] = v; d[4 * i + 2] = v; d[4 * i + 3] = 255
  }
  return d
}

const samePixels = (a, b) => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

m.test('A1 真源常量：阈值/范围/白底闸门 + 三档加性系数', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const LOW_CONTRAST_SPREAD = 100\b/.test(s), 'spread ≥100 视为常规高对比图 ⇒ 不加成')
  c.ok(/export const LOW_CONTRAST_RANGE = 25\b/.test(s), 'spread 低于 100 达满额需 25（74 ⇒ 夹 1）')
  c.ok(/export const LOW_CONTRAST_WHITE_MAX = 0\.5\b/.test(s), '白底 ≥50% 一律不触发（防已处理成品叠加）')
  c.ok(/export const REFLECT_LOW_CONTRAST_GAMMA_BOOST = 0\.48\b/.test(s), 'brighten gamma 加成 0.48')
  c.ok(/export const BW_LOW_CONTRAST_GAMMA_LIFT = 0\.10\b/.test(s) &&
    /export const BW_LOW_CONTRAST_THETA_LOW_LIFT = 15\b/.test(s) &&
    /export const BW_LOW_CONTRAST_CONTRAST_LIFT = 0\.03\b/.test(s), 'bw 三项加性 0.10 / 15 / 0.03')
  c.ok(/export const ENHANCE_LOW_CONTRAST_CONTRAST_LIFT = 0\.15\b/.test(s) &&
    /export const ENHANCE_LOW_CONTRAST_SHARPEN_LIFT = 0\.04\b/.test(s), 'enhance 加性 0.15 / 0.04')
})

m.test('A2 lowContrastFactor：原图抽样直方图 + 白底闸门 + spread 判定', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function lowContrastFactor')
  const j = s.indexOf('export function applyReflectanceBrighten', i)
  const fn = i > 0 && j > i ? s.slice(i, j) : ''
  c.ok(!!fn, '缺少 export function lowContrastFactor')
  if (!fn) return
  c.ok(/const hist = new Uint32Array\(256\)/.test(fn) && /Math\.ceil\(n \/ 131072\)/.test(fn),
    '须用 256 桶直方图并抽样上限 131072 点（大图不退化为全量扫描）')
  c.ok(/for \(let v = 250; v < 256; v\+\+\) white \+= hist\[v\]/.test(fn) &&
    /if \(white >= cnt \* LOW_CONTRAST_WHITE_MAX\) return 0/.test(fn),
    '白底闸门（≥250 占比 ≥50% 返回 0）必须在场')
  c.ok(/if \(spread >= LOW_CONTRAST_SPREAD\) return 0/.test(fn) &&
    /const f = \(LOW_CONTRAST_SPREAD - spread\) \/ LOW_CONTRAST_RANGE/.test(fn),
    'spread 判定与线性映射须按常量计算')
  c.ok(/return f > 1 \? 1 : f < 0 \? 0 : f/.test(fn), 'f 须夹在 [0,1]')
})

m.test('A3 接线：门控在归一化前计算，D-286 低对比支路接管（gray 不引用），常规图仍走原链', (c) => {
  const s = stripComments(read(TRUTH))
  const a = s.indexOf('const lowF = lowContrastFactor(d, n)')
  const b = s.indexOf('normalizeIllumination(d, w, h, illumStrength, illumAdaptive)')
  c.ok(a > 0 && b > a, 'lowF 必须在 normalizeIllumination 之前以原图计算（归一化会改直方图）')
  c.ok(/const lowMix = lowF \* Math\.min\(1, slider \* 2\)/.test(s),
    'lowMix 仍由 lowF × min(1, slider×2) 计算')
  // D-286：低对比图不再走 D-267 加性加成，而是早退走自适应文档色阶（brighten / enhance+bw 两处）
  c.ok(/if \(preset === 'brighten'\) \{\s*if \(lowF > 0\) \{[\s\S]{0,160}normalizeIllumination\(d, w, h, LOW_DOC_ILLUM_STRENGTH, ILLUM_ADAPTIVE\)[\s\S]{0,160}applyLowContrastDocTone\(d, n, w, h, 'brighten', slider\)[\s\S]{0,40}return/.test(s),
    'D-286/287：低对比 brighten 必须按 LOW_DOC_ILLUM_STRENGTH(0.78) 归一化后早退走 applyLowContrastDocTone')
  c.ok(/if \(lowF > 0\) \{\s*applyLowContrastDocTone\(d, n, w, h, preset, slider\)\s*return\s*\}/.test(s),
    'D-286：低对比 enhance/bw 必须走 applyLowContrastDocTone（不锐化）')
  const gi = s.indexOf("if (preset === 'gray')")
  const lowM = s.match(/if \(lowF > 0\) \{\s*applyLowContrastDocTone\(d, n, w, h, preset, slider\)/)
  const lowIdx = lowM ? lowM.index : -1
  const gj = s.indexOf("if (preset === 'enhance')", gi)
  const gray = gi > 0 && gj > gi ? s.slice(gi, gj) : ''
  c.ok(gray && !/lowMix/.test(gray), '🔴 gray 档不得引用 lowMix（思傅 2026-12-17：灰度感觉可以，零改动）')
  c.ok(gi > 0 && lowIdx > gi, 'gray 分支必须在 lowF 早退之前返回（灰度不走 D-286 文档色阶）')
  c.ok(/sharpen3x3\(d, w, h, Math\.min\(0\.45, 0\.10 \+ slider \* 0\.24 \+ ENHANCE_LOW_CONTRAST_SHARPEN_LIFT \* lowMix\)\)/.test(s),
    'enhance 常规链锐化项保留（D-286 低对比早退后 lowMix 恒 0，常规图不变）')
  c.ok(/applyDocumentBwPixels\(d, n, w, h, slider, lowMix\)/.test(s),
    'bw 常规链参数保留（D-286 低对比早退，常规图 lowMix=0 不变）')
})

m.test('A4 公式：brighten gamma 乘性 / bw 三项加性 / enhance 对比加性', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/const gamma = REFLECT_BASE_GAMMA \* \(1 \+ inkK\) \* \(1 \+ REFLECT_LOW_CONTRAST_GAMMA_BOOST \* lowMix\)/.test(s),
    'brighten 净 gamma 须乘 (1 + 0.48·lowMix)（lowMix=0 等价原值）')
  c.ok(/const gamma = 1 - slider \* 0\.30 \+ BW_LOW_CONTRAST_GAMMA_LIFT \* lowMix/.test(s) &&
    /const thetaLow = 70 \+ slider \* 70 \+ BW_LOW_CONTRAST_THETA_LOW_LIFT \* lowMix/.test(s) &&
    /const contrast = 1\.0 \+ slider \* 0\.24 \+ BW_LOW_CONTRAST_CONTRAST_LIFT \* lowMix/.test(s),
    'bw 的 gamma/thetaLow/contrast 三处须带 lowMix 加性项')
  c.ok(/ENHANCE_LOW_CONTRAST_CONTRAST_LIFT \* lowMix/.test(s),
    'enhance 对比 a 须带 0.15·lowMix 加性项')
})

m.test('B1 真跑：门控值 + 低对比走 D-287 自适应文档色阶（0.78）/ 常规与白底保持 D-265', (c) => {
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  c.eq(typeof P.lowContrastFactor, 'function', 'lowContrastFactor 须导出')
  c.eq(typeof P.applyReflectanceBrighten, 'function', 'applyReflectanceBrighten 须导出')
  c.eq(typeof P.applyLowContrastDocTone, 'function', 'applyLowContrastDocTone 须导出（D-286）')

  const w = 32, h = 32, n = w * h
  const low = makeImg(w, h, 150, 95)     // spread 55，无白底
  const high = makeImg(w, h, 235, 50)    // spread 185
  const white = makeImg(w, h, 255, 40)   // ≥250 白底 ≥50%

  const fLow = P.lowContrastFactor(low, n)
  const fHigh = P.lowContrastFactor(high, n)
  const fWhite = P.lowContrastFactor(white, n)
  c.ok(fLow === 1, `低对比图 f 应夹到 1（spread 55 ⇒ (100-55)/25>1），实测 ${fLow}`)
  c.eq(fHigh, 0, '高对比图（spread 185）f 必须 0')
  c.eq(fWhite, 0, '白底图（≥250 占比≥50%）f 必须 0')

  // D-286：低对比图三档（brighten/enhance/bw）s=0.5 与 s=0 均等价于 归一化 + 自适应文档色阶
  const illum = { maxStrength: 0.78, darkRatio: 0.60, flatLimit: 0.40, gainMax: 2.6 }
  const ref = (img, preset, s) => {
    const dRef = new Uint8ClampedArray(img)
    P.normalizeIllumination(dRef, w, h, 0.78, illum)
    P.applyLowContrastDocTone(dRef, n, w, h, preset, s)
    return dRef
  }
  for (const [preset, s] of [['brighten', 0.5], ['brighten', 0], ['enhance', 0.5], ['enhance', 0], ['bw', 0.5], ['bw', 0]]) {
    const d = new Uint8ClampedArray(low)
    P.applyPresetPixels(d, n, w, h, preset, 'medium', s)
    c.ok(samePixels(d, ref(low, preset, s)),
      `低对比图 f=1 ⇒ ${preset}(s=${s}) 须等价于 normalizeIllumination(0.78) + applyLowContrastDocTone（D-287）`)
  }
  // 与 D-267 旧加性路径不同（证明确实换链，不是叠在旧路径上）
  const dLowOld = new Uint8ClampedArray(low)
  P.applyReflectanceBrighten(dLowOld, n, w, h, 0.5, 1)
  const dLowNew = new Uint8ClampedArray(low)
  P.applyPresetPixels(dLowNew, n, w, h, 'brighten', 'medium', 0.5)
  c.ok(!samePixels(dLowNew, dLowOld), 'D-286 低对比 brighten 不得仍等价于 D-267 加性低对比支路')

  // 高对比 / 白底：f=0 ⇒ brighten 仍等价 D-265 lowMix=0（逐字节）
  for (const [name, img] of [['高对比', high], ['白底', white]]) {
    const dA = new Uint8ClampedArray(img)
    P.applyPresetPixels(dA, n, w, h, 'brighten', 'medium', 0.5)
    const dB = new Uint8ClampedArray(img)
    P.applyReflectanceBrighten(dB, n, w, h, 0.5, 0)
    c.ok(samePixels(dA, dB), `${name}图 f=0 ⇒ brighten 输出须与 lowMix=0 逐字节一致（不改变 D-265 行为）`)
  }

  // n < 64：门控返回 0（小图守卫）
  c.eq(P.lowContrastFactor(new Uint8ClampedArray(8 * 4), 8), 0, 'n<64 时返回 0')
})

m.test('C1 前端副本同步 + preset:check 零差异', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export function lowContrastFactor/.test(s) &&
    /export const LOW_CONTRAST_SPREAD = 100\b/.test(s) &&
    /const lowF = lowContrastFactor\(d, n\)/.test(s) &&
    /const lowMix = lowF \* Math\.min\(1, slider \* 2\)/.test(s) &&
    /applyReflectanceBrighten\(d, n, w, h, slider, lowMix\)/.test(s) &&
    /applyDocumentBwPixels\(d, n, w, h, slider, lowMix\)/.test(s) &&
    /export function applyLowContrastDocTone/.test(s),
    '前端副本须由 sync-preset-pixels.mjs 生成且含 D-267 门控 + D-286 自适应文档色阶（落后 = 预览与成品分裂）')
  try {
    execFileSync(process.execPath, [path.join(ROOT, SYNC), '--check'], { stdio: 'pipe' })
  } catch (e) {
    c.ok(false, `preset-pixels 双端不一致：${String(e.stderr || e.message).slice(0, 160)}`)
  }
})

m.test('D1 台账 D-267 + 提案 P-108 + 报告在场（含实测数字与未真机标注）', (c) => {
  const log = read(DECISION)
  const i = log.indexOf('## D-267')
  c.ok(i > 0, '`docs/design/method/decision-log.md` 缺 D-267 条目')
  const sec = i > 0 ? log.slice(i, i + 9000) : ''
  c.ok(/lowContrastFactor/.test(sec) && /0\.48/.test(sec), 'D-267 必须记录门控函数与 0.48 gamma 加成')
  c.ok(/96→\*\*55\*\*|96→55/.test(sec) && /0\.65→\*\*1\.83%|0\.65→1\.83%/.test(sec),
    'D-267 必须记录 p669 增亮实测数字')
  c.ok(/677/.test(sec) && /45/.test(sec) && /0\.315/.test(sec), 'D-267 必须记录 OCR 复测（补救后字符/锚点/CER）')
  c.ok(/逐字节一致/.test(sec), 'D-267 必须记录 f=0 零回归证据')
  c.ok(/未真机/.test(sec), 'D-267 必须标注未真机验收（不宣称已上线可用）')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '缺少提案 P-108')
  const repPath = path.join(ROOT, REPORT)
  c.ok(fs.existsSync(repPath), '缺少 D-267 实测报告')
  if (fs.existsSync(repPath)) {
    const rep = read(REPORT)
    c.ok(/低对比/.test(rep) && /OCR/.test(rep) && /逐字节/.test(rep) && /未真机/.test(rep),
      '报告须含低对比根因、OCR 复测、零回归证据与未真机标注')
  }
})

export default m
