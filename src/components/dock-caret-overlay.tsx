import { View, Text } from '@tarojs/components'

/**
 * 面板态输入框内光标位置指示（D-356 重写，修 D-355 的 fixed 错位遮挡）。
 *
 * 背景：进入数学符号面板后原生 `<textarea>` 失焦（键盘收起），微信原生不再绘制系统光标。
 *
 * 做法：
 * - **放在输入框自己的相对定位包裹层里（inline absolute）**，随页面内容一起滚动，
 *   ⛔ 不再用 `position: fixed`（D-355 的固定坐标覆盖层不随页面滚动，会悬在页面上盖住其它内容）；
 * - 外层偏移与该输入框壳保持一致：壳有 1px 边框 + `px-3`(12) + `py-2`(8) ⇒ left/right 13、top/bottom 9，
 *   正好落在原生 textarea 的文本内容盒上；
 * - 字体与 `ui/Textarea` 内层一致（`text-base`、行高 1.5），在锚点 `pos` 处插入品牌色 `▏`，
 *   由排版引擎自然折行 ⇒ 不做任何「字符索引 → 像素坐标」反算（守 D-218/D-225 与 M172 红线）；
 * - `pointerEvents: 'none'`：触摸穿透到下面的原生输入框，原有的「面板开着点框调光标」不受影响；
 * - 只在面板 `open` 期间由调用方挂载，关闭面板/切回键盘即卸载，绝不修改数据、不下发原生属性。
 */
export default function DockCaretOverlay({
  text,
  pos,
}: {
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
        position: 'absolute',
        left: 13,
        right: 13,
        top: 9,
        bottom: 9,
        pointerEvents: 'none',
        zIndex: 10,
      }}
    >
      <View className="w-full text-base text-foreground" style={{ lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
        <Text className="text-base">{before}</Text>
        <Text className="text-base font-bold" style={{ color: '#0b7a55' }}>▏</Text>
        <Text className="text-base text-muted-foreground">{after}</Text>
      </View>
    </View>
  )
}
