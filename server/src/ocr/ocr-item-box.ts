/**
 * D-281 / P-122 + D-283 / P-124：「自动分题」分题框映射（纯函数，零依赖）。
 *
 * 把 `structureLocalItems` 切出的题目映射回 OCR 行的**原图像素框**，规则（思傅 2026-12-18 拍板）：
 *  - **一道题的框在一起**：一道大题（如 18. 题）下的各小题（（1）（2）… / ①②）与大题合并为**一个框**；
 *  - **不是一道题的不框在一起**：相邻独立题（1. / 2. / 3.）各自成框，绝不合并；
 *  - **不是题的不框**：卷头/标题/无题号文本、大题节标题（一、二、 / （一） / 第一部分）不出框；
 *  - **拿不准不下发**（D-020 口径）：行坐标无法一一对应、退化框、越界/无页尺寸一律不出框，
 *    绝不把相邻题的框拿来顶替。
 *
 * 坐标口径：box = 页像素 `{x0,y0,x1,y1}`（OCR 输入图坐标系，与 extract-wrong 的 box 同口径）；
 * 几何来源：`structureLocalItems(withLineMeta)` 的逐题行归属 + `text_regions[].box`
 * （text_regions 与 lines 一一对应时直接按下标取用，数量不等即整页降级不出框）。
 * 图形块并入：`layout` 中 figure/table/image/chart/formula 等非文本块，若中心落在本题行区间到
 * 下一题（同栏）之前，并入本题外接框，否则带图题的下半截图会被框在外面。
 *
 * D-283 / P-124 扩展：
 *  - **多图 / 多页 `page_index`（R5）**：`pages[]` 给出每张输入图尺寸，行/图形块带 `page_index`；
 *    每组行必须落在**同一页**才出框（跨页题拿不准 → 不出框，不把两页坐标拼在一起）；
 *    每页的纵向带与图形块只在同页内计算；输出 `boxes[i]` + `boxPages[i]`（页下标）。
 *  - **VLM 语义切分近似框（R4）**：`resolveVlmBoxes` 把 VLM 切出的每题文本按**锚点行**
 *    （空白/标点归一后整行包含）顺序匹配到 OCR 行，只在严格递增、互不复用的前提下用
 *    命中行 union 出框；匹配不到 / 过短（< 4 字）/ 跨页 → 不出框（不编框、不拿相邻题顶替）。
 *  - 两种来源共用同一套 `composeBoxesFromGroups` 几何（补白/最小边/图形块并入/夹紧）。
 *
 * D-293：**跨栏 / 跨页题的分段框**（实测三栏页会把邻栏题框入）：
 *  - 单页按 x 轴投影窄行检测栏间空白（≥max(8px,0.6% 页宽)、各栏宽≥12% 页宽且每栏≥2 行）得栏带，
 *    行按水平重叠最大归栏（横跨≥2 栏者记为跨栏行留在当前段）；
 *  - 组内行按阅读序逐行起段：换页或两行栏不同即另起段；版面文本块外扩只并入包含其行最多的分段；
 *  - 多栏页图形块只并入同栏分段（防邻栏图块按 8% 页宽软并入把整题拉宽）；
 *  - 输出 `boxSegments[]`（跨栏→同页多段，跨页→多页多段；单段为 null），旧 `boxes`/`boxPages` 兼容字段：
 *    同页多段取并集、跨页取首段（绝不拼两页坐标）；前端/裁图按分段逐段裁并纵向拼成一张题图。
 */
import type { LocalOcrLayoutBlock, LocalOcrTextRegion, RecognizedItem } from './ocr.types'
import { isMajorKind, parseQuestionNumber } from './ocr-hierarchy'
import type { LocalStructLineMeta } from './ocr-struct'

export interface PageSize {
  w: number
  h: number
}

export interface ItemBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** D-293：跨栏/跨页题的分段框（页像素坐标 + 所在页下标） */
export interface ItemBoxSegment extends ItemBox {
  page_index: number
}

export type QuestionLineKind = 'section' | 'sub' | 'main' | 'none'

/**
 * 行首题号风格（只用于分题框分组，不改变结构化/层级/落库语义）：
 *  - section：大题节标题（一、 / （一） / 第一部分）——不是独立题目，不出框；
 *  - sub：小题（（1）/(1) / ①）——并入上一道主题，共用同一框；
 *  - main：主题（1. / 2、 / 3)）——独立成题，单独一框；
 *  - none：无题号（卷头/标题等）。
 */
