// 模块 174：D-255 平坦暗区自适应归一化（消灰块、不伤浅字）（2026-12-13）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅对一份 10 页 PDF 的 5 张图做增亮/增强/灰度/黑白，每张都有块状灰黑阴影；
//   追问：「0.65 是当年实测选定、对 OCR 影响最小的参数，自适应会不会破坏这个平衡」。
//
// ── 定因 ────────────────────────────────────────────────────────────────────
//   灰块是归一化的**两重截断**造成的，不是原图噪声：
//     暗角纸面 106 → 理论需 255/106=2.41 倍 → 被 GAIN_MAX=2.0 夹住
//     → 再乘 strength 0.65 ⇒ 实际 1.65 倍 ⇒ 输出 175
//     → 文档曲线 thetaHigh=214 把 175 抬到 209 ⇒ 与周围 255 差 46 灰阶 = 灰块
//   ⛔ 只改 strength 永远到不了纯白：GAIN_MAX 这条夹子不放开，1.0 倍也够不到 214。
//
// ── 为什么自适应而不是抬全局强度 ────────────────────────────────────────────
//   D-232/D-234 参数网格：0.7/0.8 让 enhance 掉整段（23/26，字符 401）、浅色笔迹被洗。
//   全局抬是把整页一起推进饱和截断区；自适应只抬「平坦的阴影处」，亮区与笔画区不动。
//
// ── 实测（5 页真图；8×8 极差按 D-234 口径：排除四周 6%、格背景取 top30% 均值）──
//   brighten 第1页 209/46 → 255/0；第3页 208/47 → 255/0；第4页 175/80 → 255/0；第5页 251/4 → 255/0
//            第2页（拍屏）94/161 → 168/87 —— 未归零，属已知边界（该档无压白曲线）
//   gray     第1页 155/100 → 250/5；第4页 113/142 → 246/9
//   bw       第1页 220/35 → 255/0；第4页 175/80 → 255/0
//   enhance  四档原样不变（按设计不参与）
//   真墨保护（9×9 局部 std 分桶）：p06 有结构区 Δ+0.0 / 真墨 Δ+0.0；p09 有结构区 Δ+5.0 / 真墨 Δ+0.5
//   OCR 正文相似度：p06 100.00% / p07 97.94% / p09 97.98% / p06gray 98.30% / p09gray 94.23%
//     差异全在数学符号(²↔2、₁↔1)、图形内单字母、全半角标点，无整行丢失；
//     公式区各版本都是碎片（未处理原图同样输出 `$1`）⇒ 印证「公式必须 PDF 渲染」
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 上界：maxStrength ≤ 0.78（⛔ ≥0.8，D-234 实测掉段）；gainMax ≤ 2.6（⛔ 回 3.5）
//   B 双闸门必须在：darkRatio 拦亮区、flatLimit 拦暗区笔迹（缺一即伤浅字）
//   C 强度图必须平滑：不平滑 = 自己造出新的块状边界
//   D enhance 必须不参与  ← ⚠️ D-258 已推翻，见下
//   E 前端副本同步 + 台账/报告在场
//
// ── D-258（2026-12-14）推翻 D 条：enhance 改为参与（但必须与文档曲线成对）──────
//   起因：思傅把整页照套 enhance 存档，第 2 页右下 1/4 页的大面积手影被压成**死黑**
//   （8×8 最暗块 7、右下 p5=0，比原图还黑），而 brighten/gray/bw 同期 255/0、250/5、252/3。
//   定因：`stretchPercentileGray(g,n,0.02,0.98)` 的黑点 lo 取自**全图最暗 2%**，
//        而这块手影本身就占了最暗 2% ⇒ 把要治的对象当黑场做拉伸（130→68）。
//   修法（方案 C = A+B 一起）：enhance ① 接 D-255 自适应 ② 用文档曲线替代百分位拉伸。
//   ⛔ 只做 A 不做 B 无效（p5 仍 0，召回只 78.6→85.7%）；⛔ 二遍归一化更差（71.4%）；
//   ⛔ thetaHigh≤208/232 强曲线把字洗白（ink2 86~102）。
//   实测（720×1280 整页）：右下区均值/p5 191/44（原）→ 152.6/0（旧）→ **225.9/67**（新）；
//        OCR 字符 373→**421**（原图 422）、行召回 78.6%→**85.7%**；
//        干净页（923×1280）零回归：召回 92.9% 不变、字符 777→776、区域均分 0.709→0.793。
//   ⚠️ D-234 的「enhance 全局抬到 0.8 会漏整段」仍成立：这里走 0.78 上界 + 平坦闸门。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M174', 'D-255 平坦暗区自适应归一化（消灰块不伤浅字）')

const ROOT = path.resolve(process.cwd(), '..')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/平坦暗区自适应归一化-D255-20261213.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

m.test('A1 自适应参数：上界 0.78、增益上限 2.6', (c) => {
  const s = stripComments(read(TRUTH))
  const ms = s.match(/maxStrength:\s*([0-9.]+)/)
  const gm = s.match(/gainMax:\s*([0-9.]+)/)
  c.ok(!!ms, '找不到 ILLUM_ADAPTIVE.maxStrength')
  c.ok(!!gm, '找不到 ILLUM_ADAPTIVE.gainMax')
  if (ms) c.ok(parseFloat(ms[1]) <= 0.78,
    `🔴 maxStrength=${ms[1]} 超过 0.78 —— D-234 实测 0.8 让 enhance 稳定漏整段（23/26、字符 401）`)
  if (gm) c.ok(parseFloat(gm[1]) <= 2.6,
    `🔴 gainMax=${gm[1]} 超过 2.6 —— 原 3.5 会把真实暗背景整体洗白（D-48 收回到 2.0 的原因）`)
})

