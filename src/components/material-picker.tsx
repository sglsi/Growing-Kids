import { useEffect, useRef, useState } from 'react'
import { View, Text, ScrollView } from '@tarojs/components'
import { FileText } from 'lucide-react-taro'
import { fetchLibrary, fetchLibraryFolders, fetchSubjects, type LibraryDoc, type LibraryFolder } from '@/services/api'
import { formatTime } from '@/lib/use-selection'
import { INK, BRAND, BRAND_FOREGROUND, BRAND_TEXT } from '@/lib/theme'

interface Props {
  visible: boolean
  onClose: () => void
  onSelect: (doc: LibraryDoc) => void
  title?: string
  /**
   * 当前题目所属科目（思傅 2026-11-18，D-086）：资料库已按科目归类，
   * 答案裁剪/选资料时默认只列本科目，避免在一堆别的科目文件里翻。
   * 传 null/undefined（题目未归类）⇒ 不过滤，也不显示筛选条。
   */
  subjectId?: string | null
}

/**
 * 资料库选择器（v4）
 * 旧 MaterialPicker 依赖 fetchMaterials(type)，现统一走 /api/library
 *
 * ⚠️ 2026-10-22 修「弹窗空白」：旧版在**渲染期**直接 `void doLoad()`
 * （setState during render）——Web/H5 下碰巧能跑，Taro 小程序运行时
 * 渲染相位更新被丢弃，loading 状态永远不生效，内容区一片空白
 * （连「加载中…」都不显示）。改为标准 useEffect：visible 变 true 时加载。
 *
 * ⚠️ 2026-10-25 修 #113「一直显示加载中……」：原 effect deps 含
 * [visible, loaded, loading]，fetch 失败 → finally setLoading(false) →
 * effect 因 loading 变化立即重入 → 失败→重试**无限循环**；连接不通时每次
 * 等满超时，界面永远转圈。改为 deps 只跟 visible + reloadKey，失败落
 * error 态停手，由用户点「重试」再拉。
 */
/** D-068：未归类目录的哨兵值，与资料库页 / 后端 `/api/library` 同口径 */
const ROOT_FOLDER = 'root'

/**
 * 文件夹路径（根 → 当前）的逐层节点。MAX_DEPTH 防脏数据成环把选择器卡死。
 * 返回 [] 表示「全部资料」或「未归类」（老数据 folder_id 为空）。
 */
function folderPathRows(folders: LibraryFolder[], folderId: string | null | undefined): LibraryFolder[] {
  if (!folderId || folderId === ROOT_FOLDER) return []
  const byId = new Map(folders.map((f) => [f.id, f]))
  const rows: LibraryFolder[] = []
  const seen = new Set<string>()
  let cursor: string | null = folderId
  for (let depth = 0; cursor && depth < 32; depth++) {
    if (seen.has(cursor)) break
    seen.add(cursor)
    const f = byId.get(cursor)
    if (!f) break
    rows.unshift(f)
    cursor = f.parent_id ?? null
  }
  return rows
}

/** 保留 D-081 的路径文案；同时供面包屑逐层点击复用 */
function folderPathOf(folders: LibraryFolder[], folderId: string | null | undefined): string {
  return folderPathRows(folders, folderId).map((f) => f.name).join(' / ')
}

