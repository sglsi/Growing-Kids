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
  /** A 档：图形块（图形本体 + 紧邻其下的图注）；B/C 档为空 */
  figures: FigurePlanItem[]
  figureMode: 'inline' | 'whole' | 'none'
  reason:
    | 'inline'
    | 'whole-no-region'
    | 'whole-overlap'
    | 'whole-bad-size'
    /** 一个 image 块都没有，但检出了图注（「图1」这类）⇒ 图在、只是没检出框 */
    | 'whole-title-only'
    /** 检出的图注比图块多 ⇒ 至少有一幅图没检出，不能只裁出部分 */
    | 'whole-missing-figure'
    /** 题干明说「如图」却一个图形块都没检出 ⇒ 自相矛盾，按有图处理 */
    | 'whole-figure-hint'
    | 'none'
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
/**
 * 图注块：PP-StructureV3 把「图1」「第3题图」单独标成 figure_title / image_title。
 *
 * ⭐ 为什么必须认它（2026-11-26 思傅实拍反馈）：
 *   图注在图**下方**、是独立版面块，不在 image 的 bbox 里。只按 image 框裁，
 *   切出来的图全是「光秃秃一幅图」——用户看到两幅图根本分不清哪幅是图1哪幅是图2。
 *   图注同时还是**「这里确实有图」的独立证据**：image 块漏检时它还在。
 */
const FIGURE_TITLE_LABELS = new Set(['figure_title', 'image_title'])
/** label 不可信时的文字兜底：「图1」「图 2」（全角数字一并认） */
const FIGURE_TITLE_TEXT = /^图\s*[0-9０-９]{1,2}$/
/**
 * 题干里的「指图词」。题干说「如图」却判不出图形块 ⇒ 自相矛盾，
 * 按「有图」处理（whole 保图），绝不写成 none 把整题图也一起丢掉。
 */
const FIGURE_HINT = /如图|图中|上图|下图|见图|图所示|示意/

/** 图形块类型判别（大小写不敏感）；公式明确排除 */
export function isFigureBlockType(type: string | null | undefined): boolean {
  return FIGURE_LABELS.has(String(type ?? '').toLowerCase())
}

