/**
 * D-301：资料库「编辑内容」PDF 页面管理（合并原「添加图片到末尾」+「删除页」）。
 *
 * 页面列表统一描述「原 PDF 页 + 新加图片页」的最终页序：
 *   · kind='page'  → 原 PDF 的一页（page 为 1 基页码，path 为只读缩略图 URL）；
 *   · kind='image' → 新加的图片（已上传 purpose=temp，key 交给后端 arrange）。
 * 保存时 buildArrangePages 转成后端 edit-pdf(op='arrange') 的 pages 入参；
 * 这些纯函数不依赖 Taro，门禁可直接编译真跑（与多图合成同口径：一页一项、顺序即页序）。
 */

export interface ManagedPage {
  id: string
  kind: 'page' | 'image'
  /** kind='page'：原 PDF 的 1 基页码 */
  page?: number
  /** 缩略图 / 图片显示地址（原页为只读缩略图 URL；新图为上传返回 URL 或本地临时路径） */
  path: string
  /** kind='image'：已上传 temp 对象 key（保存时提交给后端） */
  key?: string
  name?: string
}

/** 被移除的页面（暂存区）：记下原位置，可点一下加回原位（与多图合成 D-064 同口径） */
export interface RemovedManagedPage extends ManagedPage {
  fromIndex: number
}

/** 与后端 edit-pdf(op='arrange') 的 pages[] 结构一致 */
export interface ArrangePagePayload {
  page?: number
  key?: string
}

/** 与后端 MAX_EDIT_PAGES 一致 */
export const MAX_DOC_MANAGE_PAGES = 200
/** 与后端单次 append / arrange 新图上限一致 */
export const MAX_DOC_ADDED_IMAGES = 20

/** 列表现状是否仍等于原始页序 1..total（没有增删、没有调序、没插新图） */
export function isOriginalPageOrder(pages: ManagedPage[], total: number): boolean {
  if (!Number.isInteger(total) || total < 1 || pages.length !== total) return false
  return pages.every((it, idx) => it.kind === 'page' && it.page === idx + 1)
}

/** 把当前页面列表转成后端 arrange 入参（原页 0 基 page；新图 key） */
export function buildArrangePages(pages: ManagedPage[]): ArrangePagePayload[] {
  return pages.map((it) => {
    if (it.kind === 'image') {
      if (!it.key) throw new Error('添加的图片尚未上传完成，请重试')
      return { key: it.key }
    }
    const page = Number(it.page)
    if (!Number.isInteger(page) || page < 1) throw new Error('原页码无效')
    return { page: page - 1 }
  })
}

export interface PageChangeSummary {
  added: number
  deleted: number
  reordered: boolean
  changed: boolean
}

/** 汇总页面改动（卡片摘要 + 是否触发 arrange） */
export function summarizePageChanges(pages: ManagedPage[], total: number): PageChangeSummary {
  const originalPages = pages.filter((it) => it.kind === 'page')
  const added = pages.length - originalPages.length
  const deleted = total > 0 ? Math.max(0, total - originalPages.length) : 0
  const seq = originalPages.map((it) => Number(it.page))
  const reordered = seq.some((p, i) => i > 0 && p < seq[i - 1])
  const changed = total > 0 ? !isOriginalPageOrder(pages, total) : added > 0 || reordered
  return { added, deleted, reordered, changed }
}

/** 页面列表对比（判断这次页面管理是否真的改了东西，用于清掉过期的批量预览） */
export function samePageList(a: ManagedPage[], b: ManagedPage[]): boolean {
  if (a.length !== b.length) return false
  return a.every((it, i) => {
    const o = b[i]
    return it.kind === o.kind && it.page === o.page && it.key === o.key && it.id === o.id
  })
}

/** 列表移动（长按拖拽 / ↑↓ 微调共用；与多图合成 moveItem 同口径） */
export function movePageItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return list
  const next = [...list]
  const [it] = next.splice(from, 1)
  next.splice(to, 0, it)
  return next
}
