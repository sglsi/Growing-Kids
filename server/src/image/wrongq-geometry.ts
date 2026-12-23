/**
 * 错题提取 · 几何共享工具（D-313 / P-152）
 * ------------------------------------------------------------------
 * 来源：`wrongq-segment.ts` 与 `wrongq-structure.ts` 各自复制了一份 `rb()` /
 * `colOfX()`（逐字相同，10 行滑窗 13 组重复）。
 *
 * 两文件本就是上下游（`wrongq-structure` 直接 import `wrongq-segment` 的
 * `QuestionUnit` / `detectQuestionUnits`），工具函数下沉到本模块即可消除副本；
 * 行为逐字不变（轴对齐包围盒 + 栏归属/最近栏），不引入任何新默认值。
 */
import type { LocalOcrTextRegion } from '../ocr/ocr.types'

/** 轴对齐矩形（页面像素坐标） */
export interface BoxRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 取区域轴对齐包围盒（box 缺失/空值按 0 处理；x0/x1 与 y0/y1 各自取 min/max） */
export function rb(r: LocalOcrTextRegion): BoxRect {
  const b = (r.box as number[]) || [0, 0, 0, 0]
  const xs = [b[0], b[2]].map((v) => (v == null ? 0 : v))
  const ys = [b[1], b[3]].map((v) => (v == null ? 0 : v))
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

/** x 中心落在哪一栏；越界取最近的一栏（距离按到栏左右边的最近端点算） */
export function colOfX(cx: number, cols: Array<[number, number]>): number {
  for (let i = 0; i < cols.length; i++) if (cx >= cols[i][0] && cx < cols[i][1]) return i
  let best = 0
  let bestD = Infinity
  for (let i = 0; i < cols.length; i++) {
    const d = Math.min(Math.abs(cx - cols[i][0]), Math.abs(cx - cols[i][1]))
    if (d < bestD) { bestD = d; best = i }
  }
  return best
}
