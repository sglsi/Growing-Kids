import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import type { Caret } from '@/utils/use-caret'
import {
  applySnippetAt,
  clampDockPanelHeight,
  clampDockPos,
  formatCursorContext,
  nudgeDockPos,
  DEFAULT_DOCK_PANEL_HEIGHT,
} from '@/utils/symbol-dock-core'
import type { KeyboardAvoid } from './use-keyboard-avoid'

/**
 * 数学符号「交替停靠」状态机（D-351，思傅 2026-12-28 拍板）。
 *
 * 布局与切换：
 * ```
 * 系统键盘态（输入框聚焦）          符号面板态（点 Ω 数学符号后）
 * ┌──────────────────────┐        ┌──────────────────────┐
 * │ 文本框（获得更多高度）  │        │ 文本框（位置不动、高度不动）│
 * ├──────────────────────┤        ├──────────────────────┤
 * │ Ω 数学符号  ←  →  完成 │  点 Ω  │ 页签 + 符号网格         │
 * ├──────────────────────┤  ───▶  │ 光标预览：…前文 ▏后文…   │
 * │ 系统键盘（约 320px）   │        │ [⌨ 系统键盘][←][→][收起]│
 * └──────────────────────┘        └──────────────────────┘
 * ```
 *
 * 🔴 核心纪律（门禁 M261 锁死）：
 * 1. **面板态插入与 ← → 零定时器、零聚焦、零键盘 API、零 cursor 属性下发、零 reveal**：
 *    输入框保持失焦，文本由 `write(next)` 纯更新，位置由本 hook 的 `posRef` 唯一持有。
 *    ⇒ 从结构上不可能触发微信 iOS「失焦重聚焦后光标回开头/末尾」的累积缺陷；
 *    ⇒ 也不存在安卓「已聚焦只写 cursor 被忽略导致光标不动」。
 * 2. **交替使用、绝不叠加**：面板打开时系统键盘收起；任何输入框原生聚焦（用户点文本框）
 *    或本机其它符号面板打开时，所有已打开面板立即关闭。绝不再现 D-225「软键盘盖住数学符号」。
 * 3. **底部占用不塌**：进/出面板切换时先用 `kb.reportBottomOverlay` 保持底部留白等于面板高
 *    （面板高 = 最近真实键盘高），与 `keyboardHeight` 取 max ⇒ 切換时 `maxScroll` 不变、文本框不跳。
 * 4. 平台分支零（两端同一套停靠逻辑；键盘展开态 ← → 走 `caret.nudge`，平台差异只在 `use-caret.ts`）。
 */

/** 传给 `<Textarea>`（或 `AnswerSolutionEditor`）的桥接 props */
export interface SymbolDockTextareaBridge {
  /** 键盘态由本方案的固定底栏自带「完成」，关掉原生 showConfirmBar 避免双「完成」栏挤占可见区 */
  showConfirmBar: false
  onDockFocus: (e: unknown) => void
  onDockBlur: (cursor?: number) => void
}

export interface SymbolDockController {
  /** 符号面板停靠展开中（输入框应处于失焦态） */
  open: boolean
  /** 键盘态固定栏是否可见（输入框聚焦、键盘高 >0、面板未开） */
  accessoryVisible: boolean
  /** 键盘态固定栏的 bottom（贴着系统键盘上沿） */
  accessoryBottom: number
  /** 停靠面板高度（= 最近真实键盘高，夹在 [220,440]） */
  panelHeight: number
  /** 面板态当前光标锚点位置 */
  pos: number
  /** 光标前上下文预览文本（末尾可能带 …） */
  contextBefore: string
  /** 光标后上下文预览文本 */
  contextAfter: string
  /** 面板态插入符号（同步、纯文本、不重聚焦） */
  insertSymbol: (snippet: string) => void
  /** 面板态 ← →（同步、纯位置锚点推进、不动键盘） */
  nudgeInPanel: (dir: -1 | 1) => void
  /** 键盘态 ← →（委托 caret.nudge：iOS 走 D-344 会话，安卓走 focusAt 确保光标真移动） */
  keyboardNudge: (dir: -1 | 1) => void
  /** 打开符号面板并收起系统键盘（每次切换用户主动触发一次收键盘） */
  openSymbols: () => void
  /** 面板切回系统键盘：立即关面板、一次性失焦→聚焦落到 pos（同批 value+cursor） */
  backToKeyboard: () => void
  /** 仅收起符号面板、不再弹键盘（输入框维持失焦） */
  closePanel: () => void
  /** 键盘态「完成」：收起系统键盘（用户主动点完成，收键盘是预期行为） */
  finishKeyboard: () => void
  textareaBridge: SymbolDockTextareaBridge
}

