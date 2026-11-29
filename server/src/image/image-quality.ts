import type { RecognizedItem } from '../ocr/ocr.types'

/**
 * 【Phase 3 · 交付 3】处理前后 OCR 一致性度量。
 *
 * 目的：智能高清（SR）本质是像素级重采样 + 锐化，理论上应当**提升**可识别度、
 * 绝不应当**劣化**。但任何图像处理链都可能在极端情况下（过锐化产生振铃、
 * 色度分离、放大插值把细笔画糊掉）让识别结果变差。
 *
 * 我们没有人工标注作为"真值"，于是用**自一致性**作为代理指标：
 * 同一份文档的**原图**与**处理后图**各跑一次 OCR，若两次结果高度一致，
 * 说明处理没有破坏可识别内容；若显著不一致，则保守**回退原图**（宁可不增强，
 * 也不能交一张识别不出来的图）。
 *
 * ⚠️ **本指标只度量「字还在不在」，不度量「图好不好看」**（D-187）：
 *   实测低对比褪色、过锐化振铃、JPEG q25 在多重集召回上分别为 0.997 / 0.996 / 0.998
 *   —— 字一个没少，分数几乎满分。这类"观感劣化"必须靠图像域指标（对比度/锐度/
 *   块效应）才能拦，不属本模块职责。**也不要试图在这里加文本特征去拦它们**：
 *   SR 的「多认字」与褪色的「多吐幻觉字」在字符集层面长得几乎一样（precision
 *   0.740 vs 0.708），任何基于字符集的护栏都会同时卡住 SR。
 *
 * 该模块为**纯函数**，无 IO、无依赖，便于单测与复用。
 */

export interface OcrConsistency {
  /** 综合判定：score ≥ 阈值即认为一致 */
  similar: boolean
  /**
   * 【主判据 1】多重集召回 = Σ_c min(cntA[c], cntB[c]) / |A|
   *
   * 语义：**原图认出来的字，处理图还剩多少**（含频次，不保序）。
   * 为什么不用字符集 Jaccard：字符集去重抹掉了频次；更关键的是 Jaccard 的分母含 B，
   * 处理图**多认字**（SR 的正常表现）会让分母变大、分数下降，等于惩罚改进
   * （实测 doc1：SR 多认 32 个字符，Jaccard 0.644 / 多重集召回 0.911）。
   * 本项分母只取 |A|，多认字不影响分数。
   */
  msRecall: number
  /**
   * 【主判据 2】题数单向保留 = min(aCount, bCount) / aCount
   *
   * 语义：**少识别出一整道题是严重劣化**。只罚"变少"、不罚"变多"
   * （放大后版面切得更细、region 变多是正常的）。
   */
  countKeep: number
  /**
   * 判定分 = min(msRecall, countKeep)。
   * 取最弱环节，等价于两条硬闸串联否决，同时保留一个可排序的单值便于日志与阈值治理。
   */
  score: number

  // —— 以下为**诊断字段，不参与判定**（改口径前的旧指标，留着便于回溯与对比）——
  /** 字符集 Jaccard = |A∩B| / |A∪B|（D-187 之前的判据） */
  charOverlap: number
  /** 题数双向比 = min/max */
  countRatio: number
  /** 总字数双向比 = min/max。它同样会惩罚"多认字"，故只作观测 */
  lengthRatio: number
  /** 处理图字符有多少在原图出现过 = |A∩B| / |B|；偏低 = 疑似幻觉/噪声灌入（观测用） */
  precision: number

  /** 诊断：两侧分别识别到的题数与总字数 */
  detail: { aCount: number; bCount: number; aChars: number; bChars: number }
}

