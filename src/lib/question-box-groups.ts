/**
 * D-281 / P-122 + D-282 / P-123 + D-283 / P-124：「自动分题」/「错题圈定」/「题号提取」
 * 三处面板叠加层的**唯一坐标与命中口径**（零依赖纯函数，可被门禁直接离线跑）。
 *
 * 后端 `recognize-exam` 同趟下发：同一道题（含各小题）的全部 items 拿到**相同坐标**的 box；
 * 未定位到的题没有 box。前端据此按坐标把成员归组：一个框 = 一道题（含各小题）= 一个序号。
 *  - `buildDraftBoxGroups`：草稿列表 → 分题框组（按页 + 坐标归组；无 box 的题不参与，不编框）
 *  - `boxToCropRect` / `boxToRect01`：页像素框 + 页尺寸 → 归一化框（0~1）
 *  - `rect01ToBox`：归一化框 → 页像素框（题号提取 ↔ 自动分题 两套坐标的桥）
 *  - `moveBoxBy` / `fitAdjustedBox` / `resizeBoxByEdge`：纠框位移、四角夹紧与拖边改大小（自动分题、错题圈定共用）
 *  - `hitBoxCorner` / `boxContainsPoint`：角点与框内命中（错题圈定与自动分题共用）
 *  - `circledNumber`：序号 1→①…20→⑳，超出退回阿拉伯数字
 */

export interface BoxRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 兼容错题圈定（wrongq-box-editor）的旧命名：页像素框 */
export type PageBox = BoxRect

/** 归一化裁剪框（0~1，相对页面图） */
export interface Rect01 {
  x: number
  y: number
  w: number
  h: number
}

export type BoxCorner = 'tl' | 'tr' | 'bl' | 'br'

/** D-296：可拖的四条边（t 上 / b 下 / l 左 / r 右） */
export type BoxEdge = 't' | 'b' | 'l' | 'r'

export interface BoxSegment {
  /** 本段页像素框 */
  box: BoxRect
  /** 所在页下标（0 起；单图恒 0） */
  page_index: number
}

/** D-294：后端下发的 OCR 文本行（页像素框 + 页码）；用于按用户当前框重新划分隐藏文字 */
export interface OcrTextRegion {
  text: string
  box: BoxRect
  page_index?: number
}

/**
 * D-298：自动分题「给题目加图形」——用户在照片上手绘框选并裁出的图形。
 * 存在草稿（题组代表题）上，存入收件箱时追加到 content.question_images（题图在前、图形在后）。
 */
export interface AutoFigure {
  /** 裁出的图形 file_key（裁图走 temp，存入后转正） */
  key: string
  /** 预览用 URL（缩略图 / 点开放大） */
  url: string
  /** 在来源页上的页像素框 */
  box: BoxRect
  /** 所在页下标（多图/多页） */
  page_index: number
}

export interface DraftBoxGroup {
  /** 组内首个成员在 drafts 中的下标（代表题，也是滚动/定位锚点） */
  root: number
  /** 组内全部成员下标（含大题与其各小题），升序 */
  members: number[]
  /** 兼容旧字段：同页多段为并集、跨页取首段（仅兼容；绘制/裁图一律用 segments） */
  box: BoxRect
  /** D-293：本题的分段框（按阅读顺序；单段题 = [box]；跨栏/跨页题多段，逐段裁图后纵向拼接） */
  segments: BoxSegment[]
}

export interface PageDim {
  w: number
  h: number
}

export function isValidBox(box: unknown): box is BoxRect {
  if (!box || typeof box !== 'object') return false
  const b = box as Record<string, unknown>
  const nums = [b.x0, b.y0, b.x1, b.y1].map((v) => Number(v))
  if (nums.some((v) => !Number.isFinite(v))) return false
  const [x0, y0, x1, y1] = nums
  return x1 > x0 && y1 > y0
}

