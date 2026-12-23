import * as React from 'react'
import { View } from '@tarojs/components'

export interface ModalDialogProps {
  visible?: boolean
  onClose: () => void
  zIndex?: number
  /**
   * 卡片附加样式类（如 p-5，保留 RenameDialog / BatchRenameDialog 各自既有内边距）。
   */
  className?: string
  style?: React.CSSProperties
  children?: React.ReactNode
}

/**
 * D-308：居中对话框统一壳（单一实现）。
 *
 * 只收口「居中遮罩 + 卡片 + 阻止冒泡」：点击遮罩 = 关闭；zIndex 默认 200；
 * 卡片宽度自适应、`rounded-2xl bg-card`；内边距、标题、表单与按钮行由调用方决定
 * （RenameDialog 与 BatchRenameDialog 的密度差异保留）。
 * ⛔ 组件/页面禁止再手写 fixed 居中遮罩。
 */
export default function ModalDialog({
  visible = true, onClose, zIndex = 200, className = '', style, children,
}: ModalDialogProps) {
  if (!visible) return null
  return (
    <View
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        backgroundColor: 'rgba(0,0,0,0.45)', padding: '0 32px',
      }}
      onClick={onClose}
    >
      <View
        className={`bg-card rounded-2xl w-full ${className}`.trim()}
        style={style}
        onClick={(e) => { e.stopPropagation?.() }}
      >
        {children}
      </View>
    </View>
  )
}
