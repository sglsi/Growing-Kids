/**
 * D-305：框选看板共享手势模块（自动分题 / 题答同传共用）。
 *
 * 提取目的（思傅 12-22「相同的功能完全可以按照模块化设计」）：
 *  - `BoxHandles` / `BoxDragLayer`：四角 + 四边手柄外观与触控热区（同一套视觉尺寸）；
 *  - `useBoxDrag`：选中框拖动 / 拖四角 / 拖四边 → 实时框 → 抬手提交（含点击抑制）；
 *  - `useBoxHandDraw`：手绘新增框（每次起手重测展示盒、从按压处开始、点一下落默认框）。
 *
 * 扣住两件此前分叉的事：
 *  ① 实时框必须由调用方渲染出来（拖的过程中框线跟着手指走，不是只挪透明手势层）；
 *  ② 坐标换算/夹紧只走 `@/lib/box-drag`，两个看板不再各写一份。
 */
import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import {
  BOX_DRAG_HANDLES, BOX_DRAG_START_PX, BOX_MIN_PAGE_PX, applyBoxDrag, sameBox,
  type BoxDragMode,
} from '@/lib/box-drag'
import type { BoxRect } from '@/lib/question-box-groups'
import { DANGER } from '@/lib/theme'

/** 四角 / 四边手柄（放在框内，图形框直接复用；外层热区透明） */
export function BoxHandles({
  color,
  onStart,
}: {
  color: string
  onStart: (mode: BoxDragMode, e: any) => void
}) {
  return (
    <>
      {BOX_DRAG_HANDLES.map((handle) => {
        const isEdgeH = handle === 't' || handle === 'b'
        const isEdgeV = handle === 'l' || handle === 'r'
        const isEdge = isEdgeH || isEdgeV
        const reach = isEdge ? 12 : 14
        const pos: Record<string, number | string> = { position: 'absolute' }
        if (handle === 'tl' || handle === 'bl' || handle === 'l') pos.left = -reach
        if (handle === 'tr' || handle === 'br' || handle === 'r') pos.right = -reach
        if (handle === 'tl' || handle === 'tr' || handle === 't') pos.top = -reach
        if (handle === 'bl' || handle === 'br' || handle === 'b') pos.bottom = -reach
        if (isEdgeH) {
          pos.left = '50%'
          pos.marginLeft = -18
        }
        if (isEdgeV) {
          pos.top = '50%'
          pos.marginTop = -18
        }
        return (
          <View
            key={`box-handle-${handle}`}
            onTouchStart={(e) => onStart(handle, e)}
            onClick={(e) => {
              e?.stopPropagation?.()
            }}
            style={{
              ...pos,
              width: isEdgeH ? 36 : isEdgeV ? 24 : 28,
              height: isEdgeV ? 36 : isEdgeH ? 24 : 28,
              backgroundColor: 'transparent',
            }}
          >
            {isEdge ? (
              <View
                style={{
                  position: 'absolute',
                  left: isEdgeH ? 2 : handle === 'l' ? 3 : undefined,
                  right: handle === 'r' ? 3 : undefined,
                  top: isEdgeV ? 2 : handle === 't' ? 3 : undefined,
                  bottom: handle === 'b' ? 3 : undefined,
                  width: isEdgeH ? 32 : 3,
                  height: isEdgeV ? 32 : 3,
                  backgroundColor: '#fff',
                }}
              />
            ) : (
              <View
                style={{
                  position: 'absolute',
                  left: 5,
                  top: 5,
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  borderWidth: 3,
                  borderStyle: 'solid',
                  borderColor: '#fff',
                  backgroundColor: color,
                  boxSizing: 'border-box',
                }}
              />
            )}
          </View>
        )
      })}
    </>
  )
}

