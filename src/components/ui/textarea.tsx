import * as React from "react"
import Taro from "@tarojs/taro"
import { Textarea as TaroTextarea, View } from "@tarojs/components"
import { flushSync } from "@tarojs/react"

import { cn } from "@/lib/utils"
import { applyHeightFloor } from "@/lib/textarea-floor"
import { getSafeAreaInsets } from "@/lib/safe-area"
import { caretIndexFromPoint, caretRowRatio } from "@/lib/textarea-hit-point"

/**
 * 多行输入框（Taro 版 shadcn Textarea）
 *
 * 这一层除了样式壳，还负责把「微信原生 textarea 的默认值」调成用户熟悉的手感：
 *  - `cursorSpacing`：光标与键盘的间距。原生默认 0 = 光标紧贴键盘顶沿，
 *    编辑屏幕下半部分的几行时几乎看不见自己在打什么。微信自己的输入框都留了空隙。
 *  - `showConfirmBar`：键盘上方那条带「完成」的横栏。原生默认是 true，但被某些
 *    上层覆盖后容易丢，这里显式声明 —— 收键盘靠它，比点空白更符合手机习惯。
 *  - `adjustPosition`：键盘弹起时页面自动上推，保证输入框不被挡住。
 *  - `autoHeight`：随内容长高。**固定高度 + 内部滚动**是"选择文字很不方便"的主因：
 *    选区超出可视区时，拖动选择手柄会在原生组件内部滚，手柄和文字对不上。
 *    开启后整框随内容撑开，滚动交给外层页面，长按选择就和微信聊天框一致了。
 *    注意：`autoHeight` 时 `height` 不生效，只能靠 `minHeight` 保底，
 *    所以传了 `style={{minHeight}}` 的调用方要把同一个值也写给内层（见下）。
 *
 * 🔴 **⛔ 不要给这个组件传 `style.height`（D-209，思傅 2026-12-03 报「最后一行有半行浮在框外」）**
 *
 * 固定高度在小程序里是个**无法两全**的用法，三条路都实测过：
 *  - 内层照抄壳的 `height`：壳是 `border-box` 且带 `padding` + `border`
 *    （壳 `p-3` + 1px 边 ⇒ 内容盒比 `height` 小 20px），内层画到壳底下方，
 *    多出的**半行字**露在框外（原生组件不裁剪）——就是思傅报的那个现象；
 *  - 内层 `height:'100%'`：微信 textarea 不按父级内容盒解析百分比，塌成 16px；
 *  - 内层 `flex:1 1 auto` / `align-self:stretch`：也不撑开（宿主高度由它自己决定）。
 *
 * ⇒ 想要「一开始别太矮」就写 `autoHeight` + `style={{minHeight: 160}}`：
 *   框随内容长高，**不存在文字超出框**这种情况。调用点一律不给 `height`（门禁 M159 会扫）。
 *
 * 🔴 **聚焦之后，一个字节都不许再写给原生节点（D-210，思傅 2026-12-03 报 iOS 光标乱跑）**
 *
 * iOS 上点文本框任意位置，光标都落在**文本框顶部**；插数学符号后**偶尔跳到结尾**。
 * 两条都源于「原生控件在聚焦后又被改了一次」：
 *  - `handleFocus` 必然 `setLockMin(...)`（编辑期高度地板）⇒ 重渲染 ⇒ 老实现把新的
 *    `minHeight` 写进 `innerStyle` ⇒ **setData 到原生 textarea**；
 *  - iOS 的 textarea 是原生 UITextView，重新布局时选区会被平台重置（开头 / 末尾），
 *    **用户点的那一行随之丢失**；安卓侧被 Taro 的补丁与时序盖住，所以只在 iOS 稳定复现。
 *
 * ⇒ 高度地板**只压包裹层**（包住原生 textarea 的那层无 padding/border 的 `View`，
 *   见 `@/lib/textarea-floor`），原生节点的 `value` / `style` / `cursor` 在聚焦期间一律不动。
 *   ⛔ 别再把 `lockMin` 塞回 `innerStyle` —— 页面确实不跳了，但 iOS 的光标就没了。
 *
 * 顺带：`cursorSpacing` 默认值里加了**底部安全区**。iOS 的 home indicator 区会把
 * 原生「光标与键盘的距离」算少 34px，表现为键盘压住输入框下半截；安卓安全区为 0，
 * 取值与改动前**逐像素一致**（`getSafeAreaInsets()` 的行为见 `@/lib/safe-area`）。
 *
 * ⚠️ 不要给外壳加 `onTouchStart` 之类的触摸处理：
 *    每次触摸都触发一次渲染会让小程序 setData，长按选择文字时正好打断系统选区菜单，
 *    表现就是"选不中/一选就没了"。聚焦态一律用 CSS 的 `focus-within` 维护。
 *    🔴 唯一的例外是 D-213 的坐标采集：那个 handler **只写 ref、不 setState**（见下），
 *    不制造任何 commit；除它之外**本组件内部只有摆位用的两个 state**
 *    （`iosSel` / `iosFocus`），且只在「点一下」那一拍改，打字链路里一次 setState 都没有。
 */

