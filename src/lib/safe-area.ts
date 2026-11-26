/**
 * 安全区（D-144）—— 思傅 2026-11-23 报障：
 * 「iOS 里识别文字弹窗的『全选』在屏幕最左下角，苹果圆角只显示半个字；
 *   右下角的已选题目也是，这些按钮和提示不要太靠屏幕边缘」。
 *
 * 根因不是配色/字号，而是**贴底贴角的固定元素没有让开系统安全区**：
 * iPhone 有 34px 的 Home Indicator 区 + 屏幕四角的圆角裁切，
 * 把操作条压在 `bottom: 0` 上，左下角那颗按钮就会被圆角切掉半个字。
 * 安卓多数机型没有 home indicator（safeArea.bottom === windowHeight），
 * 所以同一份布局在安卓上看不出问题——这正是「iOS 才有」的来源。
 *
 * 因此这里只做一件事：算出「设备安全区」，让调用方把它加进内边距。
 *   - 安卓/无安全区信息 ⇒ 全部返回 0 ⇒ 布局与改动前**逐像素一致**（不影响安卓）；
 *   - iOS 竖屏 ⇒ bottom ≈ 34；横屏/刘海屏 ⇒ left/right 可能 > 0。
 *
 * ⚠️ 不要在组件里各自调 `getSystemInfoSync()`：本项目已有性能教训
 *    （image-editor 里 touchstart 里反复取系统信息被专门缓存过）。
 *    这里读一次就缓存，页面切换不会变（同一台设备的安全区是常量）。
 */

import { rawWindowInfo, type WindowInfoLike } from '@/lib/device-info'

export interface SafeAreaInsets {
  top: number
  bottom: number
  left: number
  right: number
}

const ZERO: SafeAreaInsets = { top: 0, bottom: 0, left: 0, right: 0 }

/**
 * 单边上限 60px：足够覆盖 iPhone 的 34px home indicator 与刘海横屏的 44px，
 * 同时挡住某些机型/基础库给出的离谱数值（曾见过把整屏高度当 inset 的）。
 */
const MAX_INSET = 60
const clamp = (n: number) => Math.min(MAX_INSET, Math.max(0, Math.round(n)))

let cache: SafeAreaInsets | null = null

/** 当前设备安全区（px）。无信息/异常一律返回 0 —— 宁可少留白，不许把内容挤出屏幕。 */
export function getSafeAreaInsets(): SafeAreaInsets {
  if (cache) return cache
  try {
    // D-146：统一走 device-info（getSystemInfoSync 每调用一次打一条弃用黄警）
    const info: WindowInfoLike | undefined = rawWindowInfo()
    const sa = info?.safeArea
    if (!sa) {
      cache = ZERO
      return cache
    }
    const h = info.windowHeight || 0
    const w = info.windowWidth || 0
    // safeArea.bottom 是「安全区底边到屏幕上边的距离」，不是 inset 本身；
    // 真正的底部留白 = 窗口高 - 安全区底边。安卓两者相等 ⇒ 0。
    cache = {
      top: clamp(sa.top || 0),
      bottom: clamp(h - (typeof sa.bottom === 'number' ? sa.bottom : h)),
      left: clamp(sa.left || 0),
      right: clamp(w - (typeof sa.right === 'number' ? sa.right : w)),
    }
  } catch (e) {
    console.warn('[safe-area] 读取安全区失败（按 0 处理）', e)
    cache = ZERO
  }
  return cache
}

/** 贴底固定条的底部内边距：原有 12px 视觉留白 + 安全区。安卓上仍是 12px。 */
export function bottomBarPadding(base = 12): number {
  return base + getSafeAreaInsets().bottom
}

/** 测试/多端调试用：清缓存（真机不需要调用） */
export function resetSafeAreaCache(): void {
  cache = null
}