/** 选中框的透明手势层：拖框移动 / 拖四角 / 拖四条边改大小（catchMove 防页面滚动抢手势） */
export function BoxDragLayer({
  box,
  sx,
  sy,
  color,
  zIndex = 3,
  onDragStart,
  onDragMove,
  onDragEnd,
  onClick,
  onDelete,
}: {
  box: BoxRect
  sx: number
  sy: number
  color: string
  zIndex?: number
  onDragStart: (mode: BoxDragMode, e: any) => void
  onDragMove: (e: any) => void
  onDragEnd: () => void
  onClick?: (e: any) => void
  /** D-306：传入则在框内右上角显示 × 删除按钮（避开右上角手柄热区） */
  onDelete?: () => void
}) {
  return (
    <View
      catchMove
      onTouchStart={(e) => onDragStart('move', e)}
      onTouchMove={onDragMove}
      onTouchEnd={onDragEnd}
      onTouchCancel={onDragEnd}
      onClick={onClick}
      style={{
        position: 'absolute',
        left: Math.round(box.x0 * sx),
        top: Math.round(box.y0 * sy),
        width: Math.max(10, Math.round((box.x1 - box.x0) * sx)),
        height: Math.max(10, Math.round((box.y1 - box.y0) * sy)),
        zIndex,
        backgroundColor: 'transparent',
        overflow: 'visible',
      }}
    >
      <BoxHandles color={color} onStart={(mode, e) => onDragStart(mode, e)} />
      {onDelete ? (
        <View
          catchMove
          onClick={(e) => {
            e?.stopPropagation?.()
            onDelete()
          }}
          style={{
            position: 'absolute',
            right: 18,
            top: 18,
            width: 24,
            height: 24,
            borderRadius: 12,
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: DANGER,
          }}
        >
          <Text className="block" style={{ fontSize: 14, lineHeight: '20px', color: '#fff', fontWeight: 600 }}>×</Text>
        </View>
      ) : null}
    </View>
  )
}

export interface BoxDragResult<T> {
  /** 拖动中的实时框（仅影响显示；抬手才提交） */
  drag: { target: T; box: BoxRect } | null
  startDrag: (target: T, box: BoxRect, mode: BoxDragMode, e: any) => void
  onDragMove: (e: any) => void
  onDragEnd: () => void
  clearDrag: () => void
  suppressClickRef: MutableRefObject<boolean>
}

/** 框拖动 / 拖角边的手势状态机（两个看板共用；目标 T 由调用方自定义） */
export function useBoxDrag<T>(params: {
  enabled: boolean
  pageW: number
  pageH: number
  dispW: number
  dispH: number
  onCommit: (target: T, box: BoxRect) => void
}): BoxDragResult<T> {
  const { enabled, pageW, pageH, dispW, dispH, onCommit } = params
  const [drag, setDrag] = useState<{ target: T; box: BoxRect } | null>(null)
  const dragRef = useRef<{
    target: T
    mode: BoxDragMode
    startX: number
    startY: number
    startBox: BoxRect
    moved: boolean
  } | null>(null)
  const dragLastRef = useRef<BoxRect | null>(null)
  const suppressClickRef = useRef(false)
  const cfgRef = useRef({ enabled, pageW, pageH, dispW, dispH, onCommit })
  cfgRef.current = { enabled, pageW, pageH, dispW, dispH, onCommit }

  const startDrag = (target: T, box: BoxRect, mode: BoxDragMode, e: any) => {
    if (!cfgRef.current.enabled) return
    const t = e?.touches?.[0]
    if (!t) return
    if (mode !== 'move') e?.stopPropagation?.()
    dragRef.current = {
      target,
      mode,
      startX: Number(t.clientX),
      startY: Number(t.clientY),
      startBox: { ...box },
      moved: false,
    }
    dragLastRef.current = { ...box }
  }

  const onDragMove = (e: any) => {
    const d = dragRef.current
    if (!d) return
    const t = e?.touches?.[0]
    if (!t) return
    const rawDx = Number(t.clientX) - d.startX
    const rawDy = Number(t.clientY) - d.startY
    if (!d.moved) {
      if (Math.hypot(rawDx, rawDy) < BOX_DRAG_START_PX) return
      d.moved = true
    }
    const cfg = cfgRef.current
    const nb = applyBoxDrag(
      d.startBox,
      d.mode,
      rawDx,
      rawDy,
      { w: cfg.pageW, h: cfg.pageH },
      { w: cfg.dispW, h: cfg.dispH },
    )
    const last = dragLastRef.current
    if (last && sameBox(last, nb)) return
    dragLastRef.current = nb
    setDrag({ target: d.target, box: nb })
  }

  const onDragEnd = () => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    const final = dragLastRef.current
    dragLastRef.current = null
    setDrag(null)
    if (!d.moved || !final) return
    // 拖完抬手浏览器可能补发一次 click：短暂吞掉，避免刚调好的框被重新点选
    suppressClickRef.current = true
    setTimeout(() => {
      suppressClickRef.current = false
    }, 80)
    cfgRef.current.onCommit(d.target, final)
  }

  const clearDrag = () => {
    dragRef.current = null
    dragLastRef.current = null
    setDrag(null)
  }

  return { drag, startDrag, onDragMove, onDragEnd, clearDrag, suppressClickRef }
}

