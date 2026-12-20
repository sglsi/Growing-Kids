// ⚠️ 此文件由 scripts/sync-preset-pixels.mjs 从 server/src/shared/preset-pixels.ts 生成，请勿手改。
// 修改请改真源后执行 pnpm preset:sync；一致性由 pnpm preset:check 校验（上传门禁会跑）。
// ============================================================================
// 预设像素引擎（单一真源）
//
// 为什么要有这个文件（D-200 / P-077）：
//   2026-12-01 真机取证证实——同一档「增亮」，前端本地预览与后端成品是**两套算法**：
//     本地：去色 + 强白平衡 → 背景纯白（亮像素 90.96%，彩度 0）
//     后端：保色 → 保留纸张黄（亮 86.20%，彩度 16.8），暗像素反升到 3 倍
//   用户观感就是「点确定后图变成另一个效果、有文字的地方背景变黑」。
//   本文件是唯一实现：前端预览 import 生成副本，后端成品直接调用它。
//
// ⛔ 不要在前端另写一份：`src/lib/preset-pixels.ts` 由 `scripts/sync-preset-pixels.mjs`
//    从本文件生成，`npm run preset:check` 会校验两者零差异。
//
// 纯函数、零依赖、无 Node API —— 前端 Canvas 与后端 Node 都能跑。
// ============================================================================

/** 滑杆默认值（0~1，0.5 为基准） */
export const PRESET_SLIDER_DEFAULT = 0.5

/**
 * 🔴 D-255（2026-12-13）保守版：平坦暗区自适应强度参数（见 normalizeIllumination 的 adaptive）。
 *
 * 取值依据（D-232/D-234 参数网格 + 本次 5 页实图 8×8 极差）：
 *   · maxStrength 0.78 —— 卡在 0.8 以下（0.8 实测让 enhance 掉整段），仍在已验证 0.5~0.85 区间内
 *   · darkRatio  0.60 —— 该处背景不到全图中位数 60% 才算阴影，亮区一律不动（护浅色笔迹）
 *   · flatLimit  0.40 —— (dil-small)/small ≤ 0.4 才算平坦，暗区里的笔迹细结构不动
 *   · gainMax    2.6  —— 够 255/106≈2.41 用；不放到 3.5（会把真实暗背景整体洗白，D-48）
 * ⛔ 不许把 maxStrength 提到 0.8 以上；⛔ 不许给 enhance 档传本参数（D-234 已证饱和截断）。
 */
const ILLUM_ADAPTIVE: IllumAdaptiveOpts = {
  maxStrength: 0.78,
  darkRatio: 0.60,
  flatLimit: 0.40,
  gainMax: 2.6,
}

// 智能高清·基础画面模式：前端像素级滤镜（对标扫描王/夸克的即时预览）
// 这些运算在客户端 Canvas 完成，点击即出预览，不依赖后端推理与网络往返。
// 仅「高清扩展」(x2/x3/x4 超分) 才走后端模型。
// ─────────────────────────────────────────────────────────────────────────────

export function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v
}

/**
 * Gamma 提亮查表（性能优化，D-233）：把 `255 * (v/255)^gamma` 预计算成 LUT，
 * 热循环里用线性插值代替逐像素 `Math.pow`。
 *
 * 为什么值得做：真机 profiling（GK_PERF，2026-12-08）显示一次预览里
 * 134 万像素各调一次 `Math.pow` ⇒ JSC 上这是整条管线第二大开销（本地 V8 也占 47ms）。
 * gamma 只依赖 slider（一次预览固定），LUT 只建一次。
 *
 * 🔴 LUT 项数 = 2048（⛔ 别降到 256）：256 项插值在真实试卷图上误差最大 0.059，
 *    写回 uint8 有 22/40万 字节差 1（合成渐变图测不出，真实图才暴露）；
 *    1024 项已零差异，取 2048 留余量（maxAbs 0.0016）。建表仅 2049 次 pow，可忽略。
 *    精度由 M167 用真实图逐字节比对守；⛔ 不是近似效果，是等价实现。
 */
const GAMMA_LUT_SIZE = 2048

export function makeGammaLut(gamma: number): Float32Array {
  const lut = new Float32Array(GAMMA_LUT_SIZE + 1)
  for (let i = 0; i <= GAMMA_LUT_SIZE; i++) lut[i] = 255 * Math.pow(i / GAMMA_LUT_SIZE, gamma)
  return lut
}

/** 查表版 gamma 提亮，输入 v∈[0,255]，与 `255*pow(v/255,gamma)` 写回 uint8 后逐字节等价 */
export function gammaLutApply(lut: Float32Array, v: number): number {
  const p = v * (GAMMA_LUT_SIZE / 255)
  const k = p | 0
  // 🔴 边界：v=255 ⇒ p=2048 ⇒ k=2048，此时 f=0；必须直接返回 lut[2048]，
  //    ⛔ 不能算 lut[k+1]（越界 undefined × 0 = NaN，会污染整片纯白背景而合成图测不出）。
  if (k >= GAMMA_LUT_SIZE) return lut[GAMMA_LUT_SIZE]
  if (k <= 0) return lut[0]
  const f = p - k
  return lut[k] * (1 - f) + lut[k + 1] * f
}

// ─────────────────────────────────────────────────────────────────────────────
// 光照归一化（思傅 2026-10-22 引入，对标主流扫描App的「Magic Color」管线）
//
// 主流应用（扫描全能王 Magic Color / Adobe Scan 增强 / Microsoft Lens）与本地实现
// 的最大差距**不在二值化算法本身**，而在前置的光照归一化：
//
//   手机照片 I(x,y) = 纸面反射率 R(x,y) × 空间非均匀光照 L(x,y)（手影/灯影/渐变）
//   直接对 I 做阈值或对比处理，阴影区背景被一起压暗 ⇒ 文字与背景同时变灰
//   ⇒ 花斑、黑团、淡字丢失（此前 Sauvola 只能部分补救）。
//
// 业界标准做法（Retinex 分解）：
//   ① 估计背景面 I_bg：灰度**形态学膨胀**（核 > 笔画宽，把深色笔画「填掉」，只留纸面）
//      + **大半径平滑**（去掉残留笔画边缘与纸纹）⇒「如果没有墨迹，纸在这里该有多亮」
//   ② 归一化 I_norm = I × 255 / max(I_bg, ε)
//      阴影是**乘性**衰减（L_shadow = 0.25·L_ambient），该标量在分子分母中完全抵消
//      ⇒ 阴影区被拉回与亮区一致；三通道共用同一标量 ⇒ 彩色不偏色（色度不变性）
//   ③ 之后再做对比拉伸 / 自适应二值化，输入已是一片「光照均匀的白纸」。
//
// 实测参考参数（10万+文档图像口径）：膨胀核 11×11（7–21，必须 > 笔画宽）；
// 平滑核 31×31（21–51，取膨胀核 3~5 倍）。
//
// 性能：背景面是低频场，在 1/4 降采样网格上算再双线性插回，内存与耗时降 ~16×。
// ─────────────────────────────────────────────────────────────────────────────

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

/** 可分离盒式模糊（滑动求和），O(n)。用大盒式近似中值——背景面本就该平滑 */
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

/**
 * 🔴 D-255（2026-12-13）：平坦暗区自适应强度参数。**不传 = 与 D-234 逐像素一致**（向后兼容）。
 *
 * 为什么不是「提高全局 strength」：D-232/D-234 的参数网格证明 0.7/0.8 会让 enhance 掉整段、
 * 浅色铅笔笔迹被洗 —— 全局抬强度是把整页一起推入饱和截断区。自适应只抬「阴影处」。
 */
