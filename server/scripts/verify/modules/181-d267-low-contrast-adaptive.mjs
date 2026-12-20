// 模块 181：D-267 低对比自适应门控 → D-291 统一引擎（四档不再按 lowF 分叉）
//
// ── 历史（D-267）─────────────────────────────────────────────────────────────
//   2026-12-17 思傅真机：低对比米黄试卷（661×711、spread=74）增亮/黑白「对文字处理过度」、
//   增强下半部发虚。当时在旧链上补了 lowContrastFactor(d,n) 门控 + lowMix 加性项，
//   D-286/D-287 又为 lowF>0 另开 applyLowContrastDocTone 一条曲线。
//
// ── D-291（2026-12-20）为什么删掉它们 ───────────────────────────────────────
//   低对比专用门控/专用曲线正是「修一张坏另一张」结构：LowF 在两张图之间翻转 ⇒
//   同一档在两套参数之间跳变，且 curve/阈值仍按上一张样图定。统一引擎改为
//   **每张图在反射率域自适应锚点**（纸面峰左肩=白场、p1=黑场），低对比/高对比/
//   阴影/已处理成品都走同一条管线，不再需要分类门控。
//   本模块改为守「统一引擎禁止 lowF 分叉 + 四档参数表 + 真跑低对比/阴影图都干净」。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 ⛔ 旧门控常量/函数/加性项全部退场；新锚点常量在场
//   A2 无 lowContrastFactor / lowF / lowMix；档位只查 PRESET_GAMMA 表
//   A3 分发结构只允许 original 早退 + enhance 末尾锐化（⛔ 无按档早退分支）
//   A4 gamma 表与锐化常量值锁死；强度档四档统一 ±0.05（medium=0）
//   B1 真跑：低对比图 / 强阴影图在四档下都白底、墨深、输出灰阶；已处理成品再处理不崩坏
//   C1 前端副本同步 + preset:check 零差异
//   D1 台账 D-267 + 提案 P-108 + 报告仍在场（历史证据不删）

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M181', 'D-267 低对比自适应门控（D-291 改由统一引擎每图自适应锚点承接）')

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

/** 合成文档：纸面按 x 从 lo→hi 渐变（模拟阴影），墨块为 ink 值；isInk 标出墨迹位置 */
function makeDoc(w, h, lo, hi, ink) {
  const n = w * h
  const d = new Uint8ClampedArray(n * 4)
  const isInk = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const t = w > 1 ? x / (w - 1) : 0
      let v = Math.round(lo + (hi - lo) * t + ((y % 23) - 11) * 0.6)
      if ((y % 16 >= 4 && y % 16 <= 11) && (x % 24 >= 3 && x % 24 <= 20)) {
        isInk[i] = 1
        v = ink
      }
      d[4 * i] = v; d[4 * i + 1] = v; d[4 * i + 2] = v; d[4 * i + 3] = 255
    }
  }
  return { d, isInk, w, h, n }
}

function stats(d, im) {
  let bgW = 0, bgN = 0, inkSum = 0, inkN = 0, color = 0
  for (let i = 0; i < im.n; i++) {
    const r = d[4 * i], g = d[4 * i + 1], b = d[4 * i + 2]
    if (r !== g || g !== b) color++
    if (im.isInk[i]) { inkSum += r; inkN++ } else { bgN++; if (r >= 250) bgW++ }
  }
  return {
    bgWhitePct: bgN ? bgW / bgN * 100 : 0,
    inkMean: inkN ? inkSum / inkN : 0,
    color,
  }
}

m.test('A1 ⛔ 旧低对比门控/专用色阶全部退场，统一锚点常量在场', (c) => {
  const s = stripComments(read(TRUTH))
  for (const sym of ['lowContrastFactor', 'lowMix', 'lowF', 'LOW_CONTRAST_', 'applyLowContrastDocTone', 'LOW_DOC_', 'ENHANCE_LOW_CONTRAST', 'REFLECT_LOW_CONTRAST', 'BW_LOW_CONTRAST']) {
    c.ok(!s.includes(sym), `⛔ D-291：${sym} 必须随统一引擎退场（按图分类分叉是「修一张坏另一张」根因）`)
  }
  c.ok(/export const PRESET_PAPER_LO = 0\.75\b/.test(s) && /export const PRESET_PAPER_HI = 1\.08\b/.test(s),
    '纸面峰搜索区间 [0.75,1.08]（真实样张纸面峰 ≥0.95；下沿 0.75 拦均匀墨峰）')
  c.ok(/export const PRESET_SHOULDER_FRAC = 0\.06\b/.test(s) && /export const PRESET_INK_PCT = 0\.01\b/.test(s),
    '白场=纸面峰左肩密度 6%；黑场=反射率 p1（每图自适应，无 lowF 分支）')
})

m.test('A2 无门控函数/加性项；档位只查 PRESET_GAMMA 表', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(!/function lowContrastFactor/.test(s), '旧门控函数不得存在')
  c.ok(!/Math\.min\(1, slider \* 2\)|slider \* 2\)/.test(s), '旧 lowMix=lowF·min(1,2s) 接线不得存在')
  c.ok(/const gammaPair = PRESET_GAMMA\[preset\]/.test(s) && /if \(!gammaPair\) return null/.test(s),
    '档位只能查参数表，未知档不处理')
})

