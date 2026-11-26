/**
 * 骨架屏预设（P-039 / P1 状态反馈三件套）
 *
 * 与 ui/skeleton.tsx 的裸 Skeleton 并存：6 个高频页已在用 <Skeleton className="h-xx" />
 * 手写整页骨架，本文件不破坏它们；新增的 SkeletonList/SkeletonCard 是可选预设，
 * 把「card / list / stat」三种形态收口，避免每页各写一套高度。
 *
 * 遵循方案：shimmer 用 bg-muted 静态块（animate-pulse），不加 CSS 位移动画——
 * 小程序里动画成本高，且纸感设计强调「安静」，不要闪烁跑马灯。
 */
import { View } from '@tarojs/components'
import { Skeleton } from './skeleton'

/** 列表型骨架：n 行卡片，行高由 variant 决定 */
export function SkeletonList({ rows = 3, variant = 'list' }: { rows?: number; variant?: 'list' | 'card' }) {
  const h = variant === 'card' ? 'h-32' : 'h-20'
  return (
    <View className="flex flex-col gap-3 px-4 pt-2">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className={`${h} w-full rounded-2xl`} />
      ))}
    </View>
  )
}

/** 统计型骨架：并排 n 个小块（首页 StatCard 用） */
export function SkeletonStat({ count = 3 }: { count?: number }) {
  return (
    <View className="flex flex-row gap-3 px-4 pt-2">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} className="h-16 flex-1 rounded-2xl" />
      ))}
    </View>
  )
}
