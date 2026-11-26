// ============================================================
// 系统信息（D-146）——思傅 2026-11-23：「调试里出现大量黄色提示」
//
// 根因之一：`wx.getSystemInfoSync` 已被微信标记弃用，**每调用一次就打一条黄色警告**
// `wx.getSystemInfoSync is deprecated...`。本项目有 8 处直接调它（有的在滚动、
// 有的在每次弹层打开时），一屏下来就是十几条，把真正的错误淹掉了。
//
// 这里收口成两个函数，内部改用微信推荐的分片 API：
//   · 窗口尺寸 → `wx.getWindowInfo()`（Taro.getWindowInfo）
//   · 平台     → `wx.getDeviceInfo()`（Taro.getDeviceInfo）
// 只有基础库过旧、分片 API 不存在时才回退到 `getSystemInfoSync`（那时它还不算弃用）。
//
// ⚠️ 读一次就缓存：窗口尺寸在同一设备/同一竖屏下是常量（横竖屏切换会触发
//    页面重新 onShow，届时按需清缓存即可）。这与 D-144 安全区的口径一致。
// ============================================================

import Taro from '@tarojs/taro'

export interface WindowSize {
  width: number
  height: number
}

export interface WindowInfoLike {
  windowWidth?: number
  windowHeight?: number
  safeArea?: { top?: number; bottom?: number; left?: number; right?: number }
}

type AnyTaro = {
  getWindowInfo?: () => WindowInfoLike
  getDeviceInfo?: () => { platform?: string }
  getSystemInfoSync?: () => { windowWidth?: number; windowHeight?: number; platform?: string }
}

const t = Taro as unknown as AnyTaro

let sizeCache: WindowSize | null = null

/** 窗口尺寸（px）。取不到时给 375×667 兜底，绝不抛错。 */
export function getWindowSize(): WindowSize {
  if (sizeCache) return sizeCache
  try {
    const info = rawWindowInfo()
    const w = Number(info?.windowWidth) || 0
    const h = Number(info?.windowHeight) || 0
    sizeCache = w > 0 && h > 0 ? { width: w, height: h } : { width: 375, height: 667 }
  } catch {
    sizeCache = { width: 375, height: 667 }
  }
  return sizeCache
}

/** 原始窗口信息（含 safeArea）：给 safe-area 这类需要完整字段的模块用，同样优先新 API */
export function rawWindowInfo(): WindowInfoLike | undefined {
  try {
    return typeof t.getWindowInfo === 'function' ? t.getWindowInfo() : t.getSystemInfoSync?.()
  } catch {
    return undefined
  }
}

/** 平台：ios / android / devtools / windows / mac ... */
export function getPlatform(): string {
  try {
    const info = typeof t.getDeviceInfo === 'function' ? t.getDeviceInfo() : t.getSystemInfoSync?.()
    return String(info?.platform || 'unknown')
  } catch {
    return 'unknown'
  }
}

/** 横竖屏切换后由页面调用（尺寸是常量缓存，切换才需要清） */
export function resetWindowSizeCache(): void {
  sizeCache = null
}