m.test('A3 分发结构：只允许 original 早退 + enhance 末尾锐化（⛔ 按档早退）', (c) => {
  const s = stripComments(read(TRUTH))
  const fn = s.slice(s.indexOf('export function applyPresetPixels'))
  const branches = fn.match(/preset === '[a-z]+'/g) || []
  c.eq(branches.join(','), "preset === 'original',preset === 'enhance'",
    'applyPresetPixels 内只允许 original 守卫与 enhance 锐化分支；⛔ 再出现 gray/brighten/bw/低对比早退')
  c.ok(!/applyLowContrastDocTone|applyReflectanceBrighten|applyDocumentBwPixels|normalizeIllumination/.test(fn),
    '⛔ 四档不得各走一条旧链，必须同一函数体直达 LUT')
})

m.test('A4 gamma 表 / 锐化常量 / 强度档统一规则锁死', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/brighten: \[0\.95, 0\.95\]/.test(s) && /enhance: \[1\.15, 1\.05\]/.test(s) &&
    /gray: \[0\.85, 0\.35\]/.test(s) && /bw: \[1\.25, 1\.30\]/.test(s),
    '四档唯一色调差异只在 PRESET_GAMMA（brighten 0.95+0.95s / enhance 1.15+1.05s / gray 0.85+0.35s / bw 1.25+1.30s）')
  c.ok(/weak: -0\.05,\s*medium: 0,\s*strong: 0\.05/.test(s),
    '强度档须四档统一 ±0.05 微调且 medium=0（⛔ 只给 enhance 单独加）')
  c.ok(/PRESET_SHARPEN_BASE = 0\.10\b/.test(s) && /PRESET_SHARPEN_SLOPE = 0\.24\b/.test(s) && /PRESET_SHARPEN_MAX = 0\.45\b/.test(s),
    '锐化 0.10+0.24s 上限 0.45（D-231/D-258）')
  c.ok(!/PRESET_SHOULDER_MUL/.test(s), '白场锚点四档统一，⛔ 不再按档设肩部倍率')
})

m.test('B1 真跑：低对比/强阴影/白底再处理四档都白底墨深（无 lowF 也成立）', (c) => {
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  const cases = [
    ['低对比（纸 146–154 / 墨 100）', makeDoc(96, 96, 146, 154, 100)],
    ['强阴影渐变（纸 120–230 / 墨 40）', makeDoc(120, 120, 120, 230, 40)],
  ]
  for (const [name, im] of cases) {
    for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
      const d = new Uint8ClampedArray(im.d)
      P.applyPresetPixels(d, im.n, im.w, im.h, preset, 'medium', 0.5)
      const st = stats(d, im)
      c.ok(st.bgWhitePct >= 95, `${name} · ${preset}：背景须基本纯白（实测 ${st.bgWhitePct.toFixed(1)}%，应 ≥95%）`)
      c.ok(st.inkMean < 60, `${name} · ${preset}：墨迹须压深（实测均值 ${st.inkMean.toFixed(1)}，应 <60）`)
      c.eq(st.color, 0, `${name} · ${preset}：输出须灰阶（三通道同值）`)
    }
  }
  // 已处理成品再处理：不崩坏（仍白底、墨仍深）
  const base = makeDoc(120, 120, 120, 230, 40)
  const once = new Uint8ClampedArray(base.d)
  P.applyPresetPixels(once, base.n, base.w, base.h, 'enhance', 'medium', 0.5)
  for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
    const d = new Uint8ClampedArray(once)
    P.applyPresetPixels(d, base.n, base.w, base.h, preset, 'medium', 0.5)
    const st = stats(d, base)
    c.ok(st.bgWhitePct >= 95 && st.inkMean < 40,
      `已白底再处理 · ${preset}：不得把白底洗灰或把字洗淡（实测 bg ${st.bgWhitePct.toFixed(1)}% / ink ${st.inkMean.toFixed(1)}）`)
  }
})

m.test('C1 前端副本同步 + preset:check 零差异', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export function applyPresetPixels/.test(s) &&
    /export const PRESET_GAMMA: Record<string, \[number, number\]>/.test(s) &&
    /export const PRESET_SHOULDER_FRAC = 0\.06\b/.test(s) &&
    !/lowContrastFactor|lowMix|applyLowContrastDocTone/.test(s),
    '前端副本须由 sync-preset-pixels.mjs 生成且为统一引擎（落后/残留旧门控 = 预览与成品分裂）')
  try {
    execFileSync(process.execPath, [path.join(ROOT, SYNC), '--check'], { stdio: 'pipe' })
  } catch (e) {
    c.ok(false, `preset-pixels 双端不一致：${String(e.stderr || e.message).slice(0, 160)}`)
  }
})

m.test('D1 台账 D-267 + 提案 P-108 + 报告仍在场（历史证据）', (c) => {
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
