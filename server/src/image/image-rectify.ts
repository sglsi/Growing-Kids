import sharp from 'sharp'
import { getPpsv3Client, getPpsv3Supervisor } from '../ocr/ppsv3.client'

/**
 * 图片自动调正 · UVDoc 矫正（3.x 侧车 /ppsv3/rectify）
 *
 * 定位（溯源文档《侧车3.x-A_B试点与摆正估计器假峰溯源.md》§四决策 1）：
 *   **摆正链路（straightenImage）的首选矫正路径**，投影估计器（image-deskew，
 *   #135 已修复）降级为兜底。理由：UVDoc 是透视/曲面模型（治本），投影估计器
 *   只是旋转模型且已被证明在真实密页不可靠（治标）。
 *
 * 与 OCR 实例的关系（坐标保真）：
 *   生产 OCR 实例 PPSV3_UNWARP=0（box 必须留在输入图坐标系与笔迹掩膜匹配）。
 *   /ppsv3/rectify 端点用**独立 UVDoc 轻量单例**（TextImageUnwarping），同进程
 *   共存、与该开关无关——矫正端点恒定真正 unwarp，OCR 产物坐标不受影响。
 *
 * 可用性设计（与朝向 OCR 细化同构的「最佳努力」模式）：
 *   - 侧车不可达 / 超时 / 推理失败 → 返回 null，straightenImage 静默回落
 *     投影估计器兜底（#135 修复后保守拒动），主链路绝不抛错；
 *   - `OCR_RECTIFY=0` 一键关闭；超时 `OCR_RECTIFY_TIMEOUT_MS` 默认 90s
 *     （UVDoc CPU 实测 ~4.4s/页，留足大图与冷启动余量）。
 */

export interface RectifyResult {
  buffer: Buffer
  width: number
  height: number
  elapsed_ms: number
}

/** rectify 调用超时（ms）：UVDoc CPU ~4.4s/页，留足大图与冷启动余量 */
const RECTIFY_TIMEOUT_MS = Number(process.env.OCR_RECTIFY_TIMEOUT_MS ?? 90000)

/**
 * 调 3.x 侧车做 UVDoc 矫正。任何失败返回 null（调用方降级，不阻断主链路）。
 */
/**
 * 🔴 D-184：送 UVDoc 之前必须先给四周加白边（默认 4%）。
 *
 * 事故（思傅 2026-11-29 真机）：自动调正完成后「边框和边上文字被裁掉一部分」。
 * 实测（828×1061 纸面占满画面的页图，生产同一张图同一侧车）：
 *   直接送 → 输出 828×1061，内容边距 top6 / bottom0 / left0 / right15 —— 底部两行与左侧
 *            行首被推到画布外，字被切掉；这正是用户看到的现象。
 *   加 4% 白边再送 → 输出 912×1145，内容边距 top60/bottom39/left13/right67 —— 内容完整。
 *
 * 机理：UVDoc 是「文档展开」模型，把画面里**能看到的区域**当作文档本体铺满输出画布；
 * 纸面占满画面（无纸边）时它没有任何余量可借，最外一圈内容就被推到边界之外。
 * 给它一圈白边 = 给它安全余量，展开后内容落在画布内部。
 *
 * ⚠️ 为什么不「加 pad 再按比例裁回」：UVDoc 会把 pad 当作文档边距一起压缩（实测
 * 输出/输入比例 912/894≈1.02，非等比），按比例裁会把内容裁回去。直接保留 pad 区域，
 * 用户得到的是「整页 + 一圈白边」，绝不丢字（后续可用裁剪去掉白边）。
 *
 * 注：D-183 的 `keepFullCanvas` 只对「四角检测命中 / 手动四角」的 dewarp 路径生效；
 * 纸面占满画面时四角恒不命中、走本函数，那条修复对真实场景其实是空转 —— 本条才是
 * 「自动调正不裁边」在真实照片上的闭环。
 */
