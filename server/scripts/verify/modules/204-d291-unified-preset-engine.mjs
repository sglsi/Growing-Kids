// 模块 204：D-291 / P-132 统一像素预设引擎（终结「修一张坏另一张」）
//
// ── 触发（思傅 2026-12-20）──────────────────────────────────────────────────
//   图片优化不能适应不同图片：同一张图调满意，换一张就出其它意想不到的效果；
//   最近题目最新存的 2 张图（原图 1200×1600 与旧增强成品 960×1280）里旧增强把
//   纸面留成大面积灰云（原图旧 enhance ≥250 仅 51.9%、200–249 占 33.7%；旧成品
//   ≥250 48.7%、200–249 33.7%）。要求从顶层设计出发系统性重构，不要反复补丁。
//
// ── 定因 ────────────────────────────────────────────────────────────────────
//   D-200→D-287 共 10 余轮补丁把四档演化成多条互不相干的链：brighten 按 lowF 分叉
//   （低对比 normalizeIllumination 0.78+applyLowContrastDocTone / 高对比 REFLECT_* 反射率），
//   gray 走 0.65+stretchPercentileGray+applyDocumentCurve(214)，enhance 高对比走
//   0.65+applyDocumentCurve(222)+对比+锐化、低对比走色阶，bw 走 0.65+applyDocumentCurve(205)。
//   每条曲线的白场/阈值都按上一张样图定成固定灰阶常量（0.86 / 214 / 222 / 205 / 0.65 / 0.78），
//   换一张纸面亮度/对比不同的图，固定常量必然落在不同相对位置 ⇒ 修 A 坏 B。
//
// ── D-291 统一设计（本模块锁什么）────────────────────────────────────────────
//   1) 全部非 original 档共用一条管线：亮度 → 1/4 网格局部纸面背景（maxFilter 抹墨
//      + boxBlur 抹纸纹）→ 反射率 r=g/bg → 每图自适应黑白场（纸面峰左肩白场 + p1 黑场）
//      → 2048 项色阶 LUT → 仅 enhance 末尾锐化。
//   2) 四档唯一差异 = PRESET_GAMMA 表 + enhance 锐化；⛔ 无按档/按图分类分支，无旧函数。
//   3) 白/黑场不再写死灰阶常量：每张图从自身反射率直方图找纸面峰与前 1% 墨迹。
//   4) 实测（报告 docs/reports/D-291-统一像素预设引擎-20261220.md）：
//      · 最新原图四档 ≥250 从旧 51.0–65.8% 提到 91.5–92.3%，200–249 从 24.2–36.6% 降到 1.8–2.8%，bgMin 全 255；
//      · 50 张真实样本 enhance 均 ≥250/灰带：旧 74.1%/13.9% → 新 86.8%/2.6%，低白图 34→7；
//      · 960×1280 enhance 约 32–58ms（旧约 70ms），⛔ 逐像素 Math.pow。
//   ⛔ 本模块不得宣称「所有图都最优 / 识别率提升 / 真机已验证」——未真机、OCR 未复测。
//
// ── 断言清单 ────────────────────────────────────────────────────────────────
//   A1 单一管线结构：只有 PRESET_GAMMA 分发 + enhance 末尾锐化；旧分叉函数/常量全退场
//   A2 每图自适应锚点：纸面峰左肩白场 + p1 黑场，反射率域 2048 LUT；⛔ 固定白场/阈值
//   B1 真跑四类图（低对比 / 阴影渐变 / 已白底再处理 / 原样）：四档白底墨深、灰阶输出
//   B2 真跑锚点随图变化：不同对比图白/黑场自动不同，但纸面都压纯白
//   B3 真跑稳健性：退化全同色/极小图不 NaN，original/未知档不动，重复增强不崩坏
//   B4 性能结构：单次建表、热循环无 Math.pow/Math.floor，运行时间上限宽松
//   C1 双端同步 + 前端副本含同一统一引擎
//   D1 文档闭环：P-132 / D-291 / 报告 / 规则 04 / 项目 MEMORY

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M204', 'D-291 统一像素预设引擎（单管线 + 每图自适应锚点）')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-204')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const SYNC = 'scripts/sync-preset-pixels.mjs'
const PROPOSAL = 'docs/design/method/proposals/P-132-统一像素预设引擎-反射率自适应锚点-D291.md'
const REPORT = 'docs/reports/D-291-统一像素预设引擎-20261220.md'
const DECISION = 'docs/design/method/decision-log.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'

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

