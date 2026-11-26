/**
 * 异步状态边界（P-039 / P1 状态反馈三件套）
 *
 * 把 loading / empty / error / content 收进一个组件，规定优先级：
 *   error > loading > empty > content
 * 杜绝「加载中」与「暂无」同时闪现，也杜绝 D-111 那种「失败也显示暂无」——
 * 失败必须显式错误态 + 重试，不能让用户以为数据丢了。
 *
 * 用法（声明式，业务页把四种状态传给本组件即可）：
 *   <AsyncBoundary
 *     loading={loading}
 *     errorMsg={errorMsg}
 *     onRetry={() => void load()}
 *     empty={list.length === 0}
 *     emptyTitle="还没有记忆"
 *     emptyHint="..."
 *     emptyActionLabel="记录第一段"
 *     onEmptyAction={onCreate}
 *   >
 *     {content}
 *   </AsyncBoundary>
 *
 * 参考范式：src/pages/memory/index.tsx 的 loading→errorMsg→empty→content 分支（已符合本优先级）。
 */
import type { ReactNode } from 'react'
import { EmptyState } from './empty-state'

export type AsyncBoundaryProps = {
  loading?: boolean
  /** 非空即错误态；优先级最高 */
  errorMsg?: string | null
  onRetry?: () => void
  /** 空态判定（loading/error 时不生效） */
  empty?: boolean
  emptyTitle?: string
  emptyHint?: string
  emptyIcon?: ReactNode
  emptyActionLabel?: string
  onEmptyAction?: () => void
  /** 骨架屏节点（loading 时渲染，传 SkeletonList 即可） */
  skeleton?: ReactNode
  children?: ReactNode
}

export function AsyncBoundary({
  loading, errorMsg, onRetry, empty, emptyTitle, emptyHint, emptyIcon,
  emptyActionLabel, onEmptyAction, skeleton, children,
}: AsyncBoundaryProps) {
  // 1. 错误态优先：失败绝不能伪装成「暂无」
  if (errorMsg) {
    return (
      <EmptyState
        error
        title={`加载失败：${errorMsg}`}
        hint="你的数据还在，重试一次即可"
        actionLabel={onRetry ? '重试' : undefined}
        onAction={onRetry}
      />
    )
  }
  // 2. 加载态：只渲染骨架，不与空态/内容同屏
  if (loading) return <>{skeleton}</>
  // 3. 空态：区分真空/被筛空由调用方通过文案表达（见 EmptyState 注释）
  if (empty) {
    return (
      <EmptyState
        title={emptyTitle || '暂无内容'}
        hint={emptyHint}
        icon={emptyIcon}
        actionLabel={emptyActionLabel}
        onAction={onEmptyAction}
      />
    )
  }
  // 4. 正常内容
  return <>{children}</>
}
