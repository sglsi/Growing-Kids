import { View, Text, ScrollView } from '@tarojs/components'
import { getSafeAreaInsets } from '@/lib/safe-area'
import { folderTreeRows, type FolderNode } from '@/lib/folder-tree'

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
 * 目录选择抽屉（D-274 / GK-SRS-26）
 *
 * 从资料库内联 `folderPicker` 抽屉原样抽出，两页共用：
 *  - 资料库：移动资料 / 文件夹 / 批量资料；
 *  - 我的文档：移动成品 / 文件夹 / 批量成品。
 *
 * 根目录（未归类）+ `folderTreeRows()` 树形缩进（`depth * 16`）；
 * 整页遮罩点击关闭，抽屉内 `stopPropagation`；底部让开 iOS 安全区（D-144）。
 * ⚠️ Taro 红线：交互元素用 View；字号不低于 text-xs。
 */
export default function FolderPickerSheet<T extends FolderNode>({
  visible = true, title, folders, excludeId = null, busy = false, onPick, onCancel,
}: Props<T>) {
  if (!visible) return null
  const rows = folderTreeRows(folders, excludeId)
  return (
    <View
      style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 300, backgroundColor: 'rgba(0,0,0,0.45)' }}
      onClick={onCancel}
    >
      <View
        style={{
          position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#fff',
          borderRadius: '16px 16px 0 0', padding: 16,
          paddingBottom: 16 + getSafeAreaInsets().bottom,
        }}
        onClick={(e) => e.stopPropagation?.()}
      >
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
      </View>
    </View>
  )
}
