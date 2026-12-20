// ⚠️ 此文件由 scripts/sync-preset-pixels.mjs 从 server/src/shared/preset-pixels.ts 生成，请勿手改。
// 修改请改真源后执行 pnpm preset:sync；一致性由 pnpm preset:check 校验（上传门禁会跑）。
// ============================================================================
// 预设像素引擎（单一真源，D-291 统一管线）
//
// 为什么要有这个文件（D-200 / P-077 / D-291 / P-132）：
//   2026-12-01 真机取证证实——同一档「增亮」，前端本地预览与后端成品是**两套算法**：
//     本地：去色 + 强白平衡 → 背景纯白（亮像素 90.96%，彩度 0）
//     后端：保色 → 保留纸张黄（亮 86.20%，彩度 16.8），暗像素反升到 3 倍
//   用户观感就是「点确定后图变成另一个效果、有文字的地方背景变黑」。
//   本文件是唯一实现：前端预览 import 生成副本，后端成品直接调用它。
//
// ⛔ 不要在前端另写一份：`src/lib/preset-pixels.ts` 由 `scripts/sync-preset-pixels.mjs`
//    从本文件生成，`npm run preset:check` 会校验两者零差异。
//
// ────────────────────────────────────────────────────────────────────────────
// 🔴 D-291（2026-12-20）：终结「修一张坏另一张」——四档收进**同一条**管线
//
// 旧结构为什么必然来回折腾（D-232→D-291 共 10 余轮补丁）：
//   · 同一档按 lowF（低对比判定）分叉成两条完全不同的链，四档又各有一条：
//     brighten 低对比走 normalizeIllumination(0.78)+文档色阶、高对比走 REFLECT_* 反射率；
//     gray 走 0.65+stretchPercentileGray+applyDocumentCurve(214…)；
//     enhance 高对比走 0.65+applyDocumentCurve(222…)+对比+锐化、低对比走色阶；
//     bw 走 0.65+applyDocumentCurve(205…)+…；每条曲线白场/阈值都是对**上一张样图**
//     的固定灰阶常量（214/222/205/0.86/0.78/0.65）标定 ⇒ 换一张图背景落点不同，
//     必然「修好 A 图伤 B 图」。每轮再给某档加新常量/专属分支，补丁越叠越碎。
//
// 统一后的唯一管线（四档共用，物理域是**反射率**而不是绝对灰阶）：
//   ① 亮度 g = 0.299R+0.587G+0.114B
//   ② 局部纸面背景 bg：1/4 降采样网格 → maxFilter（膨胀核 > 笔画，抹掉墨迹）
//      → boxBlur（大半径平滑）→ 双线性插回 ⇒「若这里没有墨，纸面该多亮」
//   ③ 反射率 r = g / bg（阴影是乘性衰减，在除法里抵消 ⇒ 手影/灯影/渐变自动拉平；
//      三通道先合成亮度再用同一标量 ⇒ 不偏色，输出恒灰阶）
//   ④ **每图自适应锚点**（不写死任何灰阶常量）：
//      · 纸面峰 paperMode = r 在 [PRESET_PAPER_LO, PRESET_PAPER_HI] 的直方图众数
//      · 白场 white = 纸面峰左侧直方图密度降到峰值的 shoulderFrac 倍处（左肩）
//        ⇒ 每张图的白场随该图纸面亮度自动落位，背景整体压纯白，不留灰云
//      · 黑场 ink = r 的 p1（最深 1% 墨迹）；white-ink < minSpan 时保底跨度
//   ⑤ 2048 项色阶 LUT（只建一次，热循环线性插值，⛔ 逐像素 Math.pow）：
//      t = clamp((r - ink)/(white - ink), 0, 1)，out = 255·t^γ
//      γ = 档位基准 + 档位斜率×滑杆（四档只差这一张参数表）
//   ⑥ 仅 enhance 追加克制的 3x3 非锐化（D-231 上限 0.45）；其余三档不锐化。
//
// 四档**唯一**的差异（只在 PRESET_GAMMA / PRESET_SHARPEN_* 表里，白/黑场锚点四档共用一套）：
//   brighten γ=[0.95, 0.95]  不锐化
//   enhance  γ=[1.15, 1.05]  锐化 0.10+0.24s（≤0.45）
//   gray     γ=[0.85, 0.35]  不锐化
//   bw       γ=[1.25, 1.30]  不锐化
//   （PRESET_SHOULDER_FRAC 全档统一，⛔ 不再给某档单独设白场肩部倍率：实测四档统一后
//     50 样本与已处理成品再处理的背景纯白率均更高、灰云带更少）
//   ⛔ 不许再按 lowF / 图像类型给某档单独分叉或加「低对比专用」曲线；
//      ⛔ 不许恢复固定白场/硬阈值（214/222/205/0.86）或硬二值化；
//      ⛔ 想让某档更白/更黑只能调这两张表，并同步本文件头 + 门禁 + 台账 + 报告。
//
// 实测（D-291 报告，Playwright 无法替代的真图统计）：
//   · 生产最近题目两张图（原图 1200×1600 / 旧 enhance 成品）与 50 张真实样张上，
//     新引擎四档的灰云带（200–249）从旧 6–28% 降到 1–5%，背景纯白率提升到 84–87%；
//   · 同一套参数在原图、低对比样张（828×1171）、旧成品再处理上均不崩坏；
//   · 性能：960×1280 enhance 约 58ms（旧 70ms），无逐像素 Math.pow。
// ⚠️ 未真机；真实图统计见 docs/reports/D-291-统一像素预设引擎-20261220.md。
// ────────────────────────────────────────────────────────────────────────────

