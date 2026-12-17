/**
 * 无限层级文件夹的纯函数（D-274 / GK-SRS-26）
 *
 * 「资料库」（library_folders，LibraryFolder）与「我的文档」（document_folders，
 * DocumentFolder）是**两套独立存储**，但都是 `{ id, name, parent_id }` 的扁平列表，
 * 文件管理动作（面包屑 / 子文件夹 / 移动选择器）完全同构。
 * 抽到这一份，两页共用；⛔ 不得各写一份（M188 A4）。
 *
 * 🔴 零依赖（不引 Taro/React），门禁 M188 可直接编译真跑。
 */

export interface FolderNode {
  id: string
  name: string
  parent_id: string | null
}

/** 与后端 `MAX_DEPTH` 对齐：脏数据成环时只走有限层，不递归卡死 */
const MAX_DEPTH = 32

/**
 * 面包屑路径（根 → 当前）。
 * 纯函数，遇到环就停，不递归、不抛错；上级 id 不存在时截断。
 */
export function folderPathOf<T extends FolderNode>(
  folders: readonly T[],
  currentId: string | null | undefined,
): T[] {
  if (!currentId) return []
  const byId = new Map(folders.map((f) => [f.id, f]))
  const out: T[] = []
  const seen = new Set<string>()
  let cursor: string | null = currentId
  for (let depth = 0; cursor && depth < MAX_DEPTH; depth++) {
    if (seen.has(cursor)) break
    seen.add(cursor)
    const f = byId.get(cursor)
    if (!f) break
    out.unshift(f)
    cursor = f.parent_id ?? null
  }
  return out
}

/** 某文件夹的全部后代 id（含自己），用于「移动到」时排除自身子树防成环 */
export function subtreeIds(folders: readonly FolderNode[], id: string): Set<string> {
  const out = new Set<string>([id])
  for (let round = 0; round < MAX_DEPTH; round++) {
    let grew = false
    for (const f of folders) {
      if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) {
        out.add(f.id)
        grew = true
      }
    }
    if (!grew) break
  }
  return out
}

/**
 * 直属子文件夹（按名称 zh-CN 排序）。
 * parent_id 指向不存在节点的「孤立文件夹」视为根级（不丢）。
 */
export function childFolders<T extends FolderNode>(
  folders: readonly T[],
  parentId: string | null | undefined,
): T[] {
  const ids = new Set(folders.map((f) => f.id))
  const parent = parentId ?? null
  const keyOf = (f: T): string | null => {
    const p = f.parent_id ?? null
    return p && ids.has(p) ? p : null
  }
  return folders
    .filter((f) => keyOf(f) === parent)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * 把扁平文件夹列表按树展开成带缩进深度的行（移动选择器用），排除指定子树。
 * 孤立文件夹（parent_id 不存在）挂到根级，避免在树里消失。
 */
export function folderTreeRows<T extends FolderNode>(
  folders: readonly T[],
  excludeId: string | null = null,
): Array<{ folder: T; depth: number }> {
  const skip = excludeId ? subtreeIds(folders, excludeId) : new Set<string>()
  const ids = new Set(folders.map((f) => f.id))
  const keyOf = (f: T): string | null => {
    const p = f.parent_id ?? null
    return p && ids.has(p) ? p : null
  }
  const childrenOf = (parent: string | null) => folders
    .filter((f) => !skip.has(f.id) && keyOf(f) === parent)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  const rows: Array<{ folder: T; depth: number }> = []
  const seen = new Set<string>()
  const walk = (parent: string | null, depth: number) => {
    if (depth > MAX_DEPTH) return
    for (const f of childrenOf(parent)) {
      if (seen.has(f.id)) continue
      seen.add(f.id)
      rows.push({ folder: f, depth })
      walk(f.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
}
