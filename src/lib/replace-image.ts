/**
 * D-310（模块化整改第 3 项 / P1-2）：编辑器/裁剪结果替换规则（纯逻辑收口）。
 *
 * 背景（《模块化差距排查分析报告-20261223》P1-2）：
 *   「编辑器返回 → 替换题图/答案图/存为母卷」在 detail / index / subject / recognize /
 *   answer-editor 有多套变体（`handleEditorConfirm` 三个同名实现 + detail 变体 + recognize slot 变体），
 *   历史上「只换 file_key 没换 thumb_key 导致列表仍显示旧图」「CropUploaded 被二次上传覆盖高分 original」
 *   反复出现。
 *
 * 共享边界（§4.3 P1-2）——只抽三条真机规则，**不设单边通用实现**：
 *   1) `CropUploaded`（编辑器/后端高分直裁已入库，含高分 original）⇒ 直接复用 key，
 *      ⛔ 绝不再 `uploadImage`；
 *   2) 只有本地临时路径（`string`）才走上传输；
 *   3) 换 `file_key` 必须同步换 `thumb_key`（成对替换，没给 thumb_key 显式置 null 回退主图）。
 *
 * API 调用后的业务副作用（recognize 的裁图缓存/aiSeq/slot 回填；detail 按 URL 找下标与 toast；
 * index/subject 的 load 参数与 D-286 另存母卷）全部留在调用页/hook。
 */
import { uploadImage, type CropUploaded, type UploadOpts } from '@/services/api'

/** 已入库/可复用的编辑结果（P-073 / S1b） */
export interface ResolvedEditorImage {
  key: string
  url: string
  thumb_key?: string
  thumb_url?: string
}

/**
 * 编辑器/裁剪结果归一：
 * - `string` = 本地临时路径 ⇒ 才 `uploadImage(result, { purpose, ...uploadOpts })`；
 * - `CropUploaded` = 已入库成品（含 thumb_*）⇒ 原样复用，零网络请求。
 */
export async function resolveCropResult(
  result: string | CropUploaded,
  purpose: 'attach' | 'save' = 'attach',
  uploadOpts?: UploadOpts,
): Promise<ResolvedEditorImage> {
  if (typeof result === 'string') {
    const up = await uploadImage(result, { purpose, ...(uploadOpts || {}) })
    return { key: up.key, url: up.url, thumb_key: up.thumb_key, thumb_url: up.thumb_url }
  }
  return { key: result.key, url: result.url, thumb_key: result.thumb_key, thumb_url: result.thumb_url }
}

/** 原位替换 key 数组里的第 index 项（其它位置/顺序不动；不改入参） */
export function replaceImageKeyAt(
  keys: readonly string[] | undefined,
  index: number,
  key: string,
): string[] {
  return (keys || []).map((k, i) => (i === index ? key : k))
}

/**
 * 按签名 URL 反查下标后原位替换（detail 的题面图/解答图分支：URL 与 key 数组同序）。
 * 找不到（下标越界/未匹配）返回 null，由调用页抛自己的错误文案。
 */
export function replaceImageKeyByUrl(
  urls: readonly string[] | undefined,
  keys: readonly string[] | undefined,
  url: string,
  key: string,
): string[] | null {
  const list = urls || []
  const arr = keys || []
  const idx = list.indexOf(url)
  if (idx < 0 || idx >= arr.length) return null
  return replaceImageKeyAt(arr, idx, key)
}

/**
 * 图片条目（kind='image'）原位换图补丁：
 * `file_key` 与 `thumb_key` 必须成对换（没给 thumb_key 显式置 null，让列表回退主图，绝不留旧缩略图）。
 */
export function timelineImagePatch(up: { key: string; thumb_key?: string | null }): {
  file_key: string
  thumb_key: string | null
} {
  return { file_key: up.key, thumb_key: up.thumb_key || null }
}
