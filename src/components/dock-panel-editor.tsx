import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type * as React from 'react'
import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { cn } from '@/lib/utils'
import { BRAND_TEXT } from '@/lib/theme'
import {
  PANEL_CARET_GLYPH,
  createPanelCellBuffer,
  panelTapBoundary,
  resolvePanelTapSlot,
} from '@/utils/panel-text-layout'

/**
 * 数学符号面板态的自绘文本视图（D-357，取代 D-355/D-356 的镜像覆盖层；D-362 改为固定槽位；
 * D-363 改为间隙缓冲格池 + 元素身份缓存；D-364 修点字定位与光标格选择器）。
 *
 * 为什么不再叠在原生 `<textarea>` 上：原生 textarea 的字体/行高/内边距/折行由微信与
 * 各厂商系统决定，上面再盖一份独立排版永远对不齐（真机反馈：只能看到镜像层、点击位置
 * 与真实光标误差大、边缘漏字、光标线条看不见）。本组件改为**面板打开时替换掉原生输入框**
 * ——同一时刻只有这一份文字、没有层叠，光标必然与文字同行、必然可见；
 * 每个字符格可点，按触点在该字符的左/右半区决定光标落在字符前/后（字符级精度，
 * 不做像素坐标反算；字符自然折行交给排版引擎）。
 *
 * 🔴 D-364（2026-12-30，思傅复测 `2026.12.30.2`：iOS 面板态光标被钉死在文本末尾、点别处无效）：
 * D-363 容器 `onClick` 只信 `e.target.id` 前缀匹配，真机 iOS 上拿不到匹配 id 就兜底
 * `onSelectPos(文本长度)` ⇒ 每次点按都落文末。现在改为三层互备、**永不兜底落文末**：
 *  ① `target.dataset.slot`（`data-slot` 落到原生 `dataset`）与 `target.id` 前缀共同解析候选槽位；
 *  ② 容器 `<View>` 增加 `onTouchEnd`（`bindtouchend` 的 `changedTouches` 是**视口坐标 clientX/Y**，
 *     与 `boundingClientRect` 同一坐标系；`bindtap` 的 `detail.x/y` 是页面坐标不能混用），
 *     用 `selectAll` 实测全部槽位矩形交给 `resolvePanelTapSlot` 做二维命中；
 *  ③ 仍解不出（点到框外留白且远离文本等）⇒ **保持当前光标 `v.pos` 不动**，绝不跳文末。
 *  `<Text>` 依然不绑任何事件（M18 红线），只挂**恒定不变的静态类名**（槽位下标类 + 全槽位类，
 *  不随按键内容变化，元素身份缓存不会持有过期类名 ⇒ 每键 setData 格数不变）；
 *  `caretSelectorRef` 交回类选择器 `.dkeXXX-s<槽位>`（原生 `class` 属性必带，`select('.…')` 可查）。
 *
 * 既有约束不变：不换节点类型、key 固定 `s${i}`、空位为空字符串、零定时器/零聚焦/零自有文本 state。
 */

export interface DockPanelEditorProps {
  text: string
  pos: number
  onSelectPos: (pos: number) => void
  className?: string
  style?: React.CSSProperties
  placeholder?: string
  /**
   * D-358：面板实时快照订阅（由 `useSymbolDock` 提供）。
   * 连续删除/输入时由快照直接驱动本组件重渲染（只重渲染面板这一小块，不牵动整页），
   * 界面显示与实际编辑同步推进；缺省时退回直接用 text/pos props（兼容旧调用）。
   */
  subscribe?: (listener: () => void) => () => void
  getSnapshot?: () => { text: string; pos: number }
  /**
   * D-363/D-364：把「当前光标格的类选择器」（如 `.dke7f3ab-s35`）写进调用方的 ref。
   * 切换态（面板 ⇄ 系统键盘）后，dock 用它**实测**光标格位置做一次视口校正；
   * ⛔ 不是像素坐标反算光标，只是把已有格子交给 `boundingClientRect`（与点字同一口径）。
   */
  caretSelectorRef?: React.MutableRefObject<string | null>
  /**
   * D-365：面板根节点（外层壳）选择器 ref（形如 `#dkeXXX-box`）。面板态它与随后挂载的
   * 原生 `<Textarea>` 占据同一个父容器槽位，用它量「光标格相对面板壳上沿的偏移」再平移到
   * 新框上沿——不再去查 `ui/Textarea` 内部那个面板态根本没挂载、且每次重挂载随机换 id 的 `#gk-ta-box-*`。
   */
  boxSelectorRef?: React.MutableRefObject<string | null>
}