export function classifyQuestionLine(line: string): QuestionLineKind {
  const p = parseQuestionNumber((line || '').trim())
  if (p.kind === 'none') return 'none'
  if (isMajorKind(p.kind)) return 'section'
  if (p.kind === 'circled') return 'sub'
  // parseQuestionNumber 对「（1）」与「1.」都返回 arabic，按原始题号是否带括号区分小题/主题
  if (/^[（(]/.test((p.raw || '').trim())) return 'sub'
  return 'main'
}

const FIGURE_BLOCK_RE = /figure|image|chart|table|formula|seal|picture/i

function validPage(page?: PageSize): PageSize | undefined {
  if (!page) return undefined
  const w = Number(page.w)
  const h = Number(page.h)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  return { w, h }
}

/** OCR 框（[x0,y0,x1,y1] 元组）→ 规范化矩形；无效/退化返回 null */
export function tupleToBox(box: unknown): ItemBox | null {
  if (!Array.isArray(box) || box.length < 4) return null
  const [a, b, c, d] = box.map((v) => Number(v))
  if (![a, b, c, d].every((v) => Number.isFinite(v))) return null
  const x0 = Math.min(a, c)
  const x1 = Math.max(a, c)
  const y0 = Math.min(b, d)
  const y1 = Math.max(b, d)
  if (x1 - x0 < 1 || y1 - y0 < 1) return null
  return { x0, y0, x1, y1 }
}

function unionBoxes(rects: ItemBox[]): ItemBox | null {
  if (!rects.length) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const r of rects) {
    if (r.x0 < x0) x0 = r.x0
    if (r.y0 < y0) y0 = r.y0
    if (r.x1 > x1) x1 = r.x1
    if (r.y1 > y1) y1 = r.y1
  }
  return { x0, y0, x1, y1 }
}

function xOverlap(a: ItemBox, b: ItemBox): number {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
}

/** 横向相邻/同栏（有重叠或间距不超过页宽 8%） */
function horizontallyNear(a: ItemBox, b: ItemBox, pageW: number): boolean {
  if (xOverlap(a, b) > 0) return true
  const gap = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1)
  return gap <= pageW * 0.08
}

