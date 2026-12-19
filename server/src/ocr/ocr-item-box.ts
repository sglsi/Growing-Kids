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
 * 共用几何：把若干「成员组 + 命中行」合成页像素框（本地结构化与 VLM 近似框共用）。
 * 每个组必须：全部行有有效坐标、全部行在同一页且页尺寸合法；跨页/缺坐标 → 该组不出框。
 * 图形块并入仅在同页内按纵向带 + 横向同栏判定。D-283 / P-124（R9 口径统一）。
 */
function overlapArea(a: ItemBox, b: ItemBox): number {
  const w = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
  const h = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
  return w * h
}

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
  if (!itemCount || !groups.length) return { boxes, boxPages }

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

  interface Draft {
    members: number[]
    rect: ItemBox
    pageIdx: number
  }
  const drafts: Draft[] = []
  const heightsByPage: number[][] = pages.map(() => [])

  for (const g of groups) {
    if (!g.members.length || !g.lineIdxs.length) continue
    const pageIdx = pageOfRegion(regions, g.lineIdxs[0])
    if (pageIdx >= pages.length) continue
    const rects: ItemBox[] = []
    let ok = true
    for (const li of g.lineIdxs) {
      if (pageOfRegion(regions, li) !== pageIdx) {
        // D-283：跨页的同一组拿不准，不把两页坐标拼在一起 → 该组不出框
        ok = false
        break
      }
      const r = lineRects[li]
      if (!r) {
        ok = false
        break
      }
      rects.push(r)
      heightsByPage[pageIdx].push(r.y1 - r.y0)
    }
    if (!ok) continue
    let union = unionBoxes(rects)
    if (!union) continue
    // D-285：若本题组完整拥有某个版面文本块（块内全部 OCR 行都在本题组），并入块 bbox
    if (lineBlock.length) {
      const groupSet = new Set(g.lineIdxs)
      const seen = new Set<number>()
      for (const li of g.lineIdxs) {
        const bi = lineBlock[li] ?? -1
        if (bi < 0 || seen.has(bi)) continue
        seen.add(bi)
        const eb = expandById.get(bi)
        const all = blockLines.get(bi)
        if (!eb || eb.pageIdx !== pageIdx || !all || !all.length) continue
        if (!all.every((x) => groupSet.has(x))) continue
        const merged = unionBoxes([union, eb.rect])
        if (merged) union = merged
      }
    }
    drafts.push({ members: g.members.slice(), rect: union, pageIdx })
  }
  if (!drafts.length) return { boxes, boxPages }

  const medHByPage = pages.map((p, i) => {
    const m = median(heightsByPage[i])
    return m || Math.max(8, Math.min(p.w, p.h) * 0.02)
  })

  // 先按未扩展的矩形算每题的纵向带宽上界：下方下一个「同页 + 同栏」题的 top；没有则向下放一个余量
  const bands = drafts.map((d) => {
    const page = pages[d.pageIdx]
    const medH = medHByPage[d.pageIdx]
    let upper = d.rect.y1 + Math.max(6 * medH, page.h * 0.06)
    for (const other of drafts) {
      if (other === d) continue
      if (other.pageIdx !== d.pageIdx) continue
      if (other.rect.y0 <= d.rect.y0) continue
      if (!horizontallyNear(d.rect, other.rect, page.w)) continue
      if (other.rect.y0 < upper) upper = other.rect.y0
    }
    return { pageIdx: d.pageIdx, top: d.rect.y0, bottom: d.rect.y1, upper }
  })

  // 非文本图形块：中心落在本题纵向带且同页、横向同栏/相邻时并入本题框
  const figures = (args.layout || [])
    .filter((b) => FIGURE_BLOCK_RE.test(String(b?.type || '')))
    .map((b) => {
      const rect = tupleToBox(b.box)
      if (!rect) return null
      const p = Number(b.page_index ?? 0)
      return { rect, pageIdx: Number.isFinite(p) && p >= 0 ? Math.floor(p) : 0 }
    })
    .filter((x): x is { rect: ItemBox; pageIdx: number } => !!x)
  for (const f of figures) {
    if (f.pageIdx >= pages.length) continue
    const page = pages[f.pageIdx]
    const cy = (f.rect.y0 + f.rect.y1) / 2
    let hit = -1
    for (let i = 0; i < drafts.length; i++) {
      const b = bands[i]
      if (b.pageIdx !== f.pageIdx) continue
      if (cy < b.top || cy >= b.upper) continue
      if (!horizontallyNear(drafts[i].rect, f.rect, page.w)) continue
      // 多栏时取横向最近的一个
      if (hit < 0) hit = i
      else {
        const curGap = Math.max(0, Math.max(drafts[hit].rect.x0, f.rect.x0) - Math.min(drafts[hit].rect.x1, f.rect.x1))
        const newGap = Math.max(0, Math.max(drafts[i].rect.x0, f.rect.x0) - Math.min(drafts[i].rect.x1, f.rect.x1))
        if (newGap < curGap) hit = i
      }
    }
    if (hit >= 0) {
      const merged = unionBoxes([drafts[hit].rect, f.rect])
      if (merged) drafts[hit].rect = merged
    }
  }

  let any = false
  for (const d of drafts) {
    const rect = clampBox(d.rect, pages[d.pageIdx])
    if (!rect) continue
    any = true
    for (const mi of d.members) {
      if (mi < 0 || mi >= itemCount) continue
      boxes[mi] = rect
      boxPages[mi] = d.pageIdx
    }
  }
  if (!any) return { boxes, boxPages }
  const result: ResolveQuestionBoxesResult = { boxes, boxPages, pages }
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
