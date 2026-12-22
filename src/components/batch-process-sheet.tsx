import { View, Text, ScrollView, Image as TaroImage } from '@tarojs/components'
import { useState } from 'react'
import { Check } from 'lucide-react-taro'
import { Input } from '@/components/ui/input'
import { BRAND_TEXT, BRAND_FOREGROUND } from '@/lib/theme'
import { getSafeAreaInsets } from '@/lib/safe-area'
import { fetchBatchImagesPreview, uploadFile } from '@/services/api'
import PagePreviewViewer from '@/components/page-preview-viewer'

/** D-261：与后端 `PROCESS_PRESETS` 同口径（server/src/library/library-batch-process.service.ts） */
export type ProcessPreset = 'brighten' | 'enhance' | 'gray' | 'bw'

/** 思傅 2B：默认增亮；标签与图片编辑器改基画面模式一致（D-263 按「增强并锐化 / 增亮 / 灰度 / 黑白」展示） */
export const PROCESS_PRESET_OPTIONS: Array<{ value: ProcessPreset; label: string; hint: string }> = [
  { value: 'enhance', label: '增强并锐化', hint: '彩色 · 锐化' },
  { value: 'brighten', label: '增亮', hint: '偏暗 / 阴影' },
  { value: 'gray', label: '灰度', hint: '去色 · 留层次' },
  { value: 'bw', label: '黑白', hint: '文档 · 最清晰' },
]

export const DEFAULT_PROCESS_PRESET: ProcessPreset = 'brighten'

/** D-263：弹层内预览快照（用于「回退」回到上一个预览效果） */
interface PreviewSnapshot {
  preset: ProcessPreset
  pageCount: number
  /** D-280：editedPath = 在预览里对该页旋转/裁剪/调整后的本地成品；确认时上传覆盖该页 */
  pages: Array<{ page: number; url: string; editedPath?: string }>
}

interface Props {
  /** 选中的图片资料 id（已按名称自然序排好：数组顺序就是 PDF 页序） */
  docIds: string[]
  /** 成品名（受控） */
  name: string
  onNameChange: (v: string) => void
  /** 提交最终「替换原图」任务中 */
  busy: boolean
  /** 提交中的阶段文案（只给文字，不给假百分比） */
  stage?: string
  /** 上次提交失败的可读原因 */
  error?: string
  onCancel: () => void
  /** D-280：pageKeys = 预览里手动调整过的页（0 基页序 → 已上传临时成品页 key） */
  onConfirm: (preset: ProcessPreset, pageKeys?: Array<{ index: number; key: string }>) => void
}

/**
 * D-263：资料库多图合成弹层（替代 D-261 的一次性弹层）。
 *
 * 流程：选图片 → 弹层「开始合成」→ **不退出弹层**，显示合成后的前 5 页缩略图 →
 * 下方「批量编辑」四档（增强并锐化 / 增亮 / 灰度 / 黑白）→「预览效果」重新生成前 5 页预览
 * → 不满意可「回退」到上一步（客户端快照栈，不写库）→「完成并替换原图」才提交异步任务，
 * 生成整份 PDF 并替换所选原图（1B）。
 *
 * 与 SubjectPickerSheet 同模式：页内自定义底部弹层（遮罩 + rounded-t-2xl + z 200 +
 * stopPropagation），不用原生 actionSheet 链（真机二级会被吞）。
 * 预览请求只读（`POST /api/library/batch-preview`，只处理后 5 页/渲染前 5 页），
 * 不改原图不删原图；取消/关闭不会产生任何副作用。
 *
 * ⚠️ Taro 红线：交互元素用 View（Text 不绑 onClick）；图标 color 用 theme 常量。
 */
