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
 *    松手提交 `onAddFigure(gi, box)` 由页面裁剪并追加到本题；操作条下方有缩略图可点开放大 / 点 × 移除；
 *  - D-299 加图形体验：全部题目的图形按所在页常显蓝色虚线框，左上角标「所属分题序号」（不再标图1/图2）；
 *    图形框可点选后拖动移动、拖四角 / 四条边改大小（选中显示蓝底手柄 + 白细条，抬手提交 `onAdjustFigure`）；
 *  - D-299 手绘起手/点击兜底：手绘层每次起手重新量展示盒位置（防滚动后旧位置把起点算到图底），
 *    拖动框从按压点开始；没拖动（点一下）或框太小时在点击处生成默认选框（`defaultBoxAtPoint`）；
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
import { circledNumber, moveBoxBy, fitAdjustedBox, resizeBoxByEdge, defaultBoxAtPoint, type AutoFigure, type BoxRect, type DraftBoxGroup } from '@/lib/question-box-groups'

export type AutoGroupAction = 'edit' | 'toggle' | 'preview' | 'delete' | 'refine'

type DragMode = 'move' | 'tl' | 'tr' | 'bl' | 'br' | 't' | 'b' | 'l' | 'r'

/** 框最小边（页像素）：防止拖成退化框（裁图要求 ≥1px，这里给足可点大小） */
const MIN_BOX_PAGE_PX = 12
/** 起手位移阈值（屏幕 px）：小于它当点击，不进入拖拽 */
const DRAG_START_PX = 4
/** D-298：图形框颜色（蓝色虚线，与题目绿框区分） */
const FIGURE_COLOR = '#2563EB'
/** D-299：点击照片未拖动时，默认选框宽高比例（相对页宽 / 页高）：题目框宽扁、图形框偏方 */
const QUESTION_BOX_RATIO = { w: 0.56, h: 0.14 }
const FIGURE_BOX_RATIO = { w: 0.34, h: 0.22 }

