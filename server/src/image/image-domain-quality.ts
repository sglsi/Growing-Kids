import sharp from 'sharp'

/**
 * P-074 R9：**图像域**质量指标（对比度 / 锐度 / 截断 / 平坦块）。
 *
 * ## 为什么需要它（不是重复劳动）
 *
 * `image-quality.ts` 的文本一致性只度量「**字还在不在**」。§10.7 用窗口分析证明：
 * 褪色 0.997 / 过锐化 0.996 / 轻压缩 0.998 —— **字一个都没少**，分数几乎满分，
 * 于是这类「图变难看了」会一路绿灯发到用户手里。而**过锐化振铃正是 SR 最典型的
 * 失败模式**（enhance 的 sharpen + 块边界 blend），当前校验对它完全失明。
 *
 * 文本域补不了这个洞：SR 的「多认字」与褪色的「多吐幻觉字」在字符集层面几乎一样
 * （precision 0.740 vs 0.708），任何字符集护栏都会同时卡住 SR（M137 B4 已锁死）。
 * ⇒ 只能在**图像域**加指标。
 *
 * ## 本阶段（R9 第一步）的定位：**只记录，不判定**
 *
 * ⛔ `similar` / `accept` / `reasonCode` 的判定路径**一行不改**。这些数字只写进
 * `debug.imageMetrics` 与一行日志，用来在天级别上收集分布；等分布稳了再谈阈值。
 * 理由与 R3 相同（D-174 教训）：一次只动一个变量，否则出问题分不清是谁的锅。
 *
 * ⛔ 任何异常都要被调用侧吞掉（只记 `imageMetricsError`），**绝不允许诊断拖垮主链路**。
 *
 * ## 指标为什么都是「处理图 / 原图」的比值
 *
 * 我们没有「好图」的真值，但**同一张图处理前后**是可比的：正常增强应当让对比度
 * 基本不变、锐度**温和**上升；褪色会让对比度掉下来，过锐化会让锐度飙高并产生过冲。
 * 全部用比值/差值 ⇒ 无量纲，与照片本身亮度、内容密度无关。
 */

/** 一次测量的原始统计量（单张图） */
export interface GrayStats {
  /** 5% 分位灰度（0-255） */
  p5: number
  /** 95% 分位灰度（0-255） */
  p95: number
  /** 灰度方差（原始灰度） */
  variance: number
  /**
   * 锐度 = **对比度归一后**的 Laplacian（4 邻域）方差。
   * 归一方式：`(v - p5) * 255 / (p95 - p5)` 再 clamp ⇒ 褪色不会假性降锐度。
   */
  normalizedSharpness: number
  /** 截断比 = 灰度 ≤2 或 ≥253 的像素占比（过曝/死黑/过冲白边） */
  clipRatio: number
  /** 平坦块比 = 16×16 网格内灰度 std < 3 的块占比（灰块、糊块、局部空白化） */
  flatBlockRatio: number
  width: number
  height: number
}

/**
 * 图像域指标（处理图相对原图的**变化量**）。
 *
 * 全字段都是「观测值」，没有任何一个参与放行/回退判定。
 */
export interface ImageDomainMetrics {
  /** 对比度比 = (p95-p5)处理 / (p95-p5)原图。褪色/泛白 → 明显 < 1 */
  contrastRatio: number
  /** 锐度增益 = 归一化锐度(处理) / 归一化锐度(原图)。过锐化 → 明显 > 1；过模糊 → < 1 */
  sharpnessGain: number
  /** 截断比差值 = 处理图 - 原图。过冲/过曝 → 正值上升 */
  clipRatioDelta: number
  /** 平坦块比差值 = 处理图 - 原图。糊块/局部空白化 → 正值上升 */
  flatBlockDelta: number
  /** 两侧绝对量，便于回看（比值看不出基数） */
  detail: { src: GrayStats; proc: GrayStats; edge: number }
}

