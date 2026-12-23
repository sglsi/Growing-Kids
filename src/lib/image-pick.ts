/**
 * D-310（模块化整改第 3 项 / P0-4）：图片选择入口统一（闸门 → 选图 → 口径 → 取证）。
 *
 * 背景（《模块化差距排查分析报告-20261223》P0-4）：
 *   `chooseMedia` / `chooseImage` 在 6 个页面/组件各写一份
 *   `guardPolicy → guardPrivacy → Taro.chooseMedia({ count, mediaType, sourceType, sizeType }) →
 *    过滤 → logImageEntry → 上传`，只有 count / sizeType / 取证名不同；
 *   `normalizeEntryImage`（D-202 入口 1600 归一）只有识别页在调。
 *   后果：入口口径（原图/压缩图、最大张数、失败提示、超限跳过）散落 6 个文件，
 *   新增入口要照抄 20~30 行并自己保证闸门顺序。
 *
 * 共享边界（§4.3 P0-4）：
 *   - 本模块只统一「流程壳」：两道闸门串行、choose 调用、可选 1600 归一、B-1 取证、失败收口；
 *   - **分辨率策略不进默认值**：`sizeType` 必须由调用方显式传入
 *     （识别/打印轨 `['original']`；记忆页 `['compressed']`；资料库单图/题答分传沿用压缩档）；
 *   - 上传（purpose / archive_to / folder / 建条目）与业务状态全部留在调用页。
 *
 * ⛔ 不要把某一页的口径做成默认值；⛔ 页面再直接写 guardPolicy + guardPrivacy + chooseMedia 模板。
 */
import Taro from '@tarojs/taro'
import { guardPolicy } from '@/services/policy-gate'
import { guardPrivacy, reportChooseFail } from '@/utils/privacy'
import { logImageEntry, type ImageEntryTrack } from '@/lib/image-entry-log'
import { normalizeEntryImage, ENTRY_MAX_SIDE } from '@/lib/image-entry'

export interface PickedImageFile {
  /** chooseMedia 原生给的临时路径（归一前） */
  tempFilePath: string
  size?: number
  width?: number
  height?: number
  fileType?: string
  name?: string
}

export interface PickedImage extends PickedImageFile {
  /**
   * 入口最终交给业务的本地路径：
   * `normalize: 'entry1600'` 时是归一后的副本路径（P-079 唯一副本）；
   * 否则与 `tempFilePath` 相同。业务/编辑器必须用 `path`，⛔ 回头拿未归一的 `tempFilePath`。
   */
  path: string
}

export interface PickImagesOptions {
  /** 两道闸门的动作名（默认 '选择图片'；文案沿用原调用） */
  action?: string
  /** 本次最多选几张（调用处按业务算好：1 / 剩余名额 / 9） */
  count: number
  /** 显式分辨率档：打印/识别轨 ['original']；记忆页 ['compressed'] */
  sizeType: Array<'original' | 'compressed'>
  /** 选图来源（默认 ['camera', 'album']；library 历史为 ['album', 'camera']） */
  sourceType?: Array<'album' | 'camera'>
  /** 选图 API：'media'（默认，Taro.chooseMedia）| 'image'（资料库单图沿用 chooseImage） */
  api?: 'media' | 'image'
  /** B-1 取证分轨：print / recognize / other */
  track?: ImageEntryTrack
  /** B-1 取证件名（调用处唯一，便于真机 grep 是谁选的图） */
  logTag: string
  /** 入口归一：'entry1600' 仅识别轨（P-079）；默认 'none'（打印轨原图直传 / 记忆页压缩档） */
  normalize?: 'entry1600' | 'none'
  /** 归一失败/取证日志里的 tag（缺省用 logTag） */
  normalizeTag?: string
  /** 过滤 tempFiles（如 doc-editor 只要 fileType === 'image'） */
  accept?: (f: PickedImageFile) => boolean
  /** 失败兜底提示（reportChooseFail 第三参；取消/隐私未声明仍按统一归因，不弹此文案） */
  failHint?: string
  /** 是否打 B-1 入口尺寸取证日志（默认 true） */
  log?: boolean
}

export interface PickImagesResult {
  /** 过滤 + （可选）归一后的文件；`path` 是入口最终路径 */
  files: PickedImage[]
  /** 原始选到的数量（含被 accept 过滤掉的） */
  rawCount: number
}

/**
 * 统一的图片选择入口：双闸门（政策同意 → 平台授权）→ 选图 → 过滤 → 归一 → 取证。
 * 用户取消 / 闸门未过 / 选图失败均返回 `null`（失败已按统一归因提示，不再抛到调用页）。
 */
export async function pickImages(o: PickImagesOptions): Promise<PickImagesResult | null> {
  const action = o.action ?? '选择图片'
  // GK-23-24：监护人同意（业务）→ 平台授权（基础库），两道闸门必须串行。
  // 未授权时 chooseMedia 会被基础库挂起（既不成功也不失败）⇒ 必须前置。
  if (!(await guardPolicy(action))) return null
  if (!(await guardPrivacy(action))) return null

  const sourceType = o.sourceType ?? ['camera', 'album']
  try {
    let raw: PickedImageFile[]
    if (o.api === 'image') {
      const res = await Taro.chooseImage({
        count: o.count,
        sourceType,
        sizeType: o.sizeType,
      })
      raw = ((res.tempFiles || []) as unknown as Array<Record<string, unknown>>).map((f) => ({
        tempFilePath: String(f.tempFilePath ?? f.path ?? ''),
        size: Number(f.size) || undefined,
        width: Number(f.width) || undefined,
        height: Number(f.height) || undefined,
        name: typeof f.name === 'string' ? f.name : undefined,
      }))
    } else {
      const res = await Taro.chooseMedia({
        count: o.count,
        mediaType: ['image'],
        sourceType,
        sizeType: o.sizeType,
      })
      raw = ((res.tempFiles || []) as unknown as Array<Record<string, unknown>>).map((f) => ({
        tempFilePath: String(f.tempFilePath ?? ''),
        size: Number(f.size) || undefined,
        width: Number(f.width) || undefined,
        height: Number(f.height) || undefined,
        fileType: typeof f.fileType === 'string' ? f.fileType : undefined,
        name: typeof f.name === 'string' ? f.name : undefined,
      }))
    }

    const rawCount = raw.length
    const accepted = (o.accept ? raw.filter(o.accept) : raw).filter((f) => !!f.tempFilePath)
    if (!accepted.length) return { files: [], rawCount }

    let files: PickedImage[] = accepted.map((f) => ({ ...f, path: f.tempFilePath }))
    if (o.normalize === 'entry1600') {
      // P-079 / D-202：入口取原图后一次性压到 1600；之后的预览/几何/OCR/保存共用这一份
      const tag = o.normalizeTag || o.logTag
      const normalized: PickedImage[] = []
      for (const f of files) {
        const entry = await normalizeEntryImage(f.tempFilePath, ENTRY_MAX_SIDE, tag)
        normalized.push({ ...f, path: entry.path })
      }
      files = normalized
    }

    if (o.log !== false) {
      // B-1 取证：记的是**最终入口路径**与显式 sizeType（识别轨标 original→1600）
      const label = o.normalize === 'entry1600' ? `original→${ENTRY_MAX_SIDE}` : o.sizeType.join(',')
      void logImageEntry(o.track ?? 'print', o.logTag, files, label)
    }
    return { files, rawCount }
  } catch (e) {
    // 取消不提示；隐私未声明/其它按统一归因（调用页可用 failHint 保留自己的文案）
    reportChooseFail(e, action, o.failHint)
    return null
  }
}
