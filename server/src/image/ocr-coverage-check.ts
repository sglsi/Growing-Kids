/**
 * OCR 识别后质量自检（P1 / D-236）——**纯函数，无 IO，可单测**。
 *
 * 检测对象不是「字识别得对不对」（那需要人工逐字真值，无法在线算），而是：
 *
 * > 页面上明明有墨迹（字/公式），但本次识别结果里**没有任何文字框落在那里**。
 *
 * 这正是 2026-12-08 思傅那张弯曲试卷的故障形态：中段整段说明文字没被任何文本行覆盖，
 * 不是「识别成错字」。判据是**空间覆盖**，不是字符正确率。
 *
 * 数据全部是「已经算好的」：
 *  - `ctx.ink`：`buildLayoutContext` 里 背景归一化 → Otsu → stripGraphics 的二值墨迹（1=墨）；
 *  - `regions[].box` / `blocks[].bbox`：本次 OCR 的行框/段落框（与 `ctx` 同一像素坐标系，即 flatBuf）。
 * 增量成本只有一次 `O(w×h)` mask 写入 + 一次 ink 求交，**无额外 OCR 调用、无额外网络**。
 *
 * ⚠️ 两个直觉指标为什么不能用（2026-12-08 本地实测）：
 *  - 绝对字符数：同页 119 vs 378 有 3.2× 差异，但跨页不可比（语文页 1348、数学页 454 都正常）；
 *  - 绝对墨迹占比：三张真实图「灰度<160」占比 7.3% / 9.6% / **36.7%**，语文那张 36.7% 是底色偏暗、
 *    不是字多。⇒ 必须用**归一化二值 ink** 做**相对覆盖**。
 *
 * ⚠️ 阈值状态：本文件里的常量是**待标定初值**（经验值，非样本标定结果）。按
 * `docs/reports/OCR识别后质量自检-P1方法论与标定过程-20261208.md` §四，必须先用
 * 正样本 ≥30 页 / 负样本 ≥10 页跑 ROC 标定再冻结；标定前的 `suspect` **只写日志，不下发用户提示**。
 * 门禁 M170 校验「代码常量 ↔ 文档记录表」一致，改动阈值必须同时更新样本表与 ROC。
 */

/** 页内框（与 ctx 同坐标系） */
export interface CoverageBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 判定所需的版面上下文（`buildLayoutContext` 输出的子集，避免循环依赖） */
export interface CoverageInkSource {
  w: number
  h: number
  /** 字高估计（像素）：膨胀量与「带」的最小墨迹量都以它为单位，⛔ 不用页宽 */
  medH: number
  /** 二值墨迹（1=墨）；长度必须 = w*h */
  ink: Uint8Array
  /**
   * stripGraphics 之前的墨迹占比（buildLayoutContext 已算出）。
   * D-237：strip 会把「>4 字高 × >2 字高」的连通块当插图删掉；暗纸/截图/表格页
   * 的文字会连成大片被整块删除 ⇒ ctx.ink 只剩 0~6%，覆盖率分母失真、好图误报。
   */
  inkRatio?: number
  /** 按栏的行（可选）：只用于参考指标 rowCoverage */
  colRows?: Array<Array<{ y0: number; y1: number }>>
}

/** OCR 行框（`LocalOcrTextRegion` 的结构子集） */
export interface CoverageTextRegion {
  box: number[] | null
  text?: string | null
}

/** OCR 版面块（`Ppsv3Block` 的结构子集）：只用于**豁免区**与文本兜底 */
export interface CoverageLayoutBlock {
  label?: string | null
  bbox?: number[] | null
  content?: string | null
}

/**
 * 阈值集合。注意不能用 `typeof COVERAGE_THRESHOLDS_PRECISE` 当类型——
 * `as const` 会把数值收成字面量类型，fast 那套（数值不同）就赋不进去。
 */
export interface CoverageThresholds {
  dilateX: number
  dilateY: number
  uncovInk: number
  band: number
  bandInk: number
  bandRowMinInk: number
  bandGap: number
  minInkPx: number
}

