/**
 * D-278（思傅 2026-12-18 平板新用户实测报障）：整卷识别「图片随文字一起存入收件箱」的两处纯逻辑。
 *
 * 背景：`/api/ocr/recognize-exam`（整卷 OCR）只回文字，`question_image_keys` 恒为空数组；
 * 前端把识别结果 `存入收件箱` 时按 `d.question_image_keys || []` 写 `content.question_images`
 * ⇒ 题目只有题干、没有原图，详情页「＋ 从题面图裁图」报「本题没有题面图」，后续没法从原图裁插图。
 *
 * 这里抽成**零依赖纯函数**（Node 门禁可单编直跑，不依赖 Taro）：
 *   - `attachSourceImageKeys`：整卷识别结果缺少题面图 key 时，补上本次上传的那张来源图 key；
 *   - `collectDocxImages`：「另存 Word」把两类图片 key 按序合并成 `images`，同一 key 全卷只嵌首次出现
 *     （整卷识别把同一张整页原图挂给每道题，不去重会 N 道题把整页原图重复印 N 遍）。
 */

type ImageKeyCarrier = {
  question_image_keys?: string[]
  answer_image_keys?: string[]
}

/**
 * 给缺少题面图 key 的识别结果补上来源图 key（已有 key 的保持不变，如题答分传/切块流程）。
 * 空 key 时原样返回——宁可不挂图，也不写进一个空字符串污染 `question_images`。
 * D-283 / P-124（多图/多页）：第二个参数可为 key 数组（下标 = page_index），每题挂自己那页的来源图；
 * 页面下标缺 key 时该题不挂（不拿别的页图顶替）。
 */
export function attachSourceImageKeys<T extends { question_image_keys?: string[]; page_index?: number }>(
  items: T[],
  key: string | string[],
): T[] {
  if (Array.isArray(key)) {
    if (!key.length) return items
    return items.map((it) => {
      if (it.question_image_keys && it.question_image_keys.length) return it
      const piRaw = Number(it.page_index ?? 0)
      const pi = Number.isFinite(piRaw) && piRaw >= 0 ? Math.floor(piRaw) : 0
      const k = (key[pi] || '').trim()
      return k ? { ...it, question_image_keys: [k] } : it
    })
  }
  const k = (key || '').trim()
  if (!k) return items
  return items.map((it) => (
    it.question_image_keys && it.question_image_keys.length
      ? it
      : { ...it, question_image_keys: [k] }
  ))
}

/**
 * 「另存 Word」的逐题图片列表：`question_image_keys` 在前、`answer_image_keys` 在后，
 * 去空 + 同一 key 全卷只嵌首次出现位置（保持题序与卷内相对顺序）。
 */
export function collectDocxImages(src: Array<ImageKeyCarrier & { images?: string[] }>): string[][] {
  const seen = new Set<string>()
  return src.map((d) => {
    const out: string[] = []
    for (const raw of [...(d.question_image_keys || []), ...(d.answer_image_keys || [])]) {
      const k = (raw || '').trim()
      if (!k || seen.has(k)) continue
      seen.add(k)
      out.push(k)
    }
    return out
  })
}

/** 合并多道题时两个 key 数组去重（整卷识别每题同一张来源图，合并后不能存两遍同一张） */
export function dedupeImageKeys(keys: Array<string | undefined | null>): string[] {
  return Array.from(new Set(keys.map((k) => (k || '').trim()).filter((k): k is string => !!k)))
}
