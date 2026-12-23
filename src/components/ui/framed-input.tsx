import * as React from 'react'
import { View } from '@tarojs/components'
import { Input } from './input'

export interface FramedInputProps {
  /** 外壳容器 id（键盘避让测量容器用；量容器不量原生 input） */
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
  /** 外壳高度（含边框） */
  height?: number
  radius?: number
  borderColor?: string
  backgroundColor?: string
  /** 外壳左右内边距 */
  paddingX?: number
  textColor?: string
  /** 布局类（margin / flex 等，落在最外层纯容器上） */
  className?: string
  /** 布局样式（同上，落在最外层容器） */
  style?: React.CSSProperties
  /** 内层原生输入附加样式（如字号微调） */
  inputStyle?: React.CSSProperties
  /**
   * D-315：强制原生输入「同层渲染」（微信 `input` 的 `always-embed`）。
   *
   * 为什么必须能传：键盘避让用 JS 写 `ScrollView.scrollTop` 滚页面时，非同层的原生
   * `input` 层停在**旧屏幕坐标**（D-175 真机实证：光标/占位压在旧位置、打出来的字也不在框内）。
   * 同层渲染后原生节点随 WebView 一起滚。默认不传 = 既有调用（弹窗内 / 顶部不滚的搜索框）不变。
   */
  alwaysEmbed?: boolean
  onClick?: () => void
  onInput?: (e: any) => void
  onFocus?: (e: any) => void
  onBlur?: (e: any) => void
  onConfirm?: (e: any) => void
}

/**
 * D-315：带壳输入框 —— **只是成熟输入框 `@/components/ui/input` 的样式适配层**。
 *
 * 历史（必须记下，防第 4 次重犯）：
 *  - D-305 / D-307 两次在页面或本组件里「手写 外壳 View + 原生 TaroInput」，还先删掉了
 *    真机验证有效的 `always-embed`；思傅 12-22、12-23、12-23 晚三次报「输入文字不在框内、
 *    占位压在框上方/来源页图上」。后者正是非同层原生输入层在 JS 滚动后停在旧坐标。
 *  - 本组件现在**不再自己渲染原生输入**：内层一律走全站成熟组件 `ui/input` 的 `Input`
 *    （资料库搜索、记忆标题、指南搜索、重命名弹窗等同一份实现），只把 FramedInput 的
 *    外观参数（高度/圆角/边框色/底色/字号）翻译成它的 `shellStyle` / `inputStyle`。
 *  - 壳由 `Input` 自己的外壳承担（单一实现），这里最外层 `View` 只挂 `id`（键盘避让测量）
 *    与布局类，不再画第二层边框。
 *  - 受控纪律（value / onInput / 条件 focus / 键盘避让 id）仍由调用方按既有口径传入。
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
  backgroundColor = '#fff',
  paddingX = 12,
  textColor = '#2B2622',
  className,
  style,
  inputStyle,
  alwaysEmbed,
  onClick,
  onInput,
  onFocus,
  onBlur,
  onConfirm,
}: FramedInputProps) {
  return (
    <View id={id} className={className} style={style} onClick={onClick}>
      <Input
        value={value}
        placeholder={placeholder}
        placeholderClass={placeholderClass}
        // ⚠️ focus 只在 true 时下发；微信里 focus={false} 是强制失焦
        {...(focus ? { focus: true } : {})}
        {...(alwaysEmbed ? { alwaysEmbed: true } : {})}
        adjustPosition={adjustPosition}
        cursorSpacing={cursorSpacing}
        confirmType={confirmType}
        maxlength={maxlength}
        disabled={disabled}
        className="focus-within:ring-0 focus-within:ring-offset-0"
        shellStyle={{
          height,
          borderRadius: radius,
          border: `1px solid ${borderColor}`,
          backgroundColor,
          paddingLeft: paddingX,
          paddingRight: paddingX,
          paddingTop: 0,
          paddingBottom: 0,
          boxSizing: 'border-box',
          overflow: 'hidden',
        }}
        inputStyle={{ fontSize, color: textColor, ...inputStyle }}
        onInput={onInput}
        onFocus={onFocus}
        onBlur={onBlur}
        onConfirm={onConfirm}
      />
    </View>
  )
}

export default FramedInput