export interface IllumAdaptiveOpts {
  /** 平坦暗区的强度上限（0~1）。上界取 0.78：D-234 实测 0.8 稳定掉整段 */
  maxStrength: number
  /** 触发暗度：该处背景 / 全图背景中位数 ≤ 此值才算阴影（拦亮区 ⇒ 护浅色笔迹） */
  darkRatio: number
  /** 触发平坦度：(dil - small) / small ≤ 此值才算平坦（拦暗区里的笔迹细结构） */
  flatLimit: number
  /** 自适应开启时的增益上限；未开启沿用历史的 2.0（D-48 破坏性参数收敛） */
  gainMax: number
}

/**
 * 光照归一化主入口：估计纸面背景并按除法拉平光照（去阴影 / 光照不均）。
 * @param strength 0=不处理，1=完全归一化；中间值按比例混合，避免过度抹掉纸纹与淡印
 * @param adaptive 可选：平坦暗区自适应抬强度（D-255）。不传则行为与 D-234 完全相同
 */
export function normalizeIllumination(
  d: Uint8ClampedArray,
  w: number,
  h: number,
  strength = 1,
  adaptive?: IllumAdaptiveOpts,
) {
  if (strength <= 0 || w < 32 || h < 32) return
  const DS = 4
  const gw = Math.max(6, Math.ceil(w / DS))
  const gh = Math.max(6, Math.ceil(h / DS))
  const odd = (v: number) => (v % 2 === 0 ? v + 1 : v)
  // 核随降采样后的短边自适应：膨胀核必须 > 笔画宽（1/4 尺度上笔画约 1~2px）
  const shortS = Math.min(gw, gh)
  const kDil = odd(Math.max(5, Math.min(15, Math.round(shortS / 30))))
  const kBlur = odd(Math.max(15, Math.min(41, Math.round(shortS / 8))))

  // ① 降采样灰度（盒式平均，天然抗噪）
  const small = new Float32Array(gw * gh)
  for (let y = 0; y < gh; y++) {
    const y0 = y * DS
    const y1 = Math.min(h, y0 + DS)
    for (let x = 0; x < gw; x++) {
      const x0 = x * DS
      const x1 = Math.min(w, x0 + DS)
      let s = 0, c = 0
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * w
        for (let xx = x0; xx < x1; xx++) {
          const i = row + xx
          s += 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
          c++
        }
      }
      small[y * gw + x] = c ? s / c : 0
    }
  }
  // ② 背景面：膨胀抹笔画 → 大半径平滑
  const t1 = new Float32Array(gw * gh)
  const dil = new Float32Array(gw * gh)
  const bg = new Float32Array(gw * gh)
  maxFilter(small, gw, gh, kDil, t1, dil)
  boxBlur(dil, gw, gh, kBlur, t1, bg)

  // ③ 可选：平坦暗区自适应强度图（D-255）──────────────────────────────────
  //    只在「该处背景明显低于全图背景中位数」且「该处平坦、无细结构」的格上，
  //    把强度从 strength 抬到 adaptive.maxStrength。两个闸门缺一不可：
  //      · darkRatio 拦亮区 —— 浅色铅笔/极浅印刷多在亮区，纹丝不动（D-234 已证 0.8 吃平它们）
  //      · flatLimit 拦暗区笔迹 —— 阴影成片平坦（dil≈small）；笔迹使 dil 明显高于 small
  //    强度图必须再平滑一遍：格子间硬跳变会自己造出新的块状边界，等于换个位置复发。
  let sMap: Float32Array | null = null
  if (adaptive) {
    const gn = gw * gh
    // 全图背景中位数（直方图取半，O(256)，不排序 12 万个数）
    const hist = new Uint32Array(256)
    for (let i = 0; i < gn; i++) {
      const v = bg[i] | 0
      hist[v < 0 ? 0 : v > 255 ? 255 : v]++
    }
    let medBg = 1
    let acc = 0
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc * 2 >= gn) { medBg = v; break } }
    if (medBg < 1) medBg = 1
    const raw = new Float32Array(gn)
    for (let i = 0; i < gn; i++) {
      const ratio = bg[i] / medBg
      const flat = (dil[i] - small[i]) / (small[i] + 1)
      raw[i] = ratio <= adaptive.darkRatio && flat <= adaptive.flatLimit
        ? adaptive.maxStrength
        : strength
    }
    sMap = new Float32Array(gn)
    boxBlur(raw, gw, gh, kDil, t1, sMap)
  }

  // ④ 双线性插回全图，逐像素乘增益（三通道同一标量 ⇒ 不偏色）
  // 🔴 D-233 性能优化（等价实现，非近似）：列坐标只依赖 x（w 固定），原本在内层循环
  //    每像素重算 `sx/x0/tx` 含 Math.floor + 除法 —— w×h 次。改为循环外预计算 w 项 LUT；
  //    行坐标 y0/ty 本来就每行算一次，保持原位。clamp 内联避免上千万次函数调用
  //    （JSC 无 JIT 时函数调用开销被放大，是 GK_PERF 21~28s 的主因之一）。
  // D-255：自适应开启时放宽到 adaptive.gainMax（2.6）—— 第 1 页暗角 bgv≈106 需要 2.41 倍，
  // 历史 2.0 的夹子把它削成 2.0，再乘 strength 后永远够不到文档曲线的 214 压白线。
  // ⛔ 不许无上限放开：bgv 很低的真实暗背景会被整体洗白（原 3.5 就是这么收回 2.0 的，D-48）。
  const GAIN_MAX = adaptive ? adaptive.gainMax : 2.0
  const GAIN_MIN = 0.5
  const colX0 = new Int32Array(w)
  const colTx = new Float32Array(w)
  const colItx = new Float32Array(w) // 1 - tx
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
  for (let y = 0; y < h; y++) {
    const sy = (y + 0.5) / DS - 0.5
    let y0 = Math.floor(sy)
    let ty = sy - y0
    if (y0 < 0) { y0 = 0; ty = 0 }
    if (y0 > gh - 2) { y0 = gh - 2; ty = 1 }
    const rowA = y0 * gw
    const rowB = (y0 + 1) * gw
    const ity = 1 - ty
    const rowBase = y * w
    for (let x = 0; x < w; x++) {
      const x0 = colX0[x]
      const tx = colTx[x]
      const itx = colItx[x]
      const b00 = bg[rowA + x0]
      const b01 = bg[rowA + x0 + 1]
      const b10 = bg[rowB + x0]
      const b11 = bg[rowB + x0 + 1]
      const bgv = b00 * itx * ity + b01 * tx * ity + b10 * itx * ty + b11 * tx * ty
      let a = 255 / (bgv > 1 ? bgv : 1)
      if (a > GAIN_MAX) a = GAIN_MAX
      else if (a < GAIN_MIN) a = GAIN_MIN
      // D-255：强度按格双线性插值（已平滑）⇒ 过渡是渐变而非硬边；
      // 未开自适应时 ls 恒等于 strength，逐像素与 D-234 完全一致。
      let ls = strength
      if (sMap) {
        const s00 = sMap[rowA + x0]
        const s01 = sMap[rowA + x0 + 1]
        const s10 = sMap[rowB + x0]
        const s11 = sMap[rowB + x0 + 1]
        ls = s00 * itx * ity + s01 * tx * ity + s10 * itx * ty + s11 * tx * ty
      }
      const gain = 1 + (a - 1) * ls
      const j = 4 * (rowBase + x)
      let v = d[j] * gain
      d[j] = v < 0 ? 0 : v > 255 ? 255 : v
      v = d[j + 1] * gain
      d[j + 1] = v < 0 ? 0 : v > 255 ? 255 : v
      v = d[j + 2] * gain
      d[j + 2] = v < 0 ? 0 : v > 255 ? 255 : v
      d[j + 3] = 255
    }
  }
}

/**
 * 百分位对比拉伸：用 low%~high% 分位（而非 min/max，抗极值）把有效灰度区间拉到 0..255。
 * 动态范围本来就不宽（hi-lo<16）时不动，避免放大噪点。
 */
