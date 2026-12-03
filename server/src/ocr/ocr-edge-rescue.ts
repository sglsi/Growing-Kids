/**
 * 贴边缺口补检执行器（D-206）
 * ------------------------------------------------------------------
 * 从 `ocr.service.ts` 抽出来的原因：**生产实测必须跑线上同一份代码**。
 * 判定/裁剪/合并若留在 service 的私有方法里，验证脚本只能复制一遍逻辑，
 * 那就成了「验证脚本对、线上不一定对」。这里只把 OCR 调用作为参数注入
 * （线上传 `toolOcr` 包装，脚本传自家 runner），其余一字不差。
 *
 * 职责边界：
 *  - 判定：`ocr-edge-gap.ts`（纯函数，零依赖，可单测）
 *  - 解码取投影：本文件（一次灰度 raw，四边共用）
 *  - 裁条带/加白边/调 OCR/回算坐标/合并：本文件
 *  - 坐标系：**入口 buffer 的像素坐标**。调用方若先缩图再补检，必须传缩图 buffer，
 *    否则长边 >2000 的页图会坐标错配（D-205 在 panel 通道上正是这个 bug）。
 */

import sharp from 'sharp'
import {
  decideEdgeGap,
  decideSideGap,
  edgeStripRange,
  segmentProfile,
  mergeRescuedEdgeLines,
  mergeSideRescuedLines,
  EDGE_MIN_DEPTH_LINES,
  EDGE_MIN_CORE_LINE,
  EDGE_CLIP_WINDOW_LINES,
  type EdgeSide,
} from './ocr-edge-gap'

export interface EdgeLine {
  text: string
  box: number[]
  score?: number
}

export interface EdgeOcrRunner {
  /** 输入已加白边的条带 PNG，返回行框（**相对该 PNG** 的坐标）；失败返回 null */
  (png: Buffer): Promise<EdgeLine[] | null>
}

export interface EdgeRescueOptions {
  /** 参与补检的边，默认四条全上 */
  sides?: EdgeSide[]
  /** 条带外扩白边（px），默认 16（D-205 实测值） */
  pad?: number
  /** 日志出口（线上传 console.log / 测试传收集器） */
  log?: (msg: string) => void
}

export interface EdgeDecisionTrace {
  side: EdgeSide
  rescue: boolean
  reason: string
  addedCount: number
  patchedCount: number
  /** 条带范围，便于排查坐标问题 */
  from: number
  to: number
}

export interface EdgeRescueResult<T extends EdgeLine> {
  regions: T[]
  /** top/bottom 补回的**新行**（调用方需同步补进版面条目） */
  added: T[]
  /** left/right 对已有行文本的改写（`before` 原文供版面条目同步替换） */
  patches: Array<{ before: string; after: string }>
  /** 每条边的判定轨迹（写日志/诊断用；不面客） */
  decisions: EdgeDecisionTrace[]
}

/**
 * 默认只补**上/下**两边。
 *
 * 🔴 左右两侧默认关闭，原因是 2026-12-03 生产实测（30 张题库图）：
 * 中文试卷一行常被切成多个 box（如选择题 `A.` `-1` 分两段），右侧条带补检会把
 * **同一行相邻的选项**当成「行尾被切」拼回去，实测 3 例全部把文本改错
 * （`C.-3` → `D.3`、`点，则P+PD的最小值为` → `亚：`）。这不是阈值问题，而是
 * 「行尾被切」与「同一行被分成多个框」在几何上不可区分。
 * 需要做左右时，必须先用版面信息确定该行是否真的到过图边；
 * 在此之前 `OCR_EDGE_GAP_SIDES=top,bottom,left,right` 仅作实验开关。
 */
export const DEFAULT_EDGE_SIDES: EdgeSide[] = ['top', 'bottom']