/** 无可订阅源时的空订阅（满足 useSyncExternalStore 的稳定引用） */
const NOOP_SUBSCRIBE = () => () => {}

/** 与 `ui/Textarea` 的 SHELL_CLASS 保持一致（ui/Textarea 保持 0 改动，故此处复制同一串类名） */
const SHELL_CLASS =
  'flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 ring-offset-background'

/** 触摸滑动超过该像素阈值视为滑屏滚动，不在抬手时移动光标 */
const TOUCH_MOVE_TOLERANCE_PX = 12
/** touchEnd 已处理过的点按，400ms 内到达的合成 click 不重复处理 */
const TAP_DEDUP_MS = 400

interface ClientPoint {
  x: number
  y: number
}

/** 只取视口坐标 clientX/clientY（触摸或鼠标事件自带），不取 bindtap 的 detail.x/y（页面坐标系） */
function readClientPoint(e: unknown): ClientPoint | null {
  const ev = e as {
    changedTouches?: Array<{ clientX?: number; clientY?: number }>
    touches?: Array<{ clientX?: number; clientY?: number }>
    clientX?: number
    clientY?: number
  } | null
  const t = ev?.changedTouches?.[0] ?? ev?.touches?.[0]
  const x = t?.clientX ?? ev?.clientX
  const y = t?.clientY ?? ev?.clientY
  if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
    return { x, y }
  }
  return null
}

