/**
 * 空状态统一组件（P-039 / P1 状态反馈三件套）
 *
 * 目标：把各页各写各的「暂无内容 / 暂无分类数据 / 还没有图片 …」收敛为一套，
 * 并强制区分「真空」与「被筛空」——被筛空必须提示清除筛选，不能说「还没有 XX」
 * （否则用户以为数据丢了；这正是 D-111 汇总导出开关困惑的同源问题）。
 *
 * 设计遵循《视觉美学设计方案》3.2 字阶：
 *   - 标题 D2 = text-base(16px) font-semibold
 *   - 说明 D3 = text-sm(14px) 弱化色
 *   - 动作 D4 = 按钮，图标 + 文案共现（R5 色觉规则）
 * 图标用 lucide-react-taro 线性图标 + 墨色（INK_FAINT），不用品牌绿染图标（R1/One Voice）。
 */
import { View, Text } from '@tarojs/components'
import type { ReactNode } from 'react'
import { INK_FAINT } from '@/lib/theme'
import { InlineHelpLink } from '@/components/help-entry'
import type { HelpTopic } from '@/constants/help-content'

export type EmptyStateProps = {
  /** 主标题：真空用「还没有 XX」，被筛空用「当前筛选下没有」 */
  title: string
  /** 副说明：被筛空时建议写「点此清除筛选」，不要暗示数据丢失 */
  hint?: string
  /** 线性图标节点（lucide-react-taro），建议 <Inbox size={40} color={INK_FAINT} /> */
  icon?: ReactNode
  /** 动作文案（可选）；与 onAction 同时给才渲染 */
  actionLabel?: string
  onAction?: () => void
  /** 错误态：给定时标题按错误处理（可带「重试」动作），用于替代「失败也显示暂无」 */
  error?: boolean
  /** 内联帮助文字链（D-276 / GK-SRS-25 §7.3）：空态旁边直接给对应任务的帮助入口 */
  helpLabel?: string
  helpTopic?: HelpTopic
}

export function EmptyState({ title, hint, icon, actionLabel, onAction, error, helpLabel, helpTopic }: EmptyStateProps) {
  return (
    <View className="flex flex-col items-center justify-center py-10 px-6">
      {icon ? <View className="mb-3">{icon}</View> : null}
      <Text className={`block text-base font-semibold text-center ${error ? 'text-destructive' : 'text-foreground'}`}>
        {title}
      </Text>
      {hint ? <Text className="block text-sm text-muted-foreground text-center mt-2 leading-relaxed">{hint}</Text> : null}
      {actionLabel && onAction ? (
        <View
          className="flex flex-row items-center justify-center rounded-lg bg-brand px-4 py-2 mt-4 min-h-11"
          onClick={onAction}
        >
          <Text className="block text-sm text-brand-foreground">{actionLabel}</Text>
        </View>
      ) : null}
      {helpLabel && helpTopic ? (
        <InlineHelpLink topic={helpTopic} label={helpLabel} className="mt-2" />
      ) : null}
    </View>
  )
}

/** 空插图默认图标色（导出避免各页再引 theme 常量） */
export { INK_FAINT as EmptyIconColor }
