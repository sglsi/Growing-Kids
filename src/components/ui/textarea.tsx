import * as React from "react"
import Taro from "@tarojs/taro"
import { Textarea as TaroTextarea, View } from "@tarojs/components"
import { flushSync } from "@tarojs/react"

import { cn } from "@/lib/utils"
import { applyHeightFloor } from "@/lib/textarea-floor"
import { getSafeAreaInsets } from "@/lib/safe-area"

/**
 * 多行输入框（Taro 版 shadcn Textarea）—— **全仓唯一的一份**。
 *
 * ## 🔴 D-226：两端同一条路径，没有任何 iOS 特判
 *
 * 思傅 2026-12-06 的原话：「能不能**直接统一用安卓系统下当前比较成熟的文本框输入、编辑功能**，
 * 不要针对 iOS 系统不停反复修改，但也修复不成功」。
 *
 * 这条要求是对的，而且有硬证据支撑：安卓侧这套代码从来不需要补丁（用户反复确认
 * 「安卓都没问题」）；iOS 侧从 D-211（iOS 18 光标回开头）开始，一路加了
 * 「接管光标 → 撤销接管 → 点击比例滚屏 → 限高 + 框内滚动 → 键盘高反推框高」，
 * 每一层都是为了让 iOS 看起来像安卓，结果是**层与层互相打架**（2026-12-06 截图里的
 * 「框被压成一行 + 一大片莫名空白」就是最后一层 `capH` 与键盘高估值的乘积）。
 *
 * ⇒ 本文件**不再出现任何 `platform` 判断**，iOS 跑的就是安卓那条路：
 *
 * | 事项 | 归谁 |
 * |---|---|
 * | 点哪里 ⇒ 光标在哪 | **微信原生**（本组件不下发 `cursor` 做定位，也不写 `selection-*`） |
 * | 键盘弹起后页面怎么让位 | **页面**：只由 `revealBox.reveal()` 改 `scrollTop`；此时关闭原生页面推送 |
 * | 文本框多高 | **内容**（`autoHeight`）+ 编辑期高度地板，⛔ 不设上限 |
 * | 插入数学符号后的落点 | `useCaret().focusAt()`（`value + cursor + focus` 同批一次） |
 *
 * ⛔ 不许再引入「只在 iOS 生效」的分支。若将来 iOS 又出问题，先证明安卓在**同一份代码**下
 * 不复现，再谈是不是要改；⛔ 不要再往这里加一层 iOS 专属补丁。
 *
 * ## 这个壳负责的三件事（别的都不该它管）
 *
 * 🔴 **D-209：⛔ 不要给这个组件传 `style.height`。** 固定高度在小程序里没有正确解，
 * 三条路都实测过：内层照抄壳的 `height`（壳是 `border-box` 且带 `px-3 py-2` + 1px 边框 ⇒
 * 内层画到壳底下方，多出的**半行字**露在框外，原生组件不裁剪 —— 思傅 2026-12-03 报的
 * 「最后一行半行浮在框外」）；内层 `height:'100%'`（微信不按父级内容盒解析百分比，塌成 16px）；
 * 内层 `flex:1 1 auto`（宿主高度由它自己决定，撑不开）。⇒ 想「一开始别太矮」就写
 * `autoHeight` + `style={{minHeight: 160}}`，框随内容长高，不存在文字溢出。门禁 M159 会扫。
 *
 * 1. **把微信 textarea 的默认值调成用户熟悉的手感**：
 *    - `cursorSpacing`：原生默认 0 ⇒ 光标紧贴键盘顶沿，编辑屏幕下半部分时看不见自己打什么。
 *      默认值里加了 iOS 底部安全区（home indicator 约 34px），安卓安全区为 0 ⇒ 逐像素不变。
 *    - `showConfirmBar`：键盘上方那条「完成」，收键盘靠它。
 *    - `maxlength={-1}`：微信默认 **140**，不显式解除会静默截断长文本。
 *    - `disableDefaultPadding`：壳已经给了 `px-3 py-2`，再叠原生 padding 会让选区手柄偏一截。
 *
 * 2. **受控 value 的正确姿势**（打不进字 / 光标跳末尾的全部历史都在这一条里）：
 *    - `value` **永远要下发**，且**必须等于用户眼前的文本**。省掉这个键等于下发 `null`
 *      （清空）；下发的值与原生不一致则触发微信重新写文本 ⇒ 光标甩到末尾。
 *    - `onInput` 里**当场 `flushSync()`**：Taro 处理完事件会 `restoreStateIfNeeded`，
 *      拿 fiber 上的 `props.value` 与本事件文本比对，不等就改回去。React 18 的事件 setState
 *      是批处理的，不强制刷出就会「改回上一拍的文本」⇒ 英文逐字输入必现丢字 + 甩光标。
 *    - `detail` 里**没有 value** 的 input 一律丢掉：那是微信应用 value 之后的回声，
 *      照常上抛就是 `setContent('')` ⇒ 清空刚打的字。
 *    - `focus` 只下发 `true`；`false` 在微信里是**强制失焦**（直接收键盘）。
 *
 * 3. **编辑期高度地板**（D-207）：聚焦那一刻把内容高度锁成 `min-height`，删行时页面不跳。
 *    地板**只压包裹层**（无 padding/border 的 `View`），⛔ 绝不写原生节点 ——
 *    聚焦之后给原生 textarea 任何一次 setData，都会让平台重新布局并重置选区（D-210）。
 *
 * ## 键盘避让：只暴露一个入口
 *
 * 传了 `revealBox` ⇒ 聚焦时由本组件调一次 `reveal(measureSelector)`（量的是**框自己**，
 * 不是整块区域）；不传 ⇒ 页面自己在 `onFocus` 里调。⛔ 页面与本组件不许同时调，会滚两下。
 *
 * ⚠️ 不要给外壳加触摸处理：触摸里制造渲染会打断长按选词（"选不中/一选就没了"）。
 *    本组件只有 `lockMin` 一个 state，打字链路里一次 setState 都没有。
 */

