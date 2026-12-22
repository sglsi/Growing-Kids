import { useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { View, Text, ScrollView, Image } from '@tarojs/components'
import {
  MAX_DOC_ADDED_IMAGES,
  MAX_DOC_MANAGE_PAGES,
  movePageItem,
  type ManagedPage,
  type RemovedManagedPage,
} from '@/lib/doc-pages'

/**
 * D-301：PDF 页面管理全屏层（编辑内容页）——把原「添加图片到末尾」+「删除页」合并为
 * 一个页面管理器，直接复用「多图合成」同一套操作口径：
 *   · 3 列缩略图网格（-1- 页序号）；
 *   · 点图全屏查看（原生 previewImage，可左右滑 + 双指放大）；
 *   · 长按后拖动调整顺序（拖拽跟手浮层 + 目标格绿框；点目标格也能落位，附 ↑ 上移 / ↓ 下移）；
 *   · ✕ 移入下方「待恢复区」（不真删，点一下加回原位）；
 *   · 「＋ 添加」选图上传（purpose=temp）后接在末尾，可再拖动到任意位置；
 *   · 底部「确定（N 页）」提交给编辑页（再由编辑页底部「保存编辑」写回原文件）。
 *
 * 组件只维护本次打开的草稿：点「取消」关闭不改动；点「确定」通过 onConfirm 回传最终列表。
 */

interface CellRect { left: number; top: number; right: number; bottom: number }
interface TouchLike { clientX?: number; clientY?: number; pageX?: number; pageY?: number }

interface Props {
  initialPages: ManagedPage[]
  initialRemoved: RemovedManagedPage[]
  maxPages?: number
  maxAddedImages?: number
  /** 去选图并上传为 temp；返回要追加到末尾的新页面（父组件负责 chooseMedia + upload） */
  onAddImages: (maxCount: number) => Promise<ManagedPage[]>
  onConfirm: (pages: ManagedPage[], removed: RemovedManagedPage[]) => void
  onCancel: () => void
}

function hitCellIndex(rects: CellRect[], x: number, y: number): number {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return i
  }
  // 落在格子间隙时按最近格子中心兜底（拖到缝隙也有反馈）
  let best = -1
  let bestD = Infinity
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    const dx = x - (r.left + r.right) / 2
    const dy = y - (r.top + r.bottom) / 2
    const d = dx * dx + dy * dy
    if (d < bestD) { bestD = d; best = i }
  }
  return bestD < 120 * 120 ? best : -1
}

