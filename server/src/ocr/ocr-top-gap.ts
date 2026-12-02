/**
 * OCR 顶部漏检兜底（D-205 / 2026-12-02）
 * ------------------------------------------------------------------
 * 用户反馈：整页识别时「最上面一行文字」丢失。
 *
 * 生产实证（`blobs/73/7351942e…/display.webp`，1164×1270 试卷页）：
 *  - 图上第一行完整存在（y≈13~55）「16.如图，在△ABC,AC>AB…与BA的延长」；
 *  - 快速通道（RapidOCR）只给出从 y0=63 起的 20 行，**整行缺失**；
 *  - 精准通道（PP-StructureV3）版面块 bbox=[65,18,1088,94] 跨了两行，
 *    但 content 只有第二行——块内 OCR 同样漏掉贴块顶那行；
 *  - 把该条带单独裁出（0~63px）+ 16px 白边再识别，立刻得到这一行（y0=13，坐标正确）。
 *
 * 为什么是「补检」而不是「加白边」：
 * 实测白边并不可靠 —— 同图顶部加 16/32/40/48px 命中，但 24/64px 又漏；
 * DB 检测对「文字离边界多远 + 输入尺度对齐」高度敏感，靠调 pad 值等于撞运气。
 * 补检只依赖「首行框之上还有墨迹」这一事实，与尺度/对齐无关，两条通道都能治。
 *
 * ⛔ 不要把判据放宽成「首行 y0 > 0 就补检」：绝大多数试卷顶部本就有留白，
 *    那样每页都多跑一次推理；这里要求条带内**真有墨迹**才动手。
 */

/** 条带内暗像素占比下限：低于此视为留白，不补检 */
export const TOP_GAP_MIN_INK = 0.004
/** 首行框顶部距图顶至少要有 0.8 个行高，才算「可能有整行被漏」 */
export const TOP_GAP_MIN_LINES = 0.8
/** 条带高度至少 0.6 个行高（太薄不够一行字） */
export const TOP_GAP_MIN_STRIP = 0.6
/** 补检行文本的「像文字」下限：至少 2 个字符且含字母/数字/CJK */
const MEANINGFUL = /[\p{Script=Han}A-Za-z0-9]/u

export interface TopGapInput {
  /** 已有行框，`[x0,y0,x1,y1]`，与 `width/height` 同一坐标系 */
  boxes: number[][]
  width: number
  height: number
  /** `[0, stripH)` 条带内暗像素（<128）占比，0~1 */
  stripInkRatio: number
}

export interface TopGapDecision {
  /** 需要补检的条带高度（输入图坐标）；0 = 不补检 */
  stripH: number
  /** 判定说明（写日志用，不面客） */
  reason: string
}

function median(nums: number[]): number {
  if (!nums.length) return 0
  const s = [...nums].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * 判定顶部是否需要补检。
 *
 * 判定链（任一不满足即 0）：
 *  ① 有行框且尺寸有效 —— 整页无字属另一类问题，不在这里处理；
 *  ② 首行框顶部 topY 距图顶 ≥ 0.8 行高（贴顶说明检测器已经吃到边界，没有「上方」可补）；
 *  ③ 条带高度 ≥ 0.6 行高（不够一行字，补检没意义）；
 *  ④ 条带内墨迹占比 ≥ TOP_GAP_MIN_INK（留白不补）。
 */
export function decideTopGap(input: TopGapInput): TopGapDecision {
  const { boxes, width, height, stripInkRatio } = input
  if (!boxes.length) return { stripH: 0, reason: '无行框' }
  if (!(width > 0) || !(height > 0)) return { stripH: 0, reason: '尺寸无效' }

  const heights = boxes.map((b) => Math.max(1, b[3] - b[1])).filter((h) => h > 0)
  const medH = median(heights)
  if (!(medH > 0)) return { stripH: 0, reason: '行高无效' }

  const topY = Math.min(...boxes.map((b) => b[1]))
  if (!(topY > 0)) return { stripH: 0, reason: '首行已贴顶' }
  if (topY < TOP_GAP_MIN_LINES * medH) {
    return { stripH: 0, reason: `首行上方仅 ${(topY / medH).toFixed(2)} 行高，不像漏行` }
  }
  if (topY < TOP_GAP_MIN_STRIP * medH) {
    return { stripH: 0, reason: '条带不足一行高' }
  }
  if (!(stripInkRatio >= TOP_GAP_MIN_INK)) {
    return { stripH: 0, reason: `条带墨迹 ${(stripInkRatio * 100).toFixed(2)}% 属留白` }
  }
  return {
    stripH: Math.floor(topY),
    reason: `首行上方 ${(topY / medH).toFixed(2)} 行高处墨迹 ${(stripInkRatio * 100).toFixed(2)}%`,
  }
}

export interface RescueLine {
  text: string
  box: number[]
  score?: number
}

/**
 * 把补检得到的行并回原结果。
 *
 * 只收「落在缺口条带内」且**真像文字**的行：
 *  - `box[1] < stripH`：条带之外的一律丢弃（那是主通道已经识别过的区域，重复收会造重影）；
 *  - 文本去重：与已有行完全相同（trim 后）的跳过；
 *  - 位置去重：与某已有行纵向重叠超过自身高度一半的跳过（同一物理行的碎片）。
 *
 * 返回**新数组**，按 (y0, x0) 排序——补检行天然在最前，但不依赖这一点。
 */
export function mergeRescuedTopLines(
  existing: RescueLine[],
  rescued: RescueLine[],
  stripH: number,
): RescueLine[] {
  const base = existing.filter((r) => (r.text || '').trim().length > 0)
  const seen = new Set(base.map((r) => (r.text || '').trim()))
  const out = [...base]

  for (const r of rescued) {
    const text = (r.text || '').trim()
    if (!text) continue
    if (!MEANINGFUL.test(text)) continue // 纯符号/横线不收入（版面装饰线常被识别成「—」）
    if (text.length < 2) continue
    if (!Array.isArray(r.box) || r.box.length < 4) continue
    const y0 = r.box[1]
    const y1 = r.box[3]
    if (!(y1 > 0) || y0 >= stripH) continue
    if (seen.has(text)) continue
    const h = Math.max(1, y1 - y0)
    const overlapped = out.some((b) => {
      const bh = Math.max(1, b.box[3] - b.box[1])
      const oy0 = Math.max(y0, b.box[1])
      const oy1 = Math.min(y1, b.box[3])
      // 与「较矮那行」高度的一半比较：补检行常跨两行（高度偏大），
      // 若只按自身高度算，跨行碎片会被当成新行收入，反而造出重影。
      return oy1 - oy0 > Math.min(h, bh) * 0.5
    })
    if (overlapped) continue
    seen.add(text)
    out.push({ ...r, text })
  }

  return out.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])
}