const OLD_SYMBOLS = [
  'normalizeIllumination',
  'applyDocumentCurve',
  'stretchPercentileGray',
  'applyLowContrastDocTone',
  'applyReflectanceBrighten',
  'applyDocumentBwPixels',
  'binarizeWhiteBgBlackInk',
  'lowContrastFactor',
  'LOW_DOC_',
  'REFLECT_WHITE_POINT',
  'REFLECT_BASE_GAMMA',
  'LOW_CONTRAST_',
  'ENHANCE_LOW_CONTRAST',
  'BW_LOW_CONTRAST',
  'GAMMA_LUT_SIZE',
  'makeGammaLut',
  'gammaLutApply',
  'clamp255',
  'IllumAdaptiveOpts',
]

/** 合成文档：纸面按 x 从 lo→hi 渐变（阴影），墨块为 ink；isInk 标记墨迹像素 */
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

function checkDocOutput(c, P, im, preset, label, minWhite = 95, maxInk = 60) {
  const d = new Uint8ClampedArray(im.d)
  const anc = P.applyPresetPixels(d, im.n, im.w, im.h, preset, 'medium', 0.5)
  let bgW = 0, bgN = 0, inkSum = 0, inkN = 0, color = 0
  for (let i = 0; i < im.n; i++) {
    if (d[4 * i] !== d[4 * i + 1] || d[4 * i + 1] !== d[4 * i + 2]) color++
    if (im.isInk[i]) { inkSum += d[4 * i]; inkN++ } else { bgN++; if (d[4 * i] >= 250) bgW++ }
  }
  const bgPct = bgN ? bgW / bgN * 100 : 0
  const inkMean = inkN ? inkSum / inkN : 0
  c.eq(color, 0, `${label} · ${preset}：输出须灰阶（三通道同值）`)
  c.ok(bgPct >= minWhite, `${label} · ${preset}：背景须基本纯白（实测 ${bgPct.toFixed(1)}%，应 ≥${minWhite}%）`)
  c.ok(inkMean <= maxInk, `${label} · ${preset}：墨迹须保持深色（实测均值 ${inkMean.toFixed(1)}，应 ≤${maxInk}）`)
  c.ok(!!anc && anc.white > anc.inkLevel && anc.white >= 0.75 && anc.white <= 1.01,
    `${label} · ${preset}：锚点须有效（white=${anc?.white.toFixed(3)} ink=${anc?.inkLevel.toFixed(3)}）`)
  return anc
}

m.test('A1 单一管线结构：四档只差 PRESET_GAMMA 与 enhance 锐化，旧分叉全部退场', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function applyPresetPixels')
  c.ok(i > 0, '缺少 export function applyPresetPixels（统一引擎唯一入口）')
  const fn = s.slice(i)
  const branches = fn.match(/preset === '[a-z]+'/g) || []
  c.eq(branches.join(','), "preset === 'original',preset === 'enhance'",
    '🔴 D-291：applyPresetPixels 内只允许 original 守卫与 enhance 末尾锐化；⛔ 任何 gray/brighten/bw/lowF 专属分支')
  c.ok(/const gammaPair = PRESET_GAMMA\[preset\]/.test(fn) && /if \(!gammaPair\) return null/.test(fn),
    '档位分发只能查 PRESET_GAMMA 参数表')
  c.ok(/export const PRESET_GAMMA: Record<string, \[number, number\]> = \{\s*brighten: \[0\.95, 0\.95\],\s*enhance: \[1\.15, 1\.05\],\s*gray: \[0\.85, 0\.35\],\s*bw: \[1\.25, 1\.30\],\s*\}/.test(s),
    '四档 gamma 表须精确为 brighten[0.95,0.95] / enhance[1.15,1.05] / gray[0.85,0.35] / bw[1.25,1.30]')
  for (const sym of OLD_SYMBOLS) {
    c.ok(!s.includes(sym), `⛔ D-291：旧函数/常量 ${sym} 不得残留（统一引擎后它们只会诱导再分叉）`)
  }
  c.ok(!/PRESET_SHOULDER_MUL/.test(s), '⛔ 不设按档白场肩部倍率：白场锚点四档共用 PRESET_SHOULDER_FRAC')
  c.ok(!/PRESET_STRENGTH_GAMMA_BIAS[\s\S]{0,120}enhance/.test(s.slice(s.indexOf('export const PRESET_STRENGTH_GAMMA_BIAS'))),
    '强度档微调须四档统一（不单独给 enhance）')
})

