import { View, Text, ScrollView } from '@tarojs/components'
import { Check } from 'lucide-react-taro'
import type { Subject } from '@/types'
import { getSubjectColor } from '@/types'
import { BRAND_TEXT } from '@/lib/theme'
import { Button } from '@/components/ui/button'
import SubjectBadge from '@/components/subject-badge'
import BottomSheet from '@/components/ui/bottom-sheet'

interface Props {
  visible: boolean
  subjects: Subject[]
  /** 当前归属学科 id；null = 未分类（check 变体用于高亮当前项） */
  currentId?: string | null
  /** D-308：标题（默认「归属学科」；首页/复习本「选择分类」显式传入） */
  title?: string
  /** 标题字号（保留两种既有形态的差异：check 默认 text-sm，badge 默认 text-base） */
  titleClassName?: string
  /**
   * D-308：两种既有形态并列保留，不互相降级：
   *  - check：资料库「归属学科」——未分类置顶、当前项高亮打勾、右上角取消；
   *  - badge：首页/复习本「选择分类」——SubjectBadge 胶囊行、底部虚线清除、底部取消按钮。
   */
  variant?: 'check' | 'badge'
  /** badge 变体底部清除行文案 */
  clearLabel?: string
  onCancel: () => void
  onSelect: (subjectId: string | null) => void | Promise<void>
}

/**
 * 归属学科选择弹层（思傅 2026-10-25 修「点击无反应」；D-308 改基于 BottomSheet + 收口「选择分类」）
 *
 * 背景：旧实现先在 ⋮ 菜单的一级 Taro.showActionSheet 回调里**紧接着调第二个
 * showActionSheet**——开发工具里两级都正常，真机上二级 sheet 会被微信吞掉
 * （一级还没退场就发下一轮），表现为「点归属学科毫无反应」。
 * 改为页内自定义底部弹层（遮罩 + 底部面板 + zIndex 200 + stopPropagation），
 * 不依赖原生 sheet 链，且能高亮当前项。
 *
 * ⚠️ Taro 红线：交互元素用 View（Text 不绑 onClick）；图标 color 用 theme.ts
 * 的 BRAND 常量（SVG 属性不吃 CSS var()）。
 */
export default function SubjectPickerSheet({
  visible, subjects, currentId = null, title = '归属学科', titleClassName,
  variant = 'check', clearLabel = '未分类 / 清除', onCancel, onSelect,
}: Props) {
  if (!visible) return null

  if (variant === 'badge') {
    return (
      <BottomSheet visible onClose={onCancel} maxHeight="70vh" className="p-4">
        <Text className={`block font-semibold text-foreground mb-3 ${titleClassName || 'text-base'}`}>{title}</Text>
        <View className="overflow-y-auto">
          {subjects.map((s) => (
            <View key={s.id} className="mb-2">
              <SubjectBadge name={s.name} color={s.color} showArrow onClick={() => void onSelect(s.id)} />
            </View>
          ))}
          <View
            className="flex flex-row items-center gap-2 rounded-xl border border-dashed border-border px-3 py-3 mb-2"
            onClick={() => void onSelect(null)}
          >
            <Text className="block text-sm text-muted-foreground">{clearLabel}</Text>
          </View>
        </View>
        <View className="mt-2">
          <Button variant="outline" className="w-full h-11 rounded-xl" onClick={onCancel}>
            <Text className="block text-sm">取消</Text>
          </Button>
        </View>
      </BottomSheet>
    )
  }

  const rowClass = (active: boolean) =>
    `flex flex-row items-center gap-3 rounded-xl border px-3 py-3 mb-2 ${active ? 'border-brand-line bg-brand-soft' : 'border-border'}`

  return (
    <BottomSheet visible onClose={onCancel} maxHeight="70%">
      <View className="flex flex-row items-center justify-between px-4 py-3 border-b border-border">
        <Text className={`block font-semibold text-foreground ${titleClassName || 'text-sm'}`}>{title}</Text>
        <View className="block text-sm text-muted-foreground" onClick={onCancel}>取消</View>
      </View>

      <ScrollView scrollY style={{ maxHeight: '55vh' }}>
        <View className="p-3">
          {/* 未分类置顶：当前无学科时高亮 */}
          <View className={rowClass(!currentId)} onClick={() => onSelect(null)}>
            <View className="w-2 h-2 rounded-full bg-muted-foreground" />
            <Text className={`block flex-1 text-sm ${currentId ? 'text-foreground' : 'text-brand-text font-medium'}`}>未分类</Text>
            {!currentId ? <Check size={16} color={BRAND_TEXT} /> : null}
          </View>

          {subjects.map((s) => {
            const c = getSubjectColor(s.color)
            const active = s.id === currentId
            return (
              <View key={s.id} className={rowClass(active)} onClick={() => onSelect(s.id)}>
                <View className={`w-2 h-2 rounded-full ${c.dot}`} />
                <Text className={`block flex-1 text-sm ${active ? 'text-brand-text font-medium' : 'text-foreground'}`}>{s.name}</Text>
                {active ? <Check size={16} color={BRAND_TEXT} /> : null}
              </View>
            )
          })}

          {!subjects.length ? (
            <Text className="block text-xs text-muted-foreground text-center py-4">
              还没有学科，可先设为「未分类」；到「学科」页可创建
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </BottomSheet>
  )
}