export async function rescueEdgeGapsCore<T extends EdgeLine>(
  buf: Buffer,
  regions: T[],
  ocr: EdgeOcrRunner,
  opts: EdgeRescueOptions = {},
): Promise<EdgeRescueResult<T>> {
  const sides = opts.sides ?? DEFAULT_EDGE_SIDES
  const PAD = opts.pad ?? 16
  const log = opts.log ?? (() => {})
  const empty: EdgeRescueResult<T> = { regions, added: [], patches: [], decisions: [] }
  if (!regions.length || !sides.length) return empty

  const meta = await sharp(buf).metadata()
  const w = meta.width ?? 0
  const h = meta.height ?? 0
  if (!w || !h) return empty

  const boxesOf = (rs: T[]): number[][] => rs.map((r) => (Array.isArray(r.box) ? r.box : [0, 0, 0, 0]))

  // 几何预判：四边都没有「够一行字的条带」就直接返回，**不解码像素**（留白页零开销）
  const probes = sides
    .map((side) => ({ side, strip: edgeStripRange(side, boxesOf(regions), w, h) }))
    .filter((p) => p.strip.medH > 0 && p.strip.depth >= EDGE_MIN_DEPTH_LINES * p.strip.medH)
  if (!probes.length) return empty

  // 一次灰度解码拿两张投影：rowInk[y]、colInk[x] = 该行/列暗像素占比。
  // 四边共用同一份投影，避免每条边各解码一次（2000×3000 一次 raw ≈ 6MB）。
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true })
  const ch = info.channels || 1
  const rowInk = new Array<number>(h).fill(0)
  const colInk = new Array<number>(w).fill(0)
  for (let y = 0; y < h; y++) {
    const off = y * w * ch
    for (let x = 0; x < w; x++) {
      if (data[off + x * ch] < 128) {
        rowInk[y] += 1
        colInk[x] += 1
      }
    }
  }
  for (let y = 0; y < h; y++) rowInk[y] /= w
  for (let x = 0; x < w; x++) colInk[x] /= h

  /** 裁条带 → 加白边 → OCR；失败返回 null（该边静默跳过） */
  const ocrStrip = async (area: { left: number; top: number; width: number; height: number }): Promise<EdgeLine[] | null> => {
    const stripBuf = await sharp(buf).extract(area).png().toBuffer()
    const padded = await sharp(stripBuf)
      .extend({ top: PAD, bottom: PAD, left: PAD, right: PAD, background: { r: 255, g: 255, b: 255 } })
      .png()
      .toBuffer()
    return await ocr(padded)
  }

  let cur = regions
  const added: T[] = []
  const patches: Array<{ before: string; after: string }> = []
  const decisions: EdgeDecisionTrace[] = []

  for (const side of sides) {
    const boxes = boxesOf(cur)
    const strip = edgeStripRange(side, boxes, w, h)
    if (!(strip.depth >= EDGE_MIN_DEPTH_LINES * strip.medH)) {
      decisions.push({ side, rescue: false, reason: '条带过薄', addedCount: 0, patchedCount: 0, from: strip.from, to: strip.to })
      continue
    }

    if (side === 'top' || side === 'bottom') {
      const d = decideEdgeGap({
        side,
        boxes,
        width: w,
        height: h,
        profile: rowInk.slice(strip.clipFrom, strip.clipTo),
      })
      if (!d.rescue) {
        decisions.push({ side, rescue: false, reason: d.reason, addedCount: 0, patchedCount: 0, from: d.from, to: d.to })
        continue
      }
      // 按 3 行高的**定长窗口**逐段识别，末尾窗口不截断到 clipTo：
      //  - 实测把 6 行高（162px）一整段送 rapid，识别率明显低于 3 行高窗口
      //    （同图 81px 窗口出 4 行，整段只出 0~1 行）；
      //  - 更要紧的是**高度必须凑成完整窗口**：同一张图 [0,63) 出首行、[0,82) 只出第二行、
      //    [0,93) 又出两行 —— 82px 就是个「坏尺度」（DB 检测对输入尺度对齐极敏感，D-205 已证）。
      //    截断到 clipTo 正好会撞上这类坏尺度，所以窗口固定 3 行高、允许越过 clipTo。
      // 只跑「窗口内确有 ≥0.15 行高墨迹」的段，留白段零成本；最多切 2 窗（≤6 行高）。
      const win = Math.max(1, Math.ceil(EDGE_CLIP_WINDOW_LINES * strip.medH))
      const bound = Math.max(strip.clipTo, strip.clipFrom + win)
      const parts: Array<{ from: number; to: number }> = []
      for (let s = strip.clipFrom; s < bound && s < h; s += win) {
        const e = Math.min(s + win, h)
        const segProfile = rowInk.slice(s, e)
        const segs = segmentProfile(segProfile, strip.medH)
        if (segs.some((x) => x.end - x.start >= EDGE_MIN_CORE_LINE * strip.medH)) parts.push({ from: s, to: e })
      }

      let curForSide = cur
      let freshTotal = 0
      for (const part of parts) {
        const raw = await ocrStrip({ left: 0, top: part.from, width: w, height: part.to - part.from })
        if (!raw) continue
        const shifted = raw.map((t) => ({
          ...t,
          // 回算：x 减左白边；y 减上白边后再加该窗口在原图的起点（bottom 起点不为 0）
          box: [t.box[0] - PAD, t.box[1] - PAD + part.from, t.box[2] - PAD, t.box[3] - PAD + part.from],
        })) as unknown as T[]
        // 裁剪区含 0.6 行高延伸（为把跨界漏行裁完整），但**框要收回核心区**：
        // 不收回的话，补检框会跨进首行框，合并层按「纵向重叠过半」把它当重影丢掉
        // —— 生产实证那张（1164×1270）就这样从「补回 1 行」退化成「补回 0 行」。
        const clipped = shifted
          .map((t) => {
            const b = [...t.box]
            if (side === 'top') b[3] = Math.min(b[3], strip.to)
            else b[1] = Math.max(b[1], strip.from)
            return { ...t, box: b }
          })
          .filter((t) => t.box[3] - t.box[1] >= 0.3 * strip.medH)
        const before = new Set(curForSide.map((x) => `${(x.text || '').trim()}|${Math.round(x.box[1])}`))
        const merged = mergeRescuedEdgeLines(curForSide as unknown as EdgeLine[], clipped as unknown as EdgeLine[], {
          from: strip.from,
          to: strip.to,
          medH: strip.medH,
        }) as unknown as T[]
        const fresh = merged.filter((x) => !before.has(`${(x.text || '').trim()}|${Math.round(x.box[1])}`))
        if (fresh.length) {
          curForSide = merged
          added.push(...fresh)
          freshTotal += fresh.length
          log(
            `[ocr-edge-gap] ${side}[${part.from},${part.to}) 补回 ${fresh.length} 行（${d.reason}）：` +
              fresh.map((a) => `y0=${Math.round(a.box[1])} ${(a.text || '').slice(0, 20)}`).join(' ｜ '),
          )
        }
      }
      cur = curForSide
      decisions.push({
        side,
        rescue: true,
        reason: `${d.reason}；窗口 ${parts.length} 个`,
        addedCount: freshTotal,
        patchedCount: 0,
        from: d.from,
        to: d.to,
      })
    } else {
      let ink = 0
      for (let x = strip.from; x < strip.to; x++) ink += colInk[x]
      ink = strip.depth ? ink / strip.depth : 0
      // 左/右用**逐行**投影判「这些行的行首/行尾被切」
      const d = decideSideGap({ side, boxes, width: w, height: h, rowProfile: rowInk, flatInk: ink })
      if (!d.rescue) {
        decisions.push({ side, rescue: false, reason: d.reason, addedCount: 0, patchedCount: 0, from: d.from, to: d.to })
        continue
      }
      const raw = await ocrStrip({ left: d.from, top: 0, width: d.to - d.from, height: h })
      if (!raw) {
        decisions.push({ side, rescue: true, reason: `${d.reason}；条带识别失败`, addedCount: 0, patchedCount: 0, from: d.from, to: d.to })
        continue
      }
      const shifted = raw.map((t) => ({
        ...t,
        box: [t.box[0] - PAD + d.from, t.box[1] - PAD, t.box[2] - PAD + d.from, t.box[3] - PAD],
      })) as unknown as T[]
      const prev = cur
      const merged = mergeSideRescuedLines(prev as unknown as EdgeLine[], shifted as unknown as EdgeLine[]) as unknown as T[]
      const localPatches: Array<{ before: string; after: string }> = []
      for (const mline of merged) {
        const old = prev.find(
          (p) => Math.abs((p.box?.[1] ?? 0) - (mline.box?.[1] ?? 0)) < 2 && Math.abs((p.box?.[3] ?? 0) - (mline.box?.[3] ?? 0)) < 2,
        )
        const bt = (old?.text ?? '').trim()
        const at = (mline.text ?? '').trim()
        if (bt && at && bt !== at) localPatches.push({ before: bt, after: at })
      }
      if (localPatches.length) {
        cur = merged
        patches.push(...localPatches)
        log(`[ocr-edge-gap] ${side} 补回行首/行尾字符 ${localPatches.length} 行（${d.reason}）`)
      }
      decisions.push({
        side,
        rescue: true,
        reason: d.reason,
        addedCount: 0,
        patchedCount: localPatches.length,
        from: d.from,
        to: d.to,
      })
    }
  }

  return { regions: cur, added, patches, decisions }
}