/**
 * 页面交给 `Textarea` 的键盘避让入口。
 *
 * ⚠️ D-226 之前的 `visibleHeight`（拿可见区反推框高）已随「限高」一起删除：
 * 框不再设高度上限，可见区不足以塞下时就靠 `reveal` 滚动，不靠压扁框。
 */
export interface TextareaRevealBox {
  /**
   * 包裹容器选择器 —— ⚠️ **只作语义标识**，组件内部不拿它测量。
   *
   * 历史（D-222）：以前 `reveal(selector)` 就量这个区块，而区块里还有标题、符号栏、
   * 提示语、卡片 padding（实测多出 130~180px），于是「框高 ≤ 可见区」被误判成「长框」
   * ⇒ 一像素不滚 ⇒ 框被键盘盖住。现在量的是 `Textarea` 自己的包裹层（`measureSelector`）。
   */
  selector: string
  /**
   * D-350：紧邻输入框上方、必须一并保住可见的符号栏选择器（如 `#question-sym-bar`）。
   * `reveal` 首次滚框进键盘上方时同时量它的 `bottom`，限制位移上限，保证符号栏底边
   * 不被顶出屏幕可视上沿（纯计算函数 `computeRevealScroll` 不改，只在这里夹取结果）。
   */
  keepSelector?: string
  /** 页面把 `useKeyboardAvoid().reveal` 原样传进来即可 */
  reveal: (selector: string, opts?: { caretRatio?: number; keyboardHeight?: number; keepSelector?: string }) => void
  /**
   * 🔴 **D-221：把 `bindfocus` 带回来的键盘高度写回 hook 的状态**
   * （`useKeyboardAvoid().reportKeyboardHeight`，页面原样透传即可）。
   *
   * 为什么必须回写：hook 的 `bottomPadding = basePadding + keyboardHeight` 用的是**状态**。
   * 只把键盘高度塞进 `reveal` 的局部参数，`scroll-view` 的内容高度就不够，
   * `scrollTop` 会被钳制 ⇒ 算出该滚多少也滚不动 ⇒ 键盘照样盖住输入框。
   * 不传也不崩（老调用方兼容），只是回到 D-220 的行为。
   */
  reportKeyboardHeight?: (height: number) => void
}

