import { useEffect, useRef, useState } from 'react'
import Taro, { useRouter, useDidShow } from '@tarojs/taro'
import { View, Text, Image as TaroImage, ScrollView } from '@tarojs/components'
import { Check } from 'lucide-react-taro'
import { Button } from '@/components/ui/button'
import { HelpEntry } from '@/components/help-entry'
import { Textarea } from '@/components/ui/textarea'
import { PROCESS_PRESET_OPTIONS, type ProcessPreset } from '@/components/batch-process-sheet'
import PagePreviewViewer from '@/components/page-preview-viewer'
import { useCaret, type Caret } from '@/utils/use-caret'
import { BRAND_TEXT, DANGER, INK } from '@/lib/theme'
import { guardPolicy } from '@/services/policy-gate'
import { guardPrivacy } from '@/utils/privacy'
import {
  uploadFile,
  editPdfFile,
  fetchPdfPageThumbs,
  fetchDocxStructure,
  editDocxFile,
  type EditSource,
  type DocStructurePayload,
  type DocEditOpPayload,
} from '@/services/api'
import { copyToClipboard, peekClipboard, takeClipboard } from '@/lib/doc-clipboard'
import { logImageEntry } from '@/lib/image-entry-log'
import { useFontScaleClass } from '@/services/font-scale'

/**
 * P-042：资料文件内容编辑页（PDF 加/删页 + Word 保真改写）。
 *
 * 🔴 平台约束（思傅拍板）：微信读不到系统剪贴板、无富文本组件 ⇒
 *    文字用整段复制 + 光标处粘贴；图片用选择/删除块。非所见即所得。
 * 🔴 写回策略：覆盖原文件（旧对象 GC 回收）；失败不动原文件（fail-closed）。
 */

interface ParaState {
  id: string
  text: string
  imageIds: string[]
}

interface AddedImage {
  key: string
  path: string
}

/** D-262：删除页每次加载的缩略图张数（3 列 × 2 行） */
const PDF_THUMB_BATCH = 6

/** D-263：批量编辑（整份 PDF）一次最多处理 20 页（与 D-261 3A 同口径） */
const MAX_BATCH_PAGES = 20

/** D-263：批量编辑预览先看前 5 页 */
const BATCH_PREVIEW_PAGES = 5