/**
 * 阈值（⚠️ 待标定初值，见文件头）。
 *
 * 膨胀量按 `medH` 而不是页宽：行框普遍紧贴字形，纵向留 0.35 字高吸收上下标与行间空隙；
 * 横向留 0.6 字高跨过字间距（半字宽 ≈ 0.5 字高），⛔ 再大就会把相邻栏的字一起吞掉。
 */
export const COVERAGE_THRESHOLDS_PRECISE = {
  dilateX: 0.6,
  dilateY: 0.35,
  /** 主判据：未覆盖墨迹占比 */
  uncovInk: 0.35,
  /** 辅助判据：最大未覆盖竖带高度 / 页高 */
  band: 0.18,
  /** 辅助判据：该带内未覆盖墨迹 / 全页墨迹（防「细碎噪声凑成一条带」） */
  bandInk: 0.25,
  /** 单行要被算作「带内行」，未覆盖墨迹至少这么多个字高（防 1~2 个噪点拉长带） */
  bandRowMinInk: 0.12,
  /**
   * 🔴 带内允许的空隙（相对字高）。**真实图必须有这一项**：
   * 文字行之间本来就是空白（行距），逐行判定会把「一整段都没被认领」切成一串孤立单行，
   * 于是 `bandMax` 最大只能到 ~1 行高。2026-12-09 真实图实测：语文页挖掉中间 30% 的行，
   * 带高度只算出 0.119（< 0.18）⇒ 该触发的场景漏判。容差取 1.5 字高可跨过段间距。
   */
  bandGap: 1.5,
  /** 全页墨迹少于该像素数（近乎白页）不做判定 */
  minInkPx: 500,
} as const

/**
 * 快速模式专用阈值。
 *
 * 理由：RapidOCR **没有版面能力**（`blocks` 恒空），图/表格区拿不到豁免框 ⇒ 同样的图页
 * 在 fast 下 `uncovInk` 天然更高。文档 §七.4 已预告「两种模式很可能要分别标定」，
 * 这里先把 fast 放宽（⭐ 待标定，标定后以样本表为准）。
 */
export const COVERAGE_THRESHOLDS_FAST = {
  ...COVERAGE_THRESHOLDS_PRECISE,
  uncovInk: 0.45,
  band: 0.24,
  bandInk: 0.35,
} as const

/**
 * D-237：stripGraphics 剔除比例上限。保留率低于它 ⇒ 分母不可信，跳过判定。
 *
 * 2026-12-09 真实样本实测（50 页）：
 *   s014 英语卷 inkRatio 0.102 → strip 后仅剩 5.5%，chars 2672 / 56 框逐段对上，
 *   却被判 suspect（uncovInk 0.9113）；s008/s015 更被剔到 8px / 0px 而当成「白页」跳过。
 *   正常页 s007 保留 44%，故 25% 是安全线。
 */
export const STRIP_KEEP_MIN = 0.25

export interface OcrCoverageAssessment {
  /** false = 条件不足（无版面上下文 / 墨迹过少），调用方不得据此判 suspect */
  checked: boolean
  /** checked=false 的原因（只进日志，⛔ 不下发用户） */
  skipReason?: string
  /** 主判据：未被任何框覆盖的墨迹 / 纳入统计的墨迹 */
  uncovInk: number
  /** 辅助：最大未覆盖竖带高度 / 页高 */
  bandMax: number
  /** 辅助：该带内未覆盖墨迹 / 全页墨迹 */
  bandInk: number
  /** 参考：ctx.colRows 中被任一框纵向重叠 ≥50% 的行占比 */
  rowCoverage: number
  /** 参考：去空白字符数 /（墨迹像素数 / 1000）。⛔ 只能页内自比，不能定全局阈值 */
  charDensity: number
  /** 纳入统计的墨迹像素（已排除图/表等豁免区） */
  inkTotal: number
  /** 被判为豁免区的面积占比（图/表区），便于排查「是不是被豁免吃掉了」 */
  exemptRatio: number
  /** 参与覆盖判定的 OCR 框数 */
  regionCount: number
  /** 去空白字符数 */
  chars: number
  /** 是否可疑（漏识别） */
  suspect: boolean
  /** 触发的条件名（'uncov-ink' / 'band' / '-'），用于日志聚合 */
  verdicts: string[]
}