m.test('A2 每图自适应锚点：反射率域 r=g/bg + 纸面峰左肩白场 + p1 黑场 + 2048 LUT', (c) => {
  const s = stripComments(read(TRUTH))
  const fn = s.slice(s.indexOf('export function applyPresetPixels'))
  c.ok(/export const PRESET_DS = 4\b/.test(s) && /maxFilter\(small, gw, gh, kDil, t1, dil\)/.test(fn) &&
    /boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(fn),
    '局部纸面背景须在 1/4 网格用 maxFilter（抹墨）+ boxBlur（抹纸纹）估计')
  c.ok(/const r = gray\[base \+ x\] \/ \(bgv > 1 \? bgv : 1\)/.test(fn),
    '反射率 r = g / max(bg,1)（阴影乘性衰减自动抵消）')
  c.ok(/export const PRESET_PAPER_LO = 0\.75\b/.test(s) && /export const PRESET_PAPER_HI = 1\.08\b/.test(s) &&
    /export const PRESET_SHOULDER_FRAC = 0\.06\b/.test(s) && /export const PRESET_INK_PCT = 0\.01\b/.test(s) && /export const PRESET_MIN_SPAN = 0\.08\b/.test(s),
    '锚点常量：纸面峰区间 [0.75,1.08] / 左肩 0.06 / 黑场 p1 / 最小跨度 0.08')
  c.ok(/let modeB = b0/.test(fn) && /for \(let b = b0; b <= b1; b\+\+\)/.test(fn) &&
    /while \(leftB > b0 && sm\(leftB\) >= peak \* PRESET_SHOULDER_FRAC\) leftB--/.test(fn) &&
    /const inkTarget = n \* PRESET_INK_PCT/.test(fn),
    '白/黑场必须逐图从反射率直方图算（峰值左肩 + p1），⛔ 写死 214/222/205/0.86')
  c.ok(/export const PRESET_LUT_SIZE = 2048\b/.test(s) &&
    /const LUTN = PRESET_LUT_SIZE/.test(fn) && /255 \* Math\.pow\(t, gamma\)/.test(fn),
    '2048 项色阶 LUT（反射率域 [0,1.25] 映射），建表只一次 pow')
  c.ok(!/\b(214|222|205)\b/.test(fn) && !/0\.86\b/.test(fn),
    '⛔ 引擎内不得再出现固定白场/阈值 214/222/205/0.86（换图落点漂移的根因）')
})

m.test('B1 真跑四类图：四档都白底墨深（低对比 / 强阴影 / 已白底再处理 / 原样文档）', (c) => {
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  const cases = [
    ['低对比（纸 146–154 / 墨 100）', makeDoc(96, 96, 146, 154, 100)],
    ['强阴影渐变（纸 120–230 / 墨 40）', makeDoc(120, 120, 120, 230, 40)],
  ]
  for (const [label, im] of cases) {
    for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
      checkDocOutput(c, P, im, preset, label)
    }
  }
  // 已白底成品再处理：不得洗灰/洗淡（上一步 enhance 输出作为输入）
  const base = makeDoc(120, 120, 120, 230, 40)
  const once = new Uint8ClampedArray(base.d)
  P.applyPresetPixels(once, base.n, base.w, base.h, 'enhance', 'medium', 0.5)
  for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
    checkDocOutput(c, P, { ...base, d: once }, preset, '已白底再处理', 95, 40)
  }
  // 原始档不动任何像素
  const orig = makeDoc(24, 24, 150, 200, 80)
  const keep = new Uint8ClampedArray(orig.d)
  const r = P.applyPresetPixels(keep, orig.n, orig.w, orig.h, 'original', 'medium', 0.5)
  let same = true
  for (let i = 0; i < keep.length; i++) if (keep[i] !== orig.d[i]) same = false
  c.ok(r === null && same, 'preset=original 必须原样直出（不修改像素）')
})

