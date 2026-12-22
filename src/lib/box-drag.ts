/**
 * D-305：框选调整的共享纯函数（自动分题看板 / 题答分传区域看板共用）。
 *
 * 把「屏幕位移 → 页像素 → 移动 / 拖四条边 / 拖四角」的坐标换算与夹紧口径收成一处，
 * 两个看板不再各写一套（避免同款手势两处分叉、一处有实时反馈一处没有）。
 * 不依赖 Taro，门禁可直接编译真跑。
 */
import { moveBoxBy, fitAdjustedBox, resizeBoxByEdge, type BoxRect } from './question-box-groups'

export type BoxDragMode = 'move' | 'tl' | 'tr' | 'bl' | 'br' | 't' | 'b' | 'l' | 'r'

export const BOX_DRAG_CORNERS: BoxDragMode[] = ['tl', 'tr', 'bl', 'br']
export const BOX_DRAG_EDGES: BoxDragMode[] = ['t', 'b', 'l', 'r']
/** 手柄全集：四角 + 四条边 */
export const BOX_DRAG_HANDLES: BoxDragMode[] = [...BOX_DRAG_CORNERS, ...BOX_DRAG_EDGES]

/** 最小边（页像素）与起手位移阈值（屏幕 px） */
export const BOX_MIN_PAGE_PX = 12
export const BOX_DRAG_START_PX = 4

export function sameBox(a: BoxRect, b: BoxRect): boolean {
  return a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1
}

/**
 * 把一次拖动的屏幕位移换算成页像素并算出新框。
 * `screenDx/Dy` 为相对起手点的屏幕位移；换算比例按「展示盒 / 实际页尺寸」，
 * 与框渲染（页像素 → 展示盒）互为逆运算。
 */
export function applyBoxDrag(
  startBox: BoxRect,
  mode: BoxDragMode,
  screenDx: number,
  screenDy: number,
  page: { w: number; h: number },
  display: { w: number; h: number },
  minPx = BOX_MIN_PAGE_PX,
): BoxRect {
  if (!page || !(page.w > 0) || !(page.h > 0)) return { ...startBox }
  if (!display || !(display.w > 0) || !(display.h > 0)) return { ...startBox }
  const ddx = screenDx * (page.w / display.w)
  const ddy = screenDy * (page.h / display.h)
  const pageDim = { w: page.w, h: page.h }
  if (mode === 'move') return moveBoxBy(startBox, ddx, ddy, pageDim)
  if (mode === 't' || mode === 'b' || mode === 'l' || mode === 'r') {
    return resizeBoxByEdge(startBox, mode, ddx, ddy, pageDim, minPx)
  }
  const raw: BoxRect = { ...startBox }
  if (mode === 'tl' || mode === 'bl') raw.x0 = startBox.x0 + ddx
  if (mode === 'tr' || mode === 'br') raw.x1 = startBox.x1 + ddx
  if (mode === 'tl' || mode === 'tr') raw.y0 = startBox.y0 + ddy
  if (mode === 'bl' || mode === 'br') raw.y1 = startBox.y1 + ddy
  return fitAdjustedBox(raw, pageDim, minPx)
}
