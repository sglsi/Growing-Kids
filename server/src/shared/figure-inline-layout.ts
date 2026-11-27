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
  /**
   * 图形**本体**高度（不含并进来的图注）。
   *
   * 为什么需要单独记（2026-11-27）：`box` 是「图形 + 图注」的合并框，
   * 底边落在图注底部。给漏检的图反推框时必须用**本体**高度——
   * 直接拿合并高度会让推断框一路压到图注上，守卫一拒就整题降级，
   * 备用图永远补不出来（实测就是这么失败的）。仅 planner 内部用，不落库。
   */
  bodyHeight?: number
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
/**
 * label 不可信时的文字兜底：「图1」「图 2」（全角数字一并认）。
 *
 * 🔴 2026-11-27 补「图①」「备用图」（思傅实拍：11-17 数学 24，M 在射线 AO 上）：
 *   那道题底部并排三幅图，「图①」「图②」被 OCR 标成 figure_title 块，
 *   而第三幅的图注「备用图」**只是一条普通 text_region**（没有任何块）。
 *   旧正则只认「图+阿拉伯数字」，于是备用图既没有 image 块、图注也不被认，
 *   整题只切出 2 幅 —— 用户看到的就是「第 3 幅备用图没裁出来」。
 */
const FIGURE_TITLE_TEXT = /^(?:备\s*用\s*图|图\s*[0-9０-９]{1,2}|图\s*[①②③④⑤⑥⑦⑧⑨⑩])$/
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

