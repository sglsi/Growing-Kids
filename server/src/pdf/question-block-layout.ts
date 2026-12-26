/**
 * 复习资料 PDF 的「逐题清晰」版式（D-087）。
 *
 * 为什么不再用 pdf-layout 的 Guillotine-BSSF：
 *   那套算法按「图高」分档 + FFD 重排，省纸但**故意打乱素材顺序**；题目裁剪图、
 *   答案裁剪图、图形被当成互不相关的矩形挤进同一条带，家长打印出来根本看不出
 *   哪张图属于哪道题——生产 2026-11-18 那份复习资料就是这么乱的。
 *
 * 本版式的硬约束（来自 GK-SRS-02 / 视觉美学设计方案 / 认知负荷与邻近原则）：
 *   1. 顺序 = 用户选题顺序，题面图 → 答案图 → 解析严格相邻，**绝不重排**；
 *   2. 一题一区块，区块带题号标题，答案另起「解答」标签，图文对应一眼可辨；
 *   3. 区块不跨页（超长才整体等比压缩），页内纵向流，统一左对齐起点；
 *   4. 行间留白 10pt、题间留白 22pt，单图高上限 60% 可用高（不缩成指甲盖）。
 *
 * 纯函数、零依赖：可离线跑断言，不碰 pdf-lib / 网络 / Nest。
 */

export interface RowInput {
  key: string
  width: number
  height: number
  /** label 是题号/「解答」标签；space 是做题空白（无图，只占位） */
  kind?: 'label' | 'question' | 'answer' | 'space'
  /** D-272：真实图片行（文本块渲染的白底位图不标），连续题干多图可并排（答案不并排） */
  figure?: boolean
}

export interface BlockInput {
  key: string
  label: string
  rows: RowInput[]
}

export interface Bin { width: number; height: number }

/** D-272：多图并排行内单张图片（相对所在 PlacedRow 左上角） */
export interface PlacedCell {
  key: string
  x: number
  y: number
  width: number
  height: number
  kind: 'label' | 'question' | 'answer' | 'space'
}

export interface PlacedRow {
  key: string
  x: number
  y: number
  width: number
  height: number
  kind: 'label' | 'question' | 'answer' | 'space'
  /** D-272：多图并排时 row 为整行（x/y 为整行位置），cells 为行内各图 */
  cells?: PlacedCell[]
}

export interface PlacedBlock {
  key: string
  label: string
  rows: PlacedRow[]
  /** 区块在页内 y（向下） */
  y: number
  height: number
}

export interface PlacedPage { blocks: PlacedBlock[] }

export interface LayoutOptions {
  /** 同一题内图片/文本之间的间距，默认 10pt */
  rowGap?: number
  /** 相邻题之间的间距，默认 22pt（8pt 栅格：≈24 减标签描边） */
  blockGap?: number
  /** 单张内容图的最大高度占可用高比例，默认 0.6（保证印出来字看得清） */
  maxRowHeightRatio?: number
  /**
   * D-089：允许跨页模式（仅含答案解析的复习资料开启）。
   * 关闭（默认）：一题一区块不跨页，超高整块等比压缩——练习卷每题独立可作答。
   * 开启：区块按行拆分跨页（长解答放两页），短题紧凑合并同页；题号标题只在
   *       区块首行出现，续页行仍保持原顺序，绝不重排、绝不拿邻题内容顶替。
   */
  allowSplit?: boolean
}

const EPS = 1e-6

function fitRow(row: RowInput, bin: Bin, maxH: number): { width: number; height: number } {
  // 标签与做题空白都按原尺寸放：标签不能被放大到页宽，空白不能被左右拉伸
  if (row.kind === 'label' || row.kind === 'space') {
    return { width: Math.min(row.width, bin.width), height: row.height }
  }
  let scale = 1
  if (row.width > bin.width) scale = bin.width / row.width
  if (row.height * scale > maxH) scale = maxH / row.height
  if (!Number.isFinite(scale) || scale <= 0) scale = 1
  return { width: row.width * scale, height: row.height * scale }
}

/** 单张图片按原规则（只缩不放）排版的最终高度 */
function singleFitHeight(w: number, h: number, binWidth: number, maxHeight: number): number {
  let scale = 1
  if (w > binWidth) scale = binWidth / w
  if (h * scale > maxHeight) scale = maxHeight / h
  if (!Number.isFinite(scale) || scale <= 0) scale = 1
  return h * scale
}

/** D-272：并排行高下限（pt）：低于 72pt 打印字太小，不如竖排 */
export const MIN_IMAGE_ROW_HEIGHT_PT = 72
/** D-272：并排行高不得低于单张竖排高度的 50%（否则并排缩得太小） */
export const MIN_IMAGE_ROW_HEIGHT_RATIO = 0.5

export interface ImageRowPlan {
  cells: Array<{ key: string; x: number; width: number; height: number }>
  width: number
  height: number
}

