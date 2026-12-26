/**
 * D-329：汇总排版的「同卷统一缩放系数 k」（纯函数、零依赖，PDF/Word/离线门禁共用）。
 *
 * ── 为什么需要 ──────────────────────────────────────────────────────────────
 * 旧版 `fitRow` / `singleImageParagraph` 对**每张图各自**算
 *   scale = min(1, 可用宽/w, 上限高/h)
 * 等于把每张图单独往 A4 可用宽顶：
 *   · 整页原图（高，受高度上限卡）被压窄；
 *   · 分题裁条（宽，受页宽卡）铺满；
 *   · 图形切图（窄，< 页宽走不放大分支，1px=1pt）被画得比题干还大。
 * 三类图没有统一的「像素→物理尺寸」基准，字号与比例全乱。
 *
 * ── 统一基准（思傅 2026-12-26 拍板）───────────────────────────────────────
 * 同一张母卷拆出的题条、题干裁图、图形切图共享一个 k：
 *   k = min(1, 可用宽/母卷宽, 可用高/母卷高)
 *   · 放得下就不缩（min 含 1，绝不放大）；
 *   · 仅当母卷整页超出 A4 可用区时等比缩减，保证整页放得进；
 *   · 组内每张图乘同一个 k ⇒ 字号一致，题干与图形保持原始协调比例。
 *
 * 像素空间一致性（关键前提，已核实）：
 *   裁图 `cropByBox` 从母卷 display 档按归一化框裁出，其 original/display 像素
 *   与母卷 display 档同空间。因此母卷参考尺寸须取 display 档（不反查 original），
 *   裁图沿用原下载口径，二者乘同一个 k 才不会错位。
 *
 * 无母卷关联的孤立图（如单独拍的局部照片）：以自身尺寸为参考套同一公式，
 * 不放大、不强行铺满，仅超 A4 才等比缩减——正好满足「局部图不铺满」。
 */
export interface UniformScaleItem {
  id: string
  /** 原始像素宽 */
  width: number
  /** 原始像素高 */
  height: number
  /** 母卷分组 key（同卷裁图共享同一个；无则各自独立成组） */
  refKey?: string
  /** 母卷参考像素宽（同卷共享；缺省回退到组内首图自身宽） */
  refWidth?: number
  refHeight?: number
}

export interface UniformScaleResult {
  /** 统一缩放系数（≤1，不放大） */
  k: number
  /** 排版宽 = width × k */
  width: number
  /** 排版高 = height × k */
  height: number
}

const safeK = (availW: number, availH: number, refW: number, refH: number): number => {
  if (!(availW > 0) || !(availH > 0) || !(refW > 0) || !(refH > 0)) return 1
  const k = Math.min(1, availW / refW, availH / refH)
  return Number.isFinite(k) && k > 0 ? k : 1
}

/**
 * 计算一组图片各自的统一缩放系数。
 * 同 refKey（或同一孤立图 id）共用同一个 k；纯函数，不修改入参。
 */
export function computeUniformScales(
  items: UniformScaleItem[],
  avail: { width: number; height: number },
): Map<string, UniformScaleResult> {
  const out = new Map<string, UniformScaleResult>()
  // 分组：有 refKey 按 refKey，无则自身 id 独立成组
  const groups = new Map<string, UniformScaleItem[]>()
  for (const it of items) {
    const gk = it.refKey || `__solo__${it.id}`
    const arr = groups.get(gk)
    if (arr) arr.push(it)
    else groups.set(gk, [it])
  }
  for (const arr of groups.values()) {
    const ref = arr.find((x) => (x.refWidth || 0) > 0 && (x.refHeight || 0) > 0) || arr[0]
    const refW = (ref.refWidth || 0) > 0 ? ref.refWidth! : ref.width
    const refH = (ref.refHeight || 0) > 0 ? ref.refHeight! : ref.height
    const k = safeK(avail.width, avail.height, refW, refH)
    for (const it of arr) {
      out.set(it.id, {
        k,
        width: Math.max(1, it.width * k),
        height: Math.max(1, it.height * k),
      })
    }
  }
  return out
}

/** 单卷系数（供门禁/调试直接取用） */
export function uniformScaleForSheet(
  sheet: { width: number; height: number },
  avail: { width: number; height: number },
): number {
  return safeK(avail.width, avail.height, sheet.width, sheet.height)
}