/**
 * D-283 / P-124：按页 + 坐标归组。
 * 多图/多页时不同页可能拿到相同页像素坐标（如两页都是同版式），必须把 page_index 算进分组键，
 * 否则会把两页的两道题并成一组（同框同序号）。传 pageIndex 时只取该页的题（返回的 members 仍是
 * 草稿全局下标，便于对草稿数组直接操作）。
 */
function unionBoxList(list: BoxRect[]): BoxRect | null {
  if (!list.length) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const b of list) {
    if (b.x0 < x0) x0 = b.x0
    if (b.y0 < y0) y0 = b.y0
    if (b.x1 > x1) x1 = b.x1
    if (b.y1 > y1) y1 = b.y1
  }
  return { x0, y0, x1, y1 }
}

/** D-293：解析后端下发的 `box_segments`（平铺 x0/y0/x1/y1 + page_index）；任一段无效返回 null */
function parseBoxSegments(raw: unknown, fallbackPage: number): BoxSegment[] | null {
  if (!Array.isArray(raw) || !raw.length) return null
  const out: BoxSegment[] = []
  for (const it of raw) {
    if (!it || typeof it !== 'object') return null
    const o = it as Record<string, unknown>
    const src = o.box && typeof o.box === 'object' ? o.box : o
    if (!isValidBox(src)) return null
    const piRaw = Number(o.page_index ?? fallbackPage)
    const pi = Number.isFinite(piRaw) && piRaw >= 0 ? Math.floor(piRaw) : fallbackPage
    out.push({
      box: { x0: Number(src.x0), y0: Number(src.y0), x1: Number(src.x1), y1: Number(src.y1) },
      page_index: pi,
    })
  }
  return out.length ? out : null
}

/** 分段框稳定键（裁图缓存/门禁用）；单段格式与旧缓存键一致：`页:x0,y0,x1,y1` */
export function segmentsCropKey(segments: BoxSegment[]): string {
  return segments
    .map((s) => `${s.page_index}:${s.box.x0},${s.box.y0},${s.box.x1},${s.box.y1}`)
    .join(';')
}

/**
 * 分段框 → 归一化裁剪段（每段按自己页的尺寸换算）；任一段页尺寸/框无效返回 null。
 * 调用方按数组顺序（阅读顺序）交后端逐段裁图并纵向拼接。
 */
export function segmentsToCropRects(
  segments: BoxSegment[],
  pageDims: Array<PageDim | undefined>,
): Array<{ page_index: number; rect: Rect01 }> | null {
  if (!Array.isArray(segments) || !segments.length) return null
  const out: Array<{ page_index: number; rect: Rect01 }> = []
  for (const s of segments) {
    const rect = boxToCropRect(s.box, pageDims[s.page_index])
    if (!rect) return null
    out.push({ page_index: s.page_index, rect })
  }
  return out
}

/**
 * D-294：按「分段框」从 OCR 文本行重新划分文字（框中心落在段内的行，按 y→x 阅读序）。
 *  - 多段（跨栏/跨页）：逐段按各自页取行，段间、行间都用换行拼接；
 *  - 入参 regions 缺失/为空 ⇒ 返回 null（调用方保留原文字，绝不把文字清空）；
 *  - 区域齐备但框内一行都没有 ⇒ 返回 ''（框挪到空白处时文字确实应为空）。
 */
