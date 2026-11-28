import Taro from '@tarojs/taro'
import {
  bumpSymbolUsage, normalizeSymbolUsage, SYMBOL_USAGE_MAX,
  type SymbolUseRecord,
} from '@/utils/symbol-usage'

/**
 * 「我常用」符号频次的本地存储（P-063 P3 / D-171）
 *
 * 口径：
 *  - 只存本机 `Taro.setStorageSync`，不上传、不进数据库、不按账号同步——
 *    它是「这台设备上怎么打字顺手」，换设备按默认四页签重新学一遍即可。
 *  - 读写失败（配额/隐私限制）一律降级为空：符号栏必须永远能用，
 *    记忆只是加速，不能成为可用性前提。
 */

const KEY = 'gk_sym_use_v1'

export function readSymbolUsage(): SymbolUseRecord[] {
  try {
    return normalizeSymbolUsage(Taro.getStorageSync(KEY))
  } catch (e) {
    console.warn('[symbol-usage] 读取常用符号失败，按空处理', e)
    return []
  }
}

/** 记一次插入并返回最新列表（调用方直接拿去 setState，避免再读一遍 storage） */
export function recordSymbolUse(label: string, insert: string): SymbolUseRecord[] {
  const next = bumpSymbolUsage(readSymbolUsage(), label, insert, Date.now(), SYMBOL_USAGE_MAX)
  try {
    Taro.setStorageSync(KEY, next)
  } catch (e) {
    console.warn('[symbol-usage] 保存常用符号失败（不影响本次插入）', e)
  }
  return next
}
