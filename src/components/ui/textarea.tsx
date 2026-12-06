import * as React from "react"
import Taro from "@tarojs/taro"
import { Textarea as TaroTextarea, View } from "@tarojs/components"
import { flushSync } from "@tarojs/react"

import { cn } from "@/lib/utils"
import { applyHeightFloor } from "@/lib/textarea-floor"
import { getSafeAreaInsets } from "@/lib/safe-area"

/**
 * 多行输入框（Taro 版 shadcn Textarea）
 *
 * 这一层除了样式壳，还负责把「微信原生 textarea 的默认值」调成用户熟悉的手感：
 *  - `cursorSpacing`：光标与键盘的间距。原生默认 0 = 光标紧贴键盘顶沿，
 *    编辑屏幕下半部分的几行时几乎看不见自己在打什么。微信自己的输入框都留了空隙。
 *  - `showConfirmBar`：键盘上方那条带「完成」的横栏。原生默认是 true，但被某些
 *    上层覆盖后容易丢，这里显式声明 —— 收键盘靠它，比点空白更符合手机习惯。
 *  - `adjustPosition`：键盘弹起时页面自动上推，保证输入框不被挡住。
 *    🔴 **D-224：只在「没有 `revealBox`」时保留官方默认 `true`**。长文本编辑框（传了
 *    `revealBox`）必须显式 `false` —— 本项目的键盘避让是自己算的（`reveal` 改
 *    `scrollTop`），再让微信推一次整页就是两个推手抢同一张页面 ⇒ 页面乱跳。
 *    见 `adjustPositionProp`。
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
 * ⚠️ 不要随便给外壳加触摸处理：
 *    每次触摸都触发一次渲染会让小程序 setData，长按选择文字时正好打断系统选区菜单，
 *    表现就是"选不中/一选就没了"。聚焦态一律用 CSS 的 `focus-within` 维护。
 *    🔴 唯一的例外是 D-218 的「点一下 ⇒ 把点的那一段滚进键盘上方」：那个 handler
 *    **只写 ref、一次 setState 都没有**（见下），不制造任何 commit。
 *    本组件内部现在只有一个 state —— `lockMin`（编辑期高度地板，D-207）；打字链路里
 *    也一次 setState 都没有。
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
 * 🔴🔴 **D-218（现行）：iOS 的光标**归原生**，本组件一个字节都不许改写它**
 *
 * ## 决定性证据（思傅 2026-12-04 22:50 真机原话）
 * > 「效果还是一样，越往后，差别越大，而且现在能明显看到，**光标第一次点击的时候落在
 * >   正确的位置，然后程序将光标又重新计算了一个位置，光标又从正确位置跳到不正确的位置上**。」
 *
 * 这句话把整条归因链钉死了：
 * - **原生点击定位是对的**（用户亲眼看到它先落在正确处）；
 * - 位置上那个「正确的」停留只有几十毫秒 —— 正是 `doPlace` 里 `PLACE_BLUR_MS=90` 的
 *   `setIosSel + setIosFocus(true)`；
 * - 之后那次「跳到不正确的位置」，就是**我们算出来的那个索引**（D-217 已证明它按行累积偏移）。
 *
 * ⇒ **不是算得不够准，是不该算。** 只要写 `cursor` / `selection-*`，就是拿一个 WebView 侧
 *   近似排版的结果去覆盖 CoreText 原生命中的正确答案，越往下越离谱。
 *
 * ## 这一版做什么、不做什么
 * - **不做**：写 `cursor` / `selection-start/end`、造 `focus` false→true 边沿、
 *   反算原生行高（`height / lineCount`）、用 `lineCount` 校准折行。
 *   这些一并删掉 —— 它们存在的唯一目的就是「接管光标」，前提没了就一起走。
 *   `src/lib/textarea-hit-point.ts`（坐标 → 字符索引的整套算法）同时删除，
 *   门禁 M162 A 组钉住「⛔ 不许把它请回来」。
 * - **做**：点一下之后，把**点的那一段**滚进键盘上方（原 D-198/199 的诉求没变）。
 *   滚动比例不再来自「光标索引」，而来自**点击点在框内的相对高度**
 *   `(点击 y − 框顶) / 框高` —— autoHeight 下框高就是文本总高，这个比值与排版无关，
 *   **一行都不需要猜**，也不可能「越往下越偏」。
 *
 * ## 为什么敢用内部相对高度（而不是像 D-207 那样根本拿不到光标）
 * `computeRevealScroll` 只要求一个 0~1 的位置比例（`scroll-reveal.ts` 的入参语义就是
 * 「光标在容器文本中的相对位置」）。以前算不出，是因为非要先知道「光标在第几个字」；
 * 现在直接量「点在框高的百分之几」，同一次 `boundingClientRect` 就够，且误差上界是一行。
 *
 * ## ⛔ 边界（不许越过）
 * - 光标位置、行内精度、跨行精度 —— **一律不由本组件负责**，归 iOS 原生；
 * - 长按走系统选词与放大镜；手指在框上划着看内容（>10px）不算点击，不滚；
 * - 程序化聚焦（页面 `focus` 属性 / `useCaret` 回焦）**只按 D-208 的安全口径滚**，
 *   不掺任何点击位置（陈旧位置比不传更糟）；
 * - 安卓一个监听器都不挂。
 */

