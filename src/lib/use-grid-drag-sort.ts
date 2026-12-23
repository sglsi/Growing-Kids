/**
 * D-311 / P0-6：网格长按拖拽排序共享 hook（资料库多图合成 / PDF 页面管理共用）。
 *
 * 收口 D-068 真机修过的四项：① touchstart 就提前量格子矩形；② 事件收在稳定根容器 / 网格容器上；
 * ③ ref 记活跃态，避免多个祖先重复 onTouchEnd 造成重复落位；④ 拖动跟手浮层 + 最近格子兜底。
 * 只统一机制：格子选择器（selector）、项数（count，用于矩形数量校验）、是否可拖（enabled）、
 * 落位动作（onMove）由调用方传入；items / 网格渲染 / 待恢复区 / 上限校验 / 预览与 ↑↓ 留在组件与页面。
 * 基准侧：`page-sort-manager`（D-068 四项齐、D-301 抽出单文件）的写法为基准。
 */
import { useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { hitCellIndex, type GridCellRect, type GridTouchLike } from '@/lib/grid-drag'

export { hitCellIndex, type GridCellRect, type GridTouchLike } from '@/lib/grid-drag'

export interface GridDragSortParams {
  /** 格子 class 选择器（如 '.compose-cell' / '.page-sort-cell'），量矩形与落点命中按它取 */
  selector: string
  /** 当前项数（矩形数量与它不符时现场补量） */
  count: number
  /** 是否允许起拖（如合成页复核态禁用） */
  enabled?: boolean
  /** 落位：拖到目标格 / 点目标格时调用（调用方负责移动数组） */
  onMove: (from: number, to: number) => void
  /** 震动不可用时的日志前缀 */
  logTag?: string
}

export function useGridDragSort(params: GridDragSortParams) {
  const { selector, count, enabled = true, onMove, logTag = '[grid-drag]' } = params
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragTo, setDragTo] = useState<number | null>(null)
  /** 手指按住期间锁住 ScrollView 滚动，避免拖拽与页面滚动打架 */
  const [dragging, setDragging] = useState(false)
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null)
  const cellRects = useRef<GridCellRect[]>([])
  const dragActiveRef = useRef(false)
  const longPressedRef = useRef(false)
  const longPressAtRef = useRef(0)
  const cfgRef = useRef({ selector, count, enabled, onMove, logTag })
  cfgRef.current = { selector, count, enabled, onMove, logTag }

  /** 量一次所有格子的视口矩形；touchstart 提前量、长按再量、首帧补量，三层兜底 */
  const measureCells = () => {
    const q = Taro.createSelectorQuery()
    q.selectAll(cfgRef.current.selector).boundingClientRect()
    q.exec((res: unknown) => {
      const first = Array.isArray(res) ? res[0] : null
      cellRects.current = Array.isArray(first) ? (first as GridCellRect[]) : []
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

  /** 长按激活拖拽；矩形早已在 touchstart 量过，这里再量一次防滚动导致位置变化 */
  const beginDrag = (index: number) => {
    if (!cfgRef.current.enabled) return
    longPressedRef.current = true
    longPressAtRef.current = Date.now()
    // 触觉反馈不可用时不影响排序本身
    void Taro.vibrateShort().catch((e) => console.warn(`${cfgRef.current.logTag} 震动不可用`, e))
    // 状态必须同步生效：查询矩形是异步的，若等回调再设，用户在回调前松手就会漏掉整次拖拽
    dragActiveRef.current = true
    setDragFrom(index)
    setDragTo(index)
    setDragging(true)
    measureCells()
  }

  /**
   * D-068 拖拽修复：落点命中。
   *  ① 兼容 clientX/clientY 与 pageX/pageY 两种字段口径（不同基础库不一致）；
   *  ② rects 缺失或数量不符就现场补量，不让首次拖动因异步查询没回来而空转；
   *  ③ 落在格子间隙时按「最近格子」兜底，拖到边缘也有反馈，不再像拖不动。
   *  事件类型在 Taro 里是 BaseEventOrig，touches 需自行窄化。
   */
  const updateDragTarget = (e: unknown) => {
    if (dragFrom === null || !dragActiveRef.current) return
    const ev = e as {
      touches?: Array<GridTouchLike>
      changedTouches?: Array<GridTouchLike>
    }
    const t = ev.touches?.[0] || ev.changedTouches?.[0]
    if (!t) return
    const x = typeof t.clientX === 'number' ? t.clientX : t.pageX
    const y = typeof t.clientY === 'number' ? t.clientY : t.pageY
    if (typeof x !== 'number' || typeof y !== 'number') return
    setDragPoint({ x, y })
    const rects = cellRects.current
    if (!rects.length || rects.length !== cfgRef.current.count) { measureCells(); return }
    const hit = hitCellIndex(rects, x, y)
    if (hit >= 0 && hit !== dragTo) setDragTo(hit)
  }

  const endDrag = () => {
    // 无条件解锁滚动：即使闭包里 dragFrom 还是旧值（快按快放），也不能把页面卡在不可滚动态
    setDragging(false)
    if (!dragActiveRef.current) return
    // ref 先落闸：根 View 与 ScrollView 都会收到 touchend，防止重复落位把顺序移两次
    dragActiveRef.current = false
    setDragPoint(null)
    if (dragFrom === null) return
    // 手指真的拖到别的格子 → 松手即落位；只是长按没动 → 保持「待落点」，点目标格子也能完成
    if (dragTo !== null && dragTo !== dragFrom) {
      cfgRef.current.onMove(dragFrom, dragTo)
      clearDrag()
    }
  }

  /**
   * 格子点击：返回 true 表示这次点击用于完成调序 / 吞掉长按后的补发 tap（调用方不再处理）；
   * 返回 false 表示普通点击（合成页进预览，页面管理看大图）。
   */
  const handleCellClick = (index: number): boolean => {
    // 只吞掉「长按同一次手势」紧跟着派发的 tap；超过 400ms 的另一次点击必须正常响应，
    // 否则「长按没拖动 → 点目标格子完成调序」的兜底要连点两次才生效。
    if (longPressedRef.current && Date.now() - longPressAtRef.current < 400) {
      longPressedRef.current = false
      return true
    }
    longPressedRef.current = false
    if (dragFrom !== null) {
      if (index !== dragFrom) cfgRef.current.onMove(dragFrom, index)
      clearDrag()
      return true
    }
    return false
  }

  /** 格子 onTouchStart：每次起手清掉上一轮长按标记 */
  const onCellTouchStart = () => {
    longPressedRef.current = false
  }

  return {
    dragFrom,
    dragTo,
    dragging,
    dragPoint,
    measureCells,
    clearDrag,
    beginDrag,
    updateDragTarget,
    endDrag,
    handleCellClick,
    onCellTouchStart,
  }
}
