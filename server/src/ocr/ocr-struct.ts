/**
 * 本地题目结构化（主路径，零 VLM 依赖）
 * ------------------------------------------------------------------
 * 目标：把本地 OCR 侧车输出的纯文字，按中小学试卷的编号约定切成一道道题，
 * 并复用 ocr-hierarchy 推断大题/小题父子关系、回填大题题干。
 *
 * 为什么要有它：此前"本地 OCR 出文字 → 再喂 VLM 做语义切分"，VLM 在主路径上，
 * 既慢（每次识别都要跑一次大模型）、又受 COZE_API_TOKEN 凭证约束、还引入不确定性。
 * 而"按题号切分"本质上是确定性规则题 —— 交给 VLM 是杀鸡用牛刀。
 * 改造后：本地结构化为主路径，VLM 仅在本地质量不达标时兜底（见 ocr.service）。
 *
 * 输入：本地 OCR 的 raw_text（优先）+ text_regions（用于无换行时按 y 坐标恢复行序）。
 */
import type { RecognizedItem, LocalOcrTextRegion } from './ocr.types'
import { inferHierarchy, isMajorKind, linkHierarchy, parseQuestionNumber } from './ocr-hierarchy'

/** 本地结构化的质量自评：供调用方决定是否需要 VLM 兜底 */
export interface LocalStructQuality {
  ok: boolean
  reason: string
  /** 切出的题目数 */
  count: number
  /** 题目平均字符长度（过短说明切碎了） */
  avgLen: number
  /** 是否识别出层级（存在父子关系） */
  hasHierarchy: boolean
  /** 由推断（而非模型标注）得到的父子关系条数 */
  inferred: number
}

/**
 * D-281 / P-122：结构化的逐题原文行归属。
 * 每个 items[i] 对应 toLines() 后的若干原始行下标（顺序不变；短碎片并入上一题时行集一并并入）。
 * 供 `ocr-item-box` 把「题」映射回 OCR 行坐标（分题框），不改变任何切题结果。
 */
export interface LocalStructLineMeta {
  itemLines: number[][]
  lines: string[]
}

export interface LocalStructResult {
  items: RecognizedItem[]
  quality: LocalStructQuality
  /** 仅当 opts.withLineMeta 为 true 时返回 */
  lineMeta?: LocalStructLineMeta
}

/** 质量门槛（设计常数，非回归棘轮） */
export const LOCAL_STRUCT_MIN_AVG_LEN = 12 // 单题平均字符低于此值视为切碎
export const LOCAL_STRUCT_MIN_CONFIDENCE = 0.6 // OCR 侧车自评置信度低于此值视为不可信

/** 把 text_regions 按 y 坐标聚成行，恢复阅读顺序（raw_text 无换行时的兜底） */
function regionsToLines(regions: LocalOcrTextRegion[]): string[] {
  if (!regions.length) return []
  const sorted = [...regions].sort((a, b) => {
    const ay = Math.min(a.box[1], a.box[3])
    const by = Math.min(b.box[1], b.box[3])
    if (Math.abs(ay - by) > 12) return ay - by
    return Math.min(a.box[0], a.box[2]) - Math.min(b.box[0], b.box[2])
  })
  const lines: string[] = []
  let curY = -999
  let cur = ''
  for (const r of sorted) {
    const y = Math.min(r.box[1], r.box[3])
    if (Math.abs(y - curY) > 12) {
      if (cur) lines.push(cur)
      cur = r.text || ''
      curY = y
    } else {
      cur += (cur ? ' ' : '') + (r.text || '')
    }
  }
  if (cur) lines.push(cur)
  return lines
}

/** 归一化输入为行数组 */
function toLines(rawText: string, regions?: LocalOcrTextRegion[]): string[] {
  const fromText = (rawText || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (fromText.length > 1) return fromText
  const fromRegions = regionsToLines(regions || [])
  return fromRegions.length ? fromRegions : fromText
}

type Quad = [number, number, number, number]

function boxQuad(box: unknown): Quad | null {
  if (!Array.isArray(box) || box.length < 4) return null
  const nums = box.slice(0, 4).map((v) => Number(v))
  if (!nums.every((v) => Number.isFinite(v))) return null
  const [x0, y0, x1, y1] = nums
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]
}

function overlapArea(a: Quad, b: Quad): number {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  return w * h
}