export function stretchPercentileGray(gray: Float32Array | Float64Array, n: number, lowPct = 0.02, highPct = 0.98) {
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) {
    const v = gray[i] | 0
    hist[v < 0 ? 0 : v > 255 ? 255 : v]++
  }
  let lo = 0, hi = 255, acc = 0
  const loTarget = n * lowPct
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= loTarget) { lo = v; break } }
  acc = 0
  const hiTarget = n * (1 - highPct)
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= hiTarget) { hi = v; break } }
  if (hi - lo < 16) return
  const scale = 255 / (hi - lo)
  for (let i = 0; i < n; i++) gray[i] = (gray[i] - lo) * scale
}

/**
 * 文档曲线（对标保色分段 S 曲线）：
 *   v ≥ thetaHigh → 255（背景白化：纸纹 / 背面透印字压白）
 *   v <  thetaLow  → v·gammaDark（墨迹加深，压暗铅笔/圆珠笔）
 *   中间调线性拉伸到 [betaFloor, 255]，斜率 >1 扩展对比
 */
export function applyDocumentCurve(gray: Float32Array, n: number, thetaHigh = 214, thetaLow = 40, gammaDark = 0.78, betaFloor = 30) {
  const slope = (255 - betaFloor) / (thetaHigh - thetaLow)
  for (let i = 0; i < n; i++) {
    const v = gray[i]
    gray[i] = v >= thetaHigh ? 255 : v < thetaLow ? v * gammaDark : betaFloor + (v - thetaLow) * slope
  }
}

/** 把灰度数组写回 RGBA（三通道同值） */
export function writeGrayToRgba(d: Uint8ClampedArray, gray: Float32Array, n: number) {
  for (let i = 0; i < n; i++) {
    const g = gray[i]
    // D-233：clamp 内联（省 n 次函数调用）
    const v = g < 0 ? 0 : g > 255 ? 255 : g
    d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = v
    d[4 * i + 3] = 255
  }
}

/** 从 RGBA 取灰度 */
export function readGray(d: Uint8ClampedArray, n: number): Float32Array {
  const g = new Float32Array(n)
  for (let i = 0; i < n; i++) g[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
  return g
}

// ─────────────────────────────────────────────────────────────────────────────
// 🔴 D-265（2026-12-16）：brighten 档改为「背景反射率归一化 + 轻度墨迹加深」
//
// 为什么换（对标「三中 九上 数学 月考 202612 答案」前 5 页 = 其他软件的处理效果）：
//   对方背景近乎无杂（背景带 <250 占 1.20–2.54%）；旧 brighten 链
//   （normalizeIllumination 0.65 + 自适应 → gamma → 文档曲线 214/90/0.55 → 对比）
//   浅灰阴影/背透处仍留灰块（背景带 <250 占 1.75–5.00%）。根因是**固定白点 214 与
//   局部纸面是两套坐标**：局部纸面低于 214 的像素永远压不白；只靠抬归一化强度
//   会撞增益上限（D-255 已证）且全局抬会洗掉浅字（D-234 已证）。
//
// 新链把整条增亮放进**反射率空间**（替代旧链，不是在旧链后再叠一步）：
//   ① 1/4 降采样灰度 → maxFilter 抹墨 → boxBlur 抹纸纹 ⇒ 局部纸面 bg(x)
//      （核公式与 normalizeIllumination 同一套：kDil≈short/30、kBlur≈short/8）
//   ② 反射率 r = g / bg(x)；白点 t=0.86 ⇒「每处纸面的 0.86 倍局部白」自动成为白场
//   ③ x = clip(r/t, 0, 1) → u=255x → 一次 gamma LUT（净指数 0.85×(1+1.5·slider)，
//      s=0.5 ⇒ 1.4875 = 0.85 基曲线 + 墨迹加深 out=255·(out/255)^(1+k), k=0.75）
//   ④ 对比 (v-128)·(1+0.30·s)+128（s=0.5 ⇒ 1.15）→ 写回灰阶
//
// 实测（5 页源图，本实现真跑 s=0.5）：背景带 <250 0.00–0.01%（目标 1.20–2.54%）；
//   墨迹 ≤80 1.43–3.13%（旧增亮 1.88–3.47%）；OCR 快速引擎本实现真跑 1822 字符 /
//   51(满分54) 锚点（旧增亮 1792 / 51；漏的 p5 页脚与 p4「OA2x49米」含目标在内的
//   各组都漏/同错 O↔0）。
// ⛔ 不许退回固定 thetaHigh=214 的硬压白（阴影/背透压不净）
// ⛔ 不许用硬阈值白化（把连续阴影切成白块+黑块：2026-12-16 上午实验教训）
// ⛔ 不许把本链套到 gray/enhance/bw（三档原链 D-232/234/255/258 未动）
// ⛔ 不许逐像素 Math.pow（D-233/M167：必须走 2048 项 gamma LUT）
// ─────────────────────────────────────────────────────────────────────────────

/** D-265 反射率空间白点：r = gray/bg ≥ 0.86 ⇒ 视为纸面压白（5 页实测最优） */
export const REFLECT_WHITE_POINT = 0.86
/** D-265 反射率空间基础 gamma（0.85 与实测原型一致） */
export const REFLECT_BASE_GAMMA = 0.85
/** D-265 墨迹加深滑杆满档系数：k = slider×1.5（s=0.5 ⇒ 0.75） */
export const REFLECT_INK_DEEPEN_SLOPE = 1.5
/** D-265 对比滑杆满档系数：contrast = 1 + slider×0.30（s=0.5 ⇒ 1.15） */
export const REFLECT_CONTRAST_SLOPE = 0.30

// ─────────────────────────────────────────────────────────────────────────────
// 🔴 D-267（2026-12-17）：低对比度照片的「发灰/洗白」自适应加成（brighten/enhance/bw）
//
// 触发（思傅真机 2026-12-17）：新加入物理实验题（661×711、米黄纸、上下都偏灰、原图
//   p5=106/p95=180、p95-p5=74）—— 增亮/黑白把字洗细变淡（增亮 p1 96 / ≤80 0.65%，
//   黑白 p1 49 / ≤80 1.67%，而灰度 p1 0 / ≤80 7.00% 觉得可以）；增强并锐化上半部可，
//   下半部发虚（底区 p1 60 / ≤80 1.63%，上区 p1 4 / ≤80 3.76%，原图底色暗 140 vs 167）。
//   这是 D-265 在 5 页高对比扫描上的参数被拉到低对比平拍照片时的结构性偏淡：
//   gamma/文档曲线按高对比纸面标定，低对比照片的墨迹反射率高（字芯灰 118-151），
//   增亮/黑白/增强的中间调落点就停在浅灰。
//
// 处置（只改低对比输入，常规高对比图逐字节不变）：
//   · 门控 lowContrastFactor(d,n) 在光照归一化**之前**取原图灰度直方图：
//       spread = p95 - p5 < 100 且 ≥250 白像素 < 50% ⇒ 低对比照片；
//       白底率 ≥50% 的一律不触发（已处理成品/白底文档/目标页，防重复叠加越洗越黑）。
//     p669：spread 74、白底 0% ⇒ f=1；p7ed/math5 5页 spread 143-167 ⇒ f=0（零改动）。
//   · factor = clamp((100 - spread) / 25, 0, 1)，再乘 `min(1, slider×2)`（s=0 不加成，
//     s≥0.5 满额；不改变滑杆最小档「几乎不动」的语义）。
//   · brighten：gamma 净指数 ×(1 + 0.48·lowMix)（s=0.5：1.4875 → 2.2015）；
//     bw：gamma +0.10、thetaLow +15、contrast +0.03（s=0.5：0.85→0.95 / 105→120 / 1.12→1.15）；
//     enhance：contrast +0.15、sharpen +0.04（s=0.5：1.10→1.25 / 0.22→0.26）。
//   实测 p669：增亮 p1 96→55、≤80 0.65→1.83%，背景带 0.15→0.04%；
//     黑白 p1 49→28、≤80 1.67→3.90%，背景带 0.09→0.01%；
//     增强 p1 32→10、≤80 2.53→3.00%，背景带 7.47→0.06%（顺手清掉灰斑）；
//     灰度未动（p1 0 / ≤80 7.00%）。
//   常规图（math5 5 页 / p7ed）lowMix=0 ⇒ 三档输出与 D-265 版逐字节一致。
// ⛔ 不许把本加成写成无条件全局抬黑（会改 D-265 5 页基准的黑度/OCR 口径）
// ⛔ 不许对白底成品重复叠加（白底率 ≥50% 闸门必须保留）
// ⛔ 不许改 gray 档（思傅 2026-12-17：灰度感觉可以）
// ─────────────────────────────────────────────────────────────────────────────

/** D-267 低对比度门控：原图 p95-p5 低于此值才算低对比照片 */
export const LOW_CONTRAST_SPREAD = 100
/** D-267 低对比度门控：spread 再低多少达到满额（74 ⇒ 1.04 → 夹 1） */
export const LOW_CONTRAST_RANGE = 25
/** D-267 低对比度门控：≥250 像素占比达到此值视为白底/已处理，不触发 */
export const LOW_CONTRAST_WHITE_MAX = 0.5
/** D-267 brighten 低对比加成：gamma 净指数乘以 1 + 0.48·lowMix（s=0.5 ⇒ 1.4875→2.2015） */
export const REFLECT_LOW_CONTRAST_GAMMA_BOOST = 0.48
/** D-267 bw 低对比加成：gamma +0.10（s=0.5 0.85→0.95） */
export const BW_LOW_CONTRAST_GAMMA_LIFT = 0.10
/** D-267 bw 低对比加成：thetaLow +15（s=0.5 105→120） */
export const BW_LOW_CONTRAST_THETA_LOW_LIFT = 15
/** D-267 bw 低对比加成：contrast +0.03（s=0.5 1.12→1.15） */
export const BW_LOW_CONTRAST_CONTRAST_LIFT = 0.03
/** D-267 enhance 低对比加成：对比 +0.15（s=0.5 1.10→1.25） */
export const ENHANCE_LOW_CONTRAST_CONTRAST_LIFT = 0.15
/** D-267 enhance 低对比加成：锐化 +0.04（s=0.5 0.22→0.26） */
export const ENHANCE_LOW_CONTRAST_SHARPEN_LIFT = 0.04

/**
 * D-267 低对比度系数 f∈[0,1]：在光照归一化**之前**对原图调用（归一化会改变直方图）。
 * 抽样上限 131072 点（大图 stride 扫，直方图 256 桶 + 两端 5% 分位），纯函数无分配大数组。
 */
export function lowContrastFactor(d: Uint8ClampedArray, n: number): number {
  if (n < 64) return 0
  const hist = new Uint32Array(256)
  const step = Math.max(1, Math.ceil(n / 131072))
  let cnt = 0
  for (let i = 0; i < n; i += step) {
    const j = 4 * i
    const g = (0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) | 0
    hist[g < 0 ? 0 : g > 255 ? 255 : g]++
    cnt++
  }
  let white = 0
  for (let v = 250; v < 256; v++) white += hist[v]
  if (white >= cnt * LOW_CONTRAST_WHITE_MAX) return 0
  const t = cnt * 0.05
  let lo = 0
  let hi = 255
  let acc = 0
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= t) { lo = v; break } }
  acc = 0
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= t) { hi = v; break } }
  const spread = hi - lo
  if (spread >= LOW_CONTRAST_SPREAD) return 0
  const f = (LOW_CONTRAST_SPREAD - spread) / LOW_CONTRAST_RANGE
  return f > 1 ? 1 : f < 0 ? 0 : f
}

