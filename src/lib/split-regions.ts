/**
 * D-303 / P-143：「题答分传」按题号存储框选区域（纯函数，零依赖，可被门禁离线实跑）。
 *
 * 数据模型：一道题 = 题号 + 题目区域分段（可同页/跨栏/跨页）+ 答案区域分段（可同页/不同页）
 * + 题目图形（手绘框选裁出）+ 隐藏 OCR 文字（按当前框从页 OCR 段落重划，不展示，保存为 ocr_text）。
 * 保存时按当前框高分裁图：题目区域/图形 → question_images，答案区域 → answer_images。
 */
import {
  ocrTextForSegments,
  fitAdjustedBox,
  type AutoFigure,
  type BoxRect,
  type BoxSegment,
  type OcrTextRegion,
  type PageDim,
} from './question-box-groups'

/** 区域种类：stem=题目区域｜answer=答案区域｜figure=题目图形 */
export type SplitRegionKind = 'stem' | 'answer' | 'figure'

export const MAX_SPLIT_QUESTIONS = 30
export const MAX_SPLIT_SEGMENTS = 9
export const MAX_SPLIT_FIGURES = 9
/** 区域最小边（页像素），防拖成退化框 */
export const MIN_SPLIT_BOX = 12

export interface SplitQuestion {
  id: number
  /** 题号（印刷题号，如 '3' / '一6'；空 = 未设题号，按列表序号展示） */
  label: string
  /** 题目区域（按阅读顺序；可多段） */
  stemSegments: BoxSegment[]
  /** 答案区域（同页或不同页；可多段） */
  answerSegments: BoxSegment[]
  /** 题目图形（手绘框选裁出；随题追加到 question_images） */
  figures: AutoFigure[]
  /** 隐藏 OCR 文字（题目区 + 答案区按当前框重划；不展示，保存为 ocr_text） */
  ocrText: string
}

/** 按题号存入区域的种子（来自题号提取的候选框） */
export interface SplitRegionSeed {
  label: string
  pageIndex: number
  stemBox: BoxRect
  answerBox?: BoxRect | null
}

const cloneBox = (b: BoxRect): BoxRect => ({
  x0: Math.round(b.x0),
  y0: Math.round(b.y0),
  x1: Math.round(b.x1),
  y1: Math.round(b.y1),
})

const cloneSegment = (s: BoxSegment): BoxSegment => ({
  box: cloneBox(s.box),
  page_index: Number.isFinite(Number(s.page_index)) && Number(s.page_index) >= 0 ? Math.floor(Number(s.page_index)) : 0,
})

const dimOf = (pageDims: Record<number, PageDim | undefined>, pageIndex: number): PageDim | undefined => {
  const d = pageDims[pageIndex]
  return d && d.w > 0 && d.h > 0 ? d : undefined
}

/** 按当前框从页 OCR 段落重划隐藏文字（题目区 + 答案区）；regions 缺失/空时保留原标题文字 */
export function recalcSplitQuestionText(
  q: SplitQuestion,
  regions?: OcrTextRegion[] | null,
): SplitQuestion {
  const stem = ocrTextForSegments(regions, q.stemSegments)
  const ans = ocrTextForSegments(regions, q.answerSegments)
  if (stem === null && ans === null) return q
  const text = [stem ?? '', ans ?? ''].map((t) => t.trim()).filter(Boolean).join('\n')
  if (text === q.ocrText) return q
  return { ...q, ocrText: text }
}

export function createSplitQuestion(
  id: number,
  label: string,
  stemSegments: BoxSegment[],
  answerSegments: BoxSegment[] = [],
  figures: AutoFigure[] = [],
  regions?: OcrTextRegion[] | null,
): SplitQuestion {
  const q: SplitQuestion = {
    id,
    label: String(label || '').trim(),
    stemSegments: stemSegments.map(cloneSegment),
    answerSegments: answerSegments.map(cloneSegment),
    figures: figures.map((f) => ({ ...f, box: cloneBox(f.box) })),
    ocrText: '',
  }
  return recalcSplitQuestionText(q, regions)
}

