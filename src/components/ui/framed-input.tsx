import * as React from 'react'
import { Text, View } from '@tarojs/components'
import { Input } from './input'

export interface FramedInputProps {
  /** 外壳容器 id（键盘避让测量容器用；量容器不量原生 input） */
  id?: string
  value: string
  placeholder?: string
  placeholderClass?: string
  /** 只在 true 时下发；微信里 focus={false} 是强制失焦（父组件用条件展开传入） */
  focus?: boolean
  /** D-317：强制 iOS 原生 input 保持同层渲染（仅 iOS 生效；Android 无效，另有根 ScrollView 高度修复） */
  alwaysEmbed?: boolean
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
 *  - D-316：曾据此删掉 `alwaysEmbed` 改为内层显式几何，但思傅真机（华为 ALT-AL10 / Android 12 /
 *    微信 8.0.81 / 基础库 3.18.3）复测仍未修好。查官方文档：`always-embed` **仅在 iOS 下生效**，
 *    真机是 Android，删不删都不影响它 —— 前一版把「加回 alwaysEmbed」当成通用解是误判。
 *  - **D-317 定论（Android 真因）**：`<ScrollView>` 根容器占满整屏高度且内部滚动/键盘避让写
 *    `scrollTop` 时，Android 原生 input 的文字/占位图层坐标错位（输入文字/占位飘到框外甚至压到
 *    上方图片上；社区长期 Bug，工作法＝根 ScrollView 高度 `calc(100% - 1px)`，且 iOS 端继续
 *    `alwaysEmbed` 强制同层）。本组件保留 D-316 内层显式几何（`height=lineHeight=外壳高−2`）
 *    负责框内垂直居中，`alwaysEmbed` 作可选项由调用方显式开启（仅 iOS 有效）。
 *  - 内层一律走全站成熟组件 `ui/input` 的 `Input`；外观参数翻译成 `shellStyle` / `inputStyle`。
 *  - 受控纪律（value / onInput / 条件 focus / 键盘避让 id）仍由调用方按既有口径传入。
 *  - **D-318 定论（占位重影）**：D-317 后输入文字已正常落在框内，但聚焦触发 `kb.reveal` 滚动时
 *    Android 原生 `<input>` 的 **placeholder 图层**会在旧屏幕坐标残留一份（显示在框下方、打字也不消失），
 *    框内同时还有正常占位——同一占位出现两份。原生 placeholder 受系统层控制无法清残影，
 *    ⇒ **不再把 placeholder 交给原生 Input**（`Input` 不传 placeholder / placeholderClass），
 *    改由本组件在 WebView 层自绘占位层（`!value` 时显示，样式与内层输入同字号、同高行高、同左右内边距），
 *    随页面正常滚动、输入后随 `value` 立即消失。⛔ 再把 placeholder 传回原生 Input。
 */
export function FramedInput({
  id,
  value,
  placeholder,
  placeholderClass,
  focus,
  alwaysEmbed,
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
    <View id={id} className={className} style={{ position: 'relative', ...style }} onClick={onClick}>
      <Input
        value={value}
        // D-318：不把 placeholder 交给原生 Input（Android 滚动后系统占位层会残留重影）；改由下方自绘占位层
        // ⚠️ focus 只在 true 时下发；微信里 focus={false} 是强制失焦
        {...(focus ? { focus: true } : {})}
        // D-317：仅 iOS 生效，强制 input 聚焦期间保持同层；传 false 时不占位
        {...(alwaysEmbed ? { alwaysEmbed: true } : {})}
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
      {/* D-318：自绘占位层（WebView 层，随页面滚动；!value 时显示，输入后立即消失）。
          位置与内层原生输入一致：左右 = 外壳内边距 + 1px 边框，垂直 42px 内容区居中。 */}
      {!value && placeholder ? (
        <View
          className="absolute pointer-events-none flex flex-row items-center"
          style={{
            left: paddingX + 1,
            right: paddingX + 1,
            top: 1,
            height: innerHeight,
            overflow: 'hidden',
          }}
        >
          <Text
            className={`block w-full ${placeholderClass || 'text-muted-foreground'}`}
            style={{
              fontSize,
              lineHeight: `${innerHeight}px`,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {placeholder}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

export default FramedInput
