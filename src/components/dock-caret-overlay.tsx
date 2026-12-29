import { View, Text } from '@tarojs/components'

/**
 * D-355：面板态输入框内光标位置指示覆盖层。
 *
 * 背景：进入数学符号面板后原生 `<textarea>` 失焦（键盘收起），微信原生不再绘制系统光标；
 * 思傅真机反馈「使用数学符号键盘时，光标的位置不在输入框中显示」。
 *
 * 做法（不算折行坐标、不碰 ui/textarea.tsx、不弹系统键盘）：
 * - 在输入框包裹层正上方叠一层**只读、触摸穿透（pointerEvents: none）**的同色覆盖层；
 * - 字体类与 ui/Textarea 内层一致（`text-base text-foreground`）、底色一致（`bg-background`），
 *   文本流在光标锚点 `pos` 处插入品牌色光标符号 `▏`，由原生排版引擎自然折行 ⇒ 光标行/列由排版决定，
 *   无需任何「字符索引 → 像素坐标」换算（守 D-218/D-225 与 M172 红线）；
 * - 点击覆盖层区域手指触摸直接穿透到下面的原生输入框，原有的「点本框调光标」交互完全不受影响；
 * - 仅面板 `open` 期间挂载，关闭面板即消失，绝不修改文本数据、不下发原生 cursor/focus。
 */
export default function DockCaretOverlay({
  rect,
  text,
  pos,
}: {
  rect: { left: number; top: number; width: number; height: number; maxHeight: number }
  text: string
  pos: number
}) {
  const len = text.length
  const safePos = Math.max(0, Math.min(len, Math.round(pos)))
  const before = text.slice(0, safePos)
  const after = text.slice(safePos)

  return (
    <View
      className="bg-background overflow-hidden"
      style={{
        position: 'fixed',
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: Math.max(40, Math.min(rect.height, rect.maxHeight)),
        pointerEvents: 'none',
        zIndex: 1150,
      }}
    >
      <View className="w-full text-base text-foreground" style={{ lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
        <Text className="text-base">{before}</Text>
        <Text className="text-base font-bold" style={{ color: '#0b7a55' }}>▏</Text>
        <Text className="text-base text-muted-foreground">{after}</Text>
      </View>
    </View>
  )
}
