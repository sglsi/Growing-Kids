import { View, Text, ScrollView } from '@tarojs/components'
import { folderTreeRows, type FolderNode } from '@/lib/folder-tree'
import BottomSheet from '@/components/ui/bottom-sheet'

interface Props<T extends FolderNode> {
  visible?: boolean
  /** 抽屉标题，例如「把「期中复习」移动到」 */
  title: string
  folders: readonly T[]
  /** 移动文件夹时传该文件夹自身 id：排除自身子树防成环 */
  excludeId?: string | null
  busy?: boolean
  onPick: (folderId: string | null) => void | Promise<void>
  onCancel: () => void
}

/**
 * 目录选择抽屉（D-274 / GK-SRS-26；D-308 改基于共享 BottomSheet 壳）
 *
 * 从资料库内联 `folderPicker` 抽屉原样抽出，两页共用：
 *  - 资料库：移动资料 / 文件夹 / 批量资料；
 *  - 我的文档：移动成品 / 文件夹 / 批量成品。
 *
 * 根目录（未归类）+ `folderTreeRows()` 树形缩进（`depth * 16`）；
 * 整页遮罩点击关闭，抽屉内 `stopPropagation`；底部让开 iOS 安全区（D-144）。
 * 层级 zIndex=300 保留（二级抽屉，压在其它弹层之上）。
 * ⚠️ Taro 红线：交互元素用 View；字号不低于 text-sm。
 */
export default function FolderPickerSheet<T extends FolderNode>({
  visible = true, title, folders, excludeId = null, busy = false, onPick, onCancel,
}: Props<T>) {
  if (!visible) return null
  const rows = folderTreeRows(folders, excludeId)
  return (
    <BottomSheet visible onClose={onCancel} zIndex={300} className="p-4">
      <Text className="block text-base font-medium text-foreground">{title}</Text>
      <ScrollView scrollY style={{ maxHeight: 340, marginTop: 12 }}>
        <View
          className="rounded-xl bg-muted px-3 py-3 mb-1"
          onClick={() => { if (!busy) void onPick(null) }}
        >
          <Text className="block text-sm text-foreground">📁 根目录（未归类）</Text>
        </View>
        {rows.map(({ folder, depth }) => (
          <View
            key={folder.id}
            className="rounded-xl bg-muted px-3 py-3 mb-1"
            style={{ marginLeft: depth * 16 }}
            onClick={() => { if (!busy) void onPick(folder.id) }}
          >
            <Text className="block text-sm text-foreground">📁 {folder.name}</Text>
          </View>
        ))}
      </ScrollView>
      <View className="mt-2 py-3 flex items-center justify-center" onClick={onCancel}>
        <Text className="block text-sm text-muted-foreground">取消</Text>
      </View>
    </BottomSheet>
  )
}