const RECTIFY_PAD_RATIO = Number(process.env.OCR_RECTIFY_PAD_RATIO ?? 0.04)

/** 给四周扩白边（UVDoc 安全余量），失败则原样返回。 */
async function padForRectify(buf: Buffer): Promise<{ buf: Buffer; pad: number }> {
  try {
    const meta = await sharp(buf).metadata()
    const longSide = Math.max(meta.width || 0, meta.height || 0)
    const pad = Math.max(8, Math.round(longSide * (Number.isFinite(RECTIFY_PAD_RATIO) ? RECTIFY_PAD_RATIO : 0.04)))
    const out = await sharp(buf)
      .extend({
        top: pad,
        bottom: pad,
        left: pad,
        right: pad,
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      })
      .png()
      .toBuffer()
    return { buf: out, pad }
  } catch (e) {
    console.warn('[image-rectify] 加白边失败，按原图送侧车：', (e as Error).message)
    return { buf, pad: 0 }
  }
}

/** 内容包围盒（灰度墨迹），只用于日志/回归观测，不参与判定 */
async function inkBox(buf: Buffer): Promise<{ top: number; bottom: number; left: number; right: number } | null> {
  try {
    const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true })
    const { width: w, height: h } = info
    const rows = new Array(h).fill(0)
    const cols = new Array(w).fill(0)
    for (let y = 0; y < h; y++) {
      const base = y * w
      for (let x = 0; x < w; x++) {
        if (data[base + x] < 120) {
          rows[y]++
          cols[x]++
        }
      }
    }
    const firstRow = rows.findIndex((c) => c >= 3)
    if (firstRow < 0) return null
    const lastRow = h - 1 - [...rows].reverse().findIndex((c) => c >= 3)
    const firstCol = cols.findIndex((c) => c >= 3)
    const lastCol = w - 1 - [...cols].reverse().findIndex((c) => c >= 3)
    return { top: firstRow, bottom: h - 1 - lastRow, left: firstCol, right: w - 1 - lastCol }
  } catch {
    return null
  }
}

export async function rectifyBySidecar(buf: Buffer): Promise<RectifyResult | null> {
  if (process.env.OCR_RECTIFY === '0') return null
  try {
    const client = getPpsv3Client()
    // D-184：先加白边，见上方事故档案
    const padded = await padForRectify(buf)
    const r = await getPpsv3Supervisor().withSidecar(async () => {
      return await Promise.race([
        client.rectify({ image_base64: padded.buf.toString('base64') }),
        new Promise<null>((_, reject) =>
          setTimeout(() => reject(new Error(`UVDoc 矫正超时（>${RECTIFY_TIMEOUT_MS}ms）`)), RECTIFY_TIMEOUT_MS),
        ),
      ])
    })
    if (!r?.rectified_image_base64) return null
    const out = Buffer.from(r.rectified_image_base64, 'base64')
    const meta = await sharp(out).metadata()
    // D-184 观测：输出内容边距应显著 > 0；任一边为 0 说明又被推到画布外（回归信号）
    const box = await inkBox(out)
    if (box) {
      const edge = Math.min(box.top, box.bottom, box.left, box.right)
      const line = `[image-rectify] UVDoc 输出 ${meta.width}x${meta.height}（pad ${padded.pad}px）内容边距 t${box.top}/b${box.bottom}/l${box.left}/r${box.right}`
      if (edge <= 0) console.warn(`${line} ⚠️ 有边贴到 0，可能仍被裁边（请核对白边是否生效）`)
      else console.log(line)
    }
    return {
      buffer: out,
      width: meta.width || r.width,
      height: meta.height || r.height,
      elapsed_ms: r.elapsed_ms,
    }
  } catch (e) {
    console.warn('[image-rectify] UVDoc 矫正失败（回落投影估计器）：', (e as Error).message)
    return null
  }
}