export function ocrTextForSegments(
  regions: OcrTextRegion[] | undefined | null,
  segments: BoxSegment[],
): string | null {
  if (!Array.isArray(regions) || !regions.length) return null
  if (!Array.isArray(segments) || !segments.length) return ''
  const out: string[] = []
  for (const seg of segments) {
    if (!seg || !isValidBox(seg.box)) continue
    const pi = Number.isFinite(Number(seg.page_index)) ? Number(seg.page_index) : 0
    const hits: Array<{ idx: number; y0: number; x0: number; text: string }> = []
    regions.forEach((r, idx) => {
      if (!r || typeof r.text !== 'string') return
      const text = r.text.trim()
      if (!text) return
      if (!isValidBox(r.box)) return
      const rpi = Number.isFinite(Number(r.page_index ?? 0)) ? Number(r.page_index ?? 0) : 0
      if (rpi !== pi) return
      const cx = (r.box.x0 + r.box.x1) / 2
      const cy = (r.box.y0 + r.box.y1) / 2
      if (cx < seg.box.x0 || cx > seg.box.x1 || cy < seg.box.y0 || cy > seg.box.y1) return
      hits.push({ idx, y0: r.box.y0, x0: r.box.x0, text })
    })
    hits.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0 || a.idx - b.idx)
    const part = hits.map((h) => h.text).join('\n')
    if (part) out.push(part)
  }
  return out.join('\n')
}

/**
 * D-293：按「页 + 分段框序列」归组。
 *  - 有合法 `box_segments` 时按分段序列归组（同一道题的全部成员拿到相同分段序列）；
 *    跨栏/跨页题的多段框顺序即阅读顺序，参与分组键与裁图顺序；
 *  - 旧数据无 `box_segments` 时退化为单段 `[box]`，与旧行为完全一致；
 *  - 传 pageIndex 时按**首段所在页**过滤（跨页题归在它的起始页显示，避免同题在两页各算一次序号）。
 */
export function buildDraftBoxGroups<
  T extends { box?: unknown; box_segments?: unknown; page_index?: number },
>(items: T[], pageIndex?: number): DraftBoxGroup[] {
  const groups: DraftBoxGroup[] = []
  const byKey = new Map<string, number>()
  ;(items || []).forEach((it, idx) => {
    const piRaw = Number(it.page_index ?? 0)
    const pi = Number.isFinite(piRaw) && piRaw >= 0 ? Math.floor(piRaw) : 0
    const parsed = parseBoxSegments(it.box_segments, pi)
    let segments: BoxSegment[] | null = parsed
    if (!segments) {
      if (!isValidBox(it.box)) return
      segments = [{
        box: { x0: Number(it.box.x0), y0: Number(it.box.y0), x1: Number(it.box.x1), y1: Number(it.box.y1) },
        page_index: pi,
      }]
    }
    if (pageIndex !== undefined && segments[0].page_index !== pageIndex) return
    // 兼容字段：同页多段取并集；跨页题只取首段（绝不把两页坐标并成一个框）
    const samePageSegs = segments.every((sg) => sg.page_index === segments[0].page_index)
    const box = samePageSegs ? unionBoxList(segments.map((sg) => sg.box)) : segments[0].box
    if (!box) return
    const key = segmentsCropKey(segments)
    const hit = byKey.get(key)
    if (hit !== undefined) {
      groups[hit].members.push(idx)
      return
    }
    byKey.set(key, groups.length)
    groups.push({ root: idx, members: [idx], box, segments })
  })
  return groups
}

/** 页像素框 → 归一化框（0~1，夹紧页内）；页尺寸/框无效返回 null */
export function boxToRect01(box: BoxRect, page?: PageDim): Rect01 | null {
  if (!page || !(page.w > 0) || !(page.h > 0)) return null
  if (!isValidBox(box)) return null
  const x0 = Math.max(0, Math.min(page.w, box.x0))
  const y0 = Math.max(0, Math.min(page.h, box.y0))
  const x1 = Math.max(0, Math.min(page.w, box.x1))
  const y1 = Math.max(0, Math.min(page.h, box.y1))
  if (x1 - x0 < 1 || y1 - y0 < 1) return null
  return {
    x: x0 / page.w,
    y: y0 / page.h,
    w: (x1 - x0) / page.w,
    h: (y1 - y0) / page.h,
  }
}

