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
 *   - 侧车不可达 / 超时 / 推理失败 → **返回带类型的失败结果**（D-235），
 *     straightenImage 回落投影估计器兜底（#135 修复后保守拒动），主链路绝不抛错；
 *   - 🔴 D-235：**降级不再静默**。快速失败（侧车未就绪 / 5xx / 空产出）会自动重试一次，
 *     仍失败则把 `code/reason/attempts` 透传到接口，由前端告知用户「本页未摆正、可能缺行」。
 *     历史事故：静默降级让「能识别的图」掉到「119 字符、中段丢失」而界面毫无提示。
 *   - `OCR_RECTIFY=0` 一键关闭（此时是 `disabled`，**不是故障**，不告知用户）；
 *     超时 `OCR_RECTIFY_TIMEOUT_MS` 默认 90s（UVDoc CPU 实测 ~4.4s/页，留足大图与冷启动余量）；
 *     重试 `OCR_RECTIFY_RETRY`（默认 1）、退避 `OCR_RECTIFY_RETRY_BACKOFF_MS`（600ms）、
 *     重试预算 `OCR_RECTIFY_RETRY_BUDGET_MS`（25s，超时类失败永不重试）。
 */

export interface RectifyResult {
  buffer: Buffer
  width: number
  height: number
  elapsed_ms: number
  /** D-235：实际尝试次数（>1 = 重试过；诊断与门禁用） */
  attempts?: number
}

/**
 * D-235：失败分类。⛔ 只用于后端判定重试与日志，**不可**直接当用户文案下发
 * （文案在 image.service 统一成「页面未能自动摆正 + 下一步」，不露侧车/HTTP 细节）。
 */
export type RectifyFailureCode =
  /** 显式关闭（OCR_RECTIFY=0）——不是故障，⛔ 不许当成"降级"告知用户 */
  | 'disabled'
  /** 侧车未能就绪（启动失败 / 探活失败 / 外部侧车不可达） */
  | 'not-ready'
  /** 单次调用超时（OCR_RECTIFY_TIMEOUT_MS） */
  | 'timeout'
  /** 侧车返回 5xx（推理会话坏了，重启能救 ⇒ 可重试） */
  | 'http'
  /** 侧车返回 4xx（请求本身有问题，重启无意义 ⇒ ⛔ 不重试） */
  | 'http-4xx'
  /** 200 但没有产出图（UVDoc 未产出 / 版本不匹配） */
  | 'empty'
  /** 其它异常（sharp/IO/编码） */
  | 'error'

export interface RectifyOutcome {
  ok: boolean
  result?: RectifyResult
  code?: RectifyFailureCode
  /** 内部可读的失败原因（可能含侧车返回体摘录），⛔ 不是用户文案 */
  reason?: string
  /** 实际尝试次数（关闭时为 0） */
  attempts: number
  elapsedMs: number
  /** 没有重试的原因（诊断用，⛔ 不上界面） */
  retrySkipped?: 'disabled' | 'non-retryable' | 'budget' | 'no-retry-left'
}

/** 追加重试次数（默认 1 次） */
const RECTIFY_RETRY = (() => {
  const n = Number(process.env.OCR_RECTIFY_RETRY ?? 1)
  return Number.isFinite(n) && n > 0 ? Math.min(3, Math.floor(n)) : 0
})()
/** 重试前退避（给侧车重启/自愈留出时间） */
const RECTIFY_RETRY_BACKOFF_MS = Number(process.env.OCR_RECTIFY_RETRY_BACKOFF_MS ?? 600)
/**
 * 重试预算：**只对「快速失败」重试**。
 *
 * 🔴 为什么必须有这道闸：微信 request 硬顶 55s（D-198）。rectify 单次超时上限已是 90s，
 *   一次超时 + 一次重试 = 180s，必然把整条链路拖死。故超时类失败**永不重试**；
 *   只有「很快就失败」（侧车刚被唤醒、连接被拒、200 空结果这类可自愈的）才值得再来一次。
 */
const RECTIFY_RETRY_BUDGET_MS = Number(process.env.OCR_RECTIFY_RETRY_BUDGET_MS ?? 25000)
/** 可重试的失败类型（超时**不在**其中，见上） */
const RETRYABLE: ReadonlySet<RectifyFailureCode> = new Set<RectifyFailureCode>(['not-ready', 'http', 'empty'])