m.test('B2 真跑锚点随图自适应：不同对比图黑白场自动不同，纸面都压纯白', (c) => {
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  const low = makeDoc(96, 96, 146, 154, 100)
  const high = makeDoc(96, 96, 226, 242, 45)
  const d1 = new Uint8ClampedArray(low.d)
  const d2 = new Uint8ClampedArray(high.d)
  const a1 = P.applyPresetPixels(d1, low.n, low.w, low.h, 'enhance', 'medium', 0.5)
  const a2 = P.applyPresetPixels(d2, high.n, high.w, high.h, 'enhance', 'medium', 0.5)
  c.ok(Math.abs(a1.inkLevel - a2.inkLevel) > 0.15,
    `黑场须随图变（低对比 ink=${a1.inkLevel.toFixed(3)} vs 高对比 ink=${a2.inkLevel.toFixed(3)}）`)
  c.ok(Math.abs(a1.white - a2.white) > 0.005,
    `白场须随图变（低对比 white=${a1.white.toFixed(3)} vs 高对比 white=${a2.white.toFixed(3)}）`)
  // 两张图纸面都压白（同一套代码，无分类开关）
  for (const [label, im, d] of [['低对比', low, d1], ['高对比', high, d2]]) {
    let bgW = 0, bgN = 0
    for (let i = 0; i < im.n; i++) if (!im.isInk[i]) { bgN++; if (d[4 * i] >= 250) bgW++ }
    c.ok(bgW / bgN * 100 >= 95, `${label}：纸面须压纯白（${(bgW / bgN * 100).toFixed(1)}%）`)
  }
})

m.test('B3 真跑稳健性：退化图/极小图不 NaN，未知档不动，重复增强不崩坏', (c) => {
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  for (const [label, fill] of [['全白', 255], ['全黑', 0], ['全灰', 128]]) {
    for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
      const w = 32, h = 32
      const d = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < w * h; i++) { d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = fill; d[4 * i + 3] = 255 }
      const a = P.applyPresetPixels(d, w * h, w, h, preset, 'medium', 0.5)
      let bad = 0
      for (let i = 0; i < w * h; i++) {
        const v = d[4 * i]
        if (!Number.isFinite(v) || v < 0 || v > 255 || d[4 * i + 1] !== v || d[4 * i + 2] !== v || d[4 * i + 3] !== 255) bad++
      }
      c.eq(bad, 0, `${label} · ${preset}：不得产生 NaN/越界/非灰阶/alpha 非 255`)
      c.ok(!!a && Number.isFinite(a.white) && Number.isFinite(a.inkLevel) &&
        a.white > a.inkLevel && a.white <= 1.01 && a.white >= 0.75,
        `${label} · ${preset}：退化图锚点仍须有限且 white>ink（${a?.white?.toFixed(3)} / ${a?.inkLevel?.toFixed(3)}）`)
    }
  }
  // 极小图 8×8
  const small = makeDoc(8, 8, 180, 200, 60)
  const sd = new Uint8ClampedArray(small.d)
  P.applyPresetPixels(sd, small.n, small.w, small.h, 'enhance', 'medium', 0.5)
  let badSmall = 0
  for (let i = 0; i < small.n; i++) if (!Number.isFinite(sd[4 * i]) || sd[4 * i] < 0 || sd[4 * i] > 255) badSmall++
  c.eq(badSmall, 0, '极小图（8×8）不得 NaN/越界')
  // 未知档与滑块脏值：不修改、不崩
  const im = makeDoc(24, 24, 150, 200, 80)
  const dUnknown = new Uint8ClampedArray(im.d)
  c.ok(P.applyPresetPixels(dUnknown, im.n, im.w, im.h, 'hd', 'medium', 0.5) === null, '未知档须返回 null 且不处理')
  let unchanged = true
  for (let i = 0; i < dUnknown.length; i++) if (dUnknown[i] !== im.d[i]) unchanged = false
  c.ok(unchanged, '未知档不得改动像素')
  const dNaN = new Uint8ClampedArray(im.d)
  const aNaN = P.applyPresetPixels(dNaN, im.n, im.w, im.h, 'brighten', 'medium', NaN)
  c.ok(!!aNaN && Number.isFinite(aNaN.gamma), 'NaN 滑块须回落默认 0.5（不产生 NaN 输出）')
  // 重复增强（同一成品再跑 enhance 两次）不崩坏
  const base = makeDoc(120, 120, 120, 230, 40)
  const r1 = new Uint8ClampedArray(base.d)
  P.applyPresetPixels(r1, base.n, base.w, base.h, 'enhance', 'medium', 0.5)
  const r2 = new Uint8ClampedArray(r1)
  P.applyPresetPixels(r2, base.n, base.w, base.h, 'enhance', 'medium', 0.5)
  let bgW = 0, bgN = 0
  for (let i = 0; i < base.n; i++) {
    if (!Number.isFinite(r2[4 * i])) c.ok(false, '重复增强产生 NaN')
    if (!base.isInk[i]) { bgN++; if (r2[4 * i] >= 250) bgW++ }
  }
  c.ok(bgW / bgN * 100 >= 95, `重复增强不得把白底洗灰（实测 ${(bgW / bgN * 100).toFixed(1)}%）`)
})