const EMPTY: OcrCoverageAssessment = {
  checked: false,
  uncovInk: 0,
  bandMax: 0,
  bandInk: 0,
  rowCoverage: 0,
  charDensity: 0,
  inkTotal: 0,
  exemptRatio: 0,
  regionCount: 0,
  chars: 0,
  suspect: false,
  verdicts: [],
}

/** 无文字块：图上没有可认领的字，整块豁免（否则这类页 100% 误报，文档 §七.1） */
const NON_TEXT_LABELS = new Set(['image', 'chart', 'figure', 'seal', 'background'])
/** 表格：框线与表内分割线是墨迹但通常无行框；表内文字若被识别到会另有行框，无需靠豁免 */
const TABLE_LABELS = new Set(['table'])
const FORMULA_LABELS = new Set(['formula', 'inline_formula'])

/**
 * 该块是否整体豁免。
 *
 * 公式块分两种：有 `content` 的（引擎把公式认成了文本，行框会出现，不豁免）；
 * `content` 为空的（纯图形公式，OCR 不出字）必须豁免，否则公式页必然误报。
 */
function isExemptBlock(b: CoverageLayoutBlock): boolean {
  const l = String(b.label ?? '').toLowerCase()
  if (NON_TEXT_LABELS.has(l) || TABLE_LABELS.has(l)) return true
  if (FORMULA_LABELS.has(l) && !String(b.content ?? '').trim()) return true
  return false
}

function normalizeBox(raw: number[] | null | undefined): CoverageBox | null {
  if (!Array.isArray(raw) || raw.length < 4) return null
  const [a, b, c, d] = raw
  if (![a, b, c, d].every((n) => Number.isFinite(n))) return null
  const x0 = Math.min(a, c)
  const x1 = Math.max(a, c)
  const y0 = Math.min(b, d)
  const y1 = Math.max(b, d)
  if (x1 <= x0 || y1 <= y0) return null
  return { x0, y0, x1, y1 }
}

/** 把豁免区写进 mask（O(面积)，块数通常 ≤ 10） */
function markExempt(mask: Uint8Array, w: number, h: number, boxes: CoverageBox[]): number {
  let filled = 0
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x0))
    const x1 = Math.min(w - 1, Math.ceil(b.x1))
    const y0 = Math.max(0, Math.floor(b.y0))
    const y1 = Math.min(h - 1, Math.ceil(b.y1))
    for (let y = y0; y <= y1; y++) {
      const base = y * w
      for (let x = x0; x <= x1; x++) {
        if (!mask[base + x]) {
          mask[base + x] = 1
          filled++
        }
      }
    }
  }
  return filled
}

/**
 * 计算页面墨迹的 OCR 覆盖情况。
 *
 * @param src 版面上下文（`buildLayoutContext` 输出）；`ink` 必须与 `w/h` 匹配
 * @param regions 本次 OCR 的行框（`pageRegions`）；fast / precise 都有
 * @param blocks 本次 OCR 的版面块（`pageBlocks`）；fast 恒为 []
 * @param thr 阈值（`precise` 用 `COVERAGE_THRESHOLDS_PRECISE`，fast 用 `..._FAST`）
 */