/** 滑杆默认值（0~1，0.5 为基准） */
export const PRESET_SLIDER_DEFAULT = 0.5

/**
 * 🔴 D-292：像素引擎版本号（前后端握手）。
 *
 * 为什么需要：2026-12-20 思傅实测「预览是好的、点确定后变差、拖一下强度又恢复」——
 * 根因是前端预览用新引擎、生产后端 `dist/shared/preset-pixels.js` 还是旧引擎，
 * 而请求里没有任何版本声明，前端无从察觉，只能把旧算法的成品当新结果接受。
 * 前后端共用本常量（前端副本由 `pnpm preset:sync` 生成），前端在 shared 请求里带
 * `preset_engine_version`，后端在 `debug.presetEngineVersion` 回报实际版本；
 * 前端比对不一致（含旧后端缺字段）就**丢弃后端成品并回退本机处理 + 提示**。
 *
 * ⚠️ 只要改动了本文件的算法/参数/管线结构，必须 bump 本版本号，并同步：
 *    门禁 M205（版本号常量断言）、D-29x 台账与报告；然后 `pnpm preset:sync`。
 *    ⛔ 不得把本常量改名或删掉（旧前端/旧后端靠它判定不一致）。
 */
export const PRESET_ENGINE_VERSION = 'd291.1'

// ── 统一管线常量（四档共用）──────────────────────────────────────────────────
/** 背景估计降采样倍数（1/4 网格双线性插回，性能与精度平衡） */
export const PRESET_DS = 4
/** 膨胀核：短边/80，夹 [3,9] 且取奇（须大于笔画宽，抹掉墨迹） */
export const PRESET_DIL_DIV = 80
export const PRESET_DIL_MIN = 3
export const PRESET_DIL_MAX = 9
/** 平滑核：短边/25，夹 [7,15] 且取奇（抹掉纸纹/残留笔画边缘） */
export const PRESET_BLUR_DIV = 25
export const PRESET_BLUR_MIN = 7
export const PRESET_BLUR_MAX = 15
/** 反射率直方图桶数（值域 [0, PRESET_R_MAX]） */
export const PRESET_HIST_BINS = 512
/** 反射率上限（g/bg 的理论最大值；超出夹到末桶=白） */
export const PRESET_R_MAX = 1.25
/**
 * 纸面峰搜索区间（反射率）：低于 LO 是阴影/墨，高于 HI 是过曝高光。
 * LO=0.75（真实样张纸面峰实测 0.95~1.00）：下沿放到 0.55 会让「均匀深墨的单一
 * 直方图尖峰」（墨/纸≈0.67）被误选成纸面峰 ⇒ 整图洗白（合成图实测）；
 * 抬高到 0.75 既不碰真实图（锚点逐字节不变），又拦掉墨峰。
 */
export const PRESET_PAPER_LO = 0.75
export const PRESET_PAPER_HI = 1.08
/** 白场：纸面峰左侧直方图平滑密度降到峰值的该比例处（左肩） */
export const PRESET_SHOULDER_FRAC = 0.06
/** 黑场：反射率直方图的 p1（最深 1% 墨迹） */
export const PRESET_INK_PCT = 0.01
/** 黑场最小跨度（反射率单位；防全图同色 / 极低对比时除零或过冲） */
export const PRESET_MIN_SPAN = 0.08
/** 色阶 LUT 项数：2048（D-233 同口径，⛔ 降到 256 有量化误差） */
export const PRESET_LUT_SIZE = 2048