/** 从侧车留痕的原因串里归类（client.rectify 内部吞异常，只留字符串） */
function classify(reason: string | null): RectifyFailureCode {
  if (!reason) return 'not-ready'
  if (/超时|timeout|TimeoutError|abort/i.test(reason)) return 'timeout'
  if (/HTTP\s*4|返回 HTTP 4/i.test(reason)) return 'http-4xx'
  if (/HTTP\s*5|返回 HTTP 5/i.test(reason)) return 'http'
  if (/缺少\s*rectified_image_base64|未产出/.test(reason)) return 'empty'
  return 'error'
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

/**
 * 🔴 D-235：UVDoc 矫正的**可诊断**入口（重试 + 失败分类），摆正链路应优先用这个。
 *
 * 背景（事故链）：`rectifyBySidecar` 旧实现「任何失败返回 null」，`image-dewarp` 拿到 null
 * 就 `catch → console.warn → 回落 deskew` —— 对弯曲/拍歪的图，deskew 完全无效
 * （实测 119 字符 vs UVDoc 378 字符），用户看到的就是「识别结果突然缺了中段」，
 * 界面上没有任何提示。本函数把「失败」变成**有类型、有次数、可举证**的结果。
 */
export async function rectifyBySidecarDetailed(buf: Buffer): Promise<RectifyOutcome> {
  const t0 = Date.now()
  if (process.env.OCR_RECTIFY === '0') {
    return { ok: false, code: 'disabled', attempts: 0, elapsedMs: 0, retrySkipped: 'disabled' }
  }
  const client = getPpsv3Client()
  // D-184：先加白边，见上方事故档案
  const padded = await padForRectify(buf)
  const maxAttempts = 1 + RECTIFY_RETRY
  let attempts = 0
  let last: { code: RectifyFailureCode; reason: string } | null = null
  let retrySkipped: RectifyOutcome['retrySkipped']

  while (attempts < maxAttempts) {
    attempts++
    try {
      // callbackRan：区分「侧车从未就绪（withSidecar 返回 null）」与「侧车回了但没产出」
      let callbackRan = false
      const r = await getPpsv3Supervisor().withSidecar(async () => {
        callbackRan = true
        return await Promise.race([
          client.rectify({ image_base64: padded.buf.toString('base64') }),
          new Promise<null>((_, reject) =>
            setTimeout(() => reject(new Error(`UVDoc 矫正超时（>${RECTIFY_TIMEOUT_MS}ms）`)), RECTIFY_TIMEOUT_MS),
          ),
        ])
      })
      if (!r?.rectified_image_base64) {
        if (!callbackRan) {
          last = { code: 'not-ready', reason: '侧车未就绪（启停/探活失败，withSidecar 返回 null）' }
        } else {
          const why = client.getLastRectifyError()
          // 回调跑过但没图：client 要么留了原因（HTTP/空产出），要么静默返回 null（防御）
          last = why
            ? { code: classify(why), reason: why }
            : { code: 'empty', reason: '侧车返回空结果（无 rectified_image_base64）' }
        }
      } else {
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
        const result: RectifyResult = {
          buffer: out,
          width: meta.width || r.width,
          height: meta.height || r.height,
          elapsed_ms: r.elapsed_ms,
          attempts,
        }
        return { ok: true, result, attempts, elapsedMs: Date.now() - t0 }
      }
    } catch (e) {
      const msg = String((e as Error)?.message ?? e)
      last = { code: classify(msg), reason: msg }
    }

    // 该不该再来一次
    if (!last || !RETRYABLE.has(last.code)) { retrySkipped = 'non-retryable'; break }
    if (attempts >= maxAttempts) { retrySkipped = 'no-retry-left'; break }
    if (Date.now() - t0 >= RECTIFY_RETRY_BUDGET_MS) { retrySkipped = 'budget'; break }
    console.warn(
      `[image-rectify] UVDoc 第 ${attempts} 次失败（${last.code}：${last.reason}），` +
        `${RECTIFY_RETRY_BACKOFF_MS}ms 后重试（预算 ${RECTIFY_RETRY_BUDGET_MS}ms，已用 ${Date.now() - t0}ms）`,
    )
    await new Promise((res) => setTimeout(res, Math.max(0, RECTIFY_RETRY_BACKOFF_MS)))
  }

  const code = last?.code ?? 'error'
  const reason = last?.reason ?? '未知失败'
  console.warn(`[image-rectify] UVDoc 矫正失败（${code}，尝试 ${attempts} 次，未重试原因 ${retrySkipped ?? 'n/a'}）：${reason}`)
  return { ok: false, code, reason, attempts, elapsedMs: Date.now() - t0, retrySkipped }
}

/**
 * 兼容旧签名（best-effort）：失败一律 null。
 *
 * ⚠️ D-235 起**摆正链路不再用这个**（它把失败原因丢掉，就是静默降级的源头），
 * 只保留给门禁/探针这类「只关心有没有产出」的调用方。
 */
export async function rectifyBySidecar(buf: Buffer): Promise<RectifyResult | null> {
  const o = await rectifyBySidecarDetailed(buf)
  return o.ok ? o.result ?? null : null
}
