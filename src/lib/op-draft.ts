/**
 * 操作草稿（本地续接）—— 思傅 2026-11-21 14:24 报障：
 * 「左滑移动裁剪框被系统判成返回、退出小程序，再进来之前操作全要重来一遍」。
 *
 * 这个模块只解决一件事：**回来还在**。
 *   页面把「已经付出成本、重做代价高」的中间态（已裁好/已识别的题目清单、来源页、
 *   选择的文档）快照到本地，下次进页面先铺快照，再让用户自己决定继续还是丢弃。
 *
 * 边界（不许越线）：
 *   - **不写库、不改任何入库口径**：草稿只在 Storage 里躺着，点「存入收件箱」才真的落库；
 *   - **不做冲突合并**：草稿只在本机、只服务"上次没做完"这一种场景，不回写服务端；
 *   - **失败一律静默**：Storage 满了/超限了不能打断用户手上的操作（返回 false 即可），
 *     宁可丢草稿也不能抛错崩页。
 *
 * 为什么平台侧不能更"根治"（写在这里免得反复查）：
 *   1. 小程序页面配置 `disableSwipeBack` 自微信 **7.0.5（2019-05）起不再生效**，
 *      官方公告原文：「页面配置中的 disableSwipeBack 属性将不再生效」；
 *      该属性目前只在**多端应用**里还有效。
 *   2. `wx.enableAlertBeforeUnload`（返回前询问）**仅 Android 生效**，且是系统样式不可定制；
 *      iOS 侧滑直接返回、没有任何拦截回调。
 *   ⇒ iOS 上没有任何办法"禁止"边缘返回手势，能做的只有：不丢数据（本模块）
 *      \+ 让可拖拽控件别贴在屏幕左边缘（见 image-editor 的边缘安全带）。
 */

import Taro from '@tarojs/taro'

const PREFIX = 'gk:draft:'
/** 默认 7 天。再久多半是上一轮已经忘掉的活，恢复出来反而像"旧数据诈尸" */
const DEFAULT_MAX_AGE_MS = 7 * 24 * 3600 * 1000

export interface DraftStamp {
  /** 结构版本：字段一变就 bump，旧草稿自动作废（避免半新半旧的数据把页面打崩） */
  v: number
  /** 写入时间戳（ms），用于"3 分钟前"这类文案与过期判断 */
  at: number
}

/**
 * 写草稿。**永远不抛**：Storage 写失败只返回 false，调用方不必 try/catch。
 * 已经是同一份内容时跳过写入（页面高频 setState 时不重复序列化）。
 */
export function saveDraft<T>(key: string, v: number, data: T): boolean {
  try {
    const raw = JSON.stringify(data)
    if (raw.length > 800 * 1024) return false // 单 key 上限 1MB，留余量
    const full = PREFIX + key
    if (Taro.getStorageSync(full + ':raw') === raw) return true
    Taro.setStorageSync(full, { v, at: Date.now(), data })
    Taro.setStorageSync(full + ':raw', raw)
    return true
  } catch (e) {
    console.warn('[op-draft] 写草稿失败（已忽略）', e)
    return false
  }
}

/** 读草稿。版本不符 / 过期 / 解析失败一律当作没有。 */
export function loadDraft<T>(key: string, v: number, maxAgeMs = DEFAULT_MAX_AGE_MS): { data: T; at: number } | null {
  try {
    const box = Taro.getStorageSync(PREFIX + key) as (DraftStamp & { data: T }) | ''
    if (!box || typeof box !== 'object') return null
    if (box.v !== v) return null
    if (!box.at || Date.now() - box.at > maxAgeMs) return null
    return { data: box.data, at: box.at }
  } catch (e) {
    console.warn('[op-draft] 读草稿失败（当作没有）', e)
    return null
  }
}

export function clearDraft(key: string): void {
  try {
    Taro.removeStorageSync(PREFIX + key)
    Taro.removeStorageSync(PREFIX + key + ':raw')
  } catch (e) {
    console.warn('[op-draft] 清草稿失败（已忽略）', e)
  }
}

/** 「3 分钟前 / 2 小时前 / 昨天」——只用于提示条，不必精确 */
export function draftAgeText(at: number): string {
  const d = Math.max(0, Date.now() - at)
  const min = Math.floor(d / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} 小时前`
  const day = Math.floor(h / 24)
  return day === 1 ? '昨天' : `${day} 天前`
}
