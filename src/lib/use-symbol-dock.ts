import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import type { Caret } from '@/utils/use-caret'
import { supportsNudgeKeys, keyboardOpRefocusDelayMs } from '@/utils/use-caret'
import {
  applyKeyboardOps,
  applySnippetAt,
  clampDockPanelHeight,
  clampDockPos,
  deleteBefore,
  formatCursorContext,
  nudgeDockPos,
  DEFAULT_DOCK_PANEL_HEIGHT,
} from '@/utils/symbol-dock-core'
import type { KeyboardEditOp } from '@/utils/symbol-dock-core'
import { computeCaretCenterDelta, computeTypingKeepVisibleDelta } from './scroll-reveal'
import type { KeyboardAvoid } from './use-keyboard-avoid'

/**
 * 数学符号「交替停靠」状态机（D-351 架构，D-353 按思傅 2026-12-29 真机反馈与拍板修订）。
 *
 * D-353 四项拍板落地：
 * 1. **面板开着时点文本框调光标**：面板保持打开，立即收回刚弹起的键盘（`hideKeyboard`），
 *    用原生 `blur.detail.cursor` 真实光标位置更新面板锚点，用户接着在面板插符号。
 * 2. **键盘态固定栏**：安卓 = `Ω 数学符号` / `删除` / `回车` / `完成` 四键等宽均匀分布（D-354）；iOS 在此基础上保留 `←` `→`。
 *    - 键盘态 ← / → / 删除 走「有序操作队列 + 等真实 blur cursor 结算（90ms 兜底）+ 单次回焦」，
 *      连点合并、位置链式精确，不再走 D-344 的 280ms `blurEdge` 慢边沿（真机实测键盘直接消失）；
 *      桥接期用 `bridgeKbH` 保持固定栏与底部留白高度稳定，固定栏不闪没、不跳。
 *    - 安卓取消 ← →（`supportsNudgeKeys()` 只在 `use-caret.ts` 读平台）。
 * 3. **符号面板动作行**：`⌨ 系统键盘`、`⌫ 删除`（两端都有）、iOS 额外 `←` `→`、`收起`。
 * 4. **光标可见性**：定位时居中（仅在有真实手指触点 Y 时居中一次，⛔ 无触点不盲滚），打字时防遮挡（越界才轻推）。
 *    程序回焦窗口内与面板态绝不自动滚动；`useKeyboardAvoid.cancelReveal` 防迟到 reveal 拽页；
 *    D-354 起 `KeyboardScrollView` 在 `onScroll` 里零 setState（用户滑动绝不写回 `scroll-top`，根治滑动拉锯）。
 */

/** 键盘态固定栏高度（px），与 `symbol-dock.tsx` 渲染高度一致 */
export const DOCK_ACCESSORY_HEIGHT = 46
/** 键盘态操作等待原生 blur 携带真实 cursor 的窗口（官方：blur 晚于 tap 约几十 ms） */
export const KEYBOARD_OPS_BLUR_WAIT_MS = 300
/** 面板态点文本框调整光标后，等待 blur 兜底的时长 */
export const REPOSITION_BLUR_WAIT_MS = 450
/** 定位居中滚动等待键盘动画结束的延迟 */
export const KEYBOARD_CENTER_DELAY_MS = 360
/** 打字防遮挡节流间隔 */
const TYPING_GUARD_THROTTLE_MS = 180
/** 程序回焦后抑制自动滚动与忽略迟到 blur 回声的窗口 */
const PROGRAMMATIC_GUARD_MS = 600
const BLUR_ECHO_GRACE_MS = 700

/** 传给 `<Textarea>` 的桥接 props（挂在 ui/textarea 已有透传 props 上，不改 ui/textarea） */
export interface SymbolDockTextareaBridge {
  showConfirmBar: false
  onDockFocus: (e: unknown) => boolean
  onDockBlur: (cursor?: number) => void
  onDockTap: (e: unknown) => void
  onDockTouchEnd: (e: unknown) => void
  onDockInput: (cursor?: number, value?: string) => void
}