/** 手绘新增框：每次起手重测展示盒、从按压处开始、未拖动（或框太小）落默认框 */
export function useBoxHandDraw<M extends string>(params: {
  stageId: string
  enabled: boolean
  mode: M | null
  pageW: number
  pageH: number
  /** 重置键（切页 / 换图 / 切题）：变化时清掉未完成的手绘 */
  resetKey?: string
  defaultBox: (at: { x: number; y: number }, mode: M) => BoxRect | null
  emptyHint: (mode: M) => string
  onCommit: (box: BoxRect, mode: M) => void
}) {
  const { stageId, enabled, mode, pageW, pageH, resetKey, defaultBox, emptyHint, onCommit } = params
  const [addRect, setAddRect] = useState<BoxRect | null>(null)
  const addRectRef = useRef<BoxRect | null>(null)
  const addStartRef = useRef<{
    clientX: number
    clientY: number
    start?: { x: number; y: number }
    fresh: boolean
  } | null>(null)
  const addLastMoveRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const stageRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null)
  const cfgRef = useRef({ stageId, enabled, mode, pageW, pageH, defaultBox, emptyHint, onCommit })
  cfgRef.current = { stageId, enabled, mode, pageW, pageH, defaultBox, emptyHint, onCommit }

  const measureStage = (): Promise<{ left: number; top: number; width: number; height: number } | null> =>
    new Promise((resolve) => {
      Taro.createSelectorQuery()
        .select(`#${cfgRef.current.stageId}`)
        .boundingClientRect()
        .exec((res: any) => {
          const r = Array.isArray(res) ? res[0] : res
          if (r && r.width > 0 && r.height > 0) {
            const rect = { left: Number(r.left), top: Number(r.top), width: Number(r.width), height: Number(r.height) }
            stageRef.current = rect
            resolve(rect)
            return
          }
          resolve(stageRef.current)
        })
    })

  const resetAdd = () => {
    addStartRef.current = null
    addLastMoveRef.current = null
    addRectRef.current = null
    setAddRect(null)
  }

  useEffect(() => {
    if (!mode || !enabled || !stageId) return
    void measureStage()
    const t = setTimeout(() => {
      void measureStage()
    }, 150)
    return () => clearTimeout(t)
  }, [mode, enabled, stageId])

  const clearSignatureRef = useRef(resetKey)
  useEffect(() => {
    if (clearSignatureRef.current === resetKey) return
    clearSignatureRef.current = resetKey
    addStartRef.current = null
    addLastMoveRef.current = null
    addRectRef.current = null
    setAddRect(null)
  }, [resetKey])

  /** 屏幕坐标 → 页像素（相对照片展示盒；未量到返回 null） */
  const clientToPage = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const r = stageRef.current
    const { pageW: pw, pageH: ph } = cfgRef.current
    if (!r || !(r.width > 0) || !(r.height > 0) || !(pw > 0) || !(ph > 0)) return null
    return {
      x: Math.max(0, Math.min(pw, ((clientX - r.left) * pw) / r.width)),
      y: Math.max(0, Math.min(ph, ((clientY - r.top) * ph) / r.height)),
    }
  }

  const applyAddPreview = (
    st: { clientX: number; clientY: number; start?: { x: number; y: number } },
    clientX: number,
    clientY: number,
  ) => {
    if (!st.start) st.start = clientToPage(st.clientX, st.clientY) || undefined
    if (!st.start) return
    const cur = clientToPage(clientX, clientY)
    if (!cur) return
    const box: BoxRect = {
      x0: Math.round(Math.min(st.start.x, cur.x)),
      y0: Math.round(Math.min(st.start.y, cur.y)),
      x1: Math.round(Math.max(st.start.x, cur.x)),
      y1: Math.round(Math.max(st.start.y, cur.y)),
    }
    addRectRef.current = box
    setAddRect(box)
  }

  const onAddStart = (e: any) => {
    if (!cfgRef.current.enabled || !cfgRef.current.mode) return
    const t = e?.touches?.[0]
    if (!t) return
    const cx = Number(t.clientX)
    const cy = Number(t.clientY)
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return
    // 先把起点按现有量测记下（拖动立刻有反应），同时每次起手重测展示盒位置
    const st = { clientX: cx, clientY: cy, start: clientToPage(cx, cy) || undefined, fresh: false }
    addStartRef.current = st
    addLastMoveRef.current = null
    addRectRef.current = null
    setAddRect(null)
    void measureStage().then(() => {
      if (addStartRef.current !== st) return
      st.fresh = true
      const at = clientToPage(st.clientX, st.clientY)
      if (at) st.start = at
      const mv = addLastMoveRef.current
      if (mv) applyAddPreview(st, mv.clientX, mv.clientY)
    })
  }

  const onAddMove = (e: any) => {
    const st = addStartRef.current
    const t = e?.touches?.[0]
    if (!st || !t) return
    const cx = Number(t.clientX)
    const cy = Number(t.clientY)
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return
    addLastMoveRef.current = { clientX: cx, clientY: cy }
    applyAddPreview(st, cx, cy)
  }

  const onAddEnd = (e: any) => {
    const st = addStartRef.current
    const dragged = addRectRef.current
    const m = cfgRef.current.mode
    addStartRef.current = null
    addLastMoveRef.current = null
    addRectRef.current = null
    setAddRect(null)
    if (!m || !cfgRef.current.enabled || e?.type === 'touchcancel' || !st) return
    const draggedOk = !!dragged
      && dragged.x1 - dragged.x0 >= BOX_MIN_PAGE_PX
      && dragged.y1 - dragged.y0 >= BOX_MIN_PAGE_PX
    if (draggedOk && dragged) {
      cfgRef.current.onCommit(dragged, m)
      return
    }
    const placeAtTouch = (at: { x: number; y: number } | null) => {
      const box = at ? cfgRef.current.defaultBox(at, m) : null
      if (!box) {
        Taro.showToast({ title: cfgRef.current.emptyHint(m), icon: 'none' })
        return
      }
      cfgRef.current.onCommit(box, m)
    }
    if (st.fresh && st.start) {
      placeAtTouch(st.start)
      return
    }
    void measureStage().then(() => {
      if (addStartRef.current !== null) return
      placeAtTouch(clientToPage(st.clientX, st.clientY) || st.start || null)
    })
  }

  return { addRect, onAddStart, onAddMove, onAddEnd, resetAdd, measureStage }
}