/** 归一化框（0~1）→ 页像素框（夹紧页内、取整）；页尺寸/框无效返回 null（D-283：题号提取↔自动分题同一口径） */
export function rect01ToBox(rect: Rect01, page: PageDim): BoxRect | null {
  if (!rect || !page || !(page.w > 0) || !(page.h > 0)) return null
  const vals = [rect.x, rect.y, rect.w, rect.h].map((v) => Number(v))
  if (vals.some((v) => !Number.isFinite(v))) return null
  const [x, y, w, h] = vals
  if (w <= 0 || h <= 0) return null
  const x0 = Math.max(0, Math.min(page.w, Math.round(x * page.w)))
  const y0 = Math.max(0, Math.min(page.h, Math.round(y * page.h)))
  const x1 = Math.max(0, Math.min(page.w, Math.round((x + w) * page.w)))
  const y1 = Math.max(0, Math.min(page.h, Math.round((y + h) * page.h)))
  if (x1 - x0 < 1 || y1 - y0 < 1) return null
  return { x0, y0, x1, y1 }
}

/** 页像素框 → 归一化裁剪框（夹紧到页内；页尺寸/框无效返回 null，调用方提示不裁） */
export function boxToCropRect(
  box: BoxRect,
  page?: PageDim,
): { x: number; y: number; w: number; h: number } | null {
  return boxToRect01(box, page)
}

/**
 * D-282 / P-123（P2 手动纠框）：拖框体移动 —— 保持宽高、按页像素位移，夹紧页内。
 * 非法框 / 无效页尺寸原样返回（调用方再兜底校验）。
 */
export function moveBoxBy(box: BoxRect, dx: number, dy: number, page: PageDim): BoxRect {
  if (!isValidBox(box) || !page || !(page.w > 0) || !(page.h > 0)) return { ...box }
  const w = Math.round(box.x1 - box.x0)
  const h = Math.round(box.y1 - box.y0)
  const x0 = Math.max(0, Math.min(Math.max(0, page.w - w), Math.round(box.x0 + dx)))
  const y0 = Math.max(0, Math.min(Math.max(0, page.h - h), Math.round(box.y0 + dy)))
  return { x0, y0, x1: x0 + w, y1: y0 + h }
}

/**
 * D-282 / P-123（P2 手动纠框）：拖角改大小后的归整 —— 四边夹紧页内、反向拖动自动纠正、
 * 最小边限制（防止拖成退化框）。D-283 起错题圈定（wrongq-box-editor）也复用本函数（minSide=24）。
 */
export function fitAdjustedBox(box: BoxRect, page: PageDim, minSide = 12): BoxRect {
  if (!box || !page || !(page.w > 0) || !(page.h > 0)) return { ...box }
  const clampV = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  let x0 = clampV(Math.round(box.x0), 0, page.w)
  let y0 = clampV(Math.round(box.y0), 0, page.h)
  let x1 = clampV(Math.round(box.x1), 0, page.w)
  let y1 = clampV(Math.round(box.y1), 0, page.h)
  if (x1 < x0) {
    const t = x0
    x0 = x1
    x1 = t
  }
  if (y1 < y0) {
    const t = y0
    y0 = y1
    y1 = t
  }
  const minW = Math.min(Math.max(1, Math.round(minSide)), Math.max(1, Math.round(page.w)))
  const minH = Math.min(Math.max(1, Math.round(minSide)), Math.max(1, Math.round(page.h)))
  if (x1 - x0 < minW) {
    x1 = Math.min(page.w, x0 + minW)
    x0 = Math.max(0, x1 - minW)
  }
  if (y1 - y0 < minH) {
    y1 = Math.min(page.h, y0 + minH)
    y0 = Math.max(0, y1 - minH)
  }
  return { x0, y0, x1, y1 }
}

/**
 * D-296 / P-137（自动分题选框拖边）：拖单条边改大小 —— 只动被拖的那条边，
 * 对边与另一轴保持不动；被拖边不能越过对边（至少保留 minSide，防拖成退化框）；
 * 最后按页尺寸夹紧取整（复用 fitAdjustedBox，与四角同口径）。页/框无效时原样返回。
 */