/**
 * ## 光标 / 吃字问题的最终定性（2026-10-31 第十一轮，在微信开发者工具里实测得出）
 *
 * 前九轮都在回答"输入框该下发什么 value"，第十轮又发明了"回声吸收"和"渲染阻断"，
 * 全都没治住，因为**前提判断错了**。这一轮不再推理，直接用 Chromium 调试协议
 * 接进微信开发者工具的模拟器（`server/scripts/ide-caret-test.mjs`）做真实输入实验：
 *
 * 实验 1（`ide-samevalue.mjs`）：把 textarea.value 重新赋成**同样的字符串** ——
 *   光标**纹丝不动**；赋成**不同的字符串** —— 光标**立刻跳到末尾**。
 * 实验 2（`ide-stack.mjs`）：抓 `value` 被改写的调用栈，确认改写来自
 *   Taro 的 commit → 微信 `defaultValueChange` → `updateValue`。
 *
 * ⇒ 结论不是"setData 带 value 就跳"，而是**"下发的值和原生当前文本不一致才跳"**。
 *   于是解法变得极简：**让下发的 value 永远等于用户眼前的文本**。
 *   页面在 onInput 里 setState（实时同步），组件把 `props.value` 原样下发 ——
 *   每次 commit 下发的都是刚刚那个文本，与原生相同 ⇒ 不重建、不跳光标、不丢字。
 *
 * ⇒ 反过来，"不让 value 变化"（第 7/8/10 版）才是最危险的做法：属性一旦停在旧值，
 *   任何一次 commit 都会把用户刚打的字**覆盖回旧值** —— 那就是"打不进字"。
 *
 * ## 第十三轮：真正的病根在「Taro 恢复受控值的时机」（2026-11-02 晚，模拟器稳定复现）
 *
 * 思傅反馈：中文已经好了，**英文逐字符输入时光标依旧跳到末尾**。用调试协议在模拟器里
 * 能稳定重现 —— 16 个字母、15ms 间隔，最后一数只剩 13 个字符，光标在末尾。
 *
 * 读 `@tarojs/react` 源码就能看见完整链条：
 *   1. 事件结束 → `finishEventHandler()` → **`TaroReconciler.flushSync()`** →
 *      `restoreStateIfNeeded()`（第 757~767 行）；
 *   2. 恢复时走 `updateWrapper` → `setNodeValue(node, event.detail.value, props.value)`，
 *      判据是 `if (value != null && oldValue !== toString(value)) node.value = value`
 *      —— 也就是「**事件里的文本 ≠ fiber 上的 props.value 就把原生文本改回去**」；
 *   3. 而 React 18 对事件回调里的 setState 是**批处理**的，页面那次 `setContent(...)`
 *      在 `flushSync()` 真正刷出来之前，`props.value` 还停在**上一拍**。
 *      ⇒ `oldValue !== props.value` 成立 ⇒ 把刚打的字改回上一拍的文本 ⇒ 光标甩末尾。
 *
 * 中文为什么侥幸没事：一次上屏只发一次 input，两拍之间隔得远，props.value 早就跟上了。
 * 英文逐字符输入时每拍都可能撞上，所以必然复现（也是"连删"必现的同一个原因）。
 *
 * ⇒ 治法：**在 input 事件里当场把这次更新同步刷出去**（`flushSync()`）。
 *   刷完 `props.value` 就等于本次事件的文本，与 `oldValue` 相同 ⇒ 不恢复 ⇒
 *   文本不动、光标不动、不丢字。这不是"让值更准"，而是**让恢复逻辑判定为"不需要恢复"**。
 *
 * ## 第十四轮：`flushSync` 只解决了一半，另一半在 setData 的时序（2026-11-02 晚）
 *
 * 思傅复测："中文好了，英文故障依旧"。模拟器里重新跑 16 字连打，**又只剩 11 个**。
 * 用调试协议把「谁改了原生 value」的调用栈抓出来（`scripts/tmp-write-stack.mjs`），
 * 再在 `setNodeValue` 里打点，才看清完整链条：
 *
 *   1. `flushSync()` **是生效的** —— 打点显示每次 input 回调结束时
 *      `props.value` 已经从 `a` 变成 `ab`（所以第十三轮的方向是对的）；
 *   2. 真正把字冲掉的是**视图层晚到的 setData**：逻辑层每次提交都会把 `value`
 *      塞进 payload，视图层（`WAWebview` 的 `defaultValueChange` → `updateValue`）
 *      应用有延迟，后到的旧值把用户刚打的字覆盖掉、光标甩末尾；
 *   3. 还有一条**每次 input 都多出来的 setData**：`FormElement.dispatchEvent`
 *      在 INPUT 事件里执行 `this.value = val`，而 `setAttribute` 不做相等判断，
 *      无条件 `enqueueUpdate`。打字越快，这条回声越容易晚一步到。
 *
 * ⇒ 两处补丁（`patches/@tarojs__react@4.1.9.patch`、`patches/@tarojs__runtime@4.1.9.patch`）：
 *   · `getUpdatePayload`：表单元素的 `value` 若与元素当前值相同，就从 payload 里**摘掉**；
 *     ⚠️ 但 payload **不能返回 null** —— `commitUpdate` 会提前返回，元素上的
 *     `__reactProps$` 就不更新，Taro 恢复受控值时读到旧值 ⇒ 把整段文本写成空串
 *     （实测连打 16 字最终长度 0）。返回空数组 `[]` 才是对的。
 *   · `FormElement.dispatchEvent`：INPUT 分支改成 `this.props.value = val`，
 *     只同步内部状态，不再额外发一次 setAttribute（setData）。
 *
 * ⇒ 组件这一侧还要**丢掉没有文本的 input 事件**：视图层应用 `value` 之后微信会
 *   回抛一次 `detail` 里没有 value 的 input，照常上抛就是 `setContent('')` ⇒ 清空。
 *
 * ⚠️ 试过但**被实测否掉**的几条路（别再走一遍）：
 *    · **把 onInput 延迟上抛**（"打字期间不 commit"）：属性值停在旧串 ⇒ 恢复逻辑照样把文本
 *      改回旧串 ⇒ 模拟器里打「甲乙丙」变「甲丙」，连打 16 字只剩 1~2 个。
 *    · **完全不传 value**（想做成非受控）：Taro 的 textarea 直接**打不进字**；
 *      传 `undefined` 等价于下发空串，会把内容清空。
 *    · **运行时改写 `FormElement[Symbol.hasInstance]`**：会连带打断 Babel 的
 *      `_classCallCheck`（它内部就是 `instanceof`），整个小程序白屏。
 *    · **把值从 payload 里 `continue` 掉、不摘除**：payload 变 null ⇒ 见上，清空文本。
 *
 * ## 两条纪律
 * 1. 页面：`onInput` 里照常 `setState`（不要自己再防抖）—— 同步刷新由本组件负责。
 * 2. 组件：`value` / `cursor` / `focus` 只在**有明确含义时**出现 ——
 *    `cursor={-1}` 在微信里是"置于末尾"，`focus={false}` 是"强制失焦"，
 *    写成 `undefined` 也仍会留下键（Taro 的 diff 走 `for (i in newProps)`），
 *    所以一律用**条件展开**。
 */
