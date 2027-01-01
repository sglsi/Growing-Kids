import { useCallback, useEffect, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { diffCursor, resolveNewlineEditCursor } from './caret-decision'

/** 平台判定只放在本文件（hook 层）；ui/textarea.tsx 与页面组件一律不读平台（D-226）。 */
let cachedIOS: boolean | null = null
function isIOS(): boolean {
  if (cachedIOS !== null) return cachedIOS
  try {
    cachedIOS = Taro.getSystemInfoSync().platform === 'ios'
  } catch {
    cachedIOS = false
  }
  return cachedIOS
}

/**
 * 🔴 D-344：iOS 微调边沿窗口（从「收到 blur」起算，等键盘收起动画 ~250ms 结束后回焦）。
 * 之前从 tap 起算、且被 blur 回调取消，导致时序漂移；现在计时起点锚定在 blur 到达那一刻。
 */
export const IOS_BLUR_EDGE_MS = 280

/**
 * 等 `bindblur` 到达的最长窗口（官方：blur 晚于 tap，JS/UI 桥延时一般在 0.1s 内）。
 * 超时说明 blur 在 tap 前已发（base 已写进 live.current）或输入框本就没聚焦 ⇒ 走兜底结算。
 * D-346：160ms 让慢桥延时（实测到 400ms）仍能在回焦前用真实 blur cursor 重新锚定。
 */
export const NUDGE_BLUR_WAIT_MS = 160

/** 回焦后忽略迟到 blur 回声的余波窗口（只忽略，不影响正常后续操作）。 */
export const NUDGE_POST_GRACE_MS = 500

/**
 * D-353（思傅 2026-12-29 真机拍板）：是否展示 ← → 光标微调键。
 * - iOS 需要 ← → 解决连续英文字母内无法插入字符的问题，故键盘态固定栏与符号面板内均保留；
 * - 安卓原生手指点选光标正常、且键盘态 ← → 实测引发失焦/键盘异常，安卓取消 ← →，原位置放「⌫ 删除」。
 * 平台判定只放在本文件（hook 层），组件与 `useSymbolDock` 只读本布尔值。
 */
export function supportsNudgeKeys(): boolean {
  return isIOS()
}

/**
 * D-355：键盘态按钮（删除/回车/←→）在真实原生 blur 之后执行单次回焦前的等待毫秒数。
 * iOS 原生收键盘动画约 250ms，blur 回调后过早发 focus:true 易被系统忽略；安卓收键盘快、窗口短即可。
 * 平台判定收口在本文件，组件与 hook 使用方零平台分支。
 */
export function keyboardOpRefocusDelayMs(): number {
  return isIOS() ? 180 : 30
}

/**
 * 输入框光标的「庇护所」（思傅 2026-10-26 起；2026-10-31 第十一轮重写）
 *
 * ## 定性（在微信开发者工具里实测得出，不是推理）
 *
 *   · 实验（`ide-samevalue.mjs`）：把 `textarea.value` 重新赋**同样的字符串** —— 光标不动；
 *     赋**不同的字符串** —— 光标立刻跳到末尾。
 *   · 跳光标的条件只有一个：**下发的值与原生当前文本不一致**。
 *   ⇒ 让页面 state 与输入框实时同步（onInput 里当场 setState），组件把 `props.value` 原样下发。
 *
 * ## 接口分工
 *   1. `track`：onInput / onFocus 里只记录；
 *   2. `focusAt(pos, value)`：程序化插入后定位（D-225：value + cursor + focus:true 同批一次，400ms 撤 cursor）；
 *   3. `nudge(dir, value)`：← → 单字符微调专用入口（D-344）。
 */

/**
 * 🔴 **D-225：`cursor` 属性只能在「程序化定位」的那一拍出现，用过即撤。**
 * 官方语义：`cursor` 是「**focus 时的光标位置**」。只要一直挂在节点上，用户手指点击也会被它顶掉。
 * `selectionStart` / `selectionEnd` 同理：只在 iOS 微调的回焦那一批出现，400ms 后与 `cursor` 一起撤掉。
 */
const CARET_RELEASE_MS = 400

/** D-350：插符号回焦后抑制 reveal 的窗口（覆盖 20ms 边沿 + 原生 focus 事件派发延时） */
const QUIET_FOCUS_MS = 450

export interface Caret {
  /** 传给 Textarea 的 cursor；-1 = 不指定（原生按自己的规则走） */
  cursor: number
  /** 传给 Textarea 的 focus：插入符号后要把输入态还回去 */
  focus: boolean
  /** onInput / onBlur / onFocus 里调用（只记录，打字期间不 setState） */
  track: (cursor?: number, value?: string) => void
  /** 程序化插入文本后调用：请求把光标定位到 pos */
  request: (pos: number, value?: string) => void
  /** D-225：程序化定位 + 聚焦，一次 setData 带上 value + cursor + focus:true，400ms 后撤 cursor */
  focusAt: (pos: number, value?: string) => void
  /**
   * D-350 兼容通道（现仅旧 `useSymbolInsert` 与 `answer-editor.tsx` 等旧路径调用；
   * D-351 起详情页/记忆页符号插入走 `useSymbolDock.insertSymbol` 纯文本插入，不再调用本函数）：
   * - ⛔ 绝不调 `hideKeyboard`；
   * - 安卓：已聚焦时保持 `focus:true` 不动，只同批下发 `value + cursor`；
   * - iOS：仍走一次受控 focus 边沿，回焦批同发 `nudgeSel + cursor + focus:true`（D-225 用过即撤）。
   */
  insertAt: (pos: number, value: string) => void
  /** D-350：插符号回焦窗口内为 true；Textarea 收到 true 时 handleFocus 不调 reveal 重滚页面（键盘没收，位置归用户） */
  quietFocus: boolean
  /**
   * 🔴 D-344：键盘展开态 ← → 光标微调入口（平台分支只在本 hook 内部；符号面板态 ← → 走 useSymbolDock.nudgeInPanel 零键盘动作）。
   * - 安卓：D-351 恢复 `releaseCursor()` + `focusAt(next, value)`（D-350 的 insertAt 在安卓已聚焦只写 cursor 被原生忽略，光标一动不动）；
   * - iOS：不立即用猜测的 `live.current` 算位置，而是先发起失焦边沿、**等 blur 带回的失焦前真实 cursor**
   *   作基准（blur 在 tap 前先到则用已更新的 `live.current`，160ms 兜底；若 blur 晚于兜底但在回焦前到达，
   *   用真实 cursor 重锚定并从 blur 到达时刻重排回焦，D-346），回焦那一批同发
   *   `selectionStart/selectionEnd + cursor + focus:true`（D-214/215 验证过的确定性通道）。
   */
  nudge: (direction: -1 | 1, value: string) => void
  /** iOS 微调强制失焦边沿开关（透传给 Textarea，组件不读平台） */
  blurEdge: boolean
  /** iOS 微调回焦时同批下发的 selectionStart/selectionEnd；-1 = 不下发（恒为 -1 于非微调路径） */
  nudgeSel: number
  /** 把 `cursor` / `selection` 属性撤掉（回到不指定） */
  releaseCursor: () => void
  /** 重新聚焦（先 false 90ms 后 true） */
  refocus: () => void
  /** onBlur 里调用：记录真实光标（微调会话内则把它作为微调基准位结算） */
  blur: (cursor?: number) => void
  /** 当前可用的插入位置 */
  position: (len: number) => number
  /**
   * D-376：是否已知光标位（`live >= 0`）。false＝本页面实例还没收到过光标（刚进页面只点过文本框、
   * 既没打字也没失焦带回 cursor）⇒ `position()` 只能退回 `len`（文本末尾）。
   */
  hasKnownPosition: () => boolean
  /**
   * D-351：彻底脱离程序聚焦态（进入符号面板停靠态 / 用户直接原生聚焦时用）。
   * 取消所有未完成的回焦、兜底、20ms deliver、400ms 撤光标与 quiet 定时器并清空微调会话，
   * 落到失焦态且撤掉 `cursor/selection`——**绝不留下任何能稍后把键盘弹回来的定时器**。
   */
  detach: (pos?: number) => void
  /**
   * D-353 / D-354 修订：原生 `bindfocus` 到达时同步内部聚焦状态。
   * - 🔴 **绝不调 `setFocused(true)`**（D-354 安卓真机根因）：用户手指点框时原生已经聚焦、光标已由系统放在点击处；
   *   若把 `focused` state 从 false 置 true，会让 `<Textarea>` 新增下发一次 `focus=true` 属性，被微信当成程序重新聚焦，
   *   程序聚焦缺省光标落**文本末尾** ⇒ 首次点击光标跳结尾、第二次点击才正常。`focused` state 只在 `focusAt` 等
   *   程序主动回焦时维护；手动聚焦只把内部 `focusedRef.current` 同步为 true，向原生下发的 `focus`/`cursor` 属性零变化。
   * - 清掉进行中的微调 blurEdge 与未到期回焦定时器（防旧边沿稍后把刚聚焦的框又拉一遍）；
   * - `keepPosition: true` 用于程序回焦后的 focus 回声：保留刚下发的 cursor 与其 400ms 自动撤除定时器；
   *   默认 false（用户手动点击聚焦）：撤掉残留 cursor/selection（本身已是 -1 时不触发 setState）。
   */
  adoptFocus: (opts?: { keepPosition?: boolean }) => void
  /** D-355：标记一段「回焦保护期」，期间迟到的原生 blur 回声在 caret.blur 入口直接忽略，不打回失焦 */
  holdBlurGrace: (ms: number) => void
  /** D-355：原生已确认失焦后的单次同批回焦（设 cursor + focus:true，不额外造 20ms false 边沿，供与 write 同批提交） */
  refocusOnce: (pos: number, value?: string) => void
}

/** D-346：按方向序列从基准位逐步夹取（边界处无效按键不累计，回焦前重锚定也按同一序列重放） */
function applyNudgeDirs(base: number, dirs: Array<-1 | 1>, len: number): number {
  let p = Math.max(0, Math.min(len, Math.round(base)))
  for (const d of dirs) p = Math.max(0, Math.min(len, p + d))
  return p
}

export function useCaret(): Caret {
  const live = useRef(-1)
  const shotRef = useRef(-1)
  const prevValueRef = useRef<string | null>(null)
  const [shot, setShot] = useState(-1)
  const [focused, setFocused] = useState(false)
  const focusedRef = useRef(false)
  /** D-355：外部（符号停靠键盘态回焦）声明的迟到 blur 忽略截止点 */
  const externalBlurGraceUntilRef = useRef(0)

  /** iOS 微调 focus:false 受控开关 */
  const [blurEdge, setBlurEdge] = useState(false)
  const blurEdgeRef = useRef(false)
  /** iOS 微调回焦同批 selectionStart/End（-1 = 缺省） */
  const [nudgeSel, setNudgeSel] = useState(-1)
  const nudgeSelRef = useRef(-1)

  /** 「用过即撤」定时器（D-225） */
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-351：insertAt 内 20ms deliver 定时器也纳入登记（旧版未登记，迟到 blur 时会互踩） */
  const insertDeliverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-351：focusAt（20ms 边沿回焦）与 refocus（90ms）定时器登记（此前未登记，detach 清不到 ⇒ 开面板后幽灵回焦弹键盘） */
  const focusEdgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-350：插符号回焦抑制 reveal 标记与定时器 */
  const [quietFocus, setQuietFocus] = useState(false)
  const quietTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /**
   * iOS 微调会话状态（D-344）：一个会话 = 一次边沿（含用户在回焦前连点累加），直到回焦下发结束。
   */
  const nudgeSessionRef = useRef(false)       // 会话进行中（尚未回焦）
  const nudgeBaseReadyRef = useRef(false)     // 基准位已结算（已从 blur cursor 或兜底算出目标位）
  const nudgeBaseRef = useRef(0)              // 结算时采用的基准位（回焦前可能被真实 blur 重锚定）
  const nudgeBaseFromBlurRef = useRef(false)  // 基准位是否来自真实 blur（兜底却还没等到 blur = false）
  const nudgeTargetRef = useRef(0)            // 当前已算出的目标位置
  const nudgeDirsRef = useRef<Array<-1 | 1>>([]) // 本会话按下的方向序列（边界处逐步夹取，⛔ 不用净和）
  const nudgeLenRef = useRef(0)               // 当前文本长度（用于夹取）
  const nudgeWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)   // 等 blur 的 160ms 兜底
  const nudgeFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)  // 从 blur 起算的 280ms 回焦
  const nudgeGraceUntilRef = useRef(0)        // 回焦后迟到 blur 回声的忽略截止时间

  const clearNudgeTimers = () => {
    if (nudgeWaitTimerRef.current) {
      clearTimeout(nudgeWaitTimerRef.current)
      nudgeWaitTimerRef.current = null
    }
    if (nudgeFocusTimerRef.current) {
      clearTimeout(nudgeFocusTimerRef.current)
      nudgeFocusTimerRef.current = null
    }
  }

  /** 显式取消任何进行中的微调会话与边沿开关（插入、打字重定位、正常失焦调用） */
  const clearBlurEdge = useCallback(() => {
    clearNudgeTimers()
    nudgeSessionRef.current = false
    nudgeBaseReadyRef.current = false
    nudgeBaseFromBlurRef.current = false
    nudgeDirsRef.current = []
    nudgeGraceUntilRef.current = 0
    if (blurEdgeRef.current) {
      blurEdgeRef.current = false
      setBlurEdge(false)
    }
  }, [])

  const clearInsertDeliverTimer = () => {
    if (insertDeliverTimerRef.current) {
      clearTimeout(insertDeliverTimerRef.current)
      insertDeliverTimerRef.current = null
    }
  }

  const applyShot = useCallback((pos: number, len?: number, quiet = false) => {
    let p = Math.round(pos)
    if (typeof len === 'number' && len >= 0) p = Math.min(p, len)
    p = Math.max(0, p)

    if (p === shotRef.current) {
      if (quiet) return
      const stagger = p > 0 ? p - 1 : 1
      shotRef.current = stagger
      setShot(stagger)
      setTimeout(() => {
        if (shotRef.current === stagger) {
          shotRef.current = p
          setShot(p)
        }
      }, 20)
      return
    }
    shotRef.current = p
    setShot(p)
  }, [])

  const track = useCallback((cursor?: number, value?: string) => {
    if (typeof value !== 'string') {
      if (typeof cursor === 'number' && cursor >= 0) live.current = cursor
      return
    }
    const prev = prevValueRef.current
    prevValueRef.current = value
    const diffed = prev === null ? null : diffCursor(prev, value, live.current)
    // D-381：仅「本次编辑含换行」时采信原生 detail.cursor（差值会把光标算到 \n 另一侧，
    // 导致开符号面板锚点跨行）；普通中间输入仍以文本差值为准，不推翻历史结论。
    if (diffed !== null) live.current = resolveNewlineEditCursor(prev, value, cursor, diffed)
    else if (typeof cursor === 'number' && cursor >= 0) live.current = cursor
  }, [])

  /** 撤掉 cursor 与微调 selection（D-225：用过即撤，不干扰下次手指点击定位） */
  const releaseCursor = useCallback(() => {
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    if (shotRef.current !== -1) {
      shotRef.current = -1
      setShot(-1)
    }
    if (nudgeSelRef.current !== -1) {
      nudgeSelRef.current = -1
      setNudgeSel(-1)
    }
  }, [])

  const request = useCallback((pos: number, value?: string) => {
    clearBlurEdge()
    const p = pos >= 0 ? pos : 0
    live.current = p
    if (typeof value === 'string') prevValueRef.current = value
    applyShot(p)
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current)
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = null
      if (shotRef.current === p) {
        shotRef.current = -1
        setShot(-1)
      }
    }, CARET_RELEASE_MS)
  }, [applyShot, clearBlurEdge])

  /** D-225 原路径（插入符号 / OCR 回填 / 安卓微调）：无任何 blurEdge 分支 */
  const focusAt = useCallback((pos: number, value?: string) => {
    clearInsertDeliverTimer()
    if (focusEdgeTimerRef.current) {
      clearTimeout(focusEdgeTimerRef.current)
      focusEdgeTimerRef.current = null
    }
    clearBlurEdge()
    const p = Math.max(0, Math.round(pos))
    live.current = p
    if (typeof value === 'string') prevValueRef.current = value
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    applyShot(p, typeof value === 'string' ? value.length : undefined, true)
    if (focusedRef.current) {
      setFocused(false)
      focusedRef.current = false
      focusEdgeTimerRef.current = setTimeout(() => {
        focusEdgeTimerRef.current = null
        setFocused(true)
        focusedRef.current = true
      }, 20)
    } else {
      setFocused(true)
      focusedRef.current = true
    }
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = null
      if (shotRef.current === p) {
        shotRef.current = -1
        setShot(-1)
      }
    }, CARET_RELEASE_MS)
  }, [applyShot, clearBlurEdge])

  /** D-350：插符号定位（平台分支只在本 hook 内，组件与页面零平台判断） */
  const insertAt = useCallback((pos: number, value: string) => {
    clearInsertDeliverTimer()
    clearBlurEdge()
    const len = value.length
    const p = Math.max(0, Math.min(len, Math.round(pos)))
    live.current = p
    prevValueRef.current = value
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    if (quietTimerRef.current) clearTimeout(quietTimerRef.current)
    setQuietFocus(true)
    quietTimerRef.current = setTimeout(() => {
      quietTimerRef.current = null
      setQuietFocus(false)
    }, QUIET_FOCUS_MS)

    const scheduleRelease = () => {
      releaseTimerRef.current = setTimeout(() => {
        releaseTimerRef.current = null
        if (shotRef.current === p) {
          shotRef.current = -1
          setShot(-1)
        }
        if (nudgeSelRef.current === p) {
          nudgeSelRef.current = -1
          setNudgeSel(-1)
        }
      }, CARET_RELEASE_MS)
    }

    if (!isIOS()) {
      // 安卓：已聚焦时绝不动 focus（避免 focus:true→false→true 触发原生收/弹键盘，BUG-03 根因）；
      // 若点符号按钮已引发原生 blur（focusedRef=false），补一次 focus:true 把输入态还回来。
      applyShot(p, len, false)
      if (!focusedRef.current) {
        setFocused(true)
        focusedRef.current = true
      }
      scheduleRelease()
      return
    }

    // iOS：失焦期先把 cursor 与 nudgeSel 撤为 -1 ⇒ 回焦那一批必为属性变化、必随一次 setData 下发
    // （与 D-344 微调回焦同一纪律；键盘不收由页面 hold-keyboard + blur 延迟清键盘高共同保护）
    nudgeSelRef.current = -1
    setNudgeSel(-1)
    shotRef.current = -1
    setShot(-1)
    const deliver = () => {
      nudgeSelRef.current = p
      setNudgeSel(p)
      applyShot(p, len, true)
      setFocused(true)
      focusedRef.current = true
    }
    if (focusedRef.current) {
      setFocused(false)
      focusedRef.current = false
      insertDeliverTimerRef.current = setTimeout(() => {
        insertDeliverTimerRef.current = null
        deliver()
      }, 20)
    } else {
      deliver()
    }
    scheduleRelease()
  }, [applyShot, clearBlurEdge])

  /**
   * D-344：从「已结算目标位」起算回焦计时。🔴 计时中重复调用**不重置**：
   * 连点只更新 `nudgeTargetRef`，不会因为用户点得快而让键盘一直回不来。
   */
  const scheduleNudgeRefocus = useCallback((restart = false) => {
    if (nudgeFocusTimerRef.current) {
      if (!restart) return
      clearTimeout(nudgeFocusTimerRef.current)
      nudgeFocusTimerRef.current = null
    }
    nudgeFocusTimerRef.current = setTimeout(() => {
      nudgeFocusTimerRef.current = null
      const len = nudgeLenRef.current
      const p = Math.max(0, Math.min(len, Math.round(nudgeTargetRef.current)))
      nudgeSessionRef.current = false
      nudgeBaseReadyRef.current = false
      nudgeBaseFromBlurRef.current = false
      nudgeDirsRef.current = []
      nudgeGraceUntilRef.current = Date.now() + NUDGE_POST_GRACE_MS

      // 🔴 同一批 React render ⇒ 一次 setData 同时带 blurEdge:false(focus 由 false→true)、
      // cursor=p、selectionStart=p、selectionEnd=p（D-212 P4 / D-214 / D-215 验证的确定通道）
      blurEdgeRef.current = false
      setBlurEdge(false)
      live.current = p
      nudgeSelRef.current = p
      setNudgeSel(p)
      applyShot(p, len, true)
      setFocused(true)
      focusedRef.current = true

      if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = setTimeout(() => {
        releaseTimerRef.current = null
        if (shotRef.current === p) {
          shotRef.current = -1
          setShot(-1)
        }
        if (nudgeSelRef.current === p) {
          nudgeSelRef.current = -1
          setNudgeSel(-1)
        }
      }, CARET_RELEASE_MS)
    }, IOS_BLUR_EDGE_MS)
  }, [applyShot])

  const nudge = useCallback((dir: -1 | 1, value: string) => {
    const len = value.length
    if (!isIOS()) {
      const p0 = live.current
      const pos = p0 < 0 ? len : Math.min(p0, len)
      const next = Math.max(0, Math.min(len, pos + dir))
      if (next === pos) return
      // D-351（思傅 12-28 拍板「键盘态恢复可动光标」）：安卓原生已聚焦只写 cursor 会被忽略
      // （D-350 的 insertAt 导致「键盘不闪但光标一动不动」），键盘展开态恢复 D-241 `focusAt`
      // 聚焦边沿保证光标真移动；零键盘动作的 ← → 由符号面板停靠态 `nudgeInPanel` 提供。
      releaseCursor()
      focusAt(next, value)
      return
    }

    nudgeLenRef.current = len
    // ① 会话进行中（还在等 blur，或已结算在等回焦）：只追加方向，不重新失焦、不重启计时
    if (nudgeSessionRef.current) {
      nudgeDirsRef.current.push(dir)
      if (nudgeBaseReadyRef.current) {
        nudgeTargetRef.current = applyNudgeDirs(nudgeBaseRef.current, nudgeDirsRef.current, len)
        live.current = nudgeTargetRef.current
      }
      return
    }

    // ② 新会话：先失焦并等待 blur 携带的「失焦前真实 cursor」作为基准
    clearBlurEdge()
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    nudgeSessionRef.current = true
    nudgeBaseReadyRef.current = false
    nudgeBaseFromBlurRef.current = false
    nudgeDirsRef.current = [dir]
    nudgeGraceUntilRef.current = 0

    // 失焦期 selection 与 cursor 都撤为 -1 ⇒ 回焦那一批必为属性变化、必下发
    if (nudgeSelRef.current !== -1) {
      nudgeSelRef.current = -1
      setNudgeSel(-1)
    }
    if (shotRef.current !== -1) {
      shotRef.current = -1
      setShot(-1)
    }
    blurEdgeRef.current = true
    setBlurEdge(true)
    setFocused(false)
    focusedRef.current = false

    // ③ 兜底：blur 在 tap 前已发（正常分支已把真实 cursor 写进 live.current）或一直不来时，160ms 后结算
    nudgeWaitTimerRef.current = setTimeout(() => {
      nudgeWaitTimerRef.current = null
      if (!nudgeSessionRef.current || nudgeBaseReadyRef.current) return
      const base = live.current >= 0 ? Math.min(live.current, nudgeLenRef.current) : nudgeLenRef.current
      nudgeBaseRef.current = base
      nudgeBaseFromBlurRef.current = false
      nudgeTargetRef.current = applyNudgeDirs(base, nudgeDirsRef.current, nudgeLenRef.current)
      nudgeBaseReadyRef.current = true
      live.current = nudgeTargetRef.current
      scheduleNudgeRefocus()
    }, NUDGE_BLUR_WAIT_MS)
  }, [clearBlurEdge, focusAt, scheduleNudgeRefocus])

  const refocus = useCallback(() => {
    clearBlurEdge()
    if (refocusTimerRef.current) {
      clearTimeout(refocusTimerRef.current)
      refocusTimerRef.current = null
    }
    setFocused(false)
    focusedRef.current = false
    refocusTimerRef.current = setTimeout(() => {
      refocusTimerRef.current = null
      setFocused(true)
      focusedRef.current = true
    }, 90)
  }, [clearBlurEdge])

  const blur = useCallback((cursor?: number) => {
    // ① 微调会话内、基准位未结算：这次 blur 就是点 ←/→ 引发的失焦，detail.cursor 是失焦前真实光标。
    //    注意⛔ 不能调 clearBlurEdge()（那会杀掉回焦计时），只结算基准并启动回焦计时。
    if (nudgeSessionRef.current && !nudgeBaseReadyRef.current) {
      if (nudgeWaitTimerRef.current) {
        clearTimeout(nudgeWaitTimerRef.current)
        nudgeWaitTimerRef.current = null
      }
      const len = nudgeLenRef.current
      const hasCursor = typeof cursor === 'number' && cursor >= 0 && cursor <= len
      const bc = hasCursor ? cursor : (live.current >= 0 ? Math.min(live.current, len) : len)
      nudgeBaseRef.current = bc
      nudgeBaseFromBlurRef.current = hasCursor
      nudgeTargetRef.current = applyNudgeDirs(bc, nudgeDirsRef.current, len)
      nudgeBaseReadyRef.current = true
      live.current = nudgeTargetRef.current
      scheduleNudgeRefocus()
      return
    }

    // ② 会话内已结算（160ms 兜底先结算）但真实 blur 此刻才到、仍早于回焦：
    //    兜底基准可能来自过期 live（手选新位置且桥延时 >160ms），改用 blur 的真实 cursor 重锚定，
    //    并从 blur 到达时刻重排 280ms 回焦（D-346）。已由真实 blur 结算后到达的回声则忽略。
    if (nudgeSessionRef.current) {
      if (!nudgeBaseFromBlurRef.current) {
        const len = nudgeLenRef.current
        if (typeof cursor === 'number' && cursor >= 0 && cursor <= len) {
          nudgeBaseRef.current = cursor
          nudgeBaseFromBlurRef.current = true
          nudgeTargetRef.current = applyNudgeDirs(cursor, nudgeDirsRef.current, len)
          live.current = nudgeTargetRef.current
          scheduleNudgeRefocus(true)
        }
      }
      return
    }
    // 回焦后余波内的迟到 blur 回声：忽略，绝不把状态打回失焦
    if (Date.now() < nudgeGraceUntilRef.current || Date.now() < externalBlurGraceUntilRef.current) return

    // ③ 正常非微调失焦：与 D-225 一致（只记 live.current、撤 cursor，不写 cursor 属性）
    clearBlurEdge()
    setFocused(false)
    focusedRef.current = false
    if (typeof cursor === 'number' && cursor >= 0) live.current = cursor
    releaseCursor()
  }, [clearBlurEdge, releaseCursor, scheduleNudgeRefocus])

  const position = useCallback((len: number) => {
    const p = live.current
    if (p < 0) return len
    return Math.min(p, len)
  }, [])

  /** D-376：光标是否已知（供面板打开时判断能不能直接用 position()，未知时先等 blur 带回 cursor） */
  const hasKnownPosition = useCallback(() => live.current >= 0, [])

  const clearAllTimers = useCallback(() => {
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    if (quietTimerRef.current) {
      clearTimeout(quietTimerRef.current)
      quietTimerRef.current = null
    }
    clearInsertDeliverTimer()
    clearNudgeTimers()
    if (focusEdgeTimerRef.current) {
      clearTimeout(focusEdgeTimerRef.current)
      focusEdgeTimerRef.current = null
    }
    if (refocusTimerRef.current) {
      clearTimeout(refocusTimerRef.current)
      refocusTimerRef.current = null
    }
  }, [])

  const detach = useCallback((pos?: number) => {
    clearAllTimers()
    nudgeSessionRef.current = false
    nudgeBaseReadyRef.current = false
    nudgeBaseFromBlurRef.current = false
    nudgeDirsRef.current = []
    nudgeGraceUntilRef.current = 0
    blurEdgeRef.current = false
    nudgeSelRef.current = -1
    shotRef.current = -1
    focusedRef.current = false
    if (typeof pos === 'number' && Number.isFinite(pos) && pos >= 0) {
      live.current = Math.round(pos)
    }
    setBlurEdge(false)
    setNudgeSel(-1)
    setShot(-1)
    setFocused(false)
    setQuietFocus(false)
  }, [clearAllTimers])

  const adoptFocus = useCallback((opts?: { keepPosition?: boolean }) => {
    clearBlurEdge()
    clearInsertDeliverTimer()
    if (focusEdgeTimerRef.current) {
      clearTimeout(focusEdgeTimerRef.current)
      focusEdgeTimerRef.current = null
    }
    if (refocusTimerRef.current) {
      clearTimeout(refocusTimerRef.current)
      refocusTimerRef.current = null
    }
    focusedRef.current = true
    if (opts?.keepPosition !== true) releaseCursor()
  }, [clearBlurEdge, releaseCursor])

  const holdBlurGrace = useCallback((ms: number) => {
    externalBlurGraceUntilRef.current = Date.now() + Math.max(0, ms)
  }, [])

  const refocusOnce = useCallback((pos: number, value?: string) => {
    clearInsertDeliverTimer()
    if (focusEdgeTimerRef.current) {
      clearTimeout(focusEdgeTimerRef.current)
      focusEdgeTimerRef.current = null
    }
    clearBlurEdge()
    const len = typeof value === 'string' ? value.length : undefined
    let p = Math.max(0, Math.round(pos))
    if (len !== undefined) p = Math.min(p, len)
    live.current = p
    if (typeof value === 'string') prevValueRef.current = value
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    applyShot(p, len, true)
    focusedRef.current = true
    setFocused(true)
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = null
      if (shotRef.current === p) {
        shotRef.current = -1
        setShot(-1)
      }
    }, CARET_RELEASE_MS)
  }, [applyShot, clearBlurEdge])

  useEffect(() => () => {
    clearAllTimers()
    nudgeSessionRef.current = false
  }, [clearAllTimers])

  return {
    cursor: shot,
    focus: focused,
    blurEdge,
    nudgeSel,
    track,
    request,
    focusAt,
    insertAt,
    quietFocus,
    nudge,
    releaseCursor,
    refocus,
    blur,
    position,
    hasKnownPosition,
    detach,
    adoptFocus,
    holdBlurGrace,
    refocusOnce,
  }
}
