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
/**
 * D-359（思傅 2026-12-29 反馈：iOS 点键盘态固定栏「Ω 数学符号」只收起系统键盘、数学符号面板不出现）：
 * 点固定栏按钮会让原生 textarea 先失焦。旧实现 onDockBlur 里立刻 setFocused(false) ⇒ 固定栏当场卸载，
 * 随后到达的 tap 落在已被移除的节点上不再派发（iOS 先 blur 后 tap；安卓顺序相反所以一直正常），
 * 于是按钮「点了没反应」。失焦后让固定栏多留一小段覆盖 tap 派发，再由定时器隐藏。
 */
export const ACCESSORY_BLUR_HOLD_MS = 300
/**
 * D-359：面板态点「⌨ 系统键盘」切回时，原生 `<Textarea>` 是重新挂载的（面板态它被 `DockPanelEditor` 取代）。
 * 旧实现在关面板的同一次事件里立即 focusAt，原生节点首次渲染就带着 focus:true 创建，iOS 上键盘不弹。
 * 改为先让页面按 `open=false` 把原生输入框挂上，等 `DOCK_FOCUS_AFTER_MOUNT_MS` 后再 focusAt（focus 属性 false→true）。
 */
export const DOCK_FOCUS_AFTER_MOUNT_MS = 120
/**
 * D-358（思傅 2026-12-29 安卓真机反馈：连续点删除时界面显示比实际慢半拍 ⇒ 容易多删）：
 * 面板态每次编辑不再立刻 `setState` 整页（详情页/记忆页体量大，每点一次整页重渲染 +
 * 大量 setData 排在上一次后面 ⇒ 界面追不上手指）。改为：
 *   ① 编辑当场只更新草稿 ref + 面板快照 store（`DockPanelEditor`/光标预览条订阅它，
 *      只重渲染面板这一小块，显示与实际同步推进）；
 *   ② 页面 state 在**停止编辑** `PANEL_STATE_SYNC_MS` 后合并补一次；关闭/切回系统键盘时
 *      立刻补，保证换回原生输入框时 `value` 已是最新全文。
 */
export const PANEL_STATE_SYNC_MS = 600

/** 传给 `<Textarea>` 的桥接 props（挂在 ui/textarea 已有透传 props 上，不改 ui/textarea） */
export interface SymbolDockTextareaBridge {
  showConfirmBar: false
  onDockFocus: (e: unknown) => boolean
  onDockBlur: (cursor?: number) => void
  onDockTap: (e: unknown) => void
  onDockTouchEnd: (e: unknown) => void
  onDockInput: (cursor?: number, value?: string) => void
}

/** D-358：面板态高频编辑的实时快照（唯一真相源＝页面草稿 ref，渲染只订阅这份快照） */
export interface PanelSnapshot {
  text: string
  pos: number
  before: string
  after: string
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
  /** D-358：面板态实时快照订阅（自绘文本视图/光标预览条订阅，编辑时不重渲染整页） */
  subscribePanel: (listener: () => void) => () => void
  getPanelSnapshot: () => PanelSnapshot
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
  /**
   * D-358：面板态高频编辑的「只写草稿 ref」入口（不触发页面 setState）。
   * 提供时面板编辑只走它 + 快照订阅，停止编辑 260ms 或关闭面板时再 `write` 补一次页面 state；
   * 不提供（旧调用/测试）则退回每次直接 `write` + `setPos`（行为与 D-357 相同）。
   */
  stage?: (next: string) => void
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
/** D-359：待执行的「切回键盘后回焦」取消器（其它输入框一拿到焦点就取消，避免迟到回焦抢走焦点） */
const keyboardRestoreCancels = new Map<symbol, () => void>()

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
  /**
   * D-360：失焦保留窗口内固定栏的「粘住」开关。
   * 点固定栏按钮时原生失焦 → 键盘随即收起、`onKeyboardHeightChange(0)` 让 `kb.keyboardHeight` 变 0；
   * 旧口径 `accessoryVisible` 依赖 `keyboardHeight > 0` ⇒ 固定栏在 tap 送达前就被卸载（延迟隐藏 focused 白做）。
   * 失焦时置 true（配套 `ACCESSORY_BLUR_HOLD_MS` 定时器），重新聚焦/打开面板/收起/切键盘时清 false。
   */
  const [accessoryHold, setAccessoryHold] = useState(false)
  const [pos, setPos] = useState(0)
  const posRef = useRef(0)
  /** 本次面板会话是否已在面板内编辑过（防「打开面板那次 blur」迟到覆盖锚点） */
  const editedRef = useRef(false)
  /** 面板开着时用户点文本框调光标：正在等这次聚焦收回键盘后的 blur cursor */
  const repositioningRef = useRef(false)
  /** D-359：真实聚焦态（与 state `focused` 分离：失焦后固定栏延迟隐藏，期间只由 ref 判定） */
  const focusedRef = useRef(false)
  /** D-359：失焦后延迟隐藏固定栏的定时器 */
  const blurHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-359：切回系统键盘后等原生 Textarea 挂载完成再回焦的定时器 */
  const focusAfterMountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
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
  /**
   * D-360：上一次 `onDockInput` 收到的文本（判「编辑点是否在文本末尾」的唯一可信依据）。
   * ⛔ 不用 `detail.cursor`：历史已实证中间编辑时报错位/缺失，用它当「末尾」会拿输入框底边盲滚。
   */
  const lastInputTextRef = useRef<string | null>(null)
  /** 本次聚焦框的测量选择器（由 ui/Textarea 调 revealBoxReveal 时传进来的 measureSelector 记录） */
  const activeMeasureSelectorRef = useRef('')
  const idRef = useRef<symbol>(Symbol('symbol-dock'))