export default function DockPanelEditor({
  text,
  pos,
  onSelectPos,
  className,
  style,
  placeholder,
  subscribe,
  getSnapshot,
  caretSelectorRef,
  boxSelectorRef,
}: DockPanelEditorProps) {
  const uidRef = useRef(`dke${Math.random().toString(36).slice(2, 8)}`)
  const boxId = `${uidRef.current}-box`
  const slotPrefix = `${uidRef.current}-s`
  const slotAllClass = `${uidRef.current}-c`
  /** 无可订阅源时的兜底快照（引用稳定，只在 props 真变化时换对象以满足 useSyncExternalStore） */
  const fallbackRef = useRef<{ text: string; pos: number }>({ text: '', pos: 0 })
  const textProp = typeof text === 'string' ? text : ''
  const posProp = Number.isFinite(pos) ? pos : 0
  if (fallbackRef.current.text !== textProp || fallbackRef.current.pos !== posProp) {
    fallbackRef.current = { text: textProp, pos: posProp }
  }
  const readFallback = useCallback(() => fallbackRef.current, [])
  const live = useSyncExternalStore(
    subscribe ?? NOOP_SUBSCRIBE,
    getSnapshot ?? readFallback,
    getSnapshot ?? readFallback,
  )
  const src = typeof live?.text === 'string' ? live.text : ''
  const caretPos = typeof live?.pos === 'number' && Number.isFinite(live.pos) ? live.pos : 0

  /** D-363：间隙缓冲格池（编辑只在光标旁就地改写），渲染期间幂等同步（同文本同锚点直接复用上轮视图） */
  const bufRef = useRef<ReturnType<typeof createPanelCellBuffer> | null>(null)
  if (!bufRef.current) bufRef.current = createPanelCellBuffer()
  const view = bufRef.current.sync(src, caretPos)

  /**
   * D-363：槽位元素身份缓存 —— 只重建 `view.changed` 列出的槽位，其余槽位复用**同一个元素对象**，
   * React/Taro 对未变元素不再 diff（未变槽位的类名/data-slot/id 只与槽位下标有关，永不过期）。
   */
  const slotsRef = useRef<React.ReactNode[]>([])
  const buildSlot = (i: number): React.ReactNode => {
    const content = view.ch[i]
    const mapped = (view.li[i] ?? -1) >= 0
    return (
      <Text
        key={`s${i}`}
        id={mapped ? `${uidRef.current}-${i}` : undefined}
        data-slot={i}
        className={`text-base text-foreground ${slotPrefix}-${i} ${slotAllClass}`}
        style={
          mapped && content === PANEL_CARET_GLYPH && i === view.caret
            ? { color: BRAND_TEXT, fontWeight: 'bold' }
            : undefined
        }
      >
        {content}
      </Text>
    )
  }
  if (view.rebuilt || slotsRef.current.length !== view.capacity) {
    const next: React.ReactNode[] = new Array(view.capacity)
    for (let i = 0; i < view.capacity; i += 1) next[i] = buildSlot(i)
    slotsRef.current = next
  } else {
    for (let n = 0; n < view.changed.length; n += 1) {
      const i = view.changed[n]
      if (i >= 0 && i < view.capacity) slotsRef.current[i] = buildSlot(i)
    }
  }
  const slots = slotsRef.current

  /** D-365：把稳定的根节点 id 选择器交回 dock（固定不变，不随槽位/文本变化） */
  useEffect(() => {
    if (!boxSelectorRef) return
    boxSelectorRef.current = `#${boxId}`
    return () => {
      if (boxSelectorRef.current === `#${boxId}`) boxSelectorRef.current = null
    }
  }, [boxSelectorRef, boxId])

  /** 最近一次渲染的格池视图（点击映射只读它，避免闭包里持有旧数组） */
  const viewRef = useRef(view)
  viewRef.current = view
  const touchStartRef = useRef<ClientPoint | null>(null)
  const lastTouchHandledAtRef = useRef(0)

  /** D-364：把光标格的**类选择器**交给 dock（原生 class 必下发，不受 id/target 归因差异影响） */
  useEffect(() => {
    if (!caretSelectorRef) return
    caretSelectorRef.current =
      src.length > 0 && view.caret >= 0 && view.caret < view.capacity
        ? `.${slotPrefix}-${view.caret}`
        : null
  }, [caretSelectorRef, src.length, view.caret, view.capacity, view.rebuilt, slotPrefix])

  const commitPos = (rawPos: number) => {
    if (typeof rawPos !== 'number' || !Number.isFinite(rawPos)) return
    const v = viewRef.current
    const next = Math.max(0, Math.min(v.text.length, Math.round(rawPos)))
    if (next !== v.pos) onSelectPos(next)
  }

  /** 单槽位兜底测量（selectAll 不可用时）：类选择器查矩形 → 中线定前/后；查不到落该字符前 */
  const handleCellTap = (slotIndex: number, tapX: number | undefined) => {
    const v = viewRef.current
    const start = v.li[slotIndex]
    const end = v.ln[slotIndex]
    if (typeof start !== 'number' || start < 0) return
    try {
      Taro.createSelectorQuery()
        .select(`.${slotPrefix}-${slotIndex}`)
        .boundingClientRect((rect) => {
          const r = rect as { left?: number; width?: number } | null
          commitPos(panelTapBoundary(tapX, r?.left, r?.width, start, end ?? start))
        })
        .exec()
    } catch {
      commitPos(start)
    }
  }

  /** 从事件 target 读槽位候选：优先 data-slot（dataset.slot），兼容 id 前缀（保留 target?.id 解析） */
  const readCandidateSlot = (e: unknown): number | undefined => {
    const ev = e as {
      target?: { dataset?: { slot?: unknown }; id?: string }
      currentTarget?: { dataset?: { slot?: unknown } }
    } | null
    const rawSlot = ev?.target?.dataset?.slot
    const fromDataset = typeof rawSlot === 'number'
      ? rawSlot
      : typeof rawSlot === 'string' && rawSlot.trim() !== ''
        ? Number(rawSlot)
        : NaN
    if (Number.isInteger(fromDataset)) return fromDataset
    const targetId = ev?.target?.id
    const prefix = `${uidRef.current}-`
    if (typeof targetId === 'string' && targetId.startsWith(prefix)) {
      const idx = Number(targetId.slice(prefix.length))
      if (Number.isInteger(idx)) return idx
    }
    return undefined
  }

  /** 统一点按解析：候选槽位 + 实测全槽位矩形坐标命中 → onSelectPos；解不出保持原光标 */
  const resolveAndSelect = (e: unknown, tapX: number | undefined, tapY: number | undefined) => {
    const candidateSlot = readCandidateSlot(e)
    try {
      Taro.createSelectorQuery()
        .selectAll(`.${slotAllClass}`)
        .boundingClientRect((rects) => {
          const list = Array.isArray(rects) ? rects : undefined
          const res = resolvePanelTapSlot({
            tapX,
            tapY,
            candidateSlot,
            capacity: viewRef.current.capacity,
            caret: viewRef.current.caret,
            li: viewRef.current.li,
            ln: viewRef.current.ln,
            rects: list,
          })
          if (res) {
            commitPos(res.pos)
          } else if (typeof candidateSlot === 'number' && (viewRef.current.li[candidateSlot] ?? -1) >= 0) {
            handleCellTap(candidateSlot, tapX)
          }
        })
        .exec()
    } catch {
      if (typeof candidateSlot === 'number' && (viewRef.current.li[candidateSlot] ?? -1) >= 0) {
        handleCellTap(candidateSlot, tapX)
      }
    }
  }

  const handleContainerTouchStart = (e: unknown) => {
    touchStartRef.current = readClientPoint(e)
  }

  /**
   * M18 合规：`<Text>` 一律不绑事件，点按由外层 `<View>` 捕获。
   * `onTouchEnd` 主路径（带视口 clientX/Y）+ `onClick` 兜底（模拟器或纯 click 派发），时间戳去重；
   * 手指滑动超过阈值视为滚动页面 ⇒ 不移动光标。
   */
  const handleContainerTouchEnd = (e: unknown) => {
    const start = touchStartRef.current
    touchStartRef.current = null
    const pt = readClientPoint(e)
    if (!pt) return
    if (start && Math.hypot(pt.x - start.x, pt.y - start.y) > TOUCH_MOVE_TOLERANCE_PX) return
    lastTouchHandledAtRef.current = Date.now()
    resolveAndSelect(e, pt.x, pt.y)
  }

  const handleContainerTap = (e: unknown) => {
    try {
      ;(e as { stopPropagation?: () => void })?.stopPropagation?.()
    } catch {
      /* 忽略 */
    }
    if (Date.now() - lastTouchHandledAtRef.current < TAP_DEDUP_MS) return
    const pt = readClientPoint(e)
    resolveAndSelect(e, pt?.x, pt?.y)
  }

  const caretNode = (
    <View
      key="__caret__"
      style={{
        width: '4rpx',
        height: '40rpx',
        flexShrink: 0,
        backgroundColor: BRAND_TEXT,
        marginLeft: '2rpx',
        marginRight: '2rpx',
      }}
    />
  )

  return (
    <View
      id={boxId}
      className={cn(SHELL_CLASS, className)}
      style={{ ...style, flexDirection: 'column', minWidth: 0 }}
      aria-label="文本编辑区（数学符号面板）"
    >
      {src.length === 0 ? (
        <View
          className="w-full min-w-0 max-w-full flex flex-row flex-wrap items-center text-base text-foreground"
          style={{ lineHeight: 1.5, minHeight: typeof style?.minHeight === 'number' ? style.minHeight : undefined, minWidth: 0, maxWidth: '100%' }}
          onClick={() => onSelectPos(0)}
        >
          {caretNode}
          <Text className="text-base text-muted-foreground">
            {placeholder || ''}
          </Text>
        </View>
      ) : (
        <View
          className="w-full min-w-0 max-w-full text-base text-foreground"
          style={{
            lineHeight: 1.5,
            minHeight: typeof style?.minHeight === 'number' ? style.minHeight : undefined,
            whiteSpace: 'pre-wrap',
            // D-366：连续数学符号/公式片段无空格无汉字（UAX #14 无软断点），必须强制任意字符断行 +
            // flex 子项 minWidth:0，否则整行撑出屏幕右侧；外层 flexDirection 强制 column（SHELL_CLASS 的 flex 默认 row）
            minWidth: 0,
            maxWidth: '100%',
            wordBreak: 'break-all',
            overflowWrap: 'anywhere',
          }}
          onClick={handleContainerTap}
          onTouchStart={handleContainerTouchStart}
          onTouchEnd={handleContainerTouchEnd}
        >
          {slots}
        </View>
      )}
    </View>
  )
}
