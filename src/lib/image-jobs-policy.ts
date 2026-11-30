/**
 * P-076 / D-199：图像处理「走 jobs 轮询」还是「走同步请求」的**唯一判据**。
 *
 * 为什么单独一个零依赖文件：
 * 1. 通道选择是安全边界——漏接 x2 / auto 就继续撞微信 60s 硬顶；接多了会把已经
 *    秒级的 S3 四档白白拖慢 1~2s。必须能 tsc 单编**真跑**（M149 A 组），
 *    而不是靠正则去猜组件里写了什么。
 * 2. 灰度开关默认 on、脏值回落默认——与 `editorBackendExport` 同范式，
 *    但语义独立：那个管「后端导出」，这个管「异步等待」。
 *
 * ⚠️ 零依赖（只 import 同为纯函数的 image-request-policy），供 verify 直接单编。
 */

import { IMAGE_TIMEOUT_MESSAGE } from './image-request-policy'

/**
 * 灰度开关（设备级，面客不加 UI）。
 *
 * 【默认 on】P-076 Q2：与 `editorBackendExport` 一致——发版即生效，出问题用
 *   开发者工具 Storage 把它设为布尔 `false` 免发版回滚到同步路径（含 55s 止血）。
 * 【语义】只决定「这次请求怎么等」，**不决定处理不处理**；两条通道调的是同一个
 *   `imageService`，`verify_ocr` 守门完全一致。
 */
export const IMAGE_JOBS_FLAG_KEY = 'gk_flag_image_jobs'
export const IMAGE_JOBS_DEFAULT = true

/** 脏值（字符串 'false' / null / 数字）一律回落 fallback，不猜用户意图 */
export function resolveImageJobsFlag(raw: unknown, fallback: boolean = IMAGE_JOBS_DEFAULT): boolean {
  return typeof raw === 'boolean' ? raw : fallback
}

export interface ShouldUseImageJobInput {
  /** 本次动作（`auto` / `enhance` / `erase` / `erase_v2`） */
  action: string
  /** enhance 专用：1 = 不放大（S3 四档），2 = 高清扩展 */
  sr_scale?: number
  /** 灰度开关的**已解析**值；`false` 即回同步路径 */
  enabled?: boolean
}

/**
 * 是否走 jobs。
 *
 * - 开关关闭 ⇒ 恒 `false`（回同步路径，行为等价于 D-199 之前）
 * - `auto` ⇒ 恒 `true`：朝向判定子进程预算 120s（`OCR_TOOL_TIMEOUT_MS`）+ UVDoc
 *   侧车矫正，单条连接扛不住。**手动四角也走**——四角之前先跑朝向判定，
 *   只接「无四角」分支会留下一条看起来快、实际可能卡住的路径。
 * - `enhance` 且 `sr_scale === 2` ⇒ `true`：超分 + 两次串行 OCR 校验。
 * - `enhance` 且 `sr_scale === 1`（S3 四档）⇒ `false`：P-075 后已是秒级，接了只多等。
 * - 其它动作（erase / erase_v2）⇒ `false`：去手写有独立 mask 通道，本提案不接管。
 */
export function shouldUseImageJob(input: ShouldUseImageJobInput): boolean {
  if (input.enabled === false) return false
  if (input.action === 'auto') return true
  if (input.action === 'enhance') return input.sr_scale === 2
  return false
}

/**
 * 任务失败文案的**归一化**：把带内部阈值的错误换成 D-131 人话。
 *
 * 背景：`runJob` 会把后端 `error` 字段原样抛出，其中超时类文案形如
 * 「任务超时（超过 240 秒未完成），请重试」或「处理时间过长，已停止等待」——
 * 240 秒是内部预算，D-131 明令不得暴露给用户。
 *
 * 归一化后的 message 恰好等于 `IMAGE_TIMEOUT_MESSAGE`，于是 `handleAi` 现有的
 * `isImageTimeoutError()` 分支会自然命中，**不需要给异步路径再写一套弹窗**。
 *
 * ⚠️ 只做文案归一，不吞异常：非超时错误原样返回，交给既有 `showAiErrorDetail`
 *    展示技术详情（诊断需要，且那是失败弹窗不是面客提示）。
 */
const JOB_TIMEOUT_PATTERNS: ReadonlyArray<RegExp> = [
  /任务超时/,
  /已停止等待/,
  /处理时间过长/,
]

export function toImageJobError(raw: unknown): unknown {
  const msg = (raw as { message?: unknown })?.message
  const text = typeof msg === 'string' ? msg : String(raw ?? '')
  if (JOB_TIMEOUT_PATTERNS.some((re) => re.test(text))) {
    return new Error(IMAGE_TIMEOUT_MESSAGE)
  }
  return raw instanceof Error ? raw : new Error(text || '处理失败，请重试')
}