/** 块内排序：先按行（中心 y 相近的同一行），同行再从左到右；避免多栏/同一行被拆成碎片时乱序 */
function sortRegionsInBlock<T extends { box?: unknown }>(list: T[]): T[] {
  const withRect = list
    .map((r) => ({ r, rect: boxQuad((r as { box?: unknown })?.box) }))
    .filter((x): x is { r: T; rect: Quad } => !!x.rect)
    .sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0])
  const rows: Array<{ y0: number; h: number; items: Array<{ r: T; rect: Quad }> }> = []
  for (const it of withRect) {
    const y0 = it.rect[1]
    const h = it.rect[3] - it.rect[1]
    const row = rows[rows.length - 1]
    if (row && Math.abs(y0 - row.y0) <= Math.max(8, Math.min(h, row.h) * 0.6)) {
      row.items.push(it)
    } else {
      rows.push({ y0, h, items: [it] })
    }
  }
  const out: T[] = []
  for (const row of rows) {
    row.items.sort((a, b) => a.rect[0] - b.rect[0])
    for (const it of row.items) out.push(it.r)
  }
  return out
}

/**
 * D-284：把 OCR 行区域排成**阅读顺序**（供 `structureLocalItems` 按行切题前统一行序）。
 *
 * 根因（思傅 2026-12-19 实测图）：`PPSV3.text_regions` 是检测顺序而非阅读序——
 * 同一行左右碎片会乱序（右半行排到题号行之前）、下一题首行碎片排到上一题里：
 *  - 导致顶题题号行被当成新题、题面被拆成两题；上一题把下一题首行吞进去（框越界重叠）；
 *  - 或最后一道大题的前两小问被拆成 3 题。
 * 规则：优先按版面块（`layout` 数组即 PP-StructureV3 的阅读序）顺序，行按最大交叠归入所属块；
 * 块内按 y 行分组、同行从左到右；未归入任何块的碎片排在块前（按 y/x）；无版面时整页按行排序。
 * 只改变顺序，不增删区域、不改坐标；`raw_text` 与 `text_regions` 用同一顺序保证逐行对应。
 */
export function orderRegionsForReading<T extends { box?: unknown }>(
  regions: T[],
  layout?: Array<{ box?: unknown }>,
): T[] {
  if (!Array.isArray(regions) || regions.length <= 1) return Array.isArray(regions) ? regions.slice() : []
  const blockQuads = (layout || []).map((b) => boxQuad((b as { box?: unknown })?.box))
  const hasBlocks = blockQuads.some(Boolean)
  const withoutBox = regions.filter((r) => !boxQuad((r as { box?: unknown })?.box))
  if (!hasBlocks) {
    return [...sortRegionsInBlock(regions), ...withoutBox]
  }
  const buckets = new Map<number, T[]>()
  for (const r of regions) {
    const rect = boxQuad((r as { box?: unknown })?.box)
    if (!rect) continue
    let best = -1
    let bestArea = 0
    for (let bi = 0; bi < blockQuads.length; bi++) {
      const bb = blockQuads[bi]
      if (!bb) continue
      const area = overlapArea(rect, bb)
      if (area > bestArea) {
        bestArea = area
        best = bi
      }
    }
    const list = buckets.get(best)
    if (list) list.push(r)
    else buckets.set(best, [r])
  }
  const out: T[] = []
  const unmatched = buckets.get(-1)
  if (unmatched?.length) out.push(...sortRegionsInBlock(unmatched))
  for (let bi = 0; bi < blockQuads.length; bi++) {
    if (!blockQuads[bi]) continue
    const list = buckets.get(bi)
    if (list?.length) out.push(...sortRegionsInBlock(list))
  }
  out.push(...withoutBox)
  return out
}

/** 判断该行是否开启一道新题：行首带题号，且不是选项行（A. B. C. D.） */
function isQuestionStart(line: string): boolean {
  const p = parseQuestionNumber(line)
  if (p.kind === 'none') return false
  // 避免把题面中间的"（1）""①"当成新题：要求这一行有实质长度（不像孤立的编号）
  if (line.replace(p.raw, '').trim().length < 2) return false
  return true
}

/**
 * D-285：**无标题的裸节标题行**（如单独一行「（二）」「一、」）——不是题目，也不能并进上一题。
 * 旧实现把它当短碎片并进上一题：既污染上一题 OCR 文本，又把上一题框向下扩到节标题。
 * 带标题的节标题（「一、选择题（每题5分）」）仍按原逻辑成独立项（resolveQuestionBoxes 不出框）。
 */
function isSectionHeaderLine(line: string): boolean {
  const p = parseQuestionNumber(line)
  if (p.kind === 'none' || !isMajorKind(p.kind)) return false
  return line.replace(p.raw, '').trim().length < 2
}

