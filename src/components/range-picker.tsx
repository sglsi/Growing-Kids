import { View, Text, ScrollView } from '@tarojs/components'
import { startOfTodayIso } from '@/lib/datetime'

export type RangeValue = 'auto' | 'today' | 'day1' | 'day2' | 'day3' | 'week' | 'month' | 'all'

export interface RangeOption {
  value: RangeValue
  label: string
}

export const RANGE_OPTIONS: RangeOption[] = [
  { value: 'auto', label: '自动' },
  // D-143：新增「今天」自然日档，和滚动 24h 的「近 1 天」明确区分。
  // 复习本按「加入复习本时间」过滤，近 1 天常跨两个日期，旧标签会让人误判筛选失效。
  { value: 'today', label: '今天' },
  { value: 'day1', label: '近 24 小时' },
  { value: 'day2', label: '近 2 天' },
  { value: 'day3', label: '近 3 天' },
  { value: 'week', label: '近一周' },
  { value: 'month', label: '近一月' },
  { value: 'all', label: '全部' },
]

/**
 * 根据 RangeValue + 当前列表最新时间算出 since（ISO）。
 * - 'all' 或 'auto' 无最新数据 → undefined
 * - 'auto' + 最新时间 → 自适应选 1/3/7/30 天覆盖
 */
export function getSinceFromRange(
  v: RangeValue,
  latestTimestamp?: string | null,
): string | undefined {
  if (v === 'all') return undefined
  if (v === 'auto') {
    if (!latestTimestamp) return undefined
    const last = new Date(latestTimestamp)
    const ms = Date.now() - last.getTime()
    if (ms < 0) return new Date(Date.now() - 24 * 3600 * 1000).toISOString()
    const diffDays = Math.ceil(ms / (24 * 3600 * 1000))
    if (diffDays <= 1) return new Date(Date.now() - 24 * 3600 * 1000).toISOString()
    if (diffDays <= 3) return new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString()
    if (diffDays <= 7) return new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
    if (diffDays <= 30) return new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString()
    return undefined
  }
  // 「今天」= 设备本地自然日 00:00 起；不用 `new Date(YYYY-MM-DD)`，
  // 那种写法在 iOS JavaScriptCore 会按 UTC 解析，东八区会误算成前一天。
  if (v === 'today') return startOfTodayIso()
  const days =
    v === 'day1' ? 1
    : v === 'day2' ? 2
    : v === 'day3' ? 3
    : v === 'week' ? 7
    : 30
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString()
}

/**
 * 全部档位值（P-063 P3）：恢复「上次用的时间段」时用它做白名单校验，
 * 存量/脏值（例如以后删掉某一档）不会被原样恢复成无效筛选。
 */
export const RANGE_VALUES: readonly RangeValue[] = RANGE_OPTIONS.map((o) => o.value)

interface Props {
  value: RangeValue
  onChange: (v: RangeValue) => void
}

/**
 * 时间段筛选器（横向滚动 chip 行）。
 * 视觉沿用学科胶囊样式：未选用 bg-background + border-border，
 * 选用 bg-brand-soft + border-brand-line + 朱砂文字（R3，选中态用淡底不抢主操作）。
 */
export default function RangePicker({ value, onChange }: Props) {
  return (
    <ScrollView scrollX className="whitespace-nowrap" enhanced showScrollbar={false}>
      <View className="flex flex-row gap-2">
        {RANGE_OPTIONS.map((o) => {
          const active = o.value === value
          return (
            <View
              key={o.value}
              className={`flex flex-row items-center rounded-full border px-3 py-1 ${
                active ? 'bg-brand-soft border-brand-line' : 'bg-background border-border'
              }`}
              onClick={() => onChange(o.value)}
            >
              <Text
                className={`block text-xs whitespace-nowrap ${
                  active ? 'text-brand-text' : 'text-foreground'
                }`}
              >
                {o.label}
              </Text>
            </View>
          )
        })}
      </View>
    </ScrollView>
  )
}