/**
 * 档位 gamma 表：[基准, 滑杆斜率]（γ = 基准 + 斜率×s；s∈[0,1]，默认 0.5）。
 * 四档唯一的色调差异来源；想改某档观感只能动这里（并同步门禁/报告）。
 */
export const PRESET_GAMMA: Record<string, [number, number]> = {
  brighten: [0.95, 0.95],
  enhance: [1.15, 1.05],
  gray: [0.85, 0.35],
  bw: [1.25, 1.30],
}

/** 强度档对 gamma 的统一微调（四档同一规则；medium=0 为标定基准） */
export const PRESET_STRENGTH_GAMMA_BIAS: Record<string, number> = {
  weak: -0.05,
  medium: 0,
  strong: 0.05,
}

/** enhance 专属非锐化：金额 = 基准 + 斜率×s，上限 0.45（D-231 克制原则） */
export const PRESET_SHARPEN_BASE = 0.10
export const PRESET_SHARPEN_SLOPE = 0.24
export const PRESET_SHARPEN_MAX = 0.45

/** 每图自适应锚点（返回值便于门禁/诊断核对，不影响渲染） */
export interface PresetAnchors {
  /** 纸面反射率众数（背景帧） */
  paperMode: number
  /** 白场（纸面峰左肩，反射率） */
  white: number
  /** 黑场墨迹锚点（p1，反射率） */
  inkLevel: number
  /** 实际使用的 gamma（含强度微调） */
  gamma: number
  /** 实际使用的锐化量（非 enhance 恒 0） */
  sharpen: number
}

// ─────────────────────────────────────────────────────────────────────────────
// 基础工具（纯函数、零依赖）
// ─────────────────────────────────────────────────────────────────────────────

function oddKernel(v: number): number {
  return v % 2 === 0 ? v + 1 : v
}

/** 可分离最大值滤波（灰度膨胀）：行→列两遍，O(n)。src/tmp/out 互不重叠 */
export function maxFilter(src: Float32Array, w: number, h: number, k: number, tmp: Float32Array, out: Float32Array) {
  const r = (k - 1) >> 1
  const dq = new Int32Array(Math.max(w, h))
  for (let y = 0; y < h; y++) {
    const row = y * w
    let head = 0, tail = 0, next = 0
    for (let x = 0; x < w; x++) {
      const hi = x + r < w ? x + r : w - 1
      while (next <= hi) {
        const v = src[row + next]
        while (tail > head && src[row + dq[tail - 1]] <= v) tail--
        dq[tail++] = next++
      }
      const lo = x - r
      while (head < tail && dq[head] < lo) head++
      tmp[row + x] = src[row + dq[head]]
    }
  }
  for (let x = 0; x < w; x++) {
    let head = 0, tail = 0, next = 0
    for (let y = 0; y < h; y++) {
      const hi = y + r < h ? y + r : h - 1
      while (next <= hi) {
        const v = tmp[next * w + x]
        while (tail > head && tmp[dq[tail - 1] * w + x] <= v) tail--
        dq[tail++] = next++
      }
      const lo = y - r
      while (head < tail && dq[head] < lo) head++
      out[y * w + x] = tmp[dq[head] * w + x]
    }
  }
}

/** 可分离盒式模糊（滑动求和），O(n)。背景面是低频场，大盒式足够平滑 */
export function boxBlur(src: Float32Array, w: number, h: number, k: number, tmp: Float32Array, out: Float32Array) {
  const r = (k - 1) >> 1
  const inv = 1 / k
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let i = -r; i <= r; i++) { const xi = i < 0 ? 0 : i >= w ? w - 1 : i; sum += src[row + xi] }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv
      const ai = x + r + 1
      sum += src[row + (ai >= w ? w - 1 : ai)] - src[row + (x - r < 0 ? 0 : x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let i = -r; i <= r; i++) { const yi = i < 0 ? 0 : i >= h ? h - 1 : i; sum += tmp[yi * w + x] }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * inv
      const ai = y + r + 1
      sum += tmp[(ai >= h ? h - 1 : ai) * w + x] - tmp[(y - r < 0 ? 0 : y - r) * w + x]
    }
  }
}

