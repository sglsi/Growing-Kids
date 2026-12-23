import * as React from 'react'
import { View } from '@tarojs/components'
import { getSafeAreaInsets } from '@/lib/safe-area'

export interface BottomSheetProps {
  visible?: boolean
  onClose: () => void
  /** 遮罩层级：普通弹层 200（压过底部悬浮条/固定头）；二级抽屉传 300 */
  zIndex?: number
  /** 抽屉面板的最大高度（如 '70vh'）；不传则不限制 */
  maxHeight?: string
  /** 遮罩颜色：默认暖棕 `rgba(40,36,30,0.45)`；纯黑遮罩的既有弹层（pdf-page-picker / detail OCR）显式传值（D-314 差异保留） */
  overlayColor?: string
  /**
   * 抽屉面板附加样式类。
   * 内边距（如 p-4）由调用方传入：ActionSheet 的菜单密度、SubjectPicker 的通栏列表、
   * FolderPicker 的列表边距本来不同，这里不替它们决定「差异化特性」。
   */
  className?: string
  style?: React.CSSProperties
  children?: React.ReactNode
}

/**
 * D-308：页内底部抽屉统一壳（单一实现）。
 *
 * 只收口四件事：遮罩、底部面板、iOS 安全区、阻止冒泡（点击遮罩 = 关闭）。
 *  - zIndex 默认 200，二级抽屉传 300（沿用 FolderPickerSheet 既有层级）；
 *  - 面板统一 `rounded-t-2xl bg-background`，底部 `paddingBottom = 16 + safe.bottom`（D-144）；
 *  - 标题、内边距、滚动、取消按钮位置、行样式全部由各调用方决定，差异保留；
 *  - D-314 增 `overlayColor`（默认暖棕，纯黑遮罩的 pdf-page-picker / detail OCR 显式传入保留差异）。
 *
 * D-314：剩余内联底部弹层（material-picker / batch-process-sheet / pdf-page-picker /
 * detail OCR 面板）全部迁入本壳。合法例外：image-editor 主界面底部操作条与「智能高清」
 * 无蒙板抽屉（思傅 2026-10-19 拍板无遮罩、不遮挡图片）不是遮罩弹层，保留原结构。
 * ⛔ 页面/组件禁止再手写「fixed 遮罩 + rounded-t-2xl 底部面板」。
 */
export default function BottomSheet({
  visible = true, onClose, zIndex = 200, maxHeight, overlayColor = 'rgba(40,36,30,0.45)', className = '', style, children,
}: BottomSheetProps) {
  if (!visible) return null
  return (
    <View
      className="fixed inset-0 flex items-end justify-center"
      style={{ zIndex, backgroundColor: overlayColor }}
      onClick={onClose}
    >
      <View
        className={`w-full rounded-t-2xl bg-background ${className}`.trim()}
        style={{ maxHeight, paddingBottom: 16 + getSafeAreaInsets().bottom, ...style }}
        onClick={(e) => e.stopPropagation?.()}
      >
        {children}
      </View>
    </View>
  )
}