export interface SymbolDockController {
  open: boolean
  accessoryVisible: boolean
  accessoryBottom: number
  panelHeight: number
  pos: number
  contextBefore: string
  contextAfter: string
  /** D-355：面板开着时输入框包裹层的屏幕矩形与覆盖层可用最大高度（用于框内光标指示覆盖层） */
  panelBoxRect: { left: number; top: number; width: number; height: number; maxHeight: number } | null
  /** D-355：当前完整文本（供框内光标覆盖层全文对齐渲染） */
  panelText: string
  /** 键盘态固定栏是否显示 ← →（iOS true / 安卓 false；平台判定收口于 use-caret） */
  keyboardNudgeSupported: boolean
  /** 面板内是否显示 ← →（同上） */
  panelNudgeSupported: boolean
  insertSymbol: (snippet: string) => void
  deleteInPanel: () => void
  newlineInPanel: () => void
  nudgeInPanel: (dir: -1 | 1) => void
  keyboardNudge: (dir: -1 | 1) => void
  keyboardDelete: () => void
  keyboardNewline: () => void
  openSymbols: () => void
  backToKeyboard: () => void
  closePanel: () => void
  finishKeyboard: () => void
  /** 交给 `revealBox.reveal`（由 ui/Textarea 在 handleFocus 时自动调用）的受控滚动入口 */
  revealBoxReveal: (selector: string, opts?: { keyboardHeight?: number; caretRatio?: number; keepSelector?: string }) => void
  textareaBridge: SymbolDockTextareaBridge
}

export interface UseSymbolDockOptions {
  caret: Caret
  read: () => string
  write: (next: string) => void
  onDirty?: () => void
  kb: Pick<
    KeyboardAvoid,
    'keyboardHeight' | 'reportBottomOverlay' | 'reportKeyboardHeight' | 'cancelReveal' | 'scrollBy'
  >
}

/** 切回键盘后保留底部 overlay 的桥接窗口（等真实 keyboardHeight 接上再归零） */
export const DOCK_TO_KEYBOARD_BRIDGE_MS = 450

const openDockClosers = new Map<symbol, () => void>()
/** 各 dock 是否正开着面板（供「聚焦其它输入框时关闭本面板」判断） */
const openDockStates = new Map<symbol, () => boolean>()

function closeAllDockPanels(except?: symbol): void {
  for (const [key, close] of Array.from(openDockClosers.entries())) {
    if (key === except) continue
    try { close() } catch { /* 单个面板关闭异常不影响其余 */ }
  }
}

