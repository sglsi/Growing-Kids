/**
 * D-311 / P0-6：网格拖拽排序共享纯函数（D-068 起点，资料库多图合成 / PDF 页面管理共用）。
 * 纯函数不依赖 Taro / React，门禁可直接编译真跑；真机手势仍必须实机回归。
 */

export interface GridCellRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** D-068：Taro 触摸事件在不同基础库里可能只给 client 或只给 page 坐标，两者都收 */
export interface GridTouchLike {
  clientX?: number
  clientY?: number
  pageX?: number
  pageY?: number
}

/**
 * D-068：把手指坐标映射到落点格子下标。命中矩形优先；落在格子间隙时按最近中心兜底；
 * 离所有格子太远（> 1.6 格宽）返回 -1，避免拖到页面空白处乱落位。
 */
export function hitCellIndex(rects: GridCellRect[], x: number, y: number): number {
  if (!rects.length) return -1
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return i
  }
  let best = Number.POSITIVE_INFINITY
  let hit = -1
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    const dx = x - (r.left + r.right) / 2
    const dy = y - (r.top + r.bottom) / 2
    const d = dx * dx + dy * dy
    if (d < best) { best = d; hit = i }
  }
  const r0 = rects[0]
  const span = Math.max(r0.right - r0.left, r0.bottom - r0.top, 1)
  return best <= (span * 1.6) ** 2 ? hit : -1
}