/** 计算灰度统计所用的长边（两侧统一缩到此值，保证「同尺度」可比） */
export const DOMAIN_EDGE = 1024
/** 判定「平坦块」的灰度 std 阈值（8 位灰度，3 ≈ 肉眼已看不出纹理） */
const FLAT_STD = 3
/** 平坦块网格边长（像素） */
const FLAT_GRID = 16

/**
 * 从灰度原始像素算统计量（**纯函数**，无 IO，便于单测）。
 *
 * `data` 为 `width*height` 的单通道字节（0-255）。
 */
export function grayStats(data: Uint8Array | Buffer, width: number, height: number): GrayStats {
  const n = width * height
  if (!n) {
    return {
      p5: 0, p95: 0, variance: 0, normalizedSharpness: 0,
      clipRatio: 0, flatBlockRatio: 0, width, height,
    }
  }

  // ① 直方图 → 分位数 + 方差 + 截断比（一遍扫描）
  const hist = new Uint32Array(256)
  let sum = 0
  let sumSq = 0
  let clipped = 0
  for (let i = 0; i < n; i++) {
    const v = data[i]
    hist[v]++
    sum += v
    sumSq += v * v
    if (v <= 2 || v >= 253) clipped++
  }
  const mean = sum / n
  const variance = Math.max(0, sumSq / n - mean * mean)

  const pick = (frac: number): number => {
    const target = frac * n
    let acc = 0
    for (let v = 0; v < 256; v++) {
      acc += hist[v]
      if (acc >= target) return v
    }
    return 255
  }
  const p5 = pick(0.05)
  const p95 = pick(0.95)

  // ② Laplacian（4 邻域）方差 —— 锐度的经典无参考度量
  //    只看内圈像素，避免边界需要补边（补边方式会引入系统性偏差，两侧还不一致）
  //
  //    ⚠️ 必须先做**对比度归一**（把 p5–p95 线性拉到 0–255）再算，两个理由：
  //      · 直接用原灰度：褪色图整体压暗压平，lapVar 会假性下降，锐度指标被对比度污染；
  //      · 除以灰度方差：更糟——锐化会**同时**放大 lapVar 和 variance，比值互相抵消，
  //        实测强锐化（sigma4/m1=3）的比值仍是 **1.000**（R9 探测时踩到的坑）。
  //    归一后：褪色 → 拉伸回原状、锐度 ≈1；锐化 → 归一空间里仍然锐、锐度 >1；模糊 → <1。
  const span = Math.max(1, p95 - p5)
  const lut = new Uint8Array(256)
  for (let v = 0; v < 256; v++) {
    const scaled = Math.round(((v - p5) * 255) / span)
    lut[v] = scaled < 0 ? 0 : scaled > 255 ? 255 : scaled
  }
  let lapSum = 0
  let lapSumSq = 0
  let lapCount = 0
  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    for (let x = 1; x < width - 1; x++) {
      const i = row + x
      const lap = 4 * lut[data[i]] - lut[data[i - 1]] - lut[data[i + 1]] - lut[data[i - width]] - lut[data[i + width]]
      lapSum += lap
      lapSumSq += lap * lap
      lapCount++
    }
  }
  let lapVar = 0
  if (lapCount > 0) {
    const lapMean = lapSum / lapCount
    lapVar = Math.max(0, lapSumSq / lapCount - lapMean * lapMean)
  }
  const normalizedSharpness = lapVar

  // ③ 平坦块：16×16 网格里「几乎没有纹理」的块占比
  let flatBlocks = 0
  let totalBlocks = 0
  for (let by = 0; by + FLAT_GRID <= height; by += FLAT_GRID) {
    for (let bx = 0; bx + FLAT_GRID <= width; bx += FLAT_GRID) {
      let s = 0
      let s2 = 0
      for (let y = by; y < by + FLAT_GRID; y++) {
        const row = y * width
        for (let x = bx; x < bx + FLAT_GRID; x++) {
          const v = data[row + x]
          s += v
          s2 += v * v
        }
      }
      const cnt = FLAT_GRID * FLAT_GRID
      const m = s / cnt
      const varr = Math.max(0, s2 / cnt - m * m)
      if (Math.sqrt(varr) < FLAT_STD) flatBlocks++
      totalBlocks++
    }
  }

  return {
    p5,
    p95,
    variance,
    normalizedSharpness,
    clipRatio: clipped / n,
    flatBlockRatio: totalBlocks > 0 ? flatBlocks / totalBlocks : 0,
    width,
    height,
  }
}