/** 按题号合并候选框：同题号已存在 ⇒ 替换其题目/答案区域（保留图形）；不存在 ⇒ 追加新题 */
export function upsertSplitRegionSeeds(
  list: SplitQuestion[],
  seeds: SplitRegionSeed[],
  nextId: () => number,
  pageDims: Record<number, PageDim | undefined>,
  regions?: OcrTextRegion[] | null,
): { list: SplitQuestion[]; added: number; updated: number } {
  let out = list.slice()
  let added = 0
  let updated = 0
  for (const seed of seeds) {
    const pi = Number.isFinite(Number(seed.pageIndex)) && Number(seed.pageIndex) >= 0 ? Math.floor(Number(seed.pageIndex)) : 0
    const dim = dimOf(pageDims, pi)
    if (!dim) continue
    const stemBox = fitAdjustedBox(seed.stemBox, dim, MIN_SPLIT_BOX)
    if (!(stemBox.x1 > stemBox.x0 && stemBox.y1 > stemBox.y0)) continue
    const stemSegments: BoxSegment[] = [{ box: stemBox, page_index: pi }]
    let answerSegments: BoxSegment[] | null = null
    if (seed.answerBox) {
      const ab = fitAdjustedBox(seed.answerBox, dim, MIN_SPLIT_BOX)
      if (ab.x1 > ab.x0 && ab.y1 > ab.y0) answerSegments = [{ box: ab, page_index: pi }]
    }
    const label = String(seed.label || '').trim()
    const hitIdx = label ? out.findIndex((q) => q.label === label) : -1
    if (hitIdx >= 0) {
      const prev = out[hitIdx]
      const next = recalcSplitQuestionText(
        {
          ...prev,
          stemSegments,
          answerSegments: answerSegments ?? prev.answerSegments,
        },
        regions,
      )
      out = out.map((q, i) => (i === hitIdx ? next : q))
      updated++
    } else {
      if (out.length >= MAX_SPLIT_QUESTIONS) continue
      out = [...out, createSplitQuestion(nextId(), label, stemSegments, answerSegments ?? [], [], regions)]
      added++
    }
  }
  return { list: out, added, updated }
}

/** 拖拽/调边后的区域写回（按页尺寸夹紧、最小边限制）；无效返回 null */
export function adjustSplitRegion(
  q: SplitQuestion,
  kind: SplitRegionKind,
  index: number,
  rawBox: BoxRect,
  pageDims: Record<number, PageDim | undefined>,
  regions?: OcrTextRegion[] | null,
): SplitQuestion | null {
  if (!rawBox || typeof rawBox !== 'object') return null
  if (kind === 'figure') {
    const fig = q.figures[index]
    if (!fig) return null
    const dim = dimOf(pageDims, fig.page_index)
    if (!dim) return null
    const box = fitAdjustedBox(rawBox, dim, MIN_SPLIT_BOX)
    const figures = q.figures.map((f, i) => (i === index ? { ...f, box } : f))
    return { ...q, figures }
  }
  const segs = kind === 'stem' ? q.stemSegments : q.answerSegments
  const seg = segs[index]
  if (!seg) return null
  const dim = dimOf(pageDims, seg.page_index)
  if (!dim) return null
  const box = fitAdjustedBox(rawBox, dim, MIN_SPLIT_BOX)
  const nextSegs = segs.map((s, i) => (i === index ? { box, page_index: s.page_index } : s))
  const next: SplitQuestion = kind === 'stem'
    ? { ...q, stemSegments: nextSegs }
    : { ...q, answerSegments: nextSegs }
  return recalcSplitQuestionText(next, regions)
}

/** 追加一块题目/答案区域（同页重复框跳过；上限 MAX_SPLIT_SEGMENTS）；无效/满返回原题 */
export function addSplitRegionSegment(
  q: SplitQuestion,
  kind: 'stem' | 'answer',
  seg: BoxSegment,
  pageDims: Record<number, PageDim | undefined>,
  regions?: OcrTextRegion[] | null,
): SplitQuestion {
  const pi = Number.isFinite(Number(seg?.page_index)) && Number(seg.page_index) >= 0 ? Math.floor(Number(seg.page_index)) : 0
  const dim = dimOf(pageDims, pi)
  if (!dim || !seg?.box) return q
  const box = fitAdjustedBox(seg.box, dim, MIN_SPLIT_BOX)
  if (!(box.x1 > box.x0 && box.y1 > box.y0)) return q
  const list = kind === 'stem' ? q.stemSegments : q.answerSegments
  if (list.length >= MAX_SPLIT_SEGMENTS) return q
  const same = list.some(
    (s) => s.page_index === pi
      && s.box.x0 === box.x0 && s.box.y0 === box.y0 && s.box.x1 === box.x1 && s.box.y1 === box.y1,
  )
  if (same) return q
  const nextSegs = [...list, { box, page_index: pi }]
  const next: SplitQuestion = kind === 'stem'
    ? { ...q, stemSegments: nextSegs }
    : { ...q, answerSegments: nextSegs }
  return recalcSplitQuestionText(next, regions)
}

