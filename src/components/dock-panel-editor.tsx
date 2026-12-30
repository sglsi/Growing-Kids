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
} from '@/utils/panel-text-layout'

/**
 * 数学符号面板态的自绘文本视图（D-357，取代 D-355/D-356 的镜像覆盖层；D-362 改为固定槽位；
 * D-363 改为间隙缓冲格池 + 元素身份缓存）。
 *
 * 为什么不再叠在原生 `<textarea>` 上：原生 textarea 的字体/行高/内边距/折行由微信与
 * 各厂商系统决定，上面再盖一份独立排版永远对不齐（真机反馈：只能看到镜像层、点击位置
 * 与真实光标误差大、边缘漏字、光标线条看不见）。本组件改为**面板打开时替换掉原生输入框**
 * ——同一时刻只有这一份文字、没有层叠，光标必然与文字同行、必然可见；
 * 每个字符格可点，按触点在该字符的左/右半区决定光标落在字符前/后（字符级精度，
 * 不做像素坐标反算；字符自然折行交给排版引擎）。
 *
 * 🔴 D-362（2026-12-30）：Taro 的数据模型把子节点嵌在父节点的 `cn` 数组里，数组变长/缩短/换序
 * 会让整篇文本的所有节点重新下发（模拟器实测单次 **15.8 KB**，连按十几次在真机排队数秒）。
 * 该轮把「文本 + 光标」摊平成**定长单元格序列**，节点数量恒定。
 *
 * 🔴 D-363（2026-12-30，思傅复测 `2026.12.29.11`：iOS 连删/回车仍卡）：D-362 只固定了**节点数量**，
 * 内容仍是逐字符平移 —— 光标在第 k 个字符上删一格，其后每格文字都要往前挪一格 ⇒ 每次按键改
 * `文本长度 − k` 格（旧口径实测中段连删平均 **192 格/次**）。现在格池由
 * `createPanelCellBuffer`（间隙缓冲）维护：删除只挖空光标前一格、输入只填光标旁空位、
 * ←→ 只交换色条与相邻格 ⇒ **每次按键 1~2 格**；本组件再按 `view.changed` **只重建这几格的
 * React 元素**，其余槽位复用同一元素对象 ⇒ Taro 不必逐格 diff、iOS 不必逐节点重排。
 *  - ⛔ 不许把光标格换成 `<View>` 或临时增删节点（换节点类型会让 Taro 重发整段 `cn`，实测单次 36 KB）；
 *  - 每格仍是同一个 `<Text>` 组件类型、key 固定为槽位下标；空位格内容为空字符串（零宽、不占版面）；
 *  - 整篇文本在同一个行内流里自然折行（换行是 `\n` 内容格），不按行切 `View` 块；
 *  - 纯展示 + 回调 `onSelectPos`，不持有文本状态、不创建任何定时器/焦点/键盘动作；
 *  - 外壳沿用 `ui/Textarea` 同一套壳样式，切换态时框体位置与高度尽量连续
 *    （高度由调用方以 `style.minHeight` 传入「切换前实测高度」，见 `useSymbolDock().swapPinHeight`）。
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
   * D-363：把「当前光标格的元素选择器」写进调用方的 ref（如 `#dke7f3ab12-35`）。
   * 切换态（面板 ⇄ 系统键盘）后，dock 用它**实测**光标格位置做一次视口校正；
   * ⛔ 不是像素坐标反算光标，只是把已有格子交给 `boundingClientRect`（与点字同一口径）。
   */
  caretSelectorRef?: React.MutableRefObject<string | null>
}

/** 无可订阅源时的空订阅（满足 useSyncExternalStore 的稳定引用） */
const NOOP_SUBSCRIBE = () => () => {}

/** 与 `ui/Textarea` 的 SHELL_CLASS 保持一致（ui/Textarea 保持 0 改动，故此处复制同一串类名） */
const SHELL_CLASS =
  'flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 ring-offset-background'