export function useSymbolDock(opts: UseSymbolDockOptions): SymbolDockController {
  const { caret, read, write, onDirty, kb } = opts
  const [open, setOpen] = useState(false)
  const openRef = useRef(false)
  const [focused, setFocused] = useState(false)
  const [pos, setPos] = useState(0)
  const posRef = useRef(0)
  /** 本次面板会话是否已在面板内编辑过（防「打开面板那次 blur」迟到覆盖锚点） */
  const editedRef = useRef(false)
  /** 面板开着时用户点文本框调光标：正在等这次聚焦收回键盘后的 blur cursor */
  const repositioningRef = useRef(false)
  const lastKbHRef = useRef(0)
  const [bridgeKbH, setBridgeKbH] = useState(0)
  const bridgeKbHRef = useRef(0)
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const bridgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const repositionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deliverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const centerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastTypingRunRef = useRef(0)
  const opsRef = useRef<KeyboardEditOp[]>([])
  /** 程序回焦后禁止自动居中滚动的时间截止点 */
  const programmaticGuardUntilRef = useRef(0)
  /** 程序回焦后忽略迟到 blur 回声（防 fixed 栏闪没）的时间截止点 */
  const blurEchoGraceUntilRef = useRef(0)
  /** 记录最近一次点击文本框的视口 clientY（仅用于滚动居中，⛔ 不换算字符索引） */
  const tapYRef = useRef(0)
  const tapAtRef = useRef(0)
  /** 本次是否有尚未消费的真实手指触点（无触点绝不自动居中盲滚，D-354） */
  const centerTapPendingRef = useRef(false)
  /** 键盘弹起前的完整窗口高度基准（只增不减，识别 windowHeight 已被键盘压缩，D-354） */
  const baseWindowHeightRef = useRef(0)
  /** D-355：最近一次手指触摸到本输入框的时间（区分用户主动点另一框 vs 平板系统焦点被动乱切） */
  const boxTouchAtRef = useRef(0)
  /** 本次聚焦框的测量选择器（由 ui/Textarea 调 revealBoxReveal 时传进来的 measureSelector 记录） */
  const activeMeasureSelectorRef = useRef('')
  /** D-355 键盘态两阶段队列状态：idle → waitBlur（等真实 blur 光标）→ settled（已算好结果，等单次同批回焦） */
  const kbOpPhaseRef = useRef<'idle' | 'waitBlur' | 'settled'>('idle')
  const pendingResultRef = useRef<{ next: string; caretPos: number } | null>(null)
  const [panelBoxRect, setPanelBoxRect] = useState<{ left: number; top: number; width: number; height: number; maxHeight: number } | null>(null)
  const panelMeasureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const panelMeasure2TimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const idRef = useRef<symbol>(Symbol('symbol-dock'))

  const nudgeSupported = useMemo(() => supportsNudgeKeys(), [])

  const readRef = useRef(read)
  readRef.current = read
  const writeRef = useRef(write)
  writeRef.current = write
  const onDirtyRef = useRef(onDirty)
  onDirtyRef.current = onDirty
  const kbRef = useRef(kb)
  kbRef.current = kb
  const caretRef = useRef(caret)
  caretRef.current = caret

  useEffect(() => {
    if (kb.keyboardHeight > 0) lastKbHRef.current = kb.keyboardHeight
  }, [kb.keyboardHeight])

  const clearTimer = (ref: React.MutableRefObject<ReturnType<typeof setTimeout> | null>) => {
    if (ref.current) {
      clearTimeout(ref.current)
      ref.current = null
    }
  }

  const clearOverlayTimer = () => clearTimer(overlayTimerRef)
  const clearBridgeTimer = () => clearTimer(bridgeTimerRef)
  const clearRepositionTimer = () => clearTimer(repositionTimerRef)
  const clearSettleTimer = () => clearTimer(settleTimerRef)
  const clearCenterTimer = () => {
    clearTimer(centerTimerRef)
    centerTapPendingRef.current = false
  }

  /** 读取窗口高度并识别「windowHeight 已被键盘压缩」，防二次扣减键盘高把页面拽向框首 */
  const getWindowMetrics = useCallback((kbH: number) => {
    let curWinH = 0
    try {
      curWinH = Number(Taro.getWindowInfo?.()?.windowHeight) || 0
    } catch { curWinH = 0 }
    if (curWinH > baseWindowHeightRef.current && kbH <= 0) {
      baseWindowHeightRef.current = curWinH
    }
    const base = baseWindowHeightRef.current > 0 ? baseWindowHeightRef.current : curWinH
    return {
      winH: curWinH,
      windowShrunk: base > 0 && curWinH < base - 40,
    }
  }, [])

  const getPanelHeight = useCallback(() => {
    const base = lastKbHRef.current > 0 ? lastKbHRef.current : kbRef.current.keyboardHeight
    return clampDockPanelHeight(base || DEFAULT_DOCK_PANEL_HEIGHT)
  }, [])
  const panelHeightRef = useRef(getPanelHeight())
  panelHeightRef.current = getPanelHeight()

  const releaseBridgeOverlay = useCallback(() => {
    bridgeKbHRef.current = 0
    setBridgeKbH(0)
    if (openRef.current) kbRef.current.reportBottomOverlay(panelHeightRef.current)
    else kbRef.current.reportBottomOverlay(0)
  }, [])

  /** 键盘态操作期间保持底部占位与固定栏高度稳定（真实键盘高短暂归 0 时由 overlay 撑住） */
  const holdBridgeOverlay = useCallback((holdMs = 900) => {
    const h = Math.max(lastKbHRef.current, kbRef.current.keyboardHeight, DEFAULT_DOCK_PANEL_HEIGHT)
    bridgeKbHRef.current = h
    setBridgeKbH(h)
    kbRef.current.reportBottomOverlay(h)
    clearBridgeTimer()
    bridgeTimerRef.current = setTimeout(() => {
      bridgeTimerRef.current = null
      releaseBridgeOverlay()
    }, holdMs)
  }, [releaseBridgeOverlay])

  /** 复位键盘态操作队列（切面板/收键盘/卸载时调用，绝不留迟到回焦定时器） */
  const resetKeyboardOps = useCallback(() => {
    clearTimer(settleTimerRef)
    clearTimer(deliverTimerRef)
    opsRef.current = []
    pendingResultRef.current = null
    kbOpPhaseRef.current = 'idle'
  }, [])

  /** 面板态光标覆盖层的矩形测量：只量位置做 fixed 视觉对齐，绝不引起页面滚动 */
  const measurePanelBox = useCallback(() => {
    if (!openRef.current) {
      setPanelBoxRect(null)
      return
    }
    const sel = activeMeasureSelectorRef.current
    if (!sel) return
    Taro.createSelectorQuery()
      .select(sel)
      .boundingClientRect((r) => {
        if (!openRef.current) return
        const rect = r as { left?: number; top?: number; width?: number; height?: number } | null
        if (!rect || typeof rect.top !== 'number' || typeof rect.width !== 'number') return
        let winH = 0
        try { winH = Number(Taro.getWindowInfo?.()?.windowHeight) || 0 } catch { winH = 0 }
        const ph = panelHeightRef.current
        const maxHeight = Math.max(40, (winH > 0 ? winH - ph - 8 : rect.height || 200) - Math.max(0, rect.top))
        setPanelBoxRect({
          left: rect.left || 0,
          top: rect.top,
          width: rect.width,
          height: rect.height || 120,
          maxHeight,
        })
      })
      .exec()
  }, [])

  /**
   * D-355：键盘态操作批次结算（两阶段，根治 iOS 键盘收掉回不来 / 光标跳开始位置 / 面板态文本不更新）。
   *
   * 与 D-353 的关键区别：
   * 1. 结算时**不提前单独 write**（避免第一次 setData 只改 value 把光标甩到末尾、又发一次移除边沿），
   *    而是把算好的 `{ next, caretPos }` 存进 `pendingResultRef`，等到 deliver 定时器里**同一同步块**
   *    先 `write(next)` 紧接着 `refocusOnce`/`focusAt` ⇒ React 同批一次 render ⇒ 一次 setData 同时带
   *    `{ value, cursor, focus: true }`（社区与项目反复验证的唯一确定落光标通道）。
   * 2. 等待真实原生 `blur.detail.cursor` 作为锚点（官方 Tip：blur 晚于 tap，给足 300ms 窗口），
   *    300ms 未收到 blur 才退回 `caret.position` 兜底。
   * 3. 回焦前调用 `caret.holdBlurGrace` 并在 `ui/Textarea` 层延迟了焦点清理，确保迟到 blur 回声不再把
   *    刚恢复的键盘打掉。
   */
  const settleKeyboardOps = useCallback((blurCursor?: number, fromBlur = true) => {
    if (kbOpPhaseRef.current !== 'waitBlur') return
    clearTimer(settleTimerRef)
    clearTimer(deliverTimerRef)
    const ops = opsRef.current.splice(0)
    kbOpPhaseRef.current = 'settled'
    if (!ops.length) {
      kbOpPhaseRef.current = 'idle'
      return
    }
    const text = readRef.current()
    const base = fromBlur && typeof blurCursor === 'number' && blurCursor >= 0
      ? clampDockPos(blurCursor, text.length)
      : clampDockPos(caretRef.current.position(text.length), text.length)
    const { next, caretPos } = applyKeyboardOps(text, base, ops)
    pendingResultRef.current = { next, caretPos }
    posRef.current = caretPos
    programmaticGuardUntilRef.current = Date.now() + 2000
    blurEchoGraceUntilRef.current = Date.now() + BLUR_ECHO_GRACE_MS
    caretRef.current.holdBlurGrace?.(BLUR_ECHO_GRACE_MS + keyboardOpRefocusDelayMs() + 300)
    caretRef.current.track(undefined, next)
    caretRef.current.track(caretPos)
    holdBridgeOverlay(1600)

    deliverTimerRef.current = setTimeout(() => {
      deliverTimerRef.current = null
      if (openRef.current) {
        kbOpPhaseRef.current = 'idle'
        pendingResultRef.current = null
        return
      }
      // 以已结算结果为基础文本与光标，合并 deliver 前用户又连点追加的剩余操作（连点合并，只回焦一次）
      let finalNext = pendingResultRef.current?.next ?? readRef.current()
      let finalPos = pendingResultRef.current?.caretPos ?? posRef.current
      if (opsRef.current.length) {
        const r = applyKeyboardOps(finalNext, finalPos, opsRef.current.splice(0))
        finalNext = r.next
        finalPos = r.caretPos
      }
      pendingResultRef.current = null
      kbOpPhaseRef.current = 'idle'
      posRef.current = finalPos
      if (finalNext !== readRef.current()) {
        writeRef.current(finalNext)
        onDirtyRef.current?.()
      }
      caretRef.current.track(undefined, finalNext)
      caretRef.current.track(finalPos)
      if (!caretRef.current.focus) {
        // 原生已确认失焦（正常路径）：单次同批下发 cursor + focus:true，无多余 20ms 内嵌边沿
        caretRef.current.refocusOnce?.(finalPos, finalNext)
      } else {
        caretRef.current.focusAt(finalPos, finalNext)
      }
    }, fromBlur ? keyboardOpRefocusDelayMs() : 30)
  }, [holdBridgeOverlay])

  const enqueueKeyboardOp = useCallback((op: KeyboardEditOp) => {
    if (openRef.current) return
    opsRef.current.push(op)
    holdBridgeOverlay(1600)
    if (kbOpPhaseRef.current === 'idle') {
      kbOpPhaseRef.current = 'waitBlur'
      clearTimer(settleTimerRef)
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null
        settleKeyboardOps(undefined, false)
      }, KEYBOARD_OPS_BLUR_WAIT_MS)
    }
  }, [holdBridgeOverlay, settleKeyboardOps])

  /** 全局互斥关闭（用户真实点了其它输入框时）：只关自己面板并释放自己的占位，不动聚焦 */
  const closeForGlobalSwitch = useCallback(() => {
    clearOverlayTimer()
    clearRepositionTimer()
    clearTimer(panelMeasureTimerRef)
    clearTimer(panelMeasure2TimerRef)
    repositioningRef.current = false
    if (!openRef.current) return
    openRef.current = false
    setOpen(false)
    setPanelBoxRect(null)
    kbRef.current.reportBottomOverlay(bridgeKbHRef.current)
  }, [])

  useEffect(() => {
    try {
      const h = Number(Taro.getWindowInfo?.()?.windowHeight) || 0
      if (h > baseWindowHeightRef.current) baseWindowHeightRef.current = h
    } catch { /* 忽略 */ }
  }, [])

  useEffect(() => {
    const id = idRef.current
    openDockClosers.set(id, closeForGlobalSwitch)
    openDockStates.set(id, () => openRef.current)
    return () => {
      clearTimer(settleTimerRef)
      clearTimer(deliverTimerRef)
      clearTimer(panelMeasureTimerRef)
      clearTimer(panelMeasure2TimerRef)
      openDockClosers.delete(id)
      openDockStates.delete(id)
      clearOverlayTimer()
      clearBridgeTimer()
      clearRepositionTimer()
      clearSettleTimer()
      clearTimer(deliverTimerRef)
      clearCenterTimer()
      clearTimer(typingTimerRef)
    }
  }, [closeForGlobalSwitch])

  const openSymbols = useCallback(() => {
    clearOverlayTimer()
    resetKeyboardOps()
    clearTimer(panelMeasureTimerRef)
    clearTimer(panelMeasure2TimerRef)
    clearRepositionTimer()
    clearCenterTimer()
    kbRef.current.cancelReveal?.()
    const cur = readRef.current()
    const start = clampDockPos(caretRef.current.position(cur.length), cur.length)
    closeAllDockPanels(idRef.current)
    posRef.current = start
    editedRef.current = false
    repositioningRef.current = false
    setPos(start)
    openRef.current = true
    setOpen(true)
    setFocused(false)
    programmaticGuardUntilRef.current = 0
    // 先上报底部面板占位 → 再脱离程序聚焦并收键盘 ⇒ 留白不掉、文本框位置不动
    kbRef.current.reportBottomOverlay(panelHeightRef.current)
    caretRef.current.detach(start)
    try {
      Taro.hideKeyboard({})
    } catch { /* 忽略 */ }
    // 键盘收起位置稳定后量输入框矩形，用于在输入框内绘制光标指示覆盖层
    panelMeasureTimerRef.current = setTimeout(() => {
      panelMeasureTimerRef.current = null
      measurePanelBox()
    }, 80)
    panelMeasure2TimerRef.current = setTimeout(() => {
      panelMeasure2TimerRef.current = null
      measurePanelBox()
    }, 360)
  }, [measurePanelBox, resetKeyboardOps])

  const insertSymbol = useCallback((snippet: string) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const { next, caretPos } = applySnippetAt(cur, posRef.current, snippet)
    posRef.current = caretPos
    setPos(caretPos)
    writeRef.current(next)
    onDirtyRef.current?.()
    caretRef.current.request(caretPos, next)
  }, [])

  const deleteInPanel = useCallback(() => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const { next, caretPos } = deleteBefore(cur, posRef.current)
    posRef.current = caretPos
    setPos(caretPos)
    if (next !== cur) {
      writeRef.current(next)
      onDirtyRef.current?.()
    }
    caretRef.current.request(caretPos, cur === next ? undefined : next)
  }, [])

  const nudgeInPanel = useCallback((dir: -1 | 1) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const next = nudgeDockPos(posRef.current, dir, cur.length)
    posRef.current = next
    setPos(next)
    caretRef.current.request(next, cur)
    caretRef.current.track(next)
  }, [])

  const keyboardNudge = useCallback((dir: -1 | 1) => {
    enqueueKeyboardOp(dir < 0 ? 'left' : 'right')
  }, [enqueueKeyboardOp])

  const keyboardDelete = useCallback(() => {
    enqueueKeyboardOp('delete')
  }, [enqueueKeyboardOp])

  /** 键盘态「回车」：入队 newline，与普通键盘操作共用真实 blur cursor 锚定与单次回焦 */
  const keyboardNewline = useCallback(() => {
    enqueueKeyboardOp('newline')
  }, [enqueueKeyboardOp])

  /** 面板态「回车」：纯文本插入 \n，全程零定时器/聚焦/键盘动作 */
  const newlineInPanel = useCallback(() => {
    if (!openRef.current) return
    insertSymbol('\n')
  }, [insertSymbol])

  const backToKeyboard = useCallback(() => {
    resetKeyboardOps()
    clearTimer(panelMeasureTimerRef)
    clearTimer(panelMeasure2TimerRef)
    setPanelBoxRect(null)
    clearOverlayTimer()
    clearRepositionTimer()
    repositioningRef.current = false
    clearCenterTimer()
    const target = clampDockPos(posRef.current, readRef.current().length)
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(panelHeightRef.current)
    programmaticGuardUntilRef.current = Date.now() + PROGRAMMATIC_GUARD_MS
    overlayTimerRef.current = setTimeout(() => {
      overlayTimerRef.current = null
      if (!openRef.current) kbRef.current.reportBottomOverlay(0)
    }, DOCK_TO_KEYBOARD_BRIDGE_MS)
    caretRef.current.focusAt(target, readRef.current())
  }, [resetKeyboardOps])

  const closePanel = useCallback(() => {
    resetKeyboardOps()
    clearTimer(panelMeasureTimerRef)
    clearTimer(panelMeasure2TimerRef)
    setPanelBoxRect(null)
    clearOverlayTimer()
    clearRepositionTimer()
    repositioningRef.current = false
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(0)
    caretRef.current.detach(posRef.current)
    setFocused(false)
  }, [resetKeyboardOps])

  const finishKeyboard = useCallback(() => {
    closeAllDockPanels()
    resetKeyboardOps()
    clearTimer(panelMeasureTimerRef)
    clearTimer(panelMeasure2TimerRef)
    setPanelBoxRect(null)
    clearOverlayTimer()
    clearRepositionTimer()
    repositioningRef.current = false
    kbRef.current.cancelReveal?.()
    clearCenterTimer()
    kbRef.current.reportBottomOverlay(0)
    setFocused(false)
    try {
      Taro.hideKeyboard({})
    } catch { /* 忽略 */ }
  }, [resetKeyboardOps])

  const onDockFocus = useCallback((e: unknown) => {
    const h = Math.round(Number((e as { detail?: { height?: number } })?.detail?.height) || 0)
    if (h > 0) lastKbHRef.current = h
    setFocused(true)

    if (openRef.current) {
      // 面板开着时点文本框调光标（思傅拍板：面板保持打开，只更新位置）：
      // ⛔ 不关面板、不调 detach（detach 的 setFocused(false) 会把刚聚焦的输入框再失焦掉）；
      // 立即把刚弹起的键盘收回，等 blur.detail.cursor 精确回写锚点。
      repositioningRef.current = true
      clearCenterTimer()
      clearRepositionTimer()
      kbRef.current.cancelReveal?.()
      kbRef.current.reportBottomOverlay(panelHeightRef.current)
      try {
        Taro.hideKeyboard({})
      } catch { /* 忽略 */ }
      repositionTimerRef.current = setTimeout(() => {
        repositionTimerRef.current = null
        if (!repositioningRef.current) return
        repositioningRef.current = false
        try { Taro.hideKeyboard({}) } catch { /* 忽略 */ }
      }, REPOSITION_BLUR_WAIT_MS)
      return true
    }

    // 键盘态聚焦：检查是否有其它符号面板正开着
    const otherOpenKeys = Array.from(openDockStates.entries())
      .filter(([key, isOpen]) => key !== idRef.current && isOpen())
      .map(([key]) => key)
    if (otherOpenKeys.length > 0 && Date.now() - boxTouchAtRef.current >= 600) {
      // 无真实手指触点的被动聚焦（如平板切面板收键盘时系统把焦点自动转给答案框、程序 focus 边沿回声）：
      // ⛔ 绝不关闭用户正在使用的符号面板，也不把页面滚走；只把被动弹起的系统键盘收回。
      setFocused(false)
      kbRef.current.cancelReveal?.()
      try { Taro.hideKeyboard({}) } catch { /* 忽略 */ }
      return false
    }

    // 用户真实手指点了另一个输入框：关闭它们，杜绝键盘盖面板
    for (const [key, close] of Array.from(openDockClosers.entries())) {
      if (key !== idRef.current && openDockStates.get(key)?.()) {
        try { close() } catch { /* 忽略 */ }
      }
    }

    // 同步 caret 内部 focus 状态，但绝不向原生强发 focus:false
    if (Date.now() < programmaticGuardUntilRef.current) {
      caretRef.current.adoptFocus?.({ keepPosition: true })
    } else {
      caretRef.current.adoptFocus?.({ keepPosition: false })
    }
    return true
  }, [])

  const onDockBlur = useCallback((cursor?: number) => {
    // ① 键盘态固定栏操作正在等这次 blur 的真实光标：立即按真实 cursor 结算（deliver 里一次同批回焦），固定栏保持显示不闪
    if (kbOpPhaseRef.current === 'waitBlur') {
      settleKeyboardOps(cursor, true)
      return
    }
    if (kbOpPhaseRef.current === 'settled') return

    // ② 面板开着时点文本框调光标：用 blur 带回的真实光标更新锚点，面板保持打开
    if (repositioningRef.current) {
      clearRepositionTimer()
      repositioningRef.current = false
      if (typeof cursor === 'number' && cursor >= 0) {
        const real = clampDockPos(cursor, readRef.current().length)
        posRef.current = real
        setPos(real)
        caretRef.current.request(real, readRef.current())
      }
      kbRef.current.reportBottomOverlay(panelHeightRef.current)
      setFocused(false)
      measurePanelBox()
      return
    }

    if (openRef.current) {
      setFocused(false)
      if (!editedRef.current && typeof cursor === 'number' && cursor >= 0) {
        const real = clampDockPos(cursor, readRef.current().length)
        posRef.current = real
        setPos(real)
      }
      return
    }

    // ③ 键盘态普通失焦：回焦余波内的迟到 blur 回声忽略，防固定栏闪没
    if (Date.now() < blurEchoGraceUntilRef.current) return
    setFocused(false)
    kbRef.current.cancelReveal?.()
    clearCenterTimer()
  }, [settleKeyboardOps, measurePanelBox])

  const onDockTap = useCallback((e: unknown) => {
    boxTouchAtRef.current = Date.now()
    const ev = e as {
      changedTouches?: Array<{ clientY?: number }>
      touches?: Array<{ clientY?: number }>
      detail?: { y?: number }
      clientY?: number
    } | null
    const raw =
      ev?.changedTouches?.[0]?.clientY ??
      ev?.touches?.[0]?.clientY ??
      ev?.detail?.y ??
      ev?.clientY
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      tapYRef.current = raw
      tapAtRef.current = Date.now()
      centerTapPendingRef.current = true
    }
  }, [])

  /** 打字时防遮挡（越界才轻推，不每字居中；测量本次聚焦框的真实位置） */
  const onDockInputImpl = useCallback((cursor?: number, value?: string) => {
    if (openRef.current) return
    if (Date.now() < programmaticGuardUntilRef.current) return
    if (kbRef.current.keyboardHeight <= 0) return
    const now = Date.now()
    if (now - lastTypingRunRef.current < TYPING_GUARD_THROTTLE_MS) return
    lastTypingRunRef.current = now
    const sel = activeMeasureSelectorRef.current
    if (!sel) return
    const curText = typeof value === 'string' ? value : readRef.current()
    const p = typeof cursor === 'number' && cursor >= 0 ? cursor : curText.length
    clearTimer(typingTimerRef)
    typingTimerRef.current = setTimeout(() => {
      typingTimerRef.current = null
      if (openRef.current || Date.now() < programmaticGuardUntilRef.current) return
      const kbH = kbRef.current.keyboardHeight
      if (kbH <= 0) return
      Taro.createSelectorQuery()
        .select(sel)
        .boundingClientRect((r) => {
          const rect = r as { top?: number; height?: number } | null
          if (!rect || typeof rect.top !== 'number' || typeof rect.height !== 'number') return
          const ratio = curText.length > 0 ? Math.min(1, Math.max(0, p / curText.length)) : 0
          const caretY = rect.top + ratio * rect.height
          const { winH, windowShrunk } = getWindowMetrics(kbH)
          const dy = computeTypingKeepVisibleDelta({
            caretY,
            boxTop: rect.top,
            windowHeight: winH,
            keyboardHeight: kbH,
            accessoryHeight: DOCK_ACCESSORY_HEIGHT,
            windowShrunk,
          })
          if (dy !== 0) kbRef.current.scrollBy(dy)
        })
        .exec()
    }, 16)
  }, [getWindowMetrics])

  const revealBoxReveal = useCallback((
    selector: string,
    revealOpts?: { keyboardHeight?: number },
  ) => {
    activeMeasureSelectorRef.current = selector
    // 面板态（含点文本框调光标的瞬间）与程序回焦窗口：绝不自动滚
    if (openRef.current || repositioningRef.current) return
    if (Date.now() < programmaticGuardUntilRef.current) return

    // 先取出触点快照，再由 clearCenterTimer 清掉待消费标记（消费原子化，防先清后读恒 false）
    const pendingTap = centerTapPendingRef.current
    const tapAge = Date.now() - tapAtRef.current
    clearCenterTimer()
    // 只消费这一次真实手指触点；没有触点（如程序回焦、自动聚焦）绝不拿「框中点」盲滚
    if (!pendingTap || tapAge > 2000) return
    centerTimerRef.current = setTimeout(() => {
      centerTimerRef.current = null
      if (openRef.current || repositioningRef.current) return
      if (Date.now() < programmaticGuardUntilRef.current) return
      const kbH = Math.max(kbRef.current.keyboardHeight, Number(revealOpts?.keyboardHeight) || 0)
      if (kbH <= 0) return
      Taro.createSelectorQuery()
        .select(selector)
        .boundingClientRect((r) => {
          const rect = r as { top?: number; bottom?: number; height?: number } | null
          if (!rect || typeof rect.top !== 'number') return
          const { winH, windowShrunk } = getWindowMetrics(kbH)
          if (!winH) return
          // 触点抬起时屏幕 Y（onTouchEnd 先于 bindfocus，期间未自动滚动时即所点那一行的当前屏幕位置）
          const caretY = Math.min(Math.max(0, tapYRef.current), winH)
          const dy = computeCaretCenterDelta({
            caretY,
            boxTop: rect.top,
            windowHeight: winH,
            keyboardHeight: kbH,
            accessoryHeight: DOCK_ACCESSORY_HEIGHT,
            windowShrunk,
          })
          if (dy !== 0) {
            // 居中轻推后 450ms 内屏蔽打字防遮挡回推，防「先推一下又推回来」的上下闪
            clearTimer(typingTimerRef)
            programmaticGuardUntilRef.current = Date.now() + 450
            kbRef.current.scrollBy(dy)
          }
        })
        .exec()
    }, KEYBOARD_CENTER_DELAY_MS)
  }, [getWindowMetrics])

  const textareaBridge = useMemo<SymbolDockTextareaBridge>(() => ({
    showConfirmBar: false,
    onDockFocus,
    onDockBlur,
    onDockTap,
    onDockTouchEnd: onDockTap,
    onDockInput: onDockInputImpl,
  }), [onDockFocus, onDockBlur, onDockTap, onDockInputImpl])

  const ctx = formatCursorContext(read(), pos)
  const accessoryBottom = Math.max(kb.keyboardHeight, bridgeKbH)

  return {
    open,
    accessoryVisible: !open && (focused || bridgeKbH > 0) && accessoryBottom > 0,
    accessoryBottom,
    panelHeight: panelHeightRef.current,
    pos: ctx.pos,
    contextBefore: ctx.before,
    contextAfter: ctx.after,
    panelBoxRect,
    panelText: read(),
    keyboardNudgeSupported: nudgeSupported,
    panelNudgeSupported: nudgeSupported,
    insertSymbol,
    deleteInPanel,
    newlineInPanel,
    nudgeInPanel,
    keyboardNudge,
    keyboardDelete,
    keyboardNewline,
    openSymbols,
    backToKeyboard,
    closePanel,
    finishKeyboard,
    revealBoxReveal,
    textareaBridge,
  }
}