export default function PageSortManager({
  initialPages,
  initialRemoved,
  maxPages = MAX_DOC_MANAGE_PAGES,
  maxAddedImages = MAX_DOC_ADDED_IMAGES,
  onAddImages,
  onConfirm,
  onCancel,
}: Props) {
  const [pages, setPages] = useState<ManagedPage[]>(() => initialPages)
  const [removed, setRemoved] = useState<RemovedManagedPage[]>(() => initialRemoved)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragTo, setDragTo] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const cellRects = useRef<CellRect[]>([])
  const dragActiveRef = useRef(false)
  const longPressedRef = useRef(false)
  const longPressAtRef = useRef(0)

  const measureCells = () => {
    const q = Taro.createSelectorQuery()
    q.selectAll('.page-sort-cell').boundingClientRect()
    q.exec((res: unknown) => {
      const first = Array.isArray(res) ? res[0] : null
      cellRects.current = Array.isArray(first) ? (first as CellRect[]) : []
    })
  }
  const clearDrag = () => {
    dragActiveRef.current = false
    setDragFrom(null)
    setDragTo(null)
    setDragging(false)
    setDragPoint(null)
    longPressedRef.current = false
  }

  const beginDrag = (index: number) => {
    longPressedRef.current = true
    longPressAtRef.current = Date.now()
    void Taro.vibrateShort().catch((e) => console.warn('[page-sort] 震动不可用', e))
    dragActiveRef.current = true
    setDragFrom(index)
    setDragTo(index)
    setDragging(true)
    measureCells()
  }

  const updateDragTarget = (e: unknown) => {
    if (dragFrom === null || !dragActiveRef.current) return
    const ev = e as { touches?: TouchLike[]; changedTouches?: TouchLike[] }
    const t = ev.touches?.[0] || ev.changedTouches?.[0]
    if (!t) return
    const x = typeof t.clientX === 'number' ? t.clientX : t.pageX
    const y = typeof t.clientY === 'number' ? t.clientY : t.pageY
    if (typeof x !== 'number' || typeof y !== 'number') return
    setDragPoint({ x, y })
    const rects = cellRects.current
    if (!rects.length || rects.length !== pages.length) { measureCells(); return }
    const hit = hitCellIndex(rects, x, y)
    if (hit >= 0 && hit !== dragTo) setDragTo(hit)
  }

  const endDrag = () => {
    setDragging(false)
    if (!dragActiveRef.current) return
    dragActiveRef.current = false
    setDragPoint(null)
    if (dragFrom === null) return
    if (dragTo !== null && dragTo !== dragFrom) {
      setPages((prev) => movePageItem(prev, dragFrom, dragTo))
      clearDrag()
    }
  }

  const removePage = (id: string) => {
    if (adding) return
    const idx = pages.findIndex((x) => x.id === id)
    if (idx < 0) return
    setRemoved((prev) => [...prev, { ...pages[idx], fromIndex: idx }])
    setPages((prev) => prev.filter((x) => x.id !== id))
    clearDrag()
  }

  const restorePage = (id: string) => {
    if (adding) return
    const it = removed.find((x) => x.id === id)
    if (!it) return
    if (pages.length >= maxPages) {
      Taro.showToast({ title: `最多 ${maxPages} 页`, icon: 'none' })
      return
    }
    if (it.kind === 'image') {
      const images = pages.filter((x) => x.kind === 'image').length + removed.filter((x) => x.kind === 'image').length
      if (images > maxAddedImages) {
        Taro.showToast({ title: `最多添加 ${maxAddedImages} 张图片`, icon: 'none' })
        return
      }
    }
    setRemoved((prev) => prev.filter((x) => x.id !== id))
    setPages((prev) => {
      const next = [...prev]
      next.splice(Math.min(it.fromIndex, next.length), 0, {
        id: it.id, kind: it.kind, page: it.page, path: it.path, key: it.key, name: it.name,
      })
      return next
    })
  }

  const handleCellClick = (index: number) => {
    if (longPressedRef.current && Date.now() - longPressAtRef.current < 400) {
      longPressedRef.current = false
      return
    }
    longPressedRef.current = false
    if (dragFrom !== null) {
      if (index !== dragFrom) setPages((prev) => movePageItem(prev, dragFrom, index))
      clearDrag()
      return
    }
    const target = pages[index]
    if (!target || !target.path) return
    const urls = pages.map((p) => p.path).filter(Boolean)
    if (!urls.length) return
    void Taro.previewImage({ current: target.path, urls }).catch(() => { /* 预览失败不阻塞 */ })
  }

  const handleAdd = async () => {
    if (adding) return
    if (pages.length >= maxPages) {
      Taro.showToast({ title: `最多 ${maxPages} 页`, icon: 'none' })
      return
    }
    const imageCount = pages.filter((x) => x.kind === 'image').length
      + removed.filter((x) => x.kind === 'image').length
    const room = Math.min(9, maxPages - pages.length, maxAddedImages - imageCount)
    if (room <= 0) {
      Taro.showToast({ title: `最多添加 ${maxAddedImages} 张图片`, icon: 'none' })
      return
    }
    setAdding(true)
    try {
      const picked = await onAddImages(room)
      if (picked.length) {
        setPages((prev) => [...prev, ...picked].slice(0, maxPages))
      }
    } catch (e) {
      console.error('[page-sort] 添加图片失败', e)
      Taro.showToast({ title: '选图或上传失败，请重试', icon: 'none' })
    } finally {
      setAdding(false)
    }
  }

  const handleConfirm = () => {
    if (adding) return
    if (!pages.length) {
      Taro.showToast({ title: '至少保留 1 页', icon: 'none' })
      return
    }
    clearDrag()
    onConfirm(pages, removed)
  }

  const canAdd = pages.length < maxPages
    && pages.filter((x) => x.kind === 'image').length + removed.filter((x) => x.kind === 'image').length < maxAddedImages

  return (
    <View
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 100,
        height: '100vh', backgroundColor: '#fff', display: 'flex', flexDirection: 'column',
      }}
      onTouchStart={() => { measureCells() }}
      onTouchMove={updateDragTarget}
      onTouchEnd={endDrag}
      onTouchCancel={endDrag}
    >
      <View style={{ padding: '16px 16px 12px', borderBottom: '1px solid #ecefe3' }}>
        <View className="flex flex-row items-center justify-between">
          <Text className="block text-base font-medium text-foreground">页面管理</Text>
          <View className="px-2 py-1" onClick={onCancel}>
            <Text className="block text-base text-muted-foreground">✕</Text>
          </View>
        </View>
        <Text className="block text-sm text-muted-foreground mt-1">
          {dragFrom !== null
            ? '已选中：直接拖到目标位置松手，或点目标图片'
            : '长按后直接拖动调整顺序 · 点图查看 · ✕ 移入下方待恢复区 · 点「＋ 添加」加页'}
        </Text>
      </View>

      {dragFrom !== null && (
        <View className="flex flex-row items-center gap-3 mx-4 mt-2 px-3 py-2 rounded-xl bg-brand-soft flex-shrink-0">
          <Text className="block text-sm text-brand-text">已选第 {dragFrom + 1} 页</Text>
          <View
            className="px-2 py-1 rounded-md bg-muted"
            onClick={() => {
              if (dragFrom > 0) setPages((prev) => movePageItem(prev, dragFrom, dragFrom - 1))
              clearDrag()
            }}
          >
            <Text className="block text-sm text-foreground">↑ 上移</Text>
          </View>
          <View
            className="px-2 py-1 rounded-md bg-muted"
            onClick={() => {
              if (dragFrom < pages.length - 1) setPages((prev) => movePageItem(prev, dragFrom, dragFrom + 1))
              clearDrag()
            }}
          >
            <Text className="block text-sm text-foreground">↓ 下移</Text>
          </View>
          <View className="px-2 py-1" onClick={clearDrag}>
            <Text className="block text-sm text-muted-foreground">取消</Text>
          </View>
        </View>
      )}

      <ScrollView
        scrollY={!dragging}
        style={{ flex: 1, minHeight: 0, padding: '12px 16px' }}
        onTouchMove={updateDragTarget}
        onTouchEnd={endDrag}
        onTouchCancel={endDrag}
      >
        <View
          style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap' }}
          onTouchMove={updateDragTarget}
          onTouchEnd={endDrag}
          onTouchCancel={endDrag}
        >
          {pages.map((it, idx) => {
            const isFrom = dragFrom === idx
            const isTarget = dragFrom !== null && dragTo === idx && dragTo !== dragFrom
            return (
              <View
                key={it.id}
                className="page-sort-cell"
                style={{
                  width: '30.66%', marginRight: idx % 3 === 2 ? 0 : '4%', marginBottom: 12,
                  opacity: isFrom ? 0.45 : 1,
                }}
                onTouchStart={() => { longPressedRef.current = false }}
                onLongPress={() => beginDrag(idx)}
                onClick={() => handleCellClick(idx)}
              >
                <View
                  style={{
                    position: 'relative', width: '100%', paddingBottom: '100%',
                    borderRadius: 10, overflow: 'hidden', backgroundColor: '#f3f4f0',
                    border: isTarget ? '2px solid #7ba05b' : '2px solid transparent',
                  }}
                >
                  <Image
                    src={it.path}
                    mode="aspectFill"
                    style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' }}
                  />
                  <View
                    style={{
                      position: 'absolute', right: 0, top: 0, width: 24, height: 24,
                      borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.55)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}
                    onClick={(e) => { e.stopPropagation?.(); removePage(it.id) }}
                  >
                    <Text style={{ color: '#fff', fontSize: 14, lineHeight: '14px' }}>✕</Text>
                  </View>
                </View>
                <View style={{ marginTop: 4, alignItems: 'center' }}>
                  <Text className="block text-sm text-muted-foreground">-{idx + 1}-</Text>
                </View>
              </View>
            )
          })}
          {canAdd && (
            <View
              style={{ width: '30.66%', marginRight: pages.length % 3 === 2 ? 0 : '4%', marginBottom: 12 }}
              onClick={() => void handleAdd()}
            >
              <View
                style={{
                  width: '100%', paddingBottom: '100%', position: 'relative',
                  border: '2px dashed #d8ddd0', borderRadius: 10,
                }}
              >
                <View style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Text className="block text-sm text-muted-foreground">{adding ? '正在添加…' : '＋ 添加'}</Text>
                </View>
              </View>
            </View>
          )}
        </View>
        {!pages.length && (
          <View className="py-10 flex items-center justify-center">
            <Text className="block text-sm text-muted-foreground">页面已全部移除，点下方待恢复区可加回</Text>
          </View>
        )}
      </ScrollView>

      <View style={{ margin: '0 16px 8px', padding: '8px 10px', border: '1px dashed #d8ddd0', borderRadius: 12, flexShrink: 0 }}>
        <Text className="block text-sm text-muted-foreground">
          已移除 {removed.length} 页{removed.length ? ' · 点图片加回原位' : ' · 删除的页面暂存这里，可随时加回'}
        </Text>
        {removed.length > 0 && (
          <ScrollView scrollX style={{ marginTop: 8, whiteSpace: 'nowrap' }}>
            <View style={{ display: 'inline-flex', flexDirection: 'row' }}>
              {removed.map((it) => (
                <View
                  key={it.id}
                  style={{ position: 'relative', width: 56, height: 56, borderRadius: 8, overflow: 'hidden', marginRight: 8, flexShrink: 0 }}
                  onClick={() => restorePage(it.id)}
                >
                  <Image src={it.path} mode="aspectFill" style={{ width: '100%', height: '100%' }} />
                  <View
                    style={{
                      position: 'absolute', right: 0, bottom: 0, width: 22, height: 22,
                      borderRadius: 11, backgroundColor: 'rgba(0,0,0,0.6)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      pointerEvents: 'none',
                    }}
                  >
                    <Text style={{ color: '#fff', fontSize: 14, lineHeight: '14px' }}>＋</Text>
                  </View>
                </View>
              ))}
            </View>
          </ScrollView>
        )}
      </View>

      <View className="flex flex-row gap-3 px-4 py-3 flex-shrink-0" style={{ borderTop: '1px solid #ecefe3' }}>
        <View
          className="px-5 h-11 rounded-xl bg-muted flex items-center justify-center"
          onClick={onCancel}
        >
          <Text className="block text-sm text-foreground">取消</Text>
        </View>
        <View
          className="flex-1 h-11 rounded-xl bg-brand flex items-center justify-center"
          style={{ opacity: adding ? 0.6 : 1 }}
          onClick={adding ? undefined : handleConfirm}
        >
          <Text className="block text-sm text-brand-foreground">
            确定（{pages.length} 页）
          </Text>
        </View>
      </View>

      {dragging && dragPoint && dragFrom !== null && (
        <View
          style={{
            position: 'fixed', zIndex: 150,
            left: Math.max(0, dragPoint.x - 34), top: Math.max(0, dragPoint.y - 34),
            width: 68, height: 68, borderRadius: 10, overflow: 'hidden',
            border: '2px solid #7ba05b', opacity: 0.9, pointerEvents: 'none',
          }}
        >
          <Image src={pages[dragFrom]?.path || ''} mode="aspectFill" style={{ width: '100%', height: '100%' }} />
        </View>
      )}

    </View>
  )
}
