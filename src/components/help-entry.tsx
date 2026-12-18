/**
 * P-063 P1 / P-114（D-273）：页内问号入口（三层引导的第三层）。
 *
 * 点击带 topic 跳到学习手册的对应任务章节（直达时该主题展开、其余收进「其他任务」）。
 * 🔴 纯导航、零写操作；问号不是装饰，必须与当前页情境相关；始终带「帮助」文字。
 *
 * D-275 布局：它是页头的次级工具，**必须嵌在页面已有的页头操作行里**
 * （标题/分段 Tab/操作按钮同一行），不得单独占一行；`compact` 仅为兼容旧调用保留，不再改变形态。
 */
import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { BRAND_TEXT } from '@/lib/theme'
import type { HelpTopic } from '@/constants/help-content'

export function openHelp(topic?: HelpTopic) {
  Taro.navigateTo({ url: `/pages/guide/index${topic ? `?topic=${topic}` : ''}` })
}

/** 空态 / 失败态内的内联帮助入口（D-276）：文字链带 ›，不新增按钮层级（GK-SRS-25 §7.3） */
export function InlineHelpLink({ topic, label, className = '' }: { topic: HelpTopic; label: string; className?: string }) {
  return (
    <View className={`py-1 ${className}`} onClick={() => openHelp(topic)}>
      <Text className="block text-xs" style={{ color: BRAND_TEXT }}>{`${label} ›`}</Text>
    </View>
  )
}

export function HelpEntry({ topic }: { topic: HelpTopic; compact?: boolean }) {
  return (
    <View
      className="flex flex-row items-center gap-1 rounded-full border border-border bg-background px-3 min-h-10 flex-shrink-0"
      onClick={() => openHelp(topic)}
    >
      <Text className="block text-sm font-semibold" style={{ color: BRAND_TEXT }}>?</Text>
      <Text className="block text-sm text-foreground">帮助</Text>
    </View>
  )
}
