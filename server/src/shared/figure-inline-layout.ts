/**
 * 元素级图文规划（P1 / D-155）：把「图形块落在题干哪一行、该走哪一档」做成纯函数。
 *
 * 🔴 零 import 单文件：verify M114 用 tsc 单编后真实执行本模块做行为断言。
 *    IO（sharp 裁图 / ingest 入库）留在 image.service，规划不给它留隐式判断。
 *
 * 为什么不直接用 charOffset：出卷真值是题干里的 `[图N]` 标记（D-074/075 已发货），
 * 用户编辑文字后 charOffset 会漂，标记不会。本模块只产出「第几行末尾插 [图N]」，
 * 落库只有 slot + file_key；`charOffset` 这条链属于参考例题（P-018），互不混用。
 *
 * fail-closed（红线）：定位不可靠宁可降 whole 用整题裁块，
 * 绝不把图形插到错误行、绝不拿相邻块/邻图顶替；公式块不当图形裁。
 */

export type OcrBoxLike = [number, number, number, number]

export interface LayoutBlockLike {
  type: string
  box: OcrBoxLike
  text?: string
}

export interface TextRegionLike {
  text: string
  box: OcrBoxLike
  score?: number
}

export interface FigurePlanItem {
  slot: number
  /** 相对题块裁图的局部像素框（闭区间 [x0,y0,x1,y1]），调用方据此 extract */
  box: OcrBoxLike
  width: number
  height: number
  kind: 'figure'
}

export interface FigurePlan {
  /** A 档：在对应行末尾插入 [图N] 后的题干；非 A 档原样返回 */
  questionText: string
  /** A 档：图形块（只裁图形本身，不含题干文字）；B/C 档为空 */
  figures: FigurePlanItem[]
  figureMode: 'inline' | 'whole' | 'none'
  reason: 'inline' | 'whole-no-region' | 'whole-overlap' | 'whole-bad-size' | 'none'
}

export interface FigurePlanInput {
  /** 已是 trim 后的 OCR 原文（= content.question 的候选值） */
  rawText: string
  /** 与 rawText 按 '\n' 一一对应的文字区域（ppsv3ToLocal 已过滤空文本） */
  textRegions: TextRegionLike[]
  /** 版面块，含无文字的 figure/image/chart 块 */
  layoutBlocks: LayoutBlockLike[]
  /** 题块裁图像素尺寸，用于剔除「整块被误判成图形」 */
  cropW: number
  cropH: number
}

const FIGURE_LABELS = new Set(['image', 'chart', 'figure'])
/** 公式块只走文字/LaTeX，绝不栅格化成图片（D-089 / 红线） */
const FORMULA_LABELS = new Set(['formula', 'inline_formula', 'equation'])

/** 图形块类型判别（大小写不敏感）；公式明确排除 */
export function isFigureBlockType(type: string | null | undefined): boolean {
  return FIGURE_LABELS.has(String(type ?? '').toLowerCase())
}

export function isFormulaBlockType(type: string | null | undefined): boolean {
  return FORMULA_LABELS.has(String(type ?? '').toLowerCase())
}

function area(b: OcrBoxLike): number {
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1])
}

function intersectArea(a: OcrBoxLike, b: OcrBoxLike): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  return w > 0 && h > 0 ? w * h : 0
}

function iou(a: OcrBoxLike, b: OcrBoxLike): number {
  const inter = intersectArea(a, b)
  const union = area(a) + area(b) - inter
  return union > 0 ? inter / union : 0
}

const MIN_FIGURE_SIDE = 16
const MAX_FIGURE_RATIO = 0.9
const MAX_OVERLAP = 0.5
/** 图形框盖住一整行文字的比例上限：框住题干的块不能当元素级图形（IoU 对"还往下延伸"的框漏判） */
const MAX_LINE_COVERAGE = 0.6

/**
 * 规划一题的图形如何插回题干。返回 figures 供调用方裁图；
 * 任一裁图失败时调用方必须整题降 whole（不得静默少一张图）。
 */
