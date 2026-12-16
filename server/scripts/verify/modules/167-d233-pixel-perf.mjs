// 模块 167：D-233 逐像素性能优化（严格等价，零画质改动）（2026-12-08）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   GK_PERF 真机日志（docs/reports/GK_PERF真机耗时取证-20261208.md）：
//   切模式预览的 pixels 段 21092ms / 28502ms，其余每段 3~130ms；后端 2.9s 正常。
//   慢的是前端同步逐像素计算，不是出图/网络。
//
// ── 优化（全部等价实现，非近似）──────────────────────────────────────────────
//   ① normalizeIllumination 第③步：列坐标 x0/tx/(1-tx) 原本每像素重算（含 Math.floor+除法），
//      改为循环外预计算 w 项 LUT；clamp 内联避免上千万次函数调用。
//   ② brighten/bw 的 134 万次 Math.pow → 2048 项 gamma LUT + 线性插值（建表仅 2049 次 pow）。
//   ③ sharpen3x3 / writeGrayToRgba 的 clamp 内联。
//
// ── 严格等价取证 ────────────────────────────────────────────────────────────
//   HEAD(优化前) vs D-233 真源，两张真实试卷图（690×584 数学 / 1080×1499 语文）
//   四档逐字节比对 diff=0 / sha256 相同；本地整条管线 brighten -61%、bw -62%。
//   ⛔ 256 项 LUT 在真实图上误差 0.059 ⇒ 22/40万字节差 1（合成图测不出）⇒ 必须 2048。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 三项优化的真源结构都在（列坐标 LUT / gamma LUT / clamp 内联）
//   B ⛔ 不许退回逐像素 Math.pow 与每像素 Math.floor
//   C 前端生成副本同步
//   D 决策台账 + 取证报告在场

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M167', 'D-233 逐像素性能优化（严格等价）')

const ROOT = path.resolve(process.cwd(), '..')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/GK_PERF真机耗时取证-20261208.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

m.test('A1 gamma LUT 实现在场且项数 = 2048', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/const GAMMA_LUT_SIZE = 2048/.test(s),
    '🔴 D-233：LUT 必须 2048 项 —— 256 项在真实试卷图误差 0.059、22/40万字节差 1；合成渐变图测不出')
  c.ok(/export function makeGammaLut\(gamma: number\): Float32Array/.test(s), 'makeGammaLut 必须在')
  c.ok(/export function gammaLutApply\(lut: Float32Array, v: number\): number/.test(s), 'gammaLutApply 必须在')
})

m.test('A2 gamma LUT 必须处理 v=255 的边界（⛔ 越界 NaN）', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function gammaLutApply')
  const j = s.indexOf('\n}', i)
  const fn = s.slice(i, j > 0 ? j : i + 400)
  c.ok(/k >= GAMMA_LUT_SIZE/.test(fn),
    '🔴 v=255 ⇒ p=2048 ⇒ k=2048；必须直接返回 lut[2048]。' +
    '⛔ 若算 lut[k+1] 越界得 undefined×0=NaN，会污染整片纯白背景（合成图无纯白测不出）')
})

m.test('A3 列坐标预计算 + clamp 内联在场', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function normalizeIllumination')
  const j = s.indexOf('export function stretchPercentileGray', i)
  const fn = s.slice(i, j)
  c.ok(/const colX0 = new Int32Array\(w\)/.test(fn) &&
    /const colTx = new Float32Array\(w\)/.test(fn) &&
    /const colItx = new Float32Array\(w\)/.test(fn),
    '🔴 列坐标 x0/tx/(1-tx) 必须循环外预计算成 w 项数组')
  c.ok(/colX0\[x\]/.test(fn) && /colItx\[x\]/.test(fn), '内层循环必须吃预计算数组')
  c.ok(/d\[j\] = v < 0 \? 0 : v > 255 \? 255 : v/.test(fn),
    'clamp 必须内联（⛔ 不许在热循环里再调 clamp255()）')
})

m.test('B1 ⛔ 不许退回逐像素 Math.pow / 每像素 Math.floor', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function applyPresetPixels')
  const j = s.indexOf('export function applyDocumentBwPixels', i)
  const fn = s.slice(i, j)
  // 🔴 D-265（2026-12-16）：brighten 改走 applyReflectanceBrighten（位于 applyPresetPixels 之前），
  //    等价优化约束不变：仍必须走 2048 项 gamma LUT，⛔ 逐像素 Math.pow。
  const r0 = s.indexOf('export function applyReflectanceBrighten')
  const refl = r0 > 0 && i > r0 ? s.slice(r0, i) : ''
  c.ok(!!refl, 'D-265：缺少 applyReflectanceBrighten（结构变了要同步本断言）')
  c.ok(/gammaLutApply\(gammaLut, /.test(refl) && !/Math\.pow/.test(refl),
    '🔴 D-265：反射率增亮链必须走 gammaLutApply（2048 项 LUT），⛔ 不许 Math.pow')
  c.ok(!/Math\.pow\(g\[i\] \/ 255, gamma\)/.test(s),
    '🔴 brighten/bw 分支 ⛔ 不许退回逐像素 Math.pow（134 万次，真机第二大开销）')
  const bwIdx = s.indexOf('export function applyDocumentBwPixels')
  c.ok(/gammaLutApply\(gammaLut, g\[i\]\)/.test(s.slice(bwIdx)), 'bw 档必须走 gamma LUT')
  const norm = s.slice(s.indexOf('export function normalizeIllumination'), s.indexOf('export function stretchPercentileGray'))
  c.ok(!/const sx = \(x \+ 0\.5\) \/ DS - 0\.5[\s\S]{0,200}for \(let x = 0; x < w; x\+\+\)/.test(norm),
    '⛔ 内层像素循环里不许再算 sx/floor（列坐标必须只算一次）')
})

m.test('C1 前端生成副本必须同步全部优化', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/const GAMMA_LUT_SIZE = 2048/.test(s) &&
    /export function gammaLutApply/.test(s) &&
    /const colX0 = new Int32Array\(w\)/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；两边实现不同 = 预览与成品又一次分裂')
})

m.test('D1 决策台账 + 取证报告在场', (c) => {
  const log = read(DECISION)
  c.ok(/## D-233/.test(log), '`docs/design/method/decision-log.md` 缺 D-233')
  const rep = read(REPORT)
  c.ok(/21092/.test(rep) && /28502/.test(rep), '取证报告缺 GK_PERF 关键耗时数字')
})

export default m