export interface TextareaProps
  extends React.ComponentPropsWithoutRef<typeof TaroTextarea> {
  className?: string
  autoFocus?: boolean
  /**
   * 🔴 D-339：iOS 光标微调的受控 focus:false 边沿开关（由页面层 useCaret 按平台算出）。
   * 组件自身⛔ 不做平台判断；非 iOS / 插入 / 打字链路恒为 false。
   */
  blurEdge?: boolean
  /**
   * D-344：iOS 光标微调回焦同批下发的 selectionStart/End 值（由 useCaret 给出，-1/缺省 = 不下发）。
   * 组件⛔ 不自行计算选区、不读平台；非微调链路恒缺省（原生模板按 -1 处理），D-218 护栏不变。
   */
  nudgeSel?: number
  /**
   * D-350：插符号回焦窗口标记（由 `useCaret.quietFocus` 下发）。
   * 为 true 期间发生的原生 `focus` 是「插符号回焦」而非「键盘新弹起」，组件跳过 `reveal` 滚动，
   * 避免键盘没收、留白没变时程序又推一次 `scrollTop` 让框和符号栏上下跳。组件不读平台。
   */
  quietFocus?: boolean
  /**
   * 点这个框时把框滚进键盘上方（量的是框自己）。
   *
   * 不传 ⇒ 行为与改动前**完全一致**（页面自己在 `onFocus` 里调 `kb.reveal`）。
   * 传了 ⇒ 由本组件统一调，⛔ 页面就不要再自己调一次，否则会滚两下。
   */
  revealBox?: TextareaRevealBox
}

/**
 * 解除「锁高」的历史常量已随 D-226 删除（框不再有高度上限）。
 * 这里保留一行说明，避免下一个人再去找 `capH` / `capped` / `maxHeight`。
 */

/**
 * D-350：失焦后清零底部键盘留白的延迟确认窗口。
 * 旧实现 `handleBlur` 立刻 `reportKeyboardHeight(0)`，底部留白从「一整屏」瞬间塌到基准值，
 * `maxScroll` 收缩把 `scrollTop` 钳回去 ⇒ 文本框与符号栏整体被拽动；稍候重聚焦又涨回来再跳一次。
 * 现在延迟确认：窗口内重新聚焦则不清零（真实键盘收起仍由 `onKeyboardHeightChange(0)` 即时处理），
 * 超时仍未聚焦才清零，保证底部不永久残留空白。两端同一路径，无平台判断。
 */
export const KB_BLUR_CLEAR_DELAY_MS = 350

const INNER_CLASS =
  "w-full self-stretch bg-transparent text-base text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm selection:bg-selection selection:text-selection-foreground"

const SHELL_CLASS =
  "flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 ring-offset-background focus-within:border-ring focus-within:ring-4 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background"

const Textarea = React.forwardRef<
  React.ElementRef<typeof TaroTextarea>,
  TextareaProps