export default function MaterialPicker({ visible, onClose, onSelect, title, subjectId }: Props) {
  const [docs, setDocs] = useState<LibraryDoc[]>([])
  /** 思傅 2026-11-17：资料选择要能看到文件夹，否则同名文件分不清 */
  const [folders, setFolders] = useState<LibraryFolder[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 重试计数器：变一次就重跑一次加载 effect（visible 不变也能刷新） */
  const [reloadKey, setReloadKey] = useState(0)
  /** D-086：只看本科目 / 看全部。题目未归类时恒为 all（无筛选条） */
  const [scope, setScope] = useState<'subject' | 'all'>(subjectId ? 'subject' : 'all')
  const [subjectName, setSubjectName] = useState('')
  /**
   * P-066：资料库文件夹浏览。null＝全部资料（保持 D-081 旧口径，默认不隐藏任何文件）；
   * ROOT_FOLDER＝未归类；其它＝该文件夹直属资料（不递归，和资料库页一致）。
   */
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null)
  const prevVisibleRef = useRef(false)

  // 每次重新打开都回到「本科目 + 全部资料」——上一次为找文件切到别的目录/科目，
  // 不该延续到下一道题（那等于把筛选悄悄失效）。
  useEffect(() => {
    if (visible && !prevVisibleRef.current) {
      setScope(subjectId ? 'subject' : 'all')
      setCurrentFolderId(null)
    }
    prevVisibleRef.current = visible
  }, [visible, subjectId])

  useEffect(() => {
    if (!visible) return
    if (!subjectId) return
    let cancelled = false
    // 科目名只为筛选条文案；取不到就退回「本科目」，不挡列表
    fetchSubjects()
      .then((list) => {
        if (cancelled) return
        const hit = list.find((s) => s.id === subjectId)
        if (hit?.name) setSubjectName(hit.name)
      })
      .catch(() => { /* 文案降级，不提示 */ })
    return () => { cancelled = true }
  }, [visible, subjectId])

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    setLoading(true)
    setError(null)
    const onlySubject = !!subjectId && scope === 'subject'
    ;(async () => {
      try {
        // 文件夹信息是辅助展示：拉取失败不能挡住选文件（老库可能没有该表）
        const [res, folderList] = await Promise.all([
          fetchLibrary({
            pageSize: 100,
            subjectId: onlySubject ? (subjectId as string) : undefined,
            folderId: currentFolderId ?? undefined,
          }),
          fetchLibraryFolders().catch((e) => {
            console.warn('资料库文件夹加载失败（不影响选文件）', e)
            return [] as LibraryFolder[]
          }),
        ])
        if (cancelled) return
        setDocs(res.list)
        setFolders(folderList)
      } catch (e) {
        if (cancelled) return
        console.error('资料库加载失败', e)
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [visible, reloadKey, scope, subjectId, currentFolderId])

  if (!visible) return null

  const enterFolder = (id: string | null) => setCurrentFolderId(id)
  /** 当前目录的直属子文件夹；根目录 id 恒为 null，不能把「未归类」当作文件夹的 parent */
  const childFolders = folders.filter(
    (f) => (f.parent_id ?? null) === (currentFolderId === ROOT_FOLDER ? '__root_no_child__' : currentFolderId),
  )
  const pathRows = folderPathRows(folders, currentFolderId)
  const emptyHint = subjectId && scope === 'subject'
    ? `${subjectName || '本科目'}下还没有资料\n可以点上方「全部资料」，或先到资料库给文件归属科目`
    : currentFolderId === ROOT_FOLDER
      ? '未归类里还没有资料\n点上方「全部资料」看所有文件'
      : currentFolderId
        ? '这个文件夹还没有资料\n点上方「全部资料」返回'
        : '资料库暂无内容\n先导入 PDF / Word / TXT，系统会自动归档到这里'

  return (
    <View
      className="fixed inset-0 flex items-end justify-center"
      // ⚠️ z-index 必须高于详情页底部「保存修改」悬浮条（inline zIndex: 100），
      // 否则弹窗被它压住，只能点到遮罩关不掉（思傅 2026-10-23 反馈）。
      // 用 inline style 而非 tailwind z-50：小程序里两种混用时以 inline 为准更稳妥。
      style={{ zIndex: 200, backgroundColor: 'rgba(40,36,30,0.45)' }}
      onClick={onClose}
    >
      <View
        className="w-full rounded-t-2xl bg-background"
        style={{ maxHeight: '70%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <View className="flex flex-row items-center justify-between px-4 py-3 border-b border-border">
          <Text className="block text-sm font-semibold text-foreground">{title || '从资料库选择'}</Text>
          <View className="block text-sm text-muted-foreground" onClick={onClose}>关闭</View>
        </View>

        {/* D-086：科目筛选。只有题目已归类时才出现；默认就停在本科目 */}
        {subjectId ? (
          <View className="flex flex-row items-center gap-2 px-4 py-2 border-b border-border">
            <View
              className="rounded-full px-3 py-1"
              style={{
                backgroundColor: scope === 'subject' ? BRAND : '#F4F1EA',
              }}
              onClick={() => setScope('subject')}
            >
              <Text className="block text-xs" style={{ color: scope === 'subject' ? BRAND_FOREGROUND : INK }}>
                仅{subjectName || '本科目'}
              </Text>
            </View>
            <View
              className="rounded-full px-3 py-1"
              style={{ backgroundColor: scope === 'all' ? BRAND : '#F4F1EA' }}
              onClick={() => setScope('all')}
            >
              <Text className="block text-xs" style={{ color: scope === 'all' ? BRAND_FOREGROUND : INK }}>
                全部资料
              </Text>
            </View>
            <Text className="block text-xs ml-1" style={{ color: '#8A7F72' }}>
              按科目归类显示
            </Text>
          </View>
        ) : null}

        {/* P-066：和资料库一致的文件夹浏览（面包屑 + 直属子文件夹），默认「全部资料」不隐藏旧文件 */}
        {folders.length > 0 ? (
          <View className="px-3 py-2 border-b border-border">
            <ScrollView scrollX style={{ whiteSpace: 'nowrap' }}>
              <View style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center' }}>
                <View
                  onClick={() => enterFolder(null)}
                  style={{ padding: '6px 12px', borderRadius: 8, backgroundColor: currentFolderId === null ? '#e8efe0' : '#f3f4f0' }}
                >
                  <Text className="block text-sm" style={{ color: INK }}>全部资料</Text>
                </View>
                {currentFolderId ? (
                  currentFolderId === ROOT_FOLDER ? (
                    <View style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center' }}>
                      <Text className="block text-sm text-muted-foreground" style={{ padding: '0 4px' }}>›</Text>
                      <View style={{ padding: '6px 12px', borderRadius: 8, backgroundColor: '#e8efe0' }}>
                        <Text className="block text-sm" style={{ color: INK }}>未归类</Text>
                      </View>
                    </View>
                  ) : (
                    pathRows.map((f) => (
                      <View key={f.id} style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center' }}>
                        <Text className="block text-sm text-muted-foreground" style={{ padding: '0 4px' }}>›</Text>
                        <View
                          onClick={() => enterFolder(f.id)}
                          style={{ padding: '6px 12px', borderRadius: 8, backgroundColor: f.id === currentFolderId ? '#e8efe0' : '#f3f4f0' }}
                        >
                          <Text className="block text-sm" style={{ color: INK }}>{f.name}</Text>
                        </View>
                      </View>
                    ))
                  )
                ) : null}
              </View>
            </ScrollView>
            {childFolders.length > 0 ? (
              <View className="mt-2 space-y-1">
                {childFolders.map((f) => (
                  <View
                    key={f.id}
                    className="flex flex-row items-center gap-2 rounded-xl border border-border px-3 py-2"
                    onClick={() => enterFolder(f.id)}
                  >
                    <Text className="flex-shrink-0" style={{ fontSize: 16 }}>📁</Text>
                    <Text className="flex-1 block text-sm text-foreground truncate">{f.name}</Text>
                    <Text className="block text-sm text-muted-foreground flex-shrink-0">›</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        <ScrollView scrollY style={{ maxHeight: '55vh' }}>
          {loading ? (
            <View className="py-10 flex items-center justify-center">
              <Text className="block text-sm text-muted-foreground">加载中…</Text>
            </View>
          ) : error ? (
            <View className="py-8 px-6">
              <Text className="block text-sm text-foreground text-center">加载失败：{error}</Text>
              <Text className="block text-xs text-muted-foreground text-center mt-3 leading-5">
                {'请依次确认：\n1. 电脑已开机且后端服务在运行（3001 端口）\n2. 手机与电脑连接同一 Wi-Fi\n3. 电脑 IP 若变动，请修改 .env.local 后重新编译'}
              </Text>
              <View className="flex items-center justify-center mt-4">
                <View
                  className="rounded-lg px-4 py-2"
                  style={{ backgroundColor: BRAND, color: BRAND_FOREGROUND }}
                  onClick={() => setReloadKey((k) => k + 1)}
                >
                  <Text className="block text-sm">重试</Text>
                </View>
              </View>
            </View>
          ) : docs.length === 0 ? (
            <View className="py-10 px-6 flex items-center justify-center">
              <Text className="block text-sm text-muted-foreground text-center">{emptyHint}</Text>
            </View>
          ) : (
            <View className="p-3">
              {docs.map((d) => {
                const folderPath = folderPathOf(folders, d.folder_id)
                return (
                  <View
                    key={d.id}
                    className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2"
                    onClick={() => { onSelect(d); onClose() }}
                  >
                    <View className="w-9 h-9 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
                      <FileText size={18} color={INK} />
                    </View>
                    <View className="flex-1 min-w-0">
                      <Text className="block text-sm text-foreground truncate">{d.name}</Text>
                      <Text className="block text-xs text-muted-foreground mt-1">
                        {/pdf/i.test(d.mime_type || '') ? 'PDF' : '资料'} · {formatTime(d.created_at)}
                      </Text>
                      {folderPath ? (
                        <Text className="block text-xs mt-1 truncate" style={{ color: BRAND_TEXT }}>
                          文件夹：{folderPath}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                )
              })}
            </View>
          )}
        </ScrollView>
      </View>
    </View>
  )
}
