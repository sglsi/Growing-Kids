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
  onClick?: () => void
  onInput?: (e: any) => void
  onFocus?: (e: any) => void
  onBlur?: (e: any) => void
  onConfirm?: (e: any) => void
}

/**
 * D-315：带壳输入框 —— **只是成熟输入框 `@/components/ui/input` 的样式适配层**。
 *
 * 历史（必须记下，防第 5 次重犯）：
 *  - D-305（12-22 真机复现）：`always-embed` 同层渲染下，原生输入的占位与输入文字会脱离边框
 *    落到框外（本组件/页面若只靠 `alwaysEmbed` 解决旧坐标问题，反而把文字画到框上方/来源页图上）。
 *  - D-307（12-23）：换成 `FramedInput` 时把内层原生输入的显式 `height / lineHeight` 去掉了
 *    （只留 flex-1 / 类），微信原生 input 的自带行高撑不满 42px 内容区 ⇒ 占位贴框上沿、输入文字
 *    看起来不在框内（思傅 12-23、12-24 两次反馈「故障依旧」）。
 *  - D-315：改成复用 `ui/input` 的 `Input` 适配层（单一实现），但重新加了 `alwaysEmbed` ⇒ 复发。
 *  - **D-316 定论**：⛔ 不下发 `alwaysEmbed`；内层原生输入必须给**显式内联几何**
 *    `height = lineHeight = 外壳高度 − 2(边框)`、`width:100%`、`flex:1 1 0%`、`display:block`、
 *    `padding/margin:0`、`boxSizing:border-box`；外壳保持 `flex / align-items:center /
 *    overflow:hidden`。这是 D-175 之前长期稳定、D-305 真机验证过的口径。
 *  - 内层一律走全站成熟组件 `ui/input` 的 `Input`；外观参数翻译成 `shellStyle` / `inputStyle`。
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
  onClick,
  onInput,
  onFocus,
  onBlur,
  onConfirm,
}: FramedInputProps) {
  /** 内容区高度 = 外壳高 − 上下边框（1px×2）；原生 input 的 height 与 lineHeight 必须显式等于它（D-316） */
  const innerHeight = Math.max(1, height - 2)
  return (
    <View id={id} className={className} style={style} onClick={onClick}>
      <Input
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
        className="focus-within:ring-0 focus-within:ring-offset-0"
        shellStyle={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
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
        inputStyle={{
          display: 'block',
          width: '100%',
          flex: '1 1 0%',
          minWidth: 0,
          height: innerHeight,
          minHeight: innerHeight,
          lineHeight: `${innerHeight}px`,
          fontSize,
          color: textColor,
          padding: 0,
          margin: 0,
          boxSizing: 'border-box',
          ...inputStyle,
        }}
        onInput={onInput}
        onFocus={onFocus}
        onBlur={onBlur}
        onConfirm={onConfirm}
      />
    </View>
  )
}

export default FramedInput