/**
 * ⚠️ **【已作废】D-215「点哪 ⇒ 光标去哪」：整段被 D-218 撤销。留在下面只作历史记录，
 * ⛔ 不许照此实现。** 当时的每一条真机结论仍然有效，错的是结论的方向 ——
 * 见上面 D-218：原生本来就准，接管才是伤害。
 *
 * 🔴 **iOS：点文本的哪一处 ⇒ 光标就落在哪一处（D-215，思傅 2026-12-04 13:22）**
 *
 * ## 一句话历史（四条都是真机实测，别再重走）
 * 1. **D-211 定性**：iOS 18 + 微信原生 `textarea` 轻点聚焦时光标一律回到开头
 *    （微信开放社区置顶帖；本项目裸组件实测同样中招，微信 8.0.56 未修），`cursor` 属性无效。
 * 2. **D-212 实测**：外层 `View` 的 `onTouchStart` **能拿到点击坐标**（x=202 y=260）；
 *    受控 `focus` + `selection-start/end` **能把光标钉到指定位置**。
 * 3. **D-213**：接上「坐标 → 字符索引」换算。真机上光标**大致落在点击处**（会串行），
 *    但**多次点击后失效** —— 真因是我方的：`placedRef` 只在 `blur` 复位，而已聚焦时
 *    再点一次**不会产生 focus 事件** ⇒ 既没有复位点也没有触发点 ⇒ 第一次之后永不摆位。
 *    （D-214 修掉了这个真 BUG，⛔ 那段 `onTouchStart` 复位不许删。）
 * 4. **D-214 的错**：为了绕开「串行」，干脆把光标一律放末尾。真机立刻暴露更严重的问题 ——
 *    思傅 13:22：「每次点击光标都回到结尾，**用户不能修改文本框其他地方的内容**」。
 *    ⇒ 「能打字」不等于「能编辑」。这一版必须回退。
 *
 * ## 这一版（D-215）：点哪去哪，算不出才退回末尾
 * - **触发**：`onTouchStart` 每次复位 `placedRef`（D-214 修好的真 BUG，⛔ 不许删）；
 * - **结算**：`onTouchEnd`（非长按、位移 ≤10px）当场摆位 —— 已聚焦时没有 focus 事件可用；
 * - **换算**：`caretHitFromPoint`（`@/lib/textarea-hit-point`），并用原生上报的
 *   `lineCount` **校准折行**（见下）；
 * - **滚动**：比例与索引来自**同一次排版计算**（`caretHitFromPoint` 一次返回两个值）。
 *   ⛔ 不许分两次算 —— 分开就是 D-207「滚到框尾、光标还在开头」；
 * - **兜底**：度量拿不到 / 文本为空 ⇒ 末尾（宁可到末尾，也不要留在开头）。
 *
 * ## 「串行」是怎么解的（D-213 的遗留问题）
 * 我们在 WebView 层按字宽逐字累加折行，微信在下面用 iOS CoreText 排版；两者在混排行上
 * 必然有偏差，**越往下累积越多** ⇒ 「点第 5 行、光标落到第 6 行」。
 * `bindlinechange` 的 `detail` 里有原生自己报的 **`lineCount`（真实视觉行数）**，
 * 于是可以反解「每个字宽该乘多少」才能得到同样的行数（`solveWidthScale()` 二分）。
 * 行数对齐 ⇒ 按 `y` 定行不再串。行高同理：优先用原生上报的 `lineHeight`
 * （`computedStyle` 在 `View` 上常给 `normal`，解析成 NaN 会整行偏一位）。
 *
 * ⚠️ 校准只在「行数报告与当前文本是同一份」时启用：文本一改，旧 `lineCount` 立刻过期，
 *    拿它校准会把整片都算歪 —— 比不校准更糟。
 *
 * ## 精度边界（诚实，写死在这里）
 * - **行能对上**（校准之后）；**行内字符可能差 1~2 个**（CoreText 与逐字累加的差异）；
 * - `autoHeight` 是前提（内容整块展开、内部不滚动）⇒ 点击点偏移与排版坐标同坐标系；
 *   ⛔ 若某个框改回固定高度 + 内部滚动，换算立刻失效；
 * - 每次点框键盘会**闪一次**（收起再弹出，90ms 内完成）：拿到 `focus` 边沿的必然成本。
 *
 * ## 长按 / 滑动不插手
 * 长按走系统选词与放大镜（强制失焦会把选区菜单关掉）；手指压在框上滑着看内容（>10px）
 * 也不摆位 —— 那会把光标甩走，用户正在看的地方就丢了。
 *
 * ⛔ 别把这套放到安卓：安卓原生光标本来就落在点击处，多一次 setData 只会引入风险。
 */