export function planFigureInline(input: FigurePlanInput): FigurePlan {
  const rawText = String(input.rawText ?? '')
  const lines = rawText.split('\n')
  const regions = Array.isArray(input.textRegions) ? input.textRegions : []
  const blocks = Array.isArray(input.layoutBlocks) ? input.layoutBlocks : []
  const cropW = Math.max(1, Number(input.cropW) || 0)
  const cropH = Math.max(1, Number(input.cropH) || 0)

  const whole = (reason: FigurePlan['reason']): FigurePlan => ({ questionText: rawText, figures: [], figureMode: 'whole', reason })

  // 图形块缺失 ⇒ C 档纯文字（不是 whole：没有图可放）。
  const candidates = blocks.filter(
    (b) => b && isFigureBlockType(b.type) && Array.isArray(b.box) && b.box.length >= 4,
  )
  if (candidates.length === 0) {
    return { questionText: rawText, figures: [], figureMode: 'none', reason: 'none' }
  }

  // 文字行数与区域数不一致 ⇒ 行号不可信，宁可整题图。
  if (lines.length !== regions.length) return whole('whole-no-region')

  // 按阅读序（先上后下、同高度从左到右）排图形块，slot 从 1 起。
  const sorted = [...candidates].sort((a, b) => (a.box[1] - b.box[1]) || (a.box[0] - b.box[0]))
  const figures: FigurePlanItem[] = []
  for (const b of sorted) {
    const x0 = Math.max(0, Math.min(cropW - 1, Math.round(b.box[0])))
    const y0 = Math.max(0, Math.min(cropH - 1, Math.round(b.box[1])))
    const x1 = Math.max(x0 + 1, Math.min(cropW, Math.round(b.box[2])))
    const y1 = Math.max(y0 + 1, Math.min(cropH, Math.round(b.box[3])))
    const w = x1 - x0
    const h = y1 - y0
    // 太小＝噪点，太大＝整题框被误判 ⇒ 都不能当元素级图形。
    if (w < MIN_FIGURE_SIDE || h < MIN_FIGURE_SIDE || w > cropW * MAX_FIGURE_RATIO || h > cropH * MAX_FIGURE_RATIO) {
      return whole('whole-bad-size')
    }
    // 与文字区域大面积重叠 ⇒ 图形块框住了题干，插回会重复/错位 ⇒ 整题图。
    // 双判据：IoU 抓「差不多大且重合」；覆盖率抓「框住整行但还往下延伸」（实测 IoU 0.4 会漏）。
    // ⚠️ D-155 补跑实证：几何图形内部的字母标注（顶点 A/B/C/E、图题「第N题图」）会被 OCR
    // 当成文字区域，它们**落在图形框内**，是图形的组成部分而非被压住的题干。
    // 这类区域不参与「重叠」判定（否则所有带字母标注的几何图都会被误降 whole）。
    // 判据收窄：只有「四边都落在图形框内（含小容差）」的小区域才豁免；
    // 框住整行题干（大范围在外）照样降 whole。
    // 容差来源：OCR 标注框相对版面图形框有边界抖动——实测顶点 E 溢出 2px、
    // 图题「图3/图5」底边溢出 10px（图宽 1004）。取图宽的 1.2%：1004px 图≈12px 吸收抖动，
    // 120px 小图≈1.4px 不放行「部分压住整行」的重叠（固定像素容差在小图上会误放行）。
    // 仍远小于题干行与图形的间距（实测最近题干底边距图形顶边 27px），不会放行被压住的整行题干。
    const EDGE_TOLERANCE = Math.max(2, cropW * 0.012)
    const figBox: OcrBoxLike = [x0, y0, x1, y1]
    const insideFigure = (rb: OcrBoxLike) =>
      rb[0] >= x0 - EDGE_TOLERANCE && rb[1] >= y0 - EDGE_TOLERANCE &&
      rb[2] <= x1 + EDGE_TOLERANCE && rb[3] <= y1 + EDGE_TOLERANCE
    if (regions.some((r) => {
      if (!Array.isArray(r.box) || r.box.length < 4) return false
      if (insideFigure(r.box as OcrBoxLike)) return false  // 图形内标注，不算重叠
      if (iou(figBox, r.box) > MAX_OVERLAP) return true
      const rArea = area(r.box)
      return rArea > 0 && intersectArea(figBox, r.box) / rArea > MAX_LINE_COVERAGE
    })) {
      return whole('whole-overlap')
    }
    figures.push({ slot: figures.length + 1, box: [x0, y0, x1, y1], width: w, height: h, kind: 'figure' })
  }

  // 每个图形块插在「与它 y 区间并排的最后一行文字」之后（图常与某行左右并排）；
  // 若完全没有 y 重叠，再退到「底边在图形顶边之上」的最后一行；都没有则题首。
  const markersAt = new Map<number, string[]>()
  for (const f of figures) {
    const yOverlapLines: number[] = []
    for (let i = 0; i < regions.length; i += 1) {
      const r = regions[i]!
      if (!Array.isArray(r.box) || r.box.length < 4) continue
      if (Math.min(f.box[3], r.box[3]) - Math.max(f.box[1], r.box[1]) > 0) yOverlapLines.push(i)
    }
    let bestLine = yOverlapLines.length
      ? yOverlapLines[yOverlapLines.length - 1]!
      : -1
    if (!yOverlapLines.length) {
      for (let i = 0; i < regions.length; i += 1) {
        const r = regions[i]!
        if (Array.isArray(r.box) && r.box.length >= 4 && r.box[3] <= f.box[1]) bestLine = i
      }
    }
    const at = Math.max(-1, Math.min(lines.length - 1, bestLine))
    const arr = markersAt.get(at) ?? []
    arr.push(`[图${f.slot}]`)
    markersAt.set(at, arr)
  }

  const out: string[] = []
  for (let i = -1; i < lines.length; i += 1) {
    const marker = (markersAt.get(i) ?? []).join('')
    if (i >= 0) out.push(`${lines[i]}${marker}`)
    else if (marker) out.unshift(marker)
  }

  return { questionText: out.join('\n'), figures, figureMode: 'inline', reason: 'inline' }
}