/**
 * 🔴 **iOS：聚焦时「光标钉到指定位置 + 那一行必须露在键盘上方」（D-213，思傅 2026-12-04）**
 *
 * ## 走到这一步的经过（别重走）
 * 1. **D-211 定性**：iOS 18 + 微信原生 `textarea` 轻点聚焦时光标一律回到文本开头
 *    （官方社区置顶帖；本项目裸组件实测同样中招，微信 8.0.56 仍未修），`cursor` 属性无效。
 * 2. **D-212 实测**发现微信只弄坏了「聚焦时光标**初始**放哪」，没堵死「聚焦后**改**选区」：
 *    - 点原生 textarea 时外层 `View` 的 `onTouchStart` **能拿到坐标**；
 *    - 受控 `focus` + `selection-start/end` **能把光标钉到指定位置**。
 * 3. 但「已聚焦时直接写 `selection-*`」被忽略（P5 实测：点中间光标仍回开头）；
 *    只有走一次**真实的 `focus` false→true 边沿**才会生效（P4 按钮 / P5 灰按钮都验证过）。
 * 4. 思傅复测给的验收线：**光标落在结尾也可以，但结尾那几行必须露在软键盘上方**，
 *    不能被键盘盖住。⇒ 光标位置由我们钉死，滚动就必须按**同一个索引**算，
 *    两者才对得上（盲滚是最坏的选择，见 `lib/scroll-reveal.ts`）。
 *
 * ## 这一版怎么做（只在 iOS 生效，安卓逐像素不变）
 * 1. 外壳 `onTouchStart` 记下点击的**盒内坐标**（点的时候键盘还没起，量到的位置是对的）；
 * 2. 聚焦时把坐标换算成字符索引（`caretIndexFromPoint`）：**换算不出就取文本末尾**；
 * 3. 把索引同时写进 `cursor` 与 `selection-start/end`（两条通道同值，谁生效都一样），
 *    再制造一次 `focus` false → 90ms → true 的边沿让它落地；
 * 4. 用同一个索引算「行底比例」（`caretRowRatio`），交给页面的
 *    `useKeyboardAvoid().reveal(selector, { caretRatio })` —— 那一行会被滚到键盘上方。
 *
 * ⇒ 三个症状一起收口：光标落在你点的那一行（或结尾）、不再被甩到开头、可见区跟着光标走。
 *
 * ## 已知代价（诚实）
 * - 边沿会让键盘**闪一次**（收起再弹出，约 90ms 内完成）；
 * - `autoHeight` 是这套换算的前提（内容整块展开、内部不滚动），
 *   ⛔ 若哪个框改回固定高度 + 内部滚动，坐标与排版坐标立刻对不上；
 * - ⛔ 别把这个逻辑放到安卓：安卓原生光标本来就落在点击处，多一次 setData 只会引入风险。
 */
export interface TextareaRevealBox {
  /**
   * 包裹容器选择器（`useKeyboardAvoid().reveal` 的量点）。
   *
   * ⚠️ 量的是**容器**不是 textarea：原生组件在部分机型上给的是「原生层坐标」，
   * 而容器是 WebView 层坐标（`use-keyboard-avoid.ts` 里写死了这条）。
   */
  selector: string
  /** 页面把 `useKeyboardAvoid().reveal` 原样传进来即可 */
  reveal: (selector: string, opts?: { caretRatio?: number }) => void
}

/** 平台只取一次：`getSystemInfoSync` 每次调用都有开销，而这个值在运行期不会变 */
const PLATFORM = (() => {
  try {
    return String(Taro.getSystemInfoSync?.()?.platform || "")
  } catch {
    return ""
  }
})()
const IS_IOS = PLATFORM === "ios"

/** 边沿的节奏：先落成 false（真实失焦），再回来。与 `useCaret.refocus()` 的 90ms 同源 */
const PLACE_BLUR_MS = 90
/** 边沿期间对外「我在摆位」的时长：这段时间里收到的 focus 事件一律不再摆位（防回环） */
const PLACE_GUARD_MS = 500

