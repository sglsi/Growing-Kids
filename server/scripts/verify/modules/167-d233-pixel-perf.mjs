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

// ── 2026-12-20 D-291 同步：
//   统一引擎把一个逐像素 Math.pow 都不留：反射率域 2048 项色阶 LUT 建一次，
//   热循环只做一次乘法+线性插值；列坐标仍预计算；本模块锁的等价性能约束不变。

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

m.test('A1 色阶 LUT 项数 = 2048（只建一次）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/const GAMMA_LUT_SIZE|export const PRESET_LUT_SIZE = 2048\b/.test(s),
    '🔴 D-233/D-291：LUT 必须 2048 项 —— 256 项在真实试卷图误差 0.059、22/40万字节差 1；合成渐变图测不出')
  c.ok(/const LUTN = PRESET_LUT_SIZE/.test(s) &&
    /const lut = new Float32Array\(LUTN \+ 1\)/.test(s) &&
    /for \(let i = 0; i <= LUTN; i\+\+\)/.test(s),
    '色阶 LUT 必须在像素循环外一次建好（反射率域 [0,R_MAX] 映射）')
})

m.test('A2 LUT 必须处理末桶边界（⛔ 越界 NaN）', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function applyPresetPixels')
  const fn = i >= 0 ? s.slice(i) : ''
  c.ok(/if \(k >= LUTN\) \{\s*out = lut\[LUTN\]/.test(fn),
    '🔴 当 k>=LUTN（反射率到上限）必须直接取 lut[LUTN]；' +
    '⛔ 若算 lut[k+1] 越界得 undefined×0=NaN，会污染整片纯白背景（合成图无纯白测不出）')
  c.ok(/out = out < 0 \? 0 : out > 255 \? 255 : out/.test(fn),
    '输出写回前必须内联 clamp 到 [0,255]（热循环不调 clamp255）')
})

m.test('A3 列坐标预计算 + clamp 内联在场', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function applyPresetPixels')
  const fn = i >= 0 ? s.slice(i) : ''
  c.ok(/const colX0 = new Int32Array\(w\)/.test(fn) &&
    /const colTx = new Float32Array\(w\)/.test(fn) &&
    /const colItx = new Float32Array\(w\)/.test(fn),
    '🔴 列坐标 x0/tx/(1-tx) 必须循环外预计算成 w 项数组')
  c.ok(/colX0\[x\]/.test(fn) && /colItx\[x\]/.test(fn), '内层循环必须吃预计算数组')
  c.ok(/const j = 4 \* i/.test(fn) && /d\[j\] = d\[j \+ 1\] = d\[j \+ 2\] = out/.test(fn),
    '写回 RGBA 必须直接写三通道 + alpha=255（不调用 writeGrayToRgba）')
})

m.test('B1 ⛔ 不许退回逐像素 Math.pow / 每像素 Math.floor', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function applyPresetPixels')
  const fn = i >= 0 ? s.slice(i) : ''
  const powCount = (fn.match(/Math\.pow\(/g) || []).length
  c.eq(powCount, 1, '色阶 LUT 建表只允许一次 Math.pow（2049 项），热循环 ⛔ 逐像素 Math.pow')
  const buildEnd = fn.indexOf('const idxScale')
  const hot = buildEnd >= 0 ? fn.slice(buildEnd) : ''
  c.ok(hot.length > 0 && !/Math\.pow\(/.test(hot), '像素映射热循环不得出现 Math.pow')
  c.eq((fn.match(/const sx = /g) || []).length, 1,
    '列坐标 sx/floor 只在循环外预计算一次，像素热循环不得再算列坐标')
  c.eq((fn.match(/Math\.floor\(sx\)/g) || []).length, 1, '列坐标 floor 只允许在循环外预计算时做一次')
  c.eq((fn.match(/Math\.floor\(sy\)/g) || []).length, 1, '行坐标 floor 每行一次（不得逐像素）')
})

m.test('C1 前端生成副本必须同步全部优化', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export const PRESET_LUT_SIZE = 2048\b/.test(s) &&
    /const colX0 = new Int32Array\(w\)/.test(s) &&
    /if \(k >= LUTN\) \{\s*out = lut\[LUTN\]/.test(s),
    '🔴 D-200：前端副本由 sync-preset-pixels.mjs 生成；两边实现不同 = 预览与成品又一次分裂')
})

m.test('D1 决策台账 + 取证报告在场', (c) => {
  const log = read(DECISION)
  c.ok(/## D-233/.test(log), '`docs/design/method/decision-log.md` 缺 D-233')
  const rep = read(REPORT)
  c.ok(/21092/.test(rep) && /28502/.test(rep), '取证报告缺 GK_PERF 关键耗时数字')
})

export default m
