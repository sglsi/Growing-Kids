/**
 * OCR 贴边缺口补检（D-206 / 2026-12-03，泛化 D-205 的「只补顶部」）
 * ------------------------------------------------------------------
 * D-205 只修了**顶部**整行丢失（生产实证：1164×1270 试卷页首行 y≈13~55，
 * 快速通道从 y0=63 起给行、精准通道块 bbox=[65,18,1088,94] 跨两行却只出第二行）。
 * 同一机理在另外三条边上同样存在，只是表现不同：
 *
 *   - **bottom**：最后一行贴图底 ⇒ 行级检测吃不到边界，整行丢弃（与 top 完全同类）；
 *   - **left / right**：行本身被检到，但**行首/行尾若干字**落在检测框外，
 *     表现为「文字栏里每行开头少两三个字」。这不是丢行，是丢字符 ——
 *     所以左右两侧**不新增行**，只把补检出的文本按「与已有行纵向对齐」拼回去。
 *
 * ── 为什么不再用「首行 y0 ≥ 0.8 行高」这个判据（D-205 的判断链） ──────────
 * 那个判据依赖「首行框顶部距图顶足够远」，隐含假设「漏掉的是完整一行」。
 * 实测反例是**半截行**：检测器给出的是被切了一半的首行（topY 很小），
 * 判据 ② 不成立 ⇒ 不补检 ⇒ 顶行继续缺。本文件改用**墨迹投影**：
 * 不看「离边多远」，只看「贴边那段里有没有像一行字的墨迹」——
 * 与它离图边几个像素无关，也与输入尺度对齐无关。
 *
 * ── 为什么不靠加白边（pad） ───────────────────────────────────────────────
 * D-205 已实测否掉：同图 pad 16/32/40/48 命中，24/64 又漏（regions 21），非单调。
 * 补检只依赖「边上还有墨迹且能单独识别出来」这一事实。
 *
 * ── 误判的代价与护栏 ─────────────────────────────────────────────────────
 * 判定松 ⇒ 多跑一次 rapid（0.5~2s），**不会**多出文本：合并层还有四道过滤
 * （落在条带内 / 像文字 / 宽度够一行 / 不与已有行重叠过半）。对左右更严：
 * 找不到纵向对齐的已有行就整条丢弃。
 *
 * 本文件为**零依赖纯函数**（不 import 任何模块），供 verify 现场编译直测。
 */

export type EdgeSide = 'top' | 'bottom' | 'left' | 'right'

/** 条带内墨迹面积占比下限：低于此视为留白，不补检 */
export const EDGE_MIN_INK = 0.004
/** 条带内某墨迹段高度 ≥ 该比例 × 行高，才算「像一行字」 */
export const EDGE_MIN_LINE_RATIO = 0.35
/** 条带深度/宽度下限（行高倍数）：不够一行字不必补 */
export const EDGE_MIN_DEPTH_LINES = 0.5
/** 条带深度上限（行高倍数）：够覆盖贴边 1~2 行即可，避免把半页当条带跑推理 */
export const EDGE_MAX_DEPTH_LINES = 6
/** 向图内延伸（行高倍数）：漏行常与首行框「跨界」，只裁到框顶会把那行切成半截 */
export const EDGE_EXTEND_LINES = 0.6
/** 贴边核心区里至少要有一段 0.15 行高的墨迹，才算「边上真有东西」（不是首行本体的延伸） */
export const EDGE_MIN_CORE_LINE = 0.15
/** 补检裁剪窗口（行高倍数）：一整段 6 行高的图单独送 OCR 识别率明显变差（实测），按 3 行切窗 */
export const EDGE_CLIP_WINDOW_LINES = 3
/** 补检行宽度下限（行高倍数）：一行字总归横向延展；图形标注字母/箭头达不到 */
export const EDGE_MIN_WIDTH_RATIO = 1.6
/** 侧向补检：补出的文本与原行文本的纵向重叠须 ≥ 该比例（相对较矮那个） */
export const SIDE_MIN_ROW_OVERLAP = 0.5

/** 投影二值化：绝对下限 0.08% 暗像素（≈1px/1200px 宽的整行），另取峰值 12% */
const SEG_THR_FLOOR = 0.0008
const SEG_THR_RATIO = 0.12
/** 相邻墨迹段之间的孔洞 ≤ 0.15 行高时视为同一行（避免「一」被拆成两段） */
const SEG_HOLE_RATIO = 0.15

const MEANINGFUL = /[\p{Script=Han}A-Za-z0-9]/u

