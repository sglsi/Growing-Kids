/**
 * P-075 / D-198：图片处理请求的**超时口径**与 **OCR 守门快速通道**策略。
 *
 * 为什么单独一个文件（而不是散在 api.ts / image-editor.tsx）：
 * 1. 微信 `wx.request` 的超时**默认与最大都是 60s**，这是平台硬顶，业务侧调不大。
 *    旧实现把 `withTimeout(..., 180000)` 这个纯 JS `setTimeout` 当成了网络超时，
 *    `Network.request` 又没给 `Taro.request` 传 `timeout` ⇒ socket 在 60s 无声断开，
 *    JS 层还假装能等 180s（假保险丝）。而且注释写「默认 90s」、实参 180000、
 *    错误文案「（90s）」，三处口径互相矛盾。
 * 2. `verify_ocr:false` 是后端**早已存在**的契约（image.types.ts），但前端从未接通。
 *    这个开关会关掉「宁可不处理，不能处理坏」的自动回退，必须由**三条件硬闸**
 *    收在一个可单编真跑的地方，防止后来某个调用方「顺手关一下守门」把 x2 也带进去。
 *
 * ⚠️ 零依赖、纯函数，供 `server/scripts/verify/` 直接 tsc 单编真跑（M148），
 *    不是只做正则匹配。
 */

/** 微信 `wx.request` 超时硬顶（平台事实；`src/services/jobs.ts` 文件头同源记录） */
export const WX_REQUEST_HARD_TIMEOUT_MS = 60_000

/**
 * 图片处理显式超时：比硬顶留 5s 给 loading 收尾与弹窗。
 * 🔴 这不是「把 60s 天花板抬高」，只是让失败**提前明确发生**。真正绕开硬顶
 *    仍需 `POST /api/jobs` 的 image 分支（后端目前无该 JobType，本提案不做）。
 */
export const IMAGE_REQUEST_TIMEOUT_MS = 55_000

/**
 * 超时的**面客**提示。D-131 / P-074 R2：
 *  - 不露阈值、一致性、OCR、识别率、HTTP、statusCode、秒数；
 *  - 不复用 D-150 的「文字不易识别」——超时的真实含义是「这次没处理完」，
 *    服务端可能仍在处理，说「文字不易识别」等于把服务侧耗时甩锅给用户的照片。
 * 该常量同时作为 `withTimeout` 的 reject 文案与 `isImageTimeoutError()` 的判据，
 * 保证「抛出」和「识别」不会各写一份字符串。
 */
export const IMAGE_TIMEOUT_MESSAGE = '这张图暂时没能处理完，已保留原图。可以稍后再试，或换更轻的处理。'

export interface VerifyOcrFlagInput {
  action: string
  /** 仅 1（不放大）允许走快速通道；2 = 高清扩展，守门必须保留 */
  sr_scale?: number
  /** 调用点必须**显式**写 `false`；缺省 / true / 脏值一律不跳 */
  verify_ocr?: boolean
}

/**
 * 解析本次图片请求的超时毫秒数。
 * - 缺省 / 非法（NaN、Infinity、≤0、非 number）⇒ 回落 55s；
 * - 任何更大的入参一律 **clamp 到 55s**（不能让调用方把值又抬回 180s）；
 * - 更小的入参保留（调用方主动缩短不受限），但钳在 [1, 55s]，**绝不返回 0**
 *   （`Math.floor(0.5)` 会得到 0，拿去当 `Taro.request` 的 timeout 等于立刻超时）。
 *
 * 返回值同时用于 `Taro.request({timeout})` 与 JS 层 `withTimeout`，两者同值。
 */
export function resolveImageRequestTimeout(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return IMAGE_REQUEST_TIMEOUT_MS
  return Math.max(1, Math.min(Math.floor(raw), IMAGE_REQUEST_TIMEOUT_MS))
}

/**
 * 三条件硬闸：**只有** `action==='enhance' && sr_scale===1 && verify_ocr===false`
 * 才返回 `false`（透传给后端跳过两次 OCR 一致性校验），其余一律 `undefined`
 * （让后端按默认 `IMG_OCR_VERIFY` 决定，fail-closed）。
 *
 * 适用范围（P-075 D1）：P-073 S3 四档基础模式 `bw/gray/brighten/enhance` 确认，
 * 特征是「用户已看过本地预览并主动选档」+「sr_scale=1 不放大、不重采样」。
 * ⛔ x2 高清扩展（`runEnhance`）会真实改变像素，**守门一字不动**。
 */
export function resolveVerifyOcrFlag(input: VerifyOcrFlagInput): boolean | undefined {
  if (input.action !== 'enhance') return undefined
  if (input.sr_scale !== 1) return undefined
  if (input.verify_ocr !== false) return undefined
  return false
}

/** 只认 `withTimeout` 抛出的那一个常量文案，不按「超时」二字模糊匹配 */
export function isImageTimeoutError(e: unknown): boolean {
  return e instanceof Error && e.message === IMAGE_TIMEOUT_MESSAGE
}