export function resizeBoxByEdge(
  box: BoxRect,
  edge: BoxEdge,
  dx: number,
  dy: number,
  page: PageDim,
  minSide = 12,
): BoxRect {
  if (!box || !page || !(page.w > 0) || !(page.h > 0)) return { ...box }
  const min = Math.max(1, Math.round(minSide))
  const raw: BoxRect = { ...box }
  if (edge === 'l') raw.x0 = Math.min(box.x0 + dx, box.x1 - min)
  if (edge === 'r') raw.x1 = Math.max(box.x1 + dx, box.x0 + min)
  if (edge === 't') raw.y0 = Math.min(box.y0 + dy, box.y1 - min)
  if (edge === 'b') raw.y1 = Math.max(box.y1 + dy, box.y0 + min)
  return fitAdjustedBox(raw, page, min)
}

/**
 * D-299：点击照片（未拖动）时在点击处生成默认选框 —— 以点击点为中心，按页宽高比例给默认宽高，
 * 夹紧页内（缺点/尺寸缺失时回退页中心），至少 minSide、宽高不超过整页，返回整数页像素。
 */
export function defaultBoxAtPoint(
  point: { x: number; y: number },
  page: PageDim,
  wRatio = 0.5,
  hRatio = 0.16,
  minSide = 12,
): BoxRect {
  if (!page || !(page.w > 0) || !(page.h > 0)) return { x0: 0, y0: 0, x1: 0, y1: 0 }
  const pw = Math.max(1, Math.round(page.w))
  const ph = Math.max(1, Math.round(page.h))
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const minW = Math.min(Math.max(1, Math.round(minSide)), pw)
  const minH = Math.min(Math.max(1, Math.round(minSide)), ph)
  const wr = Number.isFinite(wRatio) ? clamp(wRatio, 0, 1) : 0.5
  const hr = Number.isFinite(hRatio) ? clamp(hRatio, 0, 1) : 0.16
  const w = Math.max(minW, Math.min(pw, Math.round(pw * wr)))
  const h = Math.max(minH, Math.min(ph, Math.round(ph * hr)))
  const cx = clamp(Number.isFinite(point?.x) ? Number(point.x) : pw / 2, 0, pw)
  const cy = clamp(Number.isFinite(point?.y) ? Number(point.y) : ph / 2, 0, ph)
  const x0 = clamp(Math.round(cx - w / 2), 0, pw - w)
  const y0 = clamp(Math.round(cy - h / 2), 0, ph - h)
  return { x0, y0, x1: x0 + w, y1: y0 + h }
}

/** D-283 / P-124（R9）：命中框的四角（按「两轴都在半径内」判定；半径由调用方换算成页像素） */
export function hitBoxCorner(box: BoxRect, px: number, py: number, radius: number): BoxCorner | null {
  const r = Math.max(0, Number(radius) || 0)
  const near = (v: number, edge: number) => Math.abs(v - edge) <= r
  if (near(px, box.x0) && near(py, box.y0)) return 'tl'
  if (near(px, box.x1) && near(py, box.y0)) return 'tr'
  if (near(px, box.x0) && near(py, box.y1)) return 'bl'
  if (near(px, box.x1) && near(py, box.y1)) return 'br'
  return null
}