export interface UseSymbolDockOptions {
  caret: Caret
  read: () => string
  write: (next: string) => void
  onDirty?: () => void
  kb: Pick<KeyboardAvoid, 'keyboardHeight' | 'reportBottomOverlay'>
}

/** 切回键盘后保留底部 overlay 的桥接窗口（等真实 keyboardHeight 接上再归零） */
export const DOCK_TO_KEYBOARD_BRIDGE_MS = 450

/** 本页/全小程序同一时刻最多一个停靠面板展开（模块级注册表，保证不出现两个面板并存） */
const openDockClosers = new Map<symbol, () => void>()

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
  /** 用户是否已在面板内插入或点过 ← →：一旦发生，迟到的 blur cursor 不再覆盖锚点 */
  const editedRef = useRef(false)
  const lastKbHRef = useRef(0)
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const idRef = useRef<symbol>(Symbol('symbol-dock'))

  // 最新回调用 ref 持有，保证注册表回调与 bridge 闭包不读到旧 render
  const readRef = useRef(read)
  readRef.current = read
  const kbRef = useRef(kb)
  kbRef.current = kb
  const caretRef = useRef(caret)
  caretRef.current = caret

  useEffect(() => {
    if (kb.keyboardHeight > 0) lastKbHRef.current = kb.keyboardHeight
  }, [kb.keyboardHeight])

  const clearOverlayTimer = () => {
    if (overlayTimerRef.current) {
      clearTimeout(overlayTimerRef.current)
      overlayTimerRef.current = null
    }
  }

  const getPanelHeight = useCallback(() => {
    const base = lastKbHRef.current > 0 ? lastKbHRef.current : kbRef.current.keyboardHeight
    return clampDockPanelHeight(base || DEFAULT_DOCK_PANEL_HEIGHT)
  }, [])
  const panelHeightRef = useRef(getPanelHeight())
  panelHeightRef.current = getPanelHeight()

  /** 全局互斥关闭（其它面板打开或任意输入框原生聚焦时调用）：关面板、释放底部占位、不回焦 */
  const closeForGlobalSwitch = useCallback(() => {
    clearOverlayTimer()
    if (!openRef.current) return
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(0)
  }, [])

  useEffect(() => {
    const id = idRef.current
    openDockClosers.set(id, closeForGlobalSwitch)
    return () => {
      openDockClosers.delete(id)
      clearOverlayTimer()
    }
  }, [closeForGlobalSwitch])

  const openSymbols = useCallback(() => {
    clearOverlayTimer()
    const cur = readRef.current()
    const start = clampDockPos(caretRef.current.position(cur.length), cur.length)
    // 先关掉其它已展开面板（同一事件批内随后重设 overlay，底部占位不会闪掉）
    closeAllDockPanels(idRef.current)
    posRef.current = start
    editedRef.current = false
    setPos(start)
    openRef.current = true
    setOpen(true)
    // D-223 顺序纪律：先上报底部面板高度占位 → 再脱离聚焦并收键盘 ⇒ 留白一像素不掉
    kbRef.current.reportBottomOverlay(panelHeightRef.current)
    caretRef.current.detach(start)
    try {
      Taro.hideKeyboard({})
    } catch {
      /* hideKeyboard 失败时输入框也已 detach，下次 blur 会同步 */
    }
  }, [])

  const insertSymbol = useCallback((snippet: string) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const { next, caretPos } = applySnippetAt(cur, posRef.current, snippet)
    posRef.current = caretPos
    setPos(caretPos)
    write(next)
    onDirty?.()
    // 只同步 useCaret 内部的 live/prevValue ref（value 分支再纯位置分支），不触发任何 setState 到 focus/cursor
    caretRef.current.track(undefined, next)
    caretRef.current.track(caretPos)
  }, [onDirty, write])

  const nudgeInPanel = useCallback((dir: -1 | 1) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const next = nudgeDockPos(posRef.current, dir, cur.length)
    posRef.current = next
    setPos(next)
    caretRef.current.track(undefined, cur)
    caretRef.current.track(next)
  }, [])

  const keyboardNudge = useCallback((dir: -1 | 1) => {
    caretRef.current.nudge(dir, readRef.current())
  }, [])

  const backToKeyboard = useCallback(() => {
    clearOverlayTimer()
    const target = clampDockPos(posRef.current, readRef.current().length)
    openRef.current = false
    setOpen(false)
    // 底部占位保留到真实键盘高度接上（450ms 兜底释放），避免 maxScroll 收缩拽动文本框
    kbRef.current.reportBottomOverlay(panelHeightRef.current)
    overlayTimerRef.current = setTimeout(() => {
      overlayTimerRef.current = null
      kbRef.current.reportBottomOverlay(0)
    }, DOCK_TO_KEYBOARD_BRIDGE_MS)
    // 此刻输入框已失焦 ⇒ focusAt 走纯 false→true 单次聚焦，同批 value + cursor（D-225 用过即撤）
    caretRef.current.focusAt(target, readRef.current())
  }, [])

  const closePanel = useCallback(() => {
    clearOverlayTimer()
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(0)
    caretRef.current.detach(posRef.current)
  }, [])

  const finishKeyboard = useCallback(() => {
    closeAllDockPanels()
    clearOverlayTimer()
    kbRef.current.reportBottomOverlay(0)
    try {
      Taro.hideKeyboard({})
    } catch { /* 忽略 */ }
  }, [])

  const onDockFocus = useCallback((e: unknown) => {
    const h = Math.round(Number((e as { detail?: { height?: number } })?.detail?.height) || 0)
    if (h > 0) lastKbHRef.current = h
    setFocused(true)
    // 用户直接点了文本框（原生聚焦、键盘要来）：关闭所有符号面板（含自己），绝不与键盘同屏
    closeAllDockPanels()
    caretRef.current.detach()
  }, [])

  const onDockBlur = useCallback((cursor?: number) => {
    setFocused(false)
    if (openRef.current && !editedRef.current && typeof cursor === 'number' && cursor >= 0) {
      // 面板刚打开、用户还没开始插/挪时，blur.detail.cursor 是失焦前真实光标 ⇒ 精确锚定
      const real = clampDockPos(cursor, readRef.current().length)
      posRef.current = real
      setPos(real)
    }
  }, [])

  const textareaBridge = useMemo<SymbolDockTextareaBridge>(() => ({
    showConfirmBar: false,
    onDockFocus,
    onDockBlur,
  }), [onDockFocus, onDockBlur])

  const ctx = formatCursorContext(read(), pos)

  return {
    open,
    accessoryVisible: focused && !open && kb.keyboardHeight > 0,
    accessoryBottom: kb.keyboardHeight,
    panelHeight: panelHeightRef.current,
    pos: ctx.pos,
    contextBefore: ctx.before,
    contextAfter: ctx.after,
    insertSymbol,
    nudgeInPanel,
    keyboardNudge,
    openSymbols,
    backToKeyboard,
    closePanel,
    finishKeyboard,
    textareaBridge,
  }
}
