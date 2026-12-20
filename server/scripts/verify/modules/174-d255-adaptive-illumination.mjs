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

// ── 2026-12-20 D-291 同步：
//   旧 D-255 自适应强度图（darkRatio/flatLimit/gainMax/sMap）随统一引擎退场；
//   反射率域 r=g/bg 自动抵消乘性阴影，不再需要全局 strength 与两重截断。
//   本模块改为锁「统一纸面估计器 + 双线性插值 + 平滑直方图锚点」。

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

m.test('A1 背景估计核参数：膨胀 short/80 夹 3..9、平滑 short/25 夹 7..15（D-291 调小后平坦区残差更低）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_DIL_DIV = 80\b/.test(s) && /export const PRESET_DIL_MIN = 3\b/.test(s) && /export const PRESET_DIL_MAX = 9\b/.test(s),
    '🔴 D-291：膨胀核 short/80 夹 [3,9] 且取奇（旧 9/31 核偏大，阴影估低 ⇒ 灰斑）')
  c.ok(/export const PRESET_BLUR_DIV = 25\b/.test(s) && /export const PRESET_BLUR_MIN = 7\b/.test(s) && /export const PRESET_BLUR_MAX = 15\b/.test(s),
    '🔴 D-291：平滑核 short/25 夹 [7,15] 且取奇（大盒式平滑纸纹但不过度混入暗角）')
  c.ok(/const kDil = oddKernel\(Math\.max\(PRESET_DIL_MIN, Math\.min\(PRESET_DIL_MAX, Math\.round\(shortS \/ PRESET_DIL_DIV\)\)\)\)/.test(s) &&
    /const kBlur = oddKernel\(Math\.max\(PRESET_BLUR_MIN, Math\.min\(PRESET_BLUR_MAX, Math\.round\(shortS \/ PRESET_BLUR_DIV\)\)\)\)/.test(s),
    '核随 1/4 网格短边自适应，必须取奇')
})

m.test('A2 ⛔ 不许退回旧自适应强度图（darkRatio/flatLimit/gainMax/sMap 全部退场）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(!/darkRatio|flatLimit|gainMax|maxStrength|sMap|IllumAdaptiveOpts/.test(s),
    '🔴 D-291：旧「全局 strength × 局部抬强度图」两重截断已无意义——反射率域相除逐像素自动抵消阴影，无全局增益标量')
})

m.test('B1 纸面背景必须由 maxFilter（抹墨）→ boxBlur（抹纸纹）在 1/4 网格估计', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_DS = 4\b/.test(s), '纸面估计必须在 1/4 降采样网格做')
  c.ok(/maxFilter\(small, gw, gh, kDil, t1, dil\)/.test(s) &&
    /boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(s),
    '🔴 局部纸面 bg 必须由 maxFilter + boxBlur 估计 —— 硬阈值白化会把阴影切成块（已实测）')
  c.ok(/const r = gray\[base \+ x\] \/ \(bgv > 1 \? bgv : 1\)/.test(s),
    '反射率 r = g / max(bg,1)，阴影乘性衰减自动抵消；⛔ 不用固定阈值或全局增益')
})

m.test('C1 背景与直方图都必须平滑（否则自己造出新的块边界）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(s), '背景面必须 boxBlur 平滑')
  c.ok(/const sm = \(b: number\) => hist\[b\] \+ \(hist\[b - 1\] \|\| 0\) \* 0\.5 \+ \(hist\[b \+ 1\] \|\| 0\) \* 0\.5/.test(s),
    '锚点直方图须带邻桶平滑（抗单像素抖动造成白场跳变）')
  c.ok(/const bgv = bg\[rowA \+ x0\] \* itx \* ity \+ bg\[rowA \+ x0 \+ 1\] \* tx \* ity/.test(s),
    '背景面须双线性插值回全图（最近邻会留下阶梯状接缝）')
})

m.test('D1 enhance 与其余三档同源（同估计器/同锚点），仅多一步末尾锐化', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/if \(preset === 'enhance'\) \{/.test(s) &&
    /sharpen = Math\.min\(PRESET_SHARPEN_MAX, PRESET_SHARPEN_BASE \+ s \* PRESET_SHARPEN_SLOPE\)/.test(s),
    '🔴 D-291：enhance 只允许在统一色阶之后追加锐化，⛔ 不另开光照/曲线分支')
  c.ok(!/enhance' \? undefined|preset === 'enhance' \?/.test(s), '旧 enhance 排除/专属分支不得回来')
  c.ok((s.match(/maxFilter\(small, gw, gh, kDil, t1, dil\)/g) || []).length === 1 &&
    (s.match(/boxBlur\(dil, gw, gh, kBlur, t1, bg\)/g) || []).length === 1,
    '整个引擎只有一套背景估计（四档共用）')
})

m.test('E1 前端生成副本同步（手机预览与后端同一算法）', (c) => {
  const s = stripComments(read(FRONT))
  c.ok(/export const PRESET_DS = 4\b/.test(s) &&
    /maxFilter\(small, gw, gh, kDil, t1, dil\)/.test(s) &&
    /boxBlur\(dil, gw, gh, kBlur, t1, bg\)/.test(s) &&
    /const r = gray\[base \+ x\] \/ \(bgv > 1 \? bgv : 1\)/.test(s),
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
