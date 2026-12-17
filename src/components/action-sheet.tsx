import { View, Text } from '@tarojs/components'
import { Button } from '@/components/ui/button'
import { getSafeAreaInsets } from '@/lib/safe-area'

export interface ActionSheetItem {
  label: string
  danger?: boolean
}

interface Props {
  title?: string
  items: ActionSheetItem[]
  onPick: (index: number) => void
  onCancel: () => void
}

/**
 * 页内底部菜单（D-274 / GK-SRS-26）
 *
 * 替代原生 `Taro.showActionSheet`：原生 sheet 回调里再接弹层，真机上二级会被微信吞掉
 * （历史「点归属学科毫无反应」根因）。页内菜单的每一项直接触发页内组件
 * （RenameDialog / FolderPickerSheet / confirmDelete），不再有原生 sheet 嵌套。
 *
 * 由父组件条件渲染（`{menu && <ActionSheet …/>}`）；遮罩点击取消，抽屉内 stopPropagation；
 * 底部让开 iOS 安全区（D-144）。
 */
export default function ActionSheet({ title, items, onPick, onCancel }: Props) {
  return (
    <View
      className="fixed inset-0 flex items-end justify-center"
      style={{ zIndex: 200, backgroundColor: 'rgba(40,36,30,0.45)' }}
      onClick={onCancel}
    >
      <View
        className="w-full rounded-t-2xl bg-background p-4"
        style={{ paddingBottom: 16 + getSafeAreaInsets().bottom }}
        onClick={(e) => e.stopPropagation?.()}
      >
        {title ? (
          <Text className="block text-base font-semibold text-foreground mb-3 truncate">{title}</Text>
        ) : null}
        {items.map((it, i) => (
          <View
            key={`${i}-${it.label}`}
            className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2"
            onClick={() => onPick(i)}
          >
            <Text className={`block text-sm ${it.danger ? 'text-destructive' : 'text-foreground'}`}>{it.label}</Text>
          </View>
        ))}
        <View className="mt-2">
          <Button variant="outline" className="w-full h-11 rounded-xl" onClick={onCancel}>
            <Text className="block text-sm">取消</Text>
          </Button>
        </View>
      </View>
    </View>
  )
}