/** D-299：看板上的图形项（gi = 所属题组在当前页 groups 的下标；fi = 该题 auto_figures 下标） */
export interface AutoFigureItem {
  gi: number
  fi: number
  figure: AutoFigure
}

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
  /** D-298 / D-299：全部题目已添加的图形（按所在页常显蓝色虚线框 + 所属分题序号；可点选拖动 / 拖角边改大小） */
  figures?: AutoFigureItem[]
  /** D-298：给选中题目加图形——在照片上手绘的图形框（页像素、已夹紧页内）；不传则不显示「＋ 加图形」 */
  onAddFigure?: (gi: number, box: BoxRect) => void
  /** D-299：拖动 / 拖角边调整某个图形框（gi 所属题组、figureIndex 该题 auto_figures 下标） */
  onAdjustFigure?: (gi: number, figureIndex: number, box: BoxRect) => void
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
    figures,
    onAddFigure,
    onAdjustFigure,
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
  /**
   * D-299：手绘起手态 —— fresh = 本次起手已在 touchstart 重新量过展示盒位置（量回前先按旧位置预览，
   * 量回后按最新位置校正起点），避免页面 / ScrollView 滚动后仍用旧位置把起点算到图片最底部。
   */
  const addStartRef = useRef<{
    clientX: number
    clientY: number
    start?: { x: number; y: number }
    fresh: boolean
  } | null>(null)
  /** D-299：最近一次拖动点（量回新位置后按它重算预览框） */
  const addLastMoveRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const addRectRef = useRef<BoxRect | null>(null)
  const stageRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null)
  // D-299：图形框选中 / 拖动实时态（gi 所属题组、fi 该题 auto_figures 下标）
  const [figSel, setFigSel] = useState<{ gi: number; fi: number } | null>(null)
  const [figDrag, setFigDrag] = useState<{ gi: number; fi: number; box: BoxRect } | null>(null)
  const figDragRef = useRef<{
    gi: number
    fi: number
    mode: DragMode
    startX: number
    startY: number
    startBox: BoxRect
    moved: boolean
  } | null>(null)
  const figDragLastRef = useRef<BoxRect | null>(null)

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

  /**
   * D-294：量照片展示盒在屏幕上的位置（手绘框的 clientX/Y → 页像素换算基准）。
   * D-299：改为 Promise —— 每次手绘起手都会重测一次（页面 / ScrollView 可能刚滚过，旧位置不可信），
   * 量回后调用方再校正起点 / 默认选框位置。
   */
  const measureStage = (): Promise<{ left: number; top: number; width: number; height: number } | null> =>
    new Promise((resolve) => {
      Taro.createSelectorQuery()
        .select('#auto-split-stage')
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
    if (!imageSrc) {
      setAdding(false)
      setAddingFigure(false)
      setAddRect(null)
      return
    }
    if (!adding && !addingFigure) return
    void measureStage()
    const t = setTimeout(() => {
      void measureStage()
    }, 150)
    return () => clearTimeout(t)
  }, [adding, addingFigure, imageSrc])

  /**
   * D-298：切页 / 换图 / 换选题目时退出加图形模式（避免把图形加到别的题或别的页）。
   * D-299：切页 / 换图同时清掉图形选中；从原题切到别的题时清掉原题的图形选中
   *（点图形切题时 figSel.gi 已等于新题组，保留选中）。
   */
  const prevActiveGroupRef = useRef<number | null>(activeGroup)
  useEffect(() => {
    setAddingFigure(false)
    setAddRect(null)
    addRectRef.current = null
    addStartRef.current = null
    addLastMoveRef.current = null
  }, [activeGroup, pageIndex, imageSrc])
  useEffect(() => {
    const prev = prevActiveGroupRef.current
    prevActiveGroupRef.current = activeGroup
    if (prev === activeGroup) return
    setFigSel((cur) => {
      if (!cur) return cur
      if (cur.gi === activeGroup) return cur
      return cur.gi === prev ? null : cur
    })
  }, [activeGroup])
  useEffect(() => {
    setFigSel(null)
    figDragRef.current = null
    setFigDrag(null)
  }, [pageIndex, imageSrc])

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
  /** D-299：全部图形项（缺省空）与选中题目的图形（按 fi 升序；缩略图 / 「本题图形 N 张」用） */
  const figureItems = figures || []
  const activeGroupFigures = activeGroup !== null
    ? figureItems.filter((it) => it && it.figure && it.gi === activeGroup).sort((a, b) => a.fi - b.fi)
    : []
  /** D-299：当前选中的图形（须仍存在；否则不显示手柄） */
  const selectedFig = figSel && figureItems.some((it) => it && it.gi === figSel.gi && it.fi === figSel.fi) ? figSel : null
  const figGrowRef = useRef<{ gi: number | null; count: number }>({ gi: null, count: 0 })
  useEffect(() => {
    const list = (figures || []).filter((it) => it && it.figure && it.gi === activeGroup).sort((a, b) => a.fi - b.fi)
    const prev = figGrowRef.current
    figGrowRef.current = { gi: activeGroup, count: list.length }
    if (activeGroup === null) return
    if (prev.gi === activeGroup && list.length > prev.count) {
      // D-299：刚给本题加上的新图形自动选中（显示手柄，可直接拖动 / 拖角边调大小）
      const pageNo = pageIndex ?? 0
      const onPage = list.filter((it) => it.figure.page_index === pageNo)
      const target = onPage.length ? onPage[onPage.length - 1] : list[list.length - 1]
      if (target) setFigSel({ gi: target.gi, fi: target.fi })
    }
  }, [activeGroup, pageIndex, figures])
  useEffect(() => {
    setFigSel((cur) => {
      if (!cur) return cur
      const exists = (figures || []).some((it) => it && it.gi === cur.gi && it.fi === cur.fi)
      return exists ? cur : null
    })
  }, [figures])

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

  /** D-299：点击处默认选框（题目框宽扁、图形框偏方；按页尺寸比例并夹紧页内） */
  const defaultAddBoxAt = (at: { x: number; y: number }, figMode: boolean): BoxRect | null => {
    if (!(pw > 0) || !(ph > 0)) return null
    const ratio = figMode ? FIGURE_BOX_RATIO : QUESTION_BOX_RATIO
    return defaultBoxAtPoint(at, { w: pw, h: ph }, ratio.w, ratio.h, MIN_BOX_PAGE_PX)
  }
  /** 松手落框：按模式退出手绘态并提交（加图形走 onAddFigure、加题走 onAddBox） */
  const commitAddBox = (final: BoxRect, figMode: boolean) => {
    if (figMode) {
      setAddingFigure(false)
      if (activeGroup !== null && onAddFigure) onAddFigure(activeGroup, final)
      return
    }
    setAdding(false)
    onAddBox?.(final)
  }
  /** D-299：按起点 + 当前触点更新手绘预览框（起点未量到时不画） */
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
    if (!onAddBox && !onAddFigure) return
    const t = e?.touches?.[0]
    if (!t) return
    const cx = Number(t.clientX)
    const cy = Number(t.clientY)
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return
    // D-299：先把起点按现有量测记下（拖动立刻有反应），同时每次起手重测展示盒位置 ——
    // 页面 / ScrollView 在点按钮后可能滚过，旧位置会把起点 y 算超页底（被夹成图片最底部）。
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
    const figMode = addingFigure
    addStartRef.current = null
    addLastMoveRef.current = null
    addRectRef.current = null
    setAddRect(null)
    if (e?.type === 'touchcancel' || !st) return
    const draggedOk = !!dragged
      && dragged.x1 - dragged.x0 >= MIN_BOX_PAGE_PX
      && dragged.y1 - dragged.y0 >= MIN_BOX_PAGE_PX
    if (draggedOk && dragged) {
      commitAddBox(dragged, figMode)
      return
    }
    // D-299：没拖出框（只点了一下）或框太小 ⇒ 默认在点击处生成一个可继续拖动 / 拖角边调整的选框
    const placeAtTouch = (at: { x: number; y: number } | null) => {
      const box = at ? defaultAddBoxAt(at, figMode) : null
      if (!box) {
        Taro.showToast({
          title: figMode ? '请先在照片上点一下或拖出图形范围' : '请先在照片上点一下或拖出题目范围',
          icon: 'none',
        })
        return
      }
      commitAddBox(box, figMode)
    }
    if (st.fresh && st.start) {
      placeAtTouch(st.start)
      return
    }
    // 起手重测还没回来（很快点了一下）：量回后再按点击位置落默认框
    void measureStage().then(() => {
      if (addStartRef.current !== null) return
      placeAtTouch(clientToPage(st.clientX, st.clientY) || st.start || null)
    })
  }

  // ---------------- D-299：图形框可点选、拖动移动、拖四角 / 四条边改大小 ----------------
  const canAdjustFigure = !!onAdjustFigure && !busy && canPlace
  const onFigDragStart = (gi: number, fi: number, mode: DragMode, e: any) => {
    if (!canAdjustFigure) return
    const item = (figures || []).find((it) => it && it.gi === gi && it.fi === fi)
    const t = e?.touches?.[0]
    if (!item || !t) return
    if (mode !== 'move') e?.stopPropagation?.()
    // 点 / 拖图形：选中该图形（显示手柄），并同步选中它所属的题目（操作条与缩略图跟着切换）
    setFigSel({ gi, fi })
    if (activeGroup !== gi) onSelectGroup(gi)
    figDragRef.current = {
      gi,
      fi,
      mode,
      startX: t.clientX,
      startY: t.clientY,
      startBox: { ...item.figure.box },
      moved: false,
    }
    figDragLastRef.current = { ...item.figure.box }
  }
  const onFigDragMove = (e: any) => {
    const d = figDragRef.current
    if (!d) return
    const t = e?.touches?.[0]
    if (!t) return
    const rawDx = t.clientX - d.startX
    const rawDy = t.clientY - d.startY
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
    const last = figDragLastRef.current
    if (last && nb.x0 === last.x0 && nb.y0 === last.y0 && nb.x1 === last.x1 && nb.y1 === last.y1) return
    figDragLastRef.current = nb
    setFigDrag({ gi: d.gi, fi: d.fi, box: nb })
  }
  const onFigDragEnd = () => {
    const d = figDragRef.current
    figDragRef.current = null
    if (!d) return
    const final = figDragLastRef.current
    figDragLastRef.current = null
    setFigDrag(null)
    if (!d.moved || !final) return
    suppressClickRef.current = true
    setTimeout(() => {
      suppressClickRef.current = false
    }, 80)
    onAdjustFigure?.(d.gi, d.fi, final)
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
              {/* D-298 + D-299：全部题目已添加的图形 —— 按所在页常显蓝色虚线框 + 左上角标「所属分题序号」；
                  图形框可点选、拖动移动、拖四角 / 四条边改大小（选中显示蓝底方块 + 白细条手柄，抬手提交 onAdjustFigure）。
                  zIndex 4/5 盖在题目框与题目手势层（3）之上，手绘层（6）之下。 */}
              {canPlace
                ? figureItems.map((entry) => {
                    if (!entry || !entry.figure) return null
                    const f = entry.figure
                    if (f.page_index !== (pageIndex ?? 0)) return null
                    const isSel = !!selectedFig && selectedFig.gi === entry.gi && selectedFig.fi === entry.fi
                    const liveBox = figDrag && figDrag.gi === entry.gi && figDrag.fi === entry.fi ? figDrag.box : f.box
                    const left = Math.round(liveBox.x0 * sx)
                    const top = Math.round(liveBox.y0 * sy)
                    const w = Math.max(10, Math.round((liveBox.x1 - liveBox.x0) * sx))
                    const h = Math.max(10, Math.round((liveBox.y1 - liveBox.y0) * sy))
                    return (
                      <View
                        key={`figure-${entry.gi}-${entry.fi}`}
                        catchMove
                        onTouchStart={(e) => onFigDragStart(entry.gi, entry.fi, 'move', e)}
                        onTouchMove={onFigDragMove}
                        onTouchEnd={onFigDragEnd}
                        onTouchCancel={onFigDragEnd}
                        onClick={(e) => {
                          e?.stopPropagation?.()
                        }}
                        style={{
                          position: 'absolute',
                          left,
                          top,
                          width: w,
                          height: h,
                          zIndex: isSel ? 5 : 4,
                          borderWidth: isSel ? 2 : 1.5,
                          borderStyle: 'dashed',
                          borderColor: FIGURE_COLOR,
                          backgroundColor: isSel ? 'rgba(37, 99, 235, 0.10)' : 'rgba(37, 99, 235, 0.06)',
                          borderRadius: 4,
                          boxSizing: 'border-box',
                          overflow: 'visible',
                        }}
                      >
                        {/* D-299：徽标显示「所属分题序号」（与题目绿框序号一致），不再标「图1 / 图2」 */}
                        <View
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            minWidth: 18,
                            height: 18,
                            paddingLeft: 3,
                            paddingRight: 3,
                            display: 'flex',
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: FIGURE_COLOR,
                            borderBottomRightRadius: 3,
                          }}
                        >
                          <Text className="block" style={{ fontSize: 10, lineHeight: '16px', color: '#fff', fontWeight: 600 }}>
                            {circledNumber(groupNo(entry.gi))}
                          </Text>
                        </View>
                        {isSel
                          ? HANDLES.map((handle) => {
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
                                  key={`fig-handle-${entry.gi}-${entry.fi}-${handle}`}
                                  onTouchStart={(e) => onFigDragStart(entry.gi, entry.fi, handle, e)}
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
                                        backgroundColor: 'rgba(37, 99, 235, 0.9)',
                                        boxSizing: 'border-box',
                                      }}
                                    />
                                  )}
                                </View>
                              )
                            })
                          : null}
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
              在照片上拖动，框住要加给本题的图形（从按压处开始，松手完成）；直接点一下会在点击处生成默认选框，再拖动或拖四角 / 四条边调整
            </Text>
          ) : adding ? (
            <Text className="block text-xs text-center mt-2" style={{ color: BRAND_TEXT }}>
              在照片上拖动，框住要补充的那道题（从按压处开始，松手完成）；直接点一下会在点击处生成默认选框，再拖动或拖四角 / 四条边调整
            </Text>
          ) : busy ? (
            <Text className="block text-xs text-center mt-2" style={{ color: BRAND_TEXT }}>
              正在自动分题，请稍候…
            </Text>
          ) : groups.length > 0 ? (
            <Text className="block text-xs text-muted-foreground mt-2">
              点框或下方序号选中题目；选中后可拖动框移动、拖四角或四条边改范围（看大图 / 调整题图按新框，隐藏文字同步按新框重划），框内是一整道题（含小题）。分题少了一道：点「＋ 手动加题」在照片上手绘新框补上（直接点一下会在点击处生成默认选框）；多题共用图组被框在一起：选中本题点「＋ 加图形」手绘框出本题的图形（直接点一下生成默认选框）。已加图形按所在页常显蓝色虚线框并标所属题号，点选后可拖动移动、拖四角或四条边改大小。跨栏 / 跨页题已按分段框出并自动拼接为一张题图：每段都能单独拖动、拖四角或四条边改大小，段序不变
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
                        addLastMoveRef.current = null
                      } else {
                        setAdding(false)
                        setFigSel(null)
                        addStartRef.current = null
                        addLastMoveRef.current = null
                        addRectRef.current = null
                        void measureStage()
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
              {activeGroupFigures.length ? (
                <View className="mt-2">
                  <Text className="block text-xs text-muted-foreground">
                    本题图形 {activeGroupFigures.length} 张（存入收件箱时随题一起保存；照片上蓝框可点选后拖动 / 拖角边调整，点图可放大，点 × 移除）
                  </Text>
                  <View className="flex flex-row flex-wrap gap-2 mt-1">
                    {activeGroupFigures.map(({ fi, figure: f }) => (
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
                  ? '拖动框可移位置，拖四角或四条边可改范围（跨栏 / 跨页题每段单独调，按阅读序拼接）；「＋ 加图形」可在照片上手绘框出本题对应的图形（直接点一下生成默认选框），已加图形按页常显蓝框并标所属题号，点选后可拖动 / 拖四角或四条边调整（多题共用图组时可加多张，随题保存）；存入收件箱时按当前框裁图作为本题题图，识别文字按当前框重新划分后随题隐藏保存。「调整题图」可先按当前框裁出，再用完整编辑器裁剪 / 旋转 / 灰度 / 高清后设为本题题图'
                  : '拖动框可移位置，拖四角或四条边可改范围；「＋ 加图形」可在照片上手绘框出本题对应的图形，已加图形点选后可拖动 / 拖角边调整；纠框只影响本题框与隐藏识别文字（看大图 / 调整题图按新框裁图）。「调整题图」可先按当前框裁出，再用完整编辑器裁剪 / 旋转 / 灰度 / 高清后设为本题题图'}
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
                    addLastMoveRef.current = null
                  } else {
                    setFigSel(null)
                    addStartRef.current = null
                    addLastMoveRef.current = null
                    addRectRef.current = null
                    void measureStage()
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
