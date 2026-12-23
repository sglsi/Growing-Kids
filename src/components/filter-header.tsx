import { useState } from 'react'
import { View, Text, ScrollView } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/feedback/empty-state'
import { FramedInput } from '@/components/ui/framed-input'
import { getSubjectColor } from '@/types'
import type { Subject } from '@/types'
import type { HelpTopic } from '@/constants/help-content'

interface Props {
  subjects: Subject[]
  activeSubject: string
  onSubjectChange: (id: string) => void
  keyword: string
  onKeywordChange: (kw: string) => void
  /** 回车/点搜索图标时触发（用于真正发起查询） */
  onSearch?: () => void
  /**
   * 点「清空」时触发。
   *
   * ⚠️ 为什么需要单独一个回调（2026-10-29 分模块测试发现并修复，缺陷 P1-C）：
   * 若复用 `onSearch()`，调用方拿到的是**同一 tick 内的旧 keyword 闭包值**——
   * 先 `onKeywordChange('')` 再 `onSearch()`，而 `onSearch={() => resetAndLoad({ keyword })}`
   * 里的 `keyword` 还是旧值，resetAndLoad 内部又把它写回 state ⇒ 输入框清不掉、
   * 列表按旧关键词重查。资料库页就是显式传空串才是对的（`library/index.tsx`）。
   */
  onClear?: () => void
  /** 顶部左侧计数文案，如「共 32 条」 */
  countText?: string
  /** 右上角操作区（批量选择 / 已选 n / 取消） */
  right?: React.ReactNode
  placeholder?: string
  /** 附加筛选行（如标签），渲染在搜索框下方 */
  children?: React.ReactNode
}

/**
 * 复习本 / 最近题目的共用筛选头部：
 * 学科 pill 横向滚动 + 关键词搜索 + 自定义操作区
 */
export default function FilterHeader({
  subjects, activeSubject, onSubjectChange, keyword, onKeywordChange, onSearch, onClear,
  countText, right, placeholder = '搜索题目 / 答案关键词', children,
}: Props) {
  return (
    <>
      <ScrollView scrollX className="whitespace-nowrap pt-3" enhanced showScrollbar={false}>
        <View className="flex flex-row px-4 gap-2">
          <SubjectPill active={activeSubject === ''} label="全部" onClick={() => onSubjectChange('')} />
          {subjects.map((s) => (
            <SubjectPill
              key={s.id}
              active={activeSubject === s.id}
              label={s.name}
              color={getSubjectColor(s.color).dot}
              onClick={() => onSubjectChange(s.id)}
            />
          ))}
        </View>
      </ScrollView>

      <View className="px-4 pt-2">
        <View className="flex flex-row items-center gap-2 rounded-xl bg-muted px-3 h-9">
          <View className="block text-xs text-muted-foreground" onClick={() => onSearch?.()}>🔍</View>
          {/* D-308：搜索输入改走共享 FramedInput；D-315：外观差异改由壳的参数表达（透明底/无边框/无内边距），
              style 只留在最外层容器上管布局——外层胶囊已是 bg-muted px-3 h-9 */}
          <FramedInput
            fontSize={14}
            height={34}
            radius={0}
            borderColor="transparent"
            backgroundColor="transparent"
            paddingX={0}
            value={keyword}
            placeholder={placeholder}
            placeholderClass="text-muted-foreground"
            confirmType="search"
            onInput={(e: any) => onKeywordChange(e.detail.value)}
            onConfirm={() => onSearch?.()}
            style={{ flex: '1 1 0%', minWidth: 0 }}
          />
          {keyword ? (
            <View
              className="block text-xs text-muted-foreground"
              onClick={() => {
                if (onClear) { onClear(); return }
                onKeywordChange('')
                onSearch?.()
              }}
            >
              清空
            </View>
          ) : null}
        </View>
      </View>

      {children ? <View className="px-4 pt-2">{children}</View> : null}

      <View className="flex flex-row items-center justify-between px-4 pt-2 pb-3">
        <Text className="block text-sm text-muted-foreground">{countText || ''}</Text>
        {right}
      </View>
    </>
  )
}

export function SubjectPill({ active, label, color, onClick }: { active: boolean; label: string; color?: string; onClick: () => void }) {
  return (
    <View
      className={`flex flex-row items-center gap-2 flex-shrink-0 rounded-full px-4 py-2 border ${
        active ? 'bg-brand-soft border-brand-line' : 'bg-background border-border'
      }`}
      onClick={onClick}
    >
      {color && !active && <View className={`w-2 h-2 flex-shrink-0 rounded-full ${color}`} />}
      <Text className={`block text-sm whitespace-nowrap ${active ? 'text-brand-text' : 'text-foreground'}`}>{label}</Text>
    </View>
  )
}