  const nudgeSupported = useMemo(() => supportsNudgeKeys(), [])

  const readRef = useRef(read)
  readRef.current = read
  const writeRef = useRef(write)
  writeRef.current = write
  const stageRef = useRef(opts.stage)
  stageRef.current = opts.stage
  /** D-358：面板实时快照 store（订阅者只有自绘文本视图与光标预览条，不牵动整页） */
  const panelListenersRef = useRef<Set<() => void>>(new Set())
  const panelSnapRef = useRef<PanelSnapshot>({ text: '', pos: 0, before: '', after: '' })
  const panelSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingPanelSyncRef = useRef(false)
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
  const clearBlurHideTimer = () => clearTimer(blurHideTimerRef)
  const clearFocusAfterMountTimer = () => clearTimer(focusAfterMountTimerRef)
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

  /** D-358：更新面板快照并只通知面板订阅者（整页 React 树不参与） */
  const publishPanel = useCallback((text: string, rawPos: number) => {
    const p = clampDockPos(rawPos, text.length)
    const next = formatCursorContext(text, p)
    const prev = panelSnapRef.current
    if (
      prev.text === text &&
      prev.pos === next.pos &&
      prev.before === next.before &&
      prev.after === next.after
    ) return
    panelSnapRef.current = { text, pos: next.pos, before: next.before, after: next.after }
    Array.from(panelListenersRef.current).forEach((fn) => {
      try { fn() } catch { /* 单个订阅异常不影响其余 */ }
    })
  }, [])

  const subscribePanel = useCallback((listener: () => void) => {
    panelListenersRef.current.add(listener)
    return () => { panelListenersRef.current.delete(listener) }
  }, [])

  const getPanelSnapshot = useCallback(() => panelSnapRef.current, [])

  const clearPanelSyncTimer = () => {
    if (panelSyncTimerRef.current) {
      clearTimeout(panelSyncTimerRef.current)
      panelSyncTimerRef.current = null
    }
  }

  /** D-358：把面板态草稿一次性补回页面 state（停止编辑 / 关闭面板 / 切回键盘时调用） */
  const flushPanelSync = useCallback(() => {
    clearPanelSyncTimer()
    if (!pendingPanelSyncRef.current) return
    pendingPanelSyncRef.current = false
    const latest = readRef.current()
    const p = clampDockPos(posRef.current, latest.length)
    writeRef.current(latest)
    setPos(p)
  }, [])

  /** D-358：停止编辑 600ms 后合并同步页面 state（连续点击期间只重置计时，不触发整页渲染） */
  const schedulePanelSync = useCallback(() => {
    clearPanelSyncTimer()
    panelSyncTimerRef.current = setTimeout(() => {
      panelSyncTimerRef.current = null
      if (!pendingPanelSyncRef.current) return
      pendingPanelSyncRef.current = false
      const latest = readRef.current()
      const p = clampDockPos(posRef.current, latest.length)
      writeRef.current(latest)
      setPos(p)
    }, PANEL_STATE_SYNC_MS)
  }, [])

  /** D-358：面板态文本编辑提交（快照即时发布；页面 state 延后合并，⛔ 不每点一次重渲染整页） */
  const commitPanelText = useCallback((next: string, caretPos: number) => {
    posRef.current = caretPos
    if (stageRef.current) {
      stageRef.current(next)
      pendingPanelSyncRef.current = true
      schedulePanelSync()
    } else {
      setPos(caretPos)
      writeRef.current(next)
    }
    publishPanel(next, caretPos)
  }, [publishPanel, schedulePanelSync])

