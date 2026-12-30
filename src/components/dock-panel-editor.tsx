import { useCallback, useRef, useSyncExternalStore } from 'react'
import type * as React from 'react'
import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { cn } from '@/lib/utils'
import { BRAND_TEXT } from '@/lib/theme'
import {
  buildPanelCells,
  panelTapBoundary,
  type PanelTextCell,
} from '@/utils/panel-text-layout'

/**
 * 数学符号面板态的自绘文本视图（D-357，取代 D-355/D-356 的镜像覆盖层；D-362 改为固定槽位）。
 *
 * 为什么不再叠在原生 `<textarea>` 上：原生 textarea 的字体/行高/内边距/折行由微信与
 * 各厂商系统决定，上面再盖一份独立排版永远对不齐（真机反馈：只能看到镜像层、点击位置
 * 与真实光标误差大、边缘漏字、光标线条看不见）。本组件改为**面板打开时替换掉原生输入框**
 * ——同一时刻只有这一份文字、没有层叠，光标必然与文字同行、必然可见；
 * 每个字符格可点，按触点在该字符的左/右半区决定光标落在字符前/后（字符级精度，
 * 不做像素坐标反算；字符自然折行交给排版引擎）。
 *
 * 🔴 D-362（2026-12-30，面板态连续按键「数秒后才一次性反应」的根因修复）：
 * Taro 的数据模型把子节点嵌在父节点的 `cn` 数组里；旧实现按「行 → 字符 + 光标节点」渲染，
 * 一次删除/回车/←→ 都会让数组变长变短或换序 ⇒ 整篇文本的所有节点重新下发
 * （模拟器实测**单次 15.8 KB**，连按十几次就在真机排队数秒）。现在：
 *  - 「文本 + 光标」摊平成**定长单元格序列**（`buildPanelCells`：光标自己就是一格），
 *    单元格数组长度与顺序在编辑期间**永不变** ⇒ 每次编辑只改少数格的 `v`（路径寻址，几十字节）；
 *  - 空位格用零宽占位固定存在，只在文本长过当前容量时按 64 格一档整体扩一次；
 *  - 整篇文本在同一个行内流里自然折行（换行是 `\n` 内容格），不再按行切 `View` 块；
 *  - 纯展示 + 回调 `onSelectPos`，不持有文本状态、不创建任何定时器/焦点/键盘动作；
 *  - 外壳沿用 `ui/Textarea` 同一套壳样式（`rounded-md border border-input bg-background px-3 py-2`
 *    + 调用方 className/style），进入面板时框体位置与高度尽量连续。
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
}

/** 无可订阅源时的空订阅（满足 useSyncExternalStore 的稳定引用） */
const NOOP_SUBSCRIBE = () => () => {}

/** 与 `ui/Textarea` 的 SHELL_CLASS 保持一致（ui/Textarea 保持 0 改动，故此处复制同一串类名） */
const SHELL_CLASS =
  'flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 ring-offset-background'