export default function BatchProcessSheet({
  docIds, name, onNameChange, busy, stage, error, onCancel, onConfirm,
}: Props) {
  const count = docIds.length
  // 默认档固定增亮（思傅 2B）；组件每次打开重新挂载 ⇒ 初值即默认档
  const [pendingPreset, setPendingPreset] = useState<ProcessPreset>(DEFAULT_PROCESS_PRESET)
  const [history, setHistory] = useState<PreviewSnapshot[]>([])
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  /** D-280：确认前把手动调整过的页图上传为临时对象 */
  const [preparing, setPreparing] = useState(false)
  /** D-280：点开缩略图进入的全屏查看/调整器（下标对应当前快照 pages；null = 关闭） */
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)

  const current = history.length ? history[history.length - 1] : null
  const busyAll = busy || previewBusy || preparing
  const shownError = previewError || error

  const presetLabel = (p: ProcessPreset) =>
    PROCESS_PRESET_OPTIONS.find((o) => o.value === p)?.label || p

  /** 生成预览：append=true 时把新结果压入快照栈（供回退），同档重复预览只刷新栈顶 */
  const runPreview = async (preset: ProcessPreset, append: boolean) => {
    if (busyAll) return
    setPreviewBusy(true)
    setPreviewError('')
    try {
      const r = await fetchBatchImagesPreview({ doc_ids: docIds, preset })
      const snap: PreviewSnapshot = {
        preset,
        pageCount: r.page_count,
        pages: r.pages.map((p) => ({ page: p.page, url: p.url })),
      }
      setHistory((prev) => {
        if (!append) return [snap]
        if (prev.length && prev[prev.length - 1].preset === preset) {
          const next = [...prev]
          next[next.length - 1] = snap
          return next
        }
        return [...prev, snap]
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : '请重试'
      setPreviewError(msg.slice(0, 100))
    } finally {
      setPreviewBusy(false)
    }
  }

  /** 回退：先撤销未预览的选择；再弹出上一个预览快照；只剩初始预览时撤销回到「开始合成」前 */
  const handleUndo = () => {
    if (busyAll || !current) return
    if (pendingPreset !== current.preset) {
      setPendingPreset(current.preset)
      return
    }
    if (history.length > 1) {
      const next = history.slice(0, -1)
      setHistory(next)
      setPendingPreset(next[next.length - 1].preset)
    } else {
      setHistory([])
      setPendingPreset(DEFAULT_PROCESS_PRESET)
    }
  }

  /** D-280：点缩略图 → 全屏查看该组预览页（可左右滑动），并可在单页上旋转/裁剪/调整 */
  const openViewer = (page: number) => {
    if (!current || busyAll) return
    const idx = current.pages.findIndex((p) => p.page === page)
    if (idx >= 0) setViewerIndex(idx)
  }

  /** D-280：单页编辑结果写回当前快照的该页（只改展示与提交覆盖，不改预设/其他页） */
  const handlePageEdited = (page: number, localPath: string) => {
    setHistory((prev) => {
      if (!prev.length) return prev
      const next = [...prev]
      const top = next[next.length - 1]
      next[next.length - 1] = {
        ...top,
        pages: top.pages.map((p) => (p.page === page ? { ...p, editedPath: localPath } : p)),
      }
      return next
    })
  }

  /**
   * D-280：完成并替换原图——有手动调整页则先逐张上传（purpose=temp），把 key 交给任务覆盖该页；
   * 未调整的页后端仍按所选预设统一生成。上传失败留在弹层里如实提示，不提交任务。
   */
  const handleConfirmClick = async () => {
    if (busyAll) return
    const edited = current ? current.pages.filter((p) => p.editedPath) : []
    if (!edited.length) { onConfirm(pendingPreset); return }
    setPreparing(true)
    setPreviewError('')
    try {
      const pageKeys: Array<{ index: number; key: string }> = []
      for (const p of edited) {
        const up = await uploadFile(p.editedPath as string, { purpose: 'temp' })
        if (!up?.key) throw new Error('上传返回缺少 key')
        pageKeys.push({ index: p.page - 1, key: up.key })
      }
      onConfirm(pendingPreset, pageKeys)
    } catch (e) {
      const msg = e instanceof Error ? e.message : '请重试'
      setPreviewError(`手动调整页上传失败：${msg.slice(0, 60)}`)
    } finally {
      setPreparing(false)
    }
  }

  const rowClass = (active: boolean) =>
    `flex flex-row items-center gap-3 rounded-xl border px-3 py-3 mb-2 ${active ? 'border-brand-line bg-brand-soft' : 'border-border'}`

  const warningText = `开始时只生成前 5 页合成预览，不改动原图；点「完成并替换原图」后会生成一份新 PDF，并替换所选的 ${count} 张图片——原图不再保留。`

  return (
    <View
      className="fixed inset-0 flex items-end justify-center"
      style={{ zIndex: 200, backgroundColor: 'rgba(40,36,30,0.45)' }}
      onClick={() => { if (!busy) onCancel() }}
    >
      <View
        className="w-full rounded-t-2xl bg-background"
        style={{ maxHeight: '88vh', paddingBottom: getSafeAreaInsets().bottom }}
        onClick={(e) => e.stopPropagation()}
      >
        <View className="flex flex-row items-center justify-between px-4 py-3 border-b border-border">
          <Text className="block text-sm font-semibold text-foreground">
            {current ? '合成预览与批量编辑' : '处理并合成 PDF'}
          </Text>
          <View
            className="block text-sm text-muted-foreground px-2 py-1"
            style={{ opacity: busy ? 0.4 : 1 }}
            onClick={() => { if (!busy) onCancel() }}
          >
            取消
          </View>
        </View>

        <ScrollView scrollY style={{ maxHeight: '66vh' }}>
          <View className="p-4">
            <Text className="block text-sm text-muted-foreground mb-3">
              选中 {count} 张图片，按名称顺序一图一页合成一份 PDF（最多 20 张）
            </Text>

            <View className="flex flex-row items-center gap-2 rounded-xl bg-muted px-3 h-10 mb-3">
              <Text className="block text-sm text-muted-foreground">名称</Text>
              <Input
                className="flex-1 text-sm bg-transparent"
                value={name}
                placeholder="成品文件名"
                placeholderClass="text-muted-foreground"
                onInput={(e) => onNameChange(e.detail.value)}
              />
            </View>

            <View className="rounded-xl px-3 py-2 mb-3" style={{ backgroundColor: '#fff7e8' }}>
              <Text className="block text-sm" style={{ color: '#8A5A12' }}>{warningText}</Text>
            </View>

            {current ? (
              <View>
                <View className="flex flex-row items-center justify-between mb-2">
                  <Text className="block text-sm font-medium text-foreground">
                    合成预览（前 {current.pages.length} 页）
                  </Text>
                  <Text className="block text-sm text-muted-foreground">共 {current.pageCount} 页</Text>
                </View>
                <Text className="block text-sm text-muted-foreground mb-2">
                  点缩略图可放大查看；旋转 / 裁剪 / 调整会写入最终 PDF（未调整的页仍按所选效果）
                </Text>
                <View className="flex flex-row flex-wrap mb-2">
                  {current.pages.map((t) => (
                    <View
                      key={t.page}
                      style={{ width: '33.33%', paddingRight: 6, paddingBottom: 8 }}
                      onClick={() => openViewer(t.page)}
                    >
                      <View
                        className="rounded-lg overflow-hidden"
                        style={{ border: `1px solid ${t.editedPath ? BRAND_TEXT : '#ece8e0'}`, backgroundColor: '#f3f4f0' }}
                      >
                        <TaroImage src={t.editedPath || t.url} mode="aspectFit" style={{ width: '100%', height: 108 }} />
                      </View>
                      <Text
                        className="block text-sm text-center mt-1"
                        style={{ color: t.editedPath ? BRAND_TEXT : undefined }}
                      >
                        第 {t.page} 页{t.editedPath ? ' · 已调整' : ''}
                      </Text>
                    </View>
                  ))}
                </View>
                {current.pageCount > current.pages.length ? (
                  <Text className="block text-sm text-muted-foreground mb-3">
                    这里先预览前 {current.pages.length} 页；完成后全部 {current.pageCount} 页都会按所选效果生成。
                  </Text>
                ) : (
                  <View className="mb-1" />
                )}

                <Text className="block text-sm text-muted-foreground mb-2">
                  批量编辑（点选效果后点「预览效果」查看前 5 页）
                </Text>
                {PROCESS_PRESET_OPTIONS.map((opt) => {
                  const active = opt.value === pendingPreset
                  const isCurrent = opt.value === current.preset
                  return (
                    <View
                      key={opt.value}
                      className={rowClass(active)}
                      onClick={() => { if (!busyAll) setPendingPreset(opt.value) }}
                    >
                      <Text className={`block flex-1 text-sm ${active ? 'text-brand-text font-medium' : 'text-foreground'}`}>
                        {opt.label}
                      </Text>
                      <Text className="block text-sm text-muted-foreground">{isCurrent ? '当前预览' : opt.hint}</Text>
                      {active ? <Check size={16} color={BRAND_TEXT} /> : null}
                    </View>
                  )
                })}

                <View className="flex flex-row gap-2 mb-3">
                  <View
                    className="flex-1 h-10 rounded-xl bg-brand-soft border border-brand-line flex flex-row items-center justify-center"
                    style={{ opacity: busyAll ? 0.5 : 1 }}
                    onClick={() => { if (!busyAll) void runPreview(pendingPreset, true) }}
                  >
                    <Text className="block text-sm text-brand-text">
                      {previewBusy ? '正在生成预览…' : '预览效果'}
                    </Text>
                  </View>
                  <View
                    className="flex-1 h-10 rounded-xl bg-muted flex flex-row items-center justify-center"
                    style={{ opacity: busyAll ? 0.5 : 1 }}
                    onClick={handleUndo}
                  >
                    <Text className="block text-sm text-foreground">回退</Text>
                  </View>
                </View>

                <Text className="block text-sm text-muted-foreground mb-2">
                  将按「{presetLabel(pendingPreset)}」生成全部 {current.pageCount} 页
                  {pendingPreset !== current.preset ? '（该效果尚未预览，可先点「预览效果」）' : ''}
                </Text>

                {busy && (
                  <Text className="block text-sm text-muted-foreground text-center mb-2">
                    {stage || '正在处理…'}
                  </Text>
                )}
                {!!shownError && !busy && (
                  <Text className="block text-sm text-center mb-2" style={{ color: '#c0392b' }}>{shownError}</Text>
                )}

                <View
                  className="flex flex-row items-center justify-center h-11 rounded-xl bg-brand"
                  style={{ opacity: busyAll ? 0.55 : 1 }}
                  onClick={() => { if (!busyAll) void handleConfirmClick() }}
                >
                  <Text className="block text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>
                    {busy ? '处理中…' : preparing ? '正在上传调整页…' : '完成并替换原图'}
                  </Text>
                </View>
                <Text className="block text-sm text-muted-foreground text-center mt-2">
                  一次最多 20 张；完成前不会改动原图
                </Text>
              </View>
            ) : (
              <View>
                {previewBusy && (
                  <Text className="block text-sm text-muted-foreground text-center mb-2">
                    正在合成并生成前 5 页预览（不改动原图）…
                  </Text>
                )}
                {!!shownError && !previewBusy && (
                  <Text className="block text-sm text-center mb-2" style={{ color: '#c0392b' }}>{shownError}</Text>
                )}
                <View
                  className="flex flex-row items-center justify-center h-11 rounded-xl bg-brand"
                  style={{ opacity: busyAll ? 0.55 : 1 }}
                  onClick={() => { if (!busyAll) void runPreview(pendingPreset, false) }}
                >
                  <Text className="block text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>
                    {previewBusy ? '正在合成预览…' : '开始合成'}
                  </Text>
                </View>
                <Text className="block text-sm text-muted-foreground text-center mt-2">
                  先合成前 5 页预览（默认增亮），下方再选批量编辑效果；确认前不改动原图
                </Text>
              </View>
            )}
          </View>
        </ScrollView>

        {/* D-280：点开缩略图的全屏查看/单页调整器（吞掉冒泡，避免点遮罩关掉整个弹层） */}
        {viewerIndex !== null && current && (
          <View onClick={(e) => e.stopPropagation?.()}>
            <PagePreviewViewer
              visible
              pages={current.pages.map((p) => ({ page: p.page, src: p.editedPath || p.url }))}
              index={viewerIndex}
              onIndexChange={setViewerIndex}
              onClose={() => setViewerIndex(null)}
              onEdited={handlePageEdited}
            />
          </View>
        )}
      </View>
    </View>
  )
}
