/**
 * D-281 / P-122 + D-282 / P-123：「自动分题」页的拍题区（照片 + 分题框叠加 + 序号条 + 单题操作 + 手动纠框）。
 *
 * 交互（思傅 2026-12-18 拍板 / D-282 P2）：
 *  - 拍照 / 选图后直接自动分题（由页面在选图确认后调 recognizeAutoSplit，本组件负责展示与点选）；
 *  - 框的粒度：一道题的框在一起（一道大题含多道小题 = 一个框 + 一个序号），不是一道题的不框在一起；
 *  - 点框或下方序号 → 选中该题 → 操作条对本题生效：编辑文字 / 看大图 / 裁出题图 / 移入·移出收件箱 / 删除本题；
 *  - P2 手动纠框（D-282）：选中后可在框内拖动移动、拖四角手柄改大小（夹紧页内、最小边限制），
 *    抬手才提交 `onAdjustBox`；D-294 起调框后由页面按当前框重新划分隐藏识别文字；
 *  - D-295 分段框逐段可调：跨栏/跨页题按分段渲染，每段都有独立手势层（拖动移动、拖四角改大小），
 *    抬手提交 `onAdjustBox(gi, box, segIndex)` 只回写被拖的那一段，段序不变；
 *  - D-297 手柄样式对齐图片编辑器裁剪框：四角 18×18 白边 3px + 半透明绿底方块，四条边 32×3 白色细条
 *    （贴在框外 6px），外层透明热区保证可拖面积不缩水；
 *  - D-296 拖边改大小：除四角外四条边中点也有手柄（t/b/l/r），拖某条边只动那一条边
 *    （对边与另一轴不动、被拖边不越过对边、夹紧页内），与四角共用同一拖拽/提交链路；
 *  - D-294 手动加题：点「＋ 手动加题」后在照片上手绘一个新框（松手完成），给漏分/并成一题的卷子补题；
 *  - D-298 给题目加图形：选中题目后点「＋ 加图形」在照片上手绘框住本题对应的图形（多题共用图组时手动框选），
 *    松手提交 `onAddFigure(gi, box)` 由页面裁剪并追加到本题；已加图形按所在页画虚线蓝框（图N），
 *    操作条下方有缩略图可点开放大 / 点 × 移除；
 *  - D-294 裁图按钮整理：「裁出题图」并入「调整题图」（按当前框裁出→编辑器精修→确认为本题题图）；
 *  - 只有选中的框才有手势层（静态 catchMove 防滚动抢手势），未选中的框保持纯点击，不干扰页面滚动。
 * 坐标：后端 box 是页像素（OCR 输入图坐标系），本组件按 page 尺寸换算到屏上固定展示盒，
 * 与 wrongq-box-editor 同法（measureImageSize 量自然尺寸 → 盒宽高严格按原图比例）。
 */
import { View, Text, Image as TaroImage, ScrollView } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { Camera } from 'lucide-react-taro'
import { Card } from '@/components/ui/card'
import { getWindowSize } from '@/lib/device-info'
// 🔴 D-229：库内 webp 的尺寸测量（getImageInfo 读不出）
import { measureImageSize } from '@/lib/image-measure'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND, DANGER } from '@/lib/theme'
import { circledNumber, moveBoxBy, fitAdjustedBox, resizeBoxByEdge, type AutoFigure, type BoxRect, type DraftBoxGroup } from '@/lib/question-box-groups'

export type AutoGroupAction = 'edit' | 'toggle' | 'preview' | 'delete' | 'refine'

type DragMode = 'move' | 'tl' | 'tr' | 'bl' | 'br' | 't' | 'b' | 'l' | 'r'

/** 框最小边（页像素）：防止拖成退化框（裁图要求 ≥1px，这里给足可点大小） */
const MIN_BOX_PAGE_PX = 12
/** 起手位移阈值（屏幕 px）：小于它当点击，不进入拖拽 */
const DRAG_START_PX = 4
/** D-298：本题已添加图形的虚线框颜色（与题目绿框区分） */
const FIGURE_COLOR = '#2563EB'