/** D-362：单元格数组按 64 格一档扩容（编辑期间长度恒定，只在长过容量时整体扩一次） */
const CELL_CAPACITY_STEP = 64
/** D-362：空位格的零宽占位（保持单元格节点数量恒定，不占版面） */
const PAD_CELL = '\u200B'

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
}: DockPanelEditorProps) {
  const uidRef = useRef(`dke${Math.random().toString(36).slice(2, 8)}`)
  /** 无订阅源时的兜底快照（引用稳定，只在 props 真变化时换对象以满足 useSyncExternalStore） */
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
  const cells = buildPanelCells(src, caretPos)
  /** D-362：只增不减的单元格容量（保证同一段编辑期间子节点数组长度恒定） */
  const capacityRef = useRef(0)
  const needed = Math.max(cells.length, CELL_CAPACITY_STEP)
  const capacity = Math.max(
    capacityRef.current,
    Math.ceil(needed / CELL_CAPACITY_STEP) * CELL_CAPACITY_STEP,
  )
  capacityRef.current = capacity
  const baseMin = typeof style?.minHeight === 'number' ? style.minHeight : undefined

  const handleCellTap = (e: unknown, cell: PanelTextCell, slotIndex: number) => {
    try {
      ;(e as { stopPropagation?: () => void })?.stopPropagation?.()
    } catch {
      /* 忽略 */
    }
    const fallback = () => onSelectPos(cell.start)
    // 光标格本身就是锚点；拿不到触点横坐标时落该字符前（不猜）
    if (cell.caret) {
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
          onSelectPos(panelTapBoundary(tapX, r.left, r.width, cell.start, cell.end))
        })
        .exec()
    } catch {
      fallback()
    }
  }

  /**
   * D-362 M18：Taro 4.1.9 下 `<Text>` 绑 `onClick` 会丢事件（前端源码红线），
   * 故点击一律由外层 `<View>` 捕获，用 `e.target.id`（被点中的 `<Text id>`）定位槽位；
   * `<Text>` 槽位只保留 `id`，不绑任何事件，排版/定长数组与字节数完全不变。
   * 拿不到槽位 id（点行尾/空白）时落文本末尾。
   */
  const handleContainerTap = (e: unknown) => {
    try {
      ;(e as { stopPropagation?: () => void })?.stopPropagation?.()
    } catch {
      /* 忽略 */
    }
    const ev = e as { target?: { id?: string } } | null
    const targetId = ev?.target?.id
    const prefix = `${uidRef.current}-`
    if (typeof targetId === 'string' && targetId.startsWith(prefix)) {
      const idx = Number(targetId.slice(prefix.length))
      const cell = Number.isInteger(idx) && idx >= 0 && idx < cells.length ? cells[idx] : null
      if (cell) {
        handleCellTap(e, cell, idx)
        return
      }
    }
    onSelectPos(src.length)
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

  /**
   * D-362：定长单元格（数组长度与顺序在编辑期间恒定）。
   *  - 每格都是**同一个 `<Text>` 组件类型**、key 固定为槽位下标 —— ⛔ 不许把光标格换成 `<View>`
   *    或临时增删节点：模拟器实测「换节点类型」会让 Taro 把整段 `cn` 数组重发（单次 36 KB）；
   *  - 光标格 = 品牌色加粗竖线字形（`PANEL_CARET_GLYPH`，行内流里随文字换行走，位置即字符边界）；
   *  - 字符格 = 单个字符的 `<Text>`（空格/制表符转不换行显示字符，换行格内容为 `\n`）；
   *  - 空位格 = 零宽占位，不占版面；只在容量不足时整体扩档。
   * 光标移动只改两格的 `v`/`st`（路径寻址、几十字节），⛔ 不插删/挪动数组。
   */
  const slots: React.ReactNode[] = []
  for (let i = 0; i < capacity; i += 1) {
    const cell = i < cells.length ? cells[i] : null
    slots.push(
      <Text
        key={`s${i}`}
        id={cell ? `${uidRef.current}-${i}` : undefined}
        className="text-base text-foreground"
        style={cell?.caret ? { color: BRAND_TEXT, fontWeight: 'bold' } : undefined}
      >
        {cell ? cell.ch : PAD_CELL}
      </Text>,
    )
  }

  return (
    <View
      className={cn(SHELL_CLASS, className)}
      style={style}
      aria-label="文本编辑区（数学符号面板）"
    >
      {src.length === 0 ? (
        <View
          className="w-full flex flex-row flex-wrap items-center text-base text-foreground"
          style={{ lineHeight: 1.5, minHeight: baseMin }}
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
          style={{ lineHeight: 1.5, minHeight: baseMin, whiteSpace: 'pre-wrap' }}
          onClick={handleContainerTap}
        >
          {slots}
        </View>
      )}
    </View>
  )
}