/**
 * 默认判定阈值（可由 `IMG_OCR_MIN_SCORE` 覆盖）。
 *
 * **0.85 是重新标定出来的，不是拍的**（D-187 → D-191；R7 换了通道之后必须重标）。
 *
 * 旧值 0.83 依据的是 **WebP q80 通道**下的标定（SR 0.911 / 零增强 0.750），
 * 而 R7 把校验通道改成无损 base64 直传后，整批分数上移、窗口从 -0.091 变 +0.075，
 * 旧中点随之失效。重标数据（`r85-threshold.cjs`，生产机实跑，OCR 串行、全程确定性）：
 *
 * | 变体 | 2028×2560 | 828×1061 |
 * |---|---|---|
 * | SR ×2（真链路；大图另有 WebP 输入路径 0.887） | 0.911 | **0.874** |
 * | 纯 bicubic ×2（零增强） | 0.911 | 0.927 |
 * | 轻锐化 sigma0.8 | 0.876 | 0.936 |
 * | JPEG q65 / q55 / q45 / q25 | 0.843 / 0.775 / 0.804 / 0.769 | 0.917 / 0.914 / 0.920 / 0.896 |
 * | 重度模糊 / 1/4 往返 | 0.458 / 0.788 | 0.712 / 0.406 |
 *
 * 0.83 → 0.85 的**唯一行为变化**：大图的 JPEG q65（0.843）由「接受」变「回退」。
 * 代价是余量收窄：最差真增强 = 828×1061 真机照 0.874 ⇒ **余量仅 0.024**（0.83 时 0.044）。
 *
 * ⚠️ 必须跟着说的两条边界：
 *  1. **样本量仍只有 2 张**，属方向性证据。若线上出现「真增强被回退且 score 落在
 *     0.83~0.85」的样本，说明这批数据覆盖不到，应回退到 0.83 并扩样本重标。
 *  2. 文本域对**观感劣化无感**：同批变体里「低对比+褪色」0.899~0.950、
 *     「右侧空白化」0.907~0.745 都能过闸——这是 R9（图像域指标）的事，调阈值解决不了。
 *
 * ⛔ 不要为了"让某张图通过"临时下调。
 */
export const OCR_CONSISTENCY_THRESHOLD = 0.85

/**
 * 把一道题的所有文本字段拼成一条串，用于字符统计。
 * 刻意**不含** source（页码/来源噪声大）与 status（派生字段，无信息量）。
 */
function itemText(it: RecognizedItem): string {
  return [it.question_content, it.wrong_answer, it.answer_content, it.solution]
    .filter((s): s is string => typeof s === 'string' && s.length > 0)
    .join('\n')
}

/** 归一化：去掉所有空白字符，仅保留有意义的可见字符。 */
function normalize(s: string): string {
  return s.replace(/\s+/g, '')
}

/** 字符集（去重），用于诊断用 Jaccard / precision。 */
function charset(s: string): Set<string> {
  const set = new Set<string>()
  for (const ch of s) set.add(ch)
  return set
}

/** 字符频次表，用于多重集召回。 */
function charCounts(s: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const ch of s) m.set(ch, (m.get(ch) || 0) + 1)
  return m
}

/**
 * 对比两次识别结果的一致性。
 *
 * 判定：`score = min(msRecall, countKeep) ≥ threshold`。
 *
 * 边界：
 * - 两侧皆无文本 → 视为**一致**（score=1）：没有内容可劣化，回退也无意义。
 * - 一侧有、一侧全空 → score=0（严重不一致）。
 */