export interface EdgeSegment {
  /** 图像坐标，含 */
  start: number
  /** 图像坐标，不含 */
  end: number
}

export interface ProfileSegment extends EdgeSegment {
  /** 段内强度峰值（0~1 暗像素占比） */
  peak: number
}

function median(nums: number[]): number {
  if (!nums.length) return 0
  const s = [...nums].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * 把一条墨迹投影切成「有墨迹的段」。
 *
 * @param profile 逐行（top/bottom）或逐列（其他用途）的暗像素占比
 * @param medH    文字行高，用于「小孔洞合并」的尺度基准
 */
export function segmentProfile(profile: number[], medH: number): ProfileSegment[] {
  if (!profile.length) return []
  let peakAll = 0
  for (const v of profile) if (v > peakAll) peakAll = v
  const thr = Math.max(SEG_THR_FLOOR, SEG_THR_RATIO * peakAll)
  if (!(thr > 0)) return []
  const hole = Math.max(1, Math.floor(SEG_HOLE_RATIO * Math.max(1, medH)))

  const out: ProfileSegment[] = []
  let start = -1
  let peak = 0
  let gap = 0
  for (let i = 0; i < profile.length; i++) {
    const v = profile[i]
    if (v > thr) {
      if (start < 0) {
        start = i
        peak = v
      } else if (gap > 0 && gap <= hole) {
        // 孔洞够小：并进同一段（行内笔画间隙）
        peak = Math.max(peak, v)
      } else if (gap > hole) {
        out.push({ start, end: i - gap, peak })
        start = i
        peak = v
      } else {
        peak = Math.max(peak, v)
      }
      gap = 0
    } else if (start >= 0) {
      gap += 1
    }
  }
  if (start >= 0) out.push({ start, end: profile.length - gap, peak })
  return out.filter((s) => s.end > s.start)
}

export interface EdgeStrip {
  /** 核心区起点（贴边侧） */
  from: number
  /** 核心区终点（不含）：到首行框顶 / 末行框底为止，判定「贴边有没有东西」用它 */
  to: number
  /** 裁剪区起点（含延伸区，用于把跨界的漏行裁完整） */
  clipFrom: number
  /** 裁剪区终点（不含） */
  clipTo: number
  /** 该方向上的核心区厚度 */
  depth: number
  /** 行高中位数（判定与合并都用它作尺度基准） */
  medH: number
}

/**
 * 计算某条边的「贴边核心区 + 裁剪区」—— 纯几何，不读像素。
 *
 * 为什么要区分两个区：
 *  - **核心区**：图边 → 首行框顶（top）/ 末行框底 → 图边（bottom）。判定「边上有没有东西」
 *    只能看这里，否则正常页的首行本体会把判定骗过去，导致每页都补检。
 *  - **裁剪区**：核心区再向图内延伸 0.6 行高。生产实测有**跨界漏行**（漏行被首行框压住一截），
 *    只裁到框顶会把那行切成半截，识别出来是碎笔画（`最大段 6px`）⇒ 判据不成立 ⇒ 漏补。
 *
 * 两者都受 `EDGE_MAX_DEPTH_LINES` 约束（最多 6 行高），避免把半页当条带。
 */
export function edgeStripRange(
  side: EdgeSide,
  boxes: number[][],
  width: number,
  height: number,
): EdgeStrip {
  const heights = boxes.map((b) => Math.max(1, (b?.[3] ?? 0) - (b?.[1] ?? 0))).filter((h) => h > 0)
  const medH = median(heights)
  const none: EdgeStrip = { from: 0, to: 0, clipFrom: 0, clipTo: 0, depth: 0, medH: 0 }
  if (!(medH > 0) || !(width > 0) || !(height > 0) || !boxes.length) return none
  const maxDepth = Math.ceil(EDGE_MAX_DEPTH_LINES * medH)
  const ext = Math.ceil(EDGE_EXTEND_LINES * medH)

  let from = 0
  let to = 0
  let clipFrom = 0
  let clipTo = 0
  if (side === 'top') {
    from = 0
    to = Math.max(0, Math.min(Math.floor(Math.min(...boxes.map((b) => b?.[1] ?? 0))), maxDepth))
    clipFrom = 0
    clipTo = Math.min(to + ext, maxDepth)
  } else if (side === 'bottom') {
    to = height
    from = Math.max(0, Math.min(height, Math.max(Math.ceil(Math.max(...boxes.map((b) => b?.[3] ?? 0))), height - maxDepth)))
    clipTo = height
    clipFrom = Math.max(from - ext, height - maxDepth, 0)
  } else if (side === 'left') {
    from = 0
    to = Math.max(0, Math.min(Math.floor(Math.min(...boxes.map((b) => b?.[0] ?? 0))), maxDepth))
    clipFrom = 0
    clipTo = Math.min(to + ext, maxDepth)
  } else {
    to = width
    from = Math.max(0, Math.min(width, Math.max(Math.ceil(Math.max(...boxes.map((b) => b?.[2] ?? 0))), width - maxDepth)))
    clipTo = width
    clipFrom = Math.max(from - ext, width - maxDepth, 0)
  }
  return { from, to, clipFrom, clipTo, depth: Math.max(0, to - from), medH }
}

export interface EdgeGapDecision {
  /** 是否补检 */
  rescue: boolean
  /** 条带范围 `[from, to)`（图像坐标；top/bottom 为 y 方向） */
  from: number
  to: number
  /** 条带内检出的墨迹段（已平移到图像坐标） */
  segments: EdgeSegment[]
  reason: string
}

export interface EdgeGapInput {
  side: 'top' | 'bottom'
  /** 已有行框 `[x0,y0,x1,y1]` */
  boxes: number[][]
  width: number
  height: number
  /**
   * 逐行暗像素占比。长度可以是**裁剪区**厚度（含 0.6 行高延伸），
   * 也可以只是**核心区**厚度（视为「没有延伸区」，供纯几何单测使用）。
   */
  profile?: number[]
  /** 没有逐行投影时的退化输入（恒定墨迹占比，供纯几何单元测试用） */
  flatInk?: number
}

/**
 * 顶部/底部：判定贴边是否有「漏掉的一行」。
 *
 * 判定链（任一不满足即不补）：
 *  ① 有行框、尺寸有效、核心区 ≥ 0.5 行高（不够一行字）；
 *  ② 裁剪区墨迹面积 ≥ 0.4%（留白不补）；
 *  ③ **核心区**（贴边到首/末行框之间）存在 ≥ 0.15 行高的墨迹段 —— 这一条把
 *     「正常页首行本体的延伸」和「真的贴边有字」区分开，否则每页都会补检；
 *  ④ **裁剪区**内存在 ≥ 0.35 行高的墨迹段（像一行字；半截行也算）。
 *
 * ③＋④ 分级是 2026-12-03 生产实测倒逼出来的：漏行常常**被首行框压住一截**
 * （跨界行），只裁到框顶会把它切成碎笔画，单看「段高 ≥0.35 行高」永远不成立。
 */
export function decideEdgeGap(input: EdgeGapInput): EdgeGapDecision {
  const { side, boxes, width, height, profile } = input
  const strip = edgeStripRange(side, boxes, width, height)
  const { from, to, clipFrom, clipTo, depth, medH } = strip
  const no = (reason: string): EdgeGapDecision => ({ rescue: false, from, to, segments: [], reason })
  if (!boxes.length) return no('无行框')
  if (!(width > 0) || !(height > 0)) return no('尺寸无效')
  if (!(medH > 0)) return no('行高无效')
  if (!(depth > 0)) return no('贴边无条带')
  if (depth < EDGE_MIN_DEPTH_LINES * medH) return no(`条带仅 ${(depth / medH).toFixed(2)} 行高`)

  const clipDepth = Math.max(0, clipTo - clipFrom)
  const hasClip = !!profile && profile.length === clipDepth && clipDepth > 0
  if (profile && !hasClip && profile.length !== depth) {
    return no(`投影长度 ${profile.length} ≠ 核心区 ${depth}/裁剪区 ${clipDepth}`)
  }
  const prof = profile
    ? profile
    : new Array(hasClip ? clipDepth : depth).fill(input.flatInk ?? 0)
  const profFrom = hasClip ? clipFrom : from
  const offset = from - profFrom // 核心区在 prof 里的起点

  const ink = prof.length ? prof.reduce((s, v) => s + v, 0) / prof.length : 0
  // 无逐行投影（纯几何单测）：整条带视为一段
  const segs = profile ? segmentProfile(prof, medH) : [{ start: 0, end: prof.length, peak: ink }]
  const strong = segs.filter(
    (s) => s.end - s.start >= EDGE_MIN_LINE_RATIO * medH && s.end > offset && s.start < offset + depth,
  )
  const coreProf = prof.slice(offset, offset + depth)
  const coreSegs = segmentProfile(coreProf, medH)
  const coreHit = coreSegs.some((s) => s.end - s.start >= EDGE_MIN_CORE_LINE * medH)

  if (!(ink >= EDGE_MIN_INK)) return no(`裁剪区墨迹 ${(ink * 100).toFixed(2)}% 属留白`)
  if (!coreHit) return no(`贴边核心区墨迹不足 ${EDGE_MIN_CORE_LINE} 行高（疑为首行本体延伸）`)
  if (!strong.length) {
    const widest = segs.length ? Math.max(...segs.map((s) => s.end - s.start)) : 0
    return no(`墨迹不成行（最大段 ${widest}px）`)
  }
  return {
    rescue: true,
    from,
    to,
    segments: strong.map((s) => ({ start: s.start + profFrom, end: s.end + profFrom })),
    reason:
      `裁剪区 ${(ink * 100).toFixed(2)}% 墨迹、${strong.length} 行段` +
      `（核心 ${(depth / medH).toFixed(2)} 行高，含延伸 ${(clipDepth / medH).toFixed(2)}）`,
  }
}

export interface SideGapDecision {
  rescue: boolean
  /** 条带宽度 `[0,to)`（left）或 `[from,width)`（right），图像 x 坐标 */
  from: number
  to: number
  /** 条带内与已有行纵向对齐的墨迹段（y 方向，图像坐标） */
  rows: EdgeSegment[]
  reason: string
}

export interface SideGapInput {
  side: 'left' | 'right'
  boxes: number[][]
  width: number
  height: number
  /** 条带内**逐行**暗像素占比，长度 = height（整幅高） */
  rowProfile?: number[]
  /** 条带墨迹面积占比（0~1），不传则由 rowProfile 推 */
  flatInk?: number
}

/**
 * 左侧/右侧：判定贴边竖条里是否切掉了已有行的**行首/行尾字符**。
 *
 * 与 top/bottom 不同，这里不新增行（边上不可能藏着一整行没人发现的文字），
 * 只回答一个问题：条带里的墨迹是否与某些已有行**纵向对齐**。
 * 对齐才算「这些行的行首被切」，否则是图形/竖线/页边装饰，整条丢弃。
 */
export function decideSideGap(input: SideGapInput): SideGapDecision {
  const { side, boxes, width, height, rowProfile, ink: _ink } = input as SideGapInput & { ink?: number }
  const strip = edgeStripRange(side, boxes, width, height)
  const { from, to, depth, medH } = strip
  const no = (reason: string): SideGapDecision => ({ rescue: false, from, to, rows: [], reason })
  if (!boxes.length) return no('无行框')
  if (!(width > 0) || !(height > 0)) return no('尺寸无效')
  if (!(medH > 0)) return no('行高无效')
  if (!(depth > 0)) return no('贴边无条带')
  if (depth < EDGE_MIN_DEPTH_LINES * medH) return no(`条带仅 ${(depth / medH).toFixed(2)} 行高宽`)
  if (rowProfile && rowProfile.length !== height) return no(`行投影长度 ${rowProfile.length} ≠ 图高 ${height}`)

  const ink = typeof input.flatInk === 'number' ? input.flatInk : _ink
  if (typeof ink !== 'number' || !(ink >= EDGE_MIN_INK)) {
    return no(`条带墨迹 ${((ink ?? 0) * 100).toFixed(2)}% 属留白`)
  }
  // 无行投影时退化为「整幅高视为一段」（纯几何自测用）
  const prof = rowProfile && rowProfile.length === height ? rowProfile : new Array(height).fill(ink)
  const segs = segmentProfile(prof, medH)
  const aligned: EdgeSegment[] = []
  for (const s of segs) {
    if (s.end - s.start < EDGE_MIN_LINE_RATIO * medH) continue
    const mid = (s.start + s.end) / 2
    const hit = boxes.some((b) => {
      const y0 = b?.[1] ?? 0
      const y1 = b?.[3] ?? 0
      if (!(y1 > y0)) return false
      const ov = Math.min(s.end, y1) - Math.max(s.start, y0)
      return ov >= SIDE_MIN_ROW_OVERLAP * Math.min(s.end - s.start, y1 - y0) || (mid >= y0 && mid <= y1)
    })
    if (hit) aligned.push({ start: s.start, end: s.end })
  }
  if (!aligned.length) return no('条带墨迹与已有行不对齐（图形/装饰）')
  return {
    rescue: true,
    from,
    to,
    rows: aligned,
    reason: `条带 ${(ink * 100).toFixed(2)}% 墨迹、${aligned.length} 行与之对齐`,
  }
}

export interface RescueLine {
  text: string
  box: number[]
  score?: number
}

function meaningful(text: string): boolean {
  return text.trim().length >= 2 && MEANINGFUL.test(text)
}

/** 与「较矮那一行」的一半比较：补检行常跨两行，只按自身高度算会放进重影 */
function overlapsVertically(a: number[], b: number[]): boolean {
  const ah = Math.max(1, a[3] - a[1])
  const bh = Math.max(1, b[3] - b[1])
  const ov = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  return ov > Math.min(ah, bh) * 0.5
}

/**
 * 顶部/底部补检结果并回原结果。
 *
 * 只收「落在条带内」且**真像文字**的行：
 *  - `box` 必须整体落在 `[from,to)` 条带内（条带外是主通道已识别的区域，重复收会造重影）；
 *  - 至少 2 个字符且含汉字/字母/数字（版面装饰线常被识别成「—」）；
 *  - 宽度 ≥ 1.6 行高（整行/半行文字都远宽于高；图形标注字母、箭头不满足）；
 *  - 文本不与已有行重复，且不与已有行纵向重叠过半。
 *
 * 返回**新数组**，按 (y0,x0) 排序。
 */
export function mergeRescuedEdgeLines(
  existing: RescueLine[],
  rescued: RescueLine[],
  strip: { from: number; to: number; medH?: number },
): RescueLine[] {
  const base = existing.filter((r) => (r.text || '').trim().length > 0)
  const seen = new Set(base.map((r) => (r.text || '').trim()))
  const out = [...base]

  for (const r of rescued) {
    const text = (r.text || '').trim()
    if (!meaningful(text)) continue
    if (!Array.isArray(r.box) || r.box.length < 4) continue
    const [x0, y0, x1, y1] = r.box as number[]
    if (!(y1 > y0) || !(x1 > x0)) continue
    if (y0 < strip.from || y1 > strip.to) continue
    if (seen.has(text)) continue
    const h = Math.max(1, y1 - y0)
    const medH = strip.medH ?? 0
    if (medH > 0 && x1 - x0 < EDGE_MIN_WIDTH_RATIO * medH) continue
    if (out.some((b) => overlapsVertically(r.box, b.box))) continue
    seen.add(text)
    out.push({ ...r, text })
  }

  return out.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])
}