export interface TextareaProps
  extends React.ComponentPropsWithoutRef<typeof TaroTextarea> {
  className?: string
  autoFocus?: boolean
  /**
   * 聚焦时把「光标那一行」滚进键盘上方（D-213）。
   *
   * 不传 ⇒ 行为与改动前**完全一致**（页面自己在 `onFocus` 里调 `kb.reveal`）。
   * 传了 ⇒ 由本组件统一调（安卓不带比例，iOS 带「光标行」比例），
   * ⛔ 页面就不要再自己调一次了，否则会滚两下。
   */
  revealBox?: TextareaRevealBox
}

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
    cursor,
    style,
    value,
    onInput,
    onFocus,
    onBlur,
    onLineChange,
    revealBox,
    // 微信输入习惯的三件套：给默认值，调用方显式传则覆盖
    /**
     * 光标与键盘的距离 = 24（观感留白）+ iOS 底部安全区（home indicator 约 34px）。
     * 微信的文档口径是「取 Textarea 距底距离与 cursorSpacing 的较小值」，iOS 上不算安全区
     * 就会少留那一截，表现为键盘压住输入框最下面一两行（思傅 2026-12-03 报）。
     * 安卓/无安全区信息时 inset = 0 ⇒ 仍然是 24，与改动前逐像素一致。
     */
    cursorSpacing = 24 + getSafeAreaInsets().bottom,
    showConfirmBar = true,
    adjustPosition = true,
    // 去掉 iOS 原生内边距：壳已经给了 px-3 py-2，再叠一层原生 padding 会让
    // 文字起点与选区手柄位置对不上（"选字时手柄偏一截"的成因之一）
    disableDefaultPadding = true,
    ...rest
  } = props

  /**
   * 用户在原生里打出来的**最新**文本。
   * input 事件到达时立刻写入（同步，一个字都不丢）—— 它就是"下发给原生的值"。
   */
  const latestRef = React.useRef<string | null>(null)
  /** 是否处于聚焦态（不触发渲染，只用来判断该不该听页面的话） */
  const focusRef = React.useRef(false)
  /** 最新的 onInput：同步渲染里要用"这一次 render 的那一个"，不能闭包住旧的 */
  const onInputRef = React.useRef<typeof onInput>(onInput)
  onInputRef.current = onInput

  /**
   * `autoHeight` 的「编辑期高度地板」（思傅 2026-12-03 报：插入/删除时界面上下跳，
   * 删换行符时最频繁）。
   *
   * ## 病根
   * `autoHeight` 让框高**完全由内容决定**：删掉一个换行，框立刻矮一行，下面整片内容
   * 跟着上移；插入一行又整片下移。删换行正好是「一行高度」的突变，所以它最容易被看见。
   * 而页面别的部分（题目原图、配图、学科、解答区）都在这个框下面，
   * 于是每删一个换行都像有人把页面往上拽了一下。
   *
   * ## 治法（只调「地板」，不动 autoHeight 的语义）
   * 聚焦那一刻量下真实内容高度，把它锁成 `min-height`：
   * - 内容变少（删字、删换行）⇒ 高度**不再缩**，只多出一点留白 ⇒ 页面不动；
   * - 内容变多（插入）⇒ 照常长高（否则新写的行看不见，这个不能省）；
   * - 失焦 ⇒ 立刻解除地板，框收拢回真实内容高度（此时用户已停止编辑，收拢不会碍事）。
   *
   * 为什么不做「固定高度 + 内部滚动」：那会让长按选字时手柄和文字对不上
   * （2026-10-31 已实测过的老问题），而本方案完全不改滚动归属，长按/选字手感不变。
   *
   * ## 🔴 地板只压**包裹层**，绝不写内层原生 textarea（D-210）
   * 老实现把 `minHeight` 也写进 `innerStyle` ⇒ 每次聚焦都会 setData 到原生节点
   * ⇒ iOS 重新布局时把选区重置（光标跑到开头 / 偶尔到结尾，见文件顶部）。
   * 现在地板由 `applyHeightFloor()` 并进**包裹层**（`boxStyle`）的 `style`：外壳高度不变 ⇒
   * 页面照样不跳，而原生节点的属性一个都不动 ⇒ 光标留在用户点的地方。
   * 为什么不压外壳：外壳带 `padding` + `border`，`onLineChange` 报的是内容高度，差 20px
   * ⇒ 删一行仍会缩 20px（实测）。包裹层没有 padding，坐标系天然一致。
   */
  const autoHeightRef = React.useRef(false)
  autoHeightRef.current = !!(rest as { autoHeight?: boolean }).autoHeight
  /**
   * 量高度用的选择器锚点：量的是**包裹层**（`boxStyle` 那层，没有 padding，高度＝内容高度）。
   * 原生 textarea 的 `boundingClientRect` 在部分机型上是「原生层坐标」，不能用来定地板。
   */
  const boxIdRef = React.useRef(`gk-ta-box-${Math.random().toString(36).slice(2, 8)}`)
  /**
   * 地板高度（px）：取「内容高度」的原点，所以必须压在一层**没有 padding/border** 的
   * 包裹层上（见下 `boxStyle`）。老实现压在内层原生 textarea 上，是 iOS 光标乱跑的根源（D-210）。
   *
   * 语义保持不变（D-207）：聚焦期只增不减；失焦立刻解除。
   */
  const [lockMin, setLockMin] = React.useState<number | null>(null)
  /**
   * 最近一次由原生上报的内容高度（`onLineChange` 的 `detail.height`）。
   *
   * 它和 `lockMin` 的分工：这个是「进这个框之前的高度记录」——聚焦那一刻直接拿它当
   * 地板，不依赖任何异步查询；`lockMin` 是聚焦后的实时地板（只增不减）。
   * 失焦时两者一起清零，这样下次聚焦重新按当时的内容高度算，不会把历史高度背到别的题上。
   */
  const seenHRef = React.useRef(0)

  /* ------------------------------------------------------------------ */
  /* iOS 光标摆位 + 让光标行露在键盘上方（D-213，见文件里那段说明）        */
  /* ------------------------------------------------------------------ */

  /**
   * 摆位开关：**只在 iOS、且调用方传了 `revealBox` 时启用**。
   * 安卓原生光标本来就落在点击处，⛔ 不要接管（多一次 setData 只会引入新风险）。
   */
  const placeEnabled = IS_IOS && !!revealBox
  /** 页面把 `kb.reveal` 原样传进来；用 ref 存一份，免得给 handleFocus 加依赖 */
  const revealBoxRef = React.useRef<TextareaRevealBox | undefined>(revealBox)
  revealBoxRef.current = revealBox

  /**
   * 下发给原生 `cursor` / `selection-start` / `selection-end` 的索引（`null` = 不接管）。
   *
   * 为什么两条通道都写：`selection-*` 在 P4 按钮上实测有效，`cursor` 是插符号那条
   * 生产链路一直在用的通道 —— 两者写成**同一个值**，谁生效结果都一样。
   */
  const [iosSel, setIosSel] = React.useState<number | null>(null)
  /**
   * 受控聚焦的三态：`null` = 不指定、`true` = 聚焦、`false` = **强制失焦**。
   *
   * ⚠️ 这个组件平时**从不**下发 `focus:false`（那是"强制收键盘"，打字期间下发会让用户
   *    一打字就退出输入）。这里唯一一次下发 false 是**故意的**：iOS 只认「真实的
   *    focus 边沿」，不制造失焦，`cursor` / `selection-*` 一律被忽略（D-212 实测）。
   */
  const [iosFocus, setIosFocus] = React.useState<boolean | null>(null)
  /** 本次点击在**内容盒内**的坐标（键盘还没起来时量的，之后页面滚动也不影响它） */
  const touchRef = React.useRef<{ x: number; y: number } | null>(null)
  /** 刚点的**视口**坐标：等矩形回来才换算成盒内坐标，没换算成功就不当坐标用 */
  const rawTouchRef = React.useRef<{ x: number; y: number } | null>(null)
  /** 内容盒的视口矩形 + 关键字体度量（`caretIndexFromPoint` 的输入） */
  const rectRef = React.useRef<{ top: number; left: number; width: number } | null>(null)
  const cssRef = React.useRef<{ fontSize: number; lineHeight: number; paddingLeft: number; paddingTop: number } | null>(null)
  /** 本次聚焦是否已经摆过位（防「摆位 → 回焦 → 又摆位」的回环） */
  const placedRef = React.useRef(false)
  /** 正在做「失焦 → 回焦」的边沿：这段时间里的 blur / focus 事件不算用户操作 */
  const placingRef = React.useRef(false)
  const placeTimersRef = React.useRef<ReturnType<typeof setTimeout>[]>([])

  const clearPlaceTimers = React.useCallback(() => {
    placeTimersRef.current.forEach((t) => clearTimeout(t))
    placeTimersRef.current = []
  }, [])
  React.useEffect(() => clearPlaceTimers, [clearPlaceTimers])

  /**
   * 点击时记下**盒内坐标**与当前度量。
   *
   * 为什么记「盒内」而不是视口坐标：键盘弹起时页面会滚（我们自己的 reveal 也会滚），
   * 视口坐标立刻作废；而 `autoHeight` 框内部不滚动 ⇒「点相对内容盒左上角的偏移」
   * 与排版坐标是同一个坐标系，过多久都还能用。
   */
  const handleTouchStart = React.useCallback(
    (e: { touches?: Array<{ clientX?: number; clientY?: number }> } & Record<string, unknown>) => {
      if (!placeEnabled) return
      const t = e?.touches?.[0]
      if (!t) return
      const cx = Number(t.clientX) || 0
      const cy = Number(t.clientY) || 0
      // ⚠️ 只写 ref，不 setState —— 组件顶部那条纪律：触摸里制造渲染会打断长按选词
      rawTouchRef.current = { x: cx, y: cy }
      touchRef.current = null
      rectRef.current = null
      try {
        Taro.createSelectorQuery()
          .select(`#${boxIdRef.current}`)
          .fields(
            {
              rect: true,
              size: true,
              computedStyle: ["fontSize", "lineHeight", "paddingLeft", "paddingTop"],
            } as never,
            (r) => {
              const o = r as Record<string, unknown> | null
              if (!o) return
              const top = parseFloat(String(o.top ?? ""))
              const left = parseFloat(String(o.left ?? ""))
              const width = parseFloat(String(o.width ?? ""))
              if (!Number.isFinite(top) || !Number.isFinite(left) || !Number.isFinite(width)) return
              rectRef.current = { top, left, width }
              const fs = parseFloat(String(o.fontSize ?? "")) || 16
              const lh = parseFloat(String(o.lineHeight ?? ""))
              const pl = parseFloat(String(o.paddingLeft ?? ""))
              const pt = parseFloat(String(o.paddingTop ?? ""))
              cssRef.current = {
                fontSize: fs,
                lineHeight: Number.isFinite(lh) && lh > 0 ? lh : fs * 1.5,
                paddingLeft: Number.isFinite(pl) ? pl : 0,
                paddingTop: Number.isFinite(pt) ? pt : 0,
              }
              // 期间又点了一次 ⇒ 这次的结果已经过期，丢掉
              const raw = rawTouchRef.current
              if (!raw || raw.x !== cx || raw.y !== cy) return
              touchRef.current = { x: cx - left, y: cy - top }
            },
          )
          .exec()
      } catch {
        /* 量不到就走「钉到末尾」的兜底，不阻塞聚焦 */
      }
    },
    [placeEnabled],
  )

  const handleInput = React.useCallback(
    (e: { detail?: { value?: string; cursor?: number } } & Record<string, unknown>) => {
      const next = e?.detail?.value
      /**
       * ⚠️ 没有文本的 input 事件一律丢掉。
       *
       * 视图层把 `value` 应用到原生 textarea 之后，微信还会回抛一次 input，
       * 但那次事件的 `detail` 里**没有 value**（它不是用户输入）。若照常上抛，
       * 页面收到的是空串 ⇒ `setContent('')` ⇒ 下一次提交下发 `value: ''`
       * ⇒ **把用户刚打的字整段清空**（第十四轮实测：连打 16 字最终长度 0）。
       */
      if (typeof next !== 'string') return
      // ① 同步记最新文本：下发的值用它，绝不会落后于"逻辑层已知的最新"
      latestRef.current = next
      // ② 快照：Taro / 微信会复用事件对象，后续再读 `e.detail.value` 可能已被清空
      const snapshot = {
        detail: {
          value: next,
          cursor: typeof e?.detail?.cursor === 'number' ? e.detail.cursor : undefined,
        },
      }
      /**
       * ③ **同步渲染**（`flushSync`）—— 这是不打字丢字的关键。
       *
       * Taro 处理完 input 事件后会 `TaroReconciler.flushSync()` 再走
       * `restoreStateIfNeeded`（`@tarojs/react` 的 `finishEventHandler`）：
       * 那里拿 **fiber 上的 props.value** 和本次事件的文本比，不等就把原生文本改回去。
       *
       * 而 React 18 对事件里的 setState 是批处理的，页面那次 setState 尚未落地时
       * `props.value` 还停在上一拍 —— 于是"改回上一拍文本"，用户看到的就是
       * **光标跳到末尾、偶尔还丢字**（英文逐字符输入时必然发生）。
       *
       * 在这里强制同步渲染一次，能让 `props.value` 在 Taro 恢复之前就变成
       * "本次事件的文本"，两边一致 ⇒ 不重建、不动光标、不丢字。
       * 中英文都走这一条路径，不再区分输入法。
       */
      const emit = () => onInputRef.current?.(snapshot as never)
      emit()
      try {
        // 先把页面 setState 排上，再强制把这次更新刷出（空回调也能冲出 pending 更新）
        flushSync()
      } catch {
        // 某些时机（render 期间）不允许同步刷新，退化为普通上抛
      }
    },
    [],
  )

  /** 上一次摆位用的「行底比例」：光标会停在那儿，之后再聚焦就按同一个比例露出来 */
  const ratioRef = React.useRef<number | null>(null)
  /** 我们自己制造的那一次失焦：见到它就消费掉，不当作「用户离开」 */
  const expectBlurRef = React.useRef(false)

  const handleFocus = React.useCallback(
    (e: unknown) => {
      focusRef.current = true
      onFocus?.(e as never)

      /* ---------- 聚焦时把「光标那一行」露到键盘上方（D-213） ---------- */
      const rb = revealBoxRef.current
      if (rb) {
        if (!placeEnabled) {
          // 安卓 / 没开摆位：与改动前**逐字节一致**，页面原来怎么调就怎么调
          rb.reveal(rb.selector)
        } else if (placingRef.current) {
          // 我们自己造的「回焦」，滚动在上一次已经发过了，⛔ 不要滚第二下
        } else if (!placedRef.current) {
          const text = latestRef.current || ''
          const len = text.length
          if (len > 0) {
            placedRef.current = true
            const rect = rectRef.current
            const css = cssRef.current
            const touch = touchRef.current
            // 坐标用过就作废：之后的聚焦（比如插符号后的回焦）不该再吃旧点击，
            // 那会算出上一次的位置（比不摆更糟）。
            touchRef.current = null
            let idx = len
            let ratio = 1
            if (rect && css && touch) {
              const width = Math.max(1, rect.width - css.paddingLeft)
              const x = Math.max(0, touch.x - css.paddingLeft)
              const y = Math.max(0, touch.y - css.paddingTop)
              idx = caretIndexFromPoint({
                text,
                width,
                lineHeight: css.lineHeight,
                x,
                y,
                fontSize: css.fontSize,
              })
              ratio = caretRowRatio({ text, width, lineHeight: css.lineHeight, index: idx, fontSize: css.fontSize })
            }
            ratioRef.current = ratio
            // ① 写光标（两条通道同值：谁生效结果都一样）
            setIosSel(idx)
            // ② 制造一次真实的 focus 边沿：iOS 只认边沿，直接写选区会被忽略（D-212）
            placingRef.current = true
            expectBlurRef.current = true
            setIosFocus(false)
            clearPlaceTimers()
            placeTimersRef.current.push(
              /**
               * 回焦的同时**才**发 reveal：`kb.reveal` 内部要等 320ms 再量框，
               * 这里再等 90ms ⇒ 量的时候键盘已经完整弹起（先发的话量到的是「键盘还没起来」，
               * 算出的位移是 0 —— 那正是用户看到的「还是被盖住」）。
               */
              setTimeout(() => {
                setIosFocus(true)
                rb.reveal(rb.selector, { caretRatio: ratio })
              }, PLACE_BLUR_MS),
              setTimeout(() => {
                placingRef.current = false
                expectBlurRef.current = false
              }, PLACE_GUARD_MS),
            )
          } else {
            rb.reveal(rb.selector)
          }
        } else {
          // 已经摆过位：光标还停在上次的位置，按同一个比例露出来即可
          rb.reveal(rb.selector, ratioRef.current != null ? { caretRatio: ratioRef.current } : undefined)
        }
      }

      if (!autoHeightRef.current) return
      /**
       * 地板初值：优先用 `onLineChange` 已经上报过的内容高度 —— 同步、零查询、必然可用。
       * 之后再叠一次查询兜底（有些页面首次渲染时 lineChange 还没来过）。
       * 查询量的是**包裹层**（`boxIdRef`）—— 它没有 padding/border，读到的就是内容高度。
       */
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
          /* 量高度失败：靠 lineChange 那条路，仍未拿到就等同修改前 */
        }
      }, 0)
    },
    [onFocus, placeEnabled, clearPlaceTimers],
  )

  /**
   * `autoHeight` 的行数变化回调 —— 「编辑期高度地板」的主来源。
   *
   * 原生上报的 `detail.height` 就是**当前内容高度**，正好是 autoHeight 框的真实高度，
   * 不需要额外查询就能拿到（查询原生 textarea 在部分环境拿不到，不能只靠它）。
   * 未聚焦时只记录不锁：那时高度本来就该跟着内容走（切题、回填、清空）。
   *
   * 地板压在没有 padding 的包裹层上 ⇒ 内容高度可以直接当地板用，**不需要任何偏移量**。
   * （试过「内容高度 + padding」和「只累加增量」两种近似，前者少 20px、后者实测被撑到
   *   635px —— 都比不上让坐标系一致。）
   */
  const handleLineChange = React.useCallback(
    (e: { detail?: { height?: number } } & Record<string, unknown>) => {
      const h = Math.round(Number(e?.detail?.height) || 0)
      if (h > 0) {
        if (focusRef.current) setLockMin((prev) => (prev == null || h > prev ? h : prev))
        else seenHRef.current = h
      }
      onLineChange?.(e as never)
    },
    [onLineChange],
  )

  const handleBlur = React.useCallback(
    (e: unknown) => {
      focusRef.current = false
      /**
       * 摆位那条边沿会**自己制造一次失焦**（`focus:false`）。那次不算用户离开：
       * 否则它会把 `placedRef` 清掉 ⇒ 回焦时又摆一次 ⇒ 死循环。
       */
      if (expectBlurRef.current) {
        expectBlurRef.current = false
        /**
         * 自己造的那一次失焦：**不许动高度地板**（`lockMin`）。
         * 否则框会先缩一下、90ms 后再长回来 —— 正是 D-207 要治的「编辑时界面上下跳」。
         */
        return onBlur?.(e as never)
      }
      // 真失焦（含边沿期间用户自己点走）：摆位状态与地板全部复位，pending 的回焦也要取消
      clearPlaceTimers()
      placingRef.current = false
      placedRef.current = false
      ratioRef.current = null
      setIosSel(null)
      setIosFocus(null)
      // 失焦解除高度地板：框收拢回真实内容高度（编辑已结束，收拢不影响手感）
      setLockMin(null)
      seenHRef.current = 0
      onBlur?.(e as never)
    },
    [onBlur, clearPlaceTimers],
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
   *
   * ⚠️ `cursor` 必须是**变化的那一刻**才算请求：`useCaret` 会把上次定位的值一直挂着，
   *    若把"cursor 非空"当成请求，打字全程都会被判定为"听页面的"，滞后值就会回写。
   */
  const lastCursorRef = React.useRef<number | null>(null)
  const cursorChanged = cursorProp !== null && cursorProp !== lastCursorRef.current
  lastCursorRef.current = cursorProp
  const trustPage = !focusRef.current || cursorChanged
  if (typeof value === "string" && (latestRef.current === null || trustPage)) {
    latestRef.current = value
  }
  /**
   * 下发给原生的文本。
   * ⚠️ 这个键**永远不能省**（见文件顶部：省掉等于下发 `value: null`）。
   */
  const displayValue = latestRef.current ?? value
  /**
   * ⚠️ `focus` 同理：`false` 在微信里是"**强制失焦**"（会收键盘），
   *    不是"不指定"。用户正在打字时每帧下发一次 false，表现就是"一打字就退出输入"。
   *    所以只有确实要聚焦时才把这个属性放出去。
   */
  const focusProp = !!(autoFocus || focus)

  /**
   * 摆位态下 `cursor` 与 `selection-*` 都是**我们**说了算；但页面通过 `cursor` 发起
   * 新的定位时（插数学符号 / OCR 回填）必须跟上，否则两条通道会打架、符号插完整段跳回旧位置。
   */
  React.useEffect(() => {
    if (iosSel == null) return
    // 边沿期间不算：那次失焦会触发页面的 `useCaret.blur()` 把**旧光标**写回 cursor，
    // 跟着它走等于当场把刚摆好的位置推翻。
    if (placingRef.current) return
    if (typeof cursor !== "number" || cursor < 0) return
    setIosSel((prev) => (prev === cursor ? prev : cursor))
  }, [cursor, iosSel])

  const autoHeight = !!(rest as { autoHeight?: boolean }).autoHeight
  /**
   * 内层原生 textarea 的尺寸。
   * 只把 style 给外层还不够 —— 微信 textarea 是原生组件，
   * 它自己不留高度就会用默认值（约 150px）把外层撑开；给了 height 又容易和外层不一致。
   * 所以按同一份数值写两遍（外层决定占位、内层决定绘制区），永远不会「里面比外面大」。
   * 例外：`autoHeight` 时 height 由内容决定，只保底 minHeight（否则框会永远短一行）。
   *
   * 🔴 这里**只依赖调用方的 style**，不掺 `lockMin`（D-210）：编辑期高度地板改由**包裹层**
   *    承担（见下面 `boxStyle`），否则每次聚焦都会 setData 一次原生节点，iOS 上把光标重置。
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
   *
   * 为什么地板要压在这一层，而不是外壳、更不是原生 textarea（D-210）：
   * - 压原生 textarea ⇒ 每次聚焦都 setData 一次原生节点，iOS 重新布局时重置选区
   *   （光标跑到开头 / 偶尔到结尾）——思傅 2026-12-03 报的那两个 BUG；
   * - 压外壳 ⇒ 外壳带 `padding` + `border`，`onLineChange` 给的内容高度会比它矮 20px，
   *   删一行仍然缩 20px；换算偏移量又会因为量的时候内容在变而算错；
   * - 压**这层没有 padding 的包裹层** ⇒ 高度坐标与 `onLineChange` 完全一致，
   *   一个偏移量都不用算，也不用碰原生节点。
   */
  const boxStyle = React.useMemo<React.CSSProperties>(
    () => applyHeightFloor({ width: "100%" }, lockMin),
    [lockMin],
  )


  return (
    <View
      /**
       * ⚠️ `style` 必须落在**这层壳**上，不能透传给里面的原生 textarea（思傅 2026-10-29）。
       *
       * 原来 `style` 混在 `{...props}` 里给了 TaroTextarea，而壳是死的 `h-20`（80px）：
       * 记忆页传 `style={{height:'160px'}}` ⇒ 原生 textarea 变 160px、壳还是 80px，
       * 多出来的 80px **溢出到壳外面**（原生组件不裁剪），正好压住下方的
       * 「图片 / 录音 / 视频」按钮 ⇒ 点按钮命中透明输入区，
       * 表现为「点按钮没反应、光标却跑进内容栏」。
       *
       * 同理 `h-20` 改 `min-h-20`：高度该由调用方给（或内容撑开），
       * 壳固定死高度只会制造「里面比外面大」的溢出。
       */
      style={style}
      className={cn(SHELL_CLASS, className)}
      {...(revealBox ? { onTouchStart: handleTouchStart as never } : undefined)}
    >
      {/**
       * 包裹层：没有任何 padding/border，高度＝原生内容高度 ⇒ 可以直接当地板的坐标系。
       * 用普通 block 布局（不加 flex），原生 textarea 就不会被拉伸到地板高度。
       */}
      <View id={boxIdRef.current} style={boxStyle}>
      <TaroTextarea
        ref={ref}
        // ⚠️ 默认不限长（思傅 2026-10-26）：微信 textarea 的 maxlength 默认值是 **140**，
        //    不显式给 -1 就会静默截断——答案/解析/题干这类长文本全被砍在第 140 字。
        //    放在 {...rest} 之前：调用方显式传 maxlength 时仍以调用方为准。
        maxlength={-1}
        cursorSpacing={cursorSpacing}
        showConfirmBar={showConfirmBar}
        adjustPosition={adjustPosition}
        disableDefaultPadding={disableDefaultPadding}
        /**
         * ⚠️ `value` 必须**一直出现**（非受控调用方则整键不出现）。
         * 省掉这个键 = Taro 下发 `value: null` = 清空用户刚打的字。
         * `displayValue` 优先取输入事件里记下的最新文本，见上。
         */
        {...(typeof displayValue === "string" ? { value: displayValue } : undefined)}
        // 摆位态：`cursor` 与 `selection-*` 同值 —— iOS 只认 focus 边沿，两条通道都留着，
        // 谁生效结果都一样；不摆位时仍然只听页面给的 `cursor`（行为与改动前一致）。
        {...(iosSel != null ? { cursor: iosSel, selectionStart: iosSel, selectionEnd: iosSel } : undefined)}
        {...(iosSel == null && cursorProp !== null ? { cursor: cursorProp } : undefined)}
        // ⚠️ 全组件**唯一**会出现 `focus:false` 的地方：那一次强制失焦是故意的
        //（iOS 不制造边沿就不认 cursor / selection，见 D-213）。平时一律只发 true。
        {...(iosFocus === false ? { focus: false } : focusProp || iosFocus === true ? { focus: true } : undefined)}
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