// ─────────────────────────────────────────────────────────────────────────────
// 🔴 D-286（2026-12-19）低对比照片专用「自适应文档色阶」；🔴 D-287（2026-12-20）修白场/OCR：
//
// 触发（思傅 12-19 实测 828×1171 低对比手机样张：原图 p5=156 / p95=209、spread=53、无白底）：
//   旧链（固定文档曲线 222 + D-267 加成）把浅墨洗淡，整行题号被洗掉（第 5、6 题合并）。
// D-286 初版：lo=p1 / hi=p75 做线性定标 + γ ⇒ PP-StructureV3 召回恢复（7 项/5 框），
//   但 12-20 思傅真机复测发现两处缺陷：
//     ① **纸面发脏**：hi=p75 意味着只有 25% 像素能到 255，约 75% 纸面落在 200–254 灰带
//        （本样张实测 ≥250 仅 45.0%，200–249 占 48.9%）⇒ 全页灰云/像揉皱的纸；
//     ② **增亮漏顶题**：降采样 display.webp 上顶题浅墨 OCR 崩坏（无中文 ⇒ 卷首兜底框不成立），
//        自动分题页面只显示 4 框、最上面第 1 题无框。
// D-287 处置（仅 lowF>0 且 preset ≠ gray 的支路）：
//   ① 低对比三档归一化强度用 0.78（D-255 允许上界；仅 lowF>0 且非 gray，gray 与高对比原链
//      仍 0.65 一字不动 —— D-234/D-258 依据不变）
//   ② 白场改取「纸面直方图众数（中位 ±25 内峰值）− 9」而非 p75；黑场仍取 lo=p1；
//      归一化后纸面主峰 ~235–236 ⇒ 白场 ~226–227，≥220 的纸面全部压纯白；
//   ③ t=clamp((g-lo)/(white-lo),0,1)，out=255·t^γ（2048 项 LUT + gammaLutApply）：
//      增亮 0.75+1.0s、增强 1.1+1.0s、黑白 1.4+1.4s（s=0.5 ⇒ 1.25 / 1.6 / 2.1）；
//   ④ 低对比支路不做锐化（实测锐化放大纸纹/白晕）；⑤ 兜底跨度 16 防全图同色除零。
// ⛔ 不用于 gray（思傅 12-17：灰度感觉可以；零改动）；⛔ 高对比图（lowF=0）仍走原链（逐字节不变）
// 实测（同一 828×1171 低对比样张，original q80 → display q80 双重入库编码后生产 PPSV3 + 框解析）：
//   D-286：增亮 7 项但顶题 OCR 崩坏 ⇒ 只 4 框（顶题无框）；enhance 5 框但 ≥250 仅 36.1%；
//   D-287：增亮 7 项 582 字 5 框（顶题恢复）/ 增强 7 项 558 字 5 框 / 黑白 7 项 554 字 5 框；
//     三档 ≥250 约 91.6–91.9%、200–249 仅 2.1–2.5%（D-286 为 45.0% / 48.9%）。
// 正常高对比样张（1050×1409）lowF=0，各档仍 4 题不变（零回归）。
// ─────────────────────────────────────────────────────────────────────────────

/** D-286/D-287 自适应色阶：墨迹参考分位（p1 ⇒ 黑场） */
export const LOW_DOC_LO_PCT = 0.01
/** D-287 白场：纸面直方图众数减去该余量（归一化后纸面主峰之下的肩部压白） */
export const LOW_DOC_WHITE_MARGIN = 9
/** D-287 纸面众数搜索半径（围绕 p50 ± 该值） */
export const LOW_DOC_MODE_RADIUS = 25
/** D-286 锚点最小跨度（防全图同色时除零） */
export const LOW_DOC_MIN_SPAN = 16
/** D-287 低对比支路归一化强度（仅在 lowF>0 且非 gray；D-255 上界 0.78） */
export const LOW_DOC_ILLUM_STRENGTH = 0.78
/** D-287 增亮档 gamma：0.75 + 1.0·s（s=0.5 ⇒ 1.25） */
export const LOW_DOC_BRIGHTEN_GAMMA_BASE = 0.75
export const LOW_DOC_BRIGHTEN_GAMMA_SLOPE = 1.0
/** D-286 增强档 gamma：1.1 + 1.0·s（s=0.5 ⇒ 1.6） */
export const LOW_DOC_ENHANCE_GAMMA_BASE = 1.1
export const LOW_DOC_ENHANCE_GAMMA_SLOPE = 1.0
/** D-286 黑白档 gamma：1.4 + 1.4·s（s=0.5 ⇒ 2.1） */
export const LOW_DOC_BW_GAMMA_BASE = 1.4
export const LOW_DOC_BW_GAMMA_SLOPE = 1.4