>((props, ref) => {
  const {
    className,
    autoFocus,
    focus,
    blurEdge,
    nudgeSel,
    quietFocus,
    cursor,
    style,
    value,
    onInput,
    onFocus,
    onBlur,
    onLineChange,
    revealBox,
    // 微信输入习惯的三件套：给默认值，调用方显式传则覆盖
    cursorSpacing = 24 + getSafeAreaInsets().bottom,
    showConfirmBar = true,
    /**
     * 没显式传时：接了 `revealBox` 就关闭微信原生推页，否则保持微信默认。
     *
     * 🔴 D-227：这不是平台分支，而是「滚动只能有一个所有者」。原生 `adjust-position`
     * 会推页面，`reveal` 又会滚 `ScrollView`；两者时序不同，真机上表现为跳动。
     * 调用方显式传值时仍尊重调用方。
     */
    adjustPosition,
    holdKeyboard,
    disableDefaultPadding = true,
    ...rest
  } = props

  /**
   * 用户在原生里打出来的**最新**文本。input 事件到达时立刻写入（同步，一个字都不丢）
   * —— 它就是"下发给原生的值"。
   */
  const latestRef = React.useRef<string | null>(null)
  /** 是否处于聚焦态（不触发渲染，只用来判断该不该听页面的话） */
  const focusRef = React.useRef(false)
  /** D-350：插符号回焦窗口（跳过 reveal，不写 state） */
  const quietFocusRef = React.useRef(false)
  quietFocusRef.current = !!quietFocus
  /** D-350：失焦后延迟确认清零键盘高的定时器（只用 ref，不新增组件 state） */
  const blurKbTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  React.useEffect(() => () => {
    if (blurKbTimerRef.current) clearTimeout(blurKbTimerRef.current)
  }, [])
  /** 最新的 onInput：同步渲染里要用"这一次 render 的那一个"，不能闭包住旧的 */
  const onInputRef = React.useRef<typeof onInput>(onInput)
  onInputRef.current = onInput

  const autoHeight = !!(rest as { autoHeight?: boolean }).autoHeight
  const autoHeightRef = React.useRef(false)
  autoHeightRef.current = autoHeight

  /**
   * 量高度用的锚点：量的是**包裹层**（没有 padding，高度＝内容高度）。
   * 原生 textarea 的 `boundingClientRect` 在部分机型上给的是「原生层坐标」，不能用来定地板。
   */
  const boxIdRef = React.useRef(`gk-ta-box-${Math.random().toString(36).slice(2, 8)}`)
  const measureSelector = `#${boxIdRef.current}`

  /**
   * 地板高度（px）。语义（D-207）：聚焦期**只增不减**，失焦立刻解除。
   * 压在一层没有 padding/border 的包裹层上 ⇒ 高度坐标与 `onLineChange` 完全一致，不用算偏移。
   */
  const [lockMin, setLockMin] = React.useState<number | null>(null)
  /** 原生最近一次上报的内容高度（`onLineChange` 的 `detail.height`） */
  const seenHRef = React.useRef(0)

  const revealBoxRef = React.useRef<TextareaRevealBox | undefined>(revealBox)
  revealBoxRef.current = revealBox

  /** focus 报上来的键盘高度：只用来在 `reveal` 缺省时补一个可信值 */
  const focusKbRef = React.useRef(0)

  const handleInput = React.useCallback(
    (e: { detail?: { value?: string; cursor?: number } } & Record<string, unknown>) => {
      const next = e?.detail?.value
      /** ⚠️ 没有文本的 input 事件是微信应用 value 之后的回声，上抛就等于清空用户的字 */
      if (typeof next !== "string") return
      latestRef.current = next
      // 快照：Taro / 微信会复用事件对象，后续再读 `e.detail.value` 可能已被清空
      const snapshot = {
        detail: {
          value: next,
          cursor: typeof e?.detail?.cursor === "number" ? e.detail.cursor : undefined,
        },
      }
      const emit = () => onInputRef.current?.(snapshot as never)
      emit()
      /**
       * 强制把这次更新刷出：刷完 `props.value` 就等于本次事件的文本，
       * Taro 的恢复逻辑判定"不需要恢复" ⇒ 文本不动、光标不动、不丢字。
       */
      try {
        flushSync()
      } catch {
        // 某些时机（render 期间）不允许同步刷新，退化为普通上抛
      }
    },
    [],
  )

  const handleFocus = React.useCallback(
    (e: unknown) => {
      focusRef.current = true
      if (blurKbTimerRef.current) {
        clearTimeout(blurKbTimerRef.current)
        blurKbTimerRef.current = null
      }
      onFocus?.(e as never)

      /**
       * 🔴 **D-220：`bindfocus` 的 `detail.height` 就是键盘高度**（微信官方口径）。
       * 这是唯一**同步**可用的键盘高度：`onKeyboardHeightChange` 常常晚于聚焦、
       * 甚至整页都不触发。`0` 时不传（传 0 会盖掉 hook 后来拿到的真值）。
       */
      const kbFromFocus = Math.round(Number((e as { detail?: { height?: number } })?.detail?.height) || 0)
      if (kbFromFocus > 0) {
        focusKbRef.current = kbFromFocus
        /** D-221：写回 hook 的状态，否则 `bottomPadding` 永远缺键盘高 ⇒ 滚不动 */
        revealBoxRef.current?.reportKeyboardHeight?.(kbFromFocus)
      }

      /**
       * 键盘避让：**只滚一次**，且只走 `reveal` 这一条。
       * 量的是框自己（`measureSelector`）⇒「框整块塞得进可见区就顶到键盘上方」
       * 与「框比可见区还高就一 px 不滚」两种判定用的是同一份坐标。
       */
      const rb = revealBoxRef.current
      if (rb && !quietFocusRef.current) {
        rb.reveal(measureSelector, {
          ...(focusKbRef.current > 0 ? { keyboardHeight: focusKbRef.current } : null),
          ...(rb.keepSelector ? { keepSelector: rb.keepSelector } : null),
        })
      }

      if (!autoHeightRef.current) return
      /** 地板初值：优先用 `onLineChange` 已上报的内容高度 —— 同步、零查询、必然可用 */
      if (seenHRef.current > 0) setLockMin(seenHRef.current)
      setTimeout(() => {
        try {
          Taro.createSelectorQuery()
            .select(`#${boxIdRef.current}`)
            .boundingClientRect((r) => {
              const h = Math.round((r as { height?: number } | null)?.height || 0)
              if (h > 0) setLockMin((prev) => (prev == null || h > prev ? h : prev))
            })
            .exec()
        } catch {
          /* 量高度失败：靠 lineChange 那条路，仍未拿到就等同改动前 */
        }
      }, 0)
    },
    [onFocus],
  )

  /**
   * `autoHeight` 的行数变化回调 —— 「编辑期高度地板」的主来源。
   *
   * 原生上报的 `detail.height` 就是**当前内容高度**，正好是 autoHeight 框的真实高度，
   * 不需要额外查询（查询原生 textarea 在部分环境拿不到，不能只靠它）。
   * 未聚焦时只记录不锁：那时高度本来就该跟着内容走（切题、回填、清空）。
   *
   * ⚠️ 两个仍要记住的事实：`detail` 里只有 `height` / `heightRpx` / `lineCount`，
   *    **没有 `lineHeight`**；`autoHeight` + `minHeight` 时 `height` 报的是 minHeight
   *    （4 行内容 + minHeight 128 ⇒ 反算 32px 的假行高，真实约 22.4px）。
   *    ⛔ 别拿它反算行高或光标位置（D-216/217 已证伪，D-218 整段删除）。
   */
  const handleLineChange = React.useCallback(
    (e: { detail?: { height?: number; lineCount?: number } } & Record<string, unknown>) => {
      const h = Math.round(Number(e?.detail?.height) || 0)
      if (h > 0) {
        /**
         * 🔴 D-360：聚焦期**不再在换行/回车时增长 `lockMin`**。
         * 地板只在聚焦那一刻锁一次（删行时框不缩、下面内容不往上跳），
         * `autoHeight` 本来就会让框随内容长高，无需再 setState。
         * 之前在 `onLineChange` 里 `setLockMin` ⇒ 每次回车/自动折行都触发组件重渲染 + Taro setData 改
         * 包裹层样式，安卓真机上聚焦中的原生 textarea 因此重新布局/跳动（本文件顶部「打字链路里一次
         * setState 都没有」也被这条悄悄破坏了）。
         */
        seenHRef.current = h
      }
      onLineChange?.(e as never)
    },
    [onLineChange],
  )

  const handleBlur = React.useCallback(
    (e: unknown) => {
      focusRef.current = false
      /**
       * D-221 + D-350：键盘收起后底部键盘留白最终要归零，否则底部永久多一屏空白；
       * 但**不能在 blur 这一拍立刻归零**（点符号按钮也会短暂 blur，留白瞬间塌掉会把页面拽跳）。
       * 改为延迟确认：若窗口内重新聚焦（`focusRef` 复 true）则取消；真收键盘时
       * `onKeyboardHeightChange(0)` 本就会即时归零状态，这里只作它缺失时的兜底。
       */
      if (blurKbTimerRef.current) clearTimeout(blurKbTimerRef.current)
      blurKbTimerRef.current = setTimeout(() => {
        blurKbTimerRef.current = null
        if (!focusRef.current) {
          revealBoxRef.current?.reportKeyboardHeight?.(0)
          focusKbRef.current = 0
        }
      }, KB_BLUR_CLEAR_DELAY_MS)
      setLockMin(null)
      seenHRef.current = 0
      onBlur?.(e as never)
    },
    [onBlur],
  )

  /**
   * ⚠️ 只在真正要定位时才把 cursor 传下去：`-1` 在微信里的语义是"置于末尾"，
   *    不是"不指定"。写 -1 等于主动把光标甩到结尾。
   */
  const cursorProp = typeof cursor === "number" && cursor >= 0 ? cursor : null

  /**
   * 该不该听页面给的 `value`？
   *
   * - 用户正在这个框里打字（聚焦中）且**没有新的定位请求** ⇒ 页面给的只可能是
   *   一拍前的 state，一律不听；只有原生才是真相。
   * - 失焦时（页面加载/切换题目），或调用方**刚刚**带着 `cursor` 要求定位
   *   （插数学符号 / OCR 回填 / 清空）⇒ 以页面为准。
   */
  const lastCursorRef = React.useRef<number | null>(null)
  const cursorChanged = cursorProp !== null && cursorProp !== lastCursorRef.current
  lastCursorRef.current = cursorProp
  const trustPage = !focusRef.current || cursorChanged
  if (typeof value === "string" && (latestRef.current === null || trustPage)) {
    latestRef.current = value
  }
  /** 下发给原生的文本。⚠️ 这个键**永远不能省**（省掉等于下发 `value: null`） */
  const displayValue = latestRef.current ?? value
  /**
   * ⚠️ `focus` 平时只下发 `true`：`false` 在微信里是"**强制失焦**"（会收键盘），
   *    用户正在打字时下发一次，表现就是"一打字就退出输入"。
   *
   * 🔴 D-339 定向豁免（仅 iOS 光标微调的受控边沿试探，思傅 2026-12-27 拍板）：
   *    `blurEdge` 由页面层 `useCaret` 按平台算出后下发，本组件⛔ 不做任何平台判断，
   *    只听这个受控布尔。为 true 时下发一次 `focus:false` 强制失焦，边沿窗口（IOS_BLUR_EDGE_MS）后 useCaret
   *    撤掉它与 `cursor + focus:true` 同批重聚焦，让 iOS 在真实聚焦边沿读到目标光标位。
   *    安卓 / 插入 / 打字链路 `blurEdge` 恒为 false ⇒ 下发内容逐字节不变。
   */
  const focusProp = !!(autoFocus || focus)

  /**
   * 🔴 D-227：接了项目自己的 reveal，就不能再让微信推页面。
   * 条件只取决于「谁负责滚动」，⛔ 不读平台、不恢复 iOS 特判。
   */
  const adjustPositionProp =
    typeof adjustPosition === "boolean" ? adjustPosition : revealBox ? false : undefined

  /**
   * 内层原生 textarea 的尺寸。
   * 只把 style 给外层还不够 —— 微信 textarea 是原生组件，自己不留高度就会用默认值
   * （约 150px）把外层撑开。所以按同一份数值写两遍（外层决定占位、内层决定绘制区）。
   * 例外：`autoHeight` 时 height 由内容决定，只保底 minHeight。
   *
   * 🔴 这里**只依赖调用方的 style**，不掺 `lockMin`（D-210）：地板由包裹层承担，
   *    依赖数组刻意不含 `lockMin` —— 少了它，聚焦/删行都不会让内层重新出属性。
   */
  const innerStyle = React.useMemo<React.CSSProperties>(() => {
    const css = (style || {}) as React.CSSProperties
    const baseMin = typeof css.minHeight === "number" ? css.minHeight : undefined
    if (autoHeight) return { width: "100%", alignSelf: "stretch", ...(baseMin ? { minHeight: baseMin } : null) }
    return {
      width: "100%",
      alignSelf: "stretch",
      ...(css.height ? { height: css.height } : null),
      ...(baseMin ? { minHeight: baseMin } : null),
    }
  }, [style, autoHeight])

  /**
   * 包裹层的样式：**只有编辑期高度地板**（D-207 的目的：删行时页面不跳）。
   * 压这一层而不是外壳/原生节点：外壳带 padding + border，`onLineChange` 报的内容高度
   * 会比它矮 20px；压原生节点则会让平台重置选区（D-210）。
   */
  const boxStyle = React.useMemo<React.CSSProperties>(
    () => applyHeightFloor({ width: "100%" }, lockMin),
    [lockMin],
  )

  return (
    <View
      /**
       * ⚠️ `style` 必须落在**这层壳**上，不能透传给里面的原生 textarea（思傅 2026-10-29）。
       * 壳是死的 `h-20`（80px），`style` 给原生时多出来的高度会**溢出到壳外面**
       * （原生组件不裁剪）⇒ 压住下方按钮，点按钮命中透明输入区。
       * 同理 `h-20` 改 `min-h-20`：高度该由调用方给（或内容撑开）。
       */
      style={style}
      className={cn(SHELL_CLASS, className)}
    >
      {/** 包裹层：没有任何 padding/border，高度＝原生内容高度 ⇒ 直接当地板的坐标系 */}
      <View id={boxIdRef.current} style={boxStyle}>
        <TaroTextarea
          ref={ref}
          // ⚠️ 默认不限长（思傅 2026-10-26）：微信 textarea 的 maxlength 默认值是 **140**，
          //    不显式给 -1 就会静默截断——答案/解析/题干这类长文本全被砍在第 140 字。
          maxlength={-1}
          cursorSpacing={cursorSpacing}
          showConfirmBar={showConfirmBar}
          {...(typeof adjustPositionProp === "boolean" ? { adjustPosition: adjustPositionProp } : undefined)}
          {...(typeof holdKeyboard === "boolean" ? { holdKeyboard } : undefined)}
          disableDefaultPadding={disableDefaultPadding}
          /**
           * ⚠️ `value` 必须**一直出现**（非受控调用方则整键不出现）。
           * 省掉这个键 = Taro 下发 `value: null` = 清空用户刚打的字。
           */
          {...(typeof displayValue === "string" ? { value: displayValue } : undefined)}
          /**
           * `cursor` 只走**页面**这一条通道（插数学符号 / OCR 回填 / 清空后定位）。
           * ⛔ 不许下发 `selection-start/end`，也⛔ 不许造 `focus: false` 边沿。
           */
          {...(cursorProp !== null ? { cursor: cursorProp } : undefined)}
          {...(typeof nudgeSel === "number" && nudgeSel >= 0 ? { selectionStart: nudgeSel, selectionEnd: nudgeSel } : undefined)}
          {...(blurEdge ? { focus: false } : (focusProp ? { focus: true } : undefined))}
          onInput={handleInput as never}
          onFocus={handleFocus as never}
          onBlur={handleBlur as never}
          onLineChange={handleLineChange as never}
          className={INNER_CLASS}
          placeholderClass="text-muted-foreground"
          style={innerStyle}
          {...rest}
        />
      </View>
    </View>
  )
})

Textarea.displayName = "Textarea"

export { Textarea }
