/**
 * D-303 / P-143：「题答分传」按题号存储框选区域看板。
 *
 * 与自动分题同一套框选操作口径（复用 question-box-groups 的移动/四角/四边/默认框纯函数）：
 *  - 在来源页上叠加本题的题目框（绿实线 + 题序号）、答案框（橙虚线「答」）、题目图形（蓝虚线 + 题序号）；
 *  - 点框或题号选中本题，选中区域可拖动移动、拖四角 / 四条边改大小（夹紧页内、最小边 12）；
 *  - 答案框可加在同一页或其它页（先切页再点「＋ 加答案框」），题目也可跨页补框；
 *  - 「＋ 加图形」在照片上手绘框出图形，裁图随题保存；
 *  - 「删除所选区域」删除当前框（题目框删空则整题移除），「删除本题」整题移除；
 *  - 「＋ 手动加题」在照片上手绘新题目框（直接点一下在点击处生成默认选框）；
 *  - 🚫 不显示文字输入：OCR 文字只按当前框重划后隐藏随题保存（由页面重算 ocr_text）。
 */
import { View, Text, Image as TaroImage, ScrollView } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { getWindowSize } from '@/lib/device-info'
import { measureImageSize } from '@/lib/image-measure'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND, DANGER } from '@/lib/theme'
import {
  circledNumber, moveBoxBy, fitAdjustedBox, resizeBoxByEdge, defaultBoxAtPoint,
  type BoxRect, type BoxEdge,
} from '@/lib/question-box-groups'
import type { SplitQuestion, SplitRegionKind } from '@/lib/split-regions'

export interface SplitBoardPageInfo {
  id: number
  url: string
  w: number
  h: number
}

type DragMode = 'move' | BoxEdge | 'tl' | 'tr' | 'bl' | 'br'
type AddMode = 'question' | 'stem' | 'answer' | 'figure'

const CORNERS: DragMode[] = ['tl', 'tr', 'bl', 'br']
const EDGES: DragMode[] = ['t', 'b', 'l', 'r']
const HANDLES: DragMode[] = [...CORNERS, ...EDGES]

/** 最小边（页像素）与起手位移阈值（屏幕 px） */
const MIN_BOX_PAGE_PX = 12
const DRAG_START_PX = 4
/** 三色区域：题目品牌绿 / 答案橙 / 图形蓝 */
const ANSWER_COLOR = '#C2410C'
const FIGURE_COLOR = '#2563EB'
const DEFAULT_RATIO = {
  question: { w: 0.56, h: 0.14 },
  stem: { w: 0.44, h: 0.12 },
  answer: { w: 0.34, h: 0.16 },
  figure: { w: 0.34, h: 0.22 },
}

export interface SplitRegionBoardProps {
  pages: SplitBoardPageInfo[]
  activePage: number
  /** 页面文字识别/保存进行中：禁用拖拽与手绘 */
  busy?: boolean
  questions: SplitQuestion[]
  onSwitchPage: (i: number) => void
  onAdjustRegion: (qid: number, kind: SplitRegionKind, index: number, box: BoxRect) => void
  onAddQuestion: (box: BoxRect) => void
  onAddRegion: (qid: number, kind: 'stem' | 'answer', box: BoxRect) => void
  onAddFigure: (qid: number, box: BoxRect) => void
  onDeleteRegion: (qid: number, kind: SplitRegionKind, index: number) => void
  onDeleteQuestion: (qid: number) => void
  onRenameQuestion: (qid: number) => void
}

interface ActiveRegion {
  qid: number
  kind: SplitRegionKind
  index: number
}

