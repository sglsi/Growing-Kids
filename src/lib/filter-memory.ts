import Taro from '@tarojs/taro'
import { pickRemembered, pickRememberedFlag } from '@/utils/filter-memory'

/**
 * 本地筛选记忆（P-063 P3 / D-171）
 *
 * 口径（写进 GK-SRS-03 手册）：
 *  - **只记「容器类」条件**：学科、时间段、含已掌握、年级口径。这类条件是「我一贯怎么看」。
 *  - **不记关键词与标签**：关键词是这一次的临时意图，留下来会变成「打开就搜不到东西」的谜团；
 *    标签池随当前列表变化，记住后可能整页空。
 *  - 只存本机（`Taro.setStorageSync`），不上传、不跨设备同步、不进数据库——属于设备偏好，
 *    换手机按默认重新筛一次即可，不涉及账号数据。
 *  - 恢复时必过可选集合（`pickRemembered`），脏值/失效值回落默认，绝不制造空列表。
 */

const PREFIX = 'gk_filter_v1:'

/** 全部 key 集中在此，避免各页手写字符串拼错（拼错只会「记不住」，很难发现） */
export const FILTER_KEYS = {
  /** 复习本列表：学科 id（'' = 全部） */
  reviewSubject: 'review.subject',
  /** 复习本列表：时间段档位 */
  reviewRange: 'review.range',
  /** 组卷（汇总生成）：学科 id */
  summarySubject: 'summary.subject',
  /** 组卷（汇总生成）：时间段档位 */
  summaryRange: 'summary.range',
  /** 组卷（汇总生成）：是否包含家长手标「已掌握」 */
  summaryMastered: 'summary.includeMastered',
  /** 资料库：「显示全部年级」开关 */
  libraryAllGrades: 'lib.allGrades',
} as const

/** 读取字符串型记忆；storage 异常（配额/隐私限制）按默认值处理，不阻断页面 */
export function recallFilter<T extends string>(
  key: string,
  fallback: T,
  allowed?: readonly T[],
): T {
  try {
    return pickRemembered(Taro.getStorageSync(PREFIX + key), fallback, allowed)
  } catch (e) {
    console.warn('[filter-memory] 读取上次筛选失败，按默认值', key, e)
    return fallback
  }
}

/** 读取开关型记忆 */
export function recallFlag(key: string, fallback: boolean): boolean {
  try {
    return pickRememberedFlag(Taro.getStorageSync(PREFIX + key), fallback)
  } catch (e) {
    console.warn('[filter-memory] 读取上次开关失败，按默认值', key, e)
    return fallback
  }
}

/** 写入记忆（best-effort：失败不影响本次筛选，只是下次不记得） */
export function rememberFilter(key: string, value: string | boolean): void {
  try {
    Taro.setStorageSync(PREFIX + key, value)
  } catch (e) {
    console.warn('[filter-memory] 保存筛选失败（不影响本次使用）', key, e)
  }
}
