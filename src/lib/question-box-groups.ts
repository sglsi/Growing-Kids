/**
 * D-281 / P-122 + D-282 / P-123 + D-283 / P-124：「自动分题」/「错题圈定」/「题号提取」
 * 三处面板叠加层的**唯一坐标与命中口径**（零依赖纯函数，可被门禁直接离线跑）。
 *
 * 后端 `recognize-exam` 同趟下发：同一道题（含各小题）的全部 items 拿到**相同坐标**的 box；
 * 未定位到的题没有 box。前端据此按坐标把成员归组：一个框 = 一道题（含各小题）= 一个序号。
 *  - `buildDraftBoxGroups`：草稿列表 → 分题框组（按页 + 坐标归组；无 box 的题不参与，不编框）
 *  - `boxToCropRect` / `boxToRect01`：页像素框 + 页尺寸 → 归一化框（0~1）
 *  - `rect01ToBox`：归一化框 → 页像素框（题号提取 ↔ 自动分题 两套坐标的桥）
 *  - `moveBoxBy` / `fitAdjustedBox`：纠框位移与夹紧（自动分题、错题圈定共用）
 *  - `hitBoxCorner` / `boxContainsPoint`：角点与框内命中（错题圈定与自动分题共用）
 *  - `circledNumber`：序号 1→①…20→⑳，超出退回阿拉伯数字
 */

export interface BoxRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 兼容错题圈定（wrongq-box-editor）的旧命名：页像素框 */
export type PageBox = BoxRect

/** 归一化裁剪框（0~1，相对页面图） */
export interface Rect01 {
  x: number
  y: number
  w: number
  h: number
}

export type BoxCorner = 'tl' | 'tr' | 'bl' | 'br'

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

/**
 * D-283 / P-124：按页 + 坐标归组。
 * 多图/多页时不同页可能拿到相同页像素坐标（如两页都是同版式），必须把 page_index 算进分组键，
 * 否则会把两页的两道题并成一组（同框同序号）。传 pageIndex 时只取该页的题（返回的 members 仍是
 * 草稿全局下标，便于对草稿数组直接操作）。
 */
export function buildDraftBoxGroups<T extends { box?: unknown; page_index?: number }>(
  items: T[],
  pageIndex?: number,
): DraftBoxGroup[] {
  const groups: DraftBoxGroup[] = []
  const byKey = new Map<string, number>()
  ;(items || []).forEach((it, idx) => {
    if (!isValidBox(it.box)) return
    const piRaw = Number(it.page_index ?? 0)
    const pi = Number.isFinite(piRaw) && piRaw >= 0 ? Math.floor(piRaw) : 0
    if (pageIndex !== undefined && pi !== pageIndex) return
    const box: BoxRect = {
      x0: Number(it.box.x0),
      y0: Number(it.box.y0),
      x1: Number(it.box.x1),
      y1: Number(it.box.y1),
    }
    const key = `${pi}:${box.x0},${box.y0},${box.x1},${box.y1}`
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

/** 页像素框 → 归一化框（0~1，夹紧页内）；页尺寸/框无效返回 null */
export function boxToRect01(box: BoxRect, page?: PageDim): Rect01 | null {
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

/** 归一化框（0~1）→ 页像素框（夹紧页内、取整）；页尺寸/框无效返回 null（D-283：题号提取↔自动分题同一口径） */
export function rect01ToBox(rect: Rect01, page: PageDim): BoxRect | null {
  if (!rect || !page || !(page.w > 0) || !(page.h > 0)) return null
  const vals = [rect.x, rect.y, rect.w, rect.h].map((v) => Number(v))
  if (vals.some((v) => !Number.isFinite(v))) return null
  const [x, y, w, h] = vals
  if (w <= 0 || h <= 0) return null
  const x0 = Math.max(0, Math.min(page.w, Math.round(x * page.w)))
  const y0 = Math.max(0, Math.min(page.h, Math.round(y * page.h)))
  const x1 = Math.max(0, Math.min(page.w, Math.round((x + w) * page.w)))
  const y1 = Math.max(0, Math.min(page.h, Math.round((y + h) * page.h)))
  if (x1 - x0 < 1 || y1 - y0 < 1) return null
  return { x0, y0, x1, y1 }
}

/** 页像素框 → 归一化裁剪框（夹紧到页内；页尺寸/框无效返回 null，调用方提示不裁） */
export function boxToCropRect(
  box: BoxRect,
  page?: PageDim,
): { x: number; y: number; w: number; h: number } | null {
  return boxToRect01(box, page)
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
 * 最小边限制（防止拖成退化框）。D-283 起错题圈定（wrongq-box-editor）也复用本函数（minSide=24）。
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

/** D-283 / P-124（R9）：命中框的四角（按「两轴都在半径内」判定；半径由调用方换算成页像素） */
export function hitBoxCorner(box: BoxRect, px: number, py: number, radius: number): BoxCorner | null {
  const r = Math.max(0, Number(radius) || 0)
  const near = (v: number, edge: number) => Math.abs(v - edge) <= r
  if (near(px, box.x0) && near(py, box.y0)) return 'tl'
  if (near(px, box.x1) && near(py, box.y0)) return 'tr'
  if (near(px, box.x0) && near(py, box.y1)) return 'bl'
  if (near(px, box.x1) && near(py, box.y1)) return 'br'
  return null
}

/** D-283 / P-124（R9）：点是否落在框内（可加 pad 容差，页像素） */
export function boxContainsPoint(box: BoxRect, px: number, py: number, pad = 0): boolean {
  return px >= box.x0 - pad && px <= box.x1 + pad && py >= box.y0 - pad && py <= box.y1 + pad
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'

export function circledNumber(n: number): string {
  if (Number.isInteger(n) && n >= 1 && n <= CIRCLED.length) return CIRCLED[n - 1]
  return String(n)
}