/**
 * D-286/D-287 低对比图自适应文档色阶：黑场 lo=p1，白场=纸面众数−9（D-287），
 * 输出 255·clamp((g-lo)/(white-lo))^γ 的灰阶。只由 applyPresetPixels 的 lowF>0 分支调用。
 */
export function applyLowContrastDocTone(
  d: Uint8ClampedArray,
  n: number,
  w: number,
  h: number,
  preset: string,
  slider: number = PRESET_SLIDER_DEFAULT,
) {
  void w
  void h
  const g = readGray(d, n)
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) {
    const v = Math.round(g[i])
    hist[v < 0 ? 0 : v > 255 ? 255 : v]++
  }
  const at = (p: number): number => {
    const target = n * p
    let acc = 0
    for (let v = 0; v < 256; v++) {
      acc += hist[v]
      if (acc >= target) return v
    }
    return 255
  }
  const lo = at(LOW_DOC_LO_PCT)
  // D-287：白场取纸面直方图众数（中位 ±25 内峰值）− 9 ⇒ 纸面整体压纯白，消掉灰云/揉皱纹理
  const p50 = at(0.5)
  let mode = p50
  let best = 0
  const m0 = Math.max(0, p50 - LOW_DOC_MODE_RADIUS)
  const m1 = Math.min(255, p50 + LOW_DOC_MODE_RADIUS)
  for (let v = m0; v <= m1; v++) {
    if (hist[v] > best) {
      best = hist[v]
      mode = v
    }
  }
  let white = mode - LOW_DOC_WHITE_MARGIN
  if (white > 255) white = 255
  if (white - lo < LOW_DOC_MIN_SPAN) white = lo + LOW_DOC_MIN_SPAN
  if (white > 255) white = 255
  const gamma = preset === 'enhance'
    ? LOW_DOC_ENHANCE_GAMMA_BASE + slider * LOW_DOC_ENHANCE_GAMMA_SLOPE
    : preset === 'bw'
      ? LOW_DOC_BW_GAMMA_BASE + slider * LOW_DOC_BW_GAMMA_SLOPE
      : LOW_DOC_BRIGHTEN_GAMMA_BASE + slider * LOW_DOC_BRIGHTEN_GAMMA_SLOPE
  const lut = new Float32Array(GAMMA_LUT_SIZE + 1)
  for (let i = 0; i <= GAMMA_LUT_SIZE; i++) {
    const t = i / GAMMA_LUT_SIZE
    lut[i] = 255 * Math.pow(t, gamma)
  }
  const span = white - lo > 0 ? white - lo : 1
  for (let i = 0; i < n; i++) {
    let t = (g[i] - lo) / span
    if (t < 0) t = 0
    else if (t > 1) t = 1
    g[i] = gammaLutApply(lut, t * 255)
  }
  writeGrayToRgba(d, g, n)
}

/**
 * D-265 增亮档唯一实现：反射率归一化 + 轻度墨迹加深（纯函数、零依赖）。
 * 只由 `applyPresetPixels` 的 brighten 分支调用；其余三档不经过本函数。
 */
export function applyReflectanceBrighten(
  d: Uint8ClampedArray,
  n: number,
  w: number,
  h: number,
  slider: number = PRESET_SLIDER_DEFAULT,
  lowMix: number = 0,
) {
  const DS = 4
  const gw = Math.max(6, Math.ceil(w / DS))
  const gh = Math.max(6, Math.ceil(h / DS))
  const odd = (v: number) => (v % 2 === 0 ? v + 1 : v)
  const shortS = Math.min(gw, gh)
  // 与 normalizeIllumination 同一套核公式：膨胀核须 > 笔画宽；平滑核 ~短边 1/8
  const kDil = odd(Math.max(5, Math.min(15, Math.round(shortS / 30))))
  const kBlur = odd(Math.max(15, Math.min(41, Math.round(shortS / 8))))

  // ① 1/4 降采样灰度（盒式平均天然抗噪）
  const small = new Float32Array(gw * gh)
  for (let y = 0; y < gh; y++) {
    const y0 = y * DS
    const y1 = Math.min(h, y0 + DS)
    for (let x = 0; x < gw; x++) {
      const x0 = x * DS
      const x1 = Math.min(w, x0 + DS)
      let s = 0, c = 0
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * w
        for (let xx = x0; xx < x1; xx++) {
          const i = row + xx
          s += 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
          c++
        }
      }
      small[y * gw + x] = c ? s / c : 0
    }
  }
  // ② 局部纸面场：maxFilter 把深色笔画「填掉」只留纸面 → boxBlur 抹纸纹
  const t1 = new Float32Array(gw * gh)
  const dil = new Float32Array(gw * gh)
  const bg = new Float32Array(gw * gh)
  maxFilter(small, gw, gh, kDil, t1, dil)
  boxBlur(dil, gw, gh, kBlur, t1, bg)

  // ③ 参数（s=0.5 为实测最优点：净 gamma = 0.85×1.75 = 1.4875、对比 1.15）
  const inkK = slider * REFLECT_INK_DEEPEN_SLOPE
  // 🔴 D-267：低对比照片（f>0）按 lowMix 抬净 gamma，防灰字被洗淡；lowMix=0 逐字节不变
  const gamma = REFLECT_BASE_GAMMA * (1 + inkK) * (1 + REFLECT_LOW_CONTRAST_GAMMA_BOOST * lowMix)
  const gammaLut = makeGammaLut(gamma)
  const contrast = 1 + slider * REFLECT_CONTRAST_SLOPE

  // ④ 逐像素：双线性取 bgv → r/bg/t → clip 到 [0,255] → gamma LUT → 对比 → 灰阶写回
  const g = readGray(d, n)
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
  for (let y = 0; y < h; y++) {
    const sy = (y + 0.5) / DS - 0.5
    let y0 = Math.floor(sy)
    let ty = sy - y0
    if (y0 < 0) { y0 = 0; ty = 0 }
    if (y0 > gh - 2) { y0 = gh - 2; ty = 1 }
    const rowA = y0 * gw
    const rowB = (y0 + 1) * gw
    const ity = 1 - ty
    const rowBase = y * w
    for (let x = 0; x < w; x++) {
      const x0 = colX0[x]
      const tx = colTx[x]
      const itx = colItx[x]
      const bgv = bg[rowA + x0] * itx * ity + bg[rowA + x0 + 1] * tx * ity +
        bg[rowB + x0] * itx * ty + bg[rowB + x0 + 1] * tx * ty
      const i = rowBase + x
      let u = (255 * g[i]) / ((bgv > 1 ? bgv : 1) * REFLECT_WHITE_POINT)
      if (u > 255) u = 255
      else if (u < 0) u = 0
      let v = gammaLutApply(gammaLut, u)
      v = (v - 128) * contrast + 128
      // D-233：clamp 内联（热循环不开函数调用）
      g[i] = v < 0 ? 0 : v > 255 ? 255 : v
    }
  }
  writeGrayToRgba(d, g, n)
}

