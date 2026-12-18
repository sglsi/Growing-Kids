/**
 * D-281 / P-122：「自动分题」单页分题框映射（纯函数，零依赖）。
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
}

export interface ResolveQuestionBoxesResult {
  /** 与 items 等长；同一道题（含全部小题）的成员拿到**相同坐标**的框；未定位到的题 / 适用不了时为 null */
  boxes: Array<ItemBox | null>
  /** 仅当 page 合法且至少产出一个框时返回 */
  page?: PageSize
}

/**
 * 解析每题分题框。任何前提不满足（无 page / 无 lineMeta / 行与 text_regions 数量不一致 /
 * 全部题都没有可靠坐标）时返回全 null 且不带 page —— 调用方据此不下发框，前端自动隐藏叠加层。
 */
export function resolveQuestionBoxes(input: ResolveQuestionBoxesInput): ResolveQuestionBoxesResult {
  const n = input.items?.length ?? 0
  const boxes: Array<ItemBox | null> = new Array(n).fill(null)
  const empty: ResolveQuestionBoxesResult = { boxes }
  const page = validPage(input.page)
  if (!page || n === 0) return empty

  const meta = input.meta
  const regions = input.regions || []
  if (!meta || !Array.isArray(meta.lines) || !Array.isArray(meta.itemLines)) return empty
  if (!regions.length || meta.lines.length !== regions.length) return empty
  if (meta.itemLines.length !== n) return empty

  // 行下标 → 原图框（仅一一对应时可信；任一行框无效都按缺坐标处理）
  const lineRects: Array<ItemBox | null> = meta.lines.map((_, i) => tupleToBox(regions[i]?.box))

  const firstLineOf = (i: number): string => {
    for (const li of meta.itemLines[i] || []) {
      const t = (meta.lines[li] || '').trim()
      if (t) return t
    }
    return ''
  }

  interface GroupDraft {
    root: number
    members: number[]
    lineIdxs: number[]
  }
  const groups: GroupDraft[] = []
  let current = -1
  for (let i = 0; i < n; i++) {
    const kind = classifyQuestionLine(firstLineOf(i))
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

  // 每组：题内全部行 union；要求该组所有行都有有效坐标（部分缺失说明映射不可信，不出框）
  const drafts: Array<{ group: GroupDraft; rect: ItemBox }> = []
  const allHeights: number[] = []
  for (const g of groups) {
    if (!g.lineIdxs.length) continue
    const rects: ItemBox[] = []
    let complete = true
    for (const li of g.lineIdxs) {
      const r = lineRects[li]
      if (!r) {
        complete = false
        break
      }
      rects.push(r)
      allHeights.push(r.y1 - r.y0)
    }
    if (!complete) continue
    const union = unionBoxes(rects)
    if (union) drafts.push({ group: g, rect: union })
  }
  if (!drafts.length) return empty

  const medH = median(allHeights) || Math.max(8, Math.min(page.w, page.h) * 0.02)

  // 先按未扩展的矩形算每题的纵向带宽上界：下方下一个「同栏」题的 top；没有则向下放一个余量
  const bands = drafts.map((d) => {
    let upper = d.rect.y1 + Math.max(6 * medH, page.h * 0.06)
    for (const other of drafts) {
      if (other === d) continue
      if (other.rect.y0 <= d.rect.y0) continue
      if (!horizontallyNear(d.rect, other.rect, page.w)) continue
      if (other.rect.y0 < upper) upper = other.rect.y0
    }
    return { top: d.rect.y0, bottom: d.rect.y1, upper }
  })

  // 非文本图形块：中心落在本题纵向带且横向同栏/相邻时并入本题框
  const figures = (input.layout || [])
    .filter((b) => FIGURE_BLOCK_RE.test(String(b?.type || '')))
    .map((b) => tupleToBox(b.box))
    .filter((r): r is ItemBox => !!r)
  for (const f of figures) {
    const cy = (f.y0 + f.y1) / 2
    let hit = -1
    for (let i = 0; i < drafts.length; i++) {
      const b = bands[i]
      if (cy < b.top || cy >= b.upper) continue
      if (!horizontallyNear(drafts[i].rect, f, page.w)) continue
      // 多栏时取横向最近的一个
      if (hit < 0) hit = i
      else {
        const curGap = Math.max(0, Math.max(drafts[hit].rect.x0, f.x0) - Math.min(drafts[hit].rect.x1, f.x1))
        const newGap = Math.max(0, Math.max(drafts[i].rect.x0, f.x0) - Math.min(drafts[i].rect.x1, f.x1))
        if (newGap < curGap) hit = i
      }
    }
    if (hit >= 0) {
      const merged = unionBoxes([drafts[hit].rect, f])
      if (merged) drafts[hit].rect = merged
    }
  }

  let any = false
  for (const d of drafts) {
    const rect = clampBox(d.rect, page)
    if (!rect) continue
    any = true
    for (const mi of d.group.members) boxes[mi] = rect
  }
  if (!any) return empty
  return { boxes, page }
}