function median(nums: number[]): number {
  if (!nums.length) return 0
  const s = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

function clampBox(r: ItemBox, page: PageSize): ItemBox | null {
  const x0 = Math.max(0, Math.min(page.w, Math.round(r.x0)))
  const y0 = Math.max(0, Math.min(page.h, Math.round(r.y0)))
  const x1 = Math.max(0, Math.min(page.w, Math.round(r.x1)))
  const y1 = Math.max(0, Math.min(page.h, Math.round(r.y1)))
  if (x1 - x0 < 2 || y1 - y0 < 2) return null
  return { x0, y0, x1, y1 }
}

export interface ResolveQuestionBoxesInput {
  items: RecognizedItem[]
  /** `structureLocalItems(rawText, { regions, withLineMeta: true }).lineMeta` */
  meta?: LocalStructLineMeta
  regions?: LocalOcrTextRegion[]
  layout?: LocalOcrLayoutBlock[]
  /** 本次 OCR 输入图的实际像素尺寸（单图） */
  page?: PageSize
  /**
   * D-283 / P-124（多图/多页）：每张输入图的实际像素尺寸，下标 = page_index。
   * 与 `page` 二选一，`pages` 优先；任一项无效即整批不下发框。
   */
  pages?: PageSize[]
}

export interface ResolveQuestionBoxesResult {
  /** 与 items 等长；同一道题（含全部小题）的成员拿到**相同坐标**的框；未定位到的题 / 适用不了时为 null */
  boxes: Array<ItemBox | null>
  /** 与 items 等长：box 所在页下标（0 起）；无框为 -1（D-283 多图/多页） */
  boxPages?: number[]
  /** D-293：与 items 等长；跨栏/跨页题为按阅读顺序的分段框数组，单段题为 null */
  boxSegments?: Array<ItemBoxSegment[] | null>
  /** 仅当页尺寸合法且至少产出一个框时返回，下标 = page_index */
  pages?: PageSize[]
  /** 兼容单图调用方：仅单页且产框时返回（= pages[0]） */
  page?: PageSize
}

interface BoxGroupInput {
  /** 同一框的成员（items 下标，可多个：大题含小题） */
  members: number[]
  /** 该组命中的 OCR 行下标（必须全部有效坐标、同一页） */
  lineIdxs: number[]
}

function normalizePages(page?: PageSize, pages?: PageSize[]): PageSize[] | null {
  const raw = pages && pages.length ? pages : page ? [page] : []
  if (!raw.length) return null
  const out: PageSize[] = []
  for (const p of raw) {
    const v = validPage(p)
    if (!v) return null
    out.push(v)
  }
  return out
}

function pageOfRegion(regions: LocalOcrTextRegion[], i: number): number {
  const p = Number(regions[i]?.page_index ?? 0)
  return Number.isFinite(p) && p >= 0 ? Math.floor(p) : 0
}

/**
 * D-306（思傅 2026-12-22 实测）：**手写作答 / 草稿行不参与出框与分栏检测**。
 *
 * 实测样张（1200×1600 作业页，题16 + 题23 三问含图1/2/3 + 大片手写解答）：
 *  - PPSV3 置信度：印刷题干/选项/图题 0.91–1.00；手写解答行 0.50–0.74（明显分层）；
 *  - 手写行既被并进最后一题（无题号续行），又是左右散布的短行 → 误导 detectColumns 把单栏页判成多栏，
 *    一题被切成 7 段框（含手写块），保存后题图是「题干 + 手写」纵向拼贴；
 *  - 故几何层按「行置信度 + 版面块归属」过滤（只影响框/分栏几何，**不动切题与 ocr_text 文字**）：
 *    低置信行仍可留 —— ① 位于含可靠行的同段落块（实测三栏小字 0.75 的题干行）；
 *    ② 位于 figure/image/table/chart 等图形块（图内标注）；纯低置信独立块（手写作答）才剔除；
 *    score 缺失/0 视为未知（照常可用）；组内无任何可用行时回退全部行（不让低质量扫描页丢框）。
 */
export const BOX_LINE_MIN_SCORE = 0.8

/** 行置信度本身是否可靠（score 缺失/0 视为未知，按可用处理） */
function lineScoreOk(regions: LocalOcrTextRegion[], i: number): boolean {
  const sc = Number(regions[i]?.score)
  if (!Number.isFinite(sc) || sc <= 0) return true
  return sc >= BOX_LINE_MIN_SCORE
}

/** 图形类版面块（图内标注行即使置信度低也属于题目区域） */
const FIGURE_LIKE_BLOCK_RE = /figure|image|chart|table|picture|seal/i

/**
 * 共用几何：把若干「成员组 + 命中行」合成页像素框（本地结构化与 VLM 近似框共用）。
 * 每个组必须：全部行有有效坐标、全部行在同一页且页尺寸合法；跨页/缺坐标 → 该组不出框。
 * 图形块并入仅在同页内按纵向带 + 横向同栏判定。D-283 / P-124（R9 口径统一）。
 */
function overlapArea(a: ItemBox, b: ItemBox): number {
  const w = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
  const h = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
  return w * h
}

// ---------------- D-293：跨栏 / 跨页题的分段框 ----------------

interface ColumnBand {
  x0: number
  x1: number
}

/**
 * 单页分栏检测（保守）：把全部窄文本行投影到 x 轴，找**没有任何文本行覆盖**的纵向空白带
 * （宽度 ≥ max(8px, 0.6% 页宽)）作为栏间空白；只有各栏宽度都 ≥ 12% 页宽、每栏至少 2 行才认定为多栏。
 * 宽行（> 50% 页宽，如通栏标题/横表）不参与投影，避免通栏标题把栏间空白填平。
 * 检测不到 / 条件不足 → 返回单栏（不切段，行为与旧版一致）。
 */
function detectColumns(
  lineRects: Array<ItemBox | null>,
  regions: LocalOcrTextRegion[],
  page: PageSize,
  pageIdx: number,
  isUsable: (i: number) => boolean,
): ColumnBand[] {
  const full: ColumnBand = { x0: 0, x1: page.w }
  const W = Math.max(1, Math.round(page.w))
  const diff = new Int32Array(W + 2)
  let first = W
  let last = -1
  let used = 0
  for (let i = 0; i < regions.length; i++) {
    if (pageOfRegion(regions, i) !== pageIdx) continue
    // D-306：低置信（手写/草稿）短行不参与投影，避免把单栏页误判成多栏
    if (!isUsable(i)) continue
    const r = lineRects[i]
    if (!r) continue
    const rw = r.x1 - r.x0
    if (rw <= 0 || rw > page.w * 0.5) continue
    const a = Math.max(0, Math.min(W, Math.floor(r.x0)))
    const b = Math.max(0, Math.min(W, Math.ceil(r.x1)))
    if (b <= a) continue
    diff[a]++
    diff[b]--
    used++
    if (a < first) first = a
    if (b > last) last = b
  }
  if (used < 4 || last - first < page.w * 0.4) return [full]
  const minGap = Math.max(8, page.w * 0.006)
  const cuts: Array<[number, number]> = []
  let cov = 0
  let z0 = -1
  for (let x = first; x < last; x++) {
    cov += diff[x]
    if (cov === 0) {
      if (z0 < 0) z0 = x
    } else if (z0 >= 0) {
      if (x - z0 >= minGap) cuts.push([z0, x])
      z0 = -1
    }
  }
  if (!cuts.length) return [full]
  const rawBands: Array<[number, number]> = []
  let start = 0
  for (const [a, b] of cuts) {
    rawBands.push([start, a])
    start = b
  }
  rawBands.push([start, W])
  const bands = rawBands.filter(([a, b]) => b - a > 0)
  if (bands.length < 2) return [full]
  const minBandW = page.w * 0.12
  const counts = new Array<number>(bands.length).fill(0)
  for (let i = 0; i < regions.length; i++) {
    if (pageOfRegion(regions, i) !== pageIdx) continue
    if (!isUsable(i)) continue
    const r = lineRects[i]
    if (!r || r.x1 - r.x0 > page.w * 0.5) continue
    const cx = (r.x0 + r.x1) / 2
    const bi = bands.findIndex(([a, b]) => cx >= a && cx <= b)
    if (bi >= 0) counts[bi]++
  }
  for (let i = 0; i < bands.length; i++) {
    if (bands[i][1] - bands[i][0] < minBandW || counts[i] < 2) return [full]
  }
  return bands.map(([a, b]) => ({ x0: a, x1: b }))
}

/**
 * 行属于哪一栏：按水平重叠最大者；同时明显跨两栏（第二栏也重叠 ≥ 行宽 25%）→ -1（跨栏行，
 * 不触发切段，仍留在当前段里）。不与任何栏重叠时按中心就近归属。
 */
function columnOfRect(r: ItemBox, cols: ColumnBand[]): number {
  if (cols.length <= 1) return 0
  const rw = Math.max(1, r.x1 - r.x0)
  let best = -1
  let bestOv = 0
  let second = -1
  let secondOv = 0
  for (let i = 0; i < cols.length; i++) {
    const ov = Math.max(0, Math.min(r.x1, cols[i].x1) - Math.max(r.x0, cols[i].x0))
    if (ov > bestOv) {
      second = best
      secondOv = bestOv
      best = i
      bestOv = ov
    } else if (ov > secondOv) {
      second = i
      secondOv = ov
    }
  }
  if (best < 0 || (bestOv < rw * 0.25 && second >= 0 && secondOv > bestOv)) {
    const cx = (r.x0 + r.x1) / 2
    let near = 0
    let nearD = Infinity
    for (let i = 0; i < cols.length; i++) {
      const d = cx < cols[i].x0 ? cols[i].x0 - cx : cx > cols[i].x1 ? cx - cols[i].x1 : 0
      if (d < nearD) {
        nearD = d
        near = i
      }
    }
    return near
  }
  if (best >= 0 && second >= 0 && bestOv >= rw * 0.25 && secondOv >= rw * 0.25) return -1
  return best
}

/**
 * 共用几何：把若干「成员组 + 命中行」合成页像素框（本地结构化与 VLM 近似框共用）。
 * D-293：同一道题的行按「页 + 栏」切成若干**分段**（顺序 = 行顺序 = 阅读顺序）：
 *  - 单栏/同页同栏 → 1 段，与旧版行为一致（box = 该段外接矩形）；
 *  - 跨栏（同一页多栏）或跨页（多图分页）→ 每段各自外接矩形，输出 `boxSegments[i]`
 *    （每段独立页坐标 + page_index），`box` 仍保留旧字段：同页多段取并集，跨页取首段（旧前端不乱拼两页坐标）；
 *  - 每组全部行须有有效坐标、页尺寸合法；缺坐标/退化框 → 该题不出框（不拿相邻题顶替）。
 * 图形块并入按「分段纵向带 + 同页横向同栏/最近」判定；D-285 版面文本块外扩并入块内行所在的分段。
 */
function composeBoxesFromGroups(args: {
  itemCount: number
  groups: BoxGroupInput[]
  regions: LocalOcrTextRegion[]
  layout?: LocalOcrLayoutBlock[]
  pages: PageSize[]
}): ResolveQuestionBoxesResult {
  const { itemCount, groups, regions, pages } = args
  const boxes: Array<ItemBox | null> = new Array(itemCount).fill(null)
  const boxPages: number[] = new Array(itemCount).fill(-1)
  const boxSegments: Array<ItemBoxSegment[] | null> = new Array(itemCount).fill(null)
  if (!itemCount || !groups.length) return { boxes, boxPages, boxSegments }

  const lineRects: Array<ItemBox | null> = regions.map((r) => tupleToBox(r.box))

  // D-285：版面文本块外扩——同一版面块（如整道题的段落块）里 OCR 漏检了一行（实测顶题首行被
  // PP-StructureV3 漏掉时），块 bbox 仍覆盖完整题面；只要该块内的全部 OCR 行都属于本题组，
  // 就把块 bbox 并入本题框（不跨题、不吞并任何别的题的行）。图形块仍由下方纵向带规则并入。
  const expandById = new Map<number, { rect: ItemBox; pageIdx: number }>()
  ;(args.layout || []).forEach((b, bi) => {
    const rect = tupleToBox(b.box)
    if (!rect) return
    const type = String(b?.type || '').toLowerCase()
    if (!/^(text|formula|figure_title|caption)$/.test(type)) return
    const p = Number(b.page_index ?? 0)
    const pageIdx = Number.isFinite(p) && p >= 0 ? Math.floor(p) : 0
    if (pageIdx < pages.length) expandById.set(bi, { rect, pageIdx })
  })
  const lineBlock: number[] = new Array(regions.length).fill(-1)
  const blockLines = new Map<number, number[]>()
  if (expandById.size) {
    for (let li = 0; li < regions.length; li++) {
      const r = lineRects[li]
      if (!r) continue
      const p = pageOfRegion(regions, li)
      let best = -1
      let bestScore = 0
      for (const [bi, eb] of expandById) {
        if (eb.pageIdx !== p) continue
        const score = overlapArea(r, eb.rect)
        if (score > bestScore) {
          bestScore = score
          best = bi
        }
      }
      lineBlock[li] = best
      if (best >= 0) {
        const arr = blockLines.get(best)
        if (arr) arr.push(li)
        else blockLines.set(best, [li])
      }
    }
  }

  // D-306：全量版面块归属（含 image/table/paragraph_title/vision_footnote 等非外扩块）+ 每块是否含可靠行。
  // 低置信行是否参与几何：位于含可靠行的同段落块（三栏小字题干）或图形类块（图内标注）→ 保留；
  // 落在「整块没有任何可靠行」的独立块（手写作答/草稿）→ 剔除；未归属任何块的低置信行也剔除。
  const layoutList = args.layout || []
  const blockTypeOf: string[] = layoutList.map((b) => String(b?.type || '').toLowerCase())
  const blockRects: Array<ItemBox | null> = layoutList.map((b) => tupleToBox(b.box))
  const blockPageOf: number[] = layoutList.map((b) => {
    const p = Number(b.page_index ?? 0)
    return Number.isFinite(p) && p >= 0 ? Math.floor(p) : 0
  })
  const ownerOf: number[] = new Array(regions.length).fill(-1)
  for (let li = 0; li < regions.length; li++) {
    const r = lineRects[li]
    if (!r) continue
    const p = pageOfRegion(regions, li)
    let best = -1
    let bestArea = 0
    for (let bi = 0; bi < blockRects.length; bi++) {
      const br = blockRects[bi]
      if (!br || blockPageOf[bi] !== p) continue
      const a = overlapArea(r, br)
      if (a > bestArea) {
        bestArea = a
        best = bi
      }
    }
    ownerOf[li] = best
  }
  const blockReliable: boolean[] = blockRects.map(() => false)
  for (let li = 0; li < regions.length; li++) {
    const bi = ownerOf[li] ?? -1
    if (bi >= 0 && lineScoreOk(regions, li)) blockReliable[bi] = true
  }
  const usableLine = (li: number): boolean => {
    if (lineScoreOk(regions, li)) return true
    const bi = ownerOf[li] ?? -1
    if (bi < 0) return false
    if (FIGURE_LIKE_BLOCK_RE.test(blockTypeOf[bi] || '')) return true
    return blockReliable[bi] === true
  }

  // D-293：逐页检测栏带（只做几何分组，不改变 OCR 文字/判定）
  const columnsByPage: ColumnBand[][] = pages.map((pg, pi) => detectColumns(lineRects, regions, pg, pi, usableLine))

  interface DraftSegment {
    rect: ItemBox
    pageIdx: number
    col: number
    lines: number[]
  }
  interface Draft {
    members: number[]
    segments: DraftSegment[]
  }
  const drafts: Draft[] = []
  const heightsByPage: number[][] = pages.map(() => [])

  for (const g of groups) {
    if (!g.members.length || !g.lineIdxs.length) continue
    // D-306：只用手写/低置信之外的可靠行算框；整组都是低置信行时回退全部行（不丢框）
    const strong = g.lineIdxs.filter((li) => usableLine(li))
    const useLines = strong.length ? strong : g.lineIdxs
    const segs: DraftSegment[] = []
    let cur: DraftSegment | null = null
    let ok = true
    for (const li of useLines) {
      const r = lineRects[li]
      if (!r) {
        ok = false
        break
      }
      const pi = pageOfRegion(regions, li)
      if (pi >= pages.length) {
        ok = false
        break
      }
      const cols = columnsByPage[pi]
      const col = cols.length > 1 ? columnOfRect(r, cols) : 0
      heightsByPage[pi].push(r.y1 - r.y0)
      const switchSeg = !cur || cur.pageIdx !== pi || (col >= 0 && cur.col >= 0 && col !== cur.col)
      if (switchSeg) {
        cur = { rect: { ...r }, pageIdx: pi, col: col >= 0 ? col : -1, lines: [li] }
        segs.push(cur)
      } else if (cur) {
        const merged = unionBoxes([cur.rect, r])
        if (merged) cur.rect = merged
        cur.lines.push(li)
        if (cur.col < 0 && col >= 0) cur.col = col
      }
    }
    if (!ok || !segs.length) continue

    // D-285 版面块外扩：块内全部行属于本题组 → 并入包含块内行最多的分段（同页）
    // D-306：组集合用过滤后的可靠行 —— 含低置信手写行的版面块不会整块扩进题框
    const groupSet = new Set(useLines)
    if (lineBlock.length) {
      const seen = new Set<number>()
      for (const li of useLines) {
        const bi = lineBlock[li] ?? -1
        if (bi < 0 || seen.has(bi)) continue
        seen.add(bi)
        const eb = expandById.get(bi)
        const all = blockLines.get(bi)
        if (!eb || !all || !all.length) continue
        if (!all.every((x) => groupSet.has(x))) continue
        let bestSeg = -1
        let bestCnt = 0
        for (let si = 0; si < segs.length; si++) {
          if (segs[si].pageIdx !== eb.pageIdx) continue
          let cnt = 0
          for (const x of all) if (segs[si].lines.includes(x)) cnt++
          if (cnt > bestCnt) {
            bestCnt = cnt
            bestSeg = si
          }
        }
        if (bestSeg >= 0 && bestCnt > 0) {
          const merged = unionBoxes([segs[bestSeg].rect, eb.rect])
          if (merged) segs[bestSeg].rect = merged
        }
      }
    }
    drafts.push({ members: g.members.slice(), segments: segs })
  }
  if (!drafts.length) return { boxes, boxPages, boxSegments }

  const medHByPage = pages.map((p, i) => {
    const m = median(heightsByPage[i])
    return m || Math.max(8, Math.min(p.w, p.h) * 0.02)
  })

  // 展平全部段落，按「分段」计算纵向带：下方下一个同页 + 同栏的其他题分段 top 为上界
  interface FlatSeg {
    owner: number
    rect: ItemBox
    pageIdx: number
    col: number
    upper: number
    top: number
  }
  const flat: FlatSeg[] = []
  for (let di = 0; di < drafts.length; di++) {
    for (const s of drafts[di].segments) {
      flat.push({ owner: di, rect: { ...s.rect }, pageIdx: s.pageIdx, col: s.col, top: s.rect.y0, upper: 0 })
    }
  }
  for (const s of flat) {
    const page = pages[s.pageIdx]
    const medH = medHByPage[s.pageIdx]
    let upper = s.rect.y1 + Math.max(6 * medH, page.h * 0.06)
    for (const other of flat) {
      if (other === s || other.owner === s.owner) continue
      if (other.pageIdx !== s.pageIdx) continue
      if (other.rect.y0 <= s.rect.y0) continue
      if (!horizontallyNear(s.rect, other.rect, page.w)) continue
      if (other.rect.y0 < upper) upper = other.rect.y0
    }
    s.upper = upper
  }

  // 非文本图形块：中心落在分段纵向带且同页、横向同栏/相邻 → 并入该分段框（不把另一栏的图拖进来）
  // D-306：版面块里落的全是低置信行（手写/草稿，含被错标 formula 的手写算式块）→ 不并入题框
  const weakBlocks = new Set<number>()
  for (const [bi, all] of blockLines) {
    if (all.length && !all.some((x) => lineScoreOk(regions, x))) weakBlocks.add(bi)
  }
  const figures = (args.layout || [])
    .map((b, bi) => ({ b, bi }))
    .filter(({ b, bi }) => FIGURE_BLOCK_RE.test(String(b?.type || '')) && !weakBlocks.has(bi))
    .map(({ b }) => {
      const rect = tupleToBox(b.box)
      if (!rect) return null
      const p = Number(b.page_index ?? 0)
      return { rect, pageIdx: Number.isFinite(p) && p >= 0 ? Math.floor(p) : 0 }
    })
    .filter((x): x is { rect: ItemBox; pageIdx: number } => !!x)
  for (const f of figures) {
    if (f.pageIdx >= pages.length) continue
    const page = pages[f.pageIdx]
    const fCols = columnsByPage[f.pageIdx]
    const fCol = fCols.length > 1 ? columnOfRect(f.rect, fCols) : 0
    const cy = (f.rect.y0 + f.rect.y1) / 2
    let hit = -1
    let hitGap = Infinity
    let hitOverlap = 0
    for (let i = 0; i < flat.length; i++) {
      const s = flat[i]
      if (s.pageIdx !== f.pageIdx) continue
      if (cy < s.top || cy >= s.upper) continue
      // D-293：多栏页里图块只能并入**同栏**分段，不能因「间距 ≤8% 页宽」把邻栏的图拖进来
      // （实测三栏页 Q24 的图 [858..1029] 被软并入 Q26 [1068..] 把整题框拉到邻栏）
      if (fCols.length > 1) {
        if (fCol >= 0 && s.col >= 0 && fCol !== s.col) continue
        if (fCol < 0 && xOverlap(s.rect, f.rect) <= 0) continue
      }
      if (!horizontallyNear(s.rect, f.rect, page.w)) continue
      const gap = Math.max(0, Math.max(s.rect.x0, f.rect.x0) - Math.min(s.rect.x1, f.rect.x1))
      const ov = xOverlap(s.rect, f.rect)
      if (hit < 0 || gap < hitGap - 0.5 || (Math.abs(gap - hitGap) <= 0.5 && ov > hitOverlap)) {
        hit = i
        hitGap = gap
        hitOverlap = ov
      }
    }
    if (hit >= 0) {
      const merged = unionBoxes([flat[hit].rect, f.rect])
      if (merged) flat[hit].rect = merged
    }
  }

  // 把合并后的分段框写回各自题目，逐一夹紧页内、丢弃退化段
  const flatByOwner: Map<number, FlatSeg[]> = new Map()
  for (const s of flat) {
    const arr = flatByOwner.get(s.owner)
    if (arr) arr.push(s)
    else flatByOwner.set(s.owner, [s])
  }
  let any = false
  for (let di = 0; di < drafts.length; di++) {
    const d = drafts[di]
    const list = flatByOwner.get(di) || []
    const valid: ItemBoxSegment[] = []
    for (const s of list) {
      const rect = clampBox(s.rect, pages[s.pageIdx])
      if (!rect) continue
      valid.push({ ...rect, page_index: s.pageIdx })
    }
    if (!valid.length) continue
    any = true
    const singlePage = valid.every((s) => s.page_index === valid[0].page_index)
    const legacyBox = singlePage ? unionBoxes(valid) : { x0: valid[0].x0, y0: valid[0].y0, x1: valid[0].x1, y1: valid[0].y1 }
    if (!legacyBox) continue
    for (const mi of d.members) {
      if (mi < 0 || mi >= itemCount) continue
      boxes[mi] = legacyBox
      boxPages[mi] = valid[0].page_index
      boxSegments[mi] = valid.length > 1 ? valid.map((s) => ({ ...s })) : null
    }
  }
  if (!any) return { boxes, boxPages, boxSegments }
  const result: ResolveQuestionBoxesResult = { boxes, boxPages, boxSegments, pages }
  if (pages.length === 1) result.page = pages[0]
  return result
}

/**
 * D-285：实测（2026-12-19 新样张 828x1171）OCR 漏检卷首第一题的题号行
 * （`6、若a为整数，关于x的不等式组…` 整行没进 text_regions），结构化后卷首题成为无题号的首项。
 * 只要这个首项具备「题目特征」（≥2 个 A-D 选项行，或 ≥3 行 + 含数学符号 + ≥8 个汉字），
 * 仍按一道主题出框（卷头/标题不会同时长这样）；非首项不适用（不把碎片当题）。
 */
function looksLikeUnnumberedQuestion(text: string): boolean {
  const t = (text || '').trim()
  if (!t) return false
  const cjk = (t.match(/[\u4e00-\u9fa5]/g) || []).length
  if (cjk < 6) return false
  const lines = t.split(/\r?\n+/).map((s) => s.trim()).filter(Boolean)
  const optLetters = new Set<string>()
  for (const ln of lines) {
    const m = /^([A-D])[\s.．、)）:：]/.exec(ln)
    if (m) optLetters.add(m[1])
  }
  if (optLetters.size >= 2) return true
  return lines.length >= 3 && /[0-9xX≤≥=<>√△∠]/.test(t) && cjk >= 8
}