export interface SidePatch {
  /** 被补的行在 `existing` 中按 box 匹配（返回的是**改写后的新数组**） */
  text: string
  box: number[]
  side: 'left' | 'right'
}

/**
 * 左侧/右侧补检结果并回原结果：**不新增行**，只把文本拼到纵向对齐的行上。
 *
 * 保守约束（任一不满足即丢）：
 *  - 补检行必须与某已有行纵向重叠 ≥ 50%（`SIDE_MIN_ROW_OVERLAP`）；
 *  - 文本已含于该行（任一方包含另一方）⇒ 视为重复，不动；
 *  - 只改文本与对应边界坐标，**不改行高**（行高由主通道决定，更可信）。
 */
export function mergeSideRescuedLines(existing: RescueLine[], rescued: RescueLine[]): RescueLine[] {
  const out = existing.map((r) => ({ ...r, box: [...r.box] }))

  for (const r of rescued) {
    const text = (r.text || '').trim()
    if (!meaningful(text)) continue
    if (!Array.isArray(r.box) || r.box.length < 4) continue
    const [rx0, ry0, rx1, ry1] = r.box as number[]
    if (!(ry1 > ry0) || !(rx1 > rx0)) continue
    const rh = ry1 - ry0

    // 找纵向重叠最大的已有行
    let best = -1
    let bestOv = 0
    for (let i = 0; i < out.length; i++) {
      const b = out[i].box
      const bh = Math.max(1, b[3] - b[1])
      const ov = Math.min(ry1, b[3]) - Math.max(ry0, b[1])
      if (ov <= 0) continue
      if (ov < SIDE_MIN_ROW_OVERLAP * Math.min(rh, bh)) continue
      if (ov > bestOv) {
        bestOv = ov
        best = i
      }
    }
    if (best < 0) continue

    const b = out[best]
    const bt = (b.text || '').trim()
    if (!bt) continue
    if (bt.includes(text) || text.includes(bt)) continue

    // 判定该补在行首还是行尾：比较补检行与本行的水平位置
    const toLeft = (rx0 + rx1) / 2 < (b.box[0] + b.box[2]) / 2
    if (toLeft) {
      if (bt.startsWith(text)) continue
      b.text = text + bt
      b.box[0] = Math.min(b.box[0], rx0)
    } else {
      if (bt.endsWith(text)) continue
      b.text = bt + text
      b.box[2] = Math.max(b.box[2], rx1)
    }
  }

  return out.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])
}