/**
 * 基础模式像素处理：
 *  - original：原样直出
 *  - gray：灰度（保留层次）
 *  - brighten：反射率归一化 + 轻度墨迹加深（D-265；见 applyReflectanceBrighten）
 *  - enhance：增强并锐化（提对比 + 3x3 非锐化，让印刷体更清晰）
 *  - bw：白底黑字二值化（Sauvola 局部自适应阈值 + 中值去斑 + 自动反相纠正，
 *    确保背景白、文字黑、干净清晰；对阴影/噪点照片鲁棒，实测见 binarizeWhiteBgBlackInk 注释）
 *
 * ⚠️ gray / enhance / bw 三档共用前置 `normalizeIllumination`（去阴影/光照不均）——
 *    2026-10-22 对标主流扫描App补上的关键一环。此前各模式直接吃原始照片，
 *    一遇手影/灯影就被带崩；现在输入已是一片「光照均匀的白纸」。
 *    🔴 D-265（2026-12-16）起 brighten 改走自己的反射率链（白点随局部纸面走），
 *    不再吃本前置；⛔ 别把 brighten 塞回这段共用前置。
 */
export function applyPresetPixels(
  d: Uint8ClampedArray,
  n: number,
  w: number,
  h: number,
  preset: string,
  strength: 'weak' | 'medium' | 'strong',
  slider: number = PRESET_SLIDER_DEFAULT,
) {
  if (preset === 'original') return

  // 🔴 D-267（2026-12-17）：低对比度门控（在 normalizeIllumination 改直方图之前取原图）。
  //   spread=p95-p5<100 且白底率<50% ⇒ f∈(0,1]；乘 min(1, slider*2) 做滑杆联动。
  //   常规白底/高对比图 f=0 ⇒ 下方三档加成为 0，输出与 D-265 逐字节一致。
  //   gray 档不参与（思傅 2026-12-17：灰度感觉可以）。
  const lowF = lowContrastFactor(d, n)
  const lowMix = lowF * Math.min(1, slider * 2)

  // 🔴 D-265（2026-12-16）：brighten 改走「反射率归一化 + 墨迹加深」独立链
  //    （见 applyReflectanceBrighten）。旧链的 normalizeIllumination + 文档曲线 214
  //    保留给下方 gray/enhance/bw 三档，一字未动。⛔ 别把 brighten 塞回旧链。
  // 🔴 D-286（2026-12-19）：低对比图（lowF>0）三档改走自适应文档色阶（取代 D-267 加性加成）
  if (preset === 'brighten') {
    if (lowF > 0) {
      normalizeIllumination(d, w, h, LOW_DOC_ILLUM_STRENGTH, ILLUM_ADAPTIVE)
      applyLowContrastDocTone(d, n, w, h, 'brighten', slider)
      return
    }
    applyReflectanceBrighten(d, n, w, h, slider, lowMix)
    return
  }

  // ── 共用前置：光照归一化（去阴影/光照不均）──────────────────────────────
  // 历史上长期用 0.5（原固定 0.9 会洗掉浅色笔迹，D-200 教训）。
  // 🔴 D-232（2026-12-08）：brighten 先单独抬到 0.65 —— 该档文档曲线 thetaHigh=214
  //    只把 ≥214 的背景压白，归一化不足时中下部大片落在 184~213 灰区 ⇒ 块状阴影。
  //    参数网格：0.5 → gridmin 185 / spread 70；0.65 → 202 / 53，数学图仍 26/26、CER 0.027。
  //    ⛔ 别用「降 thetaHigh 到 190」修阴影：数学图掉到 24/26（硬切伤浅色笔迹）。
  // 🔴 D-234（2026-12-08）：三档统一 0.65（思傅拍板）—— 灰度/黑白/增强同样残留块状阴影。
  //    实测样本：重阴影真实拍照 exam 1200×1600、d202 1164×1270；
  //    指标＝8×8 格「背景 top30% 均值」的最小格与格间差（排除四周 6% 黑边；
  //    口径与数据见台账 D-234 与 docs/reports/试卷图片黑块-三档统一归一化0.65-实测-20261208.md）：
  //      gray    0.5 → min218/sp38  ⇒ 0.65 → min251/sp4
  //      bw      0.5 → min249/sp6   ⇒ 0.65 → 255/sp0
  //      enhance 0.5 → min194/sp61  ⇒ 0.65 → 222/sp33（受「无文档曲线」结构限制，见 D-234）
  //    OCR 零劣化：数学 26 锚点 gray/enhance 均 26/26、bw 25/26（漏「花卉」为既有基线）；
  //    重阴影真实图三档字符数 614→619 / 607→609 / 609→612（铅笔笔迹未洗掉）。
  // ⛔ enhance 单独抬到 0.8/0.85 会被饱和吃掉极浅印刷行：实测 0.8 稳定漏
  //    「面积/1600/1200」整段（23/26，3 次重复一致）⇒ 不许为「更白」单独再抬 enhance。
  // 🔴 D-287：低对比图（lowF>0）的非 gray 档改用 0.78（D-255 允许上界，纸面更干净）；
  //   gray 与高对比图（lowF=0）仍严格 0.65，D-234/D-258 的参数依据一字不动。
  const illumStrength = preset !== 'gray' && lowF > 0 ? LOW_DOC_ILLUM_STRENGTH : 0.65
  // 🔴 D-255（2026-12-13）保守版：平坦暗区自适应抬强度，上界 0.78。
  //    brighten/gray/bw 有压白曲线兜底（214 / 205 / 二值），才允许局部抬。
  // 🔴 D-258（2026-12-14）：enhance 也参与自适应 —— D-255 当时的排除理由
  //    「该档无压白曲线，抬强度必饱和截断」已被 D-258 一并解除：
  //    该档同时补上了文档曲线(222/60/0.75)，高亮有 222 以上硬压白的兜底，
  //    ⛔ 只打开自适应(不补曲线)不行：实测第 2 页右下阴影区 p5 仍是 0（纯黑），
  //    召回只从 78.6% 到 85.7%，且黑点更硬。两者必须成对。
  // ⛔ D-234 的「0.8 漏整段」仍成立：这里走的是 0.78 上界 + 平坦闸门，不是全局抬到 0.8。
  const illumAdaptive = ILLUM_ADAPTIVE
  normalizeIllumination(d, w, h, illumStrength, illumAdaptive)

  if (preset === 'gray') {
    // 灰度 + 文档曲线（背景白化 + 中间调对比扩展），滑杆再叠一层用户对比
    const g = readGray(d, n)
    stretchPercentileGray(g, n)
    applyDocumentCurve(g, n)
    const contrast = 1.0 + slider * 0.55
    for (let i = 0; i < n; i++) g[i] = (g[i] - 128) * contrast + 128
    writeGrayToRgba(d, g, n)
    return
  }

  // 🔴 D-286：低对比图（lowF>0）的 enhance / bw 改走自适应文档色阶（不锐化），
  //    高对比图（lowF=0）仍走原链；gray 不参与（上方已返回）。
  if (lowF > 0) {
    applyLowContrastDocTone(d, n, w, h, preset, slider)
    return
  }

  if (preset === 'enhance') {
    // 文档曲线 + 轻度对比 + 非锐化；保色（不动色度），只拉亮度与边缘
    //
    // 🔴 D-258（2026-12-14）：把「百分位对比拉伸」换成「文档曲线」。
    //   根因（第 2 页整页照，720×1280 实测）：`stretchPercentileGray(g,n,0.02,0.98)`
    //   的黑点 lo 取自**全图最暗 2%**，而右下那 1/4 页的大面积手影本身就是最暗的 2%
    //   ⇒ 等于把要治的阴影当成黑场去做归一化，柔和灰被拉成死黑、边界变硬：
    //     右下区(x>45%,y>62%) 均值/p5 = 原图 191/44 → 旧 enhance 152.6/0（比原图更黑）
    //   ⇒ 换文档曲线后 225.9/67，OCR 字符 373→421（原图 422）、行召回 78.6%→85.7%；
    //     干净页（第 5 页）零回归：召回 92.9% 不变、字符 777→776、区域均分 0.709→0.793。
    // ⛔ 不要再回「二遍归一化」：实测 71.4%（比旧版更差）。
    // ⛔ 不要把 thetaHigh 压到 ≤208/232 硬阈值：字被洗白（ink2 86~102）。
    // ⛔ 也不能只开自适应不换曲线（vA）：p5 仍 0，只是把黑块变浅。
    const g = readGray(d, n)
    applyDocumentCurve(g, n, 222, 60, 0.75, 20)
    // 曲线已提供主要对比，用户对比从 1.30(@s=0.5) 收敛到 1.10，避免总对比过强掉淡字（D-200）
    const a = 0.80 + slider * 0.60 + (strength === 'strong' ? 0.2 : strength === 'weak' ? -0.15 : 0) +
      ENHANCE_LOW_CONTRAST_CONTRAST_LIFT * lowMix
    for (let i = 0; i < n; i++) g[i] = (g[i] - 128) * a + 128
    writeGrayToRgba(d, g, n)
    // 🔴 D-231（2026-12-08）：锐化必须克制——「增强并锐化」不是越锐越清楚。
    //  同一张数学试卷（D-200 的 690×569，26 锚点）对照：
    //    旧公式 0.15 + slider*0.45（s=0.5 → 0.375）：25/26，漏「问题探究」，CER 0.033
    //    新公式 0.10 + slider*0.30（s=0.5 → 0.25）：26/26，CER 0.027
    //  放大看「问题探究」四个字：旧版被锐化成粘连墨团，新版笔画分离可辨。
    //  同批还试了 3 组「加文档曲线做墨迹加实」（对标扫描王的厚黑字）：
    //  24~26/26 但 CER 全部 0.040~0.044 ⇒ ⛔ 别再往 enhance 里加二值化/强墨迹曲线，
    //  正确方向是**降低锐化去白晕与粘连**（D-200 的 bw 档同理：硬二值必掉字）。
    //  D-258：滑块斜率 0.30→0.24（s=0.5 → 0.22，比原 0.25 更克制）——
    //  文档曲线已经把笔画拉开，锐化只需补边缘，再高会出白晕。
    sharpen3x3(d, w, h, Math.min(0.45, 0.10 + slider * 0.24 + ENHANCE_LOW_CONTRAST_SHARPEN_LIFT * lowMix))
    return
  }

  if (preset === 'bw') {
    // ── D-200（2026-12-01）：黑白档从「硬二值化」改为「文档级高对比灰阶」 ──
    //
    // 实测依据（同一张真机试卷 690×569，滑杆 0.5，生产 OCR 侧车 /ocr-page fast）：
    //   原图            锚点召回 100.0%（26/26）、CER 0.000
    //   全局 Otsu 二值   锚点召回  76.9%（20/26）、CER 0.308
    //   现行 Sauvola     锚点召回  69.2%（18/26）、CER 0.310
    //   二值+抗锯齿      锚点召回  57.7%（15/26）、CER 0.400
    //   软二值           锚点召回  26.9%（ 7/26）、CER 0.738
    //   高对比灰阶(r2)   锚点召回 100.0%（26/26）、CER 0.202  ← 采用
    //   r3/r4 更强对比   锚点召回  92.3%（24/26）            ← 对比再强就掉字
    // ⇒ 硬二值化本身就是掉识别率的主因；「文档最清晰」应当是「背景纯白 + 墨迹更实 +
    //   保留极窄灰阶过渡」，而不是把像素砍成 0/255。故 bw 不再二值化。
    // ⛔ 边界：以上是单张图的方向性证据，不是「黑白在所有图上最优」的证明。
    applyDocumentBwPixels(d, n, w, h, slider, lowMix)
    return
  }
}