/** D-285：只含标点/空白、长度 ≤3 的 OCR 边角噪点（如 `）`），块首直接跳过，不并入题目 */
function isNoiseOnlyLine(line: string): boolean {
  const t = line.trim()
  if (!t || t.length > 3) return false
  return /^[\s\-—–_=~·.。,，、;；:：!?！？'"“”‘’()（）\[\]【】{}<>《》|/\\]+$/.test(t)
}

export interface StructureOptions {
  regions?: LocalOcrTextRegion[]
  confidence?: number
  lowConfidence?: boolean
  /** 最小平均长度门槛，默认 LOCAL_STRUCT_MIN_AVG_LEN */
  minAvgLen?: number
  /** D-281：附带 lineMeta（每题来自哪些原始行），供分题框映射 */
  withLineMeta?: boolean
}

/**
 * 把本地 OCR 文字切成结构化题目。
 *
 * 切分规则：
 *  1. 行首带题号 → 开新题；
 *  2. 无题号的行并入当前题（作答、选项、解析都跟着本题）；
 *  3. 开新题前的碎片（< 6 字符、无中文）不单独成题，并入上一题；
 *  4. 切完后走 inferHierarchy 推断父子、linkHierarchy 回填大题题干。
 */
export function structureLocalItems(rawText: string, opts: StructureOptions = {}): LocalStructResult {
  const lines = toLines(rawText, opts.regions)
  // D-281：切题的同时记住每题来自哪些原始行（只做记录，不改变任何切题规则）
  const blocks: { text: string; lineIdxs: number[] }[] = []
  let curLines: string[] = []
  let curLineIdxs: number[] = []
  const flushBlock = () => {
    const text = curLines.join('\n').trim()
    if (text) blocks.push({ text, lineIdxs: curLineIdxs })
    curLines = []
    curLineIdxs = []
  }
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    // D-285：节标题单独断题且不入题；新块开头的标点噪点跳过（不污染题目内容/框）
    if (isSectionHeaderLine(ln)) {
      flushBlock()
      continue
    }
    if (!curLines.length && isNoiseOnlyLine(ln)) continue
    if (isQuestionStart(ln)) {
      flushBlock()
      curLines = [ln]
      curLineIdxs = [i]
    } else {
      curLines.push(ln)
      curLineIdxs.push(i)
    }
  }
  flushBlock()

  // 合并过短碎片到上一块（行归属一并合并）；D-284：开头无中文的短噪点（页码 / 空括号等）不单独成题
  const merged: { text: string; lineIdxs: number[] }[] = []
  for (const b of blocks) {
    const meaningful = /[\u4e00-\u9fa5]/.test(b.text) && b.text.length >= 6
    if (!meaningful && merged.length) {
      const prev = merged[merged.length - 1]
      prev.text += `\n${b.text}`
      prev.lineIdxs = prev.lineIdxs.concat(b.lineIdxs)
    } else if (!meaningful && !/[\u4e00-\u9fa5]/.test(b.text) && b.text.replace(/\s+/g, '').length < 6) {
      continue
    } else {
      merged.push({ text: b.text, lineIdxs: b.lineIdxs.slice() })
    }
  }

  const items: RecognizedItem[] = merged.map((m) => ({
    question_content: m.text,
    wrong_answer: '',
    answer_content: '',
    solution: '',
    source: '',
    status: 'pending' as const,
    question_image_keys: [],
  }))

  // inferHierarchy 返回新数组（不就地修改），必须回写
  const inferred = inferHierarchy(items)
  for (let i = 0; i < items.length; i++) {
    items[i].parent_index = inferred.items[i].parent_index
    items[i].level = inferred.items[i].level
  }
  linkHierarchy(items)

  const avgLen = items.length
    ? items.reduce((s, it) => s + (it.question_content || '').length, 0) / items.length
    : 0
  const hasHierarchy = items.some((it) => typeof it.parent_index === 'number' && it.parent_index !== null)

  // 中文字符占比：过低说明 OCR 出的是噪声/英文碎片，本地切分不可信
  const allText = items.map((it) => it.question_content || '').join('')
  const cjkRatio = allText.length
    ? (allText.match(/[\u4e00-\u9fa5]/g) || []).length / allText.length
    : 0

  let ok = true
  let reason = 'ok'
  if (!items.length) {
    ok = false
    reason = '未切出任何题目'
  } else if (avgLen < (opts.minAvgLen ?? LOCAL_STRUCT_MIN_AVG_LEN)) {
    ok = false
    reason = `单题平均 ${avgLen.toFixed(1)} 字 < ${opts.minAvgLen ?? LOCAL_STRUCT_MIN_AVG_LEN}，疑似切碎`
  } else if (cjkRatio < 0.15) {
    ok = false
    reason = `中文占比仅 ${(cjkRatio * 100).toFixed(0)}%，疑似 OCR 噪声`
  } else if (typeof opts.confidence === 'number' && opts.confidence < LOCAL_STRUCT_MIN_CONFIDENCE) {
    ok = false
    reason = `OCR 置信度 ${opts.confidence.toFixed(2)} < ${LOCAL_STRUCT_MIN_CONFIDENCE}`
  } else if (opts.lowConfidence) {
    ok = false
    reason = 'OCR 侧车自评低置信'
  }

  return {
    items,
    quality: { ok, reason, count: items.length, avgLen, hasHierarchy, inferred: inferred.inferred },
    ...(opts.withLineMeta
      ? { lineMeta: { itemLines: merged.map((m) => m.lineIdxs), lines } }
      : {}),
  }
}