/** 图注块判别：label 命中，或明文就是「图N」 */
export function isFigureTitleBlock(block: LayoutBlockLike | null | undefined): boolean {
  if (!block) return false
  if (FIGURE_TITLE_LABELS.has(String(block.type ?? '').toLowerCase())) return true
  return FIGURE_TITLE_TEXT.test(String(block.text ?? '').trim())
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
 * 阅读序：同一行（行中心接近）按 x 从左到右，不同行按行中心从上到下。
 *
 * 🔴 为什么不能直接 `(y0, x0)` 排序（2026-11-26 实拍事故）：
 *   一道题底部并排三幅几何图，OCR 给的顶边是 图1 y0=529 / 图2 519 / 图3 506
 *   —— 顶部差 10~23px 只因三角形顶点高低不同，三幅其实在同一视觉行。
 *   按 y0 排就把三幅整体倒序，用户在题里看到「图1」「图2」位置颠倒（槽位与图注对不上）。
 *   行容差取「较矮那幅的一半高度」：同排缩略图约 200px 高 ⇒ 100px，
 *   远大于抖动（≤25px）、远小于上下两排的间距（≈图高+间距）。
 */
function orderByReadingOrder(items: LayoutBlockLike[]): LayoutBlockLike[] {
  const rows: { cy: number; h: number; item: LayoutBlockLike }[][] = []
  const sortedByCy = [...items]
    .map((item) => ({ item, cy: (item.box[1] + item.box[3]) / 2, h: Math.max(1, item.box[3] - item.box[1]) }))
    .sort((a, b) => a.cy - b.cy)
  for (const cur of sortedByCy) {
    const row = rows[rows.length - 1]
    const tolerance = row ? Math.max(24, Math.min(cur.h, row[0]!.h) * 0.5) : 0
    if (row && Math.abs(cur.cy - row[0]!.cy) <= tolerance) row.push(cur)
    else rows.push([cur])
  }
  return rows.flatMap((row) =>
    row.sort((a, b) => a.item.box[0] - b.item.box[0]).map((r) => r.item),
  )
}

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

  const candidates = blocks.filter(
    (b) => b && isFigureBlockType(b.type) && Array.isArray(b.box) && b.box.length >= 4,
  )
  // 图注（「图1」）既是图形的组成部分，也是「这里确实有图」的独立证据。
  const titleBlocks = blocks.filter(
    (b) => b && Array.isArray(b.box) && b.box.length >= 4 && isFigureTitleBlock(b),
  )

  // 题干一个可用字都没有（纯图题，或 OCR 没认出字）⇒ 只能靠整题图。
  // 这种题若写 none，出卷得到的是**空白题**（无文字、无图）。
  if (!rawText.trim()) return whole('whole-no-region')

  // 图形块缺失 ⇒ 表面上「无图可放」。但下面三种情况说明「图其实在」，绝不能写 none：
  // （none 档出卷 = 只出文字、整题图也不出 ⇒ 用户看到的就是**图凭空消失**）
  if (candidates.length === 0) {
    // ① 检出了图注（「图1」）⇒ 图在，只是 image 块漏检
    if (titleBlocks.length > 0) return whole('whole-title-only')
    // ② 题干自己说「如图」却一个图形块都没有 ⇒ 自相矛盾，按有图处理
    //    （2026-11-26 生产：14 条 none 档题目全都带整题图，题干里几乎都有「如图」）
    if (FIGURE_HINT.test(rawText)) return whole('whole-figure-hint')
    return { questionText: rawText, figures: [], figureMode: 'none', reason: 'none' }
  }

  // 文字行数与区域数不一致 ⇒ 行号不可信，宁可整题图。
  if (lines.length !== regions.length) return whole('whole-no-region')

  // 按阅读序排图形块，slot 从 1 起（见 orderByReadingOrder 的事故注释）。
  const sorted = orderByReadingOrder(candidates)
  /** 已并进裁图框的图注下标（用于「图注比图多 ⇒ 漏检」判定） */
  const claimedTitles = new Set<number>()
  const figures: FigurePlanItem[] = []
  for (const b of sorted) {
    // 图形本体原始框；图注在下方，先并进来再统一 clamp / 校验。
    let rawX0 = b.box[0]
    let rawY0 = b.box[1]
    let rawX1 = b.box[2]
    let rawY1 = b.box[3]
    const figH = Math.max(1, rawY1 - rawY0)
    // 🔴 图注必须一起裁进去（2026-11-26 思傅实拍）：
    //   图注是独立版面块（label=figure_title），落在 image 框**下方** 20px 左右。
    //   只按 image 框裁 ⇒ 切出来的图没有「图1/图2」标注，用户面对两幅图无法分辨。
    //   判据：图注中心落在图形框水平范围内（左右各放宽 20%），
    //        垂直方向在图形底边下方、间隙不超过图高的 30%（也容许 OCR 十几 px 的上浮抖动）。
    titleBlocks.forEach((t, ti) => {
      if (claimedTitles.has(ti)) return
      const tb = t.box
      const tcx = (tb[0] + tb[2]) / 2
      const padX = (rawX1 - rawX0) * 0.2
      if (tcx < rawX0 - padX || tcx > rawX1 + padX) return
      const gap = tb[1] - rawY1
      if (gap < -Math.max(6, figH * 0.05)) return
      if (gap > Math.max(28, figH * 0.3)) return
      claimedTitles.add(ti)
      rawY1 = Math.max(rawY1, tb[3])
    })
    const x0 = Math.max(0, Math.min(cropW - 1, Math.round(rawX0)))
    const y0 = Math.max(0, Math.min(cropH - 1, Math.round(rawY0)))
    const x1 = Math.max(x0 + 1, Math.min(cropW, Math.round(rawX1)))
    const y1 = Math.max(y0 + 1, Math.min(cropH, Math.round(rawY1)))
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

  // 图注比图块多 ⇒ 至少有一幅图没检出框。只裁出一部分比整题图更糟
  //（用户看到「少了一幅」却以为程序裁全了），一律降整题图保图。
  if (titleBlocks.length > 0 && claimedTitles.size < titleBlocks.length) {
    return whole('whole-missing-figure')
  }

  // 每个图形块插在「与它 y 区间并排的最后一行文字」之后（图常与某行左右并排）；
  // 若完全没有 y 重叠，再退到「底边在图形顶边之上」的最后一行；都没有则题首。
  //
  // ⚠️ 2026-11-26 实拍补丁：OCR 会把图**内部的字母标注**和**图注**也当成文字区域
  //   （实测「E」「图1」「图2」「图3」各成一行）。这些行落在图形框里，不是题干行。
  //   若让它们参与「插在第几行」的判定，三幅图的标记会全部挤到「图2」那一行末尾，
  //   题干里出现 `图2[图1][图2][图3]` 这种错位。这里统一把「完全落在某个图形框内」的
  //   区域排除在插入点候选之外（容差与上面的重叠判定同源）。
  const MARK_TOL = Math.max(2, cropW * 0.012)
  const insideAnyFigure = (rb: number[]) =>
    figures.some(
      (f) =>
        rb[0]! >= f.box[0] - MARK_TOL && rb[1]! >= f.box[1] - MARK_TOL &&
        rb[2]! <= f.box[2] + MARK_TOL && rb[3]! <= f.box[3] + MARK_TOL,
    )
  const markersAt = new Map<number, string[]>()
  for (const f of figures) {
    const yOverlapLines: number[] = []
    for (let i = 0; i < regions.length; i += 1) {
      const r = regions[i]!
      if (!Array.isArray(r.box) || r.box.length < 4) continue
      if (insideAnyFigure(r.box as number[])) continue  // 图内标注 / 图注，不是题干行
      if (Math.min(f.box[3], r.box[3]) - Math.max(f.box[1], r.box[1]) > 0) yOverlapLines.push(i)
    }
    let bestLine = yOverlapLines.length
      ? yOverlapLines[yOverlapLines.length - 1]!
      : -1
    if (!yOverlapLines.length) {
      for (let i = 0; i < regions.length; i += 1) {
        const r = regions[i]!
        if (!Array.isArray(r.box) || r.box.length < 4) continue
        if (insideAnyFigure(r.box as number[])) continue
        if (r.box[3]! <= f.box[1]) bestLine = i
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
