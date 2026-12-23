import * as React from "react"
import { Input as TaroInput, View } from "@tarojs/components"
import { cn } from "@/lib/utils"

export interface InputProps
  extends React.ComponentPropsWithoutRef<typeof TaroInput> {
  className?: string
  type?: React.ComponentProps<typeof TaroInput>['type']
  autoFocus?: boolean
  /**
   * D-315：**壳**（带边框那层 View）的附加样式 / 类。
   *
   * 为什么要有：原生输入自身的 `style` 会被当作原生节点样式（在微信里改的是文字层，
   * 不是边框那层壳）；调用方想让「壳」变高 / 换圆角 / 换底色 / 去内边距时，
   * 只能从壳这一层给。不传 = 与既有调用（资料库搜索、记忆标题等）逐字节一致。
   */
  shellStyle?: React.CSSProperties
  shellClassName?: string
  /** D-315：内层原生输入的附加类 / 样式（如字号、字色） */
  inputClassName?: string
  inputStyle?: React.CSSProperties
}

const INPUT_SHELL_CLASS =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-within:border-ring focus-within:ring-4 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background"
const INPUT_INNER_CLASS =
  "w-full flex-1 bg-transparent text-sm text-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 selection:bg-selection selection:text-selection-foreground"

const Input = React.forwardRef<React.ElementRef<typeof TaroInput>, InputProps>(
  ({ className, shellClassName, shellStyle, inputClassName, inputStyle, type, autoFocus, focus, onFocus, onBlur, ...props }, ref) => {
    const [isFocused, setIsFocused] = React.useState(false)
    const disabled = !!(props as any).disabled

    React.useEffect(() => {
      if (autoFocus || focus) setIsFocused(true)
    }, [autoFocus, focus])

    return (
      <View
        className={cn(
          INPUT_SHELL_CLASS,
          isFocused &&
            "border-ring ring-4 ring-ring ring-offset-2 ring-offset-background",
          shellClassName,
          className
        )}
        style={shellStyle}
        onTouchStart={() => {
          if (disabled) return
          setIsFocused(true)
        }}
      >
        <TaroInput
          type={type}
          className={cn(INPUT_INNER_CLASS, inputClassName)}
          style={inputStyle}
          placeholderClass="text-muted-foreground"
          ref={ref}
          focus={autoFocus || focus}
          onFocus={(e) => {
            setIsFocused(true)
            onFocus?.(e)
          }}
          onBlur={(e) => {
            setIsFocused(false)
            onBlur?.(e)
          }}
          {...props}
        />
      </View>
    )
  }
)
Input.displayName = "Input"

export { Input }
