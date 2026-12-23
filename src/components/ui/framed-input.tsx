import * as React from 'react'
import { Input as TaroInput, View } from '@tarojs/components'

export interface FramedInputProps {
  /** 外壳 id（键盘避让测量容器用；量容器不量原生 input） */
  id?: string
  value: string
  placeholder?: string
  placeholderClass?: string
  /** 只在 true 时下发；微信里 focus={false} 是强制失焦（父组件用条件展开传入） */
  focus?: boolean
  adjustPosition?: boolean
  cursorSpacing?: number
  confirmType?: 'done' | 'search' | 'next' | 'go' | 'send'
  maxlength?: number
  disabled?: boolean
  fontSize?: number
  /** 外壳高度（含边框）；内层原生输入不写死高度 / 行高，由外壳垂直居中 */
  height?: number
  radius?: number
  borderColor?: string
  textColor?: string
  className?: string
  style?: React.CSSProperties
  inputStyle?: React.CSSProperties
  onClick?: () => void
  onInput?: (e: any) => void
  onFocus?: (e: any) => void
  onBlur?: (e: any) => void
  onConfirm?: (e: any) => void
}

/**
 * D-307：带外壳的输入框（单一实现）。
 *
 * 思傅 12-23 再次反馈「题号提取输入时文字不在输入框内」；此前页面里各自手写
 * 「外壳 View + 原生 Input」，给内层 Input 同时写死 height / lineHeight，原生输入层
 * 不按外壳裁剪 ⇒ 文字上下偏移、看起来跑到框外。这里统一收口：
 *  - 外壳负责边框 / 圆角 / 高度 / 水平内边距 / overflow:hidden；
 *  - 内层原生 Input 不写 height / lineHeight（与资料库搜索、ui/input 同口径，走原生自带宽高），
 *    由外壳 flex 垂直居中；
 *  - 受控 value / onInput / 条件 focus / 键盘避让 id 全部由调用方按既有纪律传入。
 * ⛔ 页面禁止再手写「外壳 View + 原生 Input」或给内层 Input 写死 height/lineHeight。
 */
export function FramedInput({
  id,
  value,
  placeholder,
  placeholderClass,
  focus,
  adjustPosition,
  cursorSpacing,
  confirmType,
  maxlength,
  disabled,
  fontSize = 16,
  height = 44,
  radius = 12,
  borderColor = '#ece8e0',
  textColor = '#2B2622',
  className,
  style,
  inputStyle,
  onClick,
  onInput,
  onFocus,
  onBlur,
  onConfirm,
}: FramedInputProps) {
  return (
    <View
      id={id}
      className={className}
      onClick={onClick}
      style={{
        width: '100%',
        height,
        borderRadius: radius,
        border: `1px solid ${borderColor}`,
        backgroundColor: '#fff',
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 12,
        paddingRight: 12,
        boxSizing: 'border-box',
        overflow: 'hidden',
        ...style,
      }}
    >
      <TaroInput
        value={value}
        placeholder={placeholder}
        placeholderClass={placeholderClass}
        // ⚠️ focus 只在 true 时下发；微信里 focus={false} 是强制失焦
        {...(focus ? { focus: true } : {})}
        adjustPosition={adjustPosition}
        cursorSpacing={cursorSpacing}
        confirmType={confirmType}
        maxlength={maxlength}
        disabled={disabled}
        onInput={onInput}
        onFocus={onFocus}
        onBlur={onBlur}
        onConfirm={onConfirm}
        style={{
          display: 'block',
          flex: '1 1 0%',
          width: '100%',
          minWidth: 0,
          fontSize,
          padding: 0,
          margin: 0,
          color: textColor,
          backgroundColor: 'transparent',
          border: 'none',
          ...inputStyle,
        }}
      />
    </View>
  )
}

export default FramedInput