function median(nums: number[]): number {
  if (!nums.length) return 0
  const s = [...nums].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

/** 把 figures 按阅读序就地重排并重新编号（1 起） */
function orderFiguresInPlace(figures: FigurePlanItem[]): void {
  // ⚠️ 行中心必须用**本体**中心：`box` 已并入图注，含图注的框底边更低，
  //   混着「有图注 / 无图注」两种框比较会把并排的图判成不同行、整体排反
  //   （实测三幅并排图因此排成 备用图 → 图2 → 图1）。
  const centerY = (f: FigurePlanItem) => f.box[1] + (f.bodyHeight ?? f.height) / 2
  const bodyH = (f: FigurePlanItem) => Math.max(1, f.bodyHeight ?? f.height)
  figures.sort((a, b) => {
    const ca = centerY(a)
    const cb = centerY(b)
    const tol = Math.max(24, Math.min(bodyH(a), bodyH(b)) * 0.5)
    if (Math.abs(ca - cb) <= tol) return a.box[0] - b.box[0]
    return ca - cb
  })
  figures.forEach((f, i) => { f.slot = i + 1 })
}

/**
 * 给「有图注但 image 块漏检」的那幅图，用同题已检出图块反推一个裁框。
 *
 * 🔴 为什么必须做（2026-11-27 思傅实拍，11-17 数学 24「M 在射线 AO 上」）：
 *   该题底部并排三幅图（图①、图②、备用图）。PP-StructureV3 只给出前两幅的 image 块，
 *   备用图**整块漏检**（图注「备用图」在，图框没有）—— 于是整题只裁出 2 幅，
 *   用户看到的就是「第 3 幅备用图没裁出来」。
 *
 * 依据（实测那道题）：三幅图注中心 x = 179 / 445 / 707（间距 266 / 262，几乎等距），
 *   已检出两幅都是 190×138、顶边 273~274。据此补出的框 [614,274,801,412]
 *   刚好覆盖备用图，不碰邻图、不压题干。
 *
 * 守卫（任一不满足返回 null，调用方降整题图 —— 宁整题图，绝不裁错图）：
 *   ① 至少一个已检出图块作参照，且图注与它们在**同一视觉行**（y 差 ≤ 图高 0.6）；
 *   ② 推断框在图内，且底边不压住图注（留 4px）；
 *   ③ 与参照图块水平重叠超过较窄者 30% ⇒ 会框进邻图，放弃；
 *   ④ 推断框不得大面积压住题干文字行（与既有重叠判据同口径）。
 */
function inferMissingFigureBox(
  title: OcrBoxLike,
  refs: FigurePlanItem[],
  regions: TextRegionLike[],
  cropW: number,
  cropH: number,
): OcrBoxLike | null {
  if (!refs.length) return null
  const wMed = median(refs.map((f) => f.width))
  // ⚠️ 高度必须用**本体**高度（不含并进来的图注）：用合并高度会让推断框压到图注上，
  //    守卫一拒就整题降级 —— 实测备用图就是这么一直补不出来的。
  const hMed = median(refs.map((f) => f.bodyHeight ?? f.height))
  const topMed = median(refs.map((f) => f.box[1]))
  const bodyBottom = median(refs.map((f) => f.box[1] + (f.bodyHeight ?? f.height)))
  if (!(wMed >= MIN_FIGURE_SIDE) || !(hMed >= MIN_FIGURE_SIDE)) return null
  // ① 同一视觉行：图注应贴着参照图块的底边（图注在图下方）
  if (Math.abs(title[1] - bodyBottom) > Math.max(30, hMed * 0.6)) return null

  const tcx = (title[0] + title[2]) / 2
  const x0 = Math.round(tcx - wMed / 2)
  const x1 = Math.round(tcx + wMed / 2)
  const y0 = Math.round(topMed)
  const y1 = Math.round(topMed + hMed)
  // ② 图内 + 不压图注
  if (x0 < 0 || y0 < 0 || x1 > cropW || y1 > cropH) return null
  if (y1 > title[1] - 4) return null
  // ③ 不框进邻图
  for (const r of refs) {
    const ox = Math.min(x1, r.box[2]) - Math.max(x0, r.box[0])
    if (ox > Math.min(wMed, r.width) * 0.3) return null
  }

  const box: OcrBoxLike = [x0, y0, x1, y1]
  // ④ 不压题干
  const EDGE_TOLERANCE = Math.max(2, cropW * 0.012)
  const inside = (rb: OcrBoxLike) =>
    rb[0] >= x0 - EDGE_TOLERANCE && rb[1] >= y0 - EDGE_TOLERANCE &&
    rb[2] <= x1 + EDGE_TOLERANCE && rb[3] <= y1 + EDGE_TOLERANCE
  for (const r of regions) {
    if (!Array.isArray(r.box) || r.box.length < 4) continue
    const rb: OcrBoxLike = [
      Math.min(r.box[0]!, r.box[2]!), Math.min(r.box[1]!, r.box[3]!),
      Math.max(r.box[0]!, r.box[2]!), Math.max(r.box[1]!, r.box[3]!),
    ]
    if (inside(rb)) continue  // 图形内标注，不算重叠
    if (iou(box, rb) > MAX_OVERLAP) return null
    const ra = area(rb)
    if (ra > 0 && intersectArea(box, rb) / ra > MAX_LINE_COVERAGE) return null
  }
  return [box[0], box[1], box[2], Math.max(box[3], title[3])]
}

/**
 * 一个 image 块都没有、但检出多个图注时的**唯一活路**：用图注位置反推图形区域。
 *
 * 🔴 为什么需要（2026-11-27 思傅实拍，「10.29 第23 周长之和是否为定值」）：
 *   那张照片底部并排图1/图2/图3，图形清清楚楚，但 PP-StructureV3 只给了 1 个
 *   figure_title 块、**0 个 image 块**（斜拍 + 阴影，版面分析整段失效）。
 *   没有 image 块 ⇒ 无从裁 ⇒ 只能整题图，用户看到的就是「图没切出来」。
 *
 * 做法（保守，只在「图注整排在所有文字下方」时启用）：
 *   · 纵向：上界 = 最靠下那条文字的底边 + 6px，下界 = 图注底边；
 *   · 横向：**不按图注分割，而是取所有图注的联合范围再左右各扩 20%** —— 切一「整条」。
 *
 * ⚠️ 为什么不切成 N 幅（2026-11-27 实测，必须记住）：
 *   图注中心并不等于图中心。那道题三幅图注中心 259 / 565 / 846，而图中心约
 *   330 / 595 / 800（图注普遍偏左 30~70px，斜拍时更乱）。按图注中心做 Voronoi
 *   分割，图1 右边会被切在 412，而 D 点在 460 —— **平行四边形缺一个角**。
 *   照片倾斜 + 阴影让垂直投影也找不到干净空白列（实测 1318 列里只有页边两条）。
 *   ⇒ 分割一定不准。这一档退成「整条」：内容完整、图注齐全，用户自己看；
 *   比切三张各缺一块强得多，也守住「绝不裁半幅」。
 */
function inferFiguresFromTitlesOnly(
  titles: OcrBoxLike[],
  regions: TextRegionLike[],
  cropW: number,
  cropH: number,
): LayoutBlockLike[] {
  if (!titles.length) return []
  const topOfTitles = Math.min(...titles.map((t) => t[1]))
  const bottomOfTitles = Math.max(...titles.map((t) => t[3]))
  // 图注必须是页面**最底部**的一批元素。图注下面还有正文 ⇒ 它不是图注
  //（很可能是图形内部印的「图3」这类标注），竖切会把正文切进图里，直接放弃。
  for (const r of regions) {
    if (!Array.isArray(r.box) || r.box.length < 4) continue
    const y0 = Math.min(r.box[1]!, r.box[3]!)
    if (y0 > bottomOfTitles + 8) return []
  }
  // 图注上方最靠下的文字底边：必须存在，否则「图注在页面中间」，竖切会把题干切进去
  let contentBottom = -1
  for (const r of regions) {
    if (!Array.isArray(r.box) || r.box.length < 4) continue
    const y1 = Math.max(r.box[1]!, r.box[3]!)
    if (y1 < topOfTitles - 4 && y1 > contentBottom) contentBottom = y1
  }
  if (contentBottom < 0) return []
  const top = Math.round(contentBottom + 6)
  // 下界留到「图注顶边 - 4」：图注由主流程的合并逻辑统一并进来。
  // ⚠️ 别在这里直接吃到图注底边 —— 主流程判定「图注在图形下方」时会把
  //    gap 算成负数（图注已在框内），三个图注一个都认领不上，整题反被降级。
  const bottom = Math.round(topOfTitles - 4)
  if (bottom - top < MIN_FIGURE_SIDE) return []
  if (top < 0 || bottom > cropH) return []

  const leftmost = Math.min(...titles.map((t) => t[0]))
  const rightmost = Math.max(...titles.map((t) => t[2]))
  const pad = Math.max(24, (rightmost - leftmost) * 0.2)
  const left = Math.max(0, Math.round(leftmost - pad))
  const right = Math.min(cropW, Math.round(rightmost + pad))
  if (right - left < MIN_FIGURE_SIDE) return []
  return [{ type: 'image', box: [left, top, right, bottom], text: '' }]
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

  let candidates = blocks.filter(
    (b) => b && isFigureBlockType(b.type) && Array.isArray(b.box) && b.box.length >= 4,
  )
  // 图注（「图1」）既是图形的组成部分，也是「这里确实有图」的独立证据。
  // ⚠️ 必须从两条来源收（2026-11-27 实拍）：PP-StructureV3 有时把图注标成
  //   figure_title **块**，有时只给一条普通 text_region ——「备用图」就属于后者。
  //   只收块 ⇒ 那幅图既没有 image 块、图注也不被认 ⇒ 整题少裁一幅，
  //   而「图注比图块多」的漏检判定也随之失效（数量恰好对上，静默裁半套）。
  const titleBoxes: OcrBoxLike[] = []
  const pushTitleBox = (raw: number[] | undefined): void => {
    if (!Array.isArray(raw) || raw.length < 4) return
    const b: OcrBoxLike = [
      Math.min(raw[0]!, raw[2]!), Math.min(raw[1]!, raw[3]!),
      Math.max(raw[0]!, raw[2]!), Math.max(raw[1]!, raw[3]!),
    ]
    // 去重：同一个图注经常**既是 figure_title 块、又有一条 text_region**
    //（实测两块坐标差 1~5px）。按中心距判同一条，容差 12px；
    // 不同图注之间水平间距至少几十像素，不会误合并。
    if (titleBoxes.some((t) =>
      Math.abs((t[0] + t[2]) / 2 - (b[0] + b[2]) / 2) < 12 &&
      Math.abs((t[1] + t[3]) / 2 - (b[1] + b[3]) / 2) < 12)) return
    titleBoxes.push(b)
  }
  for (const b of blocks) {
    if (b && isFigureTitleBlock(b)) pushTitleBox(b.box as number[])
  }
  for (const r of regions) {
    if (!FIGURE_TITLE_TEXT.test(String(r.text ?? '').trim())) continue
    if (!Array.isArray(r.box) || r.box.length < 4) continue
    const rb: OcrBoxLike = [
      Math.min(r.box[0]!, r.box[2]!), Math.min(r.box[1]!, r.box[3]!),
      Math.max(r.box[0]!, r.box[2]!), Math.max(r.box[1]!, r.box[3]!),
    ]
    // 🔴 「落在图形框内」的「图N」是**图内标注**（几何图里就印着「图3」），不是图注。
    //   当成图注会让它认领不到任何图 ⇒ 误判「图注比图多 ⇒ 有图漏检」⇒ 整题降级。
    //   实测 M115 C6b：图框 [162,366,948,551] 内就有「图5」「图3」，其中「图5」底边
    //   溢出 10px（图宽 1004）—— 容差必须与既有重叠判定同源（图宽 1.2%），
    //   固定 4px 会把这种 OCR 边界抖动当成真图注，进而误降 whole。
    const tTol = Math.max(2, cropW * 0.012)
    if (candidates.some((c) =>
      rb[0] >= c.box[0] - tTol && rb[1] >= c.box[1] - tTol &&
      rb[2] <= c.box[2] + tTol && rb[3] <= c.box[3] + tTol)) continue
    pushTitleBox(r.box as number[])
  }

  // 题干一个可用字都没有（纯图题，或 OCR 没认出字）⇒ 只能靠整题图。
  // 这种题若写 none，出卷得到的是**空白题**（无文字、无图）。
  if (!rawText.trim()) return whole('whole-no-region')

  // 一个 image 块都没有、但图注在 ⇒ 用图注位置反推图形区域（见函数注释）。
  // 放在「无图即 none/whole」判断之前，否则这条活路永远走不到。
  if (candidates.length === 0 && titleBoxes.length > 0) {
    candidates = inferFiguresFromTitlesOnly(titleBoxes, regions, cropW, cropH)
  }

  // 图形块缺失 ⇒ 表面上「无图可放」。但下面三种情况说明「图其实在」，绝不能写 none：
  // （none 档出卷 = 只出文字、整题图也不出 ⇒ 用户看到的就是**图凭空消失**）
  if (candidates.length === 0) {
    // ① 检出了图注（「图1」）⇒ 图在，只是 image 块漏检
    if (titleBoxes.length > 0) return whole('whole-title-only')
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
  /** 由「图注在、image 块漏检」推断补出来的图数（0 表示全部靠 OCR 检出） */
  let supplemented = 0
  for (const b of sorted) {
    // 图形本体原始框；图注在下方，先并进来再统一 clamp / 校验。
    let rawX0 = b.box[0]
    let rawY0 = b.box[1]
    let rawX1 = b.box[2]
    let rawY1 = b.box[3]
    const figH = Math.max(1, rawY1 - rawY0)
    /** 图形本体底边（图注合并前）—— 见 FigurePlanItem.bodyHeight 的注释 */
    const bodyY1 = rawY1
    // 🔴 图注必须一起裁进去（2026-11-26 思傅实拍）：
    //   图注是独立版面块（label=figure_title），落在 image 框**下方** 20px 左右。
    //   只按 image 框裁 ⇒ 切出来的图没有「图1/图2」标注，用户面对两幅图无法分辨。
    //   判据：图注中心落在图形框水平范围内（左右各放宽 20%），
    //        垂直方向在图形底边下方、间隙不超过图高的 30%（也容许 OCR 十几 px 的上浮抖动）。
    titleBoxes.forEach((tb, ti) => {
      if (claimedTitles.has(ti)) return
      const tcx = (tb[0] + tb[2]) / 2
      const padX = (rawX1 - rawX0) * 0.2
      if (tcx < rawX0 - padX || tcx > rawX1 + padX) return
      // ⚠️ gap 一律以**本体底边**（bodyY1）为基准，不能用 rawY1 ——
      //   rawY1 在认领前一个图注后已被推到图注底边，后续图注的 gap 会算成负数而被漏认
      //   （实测：同一图注的块版与 region 版，第二个就因这个被漏认，进而误判「图注多出一幅」）。
      const gap = tb[1] - bodyY1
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
    figures.push({
      slot: figures.length + 1, box: [x0, y0, x1, y1], width: w, height: h, kind: 'figure',
      bodyHeight: Math.max(1, Math.round(bodyY1) - y0),
    })
  }

  // 图注比图块多 ⇒ 至少有一幅图的 image 块漏检了。
  // 先试着「用同题已检出图块 + 图注位置」把缺的框补出来；补不出来才降整题图
  // —— 只裁一部分比整题图更糟（用户看到「少了一幅」却以为程序已经裁全）。
  const unclaimed = titleBoxes
    .map((box, i) => ({ box, i }))
    .filter((t) => !claimedTitles.has(t.i))
  // 诊断开关（D-158）：`GK_FIG_DEBUG` 不存在时零开销，线上永不打印。
  // 排查「某题少切一幅」时在补跑脚本里置 `globalThis.__GK_FIG_DEBUG = true`，
  // 就能看到图注框 / 已认领下标 / 已检出图框 / 推断结果，不必再加临时日志。
  if ((globalThis as { __GK_FIG_DEBUG?: boolean }).__GK_FIG_DEBUG) {
    console.log('[fig-titles]', JSON.stringify({ titles: titleBoxes, claimed: [...claimedTitles], figures: figures.map((f) => f.box) }))
  }
  for (const t of unclaimed) {
    const inferred = inferMissingFigureBox(t.box, figures, regions, cropW, cropH)
    if ((globalThis as { __GK_FIG_DEBUG?: boolean }).__GK_FIG_DEBUG) {
      console.log('[fig-debug]', JSON.stringify({
        title: t.box,
        refs: figures.map((f) => ({ box: f.box, bh: f.bodyHeight })),
        inferred,
      }))
    }
    if (!inferred) return whole('whole-missing-figure')
    figures.push({
      slot: figures.length + 1,
      box: inferred,
      width: inferred[2] - inferred[0],
      height: inferred[3] - inferred[1],
      kind: 'figure',
    })
    // 真推出来了 ⇒ 记成「已认领」，避免下一步重复补；reason 里靠 supplement 计数留痕
    claimedTitles.add(t.i)
    supplemented += 1
  }
  // 补出来的框是追加的，slot 可能不对（漏检那幅未必在最右）⇒ 按阅读序重排再重新编号。
  if (supplemented > 0) orderFiguresInPlace(figures)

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
