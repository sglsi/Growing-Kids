/**
 * 文本框外壳的「编辑期高度地板」—— 纯计算，零依赖（门禁 M160 B 组跑真值表）。
 *
 * ## 它是什么
 * D-207 为了治「删一个换行，下面整片内容往上跳」，在聚焦时把 `autoHeight` 框的高度
 * 记下来当 `min-height`，编辑期间只增不减。**机制本身是对的**，问题在写在哪：
 * 老实现把这份 `minHeight` 同时写给了**内层原生 `textarea`**（`innerStyle`）。
 *
 * ## 为什么必须只写外壳（D-210，iOS）
 * 思傅 2026-12-03 报：iOS 上点文本框中任意位置，**光标都跑到文本框顶部**；
 * 插数学符号后**偶尔光标跳到结尾**。两条都指向「原生节点在聚焦后又被改了一次样式」：
 *
 * - `handleFocus` 一定会 `setLockMin(seenHRef.current)` ⇒ 组件重渲染 ⇒
 *   `innerStyle.minHeight` 变化 ⇒ **setData 到原生 textarea**；
 * - iOS 的 textarea 是原生控件（UITextView），重新布局时选区会被重置 ——
 *   平台把它落在**开头**（iOS 18 的现症）或**末尾**（安卓的历史现症）；
 * - 安卓侧因为同样的写入被 Taro 的补丁/时序盖过去了，所以只有 iOS 稳定复现。
 *
 * ⇒ 铁律：**聚焦之后一个字节都不许再写给原生节点**。地板只压外壳（WebView 层的 View），
 *   外壳高度不再变 ⇒ 页面不跳（D-207 的目的），而原生 textarea 的属性一个都不变
 *   ⇒ 光标留在用户点的地方。
 *
 * ## 口径
 * - `lockMin == null`（未聚焦/已失焦）⇒ 原样返回调用方的 style，逐像素同改动前；
 * - 有地板 ⇒ `minHeight = max(调用方 minHeight, lockMin)`，**只抬不降**；
 * - `minHeight` 允许数字或 `'160px'` 字符串（老调用方两种都写过）；
 * - 🔴 任何分支都**不得**产生 `height`（D-209：固定高度在小程序里没有正确解）。
 */

export interface BoxStyle {
  minHeight?: number | string
  height?: number | string
}

/** 只读地取 `minHeight` 的像素值（不关心调用方对象的具体形状） */
function minHeightOf(style: unknown): number {
  if (!style || typeof style !== 'object') return 0
  return pxOf((style as BoxStyle).minHeight)
}

/** `'160px'` / `160` / `'160'` → 160；拿不到就给 0（当作没有） */
export function pxOf(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v) : 0
  if (typeof v === 'string') {
    const n = parseFloat(v)
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
  }
  return 0
}

/**
 * 把编辑期高度地板并进样式。
 *
 * @param style   基础样式（**不会被修改**，可以是任意对象，只要可能有 `minHeight`）
 * @param lockMin 地板高度（px）；`null` = 没有地板
 * @returns 新的样式对象；没有地板时原样返回同一个对象（不制造无意义的 diff）
 */
export function applyHeightFloor<T extends object>(style: T | undefined, lockMin: number | null): T {
  const hasFloor = lockMin != null && Number.isFinite(lockMin) && Math.round(lockMin) > 0
  // 没有基础样式：没有地板就原样返回 undefined（不无中生有一个空对象）
  if (!style) return hasFloor ? ({ minHeight: Math.round(lockMin as number) } as T) : (undefined as unknown as T)
  if (!hasFloor) return style
  const floor = Math.max(minHeightOf(style), Math.round(lockMin as number))
  if (floor <= 0) return style
  return { ...style, minHeight: floor } as T
}