  /** D-358：面板态纯锚点变化（←→ / 点字定位）：同样只发布快照，页面 state 延后补 */
  const commitPanelPos = useCallback((text: string, nextPos: number) => {
    posRef.current = nextPos
    if (stageRef.current) {
      pendingPanelSyncRef.current = true
      schedulePanelSync()
    } else {
      setPos(nextPos)
    }
    publishPanel(text, nextPos)
  }, [publishPanel, schedulePanelSync])

  /** 全局互斥关闭（用户真实点了其它输入框时）：只关自己面板并释放自己的占位，不动聚焦 */
  const closeForGlobalSwitch = useCallback(() => {
    flushPanelSync()
    clearOverlayTimer()
    clearRepositionTimer()
    clearFocusAfterMountTimer()
    repositioningRef.current = false
    if (!openRef.current) return
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(0)
  }, [flushPanelSync])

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
    keyboardRestoreCancels.set(id, clearFocusAfterMountTimer)
    return () => {
      openDockClosers.delete(id)
      openDockStates.delete(id)
      keyboardRestoreCancels.delete(id)
      clearOverlayTimer()
      clearRepositionTimer()
      clearCenterTimer()
      clearTimer(typingTimerRef)
      clearPanelSyncTimer()
      clearBlurHideTimer()
      clearFocusAfterMountTimer()
    }
  }, [closeForGlobalSwitch])

  const openSymbols = useCallback(() => {
    // D-360：点击手势在 touchstart 与 click 都会调用本函数（iOS 双保险），已打开时幂等返回
    if (openRef.current) return
    clearOverlayTimer()
    clearRepositionTimer()
    clearCenterTimer()
    clearBlurHideTimer()
    clearFocusAfterMountTimer()
    focusedRef.current = false
    setAccessoryHold(false)
    kbRef.current.cancelReveal?.()
    /**
     * D-362：⛔ 不再在此处「锁滚动位」（D-361 的 holdScroll 轮询已整体删除）。
     * 面板开合引起的滚动位置漂移，根因是「受控 `scrollTop` state 长期陈旧、子节点变化被 Taro 重放下发旧值」(D-289)；
     * 修法在 `useKeyboardAvoid.onScroll` 的防抖回写 state（把用户/原生真实位置同步回受控值），不在切换瞬间抢滚动。
     */
    const cur = readRef.current()
    lastInputTextRef.current = cur
    const start = clampDockPos(caretRef.current.position(cur.length), cur.length)
    closeAllDockPanels(idRef.current)
    posRef.current = start
    editedRef.current = false
    repositioningRef.current = false
    pendingPanelSyncRef.current = false
    clearPanelSyncTimer()
    publishPanel(cur, start)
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
  }, [publishPanel])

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
    commitPanelText(next, caretPos)
    onDirtyRef.current?.()
    caretRef.current.track(caretPos, next)
  }, [commitPanelText])

  const deleteInPanel = useCallback(() => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const { next, caretPos } = deleteBefore(cur, posRef.current)
    if (next !== cur) {
      commitPanelText(next, caretPos)
      onDirtyRef.current?.()
    } else {
      commitPanelPos(cur, caretPos)
    }
    caretRef.current.track(caretPos, next)
  }, [commitPanelText, commitPanelPos])

  const nudgeInPanel = useCallback((dir: -1 | 1) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const next = nudgeDockPos(posRef.current, dir, cur.length)
    commitPanelPos(cur, next)
    caretRef.current.track(next, cur)
  }, [commitPanelPos])

  /** D-357：面板态自绘文本视图点字选锚点（同上零聚焦零键盘动作） */
  const selectPanelPos = useCallback((rawPos: number) => {
    if (!openRef.current) return
    editedRef.current = true
    const cur = readRef.current()
    const next = clampDockPos(Math.round(Number.isFinite(rawPos) ? rawPos : 0), cur.length)
    commitPanelPos(cur, next)
    caretRef.current.track(next, cur)
  }, [commitPanelPos])

  /** 面板态「回车」：纯文本插入 \n，全程零定时器/聚焦/键盘动作 */
  const newlineInPanel = useCallback(() => {
    if (!openRef.current) return
    insertSymbol('\n')
  }, [insertSymbol])

  const backToKeyboard = useCallback(() => {
    flushPanelSync()
    // D-362：切回系统键盘同样不锁滚动位（同 openSymbols，滚动位由 onScroll 防抖回写 state 维护）
    clearOverlayTimer()
    clearRepositionTimer()
    clearBlurHideTimer()
    clearFocusAfterMountTimer()
    repositioningRef.current = false
    focusedRef.current = false
    setAccessoryHold(false)
    lastInputTextRef.current = readRef.current()
    clearCenterTimer()
    openRef.current = false
    setOpen(false)
    setFocused(false)
    kbRef.current.reportBottomOverlay(panelHeightRef.current)
    programmaticGuardUntilRef.current = Date.now() + PROGRAMMATIC_GUARD_MS
    blurEchoGraceUntilRef.current = Date.now() + BLUR_ECHO_GRACE_MS
    overlayTimerRef.current = setTimeout(() => {
      overlayTimerRef.current = null
      if (!openRef.current) kbRef.current.reportBottomOverlay(0)
    }, DOCK_TO_KEYBOARD_BRIDGE_MS)
    /**
     * D-359：先关面板让页面把原生 `<Textarea>` 重新挂载，下一拍再回焦（与 cursor 同批 focus:true）。
     * 窗口内若又切回面板 / 点了「收起」/ 别的输入框拿到焦点，定时器会被清掉，绝不迟到抢焦点。
     */
    focusAfterMountTimerRef.current = setTimeout(() => {
      focusAfterMountTimerRef.current = null
      if (openRef.current) return
      const latest = readRef.current()
      const target = clampDockPos(posRef.current, latest.length)
      caretRef.current.focusAt(target, latest)
    }, DOCK_FOCUS_AFTER_MOUNT_MS)
  }, [flushPanelSync])

  const closePanel = useCallback(() => {
    flushPanelSync()
    clearOverlayTimer()
    clearRepositionTimer()
    clearBlurHideTimer()
    clearFocusAfterMountTimer()
    focusedRef.current = false
    setAccessoryHold(false)
    lastInputTextRef.current = readRef.current()
    repositioningRef.current = false
    clearCenterTimer()
    openRef.current = false
    setOpen(false)
    kbRef.current.reportBottomOverlay(0)
    caretRef.current.detach(posRef.current)
    setFocused(false)
  }, [flushPanelSync])

  const finishKeyboard = useCallback(() => {
    closeAllDockPanels()
    clearOverlayTimer()
    clearRepositionTimer()
    clearBlurHideTimer()
    clearFocusAfterMountTimer()
    focusedRef.current = false
    setAccessoryHold(false)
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
    focusedRef.current = true
    setAccessoryHold(false)
    lastInputTextRef.current = readRef.current()
    clearBlurHideTimer()
    clearFocusAfterMountTimer()
    for (const [key, cancel] of Array.from(keyboardRestoreCancels.entries())) {
      if (key !== idRef.current) {
        try { cancel() } catch { /* 单个取消失败不影响其余 */ }
      }
    }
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
        publishPanel(readRef.current(), real)
        caretRef.current.request(real, readRef.current())
      }
      kbRef.current.reportBottomOverlay(panelHeightRef.current)
      focusedRef.current = false
      setAccessoryHold(false)
      clearBlurHideTimer()
      clearFocusAfterMountTimer()
      setFocused(false)
      return
    }

    if (openRef.current) {
      focusedRef.current = false
      setAccessoryHold(false)
      clearBlurHideTimer()
      clearFocusAfterMountTimer()
      setFocused(false)
      if (!editedRef.current && typeof cursor === 'number' && cursor >= 0) {
        const real = clampDockPos(cursor, readRef.current().length)
        posRef.current = real
        setPos(real)
        publishPanel(readRef.current(), real)
      }
      return
    }

    // 键盘态普通失焦：回焦余波内的迟到 blur 回声忽略，防固定栏闪没
    if (Date.now() < blurEchoGraceUntilRef.current) return
    focusedRef.current = false
    /**
     * D-360：点固定栏按钮会让原生先失焦、键盘随之收起 → `kb.keyboardHeight` 变 0。
     * 旧口径 `accessoryVisible` 依赖 `keyboardHeight > 0` 会把固定栏当场卸载（tap 落空）。
     * 这里用 `accessoryHold` 把固定栏按最后一次键盘高度粘住，给 tap 派发留够窗口，到期再隐藏。
     */
    setAccessoryHold(true)
    clearBlurHideTimer()
    blurHideTimerRef.current = setTimeout(() => {
      blurHideTimerRef.current = null
      setAccessoryHold(false)
      if (!focusedRef.current) setFocused(false)
    }, ACCESSORY_BLUR_HOLD_MS)
    kbRef.current.cancelReveal?.()
    clearCenterTimer()
  }, [publishPanel])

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

  /**
   * 打字防遮挡（越界才轻推，不每字居中）。
   *
   * 🔴 D-362（2026-12-30，撤回 D-361 的光标行估算）：思傅反馈「安卓下部回车还是显示到其他位置」
   * 后回查历史：D-212~D-217 用触摸坐标/行高反算接管光标已被真机证明「越往后差别越大」，
   * D-218 的结论是**光标位置不估算、不接管**（见 `scroll-reveal.ts` 顶部注释）。
   * D-361 的 `estimateCaretLine`（实测行高 + 宽度折行）是同一类估算：内容宽度含内边距会高估
   * 每行容量、半角宽度是近似、`height / lineCount` 还被 minHeight 污染 ⇒ 同样不可信，已整体删除。
   *
   * 因此回到 D-360 的可信锚点口径（也是当前唯一有证据的锚点）：
   *  - 用文本差值判断编辑是否发生在文本末尾（`editEnd === curText.length`），
   *  - 只有**变长且增长在末尾**才拿**真实盒底**（末行＝光标行）算滚动；
   *  - 中间编辑一律不滚（⛔ 估算、⛔ 用 detail.cursor、⛔ 按字符占比盲估）。
   * `cursor` 参数保留只为接口兼容，⛔ 不参与任何滚动判断（中间编辑时 `detail.cursor` 不可信/可缺失）。
   */
  const onDockInputImpl = useCallback((cursor?: number, value?: string) => {
    void cursor
    const curText = typeof value === 'string' ? value : readRef.current()
    const prevText = lastInputTextRef.current
    lastInputTextRef.current = curText
    if (openRef.current) return
    if (Date.now() < programmaticGuardUntilRef.current) return
    if (kbRef.current.keyboardHeight <= 0) return
    if (prevText === null || curText === prevText) return
    // 只有变长（输入 / 回车）才可能把光标行推到键盘后面；删除只让文本变短
    if (curText.length <= prevText.length) return
    const minLen = Math.min(prevText.length, curText.length)
    let prefix = 0
    while (prefix < minLen && prevText.charCodeAt(prefix) === curText.charCodeAt(prefix)) prefix++
    let suffix = 0
    while (
      suffix < prevText.length - prefix &&
      suffix < curText.length - prefix &&
      prevText.charCodeAt(prevText.length - 1 - suffix) === curText.charCodeAt(curText.length - 1 - suffix)
    ) suffix++
    // editEnd = 新文本里「刚插入内容之后」的下标（由文本差值得到的编辑后锚点，不用 detail.cursor）
    const editEnd = curText.length - suffix
    if (editEnd !== curText.length) return
    const now = Date.now()
    if (now - lastTypingRunRef.current < TYPING_GUARD_THROTTLE_MS) return
    lastTypingRunRef.current = now
    const sel = activeMeasureSelectorRef.current
    if (!sel) return
    clearTimer(typingTimerRef)
    typingTimerRef.current = setTimeout(() => {
      typingTimerRef.current = null
      if (openRef.current || Date.now() < programmaticGuardUntilRef.current) return
      const kbH = kbRef.current.keyboardHeight
      if (kbH <= 0) return
      Taro.createSelectorQuery()
        .select(sel)
        .boundingClientRect((r) => {
          const rect = r as { top?: number; bottom?: number; height?: number } | null
          if (!rect || typeof rect.top !== 'number' || typeof rect.height !== 'number') return
          // 光标在文本末尾：所在行贴近盒底，caretY 用量到的真实盒底（量不到 bottom 才退回 top+height）
          const caretY = typeof rect.bottom === 'number' ? rect.bottom : rect.top + rect.height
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
    /**
     * D-360：固定栏可见 = 未开面板 且（聚焦中且键盘高已知，或失焦保留窗口内按住）。
     * 不再要求实时 `keyboardHeight > 0` —— 点按钮时失焦会让键盘高立刻归 0，否则按钮在 tap 前就被卸载。
     */
    accessoryVisible: !open && focused && (kb.keyboardHeight > 0 || accessoryHold),
    // 失焦保留窗口内 keyboardHeight 已归 0：用最后一次真实键盘高粘住位置，停止栏位跳变
    accessoryBottom: kb.keyboardHeight > 0 ? kb.keyboardHeight : lastKbHRef.current,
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
    subscribePanel,
    getPanelSnapshot,
    openSymbols,
    backToKeyboard,
    closePanel,
    finishKeyboard,
    revealBoxReveal,
    textareaBridge,
  }
}