/**
 * 「黑白·文档最清晰」的像素实现：去色 + 背景纯白 + 墨迹压深 + 保留灰阶过渡。
 *
 * 与 brighten 的差别：亮度曲线更陡（墨更深、背景更早转白），且输出恒为灰阶。
 * 滑杆 0~1 控制对比强度，0.5 = 实测最优点（OCR 召回 100%、视觉近黑白）。
 */
export function applyDocumentBwPixels(
  d: Uint8ClampedArray,
  n: number,
  w: number,
  h: number,
  slider: number = PRESET_SLIDER_DEFAULT,
  lowMix: number = 0,
) {
  void w
  void h
  const g = readGray(d, n)
  // 提亮底子（与 brighten 同源的 gamma），把纸张推到白
  // D-233：gamma LUT 等价替换逐像素 Math.pow
  // 🔴 D-267：低对比照片 lowMix 抬 gamma / thetaLow / 对比（s=0.5：0.85→0.95 / 105→120 / 1.12→1.15）
  const gamma = 1 - slider * 0.30 + BW_LOW_CONTRAST_GAMMA_LIFT * lowMix
  const gammaLut = makeGammaLut(gamma)
  for (let i = 0; i < n; i++) g[i] = gammaLutApply(gammaLut, g[i])
  // 文档曲线：背景 ≥thetaHigh 直接纯白；墨 <thetaLow 再压暗；中间线性抬底
  const thetaHigh = 205
  const thetaLow = 70 + slider * 70 + BW_LOW_CONTRAST_THETA_LOW_LIFT * lowMix // 0.5 → 105（实测最优配方 r2）
  const gammaDark = 0.6 - slider * 0.36 // 0.5 → 0.42
  const betaFloor = 26
  applyDocumentCurve(g, n, thetaHigh, thetaLow, gammaDark, betaFloor)
  // 轻度对比（滑杆联动），过大反而掉字（r5 实测 80.8%）
  const contrast = 1.0 + slider * 0.24 + BW_LOW_CONTRAST_CONTRAST_LIFT * lowMix // 0.5 → 1.12
  for (let i = 0; i < n; i++) g[i] = (g[i] - 128) * contrast + 128
  writeGrayToRgba(d, g, n)
}

/**
 * 白底黑字二值化（Sauvola 局部自适应阈值 + 3x3 中值去斑 + 自动反相兜底）。
 *
 * ── 为什么必须用局部自适应（思傅 2026-10-19 实测换来的） ─────────────────
 * 旧实现是「3x3 模糊 + 全局 Otsu」：在**光照不均**（阴影渐变）或**高噪点**
 * （屏拍/翻拍/压缩 artifacts）照片上，全局阈值无法适应画面各区域亮度差异，
 * 整张图会变成花斑噪点——用户截图实证：数学试卷拍屏后点「黑白」直接成花屏。
 *
 * Sauvola 是文档二值化的业界标准：逐像素按「局部均值 μ 与局部标准差 σ」
 * 计算阈值 T = μ·(1 + k·(σ/R − 1))，阴影区/噪点区都能正确分离墨迹与背景。
 * 积分图（summed-area table）把窗口统计从 O(n·win²) 降到 O(n)，手机端可跑。
 * 参数经真实故障图 A/B 实测定型：k=0.2、窗口 = max(15, 短边/15) 取奇、
 * R=128、3x3 中值去孤立斑（保标点：中值阈 5/9 邻域）。
 */
