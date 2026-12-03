/**
 * 「聚焦输入框该滚多少」的**纯计算**（零依赖，不碰任何小程序 API）。
 *
 * ## 为什么单独成一个文件
 * 这条公式的输入里有「键盘高度」，而微信开发者工具**不弹软键盘**（`windowHeight` 不变），
 * 实现在 hook 里就只能靠肉眼看代码，改错了没人拦。抽成纯函数后门禁可以跑真值表
 * （M158 B 组），把「只滚刚好、别滚过头」这件事钉死。
 *
 * ## 它修的是什么 BUG（思傅 2026-12-03）
 * 点一下题干中间某个字，屏幕跳到别处，得自己上下滑回来找光标。
 *
 * 旧实现只回答「让容器**底边**浮到键盘上沿之上要滚多少」：
 * `overflow = rect.bottom − (windowHeight − 键盘高) + 16`。
 * 这对「整个框塞得进可见区」的短输入框成立；但题干/答案是 `autoHeight` 长文本，
 * 框高随内容增长（实测 1028 字的题干框已 448px，超长题干可达几千 px），
 * 于是溢出量也跟着变成几百上千 px —— 用户点的那一行早被滚出屏幕。
 *
 * 新口径：给定光标在文本中的相对位置，只保证**那一行**露出，多一 px 都不滚。
 */

/** 容器底边与键盘上沿之间的空隙（px）—— 短输入框用 */
export const REVEAL_GAP = 16

/**
 * 按光标位置滚动时留的空隙（px）。
 *
 * 比 `REVEAL_GAP` 大得多：`caretRatio` 是「光标位置 / 文本长度」的**比例估算**
 * （原生 textarea 不暴露行坐标），等宽折行时比例≈行位置，但公式行、短行混排会有
 * 几行误差。多留两行余量，保证「滚完一定看得见光标」。
 */
export const REVEAL_CARET_GAP = 44

export interface RevealScrollInput {
  /** 容器在视口里的上沿（`boundingClientRect().top`） */
  top: number
  /** 容器在视口里的下沿 */
  bottom: number
  /** 容器高度 */
  height: number
  /** 可用视口高（`getWindowInfo().windowHeight`） */
  windowHeight: number
  /** 当前键盘高度（0 = 未弹起） */
  keyboardHeight: number
  /** 光标在容器文本中的相对位置（0~1）；不给则按容器底边算 */
  caretRatio?: number
}

/**
 * 算出「聚焦时要往 `scrollTop` 加多少」。
 *
 * 返回值语义：
 * - `> 0`：向下滚这么多；
 * - `0`：**目标行已经可见，不要动** —— 这是本函数存在的理由：用户能点到某一行，
 *   说明那一行本来就在视口里，此刻任何滚动都是破坏。
 */
export function computeRevealScroll(input: RevealScrollInput): number {
  const { top, bottom, height, windowHeight, keyboardHeight } = input
  if (!Number.isFinite(windowHeight) || windowHeight <= 0) return 0
  const visibleBottom = windowHeight - Math.max(0, keyboardHeight || 0)
  if (!(visibleBottom > 0)) return 0
  const ratio = input.caretRatio
  const hasRatio = typeof ratio === 'number' && Number.isFinite(ratio)
  const gap = hasRatio ? REVEAL_CARET_GAP : REVEAL_GAP
  const h = Number.isFinite(height) && height > 0 ? height : 0
  const targetY = hasRatio && h > 0 ? top + Math.min(1, Math.max(0, ratio as number)) * h : bottom
  let overflow = targetY - (visibleBottom - gap)
  if (!Number.isFinite(overflow) || overflow <= 0) return 0
  // 滚动量不超过容器自身高度：再大也只为一个目的（让框里那条线露出来）
  if (h > 0) overflow = Math.min(overflow, h)
  return Math.round(overflow)
}
