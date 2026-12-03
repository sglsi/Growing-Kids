/**
 * OCR 顶部漏检兜底（D-205，2026-12-02）
 * ------------------------------------------------------------------
 * ⚠️ **本文件自 D-206（2026-12-03）起是兼容层**：四边判定/合并的实现在
 *    `ocr-edge-gap.ts`（top/bottom 走 `decideEdgeGap`，left/right 走 `decideSideGap`）。
 *    保留本文件的两个原因：
 *      ① 历史调用点与门禁 M156 仍按 `decideTopGap` / `mergeRescuedTopLines` 取用；
 *      ② 顶部这条判据有独立语义（`stripH` = 条带厚度），不宜让调用方跟着泛化签名走。
 *
 * 顶部为什么会丢整行（生产实证 `blobs/73/7351942e…/display.webp`，1164×1270）：
 *  - 快速通道（RapidOCR）只给出从 y0=63 起的 20 行，图上第一行（y≈13~55）整行缺失；
 *  - 精准通道（PP-StructureV3）版面块 `bbox=[65,18,1088,94]` 跨了两行，content 只有第二行。
 *
 * 为什么是「补检」而不是「加白边」：实测同图 pad 16/32/40/48 命中，24/64 又漏，非单调。
 *
 * ⛔ 不要把判据放宽成「条带有墨就补」：绝大多数试卷顶部本就有留白，
 *    那样每页都多跑一次推理。
 */

import {
  decideEdgeGap,
  mergeRescuedEdgeLines,
  EDGE_MIN_INK,
  type RescueLine,
} from './ocr-edge-gap'

export type { RescueLine }

/** 条带内暗像素占比下限：低于此视为留白，不补检（与 D-206 的 `EDGE_MIN_INK` 同一个值） */
export const TOP_GAP_MIN_INK = EDGE_MIN_INK
/** @deprecated D-206 起判据改为「墨迹投影成行」，不再用「首行距图顶 ≥ N 行高」的门槛 */
export const TOP_GAP_MIN_LINES = 0.8
/** @deprecated 同上：条带允许厚度由 `EDGE_MIN_DEPTH_LINES` 决定 */
export const TOP_GAP_MIN_STRIP = 0.6

export interface TopGapInput {
  /** 已有行框，`[x0,y0,x1,y1]`，与 `width/height` 同一坐标系 */
  boxes: number[][]
  width: number
  height: number
  /** `[0, stripH)` 条带内暗像素（<128）占比，0~1 */
  stripInkRatio: number
}

export interface TopGapDecision {
  /** 需要补检的条带高度（输入图坐标）；0 = 不补检 */
  stripH: number
  /** 判定说明（写日志用，不面客） */
  reason: string
}

/**
 * 顶部缺口判定（兼容包装）。
 *
 * 与 D-205 的差别：旧实现要求「首行框顶部距图顶 ≥ 0.8 行高」，
 * 对**被切了一半的首行**（topY 很小）会直接放行不补；本包装走 D-206 的墨迹投影判据，
 * 只要条带里存在 ≥0.35 行高的一段墨迹就补 —— 半截行也算。
 *
 * ⚠️ 本包装只有标量墨迹占比（没有逐行投影），于是 `profile` 按恒定墨迹合成；
 * 真实链路（`ocr.service#rescueEdgeGaps`）传入的是逐行投影，判据更细。
 */
export function decideTopGap(input: TopGapInput): TopGapDecision {
  const d = decideEdgeGap({
    side: 'top',
    boxes: input.boxes,
    width: input.width,
    height: input.height,
    flatInk: input.stripInkRatio,
  })
  return { stripH: d.rescue ? d.to - d.from : 0, reason: d.reason }
}

/**
 * 顶部补检结果并回原结果（兼容包装，条带固定从 0 起）。
 *
 * 过滤规则见 `mergeRescuedEdgeLines`：条带外、重复、纵向重叠过半、纯符号都不收。
 */
export function mergeRescuedTopLines(
  existing: RescueLine[],
  rescued: RescueLine[],
  stripH: number,
): RescueLine[] {
  return mergeRescuedEdgeLines(existing, rescued, { from: 0, to: stripH })
}