/**
 * 白底黑字二值化（思傅 2026-10-21 重做：稳健基线 + 滑块微调墨迹粗细）。
 *
 * 完整管线（2026-10-22 对标主流扫描App补强）：
 *   ① 光照归一化（由调用方 applyPresetPixels 前置完成）——去手影/灯影/光照渐变
 *   ② 百分位对比拉伸——把淡印的低动态范围拉开，Sauvola 才判得出细笔画
 *   ③ Sauvola 局部自适应阈值（固定 k=0.2，窗口随短边自适应）
 *   ④ 3x3 中值去斑（孤立噪点抹掉，成片笔画保留，标点不误伤）
 *   ⑤ 滑块控制墨迹粗细（±2px 形态学）
 *   ⑥ 自动反相兜底（暗背景照片）
 *
 * ── 为什么不用「扫 Sauvola k」调滑块（2026-10-21 教训）────────────────
 * 旧实现滑块线性映射到 Sauvola 的 k（自适应程度）：s→0 时阈值抬高、判墨暴增，
 * 字糊成黑团；s→1 时阈值压低、判墨几乎为零，图近乎全白——两端都不可用。
 * k 是「局部自适应程度」，不是「黑白对比」，拿它当滑块等于把整图推向极端。
 *
 * 新做法：
 *  1. 先用**固定 k=0.2**（历史真实故障图 A/B 定型值）跑 Sauvola 局部自适应，
 *     得到一张稳健可读的基准二值图（背景白、文字黑）。
 *  2. 滑块 s∈[0,1] 只做**小幅墨迹粗细微调**（膨胀/侵蚀墨迹 + 阈值偏置）：
 *     s=0.5 恰好 = 基准原样；s<0.5 墨迹略收（字变细、防糊）；s>0.5 墨迹略放
 *     （字变粗、防断笔）。幅度克制（±），保证两端依旧可读、不会崩成黑团/全白。
 *  3. 3x3 中值去斑保标点；自动反相兜底（暗背景照片）。
 */
export function binarizeWhiteBgBlackInk(d: Uint8ClampedArray, n: number, w: number, h: number, slider: number = PRESET_SLIDER_DEFAULT) {
  const gray = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    gray[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
  }
  // ② 百分位对比拉伸：淡印/低动态范围原图先拉开，Sauvola 才判得出细笔画
  stretchPercentileGray(gray, n)
  // 窗口随图尺寸自适应（思傅 2026-10-22 调：旧公式 短边/15 对手机大图给出 80+，
  // 窗口过大 → 局部统计被大片背景主导 → 细笔画判不出 → **文字发糊**）。
  // 研究口径：300DPI 扫描 15~25；>31 会糊。这里 短边/45 并夹在 [15,31]，
  // 对 1600×1200 得 27（约 0.7 个汉字高，足够稳定又不糊），强制奇数。
  let win = Math.round(Math.min(w, h) / 45)
  if (win < 15) win = 15
  if (win > 31) win = 31
  if (win % 2 === 0) win += 1
  const r = (win - 1) / 2
  const area = win * win
  // 积分图（边缘复制 padding）
  const pw = w + 2 * r
  const ph = h + 2 * r
  const SW = pw + 1
  const intSum = new Float64Array(SW * (ph + 1))
  const intSq = new Float64Array(SW * (ph + 1))
  for (let i = 0; i < ph; i++) {
    const rowBase = (i + 1) * SW
    const prevBase = i * SW
    const gy = i < r ? 0 : i >= ph - r ? h - 1 : i - r
    for (let j = 0; j < pw; j++) {
      const gx = j < r ? 0 : j >= pw - r ? w - 1 : j - r
      const v = gray[gy * w + gx]
      const idx = rowBase + j + 1
      intSum[idx] = v + intSum[prevBase + j + 1] + intSum[rowBase + j] - intSum[prevBase + j]
      const v2 = v * v
      intSq[idx] = v2 + intSq[prevBase + j + 1] + intSq[rowBase + j] - intSq[prevBase + j]
    }
  }
  // ⭐ 固定稳健基线 k（不再随滑块扫），只做局部自适应。
  // 思傅 2026-10-22 调：0.2 → 0.30。Sauvola T = μ(1 + k(σ/R − 1))，σ/R−1 为负，
  // k 越大阈值越低 ⇒ 判墨越少 ⇒ 笔画更细更利落。研究口径：0.2=干净现代文档（保守）、
  // 0.3=典型文档、0.32 为文档扫描实测最优。已做光照归一化 + 保细线去斑，可放心用 0.30。
  const K = 0.3
  const R = 128
  // 滑块 → 阈值偏置（小幅，两端不崩）：s=0.5 → 0；s<0.5 → 阈值略降(墨少=字细)
  // s>0.5 → 阈值略升(墨多=字粗)。偏置幅度控制在 ±14 亮度，保证可读。
  const bias = (slider - 0.5) * 28
  const bin = new Uint8Array(n)
  let ink = 0
  for (let y = 0; y < h; y++) {
    const y1 = y
    const y2 = y + 2 * r + 1
    for (let x = 0; x < w; x++) {
      const x1 = x
      const x2 = x + 2 * r + 1
      const s = intSum[y2 * SW + x2] - intSum[y1 * SW + x2] - intSum[y2 * SW + x1] + intSum[y1 * SW + x1]
      const sq = intSq[y2 * SW + x2] - intSq[y1 * SW + x2] - intSq[y2 * SW + x1] + intSq[y1 * SW + x1]
      const mean = s / area
      const variance = sq / area - mean * mean
      const std = variance > 0 ? Math.sqrt(variance) : 0
      const T = mean * (1 + K * (std / R - 1)) + bias
      const isInk = gray[y * w + x] < T
      if (isInk) ink++
      bin[y * w + x] = isInk ? 0 : 255
    }
  }
  // 保细线的条件形态学（对标「3x3 开运算去噪点 + 闭运算补断裂」）。
  //
  // ⚠️ 旧版写的是「3x3 邻域黑数 >= 5 才判黑」——那是**中值滤波**，而中值滤波会
  //    把 1px 细笔画整条抹掉（一条竖线在 3x3 里只有上/中/下 3 个黑，< 5 ⇒ 判白）。
  //    这正是思傅 2026-10-22 反馈「黑白后文字发糊」的主因。
  //
  // 新规则（只对明显不该存在的像素动手，其余原样保留）：
  //   中心黑 & 邻域黑数 ≤ 2 ⇒ 孤立噪点，抹白（开运算）
  //   中心白 & 邻域黑数 ≥ 7 ⇒ 笔画内的空洞/断口，补黑（闭运算）
  //   其余保持原样 ⇒ 1px 细笔画（邻域 3 个黑 > 2）完整保留
  const med = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let black = 0
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          if (bin[ny * w + nx] === 0) black++
        }
      }
      const i = y * w + x
      if (bin[i] === 0) {
        // 本身是墨：邻域墨太少 ⇒ 孤立噪点
        med[i] = black <= 2 ? 255 : 0
      } else {
        // 本身是白：邻域墨极多 ⇒ 笔画中间被判白的空洞/断口，补回来
        med[i] = black >= 7 ? 0 : 255
      }
    }
  }
  // ⭐ 滑块控制墨迹粗细：s>0.5 轻微膨胀（保断笔、字稍粗），s<0.5 轻微侵蚀（防糊、字稍细）
  //    幅度克制（1~2 像素内），两端仍可读。s=0.5 不做形态学，保持基准。
  const morph = Math.round((slider - 0.5) * 4) // -2..2，0=不动
  const out = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (morph === 0) { out[i] = med[i]; continue }
      // 取邻域墨迹数（3x3），按 morph 方向判定
      let black = 0
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          if (med[ny * w + nx] === 0) black++
        }
      }
      // morph>0 膨胀：black>=阈值即变黑（阈值随 morph 降低→更易黑=变粗）
      // morph<0 侵蚀：black>阈值才保黑（阈值随 morph 升高→更易白=变细）
      const need = morph > 0 ? Math.max(1, 5 - morph) : 5 - morph
      out[i] = black >= need ? 0 : 255
    }
  }
  // 自动反相兜底：暗背景/曝光异常照片（墨迹过半 → 实际是黑底白字）
  const invert = ink / n > 0.55
  for (let i = 0; i < n; i++) {
    let v = out[i]
    if (invert) v = 255 - v
    d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = v
    d[4 * i + 3] = 255
  }
}

/** 3x3 非锐化（拉普拉斯边缘增强），amount 控制强度，不过冲 */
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