function readTapX(e: unknown): number | undefined {
  const ev = e as {
    detail?: { x?: number }
    changedTouches?: Array<{ clientX?: number }>
    touches?: Array<{ clientX?: number }>
    clientX?: number
  } | null
  const raw =
    ev?.changedTouches?.[0]?.clientX ??
    ev?.touches?.[0]?.clientX ??
    ev?.detail?.x ??
    ev?.clientX
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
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
}: DockPanelEditorProps) {
  const uidRef = useRef(`dke${Math.random().toString(36).slice(2, 8)}`)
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
   * React/Taro 对未变元素不再 diff（旧实现每次按键把全部槽位元素重新创建，中段连删实测 192 格/次）。
   */
  const slotsRef = useRef<React.ReactNode[]>([])
  const buildSlot = (i: number): React.ReactNode => {
    const content = view.ch[i]
    const mapped = (view.li[i] ?? -1) >= 0
    return (
      <Text
        key={`s${i}`}
        id={mapped ? `${uidRef.current}-${i}` : undefined}
        className="text-base text-foreground"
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

  /** 最近一次渲染的格池视图（点击映射只读它，避免闭包里持有旧数组） */
  const viewRef = useRef(view)
  viewRef.current = view
  /** D-363：把光标格选择器交给 dock（空文本时光标在 `<View>` 色条上，不走格池） */
  useEffect(() => {
    if (!caretSelectorRef) return
    caretSelectorRef.current =
      src.length > 0 && view.caret >= 0 && view.caret < view.capacity
        ? `#${uidRef.current}-${view.caret}`
        : null
  }, [caretSelectorRef, src.length, view.caret, view.capacity, view.rebuilt])

  const handleCellTap = (e: unknown, slotIndex: number) => {
    try {
      ;(e as { stopPropagation?: () => void })?.stopPropagation?.()
    } catch {
      /* 忽略 */
    }
    const v = viewRef.current
    const start = v.li[slotIndex]
    const end = v.ln[slotIndex]
    const fallback = () => onSelectPos(typeof start === 'number' && start >= 0 ? start : v.pos)
    // 光标格本身就是锚点；拿不到触点横坐标时落该字符前（不猜）
    if (slotIndex === v.caret || typeof start !== 'number' || start < 0) {
      fallback()
      return
    }
    const tapX = readTapX(e)
    if (typeof tapX !== 'number') {
      fallback()
      return
    }
    const id = `${uidRef.current}-${slotIndex}`
    try {
      Taro.createSelectorQuery()
        .select(`#${id}`)
        .boundingClientRect((rect) => {
          const r = rect as { left?: number; width?: number } | null
          if (!r || typeof r.left !== 'number') {
            fallback()
            return
          }
          onSelectPos(panelTapBoundary(tapX, r.left, r.width, start, end ?? start))
        })
        .exec()
    } catch {
      fallback()
    }
  }

  /**
   * D-362 M18：Taro 4.1.9 下 `<Text>` 绑 `onClick` 会丢事件（前端源码红线），
   * 故点击一律由外层 `<View>` 捕获，用 `e.target.id`（被点中的 `<Text id>`）定位槽位；
   * `<Text>` 槽位只保留 `id`，不绑任何事件，排版与定长格池完全不变。
   * 拿不到槽位 id（点行尾/空白/空位格）时落文本末尾。
   */
  const handleContainerTap = (e: unknown) => {
    try {
      ;(e as { stopPropagation?: () => void })?.stopPropagation?.()
    } catch {
      /* 忽略 */
    }
    const v = viewRef.current
    const ev = e as { target?: { id?: string } } | null
    const targetId = ev?.target?.id
    const prefix = `${uidRef.current}-`
    if (typeof targetId === 'string' && targetId.startsWith(prefix)) {
      const idx = Number(targetId.slice(prefix.length))
      if (Number.isInteger(idx) && idx >= 0 && idx < v.capacity && (v.li[idx] ?? -1) >= 0) {
        handleCellTap(e, idx)
        return
      }
    }
    onSelectPos(v.text.length)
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
      className={cn(SHELL_CLASS, className)}
      style={style}
      aria-label="文本编辑区（数学符号面板）"
    >
      {src.length === 0 ? (
        <View
          className="w-full flex flex-row flex-wrap items-center text-base text-foreground"
          style={{ lineHeight: 1.5, minHeight: typeof style?.minHeight === 'number' ? style.minHeight : undefined }}
          onClick={() => onSelectPos(0)}
        >
          {caretNode}
          <Text className="text-base text-muted-foreground">
            {placeholder || ''}
          </Text>
        </View>
      ) : (
        <View
          className="w-full text-base text-foreground"
          style={{
            lineHeight: 1.5,
            minHeight: typeof style?.minHeight === 'number' ? style.minHeight : undefined,
            whiteSpace: 'pre-wrap',
          }}
          onClick={handleContainerTap}
        >
          {slots}
        </View>
      )}
    </View>
  )
}
