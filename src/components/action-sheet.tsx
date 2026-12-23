import * as React from 'react'
import { View, Text } from '@tarojs/components'
import { Button } from '@/components/ui/button'
import BottomSheet from '@/components/ui/bottom-sheet'

export interface ActionSheetItem {
  label: string
  /** 危险操作：文字用 destructive 色（图标颜色由调用方自配，保留各页既有视觉差异） */
  danger?: boolean
  /** D-308：行首图标（可选）；不传则保持纯文字行（资料库/复习本 ⋯ 菜单原样） */
  icon?: React.ReactNode
  /**
   * D-308：行级动作。传了优先于 onPick(index)；
   * 老调用方（docMenu / folderMenu）继续走 onPick(index)，无需改动。
   */
  onSelect?: () => void
}

interface Props {
  title?: string
  /** 标题字号：复习本既有 text-base；首页既有 text-sm（差异保留） */
  titleClassName?: string
  items: ActionSheetItem[]
  onPick?: (index: number) => void
  onCancel: () => void
  /** 抽屉面板最大高度（首页不限制；复习本既有 80vh） */
  maxHeight?: string
  /** 标题与常规项之间的附加内容（如首页/复习本的图片动作图标网格） */
  children?: React.ReactNode
}

/**
 * 页内底部菜单（D-274 / GK-SRS-26；D-308 改基于共享 BottomSheet 壳）
 *
 * 替代原生 `Taro.showActionSheet`：原生 sheet 回调里再接弹层，真机上二级会被微信吞掉
 * （历史「点归属学科毫无反应」根因）。页内菜单的每一项直接触发页内组件
 * （RenameDialog / FolderPickerSheet / confirmDelete），不再有原生 sheet 嵌套。
 *
 * 由父组件条件渲染（`{menu && <ActionSheet …/>}`）；遮罩点击取消，抽屉内 stopPropagation；
 * 底部让开 iOS 安全区（D-144，由 BottomSheet 统一负责）。
 */
export default function ActionSheet({
  title, titleClassName, items, onPick, onCancel, maxHeight, children,
}: Props) {
  return (
    <BottomSheet visible onClose={onCancel} maxHeight={maxHeight} className="p-4">
      {title ? (
        <Text
          className={`block font-semibold text-foreground mb-3 truncate ${titleClassName || 'text-base'}`}
        >
          {title}
        </Text>
      ) : null}
      {children}
      {items.map((it, i) => (
        <View
          key={`${i}-${it.label}`}
          className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2"
          onClick={() => { if (it.onSelect) it.onSelect(); else onPick?.(i) }}
        >
          {it.icon ? <View className="flex-shrink-0">{it.icon}</View> : null}
          <Text className={`block text-sm ${it.danger ? 'text-destructive' : 'text-foreground'}`}>{it.label}</Text>
        </View>
      ))}
      <View className="mt-2">
        <Button variant="outline" className="w-full h-11 rounded-xl" onClick={onCancel}>
          <Text className="block text-sm">取消</Text>
        </Button>
      </View>
    </BottomSheet>
  )
}
