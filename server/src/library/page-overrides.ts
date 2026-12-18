/**
 * D-280 / P-121：预览效果里的「单页手动调整」覆盖表（纯函数，零 Nest 依赖，便于门禁直跑）。
 *
 * 前端在合成预览 / 批量编辑预览里点开某一页，经图片编辑器（旋转/裁剪/调整等）得到
 * 一张本地成品图并上传为 `purpose=temp` 对象；提交最终任务时带
 * `page_keys: Array<{ index: number; key: string }>`（index 为 0 基页序）。
 * 后端把该页直接替换为这张已处理好的图（不再套预设），其余页仍按批量效果生成。
 *
 * ⛔ 只接受本项目上传链路的对象 key（内容寻址 hash，不可枚举；挡 `../`、绝对路径）；
 * ⛔ 页码必须落在当前资料页数范围内且不可重复——任何一条不合法都整体拒绝（fail-closed）。
 */

/** 与 D-063 一致的对象 key 白名单（内容寻址 hash） */
export const OVERRIDE_KEY_RE = /^(?:tmp|blobs|raw)\/[A-Za-z0-9._/-]+$/

export interface PageOverrideItem {
  /** 0 基页序（= 合成图片顺序 / PDF 页序） */
  index: number
  /** 已上传的成品页对象 key（purpose=temp） */
  key: string
}

export type ParsePageOverridesResult =
  | { ok: true; keys: Map<number, string> }
  | { ok: false; error: string }

/**
 * 解析并校验 `page_keys`。未传/undefined/null/空数组 → 空表（合法，表示没有手动调整页）。
 */
export function parsePageOverrides(
  raw: unknown,
  pageCount: number,
  maxPages = 20,
): ParsePageOverridesResult {
  const keys = new Map<number, string>()
  if (raw === undefined || raw === null) return { ok: true, keys }
  if (!Array.isArray(raw)) return { ok: false, error: 'page_keys 必须是数组' }
  if (raw.length > maxPages) return { ok: false, error: `手动调整页最多 ${maxPages} 页` }
  for (const item of raw) {
    const rec = (item && typeof item === 'object' ? item : {}) as { index?: unknown; key?: unknown }
    const index = typeof rec.index === 'number' ? rec.index : Number(rec.index)
    const key = rec.key
    if (!Number.isInteger(index) || index < 0 || index >= pageCount) {
      return { ok: false, error: '手动调整页的页码超出范围' }
    }
    if (typeof key !== 'string' || !OVERRIDE_KEY_RE.test(key) || key.includes('..')) {
      return { ok: false, error: '手动调整页图片无效，请重新调整该页' }
    }
    if (keys.has(index)) return { ok: false, error: '同一页只能提交一份手动调整结果' }
    keys.set(index, key)
  }
  return { ok: true, keys }
}
