/**
 * B-1（评审《图片编辑差距分析-评审意见与修正-20261129》§三）：**图片入口尺寸直接取证**。
 *
 * 原报告把「入口只有 100dpi」标成「证据强度：强」，其实是用一张 828×1061 的
 * `storage/tmp/` 中间态图 + 「A4 满幅」假设反推的估算（该图宽高比 0.780 ≠ A4 0.707）。
 * 「微信默认压缩 ⇒ 得到 828px」这一步也从没在真机上量过。
 *
 * P0-1 已按用途分轨：打印轨 `sizeType:['original']` + 上限 2400，识别轨刻意不传
 * sizeType（≤1280 够 OCR 用）。但**代码写了 original ≠ 真机真给了 2400** ——
 * iOS 是否又压一次、某些机型是否忽略 sizeType，只能靠入口打点直接看。
 *
 * ⇒ 每个 chooseMedia 回调里调一次本函数，产出**一行** debug 日志：
 *   `[B-1][入口尺寸] track=print tag=library sizeType=original count=3 first=3024x4032 bytes=...`
 *
 * ⚠️ 只写日志、不面客、不改流程、不抛错（getImageInfo 失败也要把字节数打出来）。
 */
// 🔴 D-229：webp 尺寸测量唯一实现
import { tryMeasureImageSize } from '@/lib/image-measure'

export type ImageEntryTrack = 'print' | 'recognize' | 'other'

export interface ImageEntryFile {
  tempFilePath: string
  size?: number
  width?: number
  height?: number
}

/**
 * @param track   用途分轨（打印 / 识别）
 * @param tag     调用页标识，便于分辨是谁选的图
 * @param files   chooseMedia 的 tempFiles（只量第一张，避免多图时刷屏）
 * @param sizeType 该次 chooseMedia 传的 sizeType；未传写 'default(压缩)'
 */
export async function logImageEntry(
  track: ImageEntryTrack,
  tag: string,
  files: readonly ImageEntryFile[],
  sizeType: string,
): Promise<void> {
  try {
    const first = files?.[0]
    if (!first) return
    let w = Number(first.width) || 0
    let h = Number(first.height) || 0
    if (!w || !h) {
      // 🔴 D-229：webp 走 measureImageSize，否则「量不到尺寸」会把取证日志打成 0x0
      const info = await tryMeasureImageSize(first.tempFilePath)
      if (info) {
        w = info.width
        h = info.height
      }
    }
    console.log(
      `[B-1][入口尺寸] track=${track} tag=${tag} sizeType=${sizeType} count=${files.length}` +
      ` first=${w || '?'}x${h || '?'} bytes=${first.size ?? '?'} longSide=${Math.max(w, h) || '?'}`,
    )
  } catch {
    // debug 日志绝不影响选图
  }
}