/**
 * D-332：Word 并排缓冲判定 —— 只有「同一道题的题干图形（role=question 且 figure=true）」
 * 才可进入并排行缓冲。不同题目（groupKey 不同）必须各自顺排、绝不并排；
 * 整题裁图（题干文本载体）、答案图、文本块都不是图形，不进并排行。
 * prevGroupKey=null 表示缓冲为空（新开一组）。
 */
export function canJoinFigureRow(
  prevGroupKey: string | null,
  next: { groupKey: string; role: 'question' | 'answer'; figure?: boolean },
): boolean {
  if (next.role !== 'question' || next.figure !== true) return false
  return prevGroupKey === null ? true : prevGroupKey === next.groupKey
}

/**
 * D-272：把 2 张及以上同组图片按「等行高、不放大、不超宽」并排成一行。
 * 返回 null = 并排会缩得太小（低于 minRowHeight 或单张竖排高度的 50%）⇒ 调用方保持竖排。
 * 纯函数，PDF（pt）与 Word（px）共用，只由调用方传对应单位。
 */
export function planImageRow(
  imgs: Array<{ key: string; width: number; height: number }>,
  binWidth: number,
  maxHeight: number,
  gap = 10,
  minRowHeight = MIN_IMAGE_ROW_HEIGHT_PT,
): ImageRowPlan | null {
  const n = imgs.length
  if (n < 2 || !(binWidth > 0) || !(maxHeight > 0)) return null
  if (imgs.some((i) => !(i.width > 0) || !(i.height > 0))) return null
  const avail = binWidth - gap * (n - 1)
  if (avail <= 0) return null
  const ratioSum = imgs.reduce((s, i) => s + i.width / i.height, 0)
  if (!(ratioSum > 0)) return null
  const minOrigH = Math.min(...imgs.map((i) => i.height))
  const singleMinH = Math.min(...imgs.map((i) => singleFitHeight(i.width, i.height, binWidth, maxHeight)))
  const h = Math.min(maxHeight, minOrigH, avail / ratioSum)
  if (!Number.isFinite(h) || h <= 0) return null
  if (h < minRowHeight || h < singleMinH * MIN_IMAGE_ROW_HEIGHT_RATIO) return null
  const cells: ImageRowPlan['cells'] = []
  let x = 0
  for (const i of imgs) {
    const w = h * (i.width / i.height)
    cells.push({ key: i.key, x, width: w, height: h })
    x += w + gap
  }
  const width = cells.reduce((s, c) => s + c.width, 0) + gap * (n - 1)
  return { cells, width, height: h }
}

interface FlowRow {
  key: string
  kind: 'label' | 'question' | 'answer' | 'space'
  width: number
  height: number
  cells?: ImageRowPlan['cells']
  isTitle?: boolean
  /** D-333：题干图形行（figure=true）水平居中绘制；题干文字/标签/答案保持左对齐 */
  center?: boolean
}

/**
 * D-272：区块内按输入顺序流式分组成「视觉行」：
 * - 连续题干（question）的 figure 图片：贪心把能并排的尽量排成一行；
 *   答案（answer）图片**不并排**，一律保持一行一张竖排（思傅 2026-12-17 修订）；
 * - 其余行（标签 / 文本块位图 / 做题空白 / 单图 / 答案图）保持一行一个，顺序不变。
 */
function buildFlowRows(rows: RowInput[], bin: Bin, maxH: number, gap: number): FlowRow[] {
  const out: FlowRow[] = []
  const valid = (r: RowInput | undefined): r is RowInput => !!r && r.width > 0 && r.height > 0
  let i = 0
  while (i < rows.length) {
    const r = rows[i]
    if (!valid(r)) {
      i += 1
      continue
    }
    if (r.figure && r.kind === 'question') {
      const role = r.kind
      let j = i + 1
      while (j < rows.length) {
        const nx = rows[j]
        if (!valid(nx) || !nx.figure || nx.kind !== 'question') break
        j += 1
      }
      let start = i
      while (start < j) {
        let bestPlan: ImageRowPlan | null = null
        let bestEnd = start
        for (let k = start + 1; k < j; k += 1) {
          const plan = planImageRow(rows.slice(start, k + 1), bin.width, maxH, gap)
          if (!plan) break
          bestPlan = plan
          bestEnd = k
        }
        if (bestPlan) {
          out.push({
            key: bestPlan.cells[0].key,
            kind: role,
            width: bestPlan.width,
            height: bestPlan.height,
            cells: bestPlan.cells,
            // D-333：同题图形并排行整体在页内水平居中（与 Word 图形居中一致）
            center: true,
          })
          start = bestEnd + 1
        } else {
          const f = fitRow(rows[start], bin, maxH)
          out.push({
            key: rows[start].key,
            kind: rows[start].kind || 'question',
            width: Math.min(f.width, bin.width),
            height: f.height,
            center: true,
          })
          start += 1
        }
      }
      i = j
      continue
    }
    const f = fitRow(r, bin, maxH)
    out.push({
      key: r.key,
      kind: r.kind || 'question',
      width: Math.min(f.width, bin.width),
      height: f.height,
      isTitle: r.kind === 'label' && r.key.endsWith(':title'),
      // D-333：只有题干内嵌图形（figure=true 且 kind=question）居中；整题裁图/答案图/文本块左对齐
      center: r.figure === true && r.kind === 'question',
    })
    i += 1
  }
  return out
}