export default function DocEditorPage() {
  // P-063 P2：文档编辑页也挂大字模式（此前漏挂，年长家长在这里看正文最小）
  const fontClass = useFontScaleClass()
  const router = useRouter()
  const source = (router.params.source === 'document' ? 'document' : 'library') as EditSource
  const docId = router.params.doc_id || ''
  const name = decodeURIComponent(router.params.name || '未命名')
  const kind: 'pdf' | 'docx' = router.params.kind === 'docx' ? 'docx' : 'pdf'

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  // PDF 态
  const [pdfPages, setPdfPages] = useState(0)
  const [removedPages, setRemovedPages] = useState<number[]>([])
  const [addedImages, setAddedImages] = useState<AddedImage[]>([])
  // D-262：删除页缩略图（点「删除页」后加载前 6 页，可继续加载后续页）
  const [thumbs, setThumbs] = useState<Array<{ page: number; url: string }>>([])
  const [thumbsOpen, setThumbsOpen] = useState(false)
  const [thumbsLoading, setThumbsLoading] = useState(false)
  // D-263：批量编辑（原「统一编辑」并入编辑内容页）——选择预设 → 预览前 5 页 → 回退 → 保存时应用
  const [batchPreset, setBatchPreset] = useState<ProcessPreset | null>(null)
  // D-280：pages[].editedPath = 预览里对该页旋转/裁剪/调整后的本地成品；保存时上传覆盖该页
  const [batchHistory, setBatchHistory] = useState<
    Array<{ preset: ProcessPreset; pages: Array<{ page: number; url: string; editedPath?: string }> }>
  >([])
  const [batchBusy, setBatchBusy] = useState(false)
  /** D-280：点开预览缩略图进入的全屏查看/单页调整器（下标对应当前预览快照 pages） */
  const [batchViewerIndex, setBatchViewerIndex] = useState<number | null>(null)
  const currentBatch = batchHistory.length ? batchHistory[batchHistory.length - 1] : null
  // Word 态
  const [paras, setParas] = useState<ParaState[]>([])
  const [images, setImages] = useState<DocStructurePayload['images']>([])
  const [removedImages, setRemovedImages] = useState<string[]>([])
  const [clipLabel, setClipLabel] = useState('')
  const caretRefs = useRef<Map<string, Caret>>(new Map())
  const textRefs = useRef<Map<string, string>>(new Map())

  const flash = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2200)
  }

  useDidShow(() => {
    if (!docId) { setError('缺少文档参数'); return }
    if (kind === 'docx') void loadDocx()
    // PDF 页数由后端编辑结果回传（structure 只对 docx），进入时不预取
  })

  const loadDocx = async () => {
    setBusy(true); setError('')
    try {
      const s = await fetchDocxStructure(source, docId)
      setParas(s.paragraphs.map((p) => ({ id: p.id, text: p.text, imageIds: p.imageIds })))
      setImages(s.images)
    } catch (e) {
      setError((e as Error).message || '解析文档失败')
    } finally {
      setBusy(false)
    }
  }

  /** 选图 → purpose=temp 上传 → 加入待追加/待插入列表（不建资料库条目） */
  const chooseImages = async (target: 'pdf' | 'docx') => {
    if (busy) return
    if (!(await guardPolicy('选择图片'))) return
    if (!(await guardPrivacy('选择图片'))) return
    try {
      // P0-1：这些图会进 PDF/Word 打印 ⇒ 取原图（微信默认给压缩图，打印会发虚）。
      const res = await Taro.chooseMedia({
        count: 9,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['original'],
      })
      const files = (res.tempFiles || []).filter((f) => f.fileType === 'image')
      // B-1：打印轨入口尺寸取证（PDF/Word 加图，验证 sizeType=original 实际到手多大）
      void logImageEntry('print', `doc-editor/${target}`, files, 'original')
      for (const f of files) {
        const up = await uploadFile(f.tempFilePath, { purpose: 'temp' })
        if (target === 'pdf') setAddedImages((prev) => [...prev, { key: up.key, path: up.url || f.tempFilePath }])
        else {
          // Word：作为新图片块追加（ops 在保存时统一提交）
          setAddedImages((prev) => [...prev, { key: up.key, path: up.url || f.tempFilePath }])
        }
      }
      flash(`已添加 ${files.length} 张图片`)
    } catch (e) {
      flash('选图或上传失败')
    }
  }

  /**
   * D-262：加载 PDF 页面缩略图。startPage 为 0 基起点；append=true 时接在已有列表后。
   * 后端按 source + doc_id 自行取文件（user_id 隔离），只读不改原 PDF。
   */
  const loadPdfThumbs = async (startPage: number, append: boolean) => {
    if (thumbsLoading) return
    setThumbsLoading(true); setError('')
    try {
      const r = await fetchPdfPageThumbs({
        source, doc_id: docId, start_page: startPage, max_pages: PDF_THUMB_BATCH,
      })
      setPdfPages(r.page_count)
      setThumbs((prev) => {
        if (!append) return r.pages.map((p) => ({ page: p.page, url: p.url }))
        const seen = new Set(prev.map((p) => p.page))
        return [...prev, ...r.pages.filter((p) => !seen.has(p.page)).map((p) => ({ page: p.page, url: p.url }))]
      })
      setThumbsOpen(true)
    } catch (e) {
      setError((e as Error).message || '页面缩略图加载失败')
    } finally {
      setThumbsLoading(false)
    }
  }

  const toggleRemovePage = (page: number) => {
    const idx = page - 1
    setRemovedPages((prev) => (prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]))
  }

  /**
   * D-263：批量编辑预览——只读接口 `pdf-page-thumbs` 带 preset，对渲染页套同一预设后返回前 5 页缩略图。
   * 不改原文件；每次预览压入快照栈（同档重复预览只刷新栈顶），供「回退」逐步回退。
   */
  const batchPreview = async (preset: ProcessPreset) => {
    if (batchBusy || busy) return
    setBatchBusy(true); setError('')
    setBatchViewerIndex(null)
    try {
      const r = await fetchPdfPageThumbs({
        source, doc_id: docId, start_page: 0, max_pages: BATCH_PREVIEW_PAGES, preset,
      })
      setPdfPages(r.page_count)
      setBatchHistory((prev) => {
        const snap = { preset, pages: r.pages.map((p) => ({ page: p.page, url: p.url })) }
        if (prev.length && prev[prev.length - 1].preset === preset) {
          const next = [...prev]
          next[next.length - 1] = snap
          return next
        }
        return [...prev, snap]
      })
    } catch (e) {
      setError((e as Error).message || '预览失败，请重试')
    } finally {
      setBatchBusy(false)
    }
  }

  /** D-263：回退——先撤销未预览的档位选择；再弹出上一个预览快照；没有快照则清空批量编辑 */
  const handleBatchUndo = () => {
    if (batchBusy || busy) return
    if (batchPreset !== null && currentBatch && batchPreset !== currentBatch.preset) {
      setBatchPreset(currentBatch.preset)
      return
    }
    if (batchHistory.length > 1) {
      const next = batchHistory.slice(0, -1)
      setBatchHistory(next)
      setBatchPreset(next[next.length - 1].preset)
    } else {
      setBatchHistory([])
      setBatchPreset(null)
    }
  }

  /** D-280：点缩略图 → 全屏查看该组预览页（可左右滑动），并可在单页上旋转/裁剪/调整 */
  const openBatchViewer = (page: number) => {
    if (!currentBatch || batchBusy || busy) return
    const idx = currentBatch.pages.findIndex((p) => p.page === page)
    if (idx >= 0) setBatchViewerIndex(idx)
  }

  /** D-280：单页编辑结果写回当前预览快照的该页 */
  const handleBatchPageEdited = (page: number, localPath: string) => {
    setBatchHistory((prev) => {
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

  /** PDF 保存：追加图片 → 删页 →（D-263）批量编辑，顺序提交；全部成功后更新页数/清理状态 */
  const savePdf = async () => {
    if (!addedImages.length && !removedPages.length && !batchPreset) { flash('没有改动'); return }
    if (batchPreset && pdfPages > 0) {
      const predicted = pdfPages + addedImages.length - removedPages.length
      if (predicted > MAX_BATCH_PAGES) {
        setError(`批量编辑一次最多 ${MAX_BATCH_PAGES} 页，保存后共 ${predicted} 页，请先减少页数`)
        return
      }
    }
    setBusy(true); setError('')
    try {
      let last = { before: 0, after: 0 }
      if (addedImages.length) {
        last = await editPdfFile({ source, doc_id: docId, op: 'append', keys: addedImages.map((x) => x.key) })
      }
      if (removedPages.length) {
        // 删页索引基于"追加后"的页序：追加在末尾，原页索引不变，可直接用
        last = await editPdfFile({ source, doc_id: docId, op: 'remove', page_indexes: removedPages })
      }
      if (batchPreset) {
        // 放在追加/删除之后：整份成品 PDF（含追加页、已删页之后）统一套预设
        // D-280：预览里手动调整过的单页 → 上传 temp 并把 key 交给后端覆盖该页（未改的页仍按预设）
        const editedPages = (currentBatch?.pages || []).filter((p) => p.editedPath)
        let pageKeys: Array<{ index: number; key: string }> | undefined
        if (editedPages.length) {
          const keys: Array<{ index: number; key: string }> = []
          for (const p of editedPages) {
            const origIdx = p.page - 1
            // 同一保存里先删页会让页序左移：被删掉的页不提交，其余按删页后的新下标重算
            if (removedPages.includes(origIdx)) continue
            const shift = removedPages.filter((x) => x < origIdx).length
            const up = await uploadFile(p.editedPath as string, { purpose: 'temp' })
            if (!up?.key) throw new Error('手动调整页上传失败，请重试')
            keys.push({ index: origIdx - shift, key: up.key })
          }
          if (keys.length) pageKeys = keys
        }
        last = await editPdfFile({
          source, doc_id: docId, op: 'preset', preset: batchPreset,
          ...(pageKeys ? { page_keys: pageKeys } : {}),
        })
      }
      setPdfPages(last.after)
      setAddedImages([]); setRemovedPages([])
      setBatchPreset(null); setBatchHistory([]); setBatchViewerIndex(null)
      // D-262：页数/页序已变，已展开的缩略图重拉第一页起（旧缩略图对应的页序已失效）
      if (thumbsOpen) void loadPdfThumbs(0, false)
      flash('已保存（覆盖原文件）')
    } catch (e) {
      setError((e as Error).message || '保存失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  /** Word 保存：把段落文本差异 + 删图 + 加图 收成 ops 一次提交 */
  const saveDocx = async () => {
    setBusy(true); setError('')
    try {
      const ops: DocEditOpPayload[] = []
      paras.forEach((p) => {
        const live = textRefs.current.get(p.id)
        if (live !== undefined && live !== p.text) ops.push({ op: 'replace_text', paragraph_id: p.id, text: live })
      })
      removedImages.forEach((image_id) => ops.push({ op: 'remove_image', image_id }))
      addedImages.forEach((x) => ops.push({ op: 'add_image', key: x.key }))
      if (!ops.length) { flash('没有改动'); setBusy(false); return }
      const r = await editDocxFile({ source, doc_id: docId, ops })
      flash(`已保存 ${r.applied} 处改动（覆盖原文件）`)
      await loadDocx()
      setRemovedImages([]); setAddedImages([])
      textRefs.current.clear()
    } catch (e) {
      setError((e as Error).message || '保存失败，原文件未改动')
    } finally {
      setBusy(false)
    }
  }

  /** 整段复制 */
  const copyPara = (id: string) => {
    const text = textRefs.current.get(id) ?? paras.find((p) => p.id === id)?.text ?? ''
    copyToClipboard({ kind: 'text', text })
    setClipLabel(`已复制：${text.slice(0, 12)}${text.length > 12 ? '…' : ''}`)
  }

  /** 粘贴到指定段落的光标处（无光标则追加末尾） */
  const pasteInto = (id: string) => {
    const clip = peekClipboard()
    if (!clip) { flash('剪贴板是空的'); return }
    if (clip.kind === 'text') {
      const caret = caretRefs.current.get(id)
      const cur = textRefs.current.get(id) ?? paras.find((p) => p.id === id)?.text ?? ''
      const pos = Math.max(0, Math.min(cur.length, caret?.position(cur.length) ?? cur.length))
      const next = cur.slice(0, pos) + clip.text + cur.slice(pos)
      textRefs.current.set(id, next)
      setParas((prev) => prev.map((p) => (p.id === id ? { ...p, text: next } : p)))
      caret?.request(pos + clip.text.length, next)
      caret?.refocus()
      setClipLabel('')
    } else {
      // 图片粘贴：作为新图块加入待保存列表
      setAddedImages((prev) => [...prev, { key: clip.key, path: '' }])
      takeClipboard()
      setClipLabel('')
      flash('图片已粘贴，保存后写入文档')
    }
  }

  const copyImage = (key: string) => {
    copyToClipboard({ kind: 'image', key })
    setClipLabel('已复制图片')
  }

  const addParagraph = () => {
    const id = `new_${Date.now()}`
    const next = { id, text: '', imageIds: [] }
    textRefs.current.set(id, '')
    setParas((prev) => [...prev, next])
  }

  return (
    <View className={`min-h-screen bg-background flex flex-col ${fontClass}`} style={{ height: '100vh' }}>
      <View className="flex flex-row items-center px-4 py-3" style={{ borderBottom: '1px solid #ece8e0' }}>
        <View className="px-2 py-1" onClick={() => Taro.navigateBack()}>
          <Text className="block text-base" style={{ color: BRAND_TEXT }}>返回</Text>
        </View>
        <Text className="block text-base font-medium flex-1 text-center">{kind === 'pdf' ? '编辑 PDF' : '编辑 Word'}</Text>
        {/* D-276：帮助入口并入标题行右侧（不单独占行，D-275 布局约束） */}
        <HelpEntry topic="library" compact />
      </View>

      <ScrollView scrollY style={{ flex: 1, minHeight: 0, padding: '12px 16px 120px' }}>
        <Text className="block text-sm text-muted-foreground mb-3">{name} · {source === 'document' ? '导出产物' : '资料库'} · 改动将覆盖原文件</Text>
        {/* 2026-11-21：保真边界诚实告知——覆盖式写回不可撤销，复杂 Word 首次编辑建议先留原件 */}
        <Text className="block text-sm mb-3" style={{ color: DANGER }}>保存会直接覆盖原文件且不可撤销，重要文件建议先另存一份再编辑。</Text>
        {error ? <Text className="block text-sm mb-3" style={{ color: DANGER }}>{error}</Text> : null}

        {kind === 'pdf' ? (
          <View>
            <Text className="block text-sm text-foreground mb-3">当前页数：{pdfPages || '—'}</Text>

            {/* D-263：批量编辑（原「统一编辑」并入编辑内容，更名批量编辑，作为第一个功能） */}
            <View className="rounded-xl border border-border p-4 mb-4">
              <Text className="block text-sm text-foreground mb-1">批量编辑</Text>
              <Text className="block text-sm text-muted-foreground mb-3">
                整份 PDF 逐页套同一种效果（一次最多 {MAX_BATCH_PAGES} 页）；选好后点「预览效果」查看前 5 页，不满意可回退。
              </Text>
              {PROCESS_PRESET_OPTIONS.map((opt) => {
                const active = batchPreset === opt.value
                const isCurrent = currentBatch?.preset === opt.value
                return (
                  <View
                    key={opt.value}
                    className={`flex flex-row items-center gap-3 rounded-xl border px-3 py-3 mb-2 ${active ? 'border-brand-line bg-brand-soft' : 'border-border'}`}
                    onClick={() => { if (!busy && !batchBusy) setBatchPreset(opt.value) }}
                  >
                    <Text className={`block flex-1 text-sm ${active ? 'text-brand-text font-medium' : 'text-foreground'}`}>
                      {opt.label}
                    </Text>
                    <Text className="block text-xs text-muted-foreground">{isCurrent ? '当前预览' : opt.hint}</Text>
                    {active ? <Check size={16} color={BRAND_TEXT} /> : null}
                  </View>
                )
              })}
              <View className="flex flex-row gap-2 mb-2">
                <Button
                  className="flex-1 h-10 rounded-xl"
                  disabled={busy || batchBusy}
                  onClick={() => {
                    if (!batchPreset) { flash('请先选择一种批量编辑效果'); return }
                    void batchPreview(batchPreset)
                  }}
                >
                  <Text className="block text-sm text-brand-foreground">{batchBusy ? '正在生成预览…' : '预览效果'}</Text>
                </Button>
                <Button className="flex-1 h-10 rounded-xl" disabled={busy || batchBusy} onClick={handleBatchUndo}>
                  <Text className="block text-sm text-brand-foreground">回退</Text>
                </Button>
              </View>
              {currentBatch ? (
                <View className="mt-2">
                  <Text className="block text-sm text-muted-foreground mb-2">
                    预览效果（前 {currentBatch.pages.length} 页）· 保存时应用到全部页面
                  </Text>
                  <Text className="block text-xs text-muted-foreground mb-2">
                    点缩略图可放大查看；旋转 / 裁剪 / 调整会写入最终 PDF（未改的页仍按所选效果）
                  </Text>
                  <View className="flex flex-row flex-wrap">
                    {currentBatch.pages.map((t) => (
                      <View
                        key={t.page}
                        style={{ width: '33.33%', paddingRight: 6, paddingBottom: 8 }}
                        onClick={() => openBatchViewer(t.page)}
                      >
                        <View
                          className="rounded-lg overflow-hidden"
                          style={{ border: `1px solid ${t.editedPath ? BRAND_TEXT : '#ece8e0'}`, backgroundColor: '#f3f4f0' }}
                        >
                          <TaroImage src={t.editedPath || t.url} mode="aspectFit" style={{ width: '100%', height: 110 }} />
                        </View>
                        <Text
                          className="block text-xs text-center mt-1"
                          style={{ color: t.editedPath ? BRAND_TEXT : undefined }}
                        >
                          第 {t.page} 页{t.editedPath ? ' · 已调整' : ''}
                        </Text>
                      </View>
                    ))}
                  </View>
                  {pdfPages > currentBatch.pages.length ? (
                    <Text className="block text-xs text-muted-foreground mb-1">
                      这里只预览前 {currentBatch.pages.length} 页；保存后全部 {pdfPages} 页都会按此效果生成。
                    </Text>
                  ) : null}
                </View>
              ) : null}
              <Text className="block text-xs mt-1" style={{ color: '#8A5A12' }}>
                批量编辑成品是图片页，原文字层不再保留；保存后覆盖原文件，之后按内容搜索需要重新建立索引。
              </Text>
            </View>

            {/* D-263：第二个功能：添加图片到末尾 */}
            <View className="rounded-xl border border-border p-4 mb-4">
              <Text className="block text-sm text-foreground mb-2">添加图片到末尾</Text>
              <Text className="block text-sm text-muted-foreground mb-3">新图片会追加到 PDF 末尾；保存后覆盖原文件。</Text>
              <Button className="h-10 rounded-xl mb-2" disabled={busy} onClick={() => void chooseImages('pdf')}>
                <Text className="block text-sm text-brand-foreground">＋ 添加图片到末尾</Text>
              </Button>
              <Text className="block text-sm text-muted-foreground mb-2">待追加 {addedImages.length} 张</Text>
              {addedImages.map((im, i) => (
                <View key={im.key} className="flex flex-row items-center gap-2 mb-1">
                  {im.path ? <TaroImage src={im.path} mode="aspectFill" style={{ width: 40, height: 40, borderRadius: 6 }} /> : null}
                  <Text className="block text-sm flex-1 text-foreground">新图 {i + 1}</Text>
                  <View className="px-2 py-1" onClick={() => setAddedImages((prev) => prev.filter((_, j) => j !== i))}>
                    <Text className="block text-sm" style={{ color: DANGER }}>移除</Text>
                  </View>
                </View>
              ))}
            </View>

            {/* D-262 / D-263：第三个功能：删除页（点缩略图勾选 + 加载后续页） */}
            <View className="rounded-xl border border-border p-4 mb-4">
              <Text className="block text-sm text-foreground mb-2">删除页</Text>
              {!thumbsOpen ? (
                <>
                  <Text className="block text-sm text-muted-foreground mb-3">点击下方查看页面缩略图，再点缩略图选择要删除的页。</Text>
                  <Button className="h-10 rounded-xl" disabled={busy || thumbsLoading} onClick={() => void loadPdfThumbs(0, false)}>
                    <Text className="block text-sm text-brand-foreground">{thumbsLoading ? '正在加载页面…' : '删除页'}</Text>
                  </Button>
                </>
              ) : (
                <>
                  <Text className="block text-sm text-muted-foreground mb-2">点缩略图勾选要删除的页（再点一次取消）</Text>
                  <View className="flex flex-row flex-wrap">
                    {thumbs.map((t) => {
                      const selected = removedPages.includes(t.page - 1)
                      return (
                        <View
                          key={t.page}
                          style={{ width: '33.33%', paddingRight: 6, paddingBottom: 8 }}
                          onClick={() => toggleRemovePage(t.page)}
                        >
                          <View
                            className="rounded-lg overflow-hidden"
                            style={{ border: `2px solid ${selected ? DANGER : '#ece8e0'}`, backgroundColor: '#f3f4f0', position: 'relative' }}
                          >
                            <TaroImage src={t.url} mode="aspectFit" style={{ width: '100%', height: 120 }} />
                            {selected ? (
                              <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(192,57,43,0.35)', alignItems: 'center', justifyContent: 'center' }}>
                                <Text className="block text-xs" style={{ color: '#fff' }}>待删除</Text>
                              </View>
                            ) : null}
                          </View>
                          <Text className="block text-xs text-center mt-1" style={{ color: selected ? DANGER : INK }}>第 {t.page} 页</Text>
                        </View>
                      )
                    })}
                  </View>
                  {thumbs.length > 0 && thumbs[thumbs.length - 1].page < pdfPages ? (
                    <Button
                      className="h-10 rounded-xl mt-1"
                      disabled={busy || thumbsLoading}
                      onClick={() => void loadPdfThumbs(thumbs[thumbs.length - 1].page, true)}
                    >
                      <Text className="block text-sm text-brand-foreground">
                        {thumbsLoading ? '正在加载…' : `加载后续页面（还有 ${pdfPages - thumbs[thumbs.length - 1].page} 页）`}
                      </Text>
                    </Button>
                  ) : null}
                  <Text className="block text-sm text-muted-foreground mt-2">已勾选删除 {removedPages.length} 页 · 至少保留 1 页</Text>
                </>
              )}
            </View>
          </View>
        ) : (
          <View>
            <View className="rounded-xl border border-border p-3 mb-3" style={{ backgroundColor: '#f7f6f1' }}>
              <Text className="block text-sm text-muted-foreground">文字：点段落复制整段；粘贴会插到该段光标处。图片：复制后可粘贴为图片块。{(clipLabel || '剪贴板为空')}</Text>
            </View>

            {busy && !paras.length ? <Text className="block text-sm text-muted-foreground">解析文档中…</Text> : null}

            {paras.map((p) => (
              <ParaRow
                key={p.id}
                para={p}
                onText={(v) => textRefs.current.set(p.id, v)}
                onCaret={(c) => caretRefs.current.set(p.id, c)}
                onCopy={() => copyPara(p.id)}
                onPaste={() => pasteInto(p.id)}
              />
            ))}

            <Button className="h-10 rounded-xl mt-2 mb-3" disabled={busy} onClick={addParagraph}>
              <Text className="block text-sm text-brand-foreground">＋ 新增文字段落</Text>
            </Button>

            <View className="rounded-xl border border-border p-3 mb-3">
              <Text className="block text-sm text-foreground mb-2">文档中的图片（{images.length}）</Text>
              {images.length === 0 ? <Text className="block text-sm text-muted-foreground">文档里没有图片</Text> : null}
              {images.map((im) => (
                <View key={im.id} className="flex flex-row items-center gap-2 mb-2">
                  <TaroImage src={`/api/storage/files/${im.target.replace(/^\/?word\//, '')}`} mode="aspectFill" style={{ width: 44, height: 44, borderRadius: 6 }} />
                  <Text className="block text-sm flex-1 text-foreground">{im.ext.toUpperCase()} · {im.id}</Text>
                  <View className="px-2 py-1 rounded-md bg-muted" onClick={() => copyImage(im.id)}>
                    <Text className="block text-sm text-foreground">复制</Text>
                  </View>
                  <View
                    className="px-2 py-1 rounded-md"
                    style={{ backgroundColor: removedImages.includes(im.id) ? '#fde8e8' : '#f3f4f0' }}
                    onClick={() => setRemovedImages((prev) => (prev.includes(im.id) ? prev.filter((x) => x !== im.id) : [...prev, im.id]))}
                  >
                    <Text className="block text-sm" style={{ color: removedImages.includes(im.id) ? DANGER : INK }}>
                      {removedImages.includes(im.id) ? '待删·点恢复' : '删除'}
                    </Text>
                  </View>
                </View>
              ))}
              <Button className="h-10 rounded-xl mt-2" disabled={busy} onClick={() => void chooseImages('docx')}>
                <Text className="block text-sm text-brand-foreground">＋ 添加图片</Text>
              </Button>
              {addedImages.map((im, i) => (
                <View key={`${im.key}_${i}`} className="flex flex-row items-center gap-2 mt-2">
                  {im.path ? <TaroImage src={im.path} mode="aspectFill" style={{ width: 44, height: 44, borderRadius: 6 }} /> : null}
                  <Text className="block text-sm flex-1 text-foreground">新图片 {i + 1}（待保存）</Text>
                  <View className="px-2 py-1" onClick={() => setAddedImages((prev) => prev.filter((_, j) => j !== i))}>
                    <Text className="block text-sm" style={{ color: DANGER }}>移除</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>
        )}
      </ScrollView>

      <View className="flex flex-row gap-3 px-4 py-3 flex-shrink-0" style={{ borderTop: '1px solid #ece8e0', backgroundColor: '#fff' }}>
        <View className="px-5 h-11 rounded-xl bg-muted flex items-center justify-center" onClick={() => Taro.navigateBack()}>
          <Text className="block text-sm text-foreground">取消</Text>
        </View>
        <View
          className="flex-1 h-11 rounded-xl bg-brand flex items-center justify-center"
          style={{ opacity: busy ? 0.6 : 1 }}
          onClick={busy ? undefined : kind === 'pdf' ? () => void savePdf() : () => void saveDocx()}
        >
          <Text className="block text-sm text-brand-foreground">{busy ? '保存中…' : '保存编辑'}</Text>
        </View>
      </View>

      {/* D-280：点预览缩略图进入的全屏查看/单页调整器 */}
      {batchViewerIndex !== null && currentBatch && (
        <PagePreviewViewer
          visible
          pages={currentBatch.pages.map((p) => ({ page: p.page, src: p.editedPath || p.url }))}
          index={batchViewerIndex}
          onIndexChange={setBatchViewerIndex}
          onClose={() => setBatchViewerIndex(null)}
          onEdited={handleBatchPageEdited}
        />
      )}

      {toast ? (
        <View style={{ position: 'fixed', left: '10%', right: '10%', bottom: 100, zIndex: 300, backgroundColor: 'rgba(0,0,0,0.8)', borderRadius: 10, padding: '10px 16px' }}>
          <Text className="block text-sm text-center" style={{ color: '#fff' }}>{toast}</Text>
        </View>
      ) : null}
    </View>
  )
}

/** 单个段落行：每个 Textarea 必须有自己的 useCaret（hook 不能在循环里调），故抽成子组件 */
function ParaRow(props: {
  para: ParaState
  onText: (v: string) => void
  onCaret: (c: Caret) => void
  onCopy: () => void
  onPaste: () => void
}) {
  const { para } = props
  const caret = useCaret()
  const [local, setLocal] = useState(para.text)
  useEffect(() => { props.onCaret(caret) }, [caret])
  useEffect(() => { setLocal(para.text); props.onText(para.text) }, [para.id])

  return (
    <View className="rounded-xl border border-border p-3 mb-2" style={{ backgroundColor: '#fff' }}>
      <View className="flex flex-row items-center justify-between mb-2">
        <Text className="block text-sm text-muted-foreground">{para.id} · 段落</Text>
        <View className="flex flex-row gap-3">
          <View className="px-2 py-1 rounded-md bg-muted" onClick={props.onCopy}>
            <Text className="block text-sm text-foreground">复制</Text>
          </View>
          <View className="px-2 py-1 rounded-md bg-muted" onClick={props.onPaste}>
            <Text className="block text-sm text-foreground">粘贴</Text>
          </View>
        </View>
      </View>
      <Textarea
        className="w-full rounded-lg border border-border p-2 text-sm"
        style={{ minHeight: 56, backgroundColor: '#fff' }}
        cursorSpacing={24}
        showConfirmBar
        adjustPosition
        value={local}
        maxlength={-1}
        cursor={caret.cursor}
        focus={caret.focus}
        onInput={(e) => {
          const v = e.detail.value
          setLocal(v)
          props.onText(v)
          caret.track(e.detail.cursor, v)
        }}
        onBlur={(e) => { caret.blur((e.detail as { cursor?: number } | undefined)?.cursor) }}
        onFocus={(e) => caret.track((e.detail as { cursor?: number } | undefined)?.cursor)}
      />
    </View>
  )
}