/**
 * 解析每题分题框（本地结构化路径）。任何前提不满足（无 page / 无 lineMeta / 行与 text_regions
 * 数量不一致 / 全部题都没有可靠坐标）时返回全 null 且不带 page —— 调用方据此不下发框。
 */
export function resolveQuestionBoxes(input: ResolveQuestionBoxesInput): ResolveQuestionBoxesResult {
  const n = input.items?.length ?? 0
  const boxes: Array<ItemBox | null> = new Array(n).fill(null)
  const empty: ResolveQuestionBoxesResult = { boxes }
  const pages = normalizePages(input.page, input.pages)
  if (!pages || n === 0) return empty

  const meta = input.meta
  const regions = input.regions || []
  if (!meta || !Array.isArray(meta.lines) || !Array.isArray(meta.itemLines)) return empty
  if (!regions.length || meta.lines.length !== regions.length) return empty
  if (meta.itemLines.length !== n) return empty

  const firstLineOf = (i: number): string => {
    for (const li of meta.itemLines[i] || []) {
      const t = (meta.lines[li] || '').trim()
      if (t) return t
    }
    return ''
  }

  const itemTextOf = (i: number): string =>
    (meta.itemLines[i] || [])
      .map((li) => (meta.lines[li] || '').trim())
      .filter(Boolean)
      .join('\n')

  interface GroupDraft {
    root: number
    members: number[]
    lineIdxs: number[]
  }
  const groups: GroupDraft[] = []
  let current = -1
  for (let i = 0; i < n; i++) {
    let kind = classifyQuestionLine(firstLineOf(i))
    if (kind === 'none' && i === 0 && groups.length === 0 && looksLikeUnnumberedQuestion(itemTextOf(i))) {
      kind = 'main'
    }
    if (kind === 'section' || kind === 'none') {
      current = -1
      continue
    }
    const idxs = (meta.itemLines[i] || []).slice()
    if (kind === 'sub' && current >= 0) {
      groups[current].members.push(i)
      groups[current].lineIdxs.push(...idxs)
      continue
    }
    groups.push({ root: i, members: [i], lineIdxs: idxs })
    current = groups.length - 1
  }

  const out = composeBoxesFromGroups({
    itemCount: n,
    groups,
    regions,
    layout: input.layout,
    pages,
  })
  if (!out.pages) return empty
  return out
}