export function assessOcrCoverage(
  src: CoverageInkSource,
  regions: CoverageTextRegion[] | null | undefined,
  blocks?: CoverageLayoutBlock[] | null,
  thr: CoverageThresholds = COVERAGE_THRESHOLDS_PRECISE,
): OcrCoverageAssessment {
  const w = Math.max(0, Math.round(src?.w ?? 0))
  const h = Math.max(0, Math.round(src?.h ?? 0))
  const medH = Math.max(1, Math.round(src?.medH ?? 0))
  const ink = src?.ink
  if (!w || !h || !ink || ink.length < w * h) {
    return { ...EMPTY, skipReason: '版面上下文缺失（无 ink / 尺寸不匹配）' }
  }

  // 🔴 D-237 分母健全性：stripGraphics 把暗纸/截图/表格页的文字整块当插图删除，
  //    此时「未覆盖墨迹 / 墨迹」的分母已失真（好图 0.91、白页 0px），
  //    ⛔ 不许据此判 suspect，也不许误报成「近乎白页」。
  let inkPx = 0
  for (let i = 0; i < w * h; i++) if (ink[i]) inkPx++
  const rawPx = typeof src.inkRatio === 'number' ? src.inkRatio * w * h : 0
  if (rawPx > thr.minInkPx && inkPx < rawPx * STRIP_KEEP_MIN) {
    return {
      ...EMPTY,
      checked: false,
      skipReason: `墨迹剔除异常（strip 后仅剩 ${((inkPx / rawPx) * 100).toFixed(1)}%，分母不可信）`,
    }
  }

  const blockList = Array.isArray(blocks) ? blocks : []
  const regionList = Array.isArray(regions) ? regions : []

  // ---- 1) 豁免区（图/表/纯图形公式）----
  const exempt = new Uint8Array(w * h)
  const exemptBoxes: CoverageBox[] = []
  for (const b of blockList) {
    if (!isExemptBlock(b)) continue
    const box = normalizeBox(b.bbox)
    if (box) exemptBoxes.push(box)
  }
  const exemptPx = exemptBoxes.length ? markExempt(exempt, w, h, exemptBoxes) : 0

  // ---- 2) 覆盖 mask（行框按 medH 膨胀）----
  const cover = new Uint8Array(w * h)
  const padX = Math.max(1, Math.round(medH * thr.dilateX))
  const padY = Math.max(1, Math.round(medH * thr.dilateY))
  let regionCount = 0
  for (const r of regionList) {
    const box = normalizeBox(r?.box)
    if (!box) continue
    regionCount++
    const x0 = Math.max(0, Math.floor(box.x0) - padX)
    const x1 = Math.min(w - 1, Math.ceil(box.x1) + padX)
    const y0 = Math.max(0, Math.floor(box.y0) - padY)
    const y1 = Math.min(h - 1, Math.ceil(box.y1) + padY)
    for (let y = y0; y <= y1; y++) {
      const base = y * w
      for (let x = x0; x <= x1; x++) cover[base + x] = 1
    }
  }

  // ---- 3) 单次遍历：统计墨迹 / 未覆盖墨迹 / 逐行未覆盖量 ----
  const rowUncov = new Int32Array(h)
  let inkTotal = 0
  let uncov = 0
  for (let y = 0; y < h; y++) {
    const base = y * w
    let ru = 0
    for (let x = 0; x < w; x++) {
      const i = base + x
      if (!ink[i]) continue
      if (exempt[i]) continue
      inkTotal++
      if (!cover[i]) {
        uncov++
        ru++
      }
    }
    rowUncov[y] = ru
  }

  if (inkTotal < thr.minInkPx) {
    return {
      ...EMPTY,
      checked: false,
      skipReason: `墨迹过少（${inkTotal}px < ${thr.minInkPx}px，近乎白页）`,
      inkTotal,
      exemptRatio: w * h > 0 ? exemptPx / (w * h) : 0,
      regionCount,
    }
  }

  // ---- 4) 最大未覆盖竖带（丢段的形态是「一整条横带」）----
  //   逐行阈值用「0.12 字高」的像素量级，避免 1~2 个噪点把带拉长。
  //   🔴 必须容忍行间空隙（`bandGap`）：文字行之间本来就是空白的，逐行严格连续
  //   会把「一整段都没被认领」切成一串孤立单行（真实图实测 bandMax 只到 0.119）。
  const rowMinInk = Math.max(3, Math.round(medH * thr.bandRowMinInk))
  const gapTol = Math.max(1, Math.round(medH * thr.bandGap))
  let bestLen = 0
  let bestInk = 0
  let curStart = -1
  let curLast = -1
  let curInk = 0
  let gap = 0
  const flush = () => {
    if (curStart < 0) return
    const len = curLast - curStart + 1
    if (len > bestLen || (len === bestLen && curInk > bestInk)) {
      bestLen = len
      bestInk = curInk
    }
    curStart = -1
    curLast = -1
    curInk = 0
    gap = 0
  }
  for (let y = 0; y < h; y++) {
    if (rowUncov[y] >= rowMinInk) {
      if (curStart < 0) {
        curStart = y
        curInk = 0
      }
      curLast = y
      curInk += rowUncov[y]
      gap = 0
    } else if (curStart >= 0) {
      gap++
      if (gap > gapTol) flush()
    }
  }
  flush()

  // ---- 5) 参考指标：行覆盖率 ----
  //   只在有 colRows 时算；它对公式/图表/装饰线敏感（文档 §二：主判据不用它）
  let rowCoverage = 0
  const rows = Array.isArray(src.colRows) ? src.colRows : []
  if (rows.length) {
    const vcover = new Uint8Array(h)
    for (const r of regionList) {
      const box = normalizeBox(r?.box)
      if (!box) continue
      const y0 = Math.max(0, Math.floor(box.y0))
      const y1 = Math.min(h - 1, Math.ceil(box.y1))
      for (let y = y0; y <= y1; y++) vcover[y] = 1
    }
    let total = 0
    let hit = 0
    for (const col of rows) {
      for (const r of col) {
        const a = Math.max(0, Math.floor(r.y0))
        const b = Math.min(h - 1, Math.ceil(r.y1))
        if (b <= a) continue
        total++
        let cv = 0
        for (let y = a; y <= b; y++) if (vcover[y]) cv++
        if (cv / (b - a + 1) >= 0.5) hit++
      }
    }
    rowCoverage = total ? hit / total : 0
  }

  // ---- 6) 参考指标：字符密度 ----
  let chars = 0
  for (const r of regionList) {
    const t = typeof r?.text === 'string' ? r.text : ''
    if (t) chars += t.replace(/\s+/g, '').length
  }
  if (!chars) {
    // fast 的 regions 偶尔只有框没有 text（引擎返回差异）→ 兜底用版面块内容
    for (const b of blockList) {
      const t = typeof b?.content === 'string' ? b.content : ''
      if (t) chars += t.replace(/\s+/g, '').length
    }
  }

  const uncovInk = uncov / inkTotal
  const bandMax = bestLen / h
  const bandInk = bestInk / inkTotal
  const verdicts: string[] = []
  if (uncovInk > thr.uncovInk) verdicts.push('uncov-ink')
  if (bandMax > thr.band && bandInk > thr.bandInk) verdicts.push('band')

  return {
    checked: true,
    uncovInk: round4(uncovInk),
    bandMax: round4(bandMax),
    bandInk: round4(bandInk),
    rowCoverage: round4(rowCoverage),
    charDensity: round4(chars / (inkTotal / 1000)),
    inkTotal,
    exemptRatio: round4(exemptPx / (w * h)),
    regionCount,
    chars,
    suspect: verdicts.length > 0,
    verdicts,
  }
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

/**
 * 按模式选阈值。fast 无版面能力（无 figure 豁免）⇒ 用更宽松的一套。
 * ⚠️ 两套都是待标定初值，见 `COVERAGE_THRESHOLDS_*` 注释。
 */
export function coverageThresholdsFor(mode: 'fast' | 'precise'): CoverageThresholds {
  return mode === 'fast' ? COVERAGE_THRESHOLDS_FAST : COVERAGE_THRESHOLDS_PRECISE
}