export function compareRecognized(
  a: RecognizedItem[],
  b: RecognizedItem[],
  threshold: number = OCR_CONSISTENCY_THRESHOLD,
): OcrConsistency {
  const listA = Array.isArray(a) ? a : []
  const listB = Array.isArray(b) ? b : []

  const textA = normalize(listA.map(itemText).join('\n'))
  const textB = normalize(listB.map(itemText).join('\n'))
  const aChars = textA.length
  const bChars = textB.length

  const detail = { aCount: listA.length, bCount: listB.length, aChars, bChars }
  const safeThreshold = Number.isFinite(threshold) ? threshold : OCR_CONSISTENCY_THRESHOLD

  // 两侧皆空：无内容可判劣化 → 视为一致
  if (aChars === 0 && bChars === 0) {
    return {
      similar: true,
      msRecall: 1, countKeep: 1, score: 1,
      charOverlap: 1, countRatio: 1, lengthRatio: 1, precision: 1,
      detail,
    }
  }
  // 一侧有内容、一侧全空：严重不一致
  if (aChars === 0 || bChars === 0) {
    return {
      similar: false,
      msRecall: 0, countKeep: 0, score: 0,
      charOverlap: 0, countRatio: 0, lengthRatio: 0, precision: 0,
      detail,
    }
  }

  const setA = charset(textA)
  const setB = charset(textB)
  let inter = 0
  for (const ch of setA) if (setB.has(ch)) inter += 1

  // ① 多重集召回：按频次取 min 求和，分母只取原图字数（多认字不影响）
  const cntA = charCounts(textA)
  const cntB = charCounts(textB)
  let kept = 0
  for (const [ch, n] of cntA) {
    const m = cntB.get(ch)
    if (m) kept += Math.min(n, m)
  }
  const msRecall = kept / aChars

  // ② 题数单向保留：只罚"变少"（变多截到 1）
  const countKeep = listA.length > 0 ? Math.min(1, Math.min(listA.length, listB.length) / listA.length) : 1

  // ③ 判定分 = 最弱环节
  const score = Math.min(msRecall, countKeep)

  // —— 诊断字段（不参与判定）——
  const union = setA.size + setB.size - inter
  const charOverlap = union > 0 ? inter / union : 1
  const precision = setB.size > 0 ? inter / setB.size : 1
  const maxCount = Math.max(listA.length, listB.length)
  const countRatio = maxCount > 0 ? Math.min(listA.length, listB.length) / maxCount : 1
  const maxChars = Math.max(aChars, bChars)
  const lengthRatio = maxChars > 0 ? Math.min(aChars, bChars) / maxChars : 1

  return {
    similar: score >= safeThreshold,
    msRecall,
    countKeep,
    score,
    charOverlap,
    countRatio,
    lengthRatio,
    precision,
    detail,
  }
}

/* ============================ 校验输入的尺度锚点（P-074 R12） ============================ */

/** 锚点下限：原图长边更小时允许放大到它，否则 300px 的原图两侧 OCR 都几乎不可用 */
export const VERIFY_MIN_ANCHOR = 512

/**
 * 求「原图 / 处理图」两侧要归一到**同一个长边**（P-074 R12）。
 *
 * 旧实现是「只缩不放」（`if (longEdge <= verifyEdge) return buf`），那不是同尺度归一，
 * 只是上限截断。828×1061 的真机照就是反例：原图 1061 ≤ 1280 不缩、处理图 1656 缩到 1280，
 * 两侧**尺度差 1.21 倍**，与 D-129「归一到同一长边、把尺度差从分数里拿掉」的初衷不符。
 * 实测：修好之后该样本的真增强分数 **0.874 → 0.897**（阈值 0.85 下余量 0.024 → 0.047）。
 *
 * 口径：`clamp(min(verifyEdge, 原图长边, 处理图长边), minAnchor, verifyEdge)`
 *   · 两侧都 ≥ verifyEdge（常见大图）⇒ 锚点＝verifyEdge，与旧行为**逐位一致**；
 *   · 原图小于 verifyEdge（小图）⇒ 锚点＝原图长边，处理图缩下来，尺度差归零；
 *   · 原图小于 minAnchor（极小图）⇒ 抬到 minAnchor，两侧一起放大。这是唯一允许放大的
 *     情形，因为这种尺寸下两侧 OCR 都会大面积失败，分数本身没有意义。
 *
 * @param srcLong  原图长边（0 或未知时按 verifyEdge 处理）
 * @param procLong 处理图长边（同上）
 */
export function resolveVerifyAnchor(
  srcLong: number,
  procLong: number,
  verifyEdge: number = 1280,
  minAnchor: number = VERIFY_MIN_ANCHOR,
): number {
  const edge = Number.isFinite(verifyEdge) && verifyEdge > 0 ? Math.round(verifyEdge) : 1280
  const floor = Math.max(64, Math.min(edge, Number.isFinite(minAnchor) ? Math.round(minAnchor) : VERIFY_MIN_ANCHOR))
  const a = Number.isFinite(srcLong) && srcLong > 0 ? srcLong : edge
  const b = Number.isFinite(procLong) && procLong > 0 ? procLong : edge
  return Math.max(floor, Math.min(edge, a, b))
}
