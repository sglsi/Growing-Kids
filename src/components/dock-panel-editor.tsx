import { useCallback, useRef, useSyncExternalStore } from 'react'
import type * as React from 'react'
import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { cn } from '@/lib/utils'
import { BRAND_TEXT } from '@/lib/theme'
import {
  buildPanelLines,
  panelCaretSlot,
  panelTapBoundary,
  type PanelTextChar,
} from '@/utils/panel-text-layout'

/**
 * 数学符号面板态的自绘文本视图（D-357，取代 D-355/D-356 的镜像覆盖层）。
 *
 * 为什么不再叠在原生 `<textarea>` 上：原生 textarea 的字体/行高/内边距/折行由微信与
 * 各厂商系统决定，上面再盖一份独立排版永远对不齐（真机反馈：只能看到镜像层、点击位置
 * 与真实光标误差大、边缘漏字、光标线条看不见）。本组件改为**面板打开时替换掉原生输入框**
 * ——同一时刻只有这一份文字、没有层叠，光标是排版流里的真实色条、必然与文字对齐、必然可见；
 * 每个字符 token 可点，按触点在该字符的左/右半区决定光标落在字符前/后（字符级精度，
 * 不做像素坐标反算；字符自然折行交给 flex-wrap 排版引擎）。
 *
 * - 只在面板 `open` 期间由调用方用它替换 `<Textarea>`；关闭面板/切回系统键盘立刻换回原生输入框；
 * - 纯展示 + 回调 `onSelectPos`，不持有文本状态、不创建任何定时器/焦点/键盘动作；
 * - 外壳沿用 `ui/Textarea` 同一套壳样式（`rounded-md border border-input bg-background px-3 py-2`
 *   + 调用方 className/style），进入面板时框体位置与高度尽量连续。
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
  const lines = buildPanelLines(src)
  const slot = panelCaretSlot(lines, caretPos)
  const baseMin = typeof style?.minHeight === 'number' ? style.minHeight : undefined

  const handleCharTap = (e: unknown, tok: PanelTextChar, id: string) => {
    try {
      ;(e as { stopPropagation?: () => void })?.stopPropagation?.()
    } catch {
      /* 忽略 */
    }
    const tapX = readTapX(e)
    const fallback = () => onSelectPos(tok.start)
    if (typeof tapX !== 'number') {
      fallback()
      return
    }
    try {
      Taro.createSelectorQuery()
        .select(`#${id}`)
        .boundingClientRect((rect) => {
          const r = rect as { left?: number; width?: number } | null
          if (!r || typeof r.left !== 'number') {
            fallback()
            return
          }
          onSelectPos(panelTapBoundary(tapX, r.left, r.width, tok.start, tok.end))
        })
        .exec()
    } catch {
      fallback()
    }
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
      <View
        className="w-full text-base text-foreground"
        style={{ lineHeight: 1.5, minHeight: baseMin }}
      >
        {src.length === 0 ? (
          <View className="w-full flex flex-row flex-wrap items-center">
            {caretNode}
            <Text
              className="text-base text-muted-foreground"
              onClick={() => onSelectPos(0)}
            >
              {placeholder || ''}
            </Text>
          </View>
        ) : (
          lines.map((line) => {
            const isCaretLine = line.index === slot.line
            const caretIndex = isCaretLine ? slot.charIndex : -1
            const nodes: React.ReactNode[] = []
            for (let ci = 0; ci <= line.chars.length; ci += 1) {
              if (ci === caretIndex) nodes.push(caretNode)
              if (ci < line.chars.length) {
                const tok = line.chars[ci]
                // D-358：key/id 用「行号+行内序号」而不用原文下标——删除一个字符后原文下标
                // 会整体左移，旧写法会让后面所有字符节点换 key 被销毁重建；按位编号节点
                // 身份稳定，删除时只更新文本，渲染开销更小。
                const id = `${uidRef.current}-${line.index}-${ci}`
                nodes.push(
                  <Text
                    key={`c${ci}`}
                    id={id}
                    className="text-base text-foreground"
                    onClick={(e) => handleCharTap(e, tok, id)}
                  >
                    {tok.ch}
                  </Text>,
                )
              }
            }
            return (
              <View
                key={`l${line.index}`}
                className="w-full flex flex-row flex-wrap items-center"
                onClick={() => onSelectPos(line.end)}
              >
                {nodes.length > 0 ? (
                  nodes
                ) : (
                  <Text className="text-base text-foreground">{'\u200B'}</Text>
                )}
              </View>
            )
          })
        )}
      </View>
    </View>
  )
}