/** 追加一张题目图形（上限 MAX_SPLIT_FIGURES）；满返回原题 */
export function attachSplitFigure(q: SplitQuestion, figure: AutoFigure): SplitQuestion {
  if (!figure || !figure.key) return q
  if (q.figures.length >= MAX_SPLIT_FIGURES) return q
  return { ...q, figures: [...q.figures, { ...figure, box: cloneBox(figure.box) }] }
}

/**
 * 删除一块区域/图形；题目区域删空（无题目框）时整题移除（返回 null）。
 * 答案区域删空仍保留题目（题目区域才是入库必需）。
 */
export function removeSplitRegion(
  q: SplitQuestion,
  kind: SplitRegionKind,
  index: number,
  regions?: OcrTextRegion[] | null,
): SplitQuestion | null {
  if (kind === 'figure') {
    if (index < 0 || index >= q.figures.length) return q
    return { ...q, figures: q.figures.filter((_, i) => i !== index) }
  }
  const segs = kind === 'stem' ? q.stemSegments : q.answerSegments
  if (index < 0 || index >= segs.length) return q
  const nextSegs = segs.filter((_, i) => i !== index)
  if (kind === 'stem' && nextSegs.length === 0) return null
  const next: SplitQuestion = kind === 'stem'
    ? { ...q, stemSegments: nextSegs }
    : { ...q, answerSegments: nextSegs }
  return recalcSplitQuestionText(next, regions)
}

/** 来源页 OCR 后页尺寸变化时，按比例缩放该页上的全部区域与图形（保持相对位置） */
export function rescaleSplitQuestionPage(
  q: SplitQuestion,
  pageIndex: number,
  from: PageDim,
  to: PageDim,
): SplitQuestion {
  if (!(from?.w > 0) || !(from?.h > 0) || !(to?.w > 0) || !(to?.h > 0)) return q
  if (from.w === to.w && from.h === to.h) return q
  const rx = to.w / from.w
  const ry = to.h / from.h
  const scaleBox = (b: BoxRect): BoxRect => {
    const x0 = Math.max(0, Math.min(Math.round(to.w), Math.round(b.x0 * rx)))
    const y0 = Math.max(0, Math.min(Math.round(to.h), Math.round(b.y0 * ry)))
    const x1 = Math.max(0, Math.min(Math.round(to.w), Math.round(b.x1 * rx)))
    const y1 = Math.max(0, Math.min(Math.round(to.h), Math.round(b.y1 * ry)))
    return { x0, y0, x1: Math.max(x0 + 1, x1), y1: Math.max(y0 + 1, y1) }
  }
  const scaleSegs = (segs: BoxSegment[]): BoxSegment[] =>
    segs.map((s) => (s.page_index === pageIndex ? { box: scaleBox(s.box), page_index: s.page_index } : s))
  return {
    ...q,
    stemSegments: scaleSegs(q.stemSegments),
    answerSegments: scaleSegs(q.answerSegments),
    figures: q.figures.map((f) => (f.page_index === pageIndex ? { ...f, box: scaleBox(f.box) } : f)),
  }
}

/** 本题涉及的全部来源页下标（去重、升序） */
export function splitQuestionPageIndexes(q: SplitQuestion): number[] {
  const set = new Set<number>()
  for (const s of q.stemSegments) set.add(s.page_index)
  for (const s of q.answerSegments) set.add(s.page_index)
  for (const f of q.figures) set.add(f.page_index)
  return Array.from(set).sort((a, b) => a - b)
}

/** 看板/底部汇总：题数、题目区域块数、答案区域块数、图形张数、隐藏文字字数、缺题目框题数 */
export function summarizeSplitQuestions(list: SplitQuestion[]): {
  questions: number
  stemSegments: number
  answerSegments: number
  figures: number
  hiddenChars: number
  missingStem: number
} {
  let stemSegments = 0
  let answerSegments = 0
  let figures = 0
  let hiddenChars = 0
  let missingStem = 0
  for (const q of list) {
    stemSegments += q.stemSegments.length
    answerSegments += q.answerSegments.length
    figures += q.figures.length
    hiddenChars += q.ocrText.length
    if (!q.stemSegments.length) missingStem++
  }
  return { questions: list.length, stemSegments, answerSegments, figures, hiddenChars, missingStem }
}