m.test('B4 性能结构：单次建表、热循环无 Math.pow/Math.floor，运行耗时宽松上限', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function applyPresetPixels')
  const fn = s.slice(i)
  c.eq((fn.match(/Math\.pow\(/g) || []).length, 1, '整个引擎只允许 LUT 建表一次 Math.pow')
  const hot = fn.slice(fn.indexOf('const idxScale'))
  c.ok(hot.length > 0 && !/Math\.pow\(/.test(hot), '像素映射热循环不得出现 Math.pow')
  c.eq((fn.match(/const sx = /g) || []).length, 1, '列坐标须在循环外预计算一次（不得在内层循环重算）')
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  const w = 800, h = 600, n = w * h
  const d = new Uint8ClampedArray(n * 4)
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0
    const v = (y % 17 < 8 && x % 29 < 20) ? 90 : 150 + ((x * 80 / w) | 0)
    d[4 * i] = v; d[4 * i + 1] = v; d[4 * i + 2] = v; d[4 * i + 3] = 255
  }
  const t0 = Date.now()
  for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
    const copy = new Uint8ClampedArray(d)
    P.applyPresetPixels(copy, n, w, h, preset, 'medium', 0.5)
  }
  const ms = Date.now() - t0
  c.ok(ms < 4000, `800×600 四档总耗时须 <4000ms（实测 ${ms}ms，宽松上限只为拦逐像素 pow 级别退化）`)
})

m.test('C1 双端同步：前端副本逐字节一致且含同一统一引擎', (c) => {
  try {
    execFileSync(process.execPath, [path.join(ROOT, SYNC), '--check'], { stdio: 'pipe' })
  } catch (e) {
    c.ok(false, `preset-pixels 双端不一致：${String(e.stderr || e.message).slice(0, 200)}（修复：pnpm preset:sync）`)
  }
  const rawFront = read(FRONT)
  c.ok(/sync-preset-pixels\.mjs 从/.test(rawFront) && /请勿手改/.test(rawFront), '前端副本须保留生成 banner')
  const f = stripComments(rawFront)
  c.ok(/export function applyPresetPixels/.test(f) && /export const PRESET_GAMMA/.test(f) &&
    /PRESET_SHOULDER_FRAC = 0\.06\b/.test(f),
    '前端副本须含统一引擎与同一参数表')
  for (const sym of OLD_SYMBOLS) {
    c.ok(!f.includes(sym), `⛔ 前端副本不得残留旧函数/常量 ${sym}`)
  }
})

m.test('D1 文档闭环：提案 P-132（六栏）/ 台账 D-291 / 报告 / 规则 04 / MEMORY', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '缺少提案 P-132')
  if (fs.existsSync(path.join(ROOT, PROPOSAL))) {
    const p = read(PROPOSAL)
    for (const mark of ['①', '②', '③', '④', '⑤', '⑥']) {
      c.ok(new RegExp(`^###\\s*${mark}`, 'm').test(p), `提案 P-132 缺六栏 ${mark}`)
    }
    c.ok(/关联决策：D-291/.test(p) && /关联缺口：/.test(p), '提案头缺关联决策/关联缺口')
  }
  const log = read(DECISION)
  c.ok(/^## D-291/m.test(log), '决策台账缺 D-291')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), '缺少 D-291 实测报告')
  if (fs.existsSync(path.join(ROOT, REPORT))) {
    const rep = read(REPORT)
    for (const kw of ['92.3', '51.9', '86.8', '74.1', '未真机', 'PRESET_GAMMA']) {
      c.ok(rep.includes(kw), `D-291 报告缺关键证据「${kw}」`)
    }
  }
  c.ok(/D-291/.test(read(RULE04)), '规则 04 须记录 D-291')
  c.ok(/D-291/.test(read(MEMORY)), '项目 MEMORY 须记录 D-291')
})

export default m
