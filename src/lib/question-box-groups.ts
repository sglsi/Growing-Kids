/**
 * D-281 / P-122：「自动分题」页分题框分组纯函数（零依赖，可被门禁直接离线跑）。
 *
 * 后端 `recognize-exam` 同趟下发：同一道题（含各小题）的全部 items 拿到**相同坐标**的 box；
 * 未定位到的题没有 box。前端据此按坐标把成员归组：一个框 = 一道题（含各小题）= 一个序号。
 *  - `buildDraftBoxGroups`：草稿列表 → 分题框组（按首次出现顺序；无 box 的题不参与，不编框）
 *  - `boxToCropRect`：页像素框 + 页尺寸 → /api/image/crop-box 的归一化框（0~1）
 *  - `circledNumber`：序号 1→①…20→⑳，超出退回阿拉伯数字
 */

export interface BoxRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface DraftBoxGroup {
  /** 组内首个成员在 drafts 中的下标（代表题，也是滚动/定位锚点） */
  root: number
  /** 组内全部成员下标（含大题与其各小题），升序 */
  members: number[]
  box: BoxRect
}

export interface PageDim {
  w: number
  h: number
}

export function isValidBox(box: unknown): box is BoxRect {
  if (!box || typeof box !== 'object') return false
  const b = box as Record<string, unknown>
  const nums = [b.x0, b.y0, b.x1, b.y1].map((v) => Number(v))
  if (nums.some((v) => !Number.isFinite(v))) return false
  const [x0, y0, x1, y1] = nums
  return x1 > x0 && y1 > y0
}

export function buildDraftBoxGroups<T extends { box?: unknown }>(items: T[]): DraftBoxGroup[] {
  const groups: DraftBoxGroup[] = []
  const byKey = new Map<string, number>()
  ;(items || []).forEach((it, idx) => {
    if (!isValidBox(it.box)) return
    const box: BoxRect = {
      x0: Number(it.box.x0),
      y0: Number(it.box.y0),
      x1: Number(it.box.x1),
      y1: Number(it.box.y1),
    }
    const key = `${box.x0},${box.y0},${box.x1},${box.y1}`
    const hit = byKey.get(key)
    if (hit !== undefined) {
      groups[hit].members.push(idx)
      return
    }
    byKey.set(key, groups.length)
    groups.push({ root: idx, members: [idx], box })
  })
  return groups
}

/** 页像素框 → 归一化裁剪框（夹紧到页内；页尺寸/框无效返回 null，调用方提示不裁） */
export function boxToCropRect(
  box: BoxRect,
  page?: PageDim,
): { x: number; y: number; w: number; h: number } | null {
  if (!page || !(page.w > 0) || !(page.h > 0)) return null
  if (!isValidBox(box)) return null
  const x0 = Math.max(0, Math.min(page.w, box.x0))
  const y0 = Math.max(0, Math.min(page.h, box.y0))
  const x1 = Math.max(0, Math.min(page.w, box.x1))
  const y1 = Math.max(0, Math.min(page.h, box.y1))
  if (x1 - x0 < 1 || y1 - y0 < 1) return null
  return {
    x: x0 / page.w,
    y: y0 / page.h,
    w: (x1 - x0) / page.w,
    h: (y1 - y0) / page.h,
  }
}

/**
 * D-282 / P-123（P2 手动纠框）：拖框体移动 —— 保持宽高、按页像素位移，夹紧页内。
 * 非法框 / 无效页尺寸原样返回（调用方再兜底校验）。
 */
export function moveBoxBy(box: BoxRect, dx: number, dy: number, page: PageDim): BoxRect {
  if (!isValidBox(box) || !page || !(page.w > 0) || !(page.h > 0)) return { ...box }
  const w = Math.round(box.x1 - box.x0)
  const h = Math.round(box.y1 - box.y0)
  const x0 = Math.max(0, Math.min(Math.max(0, page.w - w), Math.round(box.x0 + dx)))
  const y0 = Math.max(0, Math.min(Math.max(0, page.h - h), Math.round(box.y0 + dy)))
  return { x0, y0, x1: x0 + w, y1: y0 + h }
}

/**
 * D-282 / P-123（P2 手动纠框）：拖角改大小后的归整 —— 四边夹紧页内、反向拖动自动纠正、
 * 最小边限制（防止拖成退化框；与 wrongq-box-editor 的 fit 同口径）。
 */
export function fitAdjustedBox(box: BoxRect, page: PageDim, minSide = 12): BoxRect {
  if (!box || !page || !(page.w > 0) || !(page.h > 0)) return { ...box }
  const clampV = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  let x0 = clampV(Math.round(box.x0), 0, page.w)
  let y0 = clampV(Math.round(box.y0), 0, page.h)
  let x1 = clampV(Math.round(box.x1), 0, page.w)
  let y1 = clampV(Math.round(box.y1), 0, page.h)
  if (x1 < x0) {
    const t = x0
    x0 = x1
    x1 = t
  }
  if (y1 < y0) {
    const t = y0
    y0 = y1
    y1 = t
  }
  const minW = Math.min(Math.max(1, Math.round(minSide)), Math.max(1, Math.round(page.w)))
  const minH = Math.min(Math.max(1, Math.round(minSide)), Math.max(1, Math.round(page.h)))
  if (x1 - x0 < minW) {
    x1 = Math.min(page.w, x0 + minW)
    x0 = Math.max(0, x1 - minW)
  }
  if (y1 - y0 < minH) {
    y1 = Math.min(page.h, y0 + minH)
    y0 = Math.max(0, y1 - minH)
  }
  return { x0, y0, x1, y1 }
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'

export function circledNumber(n: number): string {
  if (Number.isInteger(n) && n >= 1 && n <= CIRCLED.length) return CIRCLED[n - 1]
  return String(n)
}
