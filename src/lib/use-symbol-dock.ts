import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import type { Caret } from '@/utils/use-caret'
import { supportsNudgeKeys } from '@/utils/use-caret'
import {
  applySnippetAt,
  clampDockPanelHeight,
  clampDockPos,
  deleteBefore,
  formatCursorContext,
  nudgeDockPos,
  DEFAULT_DOCK_PANEL_HEIGHT,
} from '@/utils/symbol-dock-core'
import { computeCaretCenterDelta, computeTypingKeepVisibleDelta } from './scroll-reveal'
import type { KeyboardAvoid } from './use-keyboard-avoid'

/**
 * 数学符号「交替停靠」状态机（D-351 架构，D-353/D-354 修订，D-356 按真机反馈收口）。
 *
 * D-356（思傅 2026-12-29 三端真机反馈 + 拍板「键盘栏只留 Ω 和完成，编辑键全部并入面板」）：
 * - 微信里点击输入框外的任何按钮都会先让原生 textarea 失焦；要在文本中间插删并保光标必须走
 *   失焦→重聚焦边沿 ⇒ 必然出现系统键盘收放（安卓手机/平板「键盘消失再出现、工具栏上跳」）。
 * - 因此**键盘态固定栏只保留 `Ω 数学符号` 与 `完成`**，不再放删除/回车/←→；
 *   所有编辑动作（符号、删除、回车、←→、收起、切回系统键盘）只在数学符号面板里做：
 *   面板打开时系统键盘已经收起、输入框不聚焦，编辑是纯文本状态更新，不碰聚焦/键盘，零闪烁。
 * - D-357（思傅 2026-12-29 Android 真机反馈 + 拍板）：盖在原生输入框上的镜像覆盖层与原生
 *   排版必然对不齐（边缘漏字、点击误差大、光标线不显示），且无法适配多品牌机型 ⇒
 *   面板态**原生输入框让位给自绘文本视图 `DockPanelEditor`**（同一时刻只有一份文字、无叠层，
 *   光标是排版流里的真实色条，字符 token 可点定位）；面板打开期间不再向原生下发任何属性、
 *   面板内编辑是纯文本状态更新（`insertSymbol/deleteInPanel/newlineInPanel/nudgeInPanel/selectPanelPos`
 *   只改 pos 与文本，零聚焦零键盘动作），关闭面板/切回系统键盘由页面立刻换回原生 `<Textarea>`。
 */