// ---------------- D-283 / P-124：VLM 语义切分近似框（锚点文本匹配） ----------------

/** 文本归一：去掉空白与常见标点，只留可比较的实义字符（小写化） */
function normAnchor(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。、；：？！,.;:?!'"“”‘’（）()【】\[\]{}<>《》·…—\-_~`]/g, '')
}

/** 锚点最短归一长度：过短（如 "1." / "A"）不足以唯一指认，不作为命中依据 */
const VLM_MIN_ANCHOR = 4
/** 单行向前搜索行的窗口上限（防止匹配跳到很远的别题行） */
const VLM_MAX_SKIP_LINES = 80

function anchorSimilar(regionTok: string, itemTok: string): boolean {
  if (regionTok.length < VLM_MIN_ANCHOR || itemTok.length < VLM_MIN_ANCHOR) return false
  return regionTok.includes(itemTok) || itemTok.includes(regionTok)
}

export interface ResolveVlmBoxesInput {
  items: RecognizedItem[]
  regions?: LocalOcrTextRegion[]
  layout?: LocalOcrLayoutBlock[]
  page?: PageSize
  pages?: PageSize[]
}

/**
 * VLM 语义切分路径的**近似框**（D-283 / P-124 R4）：
 *  - 只做「锚点文本 → OCR 行」的确定性匹配：按 VLM items 顺序，逐条把该题文本行
 *    （归一后 ≥ 4 字）在 OCR 行序列里从游标往后找**整行包含**的命中行；游标只前进不复用
 *    （命中后下一题只能从更后面的行找 ⇒ 不会拿相邻题的框顶替）；
 *  - 只把命中行 union 成框（+ 同页题下图块并入，几何完全复用 composeBoxesFromGroups）；
 *  - 匹配不到任何行 / 命中行跨页 / 页尺寸无效 → 该题不出框（不编框，D-020）；
 *  - 返回结构与 resolveQuestionBoxes 一致（boxes/boxPages/pages/page）。
 */