export interface TextareaRevealBox {
  /**
   * 包裹容器选择器 —— ⚠️ **D-222 起只作语义标识，组件内部不再用它测量**。
   *
   * 历史：以前 `reveal(selector)` 量的是这个区块。但区块里还有标题、符号栏、提示语、
   * 卡片 padding（实测多出 130~180px），导致「框高 ≤ 可见区」被误判成「长框」
   * ⇒ 一像素不滚 ⇒ 框被键盘盖住。现在量的是 `Textarea` 自己的包裹层（见 `measureSelector`）。
   *
   * 保留这个字段是为了调用方可读（一眼看出这块属于哪个区域），⛔ 不要指望改它能改变滚动。
   */
  selector: string
  /** 页面把 `useKeyboardAvoid().reveal` 原样传进来即可 */
  reveal: (selector: string, opts?: { caretRatio?: number; keyboardHeight?: number }) => void
  /**
   * 🔴 **D-221：把 `bindfocus` 带回来的键盘高度写回 hook 的状态**
   * （`useKeyboardAvoid().reportKeyboardHeight`，页面原样透传即可）。
   *
   * 为什么必须回写：hook 的 `bottomPadding = basePadding + keyboardHeight` 用的是**状态**。
   * 只把键盘高度塞进 `reveal` 的局部参数，`scroll-view` 的内容高度就永远不够，
   * `scrollTop` 会被钳制 ⇒ 算出该滚多少也滚不动 ⇒ 键盘照样盖住输入框。
   * 不传也不崩（老调用方兼容），只是回到 D-220 的行为。
   */
  reportKeyboardHeight?: (height: number) => void
  /**
   * 🔴 **D-222：键盘弹起后的可见编辑区高度**（`useKeyboardAvoid().visibleHeight`，直接透传）。
   *
   * 用来把「限高」压到可见区以内 —— 见 `maxHeight` 的说明与组件内 `capH` 的实现。
   * 不传（或为 0）⇒ 退回写死的 `maxHeight`，行为与 D-220 一致。
   */
  visibleHeight?: number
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

/**
 * 点击之后延后多久才发 `reveal`（ms）。
 *
 * `reveal` 内部要等 `WAIT_KEYBOARD_MS = 320` 才量框（微信键盘动画 250~300ms，量早了
 * 拿到的是「键盘还没起来」的位置 ⇒ 算出 0 位移 ⇒ 下半截照样被键盘压住）。
 * 这一拍再加 90ms，总延时≈410ms —— 这个数是 D-215 在真机上验过的量法
 * （那时 90ms 是「回焦」的延时），口径不变，只是不再顺带改光标。
 */
const TAP_REVEAL_DELAY_MS = 90
/**
 * 等包裹层度量（`top` + `height`）最多等多久。
 *
 * 量一次是异步查询，正常 10~30ms 回来。超过这个时间还没回来（元素没挂载 / 查询失败）
 * 就不再等 —— 按 D-208 的「不许盲滚」口径兜底（长框一 px 不滚），⛔ 不许拿上一次的矩形硬算。
 */
const REVEAL_METRICS_MS = 140
/**
 * 「这次聚焦是不是用户点出来的」的判定窗口（ms）。
 *
 * 触摸与聚焦之间只隔几十毫秒；窗口给足 1.5s 是为了容忍低端机 / 键盘刚起来时的抖动，
 * 同时又能把「隔了一会儿页面自己聚焦」的情况排除掉 —— 那种只按安全口径滚，不掺点击位置。
 */
const TAP_WINDOW_MS = 1500
/**
 * 「抬手指的位置与按下位置差多少还算点击」（px）。
 *
 * 手指压在框上滑着看内容时不该滚 —— 用户正在看的地方会被推走。
 */
const TAP_MOVE_TOLERANCE = 10
/**
 * 解除「锁高」时要求内容比上限**矮多少**（px，约一行）。
 *
 * 没有这个死区，内容恰好卡在 `maxHeight` 附近时每按一次键都会 true/false 切一次，
 * 每次都向原生 textarea `setData` 一次高度 ⇒ 光标被打断（D-210 的同一类伤害）。
 */
const LOCK_RELEASE_SLACK = 24

/**
 * 🔴 **D-222：框高比「键盘弹起后的可见区」再预留多少 px。**
 *
 * 上下各 12px 的观感留白。**不是**为了补偿容器 padding —— `reveal` 量的是框自身
 * （`measureSelector`），外面的卡片/标题/符号栏都不参与，见 `capH` 里的说明。
 */
const CAP_VISIBLE_RESERVE = 24

export interface TextareaProps
  extends React.ComponentPropsWithoutRef<typeof TaroTextarea> {
  className?: string
  autoFocus?: boolean
  /**
   * 点这个框时，把**你点的那一段**滚进键盘上方（D-218）。
   *
   * ⚠️ 只负责滚动，**不碰光标** —— 光标位置归 iOS 原生（D-218 的决定性证据见文件顶部）。
   *
   * 不传 ⇒ 行为与改动前**完全一致**（页面自己在 `onFocus` 里调 `kb.reveal`）。
   * 传了 ⇒ 由本组件统一调（iOS 带「点在框内相对高度」算出的比例），
   * ⛔ 页面就不要再自己调一次了，否则会滚两下。
   */
  revealBox?: TextareaRevealBox

  /**
   * 🔴 **D-220：内容高度超过它（px）以后「锁高 + 框内滚动」，默认 280。**
   *
   * ## 为什么需要这个（思傅 2026-12-05 的真机诉求）
   *
   * 「点击文本框后……当用户**滑动文本框**查找其需要编辑/输入的位置时，iOS 下软键盘会隐藏，
   * 找到位置后点击时软键盘再次出现，**光标又被置于文本框开头**，这是一个死循环。」
   *
   * 根因不在我们代码里，是客户端层行为：
   * - 微信官方文档明确：`hold-keyboard`「focus 时，**点击页面**的时候不收起键盘」，
   *   字节版文档更直接写出「**hold-keyboard 时点击页面不会收起键盘，但滑动页面仍会收起键盘**」
   *   ⇒ 这个属性**从设计上就不管滑动**；
   * - 社区的实测结论一致：「**scrollView 滑动会导致键盘收起**」，安卓无此问题。
   *
   * 也就是说：只要「滑动」传导到页面/`ScrollView`，iOS 就会收键盘、让 textarea 失焦，
   * 而失焦后再点必然重新聚焦 —— 于是光标回到开头。**任何属性都挡不住这一环。**
   *
   * ⇒ 唯一的破法是**让滑动根本不发生在页面上**：框限高后内容在原生 textarea **内部**滚动，
   *   手指划动由原生消化，页面不滚 ⇒ 不失焦 ⇒ 不收键盘 ⇒ 光标不回开头。
   *
   * ## 顺带解决第二个问题（被键盘盖住）
   *
   * 框高 ≤ 280 时它必然塞得进「屏幕高 − 键盘高」⇒ `useKeyboardAvoid` 会走
   * 「整块顶到键盘上方」那条口子（`wholeBoxFits`），于是**整块可见**，
   * 不只是光标那一行。长题干因此也获得了和短答案框一样的待遇。
   *
   * ## ⚠️ 与 D-209「⛔ 别传 height」的关系（不冲突，但必须写清）
   *
   * D-209 出问题的是「`height` **只给了内层**原生 textarea」：壳是 `border-box` 且带
   * `px-3 py-2` + 1px 边框，内容盒比 `height` 小 26px ⇒ 内层画到包裹层下方 ⇒
   * 「最后一行半行浮在框外」。
   *
   * 这里**包裹层与内层给同一个数值**（见 `boxStyle` / `innerStyle` 的 `cappedH` 分支），
   * 两者高度恒等 ⇒ 不可能溢出。另外 `capped` 时**不给 `minHeight`**
   * （CSS 里 `min-height` 会压过 `height`，同时给出等于没锁）。
   *
   * ## 什么时候锁、什么时候放开
   *
   * 由 `onLineChange` 的**内容高度**决定，与聚焦状态无关（跟着聚焦变会让页面上下跳）：
   * 越过 `maxHeight` 就锁；回落到 `maxHeight − 24` 才放开（滞回，防止在边界反复切换 ——
   * 每次切换都要给原生 setData 一次，那是 D-210 说的「聚焦后别动原生节点」的边界情况）。
   */
  maxHeight?: number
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
    /**
     * ⚠️ **不要给它 `true` 的默认值**（D-224）。
     *
     * 官方默认是 `true`：键盘弹起时**微信自己会把页面往上推**。而本项目长文本编辑框
     * 的可见内容是一个固定高的 `KeyboardScrollView`，被推的是**整页容器** ——
     * 滚动容器跟着上移，我们同时又在用 `reveal` 改 `scrollTop` ⇒ **两个系统同时
     * 移动同一张页面**，这就是「滑动时页面乱跳」「键盘收起后底部留一截空白」。
     * 真正的取值在下面 `adjustPositionProp`（默认按 `revealBox` 决定）。
     */
    adjustPosition,
    holdKeyboard,
    // 去掉 iOS 原生内边距：壳已经给了 px-3 py-2，再叠一层原生 padding 会让
    // 文字起点与选区手柄位置对不上（"选字时手柄偏一截"的成因之一）
    disableDefaultPadding = true,
    /** 内容超过它就锁高 + 框内滚动（D-220，详见类型定义处的长注释） */
    maxHeight = 280,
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
   * 🔴 **D-222：`reveal` 的量点 —— 量「框自己」，不再量页面给的区块。**
   *
   * 思傅 2026-12-05：「文本框会有一个高度，但进入编辑时这个高度的框不会全部显示在屏幕中」。
   *
   * 病因不在框高，在**测量对象**：调用方传的是 `#answer-box` / `#question-box` 这种
   * **整块区域**，里面还有「答案与解题过程」标题、`MathSymbolBar` 符号栏、卡片 padding、
   * 底部那行提示语。实测这一圈加起 130~180px，于是 `rect.height` 比框高大一截：
   * - 内容一长（限高 280）⇒ 整块 460+ ⇒ 超过可见区 ⇒ `computeRevealScroll` 判成「长框」
   *   ⇒ 按「不许盲滚」的铁律 **返回 0** ⇒ 框一像素都不滚 ⇒ 下半截埋在键盘下；
   * - 反过来，判断「整块塞得下就顶到键盘上方」时，被顶上去的也是**整块区域**，
   *   标题和符号栏先占掉可见区，真正要编辑的框只剩一小条。
   *
   * 量框自身就全对了：`h` 就是用户看得见、要编辑的那一块（限高时等于 `cappedH`），
   * `wholeBoxFits` 与 `capH ≤ 可见区` 天然一致 ⇒ 一定走「整块顶到键盘上方」。
   *
   * 用包裹层（`boxIdRef`，`boxStyle` 那层）而不是原生 textarea：原生组件在部分机型上报
   * 「原生层坐标」，而包裹层是普通 View，WebView 层坐标，与 `scroll-view` 的 `scrollTop` 同坐标系。
   */
  const measureSelector = React.useMemo(() => `#${boxIdRef.current}`, [])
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
  /* 锁高 + 框内滚动（D-220）：让滑动由原生消化，页面不滚 ⇒ 键盘不收      */
  /* ------------------------------------------------------------------ */

  /** 上限（px）。非数字 / 非正数 ⇒ 0（＝不限高，与改动前逐像素一致） */
  const capH = React.useMemo(() => {
    const n = typeof maxHeight === "number" ? maxHeight : parseFloat(String(maxHeight))
    /**
     * 🔴 **只在 iOS 生效。**
     *
     * 思傅 2026-12-05 原话：「在安卓系统下，没有这些问题，用户点击时能够正确将光标定位其点击的
     * 位置，手机弹出软键盘的过程中，用户滑动文本框的时候，**软键盘保持其常驻状态**」——
     * 安卓的滑动**本来就**不会收键盘，所以「限高 + 框内滚动」对它只有代价（框变短、要内部滚）
     * 没有任何收益。⛔ 安卓一律 0，逐像素与改动前一模一样。
     */
    if (!IS_IOS) return 0
    if (!(Number.isFinite(n) && n > 0)) return 0
    const raw = Math.round(n)

    /**
     * 🔴 **D-222：上限还要受「键盘弹起后的可见区」约束 —— 这是机型适配的那一刀。**
     *
     * 思傅 2026-12-05：「文本框会有一个高度，但点击进入编辑时，这个高度的框**不会全部显示在
     * 屏幕中**（下部有半个界面的软键盘）……程序需要适配不同机型」。
     *
     * 写死的 280 在 iPhone 12（可见区约 460）放得下，但可见区随机型/键盘高度变化：
     * 小屏机、横屏、系统大字体、第三方输入法都会让它变小。**一旦框高 > 可见区**，
     * `computeRevealScroll` 就判成「长框」⇒ 按「不许盲滚」的铁律**一像素都不滚**
     * ⇒ 框下半截永远埋在键盘底下，用户只能「上面看不见 / 下面看不见」二选一。
     *
     * 所以框高必须**跟着可见区走**：`min(调用方上限, 可见区 − 余量)`。
     * 这样「框整块放得进可见区」恒成立 ⇒ `wholeBoxFits` 恒为真 ⇒ 聚焦时整块顶到键盘上方
     * ⇒ 整块可见（框内滚动看剩下的行）。任何机型都是同一个结论，不需要按机型调常量。
     *
     * 余量 24px：上下各留 12px，纯观感，不是补偿 —— 因为 `reveal` 现在量的是**框自己**
     * （`boxIdRef`，见 `measureSelector`），不含外面卡片的 padding，不需要再为它让位。
     *
     * ⚠️ 键盘收起时 `visibleHeight = 0` ⇒ 不设限，回到调用方给的 `maxHeight`（不编辑不需要压）。
     */
    const vh = Number(revealBox?.visibleHeight)
    if (Number.isFinite(vh) && vh > 0) {
      const avail = Math.round(vh - CAP_VISIBLE_RESERVE)
      if (avail > 0) return Math.min(raw, avail)
    }
    return raw
  }, [maxHeight, revealBox?.visibleHeight])

  /**
   * 内容是否已经越过上限。
   *
   * ⚠️ 只由**内容高度**决定，**不看是否聚焦**：跟着聚焦来回切会让页面上下跳，
   * 而且每次切换都要给原生 textarea setData 一次（D-210 的边界情况）。
   */
  const [capped, setCapped] = React.useState(false)
  /** 当前锁高值：`capped` 才是唯一开关，这里只是把「0 表示不限」翻译成可用值 */
  const cappedH = capped && capH > 0 ? capH : 0
  /**
   * `capH` 的 ref 副本：`handleFocus` 里的兜底判定要读它，但**不能**把它放进依赖数组
   * （那会让 `handleFocus` 每次键盘高度变化都重建，带动一次 Taro props diff）。
   */
  const capHRef = React.useRef(capH)
  capHRef.current = capH

  /* ------------------------------------------------------------------ */
  /* iOS：点一下 ⇒ 只把点的那一段滚进键盘上方（D-218；⛔ 不碰光标）        */
  /* ------------------------------------------------------------------ */

  /**
   * 这套东西只在 **iOS + 调用方传了 `revealBox`** 时启用，且**只负责滚动**：
   * 一个字节都不写给原生 `cursor` / `selection-*` / `focus`（D-218）。
   * 安卓原生光标与键盘避让本来就正常，⛔ 一个监听器都不要挂。
   */
  const placeEnabled = IS_IOS && !!revealBox

  /**
   * 本次聚焦时 `bindfocus` 报上来的键盘高度（`0` = 没报）。
   *
   * 存下来的唯一用途是给 `settleReveal` 复用：`focus` 与 `touchend` 两种到达顺序都见过，
   * 无论谁先，只要 focus 来过一次，后面那次 `reveal` 就能拿到真实键盘高度（D-220）。
   */
  const focusKbRef = React.useRef(0)

  /**
   * 🔴 **D-224：`adjust-position` 在「iOS + 传了 revealBox」时必须显式关掉。**
   *
   * 官方默认 `true` ⇒ 键盘弹起时**微信自己把页面往上推**。本项目长文本编辑页的可见
   * 内容是一个固定高 `KeyboardScrollView`：被推的是整页容器 ⇒ 滚动容器整体上移，
   * 而我们同时又用 `reveal` 去改它的 `scrollTop` —— **同一张页面被两个系统同时移动**。
   * 对用户就是：滑动时页面偶尔乱跳、键盘收起后底部留一截莫名空白（D-221 记过这个现象，
   * 当时归因到留白，这里补上真正的第二个推手）。
   *
   * 关掉之后「谁动页面」只剩 `reveal` 一处，D-221/222 那套（量框本身 + 回写键盘高）才
   * 真正说了算。顺带避开社区在 iOS 26 上反馈的「`auto-position=true` 的 textarea 首次
   * 点击聚焦后键盘会掉下去」。
   *
   * - 安卓 / 没传 `revealBox` 的框（搜索框、短输入）：保持官方默认 `true` ——
   *   它们没有 `reveal` 在抢，原生上推就是唯一的、也是最好的那个推手；逐像素不变。
   * - 调用方显式传了 `adjustPosition` 就以调用方为准（识别页早就显式 `false`）。
   */
  const adjustPositionProp =
    typeof adjustPosition === "boolean" ? adjustPosition : !placeEnabled

  /**
   * 🔴 **D-224：`hold-keyboard` 不再自动注入 —— D-219 的遗留，且现在会妨害插入。**
   *
   * 撤掉的第一层理由：它**没治好任何东西**。字节版官方 Tip 原文「`hold-keyboard` 时点击
   * 页面不会收起键盘，**但滑动页面仍会收起键盘**」；D-219 上线后思傅真机确认「加上之后
   * 滑动照收、点别处也照收」⇒ 官方语义本来就够不着「滑动」，属性白加。
   *
   * 撤掉的第二层理由（D-224 新增）：符号插入改成「**先收键盘 → 纯文本插入 → 不重聚焦**」。
   * 若 `hold-keyboard` 真的把焦点留在原处，那次 `setState(value)` 就会落在一个**仍聚焦**
   * 的原生框上 —— 这正是文件顶部记过的「下发的值与原生当前文本不一致 ⇒ 光标跳末尾」
   * 的成立条件。⇒ 一律不注入，调用方显式传才生效。
   *
   * ⚠️ 收键盘的方式：`Taro.hideKeyboard()` / 页面跳转 / 保存，或键盘上方「完成」。
   * ⛔ 不要为此再写 `focus: false` 去「强制失焦」—— 那正是 D-218 删掉的东西。
   */
  const holdKeyboardProp = typeof holdKeyboard === "boolean" ? holdKeyboard : false
  /** 页面把 `kb.reveal` 原样传进来；用 ref 存一份，免得给 handleFocus 加依赖 */
  const revealBoxRef = React.useRef<TextareaRevealBox | undefined>(revealBox)
  revealBoxRef.current = revealBox

  /**
   * 这次点击的滚动由谁负责（`D-218` 的状态机，只有三个值）。
   *
   * - `pending`：按下去了，手指还没抬（或已抬但度量还没回来）⇒ `handleFocus` 不许自己滚；
   * - `done`：这次点击的 `reveal` 已经排上（`TAP_REVEAL_DELAY_MS` 之后发）⇒ 也不许再滚一次；
   * - `idle`：不是点击（滑动 / 长按 / 已经过期）⇒ 走 `handleFocus` 的安全口径。
   *
   * ⚠️ 为什么必须有它：iOS 上 `focus` 与 `touchend` 的先后顺序两种都见过，谁先到都得
   * 只滚一次，否则页面会连滚两下（第二下通常还带着错误的假设）。
   */
  const tapScrollRef = React.useRef<"idle" | "pending" | "done">("idle")
  /** 最近一次按下的时间戳：`handleFocus` 据此判断「这次聚焦是点出来的」还是程序化聚焦 */
  const tapAtRef = React.useRef(0)
  /** 本次手势是否已被判为长按（长按走系统选词，⛔ 不插手） */
  const longPressRef = React.useRef(false)
  /** 按下时的视口坐标：抬手指时比位移，超过 `TAP_MOVE_TOLERANCE` 就是滑动，不算点击 */
  const touchStartPtRef = React.useRef<{ x: number; y: number } | null>(null)

  /* ---------- 换算滚动位置所需的两个量（D-218） ---------- */

  /**
   * 本次点击的**视口**坐标。用一次即作废（`settleReveal` 里置 null）——
   * 之后再来的聚焦（插符号回焦、页面程序化聚焦）不许复用上一次的点击位置。
   */
  const tapPointRef = React.useRef<{ x: number; y: number } | null>(null)
  /**
   * 包裹层（`#boxIdRef`，**没有 padding/border**）的视口 `top` 与 `height`。
   *
   * 只量这两个数就够（D-218）：滚动只需要「点的那一处占框高百分之几」。
   * 为什么量包裹层而不是原生 textarea：原生组件在部分机型上给的是「原生层坐标」，
   * 与触摸事件的 WebView 坐标不同源（`use-keyboard-avoid.ts` 也踩过这个坑）。
   * `autoHeight` 下框高就是文本总高 ⇒ `(y − top) / height` 就是文本内的相对位置。
   */
  const rectRef = React.useRef<{ top: number; height: number } | null>(null)

  /** 延时发 `reveal` 的定时器（一次点击最多一个） */
  const revealTimersRef = React.useRef<ReturnType<typeof setTimeout>[]>([])
  const clearRevealTimers = React.useCallback(() => {
    revealTimersRef.current.forEach((t) => clearTimeout(t))
    revealTimersRef.current = []
  }, [])
  React.useEffect(() => clearRevealTimers, [clearRevealTimers])

  /** 「等度量」的兜底定时器（只留一个） */
  const metricsTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearMetricsTimer = React.useCallback(() => {
    if (metricsTimerRef.current) {
      clearTimeout(metricsTimerRef.current)
      metricsTimerRef.current = null
    }
  }, [])
  React.useEffect(() => clearMetricsTimer, [clearMetricsTimer])

  /**
   * 结算这次点击：把「点在哪」换算成 `caretRatio`（框内相对高度 0~1）交给 `reveal`。
   *
   * 🔴 **⛔ 这里不许出现任何 `cursor` / `selection-*` / `focus` 的下发（D-218）。**
   *    思傅 2026-12-04 22:50 的原话：「光标第一次点击的时候落在正确的位置，然后程序将
   *    光标又重新计算了一个位置，光标又从正确位置跳到不正确的位置上」——
   *    原生本来就准，二次写才是伤害。
   *
   * 三种结局：
   * 1. 度量已到 ⇒ 排一次延时 `reveal`（`TAP_REVEAL_DELAY_MS` 后发，等键盘动画结束）；
   * 2. 度量没到 ⇒ 等它（`measureBox` 回来会再调这里），`REVEAL_METRICS_MS` 后兜底；
   * 3. 状态已经不是 `pending`（长按 / 滑动 / 被下一次点击顶掉）⇒ 什么都不做。
   */
  const settleReveal = React.useCallback(() => {
    if (!placeEnabled) return
    if (tapScrollRef.current !== "pending") return
    const rb = revealBoxRef.current
    if (!rb) {
      tapScrollRef.current = "idle"
      return
    }
    const pt = tapPointRef.current
    const rect = rectRef.current
    if (!pt || !rect || !(rect.height > 0)) {
      if (!metricsTimerRef.current) {
        metricsTimerRef.current = setTimeout(() => {
          metricsTimerRef.current = null
          if (tapScrollRef.current !== "pending") return
          tapScrollRef.current = "idle"
          tapPointRef.current = null
          // 兜底：不知道点在哪 ⇒ 交回 D-208 的「不许盲滚」口径（长框一 px 不滚）
          revealBoxRef.current?.reveal(measureSelector, {
            // D-220：键盘高度也带上，否则「整块塞得下就整块顶上去」会因为 kb=0 而失效
            ...(focusKbRef.current > 0 ? { keyboardHeight: focusKbRef.current } : null),
            // D-224：把「框下面还有一条工具条」这件事告诉 reveal，否则它会被顶到键盘底下
            ...(typeof revealBoxRef.current?.visibleHeight === "number"
              ? { visibleHeight: revealBoxRef.current.visibleHeight }
              : null),
          })
        }, REVEAL_METRICS_MS)
      }
      return
    }
    tapScrollRef.current = "done"
    tapPointRef.current = null
    clearMetricsTimer()
    /**
     * 夹到 [0,1]：点在外壳 padding 上（那里没有文字）也不能算出越界比例。
     * ⛔ 不许写死成 1 —— D-214「点哪都到末尾」已被思傅否掉（那样改不了别处的内容）。
     */
    const ratio = Math.min(1, Math.max(0, (pt.y - rect.top) / rect.height))
    clearRevealTimers()
    revealTimersRef.current.push(
      setTimeout(() => {
        const b = revealBoxRef.current
        // D-220：带上 focus 报回来的键盘高度 —— 没有它，「整块顶到键盘上方」这条不成立
        if (b) {
          b.reveal(b.selector, {
            caretRatio: ratio,
            ...(focusKbRef.current > 0 ? { keyboardHeight: focusKbRef.current } : null),
            /**
             * 🔴 D-224：`visibleHeight` 是页面扣掉工具条后的可用高（详情页
             * `textVisibleH = 可见高 − 40`）。`reveal` 用它对可见底边做让位，
             * 否则「框 + 工具条」里只有框被顶上来，工具条留在键盘下面 ⇒ 点不到 Σ。
             */
            ...(typeof b.visibleHeight === "number" ? { visibleHeight: b.visibleHeight } : null),
          })
        }
      }, TAP_REVEAL_DELAY_MS),
    )
  }, [placeEnabled, clearMetricsTimer, clearRevealTimers])

  /**
   * 量一次包裹层：`top` + `height`。异步回来存进 ref，`settleReveal` 用它。
   *
   * ⚠️ 触摸时**不要**在这里 setState —— 组件顶部那条纪律：触摸里制造渲染会打断长按选词。
   */
  const measureBox = React.useCallback(() => {
    try {
      Taro.createSelectorQuery()
        .select(`#${boxIdRef.current}`)
        .boundingClientRect((r) => {
          const o = r as { top?: number; height?: number } | null
          const top = Number(o?.top)
          const height = Number(o?.height)
          if (!Number.isFinite(top) || !Number.isFinite(height) || height <= 0) return
          rectRef.current = { top, height }
          settleReveal()
        })
        .exec()
    } catch {
      /* 量不到 ⇒ 走 REVEAL_METRICS_MS 的兜底（整框露出 / 长框不滚） */
    }
  }, [settleReveal])

  /**
   * 按下 ⇒ 记下坐标 + 复位「这次点击的滚动还没结算」。
   *
   * ⚠️ 只写 ref，一次 setState 都没有 —— 触摸里制造渲染会打断长按选词。
   */
  const handleTouchStart = React.useCallback(
    (e: { touches?: Array<{ clientX?: number; clientY?: number }> } & Record<string, unknown>) => {
      if (!placeEnabled) return
      const t = e?.touches?.[0]
      const cx = Number(t?.clientX)
      const cy = Number(t?.clientY)
      const pt = Number.isFinite(cx) && Number.isFinite(cy) ? { x: cx, y: cy } : null
      touchStartPtRef.current = pt
      // 这就是「点在哪」：`settleReveal` 会拿它换算滚动比例；用一次即作废
      tapPointRef.current = pt
      tapAtRef.current = Date.now()
      longPressRef.current = false
      tapScrollRef.current = "pending"
      /**
       * 🔴 必须作废旧矩形再量。
       *
       * 上一次点击会让页面滚一段（把点的那一段顶到键盘上方），而 `rectRef` 是**滚之前**量的。
       * 直接拿它换算 `y = clientY − rect.top` 会整体偏掉那段滚动量。
       * 这是 D-215 实测出来的机制，D-218 原样保留（滚动比例吃的是同一个坐标系）。
       */
      rectRef.current = null
      clearRevealTimers()
      measureBox()
    },
    [placeEnabled, measureBox, clearRevealTimers],
  )

  /**
   * 抬手 ⇒ 结算滚动。三个判断缺一不可：
   * 1. **长按不插手**：系统选词 / 放大镜正在进行，滚一下就把正在选的文字推出去了；
   * 2. **划动不算点击**：手指压在框上滑着看内容（超过 10px）时不滚 —— 用户正在看的地方会被推走；
   * 3. 都通过才交给 `settleReveal`（它负责等度量，并有 `REVEAL_METRICS_MS` 兜底）。
   */
  const handleTouchEnd = React.useCallback(
    (e: { changedTouches?: Array<{ clientX?: number; clientY?: number }> } & Record<string, unknown>) => {
      if (!placeEnabled) return
      if (longPressRef.current) {
        tapScrollRef.current = "idle"
        tapPointRef.current = null
        return
      }
      const t = e?.changedTouches?.[0]
      const s = touchStartPtRef.current
      touchStartPtRef.current = null
      if (t && s) {
        const dx = Math.abs((Number(t.clientX) || 0) - s.x)
        const dy = Math.abs((Number(t.clientY) || 0) - s.y)
        if (dx > TAP_MOVE_TOLERANCE || dy > TAP_MOVE_TOLERANCE) {
          tapScrollRef.current = "idle"
          tapPointRef.current = null
          return
        }
      }
      settleReveal()
    },
    [placeEnabled, settleReveal],
  )

  /** 长按：交给系统选词 / 放大镜，本次点击不滚 */
  const handleLongPress = React.useCallback(() => {
    if (!placeEnabled) return
    longPressRef.current = true
    tapScrollRef.current = "idle"
    tapPointRef.current = null
  }, [placeEnabled])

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

  const handleFocus = React.useCallback(
    (e: unknown) => {
      focusRef.current = true
      onFocus?.(e as never)

      /**
       * 🔴 **D-220：`bindfocus` 的 `detail.height` 就是键盘高度**（微信官方文档口径）。
       *
       * 这是唯一**同步**可用的键盘高度：`onKeyboardHeightChange` 在 iOS 上常常晚于聚焦、
       * 甚至整页都不触发。拿不到它的时候 `keyboardHeight = 0` ⇒ `visibleBottom = 屏幕高`
       * ⇒ 公式认定「框在屏幕内、不用滚」⇒ **一动不动**，表现就是思傅 2026-12-05 报的
       * 「iOS 下软键盘弹出后会覆盖住文本框的一部分内容」。
       *
       * ⚠️ 取返回值里可能是 `0`（安卓不报 / 键盘未弹），那就回到 hook 自己的实时值，
       *    所以这里只在 `> 0` 时才放进 opts（传 0 会盖掉 hook 后来拿到的真值）。
       */
      const kbFromFocus = Math.round(Number((e as { detail?: { height?: number } })?.detail?.height) || 0)
      if (kbFromFocus > 0) {
        focusKbRef.current = kbFromFocus
        /**
         * 🔴 **D-221：写回 hook 的状态**（页面透传的 `reportKeyboardHeight`）。
         * 不回写 = `bottomPadding` 永远缺键盘高度 = `scrollTop` 被钳制 = 滚不动。
         */
        revealBoxRef.current?.reportKeyboardHeight?.(kbFromFocus)
      }
      const revealOpts = {
        ...(kbFromFocus > 0 ? { keyboardHeight: kbFromFocus } : null),
        // D-224：带上页面扣掉工具条后的可用高，`reveal` 据此给可见底边让位
        ...(typeof revealBoxRef.current?.visibleHeight === "number"
          ? { visibleHeight: revealBoxRef.current.visibleHeight }
          : null),
      }

      /* ---------- 聚焦后的键盘避让（D-218：只滚动，⛔ 一个字节都不写给光标） ---------- */
      const rb = revealBoxRef.current
      if (rb) {
        if (!placeEnabled) {
          // 安卓 / 没带 revealBox：与改动前**逐字节一致**，页面原来怎么调就怎么调
          rb.reveal(measureSelector)
        } else if (tapScrollRef.current === "pending") {
          /**
           * 用户「点」出来的聚焦，且度量还没到：focus 可能比 touchend 先到（iOS 上两种顺序
           * 都见过）。滚动由 `settleReveal` 统一发（带点击比例），⛔ 这里不要自己再滚一次。
           */
        } else if (tapScrollRef.current === "done" && Date.now() - tapAtRef.current < TAP_WINDOW_MS) {
          // 本次点击的 reveal 已经排上（只是还没发出去）：⛔ 不许滚第二下
        } else {
          /**
           * 程序化聚焦（页面 `focus` 属性 / `useCaret` 回焦）或手势不是点击：
           * 只按 D-208 的安全口径把框顶进可见区 —— 长框一 px 不滚，短框顶到键盘上方。
           */
          rb.reveal(measureSelector, revealOpts)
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
              /**
               * 🔴 **D-225：限高的第二条判定源 —— 聚焦后量一次实际框高。**
               *
               * 唯一判定源是 `onLineChange` 的 `detail.height`（D-220），但它有两个前提：
               * ① `bindlinechange` 真的派发（`auto-height` 关闭时不派发）；
               * ② 上报的 `height` 是**内容高度**。
               * 思傅 2026-12-06 报「滑动范围不会限制在文本框内」⇒ 真机上 `capped` 没有变成
               * `true`（框一直随内容长高，滑动自然落回页面）。这里补一条不依赖事件口径的
               * 判定：聚焦后直接量包裹层 —— `autoHeight` 时它的高度就是内容高度。
               * 量到「超过上限」就锁，和 `handleLineChange` 是**同一判据的两个来源**，
               * 不会互相打架（都只往 `true` 走，放开仍只由 `handleLineChange` 的滞回负责）。
               */
              if (capHRef.current > 0 && h > capHRef.current) setCapped(true)
            })
            .exec()
        } catch {
          /* 量高度失败：靠 lineChange 那条路，仍未拿到就等同修改前 */
        }
      }, 0)
    },
    [onFocus, placeEnabled],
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
   *
   * 🔴 D-218：这里**只管高度地板**。以前顺手用 `lineCount` 反算「原生真实行高」
   *    （D-216 / D-217）去校准「坐标 → 字符索引」—— 那套换算已整段删除，`lineCount`
   *    不再参与任何判断（继续留着只会诱使下一个人再去算一次光标位置）。
   *
   *    两个事实仍然要记住，⛔ 别再踩：`detail` 里只有 `height` / `heightRpx` / `lineCount`，
   *    **没有 `lineHeight` 字段**；而 `autoHeight` + `minHeight` 时 `height` 报的是
   *    minHeight 而不是内容高度（4 行内容 + minHeight 128 ⇒ 反算 32px 的假行高，
   *    真实 CoreText 行高只有约 22.4px）。
   */
  const handleLineChange = React.useCallback(
    (e: { detail?: { height?: number; lineCount?: number } } & Record<string, unknown>) => {
      const h = Math.round(Number(e?.detail?.height) || 0)
      if (h > 0) {
        /**
         * 🔴 **D-220：越过上限就锁高（框内滚动），回落到「上限 − 24」才放开。**
         *
         * 滞回是必须的：内容刚好卡在 `maxHeight` 附近时，每多一个字都切换一次状态 ⇒
         * 每次都给原生 textarea 一次 `setData` ⇒ 光标被打断。给 24px（约一行）的死区，
         * 让它在边界上不会来回抖。
         *
         * ⚠️ 这里只做「内容 → 高度」的判断，**不看是否聚焦**：跟着聚焦切换会让页面上下跳，
         *    并且聚焦那一刻动原生节点正是 D-210 明令禁止的（iOS 会把光标重置）。
         */
        if (capH > 0) {
          if (h > capH) setCapped(true)
          else if (h < capH - LOCK_RELEASE_SLACK) setCapped(false)
        }
        /**
         * 地板只在「没被限高」时才有意义：限高时包裹层写的是 `height`，
         * CSS 里 `min-height` 会压过 `height`（同时给出等于没锁），所以两条互斥。
         */
        const overCap = capH > 0 && h > capH
        if (focusRef.current && !overCap) setLockMin((prev) => (prev == null || h > prev ? h : prev))
        else seenHRef.current = h
      }
      onLineChange?.(e as never)
    },
    [onLineChange, capH],
  )

  const handleBlur = React.useCallback(
    (e: unknown) => {
      focusRef.current = false
      // 真失焦：这次点击的滚动请求、点击坐标与地板全部复位
      clearRevealTimers()
      clearMetricsTimer()
      tapScrollRef.current = "idle"
      // 上次聚焦的键盘高度不许带到下一次（中间可能换过页面/旋转过屏幕）
      focusKbRef.current = 0
      /**
       * 🔴 **D-221：键盘收起，hook 里的键盘高度也要跟着归零。**
       * 不归零的话 `bottomPadding` 会永远多出「一个键盘高」的空白，
       * 页面能一直滚到那片空白里；而且下次算可见区时会把已经收起的键盘又减一遍。
       */
      revealBoxRef.current?.reportKeyboardHeight?.(0)
      // 上一次点击的坐标不要留到下一次聚焦（那时页面可能已经滚过）
      tapPointRef.current = null
      touchStartPtRef.current = null
      rectRef.current = null
      longPressRef.current = false
      tapAtRef.current = 0
      // 失焦解除高度地板：框收拢回真实内容高度（编辑已结束，收拢不影响手感）
      setLockMin(null)
      seenHRef.current = 0
      onBlur?.(e as never)
    },
    [onBlur, clearRevealTimers, clearMetricsTimer],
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
   * 🔴 D-218：这里原来有一支「页面给了 `cursor` ⇒ 跟着改我们的 `iosSel`」的 effect。
   * 已经整段删除 —— 本组件不再持有任何选区概念，页面要定位就让它走 `cursor` 属性本身
   * （下面 `cursorProp` 那条通道），⛔ 不许再出现第二条通道互相打架。
   */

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
    /**
     * 🔴 **D-220：锁高时，内层与包裹层必须写同一个数值。**
     *
     * D-209「最后一行半行浮在框外」的成因是 `height` **只给了内层**：壳是 `border-box`
     * 且带 `px-3 py-2` + 1px 边框，内容盒比 `height` 矮 26px，内层于是画到包裹层下方。
     * 这里 `cappedH` 同时给两层（见 `boxStyle`），高度恒等 ⇒ 不可能溢出。
     *
     * ⛔ 这一支**不许再有 `minHeight`**：CSS 里 `min-height` 优先级高于 `height`，
     * 同时给出等于没锁住（框还是会被内容撑开）。
     *
     * ⚠️ 与之配套，渲染处必须把原生的 `auto-height` 也关掉
     * （`{...(cappedH > 0 ? { autoHeight: false } : undefined)}`，且必须写在 `{...rest}`
     * **之后**，否则会被调用方的 `autoHeight: true` 盖回来）：微信里 `auto-height`
     * 开着时写 `height` **不生效**，框会被内容继续撑开 ⇒ 锁不住 ⇒ 滑动又回到页面上。
     */
    if (cappedH > 0) return { width: "100%", alignSelf: "stretch", height: cappedH }
    const baseMin = typeof css.minHeight === "number" ? css.minHeight : undefined
    if (autoHeight) return { width: "100%", alignSelf: "stretch", ...(baseMin ? { minHeight: baseMin } : null) }
    return {
      width: "100%",
      alignSelf: "stretch",
      ...(css.height ? { height: css.height } : null),
      ...(baseMin ? { minHeight: baseMin } : null),
    }
  }, [style, autoHeight, cappedH])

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
  const boxStyle = React.useMemo<React.CSSProperties>(() => {
    /**
     * 🔴 **D-220：锁高时这一层写 `height`，与内层同值。**
     *
     * 这一支是 D-209「⛔ 别传 height」的**显式例外**，理由写在类型定义里：
     * 那次的问题是两层数值不一致（只给内层），这里是两层恒等，不会溢出。
     * 而且锁高时**不能**再叠 `lockMin`（`min-height` 会压过 `height`）。
     */
    if (cappedH > 0) return { width: "100%", height: cappedH }
    return applyHeightFloor({ width: "100%" }, lockMin)
  }, [lockMin, cappedH])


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
      {...(placeEnabled
        ? {
            /* 触摸三件套只在「iOS + 传了 revealBox」时挂上：安卓一个监听器都不加（D-218） */
            onTouchStart: handleTouchStart as never,
            onTouchEnd: handleTouchEnd as never,
            onLongPress: handleLongPress as never,
          }
        : undefined)}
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
        adjustPosition={adjustPositionProp}
        /**
         * 🔴 D-224：`holdKeyboard` **只在调用方显式传了布尔值**时才下发。
         * D-219 那套「iOS + revealBox 自动开」已经撤掉（官方语义够不着滑动，且会把
         * 焦点留在原处、妨害「先收键盘再插符号」），详见 `holdKeyboardProp`。
         */
        {...(holdKeyboardProp ? { holdKeyboard: true } : undefined)}
        disableDefaultPadding={disableDefaultPadding}
        /**
         * ⚠️ `value` 必须**一直出现**（非受控调用方则整键不出现）。
         * 省掉这个键 = Taro 下发 `value: null` = 清空用户刚打的字。
         * `displayValue` 优先取输入事件里记下的最新文本，见上。
         */
        {...(typeof displayValue === "string" ? { value: displayValue } : undefined)}
        /**
         * `cursor` 只走**页面**这一条通道（插数学符号 / OCR 回填 / 清空后定位）。
         *
         * 🔴 D-218：⛔ 不许再下发 `selection-start/end`，也⛔ 不许再造 `focus: false` 边沿。
         * iOS 原生的点击定位本来就是准的（思傅 2026-12-04 22:50 亲眼看到「先落在正确位置」），
         * 二次写只会把它从正确位置挪到不正确的位置，而且越往下错得越多。
         */
        {...(cursorProp !== null ? { cursor: cursorProp } : undefined)}
        /**
         * ⚠️ 只在确实要聚焦时下发 `focus: true`。`false` 在微信里是**强制收键盘**，
         *    打字期间下发一次就"一打字就退出输入"⇒ 全组件⛔ 不出现 `focus: false`。
         */
        {...(focusProp ? { focus: true } : undefined)}
        onInput={handleInput as never}
        onFocus={handleFocus as never}
        onBlur={handleBlur as never}
        onLineChange={handleLineChange as never}
        className={INNER_CLASS}
        placeholderClass="text-muted-foreground"
        style={innerStyle}
        {...rest}
        {...(cappedH > 0 ? { autoHeight: false } : undefined)}
      />
      </View>
    </View>
  )
})

Textarea.displayName = "Textarea"

export { Textarea }