function RegionChip({
  label,
  onTap,
  danger = false,
  disabled = false,
}: {
  label: string
  onTap: () => void
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <View
      onClick={() => {
        if (!disabled) onTap()
      }}
      style={{
        height: 34,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: 10,
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: danger ? 'rgba(168, 50, 31, 0.06)' : 'var(--brand-soft)',
        borderWidth: 1,
        borderStyle: 'solid',
        borderColor: danger ? 'rgba(168, 50, 31, 0.25)' : 'var(--brand-line)',
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text className="block text-sm" style={{ color: danger ? DANGER : BRAND_TEXT }}>
        {label}
      </Text>
    </View>
  )
}

export default function SplitRegionBoard(props: SplitRegionBoardProps) {
  const {
    pages,
    activePage,
    busy = false,
    questions,
    onSwitchPage,
    onAdjustRegion,
    onAddQuestion,
    onAddRegion,
    onAddFigure,
    onDeleteRegion,
    onDeleteQuestion,
    onRenameQuestion,
  } = props
  const curPage = pages[activePage]
  const [nat, setNat] = useState({ w: 0, h: 0 })
  const [activeQid, setActiveQid] = useState<number | null>(null)
  const [activeReg, setActiveReg] = useState<ActiveRegion | null>(null)
  const [addingMode, setAddingMode] = useState<AddMode | null>(null)
  const [drag, setDrag] = useState<{ qid: number; kind: SplitRegionKind; index: number; box: BoxRect } | null>(null)
  const dragRef = useRef<{
    qid: number
    kind: SplitRegionKind
    index: number
    mode: DragMode
    startX: number
    startY: number
    startBox: BoxRect
    moved: boolean
  } | null>(null)
  const dragLastRef = useRef<BoxRect | null>(null)
  const suppressClickRef = useRef(false)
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

  const imageSrc = curPage?.url || ''

  useEffect(() => {
    if (!imageSrc) {
      setNat({ w: 0, h: 0 })
      return
    }
    let alive = true
    measureImageSize(imageSrc)
      .then((info) => {
        if (alive) setNat({ w: info.width || 0, h: info.height || 0 })
      })
      .catch(() => {
        if (alive) setNat({ w: 0, h: 0 })
      })
    return () => {
      alive = false
    }
  }, [imageSrc])

  // 数据变化后校正选中项（题被删除/区域被删空时清掉悬空引用）
  useEffect(() => {
    if (activeQid === null) {
      if (activeReg) setActiveReg(null)
      return
    }
    const q = questions.find((x) => x.id === activeQid)
    if (!q) {
      setActiveQid(null)
      setActiveReg(null)
      return
    }
    if (!activeReg || activeReg.qid !== activeQid) return
    const len = activeReg.kind === 'figure'
      ? q.figures.length
      : activeReg.kind === 'stem'
        ? q.stemSegments.length
        : q.answerSegments.length
    if (activeReg.index >= len) setActiveReg(null)
  }, [questions, activeQid, activeReg])

  // 切页 / 换图：退出当前手绘与拖动
  const pageKey = `${curPage?.id ?? 0}:${activePage}:${imageSrc}`
  useEffect(() => {
    setAddingMode(null)
    setAddRect(null)
    addRectRef.current = null
    addStartRef.current = null
    addLastMoveRef.current = null
    dragRef.current = null
    dragLastRef.current = null
    setDrag(null)
  }, [pageKey])

  const cardInnerW = Math.max(240, getWindowSize().width - 64)
  const dispW = cardInnerW
  const aspectH = nat.w > 0 && nat.h > 0
    ? nat.h / nat.w
    : curPage && curPage.w > 0 && curPage.h > 0
      ? curPage.h / curPage.w
      : 0.75
  const dispH = Math.round(dispW * aspectH)
  const pw = curPage && curPage.w > 0 ? curPage.w : nat.w
  const ph = curPage && curPage.h > 0 ? curPage.h : nat.h
  const sx = pw > 0 ? dispW / pw : 0
  const sy = ph > 0 ? dispH / ph : 0
  const canPlace = !!imageSrc && pw > 0 && ph > 0
  const canEdit = canPlace && !busy

  const activeQuestion = activeQid !== null ? questions.find((q) => q.id === activeQid) : undefined
  const activeIndex = activeQid !== null ? questions.findIndex((q) => q.id === activeQid) : -1

  const boxOfRegion = (q: SplitQuestion, reg: ActiveRegion): BoxRect | null => {
    if (reg.kind === 'figure') return q.figures[reg.index]?.box || null
    const seg = (reg.kind === 'stem' ? q.stemSegments : q.answerSegments)[reg.index]
    return seg?.box || null
  }
  const activeBox = activeQuestion && activeReg && activeReg.qid === activeQuestion.id
    ? boxOfRegion(activeQuestion, activeReg)
    : null
  const activeBoxOnPage = activeQuestion && activeReg && activeBox
    ? (() => {
        const pi = activeReg.kind === 'figure'
          ? activeQuestion.figures[activeReg.index]?.page_index
          : (activeReg.kind === 'stem' ? activeQuestion.stemSegments : activeQuestion.answerSegments)[activeReg.index]?.page_index
        return pi === activePage
      })()
    : false

  /** 选中本题：默认把当前页上的第一块区域设为「所选区域」 */
  const selectQuestion = (q: SplitQuestion) => {
    setActiveQid(q.id)
    let first: ActiveRegion | null = null
    const stemIdx = q.stemSegments.findIndex((s) => s.page_index === activePage)
    if (stemIdx >= 0) first = { qid: q.id, kind: 'stem', index: stemIdx }
    if (!first) {
      const ansIdx = q.answerSegments.findIndex((s) => s.page_index === activePage)
      if (ansIdx >= 0) first = { qid: q.id, kind: 'answer', index: ansIdx }
    }
    if (!first) {
      const figIdx = q.figures.findIndex((f) => f.page_index === activePage)
      if (figIdx >= 0) first = { qid: q.id, kind: 'figure', index: figIdx }
    }
    setActiveReg(first)
  }

  const measureStage = (): Promise<{ left: number; top: number; width: number; height: number } | null> =>
    new Promise((resolve) => {
      Taro.createSelectorQuery()
        .select('#split-region-stage')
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

  useEffect(() => {
    if (!addingMode || !imageSrc) return
    void measureStage()
    const t = setTimeout(() => {
      void measureStage()
    }, 150)
    return () => clearTimeout(t)
  }, [addingMode, imageSrc])

  // ── 已有区域：选中 + 拖动移动 / 拖四角 / 四条边改大小 ──
  const onDragStart = (e: any) => {
    if (!canEdit || !activeQuestion || !activeReg || !activeBox || !activeBoxOnPage) return
    const t = e?.touches?.[0]
    if (!t) return
    dragRef.current = {
      qid: activeReg.qid,
      kind: activeReg.kind,
      index: activeReg.index,
      mode: 'move',
      startX: Number(t.clientX),
      startY: Number(t.clientY),
      startBox: { ...activeBox },
      moved: false,
    }
    dragLastRef.current = { ...activeBox }
  }

  const onHandleStart = (mode: DragMode, e: any) => {
    if (!canEdit || !activeQuestion || !activeReg || !activeBox || !activeBoxOnPage) return
    const t = e?.touches?.[0]
    if (!t) return
    e?.stopPropagation?.()
    dragRef.current = {
      qid: activeReg.qid,
      kind: activeReg.kind,
      index: activeReg.index,
      mode,
      startX: Number(t.clientX),
      startY: Number(t.clientY),
      startBox: { ...activeBox },
      moved: false,
    }
    dragLastRef.current = { ...activeBox }
  }

  const onDragMove = (e: any) => {
    const d = dragRef.current
    if (!d) return
    const t = e?.touches?.[0]
    if (!t) return
    const rawDx = Number(t.clientX) - d.startX
    const rawDy = Number(t.clientY) - d.startY
    if (!d.moved) {
      if (Math.hypot(rawDx, rawDy) < DRAG_START_PX) return
      d.moved = true
    }
    const ddx = rawDx * (pw / dispW)
    const ddy = rawDy * (ph / dispH)
    const b = d.startBox
    const pageDim = { w: pw, h: ph }
    let nb: BoxRect
    if (d.mode === 'move') {
      nb = moveBoxBy(b, ddx, ddy, pageDim)
    } else if (d.mode === 't' || d.mode === 'b' || d.mode === 'l' || d.mode === 'r') {
      nb = resizeBoxByEdge(b, d.mode, ddx, ddy, pageDim, MIN_BOX_PAGE_PX)
    } else {
      const raw: BoxRect = { ...b }
      if (d.mode === 'tl' || d.mode === 'bl') raw.x0 = b.x0 + ddx
      if (d.mode === 'tr' || d.mode === 'br') raw.x1 = b.x1 + ddx
      if (d.mode === 'tl' || d.mode === 'tr') raw.y0 = b.y0 + ddy
      if (d.mode === 'bl' || d.mode === 'br') raw.y1 = b.y1 + ddy
      nb = fitAdjustedBox(raw, pageDim, MIN_BOX_PAGE_PX)
    }
    const last = dragLastRef.current
    if (last && nb.x0 === last.x0 && nb.y0 === last.y0 && nb.x1 === last.x1 && nb.y1 === last.y1) return
    dragLastRef.current = nb
    setDrag({ qid: d.qid, kind: d.kind, index: d.index, box: nb })
  }

  const onDragEnd = () => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    const final = dragLastRef.current
    dragLastRef.current = null
    setDrag(null)
    if (!d.moved || !final) return
    suppressClickRef.current = true
    setTimeout(() => {
      suppressClickRef.current = false
    }, 80)
    onAdjustRegion(d.qid, d.kind, d.index, final)
  }

  // ── 手绘新增：手动加题 / 补题目框 / 加答案框 / 加图形 ──
  const clientToPage = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const r = stageRef.current
    if (!r || !(r.width > 0) || !(r.height > 0) || !(pw > 0) || !(ph > 0)) return null
    return {
      x: Math.max(0, Math.min(pw, ((clientX - r.left) * pw) / r.width)),
      y: Math.max(0, Math.min(ph, ((clientY - r.top) * ph) / r.height)),
    }
  }
  const defaultBoxAt = (at: { x: number; y: number }, mode: AddMode): BoxRect | null => {
    if (!(pw > 0) || !(ph > 0)) return null
    const ratio = DEFAULT_RATIO[mode]
    return defaultBoxAtPoint(at, { w: pw, h: ph }, ratio.w, ratio.h, MIN_BOX_PAGE_PX)
  }
  const commitAdd = (box: BoxRect, mode: AddMode) => {
    setAddingMode(null)
    if (mode === 'question') {
      onAddQuestion(box)
      return
    }
    if (activeQid === null) return
    if (mode === 'figure') onAddFigure(activeQid, box)
    else onAddRegion(activeQid, mode, box)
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
    if (!addingMode) return
    const t = e?.touches?.[0]
    if (!t) return
    const cx = Number(t.clientX)
    const cy = Number(t.clientY)
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return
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
    const mode = addingMode
    addStartRef.current = null
    addLastMoveRef.current = null
    addRectRef.current = null
    setAddRect(null)
    if (!mode || e?.type === 'touchcancel' || !st) return
    const draggedOk = !!dragged
      && dragged.x1 - dragged.x0 >= MIN_BOX_PAGE_PX
      && dragged.y1 - dragged.y0 >= MIN_BOX_PAGE_PX
    if (draggedOk && dragged) {
      commitAdd(dragged, mode)
      return
    }
    const placeAtTouch = (at: { x: number; y: number } | null) => {
      const box = at ? defaultBoxAt(at, mode) : null
      if (!box) {
        Taro.showToast({ title: '请先在照片上点一下或拖出范围', icon: 'none' })
        return
      }
      commitAdd(box, mode)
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

  const toggleAdding = (mode: AddMode) => {
    if (busy) return
    if (addingMode === mode) {
      setAddingMode(null)
      setAddRect(null)
      addStartRef.current = null
      addLastMoveRef.current = null
      addRectRef.current = null
      return
    }
    if ((mode === 'stem' || mode === 'answer' || mode === 'figure') && activeQid === null) {
      Taro.showToast({ title: '请先选中一道题', icon: 'none' })
      return
    }
    dragRef.current = null
    dragLastRef.current = null
    setDrag(null)
    addStartRef.current = null
    addLastMoveRef.current = null
    addRectRef.current = null
    void measureStage()
    setAddRect(null)
    setAddingMode(mode)
  }

  const regionLabel = (reg: ActiveRegion): string => {
    if (reg.kind === 'answer') return `答案框 ${reg.index + 1}`
    if (reg.kind === 'figure') return `图形 ${reg.index + 1}`
    return `题目框 ${reg.index + 1}`
  }

  const addHint = (mode: AddMode): string => {
    if (mode === 'question') return '在照片上拖动，框住新题目区域（从按压处开始，松手完成）；直接点一下会在点击处生成默认选框，再拖动或拖四角 / 四条边调整'
    if (mode === 'stem') return '在照片上拖动，补框本题在当前页的题目区域（跨栏 / 跨页题可切到其它页继续补）；直接点一下生成默认选框'
    if (mode === 'answer') return '在照片上拖动，框出本题的答案区域（可在同一页或切到其它页添加）；直接点一下生成默认选框'
    return '在照片上拖动，框出本题的题目图形（裁图随题保存）；直接点一下生成默认选框'
  }

  const renderBox = (
    q: SplitQuestion,
    kind: SplitRegionKind,
    index: number,
    box: BoxRect,
    badge: string,
  ) => {
    const isQActive = activeQid === q.id
    const isRegActive = activeReg && activeReg.qid === q.id && activeReg.kind === kind && activeReg.index === index
    const color = kind === 'answer' ? ANSWER_COLOR : kind === 'figure' ? FIGURE_COLOR : BRAND
    const bg = kind === 'answer'
      ? (isRegActive ? 'rgba(194, 65, 12, 0.16)' : 'rgba(194, 65, 12, 0.05)')
      : kind === 'figure'
        ? (isRegActive ? 'rgba(37, 99, 235, 0.14)' : 'rgba(37, 99, 235, 0.05)')
        : (isQActive ? 'rgba(16, 185, 129, 0.14)' : 'rgba(16, 185, 129, 0.05)')
    const left = Math.round(box.x0 * sx)
    const top = Math.round(box.y0 * sy)
    const w = Math.max(10, Math.round((box.x1 - box.x0) * sx))
    const h = Math.max(10, Math.round((box.y1 - box.y0) * sy))
    return (
      <View
        key={`split-box-${q.id}-${kind}-${index}`}
        onClick={(e) => {
          e?.stopPropagation?.()
          if (suppressClickRef.current) return
          setActiveQid(q.id)
          setActiveReg({ qid: q.id, kind, index })
        }}
        style={{
          position: 'absolute',
          left,
          top,
          width: w,
          height: h,
          borderWidth: isRegActive ? 2.5 : 1.5,
          borderStyle: (kind === 'answer' || kind === 'figure') ? 'dashed' : 'solid',
          borderColor: color,
          backgroundColor: bg,
          borderRadius: 4,
          boxSizing: 'border-box',
          zIndex: kind === 'figure' ? 3 : 2,
        }}
      >
        <View
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            minWidth: 20,
            height: 20,
            paddingLeft: 4,
            paddingRight: 4,
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: kind === 'answer' ? ANSWER_COLOR : kind === 'figure' ? FIGURE_COLOR : (isQActive ? BRAND : '#fff'),
            borderWidth: 1,
            borderStyle: 'solid',
            borderColor: color,
            borderRadius: 3,
          }}
        >
          <Text
            className="block"
            style={{
              fontSize: 12,
              lineHeight: '18px',
              fontWeight: 600,
              color: (kind === 'answer' || kind === 'figure' || isQActive) ? '#fff' : BRAND_TEXT,
            }}
          >
            {badge}
          </Text>
        </View>
      </View>
    )
  }

  const liveActiveBox = activeBox && activeReg && drag
    && drag.qid === activeReg.qid && drag.kind === activeReg.kind && drag.index === activeReg.index
    ? drag.box
    : activeBox

  return (
    <Card className="rounded-2xl border-border p-4 mb-4">
      <View className="flex flex-row items-center justify-between mb-3">
        <Text className="block text-sm font-semibold text-foreground">区域看板（{questions.length} 题）</Text>
        <Text className="block text-sm text-muted-foreground">按题号存储框选区域 · 文字隐藏随题保存</Text>
      </View>

      {pages.length > 1 ? (
        <ScrollView scrollX className="w-full mb-2" style={{ whiteSpace: 'nowrap' }}>
          <View style={{ display: 'inline-flex', flexDirection: 'row', paddingTop: 2, paddingBottom: 2 }}>
            {pages.map((p, i) => {
              const isAct = i === activePage
              const cnt = questions.reduce((n, q) => n
                + q.stemSegments.filter((s) => s.page_index === i).length
                + q.answerSegments.filter((s) => s.page_index === i).length
                + q.figures.filter((f) => f.page_index === i).length, 0)
              return (
                <View
                  key={`split-page-${p.id}`}
                  onClick={() => {
                    if (i !== activePage) onSwitchPage(i)
                  }}
                  style={{
                    marginRight: 8,
                    paddingLeft: 12,
                    paddingRight: 12,
                    height: 32,
                    borderRadius: 10,
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: isAct ? BRAND : '#fff',
                    borderWidth: 1,
                    borderStyle: 'solid',
                    borderColor: isAct ? BRAND : '#ece8e0',
                  }}
                >
                  <Text
                    className="block text-sm whitespace-nowrap"
                    style={{ color: isAct ? BRAND_FOREGROUND : BRAND_TEXT, fontWeight: isAct ? 600 : 400 }}
                  >
                    第 {i + 1} 页{cnt ? ` · ${cnt} 框` : ''}
                  </Text>
                </View>
              )
            })}
          </View>
        </ScrollView>
      ) : null}

      {!curPage ? (
        <View className="w-full h-32 rounded-xl flex items-center justify-center"
          style={{ border: '1px dashed #C9C2B8' }}
        >
          <Text className="block text-sm text-muted-foreground">请先在上方「来源页」添加图片</Text>
        </View>
      ) : (
        <View className="flex flex-row justify-center">
          <View id="split-region-stage" style={{ width: dispW, height: dispH, position: 'relative' }}>
            <TaroImage
              src={imageSrc}
              mode="aspectFit"
              style={{ width: dispW, height: dispH, borderRadius: 8 }}
            />
            {canPlace
              ? questions.flatMap((q, qi) => {
                  const out: Array<{ key: string; node: ReactNode }> = []
                  q.stemSegments.forEach((s, idx) => {
                    if (s.page_index !== activePage) return
                    const badge = circledNumber(qi + 1)
                    out.push({
                      key: `s-${q.id}-${idx}`,
                      node: renderBox(q, 'stem', idx, s.box, badge),
                    })
                  })
                  q.answerSegments.forEach((s, idx) => {
                    if (s.page_index !== activePage) return
                    out.push({
                      key: `a-${q.id}-${idx}`,
                      node: renderBox(q, 'answer', idx, s.box, '答'),
                    })
                  })
                  q.figures.forEach((f, idx) => {
                    if (f.page_index !== activePage) return
                    out.push({
                      key: `f-${q.id}-${idx}`,
                      node: renderBox(q, 'figure', idx, f.box, circledNumber(qi + 1)),
                    })
                  })
                  return out.map((o) => o.node)
                })
              : null}

            {/* 选中区域的拖拽手势层：拖框移动 / 拖四角 / 拖四条边改大小 */}
            {canPlace && canEdit && activeQuestion && activeReg && activeBoxOnPage && liveActiveBox && !addingMode ? (
              <View
                catchMove
                onTouchStart={onDragStart}
                onTouchMove={onDragMove}
                onTouchEnd={onDragEnd}
                onTouchCancel={onDragEnd}
                onClick={(e) => e?.stopPropagation?.()}
                style={{
                  position: 'absolute',
                  left: Math.round(liveActiveBox.x0 * sx),
                  top: Math.round(liveActiveBox.y0 * sy),
                  width: Math.max(10, Math.round((liveActiveBox.x1 - liveActiveBox.x0) * sx)),
                  height: Math.max(10, Math.round((liveActiveBox.y1 - liveActiveBox.y0) * sy)),
                  zIndex: 4,
                  backgroundColor: 'transparent',
                  overflow: 'visible',
                }}
              >
                {HANDLES.map((handle) => {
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
                  const handleColor = activeReg.kind === 'answer'
                    ? 'rgba(194, 65, 12, 0.9)'
                    : activeReg.kind === 'figure'
                      ? 'rgba(37, 99, 235, 0.9)'
                      : 'rgba(16, 185, 129, 0.9)'
                  return (
                    <View
                      key={`split-handle-${handle}`}
                      onTouchStart={(e) => onHandleStart(handle, e)}
                      onClick={(e) => e?.stopPropagation?.()}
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
                            backgroundColor: handleColor,
                            boxSizing: 'border-box',
                          }}
                        />
                      )}
                    </View>
                  )
                })}
              </View>
            ) : null}

            {/* 手绘层：手动加题 / 补题目框 / 加答案框 / 加图形（松手提交） */}
            {canPlace && canEdit && addingMode ? (
              <View
                catchMove
                onTouchStart={onAddStart}
                onTouchMove={onAddMove}
                onTouchEnd={onAddEnd}
                onTouchCancel={onAddEnd}
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: '100%',
                  height: '100%',
                  zIndex: 6,
                  backgroundColor: 'rgba(16, 185, 129, 0.04)',
                }}
              >
                {addRect ? (
                  <View
                    style={{
                      position: 'absolute',
                      left: Math.round(addRect.x0 * sx),
                      top: Math.round(addRect.y0 * sy),
                      width: Math.max(6, Math.round((addRect.x1 - addRect.x0) * sx)),
                      height: Math.max(6, Math.round((addRect.y1 - addRect.y0) * sy)),
                      borderWidth: 2,
                      borderStyle: 'dashed',
                      borderColor: addingMode === 'answer' ? ANSWER_COLOR : BRAND_TEXT,
                      backgroundColor: 'rgba(16, 185, 129, 0.16)',
                      borderRadius: 4,
                      boxSizing: 'border-box',
                    }}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      )}

      {curPage ? (
        addingMode ? (
          <Text className="block text-sm mt-2" style={{ color: BRAND_TEXT }}>
            {addHint(addingMode)}
          </Text>
        ) : busy ? (
          <Text className="block text-sm mt-2" style={{ color: BRAND_TEXT }}>
            正在处理本页文字，请稍候…
          </Text>
        ) : (
          <Text className="block text-sm text-muted-foreground mt-2">
            {questions.length
              ? '点框或题号选中本题；选中后再点框可拖动移动、拖四角 / 四条边改大小；文字不显示，保存时按当前框隐藏随题保存'
              : '「＋ 手动加题」在照片上框出题目区域；或在上方「题号提取」按题号定位后存入区域'}
          </Text>
        )
      ) : null}

      {/* 题号条：与存储的题号一一对应 */}
      {questions.length > 0 ? (
        <ScrollView scrollX className="w-full mt-2" style={{ whiteSpace: 'nowrap' }}>
          <View style={{ display: 'inline-flex', flexDirection: 'row', paddingTop: 4, paddingBottom: 4 }}>
            {questions.map((q, i) => {
              const isAct = q.id === activeQid
              return (
                <View
                  key={`split-chip-${q.id}`}
                  onClick={() => selectQuestion(q)}
                  style={{
                    marginRight: 8,
                    paddingLeft: 12,
                    paddingRight: 12,
                    height: 32,
                    borderRadius: 10,
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: isAct ? BRAND : '#fff',
                    borderWidth: 1,
                    borderStyle: 'solid',
                    borderColor: isAct ? BRAND : '#ece8e0',
                  }}
                >
                  <Text
                    className="block text-sm whitespace-nowrap"
                    style={{ color: isAct ? BRAND_FOREGROUND : BRAND_TEXT, fontWeight: isAct ? 600 : 400 }}
                  >
                    {circledNumber(i + 1)}{q.label ? ` ${q.label}` : ''}
                    {q.answerSegments.length ? ` ·答${q.answerSegments.length}` : ''}
                    {q.figures.length ? ` ·图${q.figures.length}` : ''}
                  </Text>
                </View>
              )
            })}
          </View>
        </ScrollView>
      ) : null}

      {activeQuestion ? (
        <View className="mt-3 rounded-xl border border-border p-3">
          <Text className="block text-sm font-medium text-foreground">
            已选第 {activeIndex + 1} 题{activeQuestion.label ? `（题号 ${activeQuestion.label}）` : '（未设题号）'}
            {activeReg ? ` · 已选${regionLabel(activeReg)}` : ''}
          </Text>
          <Text className="block text-sm text-muted-foreground mt-1">
            隐藏文字 {activeQuestion.ocrText.length} 字（不显示，保存时按当前框重划并随题保存）
          </Text>
          <View className="flex flex-row flex-wrap gap-2 mt-2">
            <RegionChip label="改题号" onTap={() => onRenameQuestion(activeQuestion.id)} disabled={busy} />
            <RegionChip
              label={addingMode === 'stem' ? '取消补框' : '＋ 补题目框'}
              onTap={() => toggleAdding('stem')}
              disabled={busy}
            />
            <RegionChip
              label={addingMode === 'answer' ? '取消加答案框' : '＋ 加答案框'}
              onTap={() => toggleAdding('answer')}
              disabled={busy}
            />
            <RegionChip
              label={addingMode === 'figure' ? '取消加图形' : '＋ 加图形'}
              onTap={() => toggleAdding('figure')}
              disabled={busy}
            />
            <RegionChip
              label="删除所选区域"
              danger
              onTap={() => {
                if (!activeReg) return
                onDeleteRegion(activeReg.qid, activeReg.kind, activeReg.index)
                setActiveReg(null)
              }}
              disabled={busy || !activeReg}
            />
            <RegionChip
              label="删除本题"
              danger
              onTap={() => {
                onDeleteQuestion(activeQuestion.id)
                setActiveQid(null)
                setActiveReg(null)
              }}
              disabled={busy}
            />
          </View>
          {activeReg ? (
            <Text className="block text-sm mt-2" style={{ color: BRAND_TEXT }}>
              当前选中：{regionLabel(activeReg)}（可拖动 / 拖四角或四条边调整；点照片其它框可切换所选区域）
            </Text>
          ) : (
            <Text className="block text-sm mt-2" style={{ color: '#8A7F72' }}>
              本题当前页没有框选区域，可点「＋ 补题目框 / ＋ 加答案框」在照片上框出，或切到其它页选中框
            </Text>
          )}
          {activeQuestion.figures.length ? (
            <View className="mt-2">
              <Text className="block text-sm text-muted-foreground">
                本题图形 {activeQuestion.figures.length} 张（随题保存；点图放大，点 × 移除）
              </Text>
              <View className="flex flex-row flex-wrap gap-2 mt-1">
                {activeQuestion.figures.map((f, fi) => (
                  <View key={`split-fig-${fi}`} style={{ position: 'relative', width: 56, height: 56 }}>
                    <TaroImage
                      src={f.url}
                      mode="aspectFill"
                      onClick={() => {
                        if (f.url) void Taro.previewImage({ urls: [f.url], current: f.url })
                      }}
                      style={{
                        width: 56,
                        height: 56,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderStyle: 'solid',
                        borderColor: FIGURE_COLOR,
                        backgroundColor: '#fff',
                      }}
                    />
                    <View
                      onClick={(e) => {
                        e?.stopPropagation?.()
                        onDeleteRegion(activeQuestion.id, 'figure', fi)
                      }}
                      style={{
                        position: 'absolute',
                        right: -8,
                        top: -8,
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: DANGER,
                      }}
                    >
                      <Text className="block" style={{ fontSize: 14, lineHeight: '22px', color: '#fff', fontWeight: 600 }}>
                        ×
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </View>
      ) : (
        <Text className="block text-sm text-muted-foreground mt-2">
          点题目框或下方题号选中本题；选中后可拖动 / 拖四角或四条边调整框、补答案框、加图形或删除框选区域
        </Text>
      )}

      <View className="flex flex-row flex-wrap gap-2 mt-3">
        <RegionChip
          label={addingMode === 'question' ? '取消手动加题' : '＋ 手动加题'}
          onTap={() => toggleAdding('question')}
          disabled={busy || !canPlace}
        />
      </View>
    </Card>
  )
}