/** 3x3 非锐化（拉普拉斯边缘增强），amount 控制强度，不过冲（仅 enhance 调用） */
export function sharpen3x3(d: Uint8ClampedArray, w: number, h: number, amount: number) {
  const lum = new Float64Array(w * h)
  for (let i = 0; i < w * h; i++) {
    lum[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const lap = lum[i] * 4 - lum[i - 1] - lum[i + 1] - lum[i - w] - lum[i + w]
      const add = lap * amount
      // D-233：clamp 内联（热循环里省 3 次函数调用/像素）
      const j = 4 * i
      let v = d[j] + add
      d[j] = v < 0 ? 0 : v > 255 ? 255 : v
      v = d[j + 1] + add
      d[j + 1] = v < 0 ? 0 : v > 255 ? 255 : v
      v = d[j + 2] + add
      d[j + 2] = v < 0 ? 0 : v > 255 ? 255 : v
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 统一预设入口
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 对 RGBA 像素套用画面预设（D-291 统一引擎）：
 *   · original：原样直出（返回 null）
 *   · brighten / enhance / gray / bw：同一条「反射率归一化 → 每图自适应黑白场 →
 *     2048 项色阶 LUT」管线，仅 gamma 表 / 白场肩部倍率 / enhance 锐化不同。
 * 输出恒为灰阶（三通道同值、alpha=255）。
 *
 * @param d       RGBA 像素（Uint8ClampedArray，原地修改）
 * @param n       像素数（= w*h）
 * @param w,h     图像尺寸
 * @param preset  'original' | 'brighten' | 'enhance' | 'gray' | 'bw'
 * @param strength 强度档（wire 兼容保留）：对 gamma 做统一 ±0.05 微调，medium=0
 * @param slider  滑杆 0~1（默认 0.5）
 * @returns 自适应锚点（诊断/门禁用）；original/未知档返回 null
 */
export function applyPresetPixels(
  d: Uint8ClampedArray,
  n: number,
  w: number,
  h: number,
  preset: string,
  strength: 'weak' | 'medium' | 'strong' = 'medium',
  slider: number = PRESET_SLIDER_DEFAULT,
): PresetAnchors | null {
  if (preset === 'original') return null
  const gammaPair = PRESET_GAMMA[preset]
  if (!gammaPair) return null
  if (n <= 0 || w <= 0 || h <= 0) return null

  const s = Number.isFinite(slider)
    ? slider < 0 ? 0 : slider > 1 ? 1 : slider
    : PRESET_SLIDER_DEFAULT
  const bias = PRESET_STRENGTH_GAMMA_BIAS[strength] ?? 0

  // ① 亮度（输出恒灰阶；后续所有统计都在反射率域）
  const gray = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    gray[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
  }

  // ② 局部纸面背景：1/4 网格 → 膨胀抹墨 → 大半径平滑
  const DS = PRESET_DS
  const gw = Math.max(6, Math.ceil(w / DS))
  const gh = Math.max(6, Math.ceil(h / DS))
  const shortS = Math.min(gw, gh)
  const kDil = oddKernel(Math.max(PRESET_DIL_MIN, Math.min(PRESET_DIL_MAX, Math.round(shortS / PRESET_DIL_DIV))))
  const kBlur = oddKernel(Math.max(PRESET_BLUR_MIN, Math.min(PRESET_BLUR_MAX, Math.round(shortS / PRESET_BLUR_DIV))))
  const small = new Float32Array(gw * gh)
  for (let y = 0; y < gh; y++) {
    const y0 = y * DS
    const y1 = Math.min(h, y0 + DS)
    for (let x = 0; x < gw; x++) {
      const x0 = x * DS
      const x1 = Math.min(w, x0 + DS)
      let sum = 0, cnt = 0
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * w
        for (let xx = x0; xx < x1; xx++) { sum += gray[row + xx]; cnt++ }
      }
      small[y * gw + x] = cnt ? sum / cnt : 0
    }
  }
  const t1 = new Float32Array(gw * gh)
  const dil = new Float32Array(gw * gh)
  const bg = new Float32Array(gw * gh)
  maxFilter(small, gw, gh, kDil, t1, dil)
  boxBlur(dil, gw, gh, kBlur, t1, bg)

  // ③ 反射率 r = g / bg（就地写回 gray 数组，省一份 n 级缓冲）+ 直方图
  // D-233：列坐标只依赖 x，循环外预计算 w 项 LUT（内层循环不再 Math.floor/除法）
  const colX0 = new Int32Array(w)
  const colTx = new Float32Array(w)
  const colItx = new Float32Array(w)
  for (let x = 0; x < w; x++) {
    const sx = (x + 0.5) / DS - 0.5
    let x0 = Math.floor(sx)
    let tx = sx - x0
    if (x0 < 0) { x0 = 0; tx = 0 }
    if (x0 > gw - 2) { x0 = gw - 2; tx = 1 }
    colX0[x] = x0
    colTx[x] = tx
    colItx[x] = 1 - tx
  }
  const HB = PRESET_HIST_BINS
  const RMAX = PRESET_R_MAX
  const hist = new Uint32Array(HB)
  for (let y = 0; y < h; y++) {
    const sy = (y + 0.5) / DS - 0.5
    let y0 = Math.floor(sy)
    let ty = sy - y0
    if (y0 < 0) { y0 = 0; ty = 0 }
    if (y0 > gh - 2) { y0 = gh - 2; ty = 1 }
    const rowA = y0 * gw
    const rowB = (y0 + 1) * gw
    const ity = 1 - ty
    const base = y * w
    for (let x = 0; x < w; x++) {
      const x0 = colX0[x]
      const tx = colTx[x]
      const itx = colItx[x]
      const bgv = bg[rowA + x0] * itx * ity + bg[rowA + x0 + 1] * tx * ity +
        bg[rowB + x0] * itx * ty + bg[rowB + x0 + 1] * tx * ty
      const r = gray[base + x] / (bgv > 1 ? bgv : 1)
      gray[base + x] = r
      let b = (r * (HB / RMAX)) | 0
      if (b < 0) b = 0
      else if (b >= HB) b = HB - 1
      hist[b]++
    }
  }

  // ④ 每图自适应黑白场（⚠️ 这里没有任何固定灰阶常量，也不按图像类型分档）
  const binR = (b: number) => (b + 0.5) * RMAX / HB
  const b0 = Math.max(0, Math.floor(PRESET_PAPER_LO * HB / RMAX))
  const b1 = Math.min(HB - 1, Math.floor(PRESET_PAPER_HI * HB / RMAX))
  const sm = (b: number) => hist[b] + (hist[b - 1] || 0) * 0.5 + (hist[b + 1] || 0) * 0.5
  let modeB = b0
  let peak = -1
  for (let b = b0; b <= b1; b++) {
    const v = sm(b)
    if (v > peak) { peak = v; modeB = b }
  }
  const paperMode = binR(modeB)
  // 纸面峰左侧密度降到阈值处 = 白场；退化图（区间内无峰）兜底到纸面带下沿
  let white: number
  if (peak <= 0) {
    white = PRESET_PAPER_LO
  } else {
    let leftB = modeB
    while (leftB > b0 && sm(leftB) >= peak * PRESET_SHOULDER_FRAC) leftB--
    white = binR(leftB)
    if (white < PRESET_PAPER_LO) white = PRESET_PAPER_LO
  }
  const inkTarget = n * PRESET_INK_PCT
  let inkAcc = 0
  let inkB = 0
  for (let b = 0; b < HB; b++) {
    inkAcc += hist[b]
    if (inkAcc >= inkTarget) { inkB = b; break }
  }
  let inkLevel = binR(inkB)
  if (white - inkLevel < PRESET_MIN_SPAN) inkLevel = Math.max(0, white - PRESET_MIN_SPAN)
  let span = white - inkLevel
  if (!(span > 1e-6)) {
    inkLevel = Math.max(0, white - PRESET_MIN_SPAN)
    span = white - inkLevel > 1e-6 ? white - inkLevel : PRESET_MIN_SPAN
  }

  // ⑤ 色阶 LUT：2048 项只建一次（⛔ 热循环逐像素 Math.pow）
  let gamma = gammaPair[0] + gammaPair[1] * s + bias
  if (gamma < 0.2) gamma = 0.2
  const LUTN = PRESET_LUT_SIZE
  const lut = new Float32Array(LUTN + 1)
  for (let i = 0; i <= LUTN; i++) {
    const rv = (i / LUTN) * RMAX
    let t = (rv - inkLevel) / span
    if (t < 0) t = 0
    else if (t > 1) t = 1
    lut[i] = 255 * Math.pow(t, gamma)
  }
  const idxScale = LUTN / RMAX
  for (let i = 0; i < n; i++) {
    const f = gray[i] * idxScale
    let k = f | 0
    if (k < 0) k = 0
    let out: number
    if (k >= LUTN) {
      out = lut[LUTN]
    } else {
      const fr = f - k
      out = lut[k] * (1 - fr) + lut[k + 1] * fr
    }
    out = out < 0 ? 0 : out > 255 ? 255 : out
    const j = 4 * i
    d[j] = d[j + 1] = d[j + 2] = out
    d[j + 3] = 255
  }

  // ⑥ 仅 enhance：克制的 3x3 非锐化（D-231：降锐化去粘连，上限 0.45）
  let sharpen = 0
  if (preset === 'enhance') {
    sharpen = Math.min(PRESET_SHARPEN_MAX, PRESET_SHARPEN_BASE + s * PRESET_SHARPEN_SLOPE)
    sharpen3x3(d, w, h, sharpen)
  }

  return { paperMode, white, inkLevel, gamma, sharpen }
}
