// ============================================================
// 大字模式：纯本地显示偏好（D-115 / P-038，思傅 2026-11-20 拍板）
//
// 口径：出厂标准字号；用户开启后全站文字 ×1.15，方便年长家长看清。
// 只读写本机 Taro storage，**不写服务端、不进隐私收集项、不升政策版本**
// ——显示偏好不构成个人信息收集，用户无需重新同意隐私指引。
//
// 实现：字号走 Tailwind v4 的 CSS 变量（编译后 text-sm = var(--text-sm)），
// 页面根 View 挂 `.gk-large-text` 即就近覆盖变量，全站类名零侵入跟随。
// 见 src/app.css 的 `.gk-large-text` 定义。
// ============================================================
import { useState } from 'react'
import Taro, { useDidShow } from '@tarojs/taro'

const STORAGE_KEY = 'gk_font_scale'
export const LARGE_TEXT_CLASS = 'gk-large-text'

/** 是否大字模式（同步读，默认关） */
export function isLargeText(): boolean {
  try {
    return Taro.getStorageSync(STORAGE_KEY) === 'large'
  } catch {
    return false
  }
}

/** 切换并持久化；返回切换后的状态 */
export function setLargeText(enabled: boolean): boolean {
  try {
    Taro.setStorageSync(STORAGE_KEY, enabled ? 'large' : 'normal')
  } catch (e) {
    console.warn('[font-scale] 保存大字模式失败（仅本次生效）', e)
  }
  return enabled
}

/**
 * 页面根 className 片段：挂到页面最外层 View 上，让后代 text-* 类就近取放大变量。
 * 用 useDidShow 刷新——在「我的」里改完设置返回上一页时立即生效。
 *
 * 用法：
 *   const fontClass = useFontScaleClass()
 *   <View className={`bg-background ${fontClass}`}>…</View>
 */
export function useFontScaleClass(): string {
  const [large, setLarge] = useState<boolean>(() => isLargeText())
  useDidShow(() => setLarge(isLargeText()))
  return large ? LARGE_TEXT_CLASS : ''
}