interface AutoSplitBoardProps {
  imageSrc: string
  page?: { w: number; h: number }
  /** D-293：当前展示页下标（0 起）；多段题只画本页上的分段框 */
  pageIndex?: number
  groups: DraftBoxGroup[]
  activeGroup: number | null
  /**
   * D-283 / P-124（多图/多页）：各组在**全部页**中的全局序号（1 起；缺省按 groups 下标 gi+1）。
   * 多页时第 2 页的①接着第 1 页往下编号，与草稿卡片序号一致。
   */
  groupNumbers?: number[]
  busy: boolean
  /** 本次是否已识别出文字结果（无框时用于区分「没分出题」与「有文字但没定位到框」） */
  hasDrafts: boolean
  /** D-285：自动分题按框入库模式下文字不对用户展示（隐藏随题保存）⇒ 不渲染「编辑文字」入口 */
  textHidden?: boolean
  /** 当前选中组的成员是否全部勾选（决定按钮文案「移出收件箱 / 选入收件箱」） */
  activeAllSelected: boolean
  onPick: () => void
  onEditImage: () => void
  onReload: () => void
  onSelectGroup: (gi: number) => void
  onAction: (action: AutoGroupAction, gi: number) => void
  /** D-282：手动拖拽纠框提交（页像素、已夹紧页内；只在该组被选中后可拖）；D-295：segIndex = 被拖分段下标（缺省 0） */
  onAdjustBox?: (gi: number, box: BoxRect, segIndex?: number) => void
  /** D-294：手动加题——在照片上手绘的新框（页像素、已夹紧页内）；不传则不显示「＋ 手动加题」 */
  onAddBox?: (box: BoxRect) => void
  /** D-298：选中题目已添加的图形（跨页按 page_index 画在本页照片上；缩略图可放大 / 移除） */
  activeFigures?: AutoFigure[]
  /** D-298：给选中题目加图形——在照片上手绘的图形框（页像素、已夹紧页内）；不传则不显示「＋ 加图形」 */
  onAddFigure?: (gi: number, box: BoxRect) => void
  /** D-298：移除选中题目的第 figureIndex 张图形 */
  onRemoveFigure?: (gi: number, figureIndex: number) => void
}

function ActionChip({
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
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text className="block text-xs" style={{ color: danger ? DANGER : BRAND_TEXT }}>
        {label}
      </Text>
    </View>
  )
}

const CORNERS: DragMode[] = ['tl', 'tr', 'bl', 'br']
/** D-296：四条边手柄（拖边只动被拖的那条边，t 上 / b 下 / l 左 / r 右） */
const EDGES: DragMode[] = ['t', 'b', 'l', 'r']
/** 手柄全集：四角 + 四边（共用同一套手势与抬手提交链路） */
const HANDLES: DragMode[] = [...CORNERS, ...EDGES]