/** 标签筛选行 */
export function TagFilterBar({ tags, active, onChange }: { tags: string[]; active: string; onChange: (t: string) => void }) {
  if (!tags.length) return null
  return (
    <ScrollView scrollX className="whitespace-nowrap" enhanced showScrollbar={false}>
      <View className="flex flex-row gap-2">
        <View
          className={`rounded-full border px-3 py-1 ${active === '' ? 'bg-brand-soft border-brand-line' : 'bg-background border-border'}`}
          onClick={() => onChange('')}
        >
          <Text className={`block text-xs ${active === '' ? 'text-brand-text' : 'text-muted-foreground'}`}>全部标签</Text>
        </View>
        {tags.map((t) => (
          <View
            key={t}
            className={`rounded-full border px-3 py-1 ${active === t ? 'bg-brand-soft border-brand-line' : 'bg-background border-border'}`}
            onClick={() => onChange(t)}
          >
            <Text className={`block text-xs ${active === t ? 'text-brand-text' : 'text-muted-foreground'}`}>#{t}</Text>
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

/** 空状态卡 —— 统一走 P1 反馈组件 EmptyState（P-039），6 个调用方 props 不变 */
export function EmptyCard({ title, hint, actionLabel, onAction, helpLabel, helpTopic }: { title: string; hint?: string; actionLabel?: string; onAction?: () => void; helpLabel?: string; helpTopic?: HelpTopic }) {
  return (
    <Card className="rounded-2xl border-border mt-6">
      <EmptyState title={title} hint={hint} actionLabel={actionLabel} onAction={onAction} helpLabel={helpLabel} helpTopic={helpTopic} />
    </Card>
  )
}

/** 底部操作条 */
export function BottomActionBar({ children }: { children?: React.ReactNode }) {
  return (
    <View style={{
      position: 'fixed', bottom: 50, left: 0, right: 0,
      display: 'flex', flexDirection: 'row', gap: '12px',
      padding: '12px 16px', backgroundColor: '#fff', borderTop: '1px solid #ece8e0', zIndex: 100,
    }}
    >
      {children}
    </View>
  )
}

/**
 * 底部操作按钮（合成PDF/WORD / 删除 / 移出复习本）。
 * 配色遵循视觉美学设计方案 3.1.3 的收敛规则：
 *   primary=页面主操作 → 朱砂（R1）；danger=删除 → destructive（R5）；其余 → 中性米底（R2）。
 * `compact`：标签较长（如「合成PDF/WORD」）时收窄字号与间距，避免在三等分栏里折行。
 */
export function ActionBtn({ icon, label, danger, primary, disabled, onClick, compact }: {
  icon: React.ReactNode; label: string; danger?: boolean; primary?: boolean; disabled?: boolean; onClick: () => void
  compact?: boolean
}) {
  const bg = danger ? 'bg-destructive' : primary ? 'bg-brand' : 'bg-muted'
  const fg = danger ? 'text-destructive-foreground' : primary ? 'text-brand-foreground' : 'text-foreground'
  return (
    <View
      className={`flex flex-row items-center justify-center h-11 rounded-xl px-1 ${compact ? 'gap-1' : 'gap-2'} ${disabled ? 'opacity-50' : ''} ${bg} ${fg}`}
      onClick={() => { if (!disabled) onClick() }}
    >
      {icon}
      <Text className={`block ${compact ? 'text-xs' : 'text-sm'} ${fg}`}>{label}</Text>
    </View>
  )
}

/** 图片预览（缩放 + 调起原生预览） */
export function ImagePreviewOverlay({ url, title, onClose }: { url: string; title?: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1)
  const change = (d: number) => setZoom((z) => Math.min(4, Math.max(0.5, Math.round((z + d) * 100) / 100)))
  return (
    <View className="fixed inset-0 z-50 flex flex-col bg-background" onClick={onClose}>
      <View className="flex flex-col h-full" onClick={(e) => e.stopPropagation()}>
        <View className="flex flex-row items-center justify-between px-4 py-3 border-b border-border">
          <Text className="block text-sm font-semibold text-foreground flex-1 pr-2 truncate">{title || '图片'}</Text>
          <View className="block text-sm text-muted-foreground rounded-lg border border-border px-3 py-2 min-h-11" onClick={onClose}>关闭</View>
        </View>
        <View className="flex flex-row items-center justify-center gap-5 px-4 py-2 border-b border-border">
          <View className="w-8 h-8 rounded-full border border-border flex items-center justify-center" onClick={() => change(-0.25)}>
            <Text className="block text-lg leading-none">−</Text>
          </View>
          <View className="block text-sm w-16 text-center" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</View>
          <View className="w-8 h-8 rounded-full border border-border flex items-center justify-center" onClick={() => change(0.25)}>
            <Text className="block text-lg leading-none">+</Text>
          </View>
        </View>
        <ScrollView scrollY scrollX className="flex-1" enhanced>
          <View className="flex items-center justify-center" style={{ minHeight: '70vh' }}>
            <img
              src={url}
              style={{ width: `${zoom * 100}%`, transition: 'width .15s' }}
              onClick={() => Taro.previewImage({ current: url, urls: [url] })}
            />
          </View>
        </ScrollView>
      </View>
    </View>
  )
}
