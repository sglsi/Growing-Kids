/**
 * 自动调正 · 几何保真门的**纯函数与阈值**（D-203）
 *
 * ── 为什么单独成文件 ──────────────────────────────────────────────────────
 * 这两条判定是「自动调正会不会把整页拉变形」的唯一闸门，必须能被门禁**真跑**
 * （M153：现场转译本文件、直接喂事故数字），而不是只 grep 源码。
 * 零依赖单文件 ⇒ 门禁不依赖 dist 是否 build 过，也不需要 sharp。
 *
 * ── 事故档案（2026-12-02 生产 18:39）──────────────────────────────────────
 * UVDoc 已把整页展平（1266×1372，宽高比 0.923），残余行不平行度 0.88° 触发了
 * 「文本行 + 内容包络四角」这套**兜底**方法：它估出上边横跨 1043px、下边只有 630px
 * 的梯形（纵向仅覆盖画面的 71.0%），射影后输出 2495×1594 —— 宽高比 ×1.69、
 * 长边 ×1.82，用户看到的是文字被横向拉宽、行被斜切。
 *
 * ── 两条闸的定位 ──────────────────────────────────────────────────────────
 * 都是**必要条件**，不是精度指标：宁可放弃校正，也不能把一张好好的页面拉坏。
 * 「行更平行」不等于「图更正确」——一条射影变换可以同时做到前者、毁掉后者。
 */

/** 内容包络在**每个方向**上至少要覆盖画面的比例（D-203） */
export const COVER_MIN = 0.78
/** 射影前后宽高比的允许区间（相对值） */
export const ASPECT_MIN = 0.9
export const ASPECT_MAX = 1.11
/** 输出长边相对输入长边的放大上限 */
export const MAX_GROW = 1.25

/**
 * 覆盖率判据：内容包络必须在**两个方向**上都接近满幅。
 *
 * 适用前提是「纸面占满画面」（文本行透视校正本就是为无纸边场景写的兜底）。
 * 任一方向明显不到阈值，说明检测到的是版面内容（题块 / 段落）而不是页面 ——
 * 拿它当四角就是把内容区拉成整张画布。
 * ⛔ 不要用面积（coverX × coverY）代替：面积是乘积，一维塌缩能被另一维补齐。
 */
export function coverageVerdict(coverX: number, coverY: number): { ok: boolean; reason: string } {
  const px = Math.round(coverX * 1000) / 10
  const py = Math.round(coverY * 1000) / 10
  if (!(coverX >= COVER_MIN) || !(coverY >= COVER_MIN)) {
    return {
      ok: false,
      reason: `内容包络未满幅（纵向 ${py}%，横向 ${px}%，阈值 ${COVER_MIN * 100}%）`,
    }
  }
  return { ok: true, reason: '' }
}

/**
 * 形状判据：射影前后宽高比 / 尺寸不许突变。
 *
 * ① 宽高比偏差 ≤ ±10%：轻透视校正的形变典型 <3%；
 * ② 长边不放大超过 1.25×：keepFullCanvas 输出 ≈ 原图 / 包络占比，
 *    包络 ≥78% 时天然 ≤1.28×；超过说明四角把画面切碎后又被放大铺满。
 */
export function shapeVerdict(
  srcW: number,
  srcH: number,
  outW: number,
  outH: number,
): { ok: boolean; reason: string; aspectRatio: number; grow: number } {
  if (!(srcW > 0 && srcH > 0 && outW > 0 && outH > 0)) {
    return { ok: false, reason: '尺寸缺失，无法判定', aspectRatio: 0, grow: 0 }
  }
  const aspectRatio = outW / outH / (srcW / srcH)
  const grow = Math.max(outW, outH) / Math.max(srcW, srcH)
  if (aspectRatio < ASPECT_MIN || aspectRatio > ASPECT_MAX || grow > MAX_GROW) {
    return {
      ok: false,
      reason:
        `几何突变（${srcW}x${srcH} → ${outW}x${outH}，` +
        `宽高比 ×${aspectRatio.toFixed(2)}，长边 ×${grow.toFixed(2)}）`,
      aspectRatio,
      grow,
    }
  }
  return { ok: true, reason: '', aspectRatio, grow }
}