/**
 * 把两张图统一缩到 `edge` 长边并转灰度，供同尺度比较。
 * 两侧走**同一条**处理路径（同 kernel、同目标尺寸），保证比值只反映图像差异、
 * 不掺入插值核差异。
 */
export async function loadGray(
  buf: Buffer,
  edge: number = DOMAIN_EDGE,
): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(buf)
    .resize({ width: edge, height: edge, fit: 'inside', kernel: 'lanczos3' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

/** 由两侧统计量合成指标（纯函数） */
export function composeMetrics(src: GrayStats, proc: GrayStats, edge: number): ImageDomainMetrics {
  const srcSpan = Math.max(1, src.p95 - src.p5)
  const procSpan = Math.max(0, proc.p95 - proc.p5)
  // 原图几乎没有纹理时（纯白纸/纯色块），锐度比没有意义：分母趋 0 会把比值放大成天文数字。
  // 此时给中性值 1（＝「无从判断」），而不是给 0 或 inf —— 两者都会在日志里误导排查。
  const MIN_SRC_SHARPNESS = 1e-3
  const sharpnessGain =
    src.normalizedSharpness < MIN_SRC_SHARPNESS
      ? 1
      : proc.normalizedSharpness / src.normalizedSharpness
  return {
    contrastRatio: procSpan / srcSpan,
    sharpnessGain,
    clipRatioDelta: proc.clipRatio - src.clipRatio,
    flatBlockDelta: proc.flatBlockRatio - src.flatBlockRatio,
    detail: { src, proc, edge },
  }
}

/**
 * 对外入口：量一次「处理图相对原图」的图像域变化。
 *
 * ⚠️ 调用侧必须 try/catch —— 本函数会抛（解码失败、格式不支持）。
 */
export async function measureImageDomain(
  srcBuffer: Buffer,
  processedBuffer: Buffer,
  edge: number = Number(process.env.IMG_DOMAIN_EDGE || DOMAIN_EDGE),
): Promise<ImageDomainMetrics> {
  const safeEdge = Number.isFinite(edge) && edge >= 64 ? Math.round(edge) : DOMAIN_EDGE

  // ⚠️ 目标边长必须取「上限 / 原图长边 / 处理图长边」三者的最小值：
  //    · 只用固定上限会把小图**放大**（828×1061 → 799×1024），插值模糊污染锐度；
  //    · 不统一则两张尺寸不同，锐度根本不可比（Laplacian 二阶导对尺度极敏感）。
  // 取较矮的那张作锚点 ⇒ 谁都不被放大，且两者落到同一长边。
  const longEdgeOf = async (buf: Buffer): Promise<number> => {
    const meta = await sharp(buf).metadata()
    return Math.max(meta.width || 0, meta.height || 0)
  }
  const [longA, longB] = await Promise.all([longEdgeOf(srcBuffer), longEdgeOf(processedBuffer)])
  const candidates = [safeEdge]
  if (longA > 0) candidates.push(longA)
  if (longB > 0) candidates.push(longB)
  const target = Math.max(64, Math.min(...candidates))

  const [src, proc] = await Promise.all([loadGray(srcBuffer, target), loadGray(processedBuffer, target)])
  return composeMetrics(
    grayStats(src.data, src.width, src.height),
    grayStats(proc.data, proc.width, proc.height),
    target,
  )
}

/** 一行日志形态（观测用，不做判定） */
export function formatImageMetrics(m: ImageDomainMetrics): string {
  return (
    `contrast=${m.contrastRatio.toFixed(3)} sharp=${m.sharpnessGain.toFixed(3)} ` +
    `clipΔ=${(m.clipRatioDelta * 100).toFixed(2)}% flatΔ=${(m.flatBlockDelta * 100).toFixed(2)}%`
  )
}