export function resolveVlmBoxes(input: ResolveVlmBoxesInput): ResolveQuestionBoxesResult {
  const n = input.items?.length ?? 0
  const boxes: Array<ItemBox | null> = new Array(n).fill(null)
  const empty: ResolveQuestionBoxesResult = { boxes }
  const pages = normalizePages(input.page, input.pages)
  const regions = input.regions || []
  if (!pages || n === 0 || !regions.length) return empty

  const regionToks = regions.map((r) => normAnchor(r.text))
  const groups: BoxGroupInput[] = []
  let cursor = 0

  for (let i = 0; i < n; i++) {
    const content = String(input.items[i]?.question_content || '')
    const lineToks = content
      .split(/\r?\n+/)
      .map((s) => normAnchor(s))
      .filter((t) => t.length >= VLM_MIN_ANCHOR)
    if (!lineToks.length) continue

    const matched: number[] = []
    let lastHit = cursor - 1
    for (const tok of lineToks) {
      const start = Math.max(cursor, lastHit + 1)
      const limit = Math.min(regions.length, start + VLM_MAX_SKIP_LINES)
      let hit = -1
      for (let j = start; j < limit; j++) {
        if (anchorSimilar(regionToks[j], tok)) {
          hit = j
          break
        }
      }
      if (hit < 0) {
        // 锚点没命中：已命中行仍保留（题内后续行可能被 OCR 合并/折行），但不再继续找
        if (matched.length) break
        continue
      }
      matched.push(hit)
      lastHit = hit
    }
    if (!matched.length) continue
    // 游标推进到本题最后一个命中行之后：后面的题不得复用更早的行（不顶替）
    cursor = matched[matched.length - 1] + 1
    groups.push({ members: [i], lineIdxs: matched })
  }

  if (!groups.length) return empty
  const out = composeBoxesFromGroups({
    itemCount: n,
    groups,
    regions,
    layout: input.layout,
    pages,
  })
  if (!out.pages) return empty
  return out
}