export default function AutoSplitBoard(props: AutoSplitBoardProps) {
  const {
    imageSrc,
    page,
    pageIndex,
    groups,
    activeGroup,
    groupNumbers,
    busy,
    hasDrafts,
    textHidden = false,
    activeAllSelected,
    onPick,
    onEditImage,
    onReload,
    onSelectGroup,
    onAction,
    onAdjustBox,
    onAddBox,
    activeFigures,
    onAddFigure,
    onRemoveFigure,
  } = props
  const [nat, setNat] = useState({ w: 0, h: 0 })
  /** 拖拽中的实时框（仅影响显示；抬手才提交）；D-295：si = 正在拖的段下标 */
  const [drag, setDrag] = useState<{ gi: number; si: number; box: BoxRect } | null>(null)
  const dragRef = useRef<{
    gi: number
    si: number
    mode: DragMode
    startX: number
    startY: number
    startBox: BoxRect
    moved: boolean
  } | null>(null)
  const dragLastRef = useRef<BoxRect | null>(null)
  const suppressClickRef = useRef(false)
  // D-294 手动加题：adding = 正在等用户在照片上手绘新框；addRect = 拖拽中的实时框（页像素）
  const [adding, setAdding] = useState(false)
  // D-298 给题目加图形：addingFigure = 正在等用户为选中题目手绘图形框（与 adding 共用同一手绘层，互斥）
  const [addingFigure, setAddingFigure] = useState(false)
  const [addRect, setAddRect] = useState<BoxRect | null>(null)
  const addStartRef = useRef<{ clientX: number; clientY: number; start?: { x: number; y: number } } | null>(null)
  const addRectRef = useRef<BoxRect | null>(null)
  const stageRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null)

  useEffect(() => {
    if (!imageSrc) {
      setNat({ w: 0, h: 0 })
      return
    }
    let alive = true
    measureImageSize(imageSrc)
      .then((info) => {
        if (!alive) return
        setNat({ w: info.width || 0, h: info.height || 0 })
      })
      .catch(() => {
        if (alive) setNat({ w: 0, h: 0 })
      })
    return () => {
      alive = false
    }
  }, [imageSrc])

  /** D-294：量照片展示盒在屏幕上的位置（手绘框的 clientX/Y → 页像素换算基准） */
  const measureStage = () => {
    Taro.createSelectorQuery()
      .select('#auto-split-stage')
      .boundingClientRect((r: any) => {
        if (r && r.width > 0 && r.height > 0) {
          stageRef.current = { left: r.left, top: r.top, width: r.width, height: r.height }
        }
      })
      .exec()
  }
  useEffect(() => {
    if (!imageSrc) {
      setAdding(false)
      setAddingFigure(false)
      setAddRect(null)
      return
    }
    if (!adding && !addingFigure) return
    measureStage()
    const t = setTimeout(measureStage, 150)
    return () => clearTimeout(t)
  }, [adding, addingFigure, imageSrc])

  /** D-298：切页 / 换图 / 换选题目时退出加图形模式（避免把图形加到别的题或别的页） */
  useEffect(() => {
    setAddingFigure(false)
    setAddRect(null)
    addRectRef.current = null
    addStartRef.current = null
  }, [activeGroup, pageIndex, imageSrc])

  const cardInnerW = Math.max(240, getWindowSize().width - 64)
  const dispW = cardInnerW
  /** 展示盒高：优先图片自然比例，量不到时退回 page 比例（两者本应一致） */
  const aspectH =
    nat.w > 0 && nat.h > 0 ? nat.h / nat.w : page && page.w > 0 && page.h > 0 ? page.h / page.w : 0.75
  const dispH = Math.round(dispW * aspectH)

  const pw = page && page.w > 0 ? page.w : nat.w
  const ph = page && page.h > 0 ? page.h : nat.h
  const sx = pw > 0 ? dispW / pw : 0
  const sy = ph > 0 ? dispH / ph : 0
  const canPlace = !!imageSrc && pw > 0 && ph > 0
  const active = activeGroup !== null ? groups[activeGroup] : undefined
  const canAdjust = !!onAdjustBox && !busy && canPlace
  /** D-283：多页全局序号（缺省 gi+1） */
  const groupNo = (gi: number): number => {
    const v = groupNumbers ? groupNumbers[gi] : 0
    return v && v > 0 ? v : gi + 1
  }

  const onDragStart = (gi: number, si: number, mode: DragMode, e: any) => {
    if (!canAdjust || activeGroup !== gi) return
    const g = groups[gi]
    const t = e?.touches?.[0]
    if (!g || !t) return
    const pageNo = pageIndex ?? 0
    const segs = g.segments && g.segments.length ? g.segments : [{ box: g.box, page_index: pageNo }]
    const seg = segs[si]
    if (!seg) return
    if (mode !== 'move') e?.stopPropagation?.()
    dragRef.current = {
      gi,
      si,
      mode,
      startX: t.clientX,
      startY: t.clientY,
      startBox: { ...seg.box },
      moved: false,
    }
    dragLastRef.current = { ...seg.box }
  }

  const onDragMove = (e: any) => {
    const d = dragRef.current
    if (!d) return
    const t = e?.touches?.[0]
    if (!t) return
    const rawDx = t.clientX - d.startX
    const rawDy = t.clientY - d.startY
    if (!d.moved) {
      if (Math.hypot(rawDx, rawDy) < DRAG_START_PX) return
      d.moved = true
    }
    // 屏幕位移 → 页像素位移（按展示盒与实际页尺寸的比例换算，与框渲染互为逆运算）
    const ddx = rawDx * (pw / dispW)
    const ddy = rawDy * (ph / dispH)
    const b = d.startBox
    let nb: BoxRect
    const pageDim = { w: pw, h: ph }
    if (d.mode === 'move') {
      nb = moveBoxBy(b, ddx, ddy, pageDim)
    } else if (d.mode === 't' || d.mode === 'b' || d.mode === 'l' || d.mode === 'r') {
      // D-296：拖四条边改大小（只动被拖的那条边；不越过对边、至少保留最小边、夹紧页内）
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
    setDrag({ gi: d.gi, si: d.si, box: nb })
  }

  const onDragEnd = () => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    const final = dragLastRef.current
    dragLastRef.current = null
    setDrag(null)
    if (!d.moved || !final) return
    // 拖完抬手浏览器可能补发一次 click：短暂吞掉，避免把刚调好的框重新点选成别的组
    suppressClickRef.current = true
    setTimeout(() => {
      suppressClickRef.current = false
    }, 80)
    onAdjustBox?.(d.gi, final, d.si)
  }

  /** D-294：屏幕坐标 → 页像素（相对照片展示盒；未量到返回 null） */
  const clientToPage = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const r = stageRef.current
    if (!r || !(r.width > 0) || !(r.height > 0) || !(pw > 0) || !(ph > 0)) return null
    return {
      x: Math.max(0, Math.min(pw, ((clientX - r.left) * pw) / r.width)),
      y: Math.max(0, Math.min(ph, ((clientY - r.top) * ph) / r.height)),
    }
  }

  const onAddStart = (e: any) => {
    if (!onAddBox && !onAddFigure) return
    const t = e?.touches?.[0]
    if (!t) return
    if (!stageRef.current) measureStage()
    addStartRef.current = { clientX: t.clientX, clientY: t.clientY }
    addRectRef.current = null
    setAddRect(null)
  }
  const onAddMove = (e: any) => {
    const st = addStartRef.current
    const t = e?.touches?.[0]
    if (!st || !t) return
    if (!stageRef.current) measureStage()
    if (!st.start) st.start = clientToPage(st.clientX, st.clientY) || undefined
    const cur = clientToPage(t.clientX, t.clientY)
    if (!st.start || !cur) return
    const box: BoxRect = {
      x0: Math.round(Math.min(st.start.x, cur.x)),
      y0: Math.round(Math.min(st.start.y, cur.y)),
      x1: Math.round(Math.max(st.start.x, cur.x)),
      y1: Math.round(Math.max(st.start.y, cur.y)),
    }
    addRectRef.current = box
    setAddRect(box)
  }
  const onAddEnd = () => {
    const final = addRectRef.current
    const figMode = addingFigure
    addStartRef.current = null
    addRectRef.current = null
    setAddRect(null)
    if (!final) return
    if (final.x1 - final.x0 < MIN_BOX_PAGE_PX || final.y1 - final.y0 < MIN_BOX_PAGE_PX) {
      Taro.showToast({
        title: figMode ? '框太小了，请重新拖一个框住图形的范围' : '框太小了，请重新拖一个框住题目的范围',
        icon: 'none',
      })
      return
    }
    if (figMode) {
      setAddingFigure(false)
      if (activeGroup !== null && onAddFigure) onAddFigure(activeGroup, final)
      return
    }
    setAdding(false)
    onAddBox?.(final)
  }

  return (
    <Card className="rounded-2xl border-border p-4 mb-4">
      <View className="flex flex-row items-center justify-between mb-3">
        <Text className="block text-sm font-medium text-foreground">拍照自动分题</Text>
        <Text className="block text-xs text-muted-foreground">拍完自动分题并编号</Text>
      </View>

      {!imageSrc ? (
        <View
          className="w-full h-48 rounded-xl flex flex-col items-center justify-center"
          style={{ backgroundColor: 'var(--brand-soft)', border: '1.5px solid var(--brand-line)' }}
          onClick={onPick}
        >
          <Camera size={40} color={BRAND_TEXT} />
          <Text className="block text-base font-medium mt-3" style={{ color: BRAND_TEXT }}>
            点击拍照 / 从相册选择
          </Text>
          <Text className="block text-sm text-muted-foreground mt-1">
            拍完自动分题：每道题一个框，并按题目顺序编号
          </Text>
        </View>
      ) : (
        <>
          {/* 图 + 分题框叠加 */}
          <View className="flex flex-row justify-center">
            <View id="auto-split-stage" style={{ width: dispW, height: dispH, position: 'relative' }}>
              <TaroImage
                src={imageSrc}
                mode="aspectFit"
                style={{ width: dispW, height: dispH, borderRadius: 8 }}
              />
              {canPlace
                ? groups.flatMap((g, gi) => {
                    const isActive = gi === activeGroup
                    const dragging = !!drag && drag.gi === gi
                    const pageNo = pageIndex ?? 0
                    const allSegs = g.segments && g.segments.length
                      ? g.segments
                      : [{ box: g.box, page_index: pageNo }]
                    // D-295：保留分段在组内的真实下标（跨页组只画本页段；拖动提交按真实下标回写）
                    const segEntries = allSegs
                      .map((s, idx) => ({ s, idx }))
                      .filter(({ s }) => s.page_index === pageNo)
                    const shown = segEntries.length
                      ? segEntries
                      : [{ s: { box: g.box, page_index: pageNo }, idx: 0 }]
                    return shown.map(({ s: seg, idx: segIdx }, si) => {
                      const liveBox = dragging && drag && drag.si === segIdx ? drag.box : seg.box
                      const left = Math.round(liveBox.x0 * sx)
                      const top = Math.round(liveBox.y0 * sy)
                      const w = Math.max(10, Math.round((liveBox.x1 - liveBox.x0) * sx))
                      const h = Math.max(10, Math.round((liveBox.y1 - liveBox.y0) * sy))
                      return (
                        <View
                          key={`box-${gi}-${segIdx}`}
                          onClick={(e) => {
                            e?.stopPropagation?.()
                            if (suppressClickRef.current) return
                            onSelectGroup(gi)
                          }}
                          style={{
                            position: 'absolute',
                            left,
                            top,
                            width: w,
                            height: h,
                            borderWidth: isActive ? 2.5 : 1.5,
                            borderStyle: 'solid',
                            borderColor: isActive ? BRAND_TEXT : BRAND,
                            backgroundColor: isActive
                              ? dragging
                                ? 'rgba(16, 185, 129, 0.18)'
                                : 'rgba(16, 185, 129, 0.12)'
                              : 'rgba(16, 185, 129, 0.05)',
                            borderRadius: 4,
                            boxSizing: 'border-box',
                          }}
                        >
                          {/* 序号徽标（只标在本题第一段左上角） */}
                          {si === 0 ? (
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
                                backgroundColor: isActive ? BRAND : '#fff',
                                borderWidth: 1,
                                borderStyle: 'solid',
                                borderColor: BRAND_TEXT,
                                borderRadius: 3,
                              }}
                            >
                              <Text
                                className="block"
                                style={{
                                  fontSize: 11,
                                  lineHeight: '18px',
                                  fontWeight: 600,
                                  color: isActive ? BRAND_FOREGROUND : BRAND_TEXT,
                                }}
                              >
                                {circledNumber(groupNo(gi))}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      )
                    })
                  })
                : null}
              {/* D-298：选中题已添加的图形 —— 按所在页画在本页照片上（虚线蓝框 + 「图N」徽标，不拦手势） */}
              {activeGroup !== null && canPlace
                ? (activeFigures || []).map((f, fi) => {
                    if (!f || f.page_index !== (pageIndex ?? 0)) return null
                    const left = Math.round(f.box.x0 * sx)
                    const top = Math.round(f.box.y0 * sy)
                    const w = Math.max(10, Math.round((f.box.x1 - f.box.x0) * sx))
                    const h = Math.max(10, Math.round((f.box.y1 - f.box.y0) * sy))
                    return (
                      <View
                        key={`figure-${activeGroup}-${fi}`}
                        style={{
                          position: 'absolute',
                          left,
                          top,
                          width: w,
                          height: h,
                          zIndex: 2,
                          borderWidth: 1.5,
                          borderStyle: 'dashed',
                          borderColor: FIGURE_COLOR,
                          backgroundColor: 'rgba(37, 99, 235, 0.06)',
                          borderRadius: 4,
                          boxSizing: 'border-box',
                          pointerEvents: 'none',
                        }}
                      >
                        <View
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            height: 16,
                            paddingLeft: 4,
                            paddingRight: 4,
                            display: 'flex',
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: FIGURE_COLOR,
                            borderBottomRightRadius: 3,
                          }}
                        >
                          <Text className="block" style={{ fontSize: 10, lineHeight: '16px', color: '#fff', fontWeight: 600 }}>
                            {`图${fi + 1}`}
                          </Text>
                        </View>
                      </View>
                    )
                  })
                : null}
              {/* D-282 P2 手动纠框：仅选中框上有手势层（静态 catchMove 防滚动抢手势），拖动移动 / 四角改大小。
                  D-295：跨栏/跨页题的每段各有独立手势层 —— 每段都能单独拖动、拖四角或四条边改大小，段序不变。 */}
              {active && activeGroup !== null && canAdjust && !adding && !addingFigure
                ? (() => {
                    const pageNo = pageIndex ?? 0
                    const allSegs = active.segments && active.segments.length
                      ? active.segments
                      : [{ box: active.box, page_index: pageNo }]
                    const entries = allSegs
                      .map((s, idx) => ({ box: s.box, page_index: s.page_index, idx }))
                      .filter((s) => s.page_index === pageNo)
                    const targets = entries.length ? entries : [{ box: active.box, page_index: pageNo, idx: 0 }]
                    return targets.map(({ box: segBox, idx: segIdx }) => {
                      const liveBox = drag && drag.gi === activeGroup && drag.si === segIdx ? drag.box : segBox
                      const left = Math.round(liveBox.x0 * sx)
                      const top = Math.round(liveBox.y0 * sy)
                      const w = Math.max(10, Math.round((liveBox.x1 - liveBox.x0) * sx))
                      const h = Math.max(10, Math.round((liveBox.y1 - liveBox.y0) * sy))
                      return (
                        <View
                          key={`handle-layer-${activeGroup}-${segIdx}`}
                          catchMove
                          onTouchStart={(e) => onDragStart(activeGroup, segIdx, 'move', e)}
                          onTouchMove={onDragMove}
                          onTouchEnd={onDragEnd}
                          onTouchCancel={onDragEnd}
                          onClick={(e) => {
                            e?.stopPropagation?.()
                            if (suppressClickRef.current) return
                            onSelectGroup(activeGroup)
                          }}
                          style={{
                            position: 'absolute',
                            left,
                            top,
                            width: w,
                            height: h,
                            zIndex: 3,
                            backgroundColor: 'transparent',
                            overflow: 'visible',
                          }}
                        >
                          {HANDLES.map((handle) => {
                            // D-297：手柄外观参照图片编辑器的裁剪框（image-editor 矩形裁剪同款）——
                            // 四角：18×18 白边 3px + 半透明品牌绿底方块（居中于角）；
                            // 四条边：中点 32×3 白色细条（贴在框外 6px，与裁剪框边手柄一致）。
                            // 外层仅作透明触摸热区（不增加视觉占位）；HANDLES 全集与拖拽链路沿用 D-296。
                            const isEdgeH = handle === 't' || handle === 'b'
                            const isEdgeV = handle === 'l' || handle === 'r'
                            const isEdge = isEdgeH || isEdgeV
                            const reach = isEdge ? 12 : 14
                            const pos: Record<string, number | string> = { position: 'absolute' }
                            if (handle === 'tl' || handle === 'bl' || handle === 'l') pos.left = -reach
                            if (handle === 'tr' || handle === 'br' || handle === 'r') pos.right = -reach
                            if (handle === 'tl' || handle === 'tr' || handle === 't') pos.top = -reach
                            if (handle === 'bl' || handle === 'br' || handle === 'b') pos.bottom = -reach
                            // 边手柄沿所在边中点居中（外层热区：横边 36×24、竖边 24×36）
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
                                key={`handle-${segIdx}-${handle}`}
                                onTouchStart={(e) => onDragStart(activeGroup, segIdx, handle, e)}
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
                                      backgroundColor: 'rgba(16, 185, 129, 0.9)',
                                      boxSizing: 'border-box',
                                    }}
                                  />
                                )}
                              </View>
                            )
                          })}
                        </View>
                      )
                    })
                  })()
                : null}
              {/* D-294 手动加题 / D-298 加图形：覆盖整张照片的手绘层（catchMove 防页面滚动抢手势），松手提交新框 */}
              {((adding && onAddBox) || (addingFigure && onAddFigure)) ? (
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
                    zIndex: 5,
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
                        borderColor: BRAND_TEXT,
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

          {addingFigure ? (
            <Text className="block text-xs text-center mt-2" style={{ color: BRAND_TEXT }}>
              在照片上拖动，框住要加给本题的图形（松手完成）；太小会自动取消
            </Text>
          ) : adding ? (
            <Text className="block text-xs text-center mt-2" style={{ color: BRAND_TEXT }}>
              在照片上拖动，框住要补充的那道题（松手完成）；太小会自动取消
            </Text>
          ) : busy ? (
            <Text className="block text-xs text-center mt-2" style={{ color: BRAND_TEXT }}>
              正在自动分题，请稍候…
            </Text>
          ) : groups.length > 0 ? (
            <Text className="block text-xs text-muted-foreground mt-2">
              点框或下方序号选中题目；选中后可拖动框移动、拖四角或四条边改范围（看大图 / 调整题图按新框，隐藏文字同步按新框重划），框内是一整道题（含小题）。分题少了一道：点「＋ 手动加题」在照片上手绘新框补上；多题共用图组被框在一起：选中本题点「＋ 加图形」手绘框出本题的图形。跨栏 / 跨页题已按分段框出并自动拼接为一张题图：每段都能单独拖动、拖四角或四条边改大小，段序不变
            </Text>
          ) : (
            <Text className="block text-xs text-muted-foreground mt-2">
              {hasDrafts
                ? '题目已按文字列出，但没能定位到题目框；可重新分题或换一张更清晰的照片，下方文字仍可正常编辑保存'
                : '这次没分出题目：可点「重新分题」或换一张更清楚的照片（纸张摆正、光线均匀）'}
            </Text>
          )}

          {/* 序号条：与框一一对应 */}
          {groups.length > 0 ? (
            <ScrollView scrollX className="w-full mt-2" style={{ whiteSpace: 'nowrap' }}>
              <View style={{ display: 'inline-flex', flexDirection: 'row', paddingTop: 4, paddingBottom: 4 }}>
                {groups.map((g, gi) => {
                  const isActive = gi === activeGroup
                  return (
                    <View
                      key={`chip-${gi}`}
                      onClick={() => onSelectGroup(gi)}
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
                        backgroundColor: isActive ? BRAND : '#fff',
                        borderWidth: 1,
                        borderStyle: 'solid',
                        borderColor: isActive ? BRAND : '#ece8e0',
                      }}
                    >
                      <Text
                        className="block text-xs whitespace-nowrap"
                        style={{ color: isActive ? BRAND_FOREGROUND : BRAND_TEXT, fontWeight: isActive ? 600 : 400 }}
                      >
                        {circledNumber(groupNo(gi))}
                        {g.members.length > 1 ? `·${g.members.length}小题` : ''}
                      </Text>
                    </View>
                  )
                })}
              </View>
            </ScrollView>
          ) : null}

          {/* 选中本题后的操作条 */}
          {activeGroup !== null && active && !busy ? (
            <View className="mt-3 rounded-xl border border-border p-3">
              <Text className="block text-sm font-medium text-foreground">
                已选 {circledNumber(groupNo(activeGroup))}
                {active.members.length > 1 ? `（含 ${active.members.length - 1} 道小题，同框一起操作）` : ''}
              </Text>
              <View className="flex flex-row flex-wrap gap-2 mt-2">
                {!textHidden ? <ActionChip label="编辑文字" onTap={() => onAction('edit', activeGroup)} /> : null}
                <ActionChip label="看大图" onTap={() => onAction('preview', activeGroup)} />
                <ActionChip label="调整题图" onTap={() => onAction('refine', activeGroup)} />
                {onAddFigure ? (
                  <ActionChip
                    label={addingFigure ? '取消加图形' : '＋ 加图形'}
                    onTap={() => {
                      if (busy) return
                      if (addingFigure) {
                        setAddingFigure(false)
                        setAddRect(null)
                        addRectRef.current = null
                        addStartRef.current = null
                      } else {
                        setAdding(false)
                        measureStage()
                        setAddRect(null)
                        setAddingFigure(true)
                      }
                    }}
                    disabled={busy}
                  />
                ) : null}
                <ActionChip
                  label={activeAllSelected ? '移出收件箱' : '选入收件箱'}
                  onTap={() => onAction('toggle', activeGroup)}
                />
                <ActionChip label="删除本题" danger onTap={() => onAction('delete', activeGroup)} />
              </View>
              {activeFigures && activeFigures.length ? (
                <View className="mt-2">
                  <Text className="block text-xs text-muted-foreground">
                    本题图形 {activeFigures.length} 张（存入收件箱时随题一起保存；点图可放大，点 × 移除）
                  </Text>
                  <View className="flex flex-row flex-wrap gap-2 mt-1">
                    {activeFigures.map((f, fi) => (
                      <View key={`figure-thumb-${fi}`} style={{ position: 'relative', width: 56, height: 56 }}>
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
                        {onRemoveFigure ? (
                          <View
                            onClick={(e) => {
                              e?.stopPropagation?.()
                              if (activeGroup !== null) onRemoveFigure(activeGroup, fi)
                            }}
                            style={{
                              position: 'absolute',
                              right: -6,
                              top: -6,
                              width: 20,
                              height: 20,
                              borderRadius: 10,
                              display: 'flex',
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'center',
                              backgroundColor: DANGER,
                            }}
                          >
                            <Text className="block" style={{ fontSize: 12, lineHeight: '18px', color: '#fff', fontWeight: 600 }}>
                              ×
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
              <Text className="block text-xs text-muted-foreground mt-2">
                {textHidden
                  ? '拖动框可移位置，拖四角或四条边可改范围（跨栏 / 跨页题每段单独调，按阅读序拼接）；「＋ 加图形」可在照片上手绘框出本题对应的图形（多题共用图组时可加多张，随题保存）；存入收件箱时按当前框裁图作为本题题图，识别文字按当前框重新划分后随题隐藏保存。「调整题图」可先按当前框裁出，再用完整编辑器裁剪 / 旋转 / 灰度 / 高清后设为本题题图'
                  : '拖动框可移位置，拖四角或四条边可改范围；「＋ 加图形」可在照片上手绘框出本题对应的图形；纠框只影响本题框与隐藏识别文字（看大图 / 调整题图按新框裁图）。「调整题图」可先按当前框裁出，再用完整编辑器裁剪 / 旋转 / 灰度 / 高清后设为本题题图'}
              </Text>
            </View>
          ) : null}

          {/* 图操作：重拍 / 编辑裁剪（确认后自动重新分题） / 重新分题 */}
          <View className="flex flex-row flex-wrap gap-2 mt-3">
            <ActionChip label="重拍 / 换图" onTap={onPick} disabled={busy} />
            <ActionChip label="裁剪原图" onTap={onEditImage} disabled={busy} />
            {onAddBox ? (
              <ActionChip
                label={adding ? '取消加题' : '＋ 手动加题'}
                onTap={() => {
                  if (busy) return
                  if (adding) {
                    setAdding(false)
                    setAddRect(null)
                    addRectRef.current = null
                    addStartRef.current = null
                  } else {
                    measureStage()
                    setAddRect(null)
                    setAdding(true)
                  }
                }}
                disabled={busy}
              />
            ) : null}
            <ActionChip label={busy ? '分题中…' : '重新分题'} onTap={onReload} disabled={busy} />
          </View>
        </>
      )}
    </Card>
  )
}