m.test('A2 ⛔ 不许退回 ×strength 全局标量（灰色块会复发）', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function normalizeIllumination')
  const j = s.indexOf('export function stretchPercentileGray', i)
  const fn = s.slice(i, j)
  c.ok(/const gain = 1 \+ \(a - 1\) \* ls/.test(fn),
    '逐像素必须吃插值后的局部强度 ls；⛔ 改回 strength 标量 = 暗角重新落回灰区')
  c.ok(!/const gain = 1 \+ \(a - 1\) \* strength\b/.test(fn), '⛔ 不许退回全局 strength')
})

m.test('B1 双闸门必须在（缺一个就伤浅色笔迹）', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function normalizeIllumination')
  const j = s.indexOf('export function stretchPercentileGray', i)
  const fn = s.slice(i, j)
  c.ok(/ratio <= adaptive\.darkRatio/.test(fn),
    '🔴 darkRatio 闸门缺失 —— 亮区的浅色铅笔/极浅印刷会被一起抬，D-234 那种掉段会复发')
  c.ok(/flat <= adaptive\.flatLimit/.test(fn),
    '🔴 flatLimit 闸门缺失 —— 暗区里的笔迹（dil 明显高于 small）会被当成阴影抬白')
  c.ok(/const flat = \(dil\[i\] - small\[i\]\) \/ \(small\[i\] \+ 1\)/.test(fn),
    '平坦度必须用 dil-small（邻域最大值与本格均值之差）判，⛔ 换别的判据要另立 D 号')
})

m.test('C1 强度图必须平滑（否则自己造出新的块边界）', (c) => {
  const s = stripComments(read(TRUTH))
  const i = s.indexOf('export function normalizeIllumination')
  const j = s.indexOf('export function stretchPercentileGray', i)
  const fn = s.slice(i, j)
  c.ok(/boxBlur\(raw, gw, gh, kDil, t1, sMap\)/.test(fn),
    '🔴 强度图必须 blur 一次：格子间硬跳变会在别的位置造出同样的块状边界')
  c.ok(/let ls = strength/.test(fn) && /s00 \* itx \* ity/.test(fn),
    '强度必须双线性插值到像素（最近邻会留下阶梯状接缝）')
})

m.test('D1 enhance 参与自适应，但必须与文档曲线成对（D-258 推翻 D-255 的排除）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/const illumAdaptive = ILLUM_ADAPTIVE/.test(s),
    '🔴 D-258：enhance 也走自适应（旧写法 `preset === \'enhance\' ? undefined : ...` 已废）')
  const i = s.indexOf("if (preset === 'enhance')")
  const j = s.indexOf("if (preset === 'bw')", i)
  const fn = s.slice(i, j)
  c.ok(/applyDocumentCurve\(g, n, 222, 60, 0\.75, 20\)/.test(fn),
    '🔴 必须有文档曲线兜高亮：只开自适应时右下阴影 p5 仍为 0（纯黑），黑块只是变浅')
  c.ok(!/stretchPercentileGray/.test(fn),
    '🔴 百分位拉伸必须移除：黑点取全图最暗 2%，而大面积手影本身就是最暗 2% ⇒ 把要治的当黑场')
  c.ok(/Math\.min\(0\.45, 0\.10 \+ slider \* 0\.24 \+ ENHANCE_LOW_CONTRAST_SHARPEN_LIFT \* lowMix\)/.test(fn),
    '锐化斜率 0.24（s=0.5 → 0.22）+ D-267 低对比加性项 0.04·lowMix（常规图 lowMix=0 不变）；D-231 的克制原则不变，⛔ 不要回 0.30')
  c.ok(/normalizeIllumination\(d, w, h, illumStrength, illumAdaptive\)/.test(s),
    '调用点必须把该变量传进前置归一化')
})

m.test('E1 前端生成副本同步（手机预览与后端同一算法）', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/const illumAdaptive = ILLUM_ADAPTIVE/.test(s) &&
    /applyDocumentCurve\(g, n, 222, 60, 0\.75, 20\)/.test(s) &&
    /normalizeIllumination\(d, w, h, illumStrength, illumAdaptive\)/.test(s),
    '🔴 D-200：副本由 sync-preset-pixels.mjs 生成；落后 = 预览与成品又一次分裂')
})

m.test('F1 台账 + 实测报告在场', (c) => {
  const log = read(DECISION)
  c.ok(/## D-255/.test(log), '`docs/design/method/decision-log.md` 缺 D-255')
  let rep = ''
  try { rep = read(REPORT) } catch { /* 报告缺失由下一条断言报 */ }
  c.ok(!!rep, '缺实测报告')
  if (rep) {
    c.ok(/94\.23/.test(rep) || /OCR/.test(rep), '报告缺 OCR 回归数字')
    c.ok(/46.*0|209/.test(rep), '报告缺 8×8 极差实测数据')
  }
})

export default m
