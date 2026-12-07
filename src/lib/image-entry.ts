/**
 * 入口分辨率归一（P-079 / D-202）：**取原图 → 立刻压到 1600 → 全流程只用这一份**。
 *
 * 为什么要有这一步（思傅 2026-12-01 真机「自动调正后文字变模糊」的根因链，见 D-201）：
 * 识别页 `chooseMedia` 过去**不传 sizeType**，微信给的是**默认压缩档**（真机整页实测
 * ≈828×1061，A4 满幅约 100dpi）。整条链路（预览 / 几何纠偏 / OCR / 保存）都吃这一张，
 * 而几何纠偏只重采样、**不放大** ⇒ 输入 828 宽，输出就 828 宽，屏上必然拉伸发虚。
 *
 * 方案 B（思傅 2026-12-02 拍板，P-078 §四）：
 * - `sizeType: ['original']` 拿原图（iPhone 常见 3024×4032，android 4000×3000）；
 * - **在本函数里一次性**压到长边 1600 / q80，之后**不再二次压缩**（`compressForUpload`
 *   的上限是 2400，对本产物不构成任何缩放）；
 * - 于是预览、`handleAi` 几何动作、OCR、保存**共用同一份 1600 像素的副本**
 *   ⇒ 零坐标分裂风险（对比方案 C 的双副本）。
 *
 * 为什么是 1600 而不是 2400：1600 长边在 375pt 屏（3x ≈1125 设备像素）上是**缩小**渲染，
 * 已经不可能糊；而 2400 会让 iOS 原图的压缩耗时与上传体积翻倍（识别轨并不需要 216dpi 打印）。
 *
 * ⛔ 边界：
 * - 本函数**只缩不放**（长边已 ≤ 上限时**原样返回，不重编码**，避免平白掉画质）；
 * - 任何异常（读不出尺寸 / 压缩失败）都**回退原路径**，让上传链路的 2400 上限兜底
 *   —— 压缩是优化，不能因为它让「选图」这条路彻底不可用；
 * - 远端 URL（库内已有图）直接原样返回，不重新编码。
 */
import Taro from '@tarojs/taro'
import { isRemoteImageUrl } from '@/utils/url'
// 🔴 D-229：webp 尺寸测量唯一实现（getImageInfo 读不出 webp）
import { tryMeasureImageSize } from '@/lib/image-measure'

/** 识别 / 编辑轨的入口长边上限。改这个值 = 改整条链路的分辨率，先看 P-079 的代价表。 */
export const ENTRY_MAX_SIDE = 1600
/** 常规质量：1600 长边的整页文字图约 250~450KB，肉眼无损、OCR 绰绰有余 */
const ENTRY_QUALITY = 80
/** 兜底质量：个别机型忽略 compressedWidth/Height 时，靠降质把体积压下来 */
const ENTRY_QUALITY_FALLBACK = 65

export type EntryNormalizeReason =
  | 'remote' // 远端 URL，不动
  | 'not-image' // getImageInfo 读不出尺寸（PDF/视频等），原样交给后端
  | 'within-limit' // 长边已够小，原样返回（零重编码）
  | 'compressed' // 已压到上限内
  | 'compress-failed' // 压缩抛错或产物不可用，回退原图

export interface EntryNormalizeResult {
  /** 最终交给预览 / OCR / 保存的本地路径 */
  path: string
  resized: boolean
  /** 原图长边（读不到为 0） */
  srcLongSide: number
  /** 结果长边（读不到为 0） */
  outLongSide: number
  reason: EntryNormalizeReason
}

/**
 * 把刚选的原图归一到长边 ≤ `maxSide`，返回**唯一副本**的路径与尺寸。
 *
 * @param filePath chooseMedia 的 tempFilePath
 * @param maxSide  长边上限，默认 `ENTRY_MAX_SIDE`（1600）
 * @param tag      取证标识（只进 debug 日志，不面客）
 */
export async function normalizeEntryImage(
  filePath: string,
  maxSide: number = ENTRY_MAX_SIDE,
  tag = '',
): Promise<EntryNormalizeResult> {
  const keep = (reason: EntryNormalizeReason, srcLongSide = 0): EntryNormalizeResult => ({
    path: filePath,
    resized: false,
    srcLongSide,
    outLongSide: srcLongSide,
    reason,
  })
  if (!filePath) return keep('not-image')
  if (isRemoteImageUrl(filePath)) return keep('remote')

  const cap = Number.isFinite(maxSide) && maxSide > 0 ? Math.round(maxSide) : ENTRY_MAX_SIDE

  // 🔴 D-229：webp 也要能读出尺寸 —— 旧实现用 `getImageInfo`（读不出 webp）
  // 会把库内/相册里的 webp 误判成「非图片」直接跳过归一化。
  const measured = await tryMeasureImageSize(filePath)
  const w = Number(measured?.width) || 0
  const h = Number(measured?.height) || 0
  if (!w || !h) return keep('not-image')

  const srcLongSide = Math.max(w, h)
  if (srcLongSide <= cap) {
    logEntry(tag, srcLongSide, srcLongSide, 'within-limit')
    return keep('within-limit', srcLongSide)
  }

  const ratio = cap / srcLongSide
  const targetW = Math.max(1, Math.round(w * ratio))
  const targetH = Math.max(1, Math.round(h * ratio))

  for (const quality of [ENTRY_QUALITY, ENTRY_QUALITY_FALLBACK]) {
    try {
      const res = await Taro.compressImage({
        src: filePath,
        quality,
        compressedWidth: targetW,
        compressedHeight: targetH,
      })
      const out = res?.tempFilePath || ''
      if (!out || out === filePath) continue
      // 复量一次：少数基础库/机型会忽略 compressedWidth/Height，不能假设「传了就生效」
      let outLongSide = 0
      // 🔴 D-229：压缩产物可能是 webp，`getImageInfo` 读不出 ⇒ 一律走测量模块
      {
        const outInfo = await tryMeasureImageSize(out)
        outLongSide = Math.max(Number(outInfo?.width) || 0, Number(outInfo?.height) || 0)
      }
      // 量不到尺寸也认这个产物（体积已明显更小），只是把 outLongSide 记 0
      if (outLongSide && outLongSide > Math.round(cap * 1.15)) continue
      logEntry(tag, srcLongSide, outLongSide || Math.min(cap, srcLongSide), 'compressed')
      return { path: out, resized: true, srcLongSide, outLongSide, reason: 'compressed' }
    } catch {
      /* 换下一档质量；都失败就回退原图 */
    }
  }

  logEntry(tag, srcLongSide, srcLongSide, 'compress-failed')
  return keep('compress-failed', srcLongSide)
}

/** 只写 debug 日志：一行说明「入口多大 → 归一后多大」，真机排障靠它，不面客。 */
function logEntry(tag: string, srcLongSide: number, outLongSide: number, reason: EntryNormalizeReason): void {
  try {
    console.log(`[P-079][入口归一] tag=${tag || '-'} ${srcLongSide || '?'} → ${outLongSide || '?'} 侧长 px reason=${reason}`)
  } catch {
    /* 日志绝不能影响选图 */
  }
}
