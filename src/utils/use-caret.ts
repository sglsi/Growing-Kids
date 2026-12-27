import { useCallback, useEffect, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { diffCursor } from './caret-decision'

/**
 * 🔴 D-339（2026-12-27）：iOS 光标微调的 focus:false 边沿试探 —— D-226 的定向豁免。
 *
 * 仅用于 `useCaretNudge` 的 iOS 已聚焦微调，⛔ 不进 `ui/textarea.tsx` 的平台判断
 *（组件仍收一个语义无关的受控布尔 `blurEdge`，两端同一份字节）。
 * 若真机验证无效或产生副作用，删掉 `focusAt` 的 `opts.blurEdge` 分支即可整体回退。
 */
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
 * 🔴 D-339 / D-342：iOS focus:false 强制失焦 → 重聚焦的边沿窗口。
 *
 * 2026-12-27 真机（2026.12.27.1）实测反馈：第一次点 ←/→ 键盘收起、光标不显示，
 * 再点一次键盘才回、光标移动一格 ⇒ 90ms 时 iOS 键盘收起动画（~250ms）尚未结束，
 * 此后的 focus:true 被忽略；第二次因键盘早已收完所以成功。
 * 提到 320ms（> 键盘收起动画）让第一次点击就完成「收键盘 → 重聚焦 + 光标定位」。
 */
export const IOS_BLUR_EDGE_MS = 320

/**
 * 🔴 D-343：边沿结束后仍保护 `blur()` 不回写的余波时长。
 * 原生 `bindblur` 经桥异步到达，回焦之后仍可能收到迟到的 blur 回声；
 * 余波内若照常 `setFocused(false)` / `releaseCursor()`，会把刚恢复的光标再弄丢。
 */
export const IOS_BLUR_EDGE_GRACE_MS = 600

/**
 * 输入框光标的「庇护所」（思傅 2026-10-26 起；2026-10-31 第十一轮重写）
 *
 * ## 定性（在微信开发者工具里实测得出，不是推理）
 *
 * 前十轮都在回答"该下发什么 value"，全错。第十一轮用 Chromium 调试协议接进
 * 开发者工具模拟器（`server/scripts/ide-caret-test.mjs`），真实打字并读回 selectionStart：
 *
 *   · 实验（`ide-samevalue.mjs`）：把 `textarea.value` 重新赋**同样的字符串** ——
 *     光标**纹丝不动**；赋**不同的字符串** —— 光标**立刻跳到末尾**。
 *   · 抓栈（`ide-stack.mjs`）：改写来自 Taro commit → 微信 `defaultValueChange`。
 *
 * ⇒ 跳光标的条件只有一个：**下发的值与原生当前文本不一致**。
 * ⇒ 所以根本不需要"钉光标"：让**页面 state 与输入框实时同步**（onInput 里当场 setState），
 *   组件把 `props.value` 原样下发，每次 commit 下发的都是刚刚那个文本 ⇒ 相同 ⇒ 不动。
 * ⇒ 反过来，"把实时文本藏进 ref、打字不 setState"（第十轮）会让 state 滞后，
 *   任何一次 commit 都用旧值覆盖用户输入 —— 那正是"打不进字"。
 *
 * ⚠️ 本 hook 现在**不参与输入过程**：它只做三件事 ——
 *   1. 记录光标位置（供"插入数学符号"决定插在哪）；
 *   2. 程序化插入后请求一次定位（`request` + `refocus`）；
 *   3. 失焦时把真实光标写下去，重新聚焦能落在用户离开的位置。
 *   打字期间它一次 setState 都不做，正是为了不制造多余的 commit。
 *
 * ## 接口
 *   1. `track(cursor?, value?)`：onInput / onBlur 里调用，**只记录**。
 *      用 `diffCursor(上一次文本, 这一次文本)` 算（`detail.cursor` 在中间输入时不可信）。
 *      ⚠️ onFocus 也会调它，但**真机上那次一个 cursor 都没有**（`bindfocus` 的 detail
 *      只有 `{value, height}`，2026-12-03 实测）—— 所以它只是"没信号可记"，不是 bug。
 *   2. `request(pos, value?)`：程序化插入后调用（插入数学符号 / OCR 回填）。
 *   3. `blur(cursor?)`：onBlur 里调用 —— 记录并把真实光标写下去。
 *   4. `position(len)`：当前可用的插入位置。
 */

/**
 * 🔴 **D-225：`cursor` 属性只能在「程序化定位」的那一拍出现，用过即撤。**
 *
 * 官方语义：`cursor` 是「**focus 时的光标位置**」。只要这个属性挂在节点上，
 * 用户**手指点击**引发的那次聚焦，微信也会按它定位 —— 于是点击位置被一个
 * 程序记下的旧值覆盖。思傅 2026-12-06 报的「点击文本框，光标还是在开头」
 * 就是它：`blur()` 把上次位置写进 `cursor` 并一直挂着，下一次点击便落在那个值上。
 *
 * 现在的分工（⛔ 不许混）：
 * - **点击定位**：`cursor` 属性**不存在** ⇒ 原生按手指位置落，本来就准（D-218 的证据）；
 * - **程序化定位**：`focusAt()` 把 `value + cursor + focus:true` **同批**下发一次，
 *   `CARET_RELEASE_MS` 后撤掉 `cursor` ⇒ 之后的点击立刻回归原生。
 */
const CARET_RELEASE_MS = 400

export interface Caret {
  /** 传给 Textarea 的 cursor；-1 = 不指定（原生按自己的规则走） */
  cursor: number
  /** 传给 Textarea 的 focus：插入符号后要把输入态还回去，否则得再点一次输入框 */
  focus: boolean
  /**
   * onInput / onBlur 里调用（onFocus 也调，但真机那次没有 cursor）。
   * @param cursor 事件 detail 里的光标位置（只在差值算不出时兜底）
   * @param value  本次输入后的完整文本（给了才按差值算光标）
   */
  track: (cursor?: number, value?: string) => void
  /** 程序化插入文本后调用：请求把光标定位到 pos（与页面 setState 同批下发） */
  request: (pos: number, value?: string) => void
  /**
   * 🔴 **D-225：程序化插入后「定位并聚焦」，一次 setData 全带上。**
   *
   * 与 `request` + `refocus` 的区别不是写法，而是**批次数量**：
   * 老做法先把 value/cursor 落一次、90ms 后再落 `focus:true`，两次 setData 之间
   * iOS 可能已经把光标按它自己的规则放好了（开头或末尾）；现在三个属性同批到达，
   * 微信在那次聚焦时读到的 `cursor` 就是我们刚插完的位置。
   */
  focusAt: (pos: number, value?: string, opts?: { blurEdge?: boolean }) => void
  /**
   * 🔴 D-339：透传给 Textarea 的受控布尔 —— 为 true 时组件下发 `focus:false`
   * （强制失焦，制造 iOS 真实 focus 边沿）。组件自身不读平台，只听这个开关。
   * 非 iOS 微调、以及所有插入/打字链路恒为 false，安卓逐字节不变。
   */
  blurEdge: boolean
  /**
   * 把 `cursor` 属性撤掉（回到「不指定」）。
   *
   * 用途有两个：失焦时、以及程序化定位后 `CARET_RELEASE_MS` 自动调用 ——
   * 保证「点击定位」永远不会被一个陈旧的 `cursor` 顶掉。
   */
  releaseCursor: () => void
  /**
   * 程序化插入后重新聚焦（思傅 2026-10-29「插完符号就退出输入状态」）。
   *
   * 微信原生 textarea 的 `focus` 是**边沿触发**：值一直是 true 时再设 true 不会做事。
   * 所以这里先落成 false、下一拍再置 true，制造一次真正的「重新聚焦」。
   */
  refocus: () => void
  /**
   * onBlur 里调用：记录离开时的真实光标、把它写进 cursor 属性（重新聚焦才落得对）、
   * 并让受控 focus 落下（否则状态与原生不一致，用户收不起键盘）。
   */
  blur: (cursor?: number) => void
  /** 当前可用的插入位置（未记录/越界时退化为 len） */
  position: (len: number) => number
}

export function useCaret(): Caret {
  /** 最近一次算出来的真实光标位置（-1 = 未知） */
  const live = useRef(-1)
  /** 当前下发给 `cursor` 属性的值（-1 = 不指定） */
  const shotRef = useRef(-1)
  /** 上一次已知的完整文本（差值推算用；null = 未知） */
  const prevValueRef = useRef<string | null>(null)
  const [shot, setShot] = useState(-1)
  /** 受控聚焦态（见 Caret.refocus 的说明） */
  const [focused, setFocused] = useState(false)
  /** `focused` 的同步副本：`focusAt` 在回调里要立刻知道「现在是不是已经聚焦」 */
  const focusedRef = useRef(false)
  /** 🔴 D-339：iOS focus:false 边沿开关（透传给 Textarea，组件不读平台） */
  const [blurEdge, setBlurEdge] = useState(false)
  const blurEdgeRef = useRef(false)
  /** 「用过即撤」的定时器（D-225）：只留一个，新的一次定位会顶掉旧的 */
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-339/D-342：iOS 边沿定时器（IOS_BLUR_EDGE_MS 后撤 focus:false 并同批下发 cursor + focus:true） */
  const edgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 🔴 D-343：保护窗口截止时刻（ms 时间戳）；窗口内 `blur()` 不回写、不清边沿定时器 */
  const edgeProtectUntilRef = useRef(0)

  /** 撤掉可能残留的 focus:false 边沿开关，并清掉未执行的边沿定时器 */
  const clearBlurEdge = useCallback(() => {
    edgeProtectUntilRef.current = 0
    if (edgeTimerRef.current) {
      clearTimeout(edgeTimerRef.current)
      edgeTimerRef.current = null
    }
    if (blurEdgeRef.current) {
      blurEdgeRef.current = false
      setBlurEdge(false)
    }
  }, [])

  /**
   * 把光标位置下发给 `cursor` 属性。
   *
   * ⚠️ **目标值与当前值相同时必须制造一次真实变化**：Taro 的 props diff 只把
   * "变了的属性"放进 setData（`dist/taro.js` 的 prepareUpdate），cursor 值不变
   * 就不会被下发 —— 而这一批里 value 变了，光标照样被甩到末尾，于是"中间插入一个字
   * 后光标跳到末尾"。所以先落到相邻位置，20ms 后归位；相邻一格用户看不见。
   *
   * @param quiet 组词中用的安静模式：值没变就**什么都不做**（不制造 ±1 抖动）。
   *   组词期间每多一次 setData 都可能打断输入法候选，而那时平台自己维护的光标
   *   本来就是对的，没必要为"制造变化"付这个代价。
   */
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
        // 期间用户若已经输入过（别的调用改过 shotRef），就不要抢回控制权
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
    // 只给了光标没给文本：目前**只有 blur / input 会走到这里**。
    // ⚠️ 2026-12-03 实测更正：微信 WebView 的 textarea `bindfocus` 事件 detail 只有
    //    `{value, height}`，**没有 cursor** —— 所以「手指点选换位置」这件事拿不到任何
    //    光标信号，只能靠上一次 blur 记下的位置兜底（插符号的落点就是这么来的）。
    if (typeof value !== 'string') {
      if (typeof cursor === 'number' && cursor >= 0) live.current = cursor
      return
    }

    const prev = prevValueRef.current
    prevValueRef.current = value

    // 用文本差值算真实编辑点（`detail.cursor` 在中间输入时不可信），
    // 但**只记录、不下发**：输入期间写 cursor 无效，而且它一变化就等于
    // 要求输入框 commit 一次（详情见本文件顶部定性）。
    const diffed = prev === null ? null : diffCursor(prev, value, live.current)
    if (diffed !== null) live.current = diffed
    else if (typeof cursor === 'number' && cursor >= 0) live.current = cursor
  }, [])

  const request = useCallback((pos: number, value?: string) => {
    const p = pos >= 0 ? pos : 0
    live.current = p
    if (typeof value === 'string') prevValueRef.current = value
    applyShot(p)
    // D-225：和 `focusAt` 同一口径 —— 定位过就撤，别让 `cursor` 常驻到下一次点击
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current)
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = null
      if (shotRef.current === p) {
        shotRef.current = -1
        setShot(-1)
      }
    }, CARET_RELEASE_MS)
  }, [applyShot])

  /** 撤掉 `cursor` 属性（-1 = 不下发，原生按自己的规则走） */
  const releaseCursor = useCallback(() => {
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    if (shotRef.current !== -1) {
      shotRef.current = -1
      setShot(-1)
    }
  }, [])

  /**
   * 🔴 **D-225：程序化定位 + 聚焦，同批下发，`CARET_RELEASE_MS` 后撤掉 cursor。**
   *
   * 为什么撤：`cursor` 一旦常驻，用户下一次**点击**框时微信仍按它定位 ⇒
   * 「点哪儿都落到上次的位置」。撤掉之后，点击立刻回归原生（原生点击本来就准）。
   *
   * ⚠️ `applyShot` 传 `quiet`：插入场景位置每次都变，不需要那个 ±1 的抖动
   *   （抖动是给「输入期间 cursor 值没变」用的，这里只会多一次 setData）。
   */
  const focusAt = useCallback((pos: number, value?: string, opts?: { blurEdge?: boolean }) => {
    const p = Math.max(0, Math.round(pos))
    live.current = p
    if (typeof value === 'string') prevValueRef.current = value
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    const len = typeof value === 'string' ? value.length : undefined

    /** 用过即撤：CARET_RELEASE_MS 后撤掉 cursor（D-225），保证下一次点击回归原生定位 */
    const armRelease = () => {
      releaseTimerRef.current = setTimeout(() => {
        releaseTimerRef.current = null
        if (shotRef.current === p) {
          shotRef.current = -1
          setShot(-1)
        }
      }, CARET_RELEASE_MS)
    }

    /**
     * 🔴 D-339 / D-342：仅 iOS + 微调（opts.blurEdge）时，走 focus:false 强制失焦边沿。
     *
     * 为什么只有这一支改：iOS 上点 ← → 时原生 textarea 不失焦，旧实现「移除 focus 键
     * 20ms 后置 true」不产生 iOS 认可的真实 focus 边沿，且微调不改 value，于是 D-225
     * 的两条跳光标条件（聚焦边沿 / value 变化）都不成立 ⇒ 光标纹丝不动（iOS A3）。
     * 这里显式下发一次 focus:false（强制失焦、收键盘）→ IOS_BLUR_EDGE_MS 后撤掉并同批
     * 下发 cursor=p + focus:true，让 iOS 在真实聚焦那一刻读到目标位置。
     *
     * D-342：不再要求 `focusedRef.current`（用户手指点输入框聚焦时 caret 状态还是 false，
     * 旧条件会让第一次点击走无效老路）；iOS 上微调一律走边沿，失焦态也能顺带唤起键盘。
     *
     * ⚠️ 试探性质：真机若证实仍不动或连点体验不可接受，删掉本分支即可整体回退；
     *    ⛔ 安卓（isIOS=false）、插入符号（无 opts.blurEdge）均走原逻辑，逐字节不变。
     */
    if (opts?.blurEdge && isIOS()) {
      clearBlurEdge()
      releaseCursor()
      blurEdgeRef.current = true
      setBlurEdge(true)
      setFocused(false)
      focusedRef.current = false
      // D-343：必须先于 edgeTimer 设定保护窗（clearBlurEdge 会清零它），盖住整个边沿 + 回焦余波
      edgeProtectUntilRef.current = Date.now() + IOS_BLUR_EDGE_MS + IOS_BLUR_EDGE_GRACE_MS
      edgeTimerRef.current = setTimeout(() => {
        edgeTimerRef.current = null
        blurEdgeRef.current = false
        setBlurEdge(false)
        applyShot(p, len, true)
        setFocused(true)
        focusedRef.current = true
        armRelease()
      }, IOS_BLUR_EDGE_MS)
      return
    }

    // 其余路径（安卓、插入、OCR 回填、iOS 未聚焦态）：与 D-225 完全一致
    clearBlurEdge()
    applyShot(p, len, true)
    /**
     * 已经聚焦时⛔ 不能只写 `setFocused(true)` —— 值没变 React 不重渲染，
     * 微信也收不到新的 `focus` 属性，于是「插了字、光标不出现」。
     * 这种情况先让属性落下去（移除 `focus`，**不是**下发 `focus:false`，所以不会收键盘），
     * 20ms 后再置 `true` 制造一次真实边沿。20ms 远小于 D-224 记的 90ms，
     * 且 `value + cursor` 已在第一批落地，聚焦时读到的就是插入点。
     */
    if (focusedRef.current) {
      setFocused(false)
      focusedRef.current = false
      setTimeout(() => {
        setFocused(true)
        focusedRef.current = true
      }, 20)
    } else {
      setFocused(true)
      focusedRef.current = true
    }
    armRelease()
  }, [applyShot, clearBlurEdge, releaseCursor])

  useEffect(() => () => {
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current)
    if (edgeTimerRef.current) clearTimeout(edgeTimerRef.current)
  }, [])

  const refocus = useCallback(() => {
    clearBlurEdge()
    setFocused(false)
    focusedRef.current = false
    /**
     * 90ms 才做 true 的边沿（原为 60ms）。
     *
     * 顺序必须是「value + cursor 的 setData 落地 → 再聚焦」：`cursor` 是"focus 时的光标位置"，
     * 聚焦时微信按它定位；若 value 的 setData 晚于这次聚焦到达，光标又会被甩到末尾，
     * 而此后再没有 cursor 变化去纠正它。
     *
     * 2026-12-03（D-210）加到 90ms：iOS 上这条竞态是「插符号后偶尔跳到结尾」的直接来源 ——
     * 插一整段长文本时 setData 更大、落地更慢，60ms 不够。安卓上只是晚 30ms 收键盘，
     * 用户无感（键盘动画本来就是 250ms 量级）。
     */
    setTimeout(() => {
      setFocused(true)
      focusedRef.current = true
    }, 90)
  }, [clearBlurEdge])

  const blur = useCallback((cursor?: number) => {
    /**
     * 🔴 D-343：iOS 微调边沿期间（及回焦余波内）的 blur 是「点 ← 按钮导致原生失焦」或我们自己的
     * `focus:false` 的回传。此前这里照常 `clearBlurEdge()`，把负责回焦的定时器当场取消 ——
     * 真机因此表现成「点一次只收键盘不动光标；再点一次（已失焦、不再发 blur）键盘才回、光标才动一格」，
     * D-339 与 D-342 两轮只改门槛/时长都没碰到这条。
     *
     * 保护期内：① 不清边沿定时器、② 不撤 `shot`、③ 不改 `focused`、④ 不用 blur 携带的
     * 旧 cursor 覆盖已算好的 `live.current`（保证连点 ← 时目标位逐格累加，不被拉回原地）。
     * 非边沿期（正常打字后失焦）逐字节走原逻辑。
     */
    if (Date.now() < edgeProtectUntilRef.current) return
    clearBlurEdge()
    setFocused(false)
    focusedRef.current = false
    if (typeof cursor === 'number' && cursor >= 0) live.current = cursor
    /**
     * 🔴 **D-225：失焦⛔ 不许把光标写进 `cursor`。**
     *
     * 老实现（`decideBlurCursor`）在这里写一次，理由是「重新聚焦才落在用户离开处」。
     * 但 `cursor` 的官方语义是「**focus 时的光标位置**」—— 它不区分「程序化聚焦」
     * 和「用户手指点击」。于是那次写入会一直生效：**用户点框的任何位置，光标都回到
     * 那个旧值**（思傅 2026-12-06「点击文本框时默认光标还是在开始位置」）。
     * 现在只记录（供插符号取位置），属性本身撤掉 ⇒ 点击走原生。
     */
    releaseCursor()
  }, [clearBlurEdge, releaseCursor])

  const position = useCallback((len: number) => {
    const p = live.current
    if (p < 0) return len
    return Math.min(p, len)
  }, [])

  return { cursor: shot, focus: focused, blurEdge, track, request, focusAt, releaseCursor, refocus, blur, position }
}