/** 键盘态固定栏高度（px），与 `symbol-dock.tsx` 渲染高度一致 */
export const DOCK_ACCESSORY_HEIGHT = 46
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
  /** 当前完整文本（供面板态自绘文本视图 `DockPanelEditor` 渲染） */
  panelText: string
  /** 面板内是否显示 ← →（iOS true / 安卓 false；平台判定收口于 use-caret） */
  panelNudgeSupported: boolean
  insertSymbol: (snippet: string) => void
  deleteInPanel: () => void
  newlineInPanel: () => void
  nudgeInPanel: (dir: -1 | 1) => void
  /** D-357：面板态自绘文本视图里点字符 token 选锚点（纯状态更新，零聚焦/零键盘动作） */
  selectPanelPos: (pos: number) => void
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
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const repositionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const centerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastTypingRunRef = useRef(0)
  /** 程序回焦后禁止自动居中滚动的时间截止点 */
  const programmaticGuardUntilRef = useRef(0)
  /** 程序回焦后忽略迟到 blur 回声（防固定栏闪没）的时间截止点 */
  const blurEchoGraceUntilRef = useRef(0)
  /** 记录最近一次点击文本框的视口 clientY（仅用于滚动居中，⛔ 不换算字符索引） */
  const tapYRef = useRef(0)
  const tapAtRef = useRef(0)
  /** 本次是否有尚未消费的真实手指触点（无触点绝不自动居中盲滚，D-354） */
  const centerTapPendingRef = useRef(false)
  /** 键盘弹起前的完整窗口高度基准（只增不减，识别 windowHeight 已被键盘压缩，D-354） */
  const baseWindowHeightRef = useRef(0)
  /** 最近一次手指触摸到本输入框的时间（区分用户主动点另一框 vs 平板系统焦点被动乱切） */
  const boxTouchAtRef = useRef(0)
  /** 本次聚焦框的测量选择器（由 ui/Textarea 调 revealBoxReveal 时传进来的 measureSelector 记录） */
  const activeMeasureSelectorRef = useRef('')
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
  const clearRepositionTimer = () => clearTimer(repositionTimerRef)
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

  /** 全局互斥关闭（用户真实点了其它输入框时）：只关自己面板并释放自己的占位，不动聚焦 */
  const closeForGlobalSwitch = useCallback(() => {
    clearOverlayTimer()
    clearRepositionTimer()
    repositioningRef.current = false
    if (!openRef.current) return
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(0)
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
      openDockClosers.delete(id)
      openDockStates.delete(id)
      clearOverlayTimer()
      clearRepositionTimer()
      clearCenterTimer()
      clearTimer(typingTimerRef)
    }
  }, [closeForGlobalSwitch])

  const openSymbols = useCallback(() => {
    clearOverlayTimer()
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
  }, [])

  /**
   * 面板态插入（D-357）：面板打开期间原生 `<Textarea>` 已让位给 `DockPanelEditor`，
   * 页面文本 state 是唯一真相源 ⇒ 只做 `write(next)` + 更新锚点 + `caret.track`，
   * 不下发原生 `cursor`/`focus`、不创建任何定时器（零聚焦零键盘动作）。
   */
  const insertSymbol = useCallback((snippet: string) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const { next, caretPos } = applySnippetAt(cur, posRef.current, snippet)
    posRef.current = caretPos
    setPos(caretPos)
    writeRef.current(next)
    onDirtyRef.current?.()
    caretRef.current.track(caretPos, next)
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
    caretRef.current.track(caretPos, next)
  }, [])

  const nudgeInPanel = useCallback((dir: -1 | 1) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const next = nudgeDockPos(posRef.current, dir, cur.length)
    posRef.current = next
    setPos(next)
    caretRef.current.track(next, cur)
  }, [])

  /** D-357：面板态自绘文本视图点字选锚点（同上零聚焦零键盘动作） */
  const selectPanelPos = useCallback((rawPos: number) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const next = clampDockPos(Math.round(Number.isFinite(rawPos) ? rawPos : 0), cur.length)
    posRef.current = next
    setPos(next)
    caretRef.current.track(next, cur)
  }, [])

  /** 面板态「回车」：纯文本插入 \n，全程零定时器/聚焦/键盘动作 */
  const newlineInPanel = useCallback(() => {
    if (!openRef.current) return
    insertSymbol('\n')
  }, [insertSymbol])

  const backToKeyboard = useCallback(() => {
    clearOverlayTimer()
    clearRepositionTimer()
    repositioningRef.current = false
    clearCenterTimer()
    const target = clampDockPos(posRef.current, readRef.current().length)
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(panelHeightRef.current)
    programmaticGuardUntilRef.current = Date.now() + PROGRAMMATIC_GUARD_MS
    blurEchoGraceUntilRef.current = Date.now() + BLUR_ECHO_GRACE_MS
    overlayTimerRef.current = setTimeout(() => {
      overlayTimerRef.current = null
      if (!openRef.current) kbRef.current.reportBottomOverlay(0)
    }, DOCK_TO_KEYBOARD_BRIDGE_MS)
    caretRef.current.focusAt(target, readRef.current())
  }, [])

  const closePanel = useCallback(() => {
    clearOverlayTimer()
    clearRepositionTimer()
    repositioningRef.current = false
    clearCenterTimer()
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(0)
    caretRef.current.detach(posRef.current)
    setFocused(false)
  }, [])

  const finishKeyboard = useCallback(() => {
    closeAllDockPanels()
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
  }, [])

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
    // 面板开着时点文本框调光标：用 blur 带回的真实光标更新锚点，面板保持打开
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

    // 键盘态普通失焦：回焦余波内的迟到 blur 回声忽略，防固定栏闪没
    if (Date.now() < blurEchoGraceUntilRef.current) return
    setFocused(false)
    kbRef.current.cancelReveal?.()
    clearCenterTimer()
  }, [])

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

  return {
    open,
    accessoryVisible: !open && focused && kb.keyboardHeight > 0,
    accessoryBottom: kb.keyboardHeight,
    panelHeight: panelHeightRef.current,
    pos: ctx.pos,
    contextBefore: ctx.before,
    contextAfter: ctx.after,
    panelText: read(),
    panelNudgeSupported: nudgeSupported,
    insertSymbol,
    deleteInPanel,
    newlineInPanel,
    nudgeInPanel,
    selectPanelPos,
    openSymbols,
    backToKeyboard,
    closePanel,
    finishKeyboard,
    revealBoxReveal,
    textareaBridge,
  }
}