/**
 * 把「题目区块」顺序排进 A4 可用区。返回页数组，页内 blocks 顺序与入参完全一致。
 * 所有坐标为 y 向下、相对 bin 左上角（pdf.service 绘制时再翻成 pdf-lib 的 y 向上）。
 */
export function layoutQuestionBlocks(
  blocks: BlockInput[],
  bin: Bin,
  options: LayoutOptions = {},
): PlacedPage[] {
  if (!blocks.length || bin.width <= 0 || bin.height <= 0) return []
  const rowGap = options.rowGap ?? 10
  const blockGap = options.blockGap ?? 22
  const maxH = bin.height * (options.maxRowHeightRatio ?? 0.6)
  const pages: PlacedPage[] = []
  let page: PlacedPage = { blocks: [] }
  let y = 0

  const pushPage = () => {
    if (page.blocks.length) pages.push(page)
    page = { blocks: [] }
    y = 0
  }

  // ── D-089 跨页模式（含答案解析的复习资料）────────────────────────────
  // 一题的多行按序流式排布：本页放得下就接着放（短题自然合并同页），
  // 放不下就换页续排（长解答占两页）。绝不分栏、绝不重排、绝不压缩题图。
  // 题号标题（label:…:title）只在该题第一次出现时放一次，续页不重复。
  // D-272：同题题干多张图片在 buildFlowRows 中合并为一行并排（视觉行）；答案图保持竖排。
  if (options.allowSplit) {
    for (const b of blocks) {
      const flow = buildFlowRows(b.rows || [], bin, maxH, rowGap)
      if (!flow.length) continue
      let titlePlaced = false
      let seg: PlacedBlock | null = null // 当前页内本题的片段；换页时置空重建

      for (const f of flow) {
        const isTitle = !!f.isTitle
        if (isTitle && titlePlaced) continue
        if (isTitle) titlePlaced = true

        const h = f.height
        const wantGap = y > 0 ? (seg ? rowGap : blockGap) : 0
        if (y > 0 && y + wantGap + h > bin.height + EPS) {
          pushPage()
          seg = null
          y = 0
        }
        const gap = y > 0 ? (seg ? rowGap : blockGap) : 0
        const rowY = y + gap
        if (!seg) {
          seg = { key: b.key, label: b.label, rows: [], y: rowY, height: 0 }
          page.blocks.push(seg)
        }
        const placedWidth = Math.min(f.width, bin.width)
        const placed: PlacedRow = {
          key: f.key,
          // D-333：题干图形行水平居中（与 Word 图形居中同口径）；其余行 x=0 左对齐
          x: f.center ? Math.max(0, (bin.width - placedWidth) / 2) : 0,
          y: rowY,
          width: placedWidth,
          height: h,
          kind: f.kind,
        }
        if (f.cells) {
          placed.cells = f.cells.map((c) => ({
            key: c.key,
            x: c.x,
            y: 0,
            width: c.width,
            height: c.height,
            kind: f.kind,
          }))
        }
        seg.rows.push(placed)
        y = rowY + h
        seg.height = y - seg.y
      }
    }
    pushPage()
    return pages
  }

  // ── 旧模式（练习卷，无答案）──────────────────────────────────────────
  // 一题一区块不跨页，超高整块等比压缩，保证每题独立可作答。
  for (const b of blocks) {
    const flow = buildFlowRows(b.rows || [], bin, maxH, rowGap)
    if (!flow.length) continue
    let gap = rowGap
    let height = flow.reduce((s, f) => s + f.height, 0) + gap * Math.max(0, flow.length - 1)

    // 单题超高：整块等比压缩（含标签），宁可本题小一点也不把它拆到两页
    let compress = 1
    if (height > bin.height) {
      compress = bin.height / height
      height = bin.height
      gap *= compress
    }

    const need = y > 0 ? blockGap + height : height
    if (y > 0 && y + need > bin.height + EPS) pushPage()

    const placed: PlacedRow[] = []
    let cursor = y
    for (const f of flow) {
      const w = Math.min(f.width * compress, bin.width)
      const h = f.height * compress
      const pr: PlacedRow = {
        key: f.key,
        // D-333：题干图形行水平居中；其余行左对齐
        x: f.center ? Math.max(0, (bin.width - w) / 2) : 0,
        y: cursor,
        width: w,
        height: h,
        kind: f.kind,
      }
      if (f.cells) {
        pr.cells = f.cells.map((c) => ({
          key: c.key,
          x: c.x * compress,
          y: 0,
          width: c.width * compress,
          height: h,
          kind: f.kind,
        }))
      }
      placed.push(pr)
      cursor += h + gap
    }
    page.blocks.push({ key: b.key, label: b.label, rows: placed, y, height })
    y += height + blockGap
  }
  pushPage()
  return pages
}