/** D-283 / P-124（R9）：点是否落在框内（可加 pad 容差，页像素） */
export function boxContainsPoint(box: BoxRect, px: number, py: number, pad = 0): boolean {
  return px >= box.x0 - pad && px <= box.x1 + pad && py >= box.y0 - pad && py <= box.y1 + pad
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'

export function circledNumber(n: number): string {
  if (Number.isInteger(n) && n >= 1 && n <= CIRCLED.length) return CIRCLED[n - 1]
  return String(n)
}

// ---------------- D-284：自动分题结果按框归并（一框一题，含小题合并） ----------------

type AutoMergeFields = {
  question_content?: string
  stem?: string
  wrong_answer?: string
  answer_content?: string
  solution?: string
  question_image_keys?: string[]
  answer_image_keys?: string[]
  box?: unknown
  page_index?: number
  parent_index?: number | null
  level?: number
}

function joinTextFields<T extends AutoMergeFields>(members: T[], key: keyof AutoMergeFields): string {
  const parts: string[] = []
  for (const m of members) {
    const v = m[key]
    if (typeof v === 'string') {
      const t = v.trim()
      if (t) parts.push(t)
    }
  }
  return parts.join('\n')
}

function uniqueKeys<T extends AutoMergeFields>(members: T[], key: 'question_image_keys' | 'answer_image_keys'): string[] {
  const out: string[] = []
  for (const m of members) {
    const list = m[key]
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const k = String(raw || '').trim()
      if (k && !out.includes(k)) out.push(k)
    }
  }
  return out
}

function mergeGroupMembers<T extends AutoMergeFields>(members: T[]): T {
  if (members.length === 1) return { ...members[0] }
  const out: Record<string, unknown> = { ...members[0] }
  const q = joinTextFields(members, 'question_content')
  if (q) out.question_content = q
  for (const k of ['wrong_answer', 'answer_content', 'solution'] as const) {
    const v = joinTextFields(members, k)
    if (v) out[k] = v
  }
  const qKeys = uniqueKeys(members, 'question_image_keys')
  if (qKeys.length) out.question_image_keys = qKeys
  const aKeys = uniqueKeys(members, 'answer_image_keys')
  if (aKeys.length) out.answer_image_keys = aKeys
  out.parent_index = null
  out.level = 1
  return out as unknown as T
}

/** 无框且无中文的极短碎片（页码 / 空括号等 OCR 噪点）：整页已有框时丢弃，不当作一道题 */
function isJunkUnboxedItem(it: AutoMergeFields): boolean {
  const text = String(it.question_content || it.stem || '').trim()
  return !/[\u4e00-\u9fa5]/.test(text) && text.replace(/\s+/g, '').length < 6
}

/**
 * D-284（思傅 2026-12-19 实测报障）：「自动分题」结果按框归并成一框一题。
 *
 * 后端 `structureLocalItems` 会把大题下的小问（（1）（2）…）切成独立 items（快速录入需要层级），
 * 但自动分题页以「框 = 一道题 = 一个序号」呈现；若不归并，界面会出现「上面框 5 道、下面识别结果 7 题」
 * 且最后一道大题被拆成「题干 + （1） + （2）」3 题。本函数只在自动分题接口结果上调用（快速录入不动）：
 *  - 同一框（同页 + 同坐标）的全部成员合并成一个 item：题干与小题文字按序用换行拼接，图片 key 去重，
 *    保留首成员（题号 / box / page_index 等），`parent_index` 置空、`level=1`；
 *  - 无框条目：短噪点（无中文且 < 6 字，如页码 `4` / 空括号 `()`）丢弃；有实质文字的保留（不丢用户内容）；
 *  - 整页都没有框（框定位整体降级）→ 原样返回，不丢任何条目（无框仍可编辑）。
 */
export function collapseAutoSplitItems<T extends AutoMergeFields>(items: T[]): T[] {
  if (!Array.isArray(items) || !items.length) return []
  const groups = buildDraftBoxGroups(items)
  if (!groups.length) return items.slice()
  const groupOf = new Map<number, DraftBoxGroup>()
  for (const g of groups) {
    for (const mi of g.members) groupOf.set(mi, g)
  }
  const out: T[] = []
  items.forEach((it, i) => {
    const g = groupOf.get(i)
    if (g) {
      if (g.root !== i) return
      out.push(mergeGroupMembers(g.members.map((mi) => items[mi])))
      return
    }
    if (isJunkUnboxedItem(it)) return
    out.push(it)
  })
  return out
}
