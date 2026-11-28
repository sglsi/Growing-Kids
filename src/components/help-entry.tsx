/**
 * P-063 P1：页内问号入口（三层引导的第三层）。
 *
 * 点击带 topic 跳到学习手册的对应任务章节，不让用户自己在长文里翻。
 * 🔴 纯导航、零写操作；问号不是装饰，必须与当前页情境相关。
 */
import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { BRAND_TEXT } from '@/lib/theme'
import type { HelpTopic } from '@/constants/help-content'

export function openHelp(topic?: HelpTopic) {
  Taro.navigateTo({ url: `/pages/guide/index${topic ? `?topic=${topic}` : ''}` })
}

export function HelpEntry({ topic, compact = false }: { topic: HelpTopic; compact?: boolean }) {
  return (
    <View
      className="flex flex-row items-center gap-1 rounded-full border border-border px-3 py-1 min-h-10 flex-shrink-0"
      onClick={() => openHelp(topic)}
    >
      <Text className="block text-sm font-semibold" style={{ color: BRAND_TEXT }}>?</Text>
      {compact ? null : <Text className="block text-sm" style={{ color: BRAND_TEXT }}>帮助</Text>}
    </View>
  )
}
