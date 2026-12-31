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
import {
  computeCaretCenterDelta,
  computeSwitchCaretDelta,
  computeTypingKeepVisibleDelta,
  scalePanelCaretOffset,
} from './scroll-reveal'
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

/**
 * 键盘态固定栏高度（px），与 `symbol-dock.tsx` 渲染高度一致。
 * 🔴 D-367：原生 `<textarea>` 不知道这条 fixed 工具栏的存在——它只按 `cursorSpacing` 避开「键盘顶」。
 */
/** D-371 临时：黑匣子埋点（由详情页诊断组件注入 globalThis.__gkTrace；未注入时静默跳过） */
function tr(tag: string, data?: unknown): void {
  try {
    const f = (globalThis as unknown as { __gkTrace?: (tag: string, data?: unknown) => void }).__gkTrace
    if (typeof f === 'function') f(tag, data)
  } catch { /* 诊断绝不影响业务 */ }
}

export const DOCK_ACCESSORY_HEIGHT = 46
/** D-367：光标行底与固定工具栏上沿之间额外保留的安全间距（px，约一行多一点） */
export const DOCK_KEYBOARD_CURSOR_GAP = 28
/**
 * 🔴 D-367：键盘态传给 `<Textarea>` 的 `cursorSpacing`（px，从**键盘顶**算起）。
 *
 * 根因（思傅 2026-12-30 复测 `2026.12.30.5`：「文本框某些位置回车/删除屏幕跳一下，跳完有时回到原位、有时回不去，
 * 这些位置无论怎么回车删除都不跳，像两个功能模块」）：
 *  - `ui/Textarea` 默认 `cursorSpacing = 24`：原生微信认为光标行底离**键盘顶**有 24px 就是安全区，不再自动滚动。
 *  - 但键盘顶上方盖着一条 **46px 高的固定工具栏**（`DOCK_ACCESSORY_HEIGHT`，bottom = 键盘高）——原生不知道它！
 *  - 于是「键盘顶 +24px ~ +70px」这一段同时是【原生的安全区】和【我们的工具栏遮挡区】：光标落进这段时，原生觉得安全
 *    不托底，人眼却看不见光标；一回车/删除光标越过 24px 线，原生突然大位移拽动外层 `<scroll-view>`（这就是「第一跳」），
 *    随后 JS 的回车守卫又在 120~840ms 把屏幕往 baseTop 反向拉回（这是「跳完又跳回去」）。
 *    拉不拉得回去全凭 48px 阈值死区与 450ms 程序护栏是否撞上 ⇒ 同一文本框出现「时灵时不灵、像两套模块」。
 *
 * 修法：把原生 `cursorSpacing` 抬到 **固定栏高 46 + 栏顶余量 28 = 74px**（自键盘顶算起，不加底部安全区），让原生的安全底边一次性
 * 对齐到「固定工具栏上方 28px」，并**彻底废除 JS 事后拉回 baseTop 的回车守卫**（消除「先让原生跳、再拉回」的双跳）。
 * `ui/textarea.tsx` 本身已支持外部传 `cursorSpacing` 覆盖默认值 ⇒ **组件 0 改动**。
 */
export function computeKeyboardCursorSpacing(): number {
  return DOCK_ACCESSORY_HEIGHT + DOCK_KEYBOARD_CURSOR_GAP
}
/** 面板态点文本框调整光标后，等待 blur 兜底的时长 */
export const REPOSITION_BLUR_WAIT_MS = 450
/** 定位居中滚动等待键盘动画结束的延迟 */
export const KEYBOARD_CENTER_DELAY_MS = 360
/**
 * 🔴 D-372（真机黑匣子 `2026.12.31.2` 日志 + 思傅复测）：点文本框后「屏幕直接跳到文本框最开头」。
 * 日志实证（LOG: 102742 `kb.scroll 1535` → 102791 `kb.scroll 77.4`，均 `u0 p0` 无 JS 指令；每轮 focusAt 后都复现）：
 * 原生聚焦会对超长 autoHeight textarea 做 scrollIntoView 把**框顶**对齐视口顶（77.4＝文本框起点），
 * 随后才滚到光标处；而 D-353 的居中口径拿「触点屏幕Y」当光标当前屏幕Y ——
 * 页面已被原生滚走时这个值已过时（触点行其实被推到了屏幕外几千 px），算出的 dy 近似 0 ⇒ 永远停在框首。
 * 并且原生那串自动滚动就发生在用户触点之后，`useKeyboardAvoid.onScroll` 会把它记成「用户滚动」，
 * 非 force 的 `scrollBy` 被让路屏蔽 ⇒ 居中滚动根本发不出去。
 * 现在：① 触点时记下当时滚动位（`tapScrollTopRef`）；② 居中时把触点行换算成
 * `当前屏幕Y = 触点屏幕Y + (触点时滚动位 − 当前原生滚动位)`（触点行的内容坐标稳定，不是行高估算）；
 * ③ 首拍用 `force` 写入；④ 延后 `KEYBOARD_CENTER_VERIFY_MS` 再量一拍（原生聚焦自动滚动持续到 +470ms）：
 *    仍在带内（|dy|<12）一 px 不写，偏了才补最后一次，写完收工。
 */
export const KEYBOARD_CENTER_VERIFY_MS = 480
/**
 * 🔴 D-376（思傅 31.6 真机回执 + `gk-trace-12-31-150122.txt`）：
 * ① 键盘弹出的瞬间原生 ScrollView 会把滚动位甩回 0（20/20 次 `kb.scroll {"top":0}` 紧跟 `ta.focus`）；
 *    多数时候原生自己会再滚回原位，但有 6 次停在 0 —— 而旧 `computeCaretCenterDelta` 在「框顶已落到
 *    可见带下方」时把可见带夹成 0 高、返回 dy=0（日志 `reveal.center {top:428, dy:0}` +
 *    `reveal.done {writes:0}`）⇒ 页面停在顶部、光标其实在下面（回执：「回到文本框顶部，回车还在下部」）。
 *    修法：`scroll-reveal.ts` 让可见带不再被 boxTop 夹没；`revealBoxReveal` 无 dock 触点时退回容器层真实触点。
 * ② 面板打开时若光标位未知（新进页面只点过框没打字：`live<0` ⇒ `position()` 退回 `len` 末尾），
 *    面板会开在文本最底部（回执 A3 三次都如此）；而原生失焦带回的 `blur.detail.cursor` 本可提供真位，
 *    却因为面板态会卸载原生 Textarea 而丢掉 ⇒ 先 detach 等 blur（≤ 本窗口）再开。
 */
export const OPEN_BLUR_WAIT_MS = 180
/** D-376：距最近一次点按文本框多久以内才认为「有按压可等 blur 带回光标」 */
export const OPEN_BLUR_TAP_WINDOW_MS = 3600
/**
 * 🔴 D-375（思傅对 `2026.12.31.4/.5` 复测：「A1~A5 各测试有时正常有时不正常，完全靠运气」+「点文本框仍跳到框顶」）：
 * 真机日志（`12-31 10:48 · 49e6ae7`，LOG 122219→122496）显示原生聚焦后连滚 `1535→77.4→1131.2→2115.2→1131.2`
 * （持续 ~470ms，中途还有 169ms 的静默空隙），而 JS 侧都是「固定延迟 + 单次测量 + 单次写入」：
 * 量在原生滚动中途 ⇒ 拿瞬时几何算出错位位移；写完原生又跳一次 ⇒ 从此没人复核。落点成不成功全看
 * 那一拍是否恰好落在原生静默期 ⇒ 「靠运气」。D-375 改为**静置门控 + 有界复核闭环**：
 * ① 只有原生 `getLastScrollAt()` 距现在 ≥ `SCROLL_SETTLE_QUIET_MS` 才量（量的是落定几何）；
 * ② 每次写后（或首次量到带内）隔 `KEYBOARD_CENTER_VERIFY_MS` 复核一拍：仍在带内两次才算收敛；
 *    又被原生拽走（drift≠0）才补写；写入封顶 `KEYBOARD_CENTER_MAX_WRITES`、总时长封顶
 *    `KEYBOARD_CENTER_DEADLINE_MS`，碰屏 / 打字 / 开面板 / 失焦立即停 ⇒ 不轮回、不与手指抢。
 * ③ 触点行当前屏幕Y 不再 clamp 到 0（被推到屏外时负数才是真位置，clamp 会让收敛慢几拍）。
 */
/** D-375：切换/居中类校正共用的「原生静置窗」（距最后一次 onScroll ≥ 此值才认为落定） */
export const SCROLL_SETTLE_QUIET_MS = 200
/** D-375：点框居中闭环封顶（总时长 / 静默期轮询间隔 / 最多写入次数） */
export const KEYBOARD_CENTER_DEADLINE_MS = 2400
export const KEYBOARD_CENTER_POLL_MS = 80
export const KEYBOARD_CENTER_MAX_WRITES = 2
/** 打字防遮挡节流间隔 */
const TYPING_GUARD_THROTTLE_MS = 180
/** D-363：安卓换行后原生容器还会自己再滚一下，等它稳定再补拍一次（只在盒底仍是光标行底时用） */
const TYPING_SETTLE_PROBE_MS = 320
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

/**
 * 🔴 D-363（2026-12-30，思傅复测 `2026.12.29.11`：「⌨ 系统键盘 ⇄ 数学符号」切换后页面不在光标原位附近）：
 * 切换态本身不做任何滚动（D-362 口径），但**换完以后**必须把光标那一行放回可见带里。
 * 两条延迟都是「等该出现的节点/键盘出现」，之后**只量一次真实元素位置**（⛔ 不估算行高、⛔ 不反算像素坐标）：
 *  - 切到面板：面板态的光标就是格池里那个真实色条格，量它的 `boundingClientRect().top` 即光标行真实位置；
 *  - 切回键盘：原生 textarea 拿不到光标坐标（D-218 定论），于是在**换走之前**实测「光标格相对文本框上沿的
 *    偏移」，换回来后再实测文本框位置，把同一个偏移平移过去（同一份文字、同一个容器内的相对量，
 *    不是行高×行号的估算）。
 */
const PANEL_CARET_CORRECT_DELAYS_MS = [180, 360, 600]
/**
 * 🔴 D-370：切回系统键盘后的单次校正节拍（替代 D-365~D-366 的 5 拍强推）。
 * - FIRST：等 120ms 回焦 + 键盘动画 + 原生聚焦自动回正落定后才开始量；
 * - POLL：用量前只做无副作用的就绪复查（快照/键盘高/新框高度未就绪就过 80ms 再看）；
 * - DEADLINE：超过 2.5s 仍未就绪或已写过 ⇒ 放弃，绝不补拍；
 * - 单次写入 = 永不与原生/自己打架（旧多拍 force 写入是「切回后上下来回跳」的直接来源）。
 * 🔴 D-372（真机黑匣子 `2026.12.31.2` 日志）：切回后原生会自己连滚 `…→1535→77.4→(键盘回)→1525.1→2619.5→1525.1`，
 * 到 +651ms 才稳定（LOG: 103054）。旧的 420ms 首查若当场量到的是未落定的几何会算错，故首查推迟到原生落定之后。
 */
export const KEYBOARD_CARET_CORRECT_FIRST_MS = 720
export const KEYBOARD_CARET_CORRECT_POLL_MS = 80
export const KEYBOARD_CARET_CORRECT_DEADLINE_MS = 2500
/**
 * D-375：切回键盘校正的「有界复核」——首查在原生静置后量；写完（或首次量到带内）隔该间隔复核一拍：
 * 带内确认一次才收工；又被原生拽走才补写，写入封顶 `KEYBOARD_SWAP_MAX_WRITES`（2 次），不轮回。
 */
export const KEYBOARD_SWAP_VERIFY_MS = 360
export const KEYBOARD_SWAP_MAX_WRITES = 2
/** 原生框实测高度 < 面板框高 × 该比例 ⇒ 判为 autoHeight 尚未落定，只等不写 */
export const SWITCH_NATIVE_MIN_HEIGHT_RATIO = 0.4
/** 估算位移 |dy| > max(120, 原生框高 × 该比例) ⇒ 判为估算失真，宁可不滚也不猛跳 */
export const SWITCH_MAX_CORRECT_PX_RATIO = 0.8
/** D-368：键盘态固定工具栏与面板固定层的稳定 class 选择器（每页同时最多各有一个可见实例） */
export const DOCK_ACCESSORY_BAR_SELECTOR = '.gk-dock-accessory-bar'
export const DOCK_PANEL_LAYER_SELECTOR = '.gk-dock-panel-layer'
/** 切换校正只在快照仍然新鲜时执行；超时或用户已自己滑动 ⇒ 一 px 不动 */
const SWAP_CORRECT_FRESH_MS = 2500
/**
 * 🔴 D-372（真机黑匣子 `2026.12.31.2` 日志取证）：回车/删除后的「单次回锚」。
 * 日志实测：换行分支零 JS 滚动时，原生在 `bindinput` 后 ~45ms 把 scroll-view 向上拽走
 * （LOG: 59419 1490.6→1287、66849 1510.1→1321、72457 1412.2→1355.8、83706 1631.4→1458.9、
 * 89458 1873.3→1492.8；全部 `p=0/u=0` 无 JS 指令），所以 D-367「只许原生一个所有者」的前提不成立。
 * 现在：换行/删除后延迟 `JUMP_RESTORE_DELAY_MS` 读一次原生位置，若它被向上拽走（比段首锚点小
 * 超过 `JUMP_RESTORE_TOLERANCE_PX`）就 `scrollTo(锚点)` 拉回——每轮只读一次、只写一次，无多拍轮询。
 */
export const JUMP_RESTORE_DELAY_MS = 110
export const JUMP_RESTORE_TOLERANCE_PX = 8
/**
 * D-375：回车/删除回锚的「有界复核」——首拍仍 110ms；若写完原生又拽走（或仍在滚，等 `SCROLL_SETTLE_QUIET_MS`
 * 静置后再判），`JUMP_RESTORE_VERIFY_MS` 后复核一拍，仍被向上拽走才补写；封顶 `JUMP_RESTORE_MAX_WRITES`(2)，
 * 总时长 `JUMP_RESTORE_DEADLINE_MS` 封顶；连按时沿用同一锚点（`jumpRestoreAnchorRef`）。
 */
export const JUMP_RESTORE_VERIFY_MS = 140
export const JUMP_RESTORE_RETRY_MS = 70
export const JUMP_RESTORE_MAX_WRITES = 2
export const JUMP_RESTORE_DEADLINE_MS = 800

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
  /** D-367：键盘态原生 `cursorSpacing`（含固定工具栏高 + 栏顶余量），传给 `<Textarea cursorSpacing>` */
  keyboardCursorSpacing: number
  insertSymbol: (snippet: string) => void
  deleteInPanel: () => void
  newlineInPanel: () => void
  nudgeInPanel: (dir: -1 | 1) => void
  /** D-357：面板态自绘文本视图里点字符 token 选锚点（纯状态更新，零聚焦/零键盘动作） */
  selectPanelPos: (pos: number) => void
  /**
   * D-363：交给 `<DockPanelEditor caretSelectorRef>` 的 ref —— 面板态把「当前光标格的元素选择器」
   * 写回这里（如 `#dke7f3ab12-35`），供切换态后**实测**光标行位置做一次性视口校正。
   */
  panelCaretSelectorRef: { current: string | null }
  /** D-365：面板根节点壳选择器（由 <DockPanelEditor boxSelectorRef> 写入），切回键盘前测相对偏移用（面板态必挂载） */
  panelBoxSelectorRef: { current: string | null }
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
  /** D-366：页面在面板/原生两态都挂载的稳定外层框选择器（如 #question-box），键盘侧查询兜底 */
  stableBoxSelector?: string
  kb: Pick<
    KeyboardAvoid,
    'keyboardHeight' | 'reportBottomOverlay' | 'reportKeyboardHeight' | 'cancelReveal' | 'scrollBy'
  > &
    Partial<Pick<KeyboardAvoid, 'markUserTouch' | 'getUserTouchAt' | 'getScrollTop' | 'scrollTo' | 'getNativeScrollTop' | 'getPreBurstScrollTop' | 'getLastScrollAt' | 'getUserTouchInfo'>>
}

/** 切回键盘后保留底部 overlay 的桥接窗口（等真实 keyboardHeight 接上再归零） */
export const DOCK_TO_KEYBOARD_BRIDGE_MS = 450
/**
 * 🔴 D-370：桥接窗口到点时若键盘高仍未回报（focused 且 keyboardHeight==0），⛔ 不能清零底部占位
 * （会让 bottomPadding 骤降几百 px、原生 scrollTop 被钳制 ⇒ 视口跳回文本框上方/最开头）。
 * 每 OVERLAY_RELEASE_RETRY_MS 复查一次，最多 OVERLAY_RELEASE_MAX_RETRY 次后兜底归零。
 */
export const OVERLAY_RELEASE_RETRY_MS = 250
export const OVERLAY_RELEASE_MAX_RETRY = 6

/** D-366：切回键盘前「先异步实测偏移、后卸载面板」的兜底超时（ms），到点未回调也必须完成切换 */
export const PRE_SWAP_CAPTURE_TIMEOUT_MS = 60
/**
 * 🔴 D-373（思傅 2026-12-31 对 `2026.12.31.3` 回执）：
 *   「如果你只是将光标点击在这个地方，并没有进行操作，此时再进行切换时，会回到之前操作过的地方」
 * 根因：面板点字（`selectPanelPos` → `commitPanelPos`）会作废缓存快照并重排拍点，但真机面板 2000+ 节点时
 * SelectorQuery ~380ms 才回来（LOG: 97145 dock.open → 98406 kb.by），点完字立刻切回键盘时缓存还是空的；
 * 旧口径缓存缺失仍只给 60ms 兜底 ⇒ 必超时 ⇒ snap=null ⇒ 键盘侧 0 校正 ⇒ 视口停在上次操作（回车/删除）的位置。
 * 现在：缓存缺失时等本次实测回调——量到即按**点击处**校正；仍量不到才兜底切换（退化为不校正，不卡死）。
 * 有缓存且与当前锚点 `pos` 一致时仍走 60ms 同步快路（0 等待）。
 * 🔴 D-375：真机 `31.4` 日志（`.tmp/gk-trace-31.4.txt`）实测面板态拍点从 `dock.open` 到查询回调 **1140ms**
 * （LOG 118607 dock.open → 119747 kb.by），旧 700ms 上限仍会经常在回调到达前兜底切走 ⇒ 现场快照拿不到 ⇒
 * 视口停在上次操作处（思傅「A1~A5 有时正常有时不正常」）。等待上限提到 1100ms 并保留 60ms 快路。
 */
export const PRE_SWAP_CAPTURE_WAIT_MS = 1100
/** D-366：面板侧多拍校正在 [180,360,600] 后追加尾拍（覆盖键盘收起动画 ~350ms 后的原生二次布局落定） */
export const PANEL_CARET_CORRECT_EXTRA_DELAYS_MS = [880]
/** D-366：面板侧单轮切换校正最多写入次数（防抖动/防与手指抢屏） */
export const PANEL_CORRECT_MAX_WRITES = 3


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
  /** D-372：触点居中首拍后的单次复核定时器（只补一次，无轮询） */
  const centerVerifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-375：点框居中闭环代际令牌（clearCenterTimer 自增，作废在途选择器查询回调，防关闭后迟到写入） */
  const centerGenRef = useRef(0)
  /** D-376：两段式开面板（先失焦等 blur cursor 再开）的等待标志 / 完成回调 / 兜底定时器 / 跳过一次 / 自引用 */
  const openingWaitRef = useRef(false)
  const openWaitFinishRef = useRef<((pos?: number) => void) | null>(null)
  const openWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openWaitSkipRef = useRef(false)
  const openSymbolsRef = useRef<(() => void) | null>(null)
  /** D-375：最近一次原生输入时刻（触点后用户开始打字 ⇒ 居中闭环让路，不再与打字抢屏） */
  const lastInputAtRef = useRef(0)
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastTypingRunRef = useRef(0)
  /**
   * D-363：安卓「下部回车跳到框上部」的第二拍探针定时器。
   * 根因：微信在换行时会**自己**把容器滚一下（`adjustPosition` 已关，但换行仍会让原生重排），
   * 这一下发生在我们 16ms 探针**之后**；旧口径 `onScroll` 把它记成「用户手指滚动」⇒
   * 我们在它之后 400ms 内的校正滚动全被跳过 ⇒ 跳位修不回来。现在（`useKeyboardAvoid`）
   * 只认真实触点，这里再补一拍等原生稳定后重量盒底。
   */
  const typingSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-372：回车/删除后「原生向上跳走 ⇒ 一次回锚」定时器（每轮只一次，无轮询） */
  const jumpRestoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-375：本轮回车/删除系列的锚点（连按沿用同一锚点，不被原生拽歪的位置污染）、已写次数与截止时刻 */
  const jumpRestoreAnchorRef = useRef(0)
  const jumpRestoreWritesRef = useRef(0)
  const jumpRestoreDeadlineRef = useRef(0)
  /** D-364：回车视口锚点守卫定时器（有界三拍，回到回车前真实滚动位，不做轮询硬锁） */
  /** D-363：切换态（面板 ⇄ 键盘）后的一次性光标校正定时器与快照 */
  const swapCorrectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** D-363：面板态光标格选择器（由 `<DockPanelEditor>` 实测写回） */
  const panelCaretSelectorRef = useRef<string | null>(null)
  /** D-365：面板根节点壳选择器（DockPanelEditor 根 View 固定 id，面板态必挂载） */
  const panelBoxSelectorRef = useRef<string | null>(null)
  /** D-365：切换校正代际令牌（clearSwapCorrectTimer 自增，作废尚在途的 queryRects 回调，防关闭后迟到写入） */
  const swapCorrectGenRef = useRef(0)
  /** D-366：切回键盘「先量完再卸载」的 60ms 兜底定时器与在途标志 */
  const preSwapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const preSwapBusyRef = useRef(false)
  /**
   * D-363：切回键盘前实测到的「光标格相对文本框上沿偏移」（px）+ 采样时刻；
   * D-369：同时记住面板根壳高度 `boxHeight`，切回后按「原生框高 / 面板框高」等比换算（面板自绘排版与原生 textarea 行高不同，直接平移会偏数百 px）。
   * 🔴 D-373：还记下这次测量对应的锚点 `pos`（`posRef.current`）——快照只对同一个锚点有效；
   * 点字（只改锚点不改文本）后旧快照必须判失效，在途测量若锚点已变也不许回写（否则切换会落回上次操作处）。
   */
  const swapCaretOffsetRef = useRef<{ offset: number; boxHeight: number; at: number; pos: number } | null>(null)
  /** D-363：本次切换校正的起始时刻（用户在此之后的手指滚动 ⇒ 放弃校正，绝不与手指抢） */
  const swapCorrectAtRef = useRef(0)
  /** 程序回焦后禁止自动居中滚动的时间截止点 */
  const programmaticGuardUntilRef = useRef(0)
  /** 程序回焦后忽略迟到 blur 回声（防固定栏闪没）的时间截止点 */
  const blurEchoGraceUntilRef = useRef(0)
  /** 记录最近一次点击文本框的视口 clientY（仅用于滚动居中，⛔ 不换算字符索引） */
  const tapYRef = useRef(0)
  const tapAtRef = useRef(0)
  /** D-372：触点发生时的原生滚动位（把触点行换算回当前屏幕坐标，见 `KEYBOARD_CENTER_VERIFY_MS` 注释） */
  const tapScrollTopRef = useRef(0)
  /** D-372：触点发生时的「最近手指触摸时刻」基线（之后有新的触摸/拖动 ⇒ 判定用户在滑屏） */
  const tapTouchAtRef = useRef(0)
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
    clearTimer(centerVerifyTimerRef)
    centerGenRef.current += 1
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

  /* --------------------------------------------------------------------------------------------
   * D-363 切换态光标校正（全部基于**实测元素位置**，⛔ 估算行高、⛔ 像素反算字符索引）
   * ------------------------------------------------------------------------------------------ */

  /** 一次查询多个选择器的矩形（任一拿不到就是 null，调用方据此不滚） */
  interface BoxRect { top?: number; bottom?: number; height?: number }
  const queryRects = useCallback(
    (selectors: Array<string | null>, done: (rects: BoxRect[]) => void) => {
      const out: BoxRect[] = selectors.map(() => ({}) as BoxRect)
      try {
        const q = Taro.createSelectorQuery()
        selectors.forEach((sel, i) => {
          if (!sel) return
          q.select(sel).boundingClientRect((r: unknown) => {
            out[i] = (r as BoxRect) || ({} as BoxRect)
          })
        })
        q.exec(() => done(out))
      } catch {
        done(out)
      }
    },
    [],
  )

  /** 用户自 `at` 之后有没有真的用手指滑过滚动容器（有 ⇒ 绝不抢他的滚动） */
  const userTouchedSince = useCallback((at: number): boolean => {
    const t = kbRef.current.getUserTouchAt?.() ?? 0
    return t > at
  }, [])

  /** D-353 打字防遮挡口径（连续输入/回车时用：余量 44px，越界才轻推） */
  const typingBandDelta = useCallback((
    caretY: number | undefined,
    boxTop: number | undefined,
    occupiedHeight: number,
    accessoryHeight: number,
  ): number => {
    if (!(occupiedHeight > 0)) return 0
    if (typeof caretY !== 'number' || !Number.isFinite(caretY)) return 0
    if (typeof boxTop !== 'number' || !Number.isFinite(boxTop)) return 0
    const { winH, windowShrunk } = getWindowMetrics(occupiedHeight)
    if (!winH) return 0
    return computeTypingKeepVisibleDelta({
      caretY,
      boxTop,
      windowHeight: winH,
      keyboardHeight: occupiedHeight,
      accessoryHeight,
      windowShrunk,
    })
  }, [getWindowMetrics])

  /**
   * D-363 切换态口径（面板 ⇄ 键盘后用）：只在光标**真的看不见**时才动一 px，
   * 在带内（含正好贴着文本框首行）绝不白滚 ⇒ 不会新增「切换后页面又跳一下」。
   */
  const switchBandDelta = useCallback((
    caretY: number | undefined,
    occupiedHeight: number,
    visibleBottom?: number,
  ): number => {
    if (!(occupiedHeight > 0)) return 0
    if (typeof caretY !== 'number' || !Number.isFinite(caretY)) return 0
    const { winH, windowShrunk } = getWindowMetrics(occupiedHeight)
    if (!winH) return 0
    return computeSwitchCaretDelta({
      caretY,
      windowHeight: winH,
      occupiedHeight,
      windowShrunk,
      ...(typeof visibleBottom === 'number' && Number.isFinite(visibleBottom) ? { visibleBottom } : {}),
    })
  }, [getWindowMetrics])

  /** 清掉待执行的切换校正（同时作废在途异步矩形回调：代际自增，迟到回调一律丢弃） */
  const clearPreSwapCapture = () => {
    clearTimer(preSwapTimerRef)
    preSwapBusyRef.current = false
  }

  const clearSwapCorrectTimer = () => {
    clearTimer(swapCorrectTimerRef)
    clearPreSwapCapture()
    swapCorrectGenRef.current += 1
  }

  /**
   * D-365：切到面板后按实测光标格位置做视口校正（有界多拍兜底：180/360/600ms）。
   * 根因修复：旧实现只有 180ms 单拍，且无谓地要求 boxSel（ui/Textarea 内部选择器）非空才跑；
   * 一旦 180ms 时光标格选择器/矩形尚未就绪就直接放弃。现在只要拿到真实光标格 top 就算准一次
   * （带内 dy=0 一 px 不动；越界 scrollBy 一次）并结束，拿不到则有限重试，绝不无限轮询。
   */
  const schedulePanelCaretCorrect = useCallback(() => {
    clearTimer(swapCorrectTimerRef)
    clearPreSwapCapture()
    const gen = ++swapCorrectGenRef.current
    swapCorrectAtRef.current = Date.now()
    // D-366：旧口径第一拍量到有效矩形就提前收工，键盘收起动画（250~350ms）中的 180ms 拍点量完就再没人核对；
    // 现在跑完 180/360/600/880ms 全部拍点（闭环复核，带内 dy=0 不写，越界 scrollBy force 写），最多 PANEL_CORRECT_MAX_WRITES 次。
    const delays = [...PANEL_CARET_CORRECT_DELAYS_MS, ...PANEL_CARET_CORRECT_EXTRA_DELAYS_MS]
    let beat = 0
    let writes = 0
    const runBeat = () => {
      if (beat >= delays.length) {
        swapCorrectTimerRef.current = null
        return
      }
      const delay = beat === 0 ? delays[0] : delays[beat] - delays[beat - 1]
      beat += 1
      swapCorrectTimerRef.current = setTimeout(() => {
        swapCorrectTimerRef.current = null
        if (gen !== swapCorrectGenRef.current || !openRef.current) return
        if (Date.now() - swapCorrectAtRef.current > SWAP_CORRECT_FRESH_MS) return
        if (userTouchedSince(swapCorrectAtRef.current)) return
        const sel = panelCaretSelectorRef.current
        if (!sel) { runBeat(); return }
        const panelH = panelHeightRef.current
        const boxSel = panelBoxSelectorRef.current
        /** D-373：这次查询量的是哪个锚点的光标格；回调回来若锚点已变（又点/又改了字）结果作废 */
        const measuredPos = posRef.current
        queryRects([sel, DOCK_PANEL_LAYER_SELECTOR, boxSel], ([caretRect, panelLayerRect, boxRect]) => {
          if (gen !== swapCorrectGenRef.current || !openRef.current) return
          if (Date.now() - swapCorrectAtRef.current > SWAP_CORRECT_FRESH_MS) return
          if (userTouchedSince(swapCorrectAtRef.current)) return
          if (posRef.current !== measuredPos) return
          if (typeof caretRect?.top === 'number' && Number.isFinite(caretRect.top)) {
            /**
             * 🔴 D-372（真机日志取证）：面板开着时顺手把「光标格相对面板根壳的偏移 + 根壳高」写进切换快照。
             * 旧实现只在 `backToKeyboard` 当场发一次 SelectorQuery、60ms 超时即放弃；真机（ALT-AL10）上
             * 面板 2000+ 节点时该查询 >60ms 必然超时 ⇒ `snap=null`（LOG: dock.back→dock.back.run 恒 60ms，
             * 5/5 轮 `dock.back.run {"snap":null}`）⇒ `scheduleKeyboardCaretCorrect` 全程只空转 tick、0 次校正。
             * 面板侧的查询（打开/编辑后 180~880ms 拍点）本就实测成功并驱动过 +539 的滚动，复用它缓存快照。
             * 🔴 D-373：快照与锚点绑定（`pos: measuredPos`），只对同一锚点有效。
             */
            const cacheTop = typeof boxRect?.top === 'number' && Number.isFinite(boxRect.top) ? boxRect.top : panelLayerRect?.top
            const cacheH =
              typeof boxRect?.height === 'number' && Number.isFinite(boxRect.height) && boxRect.height > 0 ? boxRect.height : 0
            if (typeof cacheTop === 'number' && Number.isFinite(cacheTop) && cacheH > 0) {
              swapCaretOffsetRef.current = { offset: Math.max(0, caretRect.top - cacheTop), boxHeight: cacheH, at: Date.now(), pos: measuredPos }
            }
            const panelTop = panelLayerRect?.top
            const dy = switchBandDelta(caretRect.top, panelH, panelTop)
            if (dy !== 0 && writes < PANEL_CORRECT_MAX_WRITES) {
              kbRef.current.scrollBy(dy, { force: true })
              writes += 1
            }
          }
          runBeat()
        })
      }, delay)
    }
    runBeat()
  }, [switchBandDelta, queryRects, userTouchedSince])

  /**
   * D-365：切回键盘前，实测「光标格相对面板根壳上沿的偏移」（同一份文字、同一个父槽位，非估算）。
   * 根因修复：旧实现查 boxSel = activeMeasureSelectorRef.current（ui/Textarea 内部 #gk-ta-box-*），
   * 面板态原生 Textarea 被 DockPanelEditor 整体替换卸载 ⇒ 该节点不存在 ⇒ boxRect 为空 ⇒ 快照被写成 null。
   * 现在优先用面板根壳 panelBoxSelectorRef（面板态必挂载的固定 id）；查询偶发失败时保留本会话已有快照，不清成 null。
   */
  const capturePanelCaretOffset = useCallback((onCaptured?: () => void) => {
    /**
     * 🔴 D-372：优先用面板侧拍点实测缓存的快照（同一会话内 `schedulePanelCaretCorrect` 每次查询成功都会写入，
     * 文本/锚点变化时清空重测）——真机上 60ms 内等不到 SelectorQuery 回调（LOG 实测 5/5 超时），
     * 有缓存就直接完成切换，不再把切回校正拖成死链。
     * 🔴 D-373：缓存只在**锚点一致**时可用（`cached.pos === posRef.current`）；只点光标不改字时旧快照已作废，
     * 必须走下面现场实测，由 `backToKeyboard` 的等待上限（PRE_SWAP_CAPTURE_WAIT_MS）接住。
     */
    const posAtCapture = posRef.current
    const cached = swapCaretOffsetRef.current
    if (cached && cached.boxHeight > 0 && cached.pos === posAtCapture) {
      tr('swap.cap', { cached: 1, age: Date.now() - cached.at, o: Math.round(cached.offset), bh: Math.round(cached.boxHeight) })
      onCaptured?.()
      return
    }
    const sel = panelCaretSelectorRef.current
    const boxSel = panelBoxSelectorRef.current || activeMeasureSelectorRef.current
    if (!sel || !boxSel) {
      tr('swap.cap', { cached: 0, missing: 1 })
      onCaptured?.()
      return
    }
    tr('swap.cap', { cached: 0, missing: 0, pos: posAtCapture })
    queryRects([sel, boxSel], ([caretRect, boxRect]) => {
      const c = caretRect?.top
      const b = boxRect?.top
      if (typeof c === 'number' && typeof b === 'number' && Number.isFinite(c) && Number.isFinite(b)) {
        /** D-369：同一次查询同时记住面板根壳高度（换算原生偏移的唯一比例尺，非估算）；D-373：绑定测量时的锚点 */
        const bh = typeof boxRect?.height === 'number' && Number.isFinite(boxRect.height) && boxRect.height > 0 ? boxRect.height : 0
        swapCaretOffsetRef.current = { offset: Math.max(0, c - b), boxHeight: bh, at: Date.now(), pos: posAtCapture }
      }
      onCaptured?.()
    })
  }, [queryRects])

  /**
   * 🔴 D-370：切回系统键盘后**单次**光标归位（替代 D-365~D-366 的五拍强推）。
   *
   * 思傅 2026-12-30 对 `2026.12.30.9` 的复测：数学符号 →「⌨ 系统键盘」有时落在光标上方、
   * 有时直接回到文本框最开头、中间还有一次屏幕不停上下来回跳直到手摸屏幕才停。
   * 旧实现 520/780/1040/1320/1640ms 五拍、每拍 `scrollBy(dy, {force:true})`（最多 3 次写）：
   *  - 矩形查询是异步的，上一拍刚下发的滚动还没落地，下一拍可能拿旧矩形再算一次 ⇒ 位移叠加/反向（来回跳）；
   *  - 新挂载的 autoHeight 原生框高度没长开时 `scalePanelCaretOffset` 缩放比极小 ⇒ `caretY` 落到屏幕上沿
   *    之外几百上千 px ⇒ `computeSwitchCaretDelta` 给出巨额负位移 ⇒ `scrollTo` 被钳到 0 = **直接回到最开头**；
   *  - `userTouchedSince` 一命中剩余拍全 return ⇒ 正是「手摸屏幕后才停」。
   *
   * 现口径（只写一次、写完收工，绝不补拍）：
   *  1. `KEYBOARD_CARET_CORRECT_FIRST_MS` 之后开始，只做**无副作用**的就绪复查（每 80ms，2.5s 封顶）：
   *     快照 / 键盘高 / 新框实测高（须 ≥ 面板框高 × `SWITCH_NATIVE_MIN_HEIGHT_RATIO`）任一未就绪只等不写；
   *  2. 就绪后只量一次 `box + bar`、按 D-369 等比换算算一次 `dy`；
   *  3. 带内（dy=0）或 `|dy|` 超过合理性闸门（`SWITCH_MAX_CORRECT_PX_RATIO`）⇒ 一 px 不写直接收工；
   *  4. 否则只 `scrollBy(dy, { force: true })` 一次并收工——原生若在此后自己做聚焦回正，那是最终位置，我们不再抢。
   */
  const scheduleKeyboardCaretCorrect = useCallback(() => {
    clearTimer(swapCorrectTimerRef)
    clearPreSwapCapture()
    const gen = ++swapCorrectGenRef.current
    const startAt = Date.now()
    swapCorrectAtRef.current = startAt
    const stableSel = opts.stableBoxSelector
    let finished = false
    /** D-375：已写入次数（封顶 KEYBOARD_SWAP_MAX_WRITES）与「已量到一次带内」确认位 */
    let writes = 0
    let confirmed = false
    const finish = () => {
      finished = true
      swapCorrectTimerRef.current = null
    }
    /**
     * 一次「检查」：条件没就绪只重新排下一次检查（不滚动）；就绪后量一次、越界才写、写完隔 VERIFY 复核。
     * 首查等 FIRST_MS（120ms 回焦 + 键盘动画 + 原生聚焦回正落定），之后每 POLL_MS 复查。
     * D-375：① 量之前先等原生静置（getLastScrollAt ≥ SCROLL_SETTLE_QUIET_MS）——真机原生连滚
     * `77.4→1131→2115→1131`（+470ms）中途量到的是瞬时几何，算出的 dy 必错；② 写后（或首次带内）
     * 复核一拍：带内确认一次才收工，又被拽走才补写（封顶 2 次）⇒ 不再「靠运气」也不再五拍乱推。
     */
    const armNext = (delay: number) => {
      if (finished) return
      swapCorrectTimerRef.current = setTimeout(() => {
        swapCorrectTimerRef.current = null
        tr('swap.tick', { gen, el: Date.now() - startAt })
        if (finished) return
        if (gen !== swapCorrectGenRef.current || openRef.current) return
        if (Date.now() - startAt > KEYBOARD_CARET_CORRECT_DEADLINE_MS || userTouchedSince(startAt)) {
          finish()
          return
        }
        const snap = swapCaretOffsetRef.current
        /** D-373：快照必须对应当前锚点（点字后旧快照作废；在途测量写回的是别的锚点也不能用） */
        if (!snap || snap.pos !== posRef.current) { armNext(KEYBOARD_CARET_CORRECT_POLL_MS); return }
        const kbH = kbRef.current.keyboardHeight > 0 ? kbRef.current.keyboardHeight : lastKbHRef.current
        if (!(kbH > 0)) { armNext(KEYBOARD_CARET_CORRECT_POLL_MS); return }
        const querySel = activeMeasureSelectorRef.current || stableSel
        if (!querySel) { armNext(KEYBOARD_CARET_CORRECT_POLL_MS); return }
        /** D-375：原生还在滚（距最后一次 onScroll < 静置窗）⇒ 只等不量 */
        const lastScrollAt = typeof kbRef.current.getLastScrollAt === 'function' ? kbRef.current.getLastScrollAt() : 0
        if (lastScrollAt > 0 && Date.now() - lastScrollAt < SCROLL_SETTLE_QUIET_MS) {
          armNext(KEYBOARD_CARET_CORRECT_POLL_MS)
          return
        }
        queryRects([querySel, DOCK_ACCESSORY_BAR_SELECTOR], ([box, barRect]) => {
          if (finished) return
          if (gen !== swapCorrectGenRef.current || openRef.current) return
          if (Date.now() - startAt > KEYBOARD_CARET_CORRECT_DEADLINE_MS || userTouchedSince(startAt)) {
            finish()
            return
          }
          const top = box?.top
          const rawH = typeof box?.height === 'number' && Number.isFinite(box.height) ? box.height : 0
          const refH = typeof snap.boxHeight === 'number' && snap.boxHeight > 0 ? snap.boxHeight : 0
          tr('swap.q', { top: Math.round(Number(top ?? -1)), rawH: Math.round(rawH), refH: Math.round(refH), kbH: kbRef.current.keyboardHeight })
          /** 新挂载原生框尚未挂上 / autoHeight 尚未长开 ⇒ 只等不写（偏小高度会把光标估到屏幕上沿之外） */
          if (
            typeof top !== 'number' ||
            !Number.isFinite(top) ||
            !(rawH > 24) ||
            (refH > 0 && rawH < refH * SWITCH_NATIVE_MIN_HEIGHT_RATIO)
          ) {
            armNext(KEYBOARD_CARET_CORRECT_POLL_MS)
            return
          }
          const scaled = scalePanelCaretOffset({
            panelOffset: snap.offset,
            panelBoxHeight: snap.boxHeight,
            nativeBoxHeight: rawH,
          })
          const caretY = top + scaled
          const barTop = barRect?.top
          const dy = switchBandDelta(caretY, kbH + DOCK_ACCESSORY_HEIGHT, barTop)
          if (dy === 0) {
            /** D-375：首次带内只算「确认位」，隔 VERIFY 再量一次仍带内才收工（防原生随后又跳走） */
            if (confirmed) { finish(); return }
            confirmed = true
            armNext(KEYBOARD_SWAP_VERIFY_MS)
            return
          }
          if (Math.abs(dy) > Math.max(120, rawH * SWITCH_MAX_CORRECT_PX_RATIO)) {
            finish()
            return
          }
          if (writes >= KEYBOARD_SWAP_MAX_WRITES) {
            finish()
            return
          }
          tr('swap.write', { dy: Math.round(dy), rawH: Math.round(rawH), caretY: Math.round(caretY), bar: Math.round(barTop ?? -1), n: writes + 1 })
          kbRef.current.scrollBy(dy, { force: true })
          writes += 1
          confirmed = false
          armNext(KEYBOARD_SWAP_VERIFY_MS)
        })
      }, delay)
    }
    armNext(KEYBOARD_CARET_CORRECT_FIRST_MS)
  }, [switchBandDelta, queryRects, userTouchedSince, opts.stableBoxSelector])

  /**
   * 🔴 D-372：回车/删除后的单次回锚（见文件常量 `JUMP_RESTORE_DELAY_MS` 注释）。
   * 真机日志证明换行时原生会把 scroll-view 向上拽走 56~380px，旧口径零 JS 对抗 ⇒ 现在到点只读一次
   * `getNativeScrollTop()`：仍比段首锚点（`getPreBurstScrollTop()`，原生拽屏前用户看到的位置）小
   * `JUMP_RESTORE_TOLERANCE_PX` 以上才 `scrollTo(锚点)` 拉回；向下/未动一概不管，用户碰过屏则放弃。
   */
  const scheduleJumpRestore = useCallback(() => {
    /**
     * D-375：连按回车/删除时沿用同一锚点（上一轮定时器还在 ⇒ 本段尚未收尾），
     * 否则把 `getPreBurstScrollTop()` 当新锚点会把已被原生拽歪的位置当成「原位」。
     */
    const pending = jumpRestoreTimerRef.current !== null
    clearTimer(jumpRestoreTimerRef)
    const at = Date.now()
    const api0 = kbRef.current
    /** 宿主未提供 `getPreBurstScrollTop`（旧门禁 / 极简 mock）⇒ 没有可信锚点，宁可不回锚 */
    const anchorNow = typeof api0.getPreBurstScrollTop === 'function' ? api0.getPreBurstScrollTop() : 0
    if (!pending || !(jumpRestoreAnchorRef.current > 0)) {
      jumpRestoreAnchorRef.current = anchorNow
      jumpRestoreWritesRef.current = 0
    }
    jumpRestoreDeadlineRef.current = at + JUMP_RESTORE_DEADLINE_MS
    const anchor = jumpRestoreAnchorRef.current
    const attempt = (first: boolean) => {
      if (openRef.current) return
      if (Date.now() < programmaticGuardUntilRef.current) return
      if (!(kbRef.current.keyboardHeight > 0)) return
      if (!(anchor > 0)) return
      if (userTouchedSince(at)) return
      const api = kbRef.current
      const getNative = api.getNativeScrollTop
      const native = typeof getNative === 'function' ? getNative() : api.getScrollTop?.() ?? 0
      if (native >= anchor - JUMP_RESTORE_TOLERANCE_PX) return
      /**
       * D-375：复核拍先等原生静置（原生可能在首拍写完后再拽一次）；未静置每 70ms 再看，
       * 到 `jumpRestoreDeadlineRef` 即收工，绝不无限忙等。
       */
      if (!first) {
        const lastScrollAt = typeof api.getLastScrollAt === 'function' ? api.getLastScrollAt() : 0
        if (lastScrollAt > 0 && Date.now() - lastScrollAt < SCROLL_SETTLE_QUIET_MS) {
          if (Date.now() < jumpRestoreDeadlineRef.current) {
            jumpRestoreTimerRef.current = setTimeout(() => { jumpRestoreTimerRef.current = null; attempt(false) }, JUMP_RESTORE_RETRY_MS)
          }
          return
        }
      }
      if (jumpRestoreWritesRef.current >= JUMP_RESTORE_MAX_WRITES) return
      tr('jump.restore', { from: Math.round(native), to: Math.round(anchor), retry: first ? 0 : 1 })
      if (typeof api.scrollTo === 'function') api.scrollTo(anchor)
      jumpRestoreWritesRef.current += 1
      if (jumpRestoreWritesRef.current < JUMP_RESTORE_MAX_WRITES && Date.now() < jumpRestoreDeadlineRef.current) {
        jumpRestoreTimerRef.current = setTimeout(() => { jumpRestoreTimerRef.current = null; attempt(false) }, JUMP_RESTORE_VERIFY_MS)
      }
    }
    jumpRestoreTimerRef.current = setTimeout(() => { jumpRestoreTimerRef.current = null; attempt(true) }, JUMP_RESTORE_DELAY_MS)
  }, [userTouchedSince])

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
    /** D-372：光标/文本变了 ⇒ 旧的「光标相对面板根壳偏移」快照作废（随后由面板侧拍点重新实测） */
    swapCaretOffsetRef.current = null
    if (stageRef.current) {
      stageRef.current(next)
      pendingPanelSyncRef.current = true
      schedulePanelSync()
    } else {
      setPos(caretPos)
      writeRef.current(next)
    }
    publishPanel(next, caretPos)
    /** D-363：面板内插符号/删除/回车后按实测光标格归位一次（连点期间只防抖执行一次） */
    if (openRef.current) schedulePanelCaretCorrect()
  }, [publishPanel, schedulePanelSync, schedulePanelCaretCorrect])

  /** D-358：面板态纯锚点变化（←→ / 点字定位）：同样只发布快照，页面 state 延后补 */
  const commitPanelPos = useCallback((text: string, nextPos: number) => {
    posRef.current = nextPos
    /** D-372：锚点变了 ⇒ 缓存的光标偏移作废，并在面板态下重排一次实测拍点（补回快照，供切回键盘使用） */
    swapCaretOffsetRef.current = null
    if (stageRef.current) {
      pendingPanelSyncRef.current = true
      schedulePanelSync()
    } else {
      setPos(nextPos)
    }
    publishPanel(text, nextPos)
    if (openRef.current) schedulePanelCaretCorrect()
  }, [publishPanel, schedulePanelSync, schedulePanelCaretCorrect])

  /** 全局互斥关闭（用户真实点了其它输入框时）：只关自己面板并释放自己的占位，不动聚焦 */
  const closeForGlobalSwitch = useCallback(() => {
    flushPanelSync()
    clearOverlayTimer()
    clearRepositionTimer()
    clearFocusAfterMountTimer()
    clearSwapCorrectTimer()
    clearTimer(typingSettleTimerRef)
    clearTimer(jumpRestoreTimerRef)
    panelCaretSelectorRef.current = null
    panelBoxSelectorRef.current = null
    swapCaretOffsetRef.current = null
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
      clearTimer(typingSettleTimerRef)
      clearTimer(jumpRestoreTimerRef)
      clearSwapCorrectTimer()
      clearPanelSyncTimer()
      clearBlurHideTimer()
      clearFocusAfterMountTimer()
      // D-376：两段式开面板卸载即作废（防卸载后 180ms 兜底仍在开面板）
      openingWaitRef.current = false
      openWaitFinishRef.current = null
      clearTimer(openWaitTimerRef)
    }
  }, [closeForGlobalSwitch])

  const openSymbols = useCallback(() => {
    // D-366：若正处于「先量后卸载」的 ≤60ms 窗口内，点回数学符号 ⇒ 取消待执行切换，保持面板开着
    if (preSwapBusyRef.current) {
      clearTimer(preSwapTimerRef)
      preSwapBusyRef.current = false
      swapCorrectGenRef.current += 1
    }
    // D-360：点击手势在 touchstart 与 click 都会调用本函数（iOS 双保险），已打开时幂等返回
    if (openRef.current) return
    /**
     * 🔴 D-376 两段式开面板：光标位未知（刚点过文本框还没打字，`live<0`）时，`position()` 只能退回 `len`（末尾）
     * ⇒ 面板会开在文本最底部（真机回执 A3）。此时先让原生失焦（Textarea 还挂着 ⇒ blur 带回真实 cursor），
     * 拿到 cursor 再开；`OPEN_BLUR_WAIT_MS` 内没等到就按旧口径开（跳过标志防递归重等）。
     */
    if (
      !openWaitSkipRef.current &&
      !openingWaitRef.current &&
      typeof caretRef.current.hasKnownPosition === 'function' &&
      !caretRef.current.hasKnownPosition() &&
      Date.now() - boxTouchAtRef.current < OPEN_BLUR_TAP_WINDOW_MS
    ) {
      openingWaitRef.current = true
      clearCenterTimer()
      kbRef.current.cancelReveal?.()
      kbRef.current.reportBottomOverlay(panelHeightRef.current)
      caretRef.current.detach()
      try { Taro.hideKeyboard({}) } catch { /* 忽略 */ }
      const finish = (cursorPos?: number) => {
        if (!openingWaitRef.current) return
        openingWaitRef.current = false
        clearTimer(openWaitTimerRef)
        if (typeof cursorPos === 'number' && cursorPos >= 0) caretRef.current.track(cursorPos)
        openWaitSkipRef.current = true
        openSymbolsRef.current?.()
      }
      openWaitFinishRef.current = finish
      openWaitTimerRef.current = setTimeout(() => {
        openWaitTimerRef.current = null
        finish()
      }, OPEN_BLUR_WAIT_MS)
      return
    }
    openWaitSkipRef.current = false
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
    tr('dock.open', { len: cur.length, pos: start, kb: kbRef.current.keyboardHeight })
    closeAllDockPanels(idRef.current)
    posRef.current = start
    editedRef.current = false
    repositioningRef.current = false
    pendingPanelSyncRef.current = false
    clearPanelSyncTimer()
    clearTimer(typingSettleTimerRef)
    clearTimer(jumpRestoreTimerRef)
    swapCaretOffsetRef.current = null
    /** 上一次的自绘光标格已随原生输入框一起卸载，选择器作废（等新格池挂上后由面板自己写回） */
    panelCaretSelectorRef.current = null
    panelBoxSelectorRef.current = null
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
    /**
     * D-363：切换瞬间仍然不做任何滚动（D-362 口径），但等自绘格池挂上后（180ms）**实测**光标格
     * 位置做一次归位：面板与原生框的行高/内边距不完全一致，切换后光标可能落到可见带外（思傅反馈
     * 「切数学符号时会到光标原始位置上部」）。拿不到真实矩形就一 px 不动。
     */
    schedulePanelCaretCorrect()
  }, [publishPanel, schedulePanelCaretCorrect])
  openSymbolsRef.current = openSymbols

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
    if (!openRef.current || preSwapBusyRef.current) return
    /**
     * D-366（根修「切换时好时坏、靠运气」）：
     * 旧口径先发起异步 SelectorQuery 量光标偏移、紧接着同步 setOpen(false) 卸载面板，真机上回调
     * 经原生桥返回时旧节点常常已卸载 ⇒ 快照为 null ⇒ scheduleKeyboardCaretCorrect 第一拍 !snap 直接断链。
     * 现在：保持面板挂载直到量到偏移回调（或 60ms 兜底超时）后才卸载面板，once-guard 保证只执行一次；
     * 期间若切回面板/收起/全局互斥/组件卸载，gen 自增与 clearPreSwapCapture 使本流程彻底作废。
     */
    tr('dock.back', { pos: posRef.current, kb: kbRef.current.keyboardHeight, open: 1 })
    preSwapBusyRef.current = true
    const gen = swapCorrectGenRef.current
    let settled = false
    const performBackToKeyboard = () => {
      if (settled) return
      settled = true
      clearTimer(preSwapTimerRef)
      preSwapBusyRef.current = false
      if (gen !== swapCorrectGenRef.current || !openRef.current) return
      const snapLog = swapCaretOffsetRef.current
      tr('dock.back.run', { snap: snapLog ? { o: Math.round(snapLog.offset), bh: Math.round(snapLog.boxHeight) } : null })
      flushPanelSync()
      // D-362：切回系统键盘同样不锁滚动位（同 openSymbols，滚动位由 onScroll 防抖回写 state 维护）
      clearOverlayTimer()
      clearRepositionTimer()
      clearBlurHideTimer()
      clearFocusAfterMountTimer()
      clearTimer(typingSettleTimerRef)
      clearTimer(jumpRestoreTimerRef)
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
      /**
       * 🔴 D-370：占位清零必须等「键盘高已接上」——清零时若 keyboardHeight 还是 0，
       * bottomPadding 会从 max(basePadding+panelH, winH) 骤降回 basePadding，内容高度瞬间少掉近一屏
       * ⇒ 原生 scrollTop 被钳制 ⇒ 视口突然上跳/回到文本框最开头（思傅复测 `2026.12.30.9` 的症状之一）。
       * 键盘高已知 >0 或已失焦才归零；否则每 OVERLAY_RELEASE_RETRY_MS 复查，最多 OVERLAY_RELEASE_MAX_RETRY 次后兜底。
       */
      let releaseAttempt = 0
      const releaseOverlay = () => {
        overlayTimerRef.current = setTimeout(() => {
          overlayTimerRef.current = null
          tr('overlay.tick', { attempt: releaseAttempt, kbH: kbRef.current.keyboardHeight, f: focusedRef.current ? 1 : 0, open: openRef.current ? 1 : 0 })
          if (openRef.current) return
          if (kbRef.current.keyboardHeight > 0 || !focusedRef.current) {
            kbRef.current.reportBottomOverlay(0)
            return
          }
          releaseAttempt += 1
          if (releaseAttempt <= OVERLAY_RELEASE_MAX_RETRY) {
            releaseOverlay()
            return
          }
          kbRef.current.reportBottomOverlay(0)
        }, releaseAttempt === 0 ? DOCK_TO_KEYBOARD_BRIDGE_MS : OVERLAY_RELEASE_RETRY_MS)
      }
      releaseOverlay()
      /**
       * D-359：先关面板让页面把原生 <Textarea> 重新挂载，下一拍再回焦（与 cursor 同批 focus:true）。
       * 窗口内若又切回面板 / 点了「收起」/ 别的输入框拿到焦点，定时器会被清掉，绝不迟到抢焦点。
       */
      focusAfterMountTimerRef.current = setTimeout(() => {
        focusAfterMountTimerRef.current = null
        if (openRef.current) return
        const latest = readRef.current()
        const target = clampDockPos(posRef.current, latest.length)
        tr('dock.focusAt', { target, len: latest.length, kb: kbRef.current.keyboardHeight })
        caretRef.current.focusAt(target, latest)
      }, DOCK_FOCUS_AFTER_MOUNT_MS)
      scheduleKeyboardCaretCorrect()
    }
    /**
     * 🔴 D-373：有「锚点一致」的缓存快照 ⇒ 60ms 同步快路（量都不用量，面板立刻收）；
     * 缓存缺失或快照属于别的锚点（刚点过字、面板拍点还没落定）⇒ 等本次实测回调
     * （真机 SelectorQuery ~380ms，旧 60ms 必超时 ⇒ snap=null ⇒ 0 校正 ⇒ 回到上次操作处）。
     */
    const cachedForSwitch = swapCaretOffsetRef.current
    const cacheHit = !!(cachedForSwitch && cachedForSwitch.boxHeight > 0 && cachedForSwitch.pos === posRef.current)
    tr('dock.back.cache', { hit: cacheHit ? 1 : 0, pos: posRef.current, cachedPos: cachedForSwitch ? cachedForSwitch.pos : -1 })
    preSwapTimerRef.current = setTimeout(performBackToKeyboard, cacheHit ? PRE_SWAP_CAPTURE_TIMEOUT_MS : PRE_SWAP_CAPTURE_WAIT_MS)
    // 趁面板还在先实测「光标格相对面板根壳上沿的偏移」→ 量到（或有缓存的 60ms / 无缓存的 700ms 兜底）才真正卸载面板
    capturePanelCaretOffset(performBackToKeyboard)
  }, [flushPanelSync, capturePanelCaretOffset, scheduleKeyboardCaretCorrect])

  const closePanel = useCallback(() => {
    flushPanelSync()
    clearOverlayTimer()
    clearRepositionTimer()
    clearBlurHideTimer()
    clearFocusAfterMountTimer()
    clearSwapCorrectTimer()
    clearTimer(typingSettleTimerRef)
    clearTimer(jumpRestoreTimerRef)
    panelCaretSelectorRef.current = null
    panelBoxSelectorRef.current = null
    swapCaretOffsetRef.current = null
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
    clearSwapCorrectTimer()
    clearTimer(typingSettleTimerRef)
    clearTimer(jumpRestoreTimerRef)
    panelCaretSelectorRef.current = null
    panelBoxSelectorRef.current = null
    swapCaretOffsetRef.current = null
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
    tr('ta.focus', { h, open: openRef.current ? 1 : 0, rep: repositioningRef.current ? 1 : 0, touchAgo: Date.now() - boxTouchAtRef.current })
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
    tr('ta.blur', { cur: typeof cursor === 'number' ? cursor : -1, open: openRef.current ? 1 : 0, rep: repositioningRef.current ? 1 : 0 })
    // D-376：两段式开面板正在等这次 blur 的 cursor（见 openSymbols）→ 交给它继续开面板，不走普通失焦分支
    if (openingWaitRef.current) {
      const finish = openWaitFinishRef.current
      openWaitFinishRef.current = null
      finish?.(typeof cursor === 'number' ? cursor : undefined)
      return
    }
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
      tr('dock.blurHide', { f: focusedRef.current ? 1 : 0, open: openRef.current ? 1 : 0, kb: kbRef.current.keyboardHeight })
      setAccessoryHold(false)
      if (!focusedRef.current) {
        setFocused(false)
        // D-370：真正失焦（用户收起键盘/完成）时把切换期残留的底部占位归零，避免页面底部永久多一屏空白
        if (!openRef.current) kbRef.current.reportBottomOverlay(0)
      }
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
      /** D-372：记下触点时的原生滚动位（原生聚焦会自己滚走，居中时要靠它把触点行换算回来） */
      tapScrollTopRef.current = kbRef.current.getNativeScrollTop?.() ?? kbRef.current.getScrollTop?.() ?? 0
      /** D-372：记下触点时的触摸基线；之后有更新的触摸/拖动（手指在滑屏）⇒ 居中让路 */
      tapTouchAtRef.current = kbRef.current.getUserTouchAt?.() ?? 0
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
    /** D-375：原生输入一到就记时刻 —— 触点后的居中复核闭环见用户已开始打字即让路（不抢屏） */
    lastInputAtRef.current = Date.now()
    const curText = typeof value === 'string' ? value : readRef.current()
    const prevText = lastInputTextRef.current
    lastInputTextRef.current = curText
    tr('ta.input', { len: curText.length, prev: prevText === null ? -1 : prevText.length, open: openRef.current ? 1 : 0, kb: kbRef.current.keyboardHeight, guard: Date.now() < programmaticGuardUntilRef.current ? 1 : 0 })
    if (openRef.current) return
    if (Date.now() < programmaticGuardUntilRef.current) return
    if (kbRef.current.keyboardHeight <= 0) return
    if (prevText === null || curText === prevText) return
    // 只有变长（输入 / 回车）才可能把光标行推到键盘后面；删除只让文本变短
    if (curText.length <= prevText.length) {
      if (curText.length < prevText.length) scheduleJumpRestore()
      return
    }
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
    // 回车（含中段回车与末尾回车）走视口锚点恢复，不走盒底轻推；非回车编辑保持原口径
    const insertedText = curText.slice(prefix, editEnd)
    /**
     * D-367：回车（含中段回车与粘贴换行）**完全交给已对齐的原生 cursorSpacing，JS 零滚动、零回拽**。
     * 旧回车守卫在平台自动滚屏后把 scrollTop 拉回 baseTop：既制造「先跳走再跳回来」的肉眼可见双跳，
     * 又把光标推回工具栏遮挡区；且受 48px 阈值与 450ms 护栏影响时拉时不拉（思傅反馈「有时回原位有时回不去」）。
     * 现在原生安全底边已抬到固定工具栏上方 28px（keyboardCursorSpacing = 46+28 = 74px，从键盘顶算起），原生自行把光标维持在该处。
     */
    tr('ta.diff', { pre: prefix, end: editEnd, suf: suffix, len: curText.length, nl: insertedText.includes('\n') || insertedText.includes('\r') ? 1 : 0 })
    if (insertedText.includes('\n') || insertedText.includes('\r')) {
      scheduleJumpRestore()
      return
    }
    if (editEnd !== curText.length) return
    const now = Date.now()
    if (now - lastTypingRunRef.current < TYPING_GUARD_THROTTLE_MS) return
    lastTypingRunRef.current = now
    const sel = activeMeasureSelectorRef.current
    if (!sel) return
    /**
     * D-363：把「盒底＝光标行底」这个真实锚点探两拍。
     *  ① 16ms：紧跟 `bindinput`，多数机型此时盒底已是新行底 ⇒ 立刻轻推；
     *  ② 再 320ms：安卓换行时微信容器会**自己**再滚一下（发生在 ① 之后），旧口径把那次
     *     滚动当成「用户手指滚动」，导致后续 400ms 内的校正全被跳过（思傅反馈「下部回车跳到框上部」）。
     *     `useKeyboardAvoid` 现在只认真实触点，这里补第二拍重量一次：仍在带内就 0，不多动一 px。
     */
    const probe = (followUp: boolean) => {
      if (openRef.current || Date.now() < programmaticGuardUntilRef.current) return
      const kbH = kbRef.current.keyboardHeight
      if (kbH <= 0) return
      queryRects([sel], ([box]) => {
        if (openRef.current || Date.now() < programmaticGuardUntilRef.current) return
        const top = box?.top
        if (typeof top !== 'number') return
        // 光标在文本末尾：所在行贴近盒底（量不到 bottom 才退回 top+height）
        const h = typeof box?.height === 'number' ? box.height : 0
        const caretY = typeof box?.bottom === 'number' ? box.bottom : top + h
        const dy = typingBandDelta(caretY, top, kbH, DOCK_ACCESSORY_HEIGHT)
        tr('probe', { top: Math.round(top), caretY: Math.round(caretY), dy: Math.round(dy), follow: followUp ? 1 : 0, kbH })
        if (dy === 0) return
        const before = kbRef.current.getScrollTop?.() ?? 0
        kbRef.current.scrollBy(dy)
        const after = kbRef.current.getScrollTop?.() ?? before
        tr('probe.wr', { dy: Math.round(dy), before: Math.round(before), after: Math.round(after) })
        if (!followUp || after === before) return
        /**
         * 第二拍只在「指令之后位置又被人（平台）挪动过」时才重量：
         * 真机上安卓换行后微信容器自己会再滚一下（`onScroll` 把真实位置写进 ref），
         * 没挪动 ⇒ 第一拍已到位，绝不追加第二次滚动（避免「推一下又推回来」）。
         */
        clearTimer(typingSettleTimerRef)
        typingSettleTimerRef.current = setTimeout(() => {
          typingSettleTimerRef.current = null
          const cur = kbRef.current.getScrollTop?.() ?? after
          if (Math.abs(cur - after) < 2) return
          probe(false)
        }, TYPING_SETTLE_PROBE_MS)
      })
    }
    clearTimer(typingTimerRef)
    typingTimerRef.current = setTimeout(() => {
      typingTimerRef.current = null
      probe(true)
    }, 16)
  }, [typingBandDelta, queryRects, scheduleJumpRestore])

  const revealBoxReveal = useCallback((
    selector: string,
    revealOpts?: { keyboardHeight?: number },
  ) => {
    activeMeasureSelectorRef.current = selector
    // 面板态（含点文本框调光标的瞬间）与程序回焦窗口：绝不自动滚
    if (openRef.current || repositioningRef.current) return
    if (Date.now() < programmaticGuardUntilRef.current) return

    // 先取出触点快照，再由 clearCenterTimer 清掉待消费标记（消费原子化，防先清后读恒 false）
    let pendingTap = centerTapPendingRef.current
    let tapAge = Date.now() - tapAtRef.current
    let tapY = tapYRef.current
    let tapScrollTop = tapScrollTopRef.current
    let tapTouchAt = tapTouchAtRef.current
    let tapAt = tapAtRef.current
    clearCenterTimer()
    /**
     * 🔴 D-376 兜底：dock 层触点事件偶尔没到（真机日志 `ta.focus {touchAgo:1798699138674}`＝boxTouchAtRef 仍为 0），
     * 旧代码在这里直接 return ⇒ 居中闭环根本没开 ⇒ 原生把页面甩回 0 之后再没人拉回来（「回到文本框顶部」）。
     * 退回**滚动容器层的真实触点**（KeyboardScrollView touchstart 记下的 Y 与当时原生滚动位）——
     * 仍是真实手指触点，不是「拿框中点盲滚」（D-372 红线不动）。
     */
    if (!pendingTap || tapAge > 2000) {
      const info = kbRef.current.getUserTouchInfo?.()
      const at = info?.at ?? 0
      if (info && info.y > 0 && at > 0 && Date.now() - at <= 900) {
        pendingTap = true
        tapY = info.y
        tapScrollTop = info.scrollTop
        tapTouchAt = at
        tapAt = at
        tapAge = Date.now() - at
      }
    }
    // 只消费这一次真实手指触点；没有触点（如程序回焦、自动聚焦）绝不拿「框中点」盲滚
    if (!pendingTap || tapAge > 2000) return
    /**
     * D-372：触点之后用户又真手指拖动了滚动容器 ⇒ 绝不与手指抢（否则居中会把他的滑动拽回去）。
     * 基线取「触点那一刻的最近触摸时刻」（touchstart 早于 touchend/click ⇒ 触点自身不超过基线）。
     */
    const userDraggedSince = () => {
      const t = kbRef.current.getUserTouchAt?.() ?? 0
      return t > tapTouchAt + 20
    }
    /**
     * D-372：一次居中尝试。触点行在内容里的坐标是稳定的：`touchContentY = 触点时滚动位 + 触点屏幕Y`，
     * 所以它在任意时刻的屏幕Y = `touchContentY − 当前原生滚动位`。原生聚焦自己滚过（LOG: 1535→77.4）时
     * 这个换算把位移补回来，不再拿过时的 `tapY` 当光标位置。返回 `{ drift, dy }`（无法计算返回 null）。
     * D-375：触点行屏幕Y 不再 clamp 到 0（被推出屏幕外时负数才是真位置）；是否写入由外层有界闭环决定。
     */
    const runCenter = (r: unknown, beat: 'first' | 'verify'): { drift: number; dy: number } | null => {
      const rect = r as { top?: number; bottom?: number; height?: number } | null
      if (!rect || typeof rect.top !== 'number') return null
      const kbH = Math.max(kbRef.current.keyboardHeight, Number(revealOpts?.keyboardHeight) || 0)
      if (kbH <= 0) return null
      const { winH, windowShrunk } = getWindowMetrics(kbH)
      if (!winH) return null
      const current = kbRef.current.getNativeScrollTop?.() ?? kbRef.current.getScrollTop?.() ?? 0
      const drift = tapScrollTop - current
      // 触点抬起时屏幕 Y（onTouchEnd 先于 bindfocus，期间未自动滚动时即所点那一行的当前屏幕位置）
      const touchY = Math.min(Math.max(0, tapY), winH)
      const caretY = touchY + drift
      const dy = computeCaretCenterDelta({
        caretY,
        boxTop: rect.top,
        windowHeight: winH,
        keyboardHeight: kbH,
        accessoryHeight: DOCK_ACCESSORY_HEIGHT,
        windowShrunk,
      })
      tr('reveal.center', { tapY: Math.round(caretY), top: Math.round(rect.top), winH, kbH, shrink: windowShrunk ? 1 : 0, dy: Math.round(dy), drift: Math.round(drift), beat: beat === 'verify' ? 1 : 0 })
      return { drift, dy }
    }
    const gen = centerGenRef.current
    const deadlineAt = Date.now() + KEYBOARD_CENTER_DEADLINE_MS
    let writes = 0
    let inBand = 0
    let beats = 0
    /** D-375：闭环是否还该继续（失焦/开面板/程序回焦/用户拖屏/已开始打字/超时 一律立即停） */
    const centerAlive = (): boolean => {
      if (gen !== centerGenRef.current) return false
      if (openRef.current || repositioningRef.current) return false
      if (Date.now() < programmaticGuardUntilRef.current) return false
      if (userDraggedSince()) return false
      if (lastInputAtRef.current > tapAt) return false
      if (Date.now() > deadlineAt) return false
      return true
    }
    const armCenterBeat = (delay: number) => {
      clearTimer(centerVerifyTimerRef)
      centerVerifyTimerRef.current = setTimeout(() => {
        centerVerifyTimerRef.current = null
        centerBeat()
      }, delay)
    }
    /**
     * D-375 有界闭环一拍：先等原生静置（距最后 `onScroll` ≥ `SCROLL_SETTLE_QUIET_MS`）才量框矩形
     * （真机原生聚焦后会连滚 `77.4→1131→2115→1131` 约 470ms，中途量到的是瞬时几何）；
     * 带内累计两拍才收工；越界才写（force），写后隔 `KEYBOARD_CENTER_VERIFY_MS` 复核，最多写
     * `KEYBOARD_CENTER_MAX_WRITES` 次、总时长封顶 `KEYBOARD_CENTER_DEADLINE_MS`。
     */
    const centerBeat = () => {
      if (!centerAlive()) return
      const kbH = Math.max(kbRef.current.keyboardHeight, Number(revealOpts?.keyboardHeight) || 0)
      if (kbH <= 0) return
      const lastScrollAt = typeof kbRef.current.getLastScrollAt === 'function' ? kbRef.current.getLastScrollAt() : 0
      if (lastScrollAt > 0 && Date.now() - lastScrollAt < SCROLL_SETTLE_QUIET_MS) {
        armCenterBeat(KEYBOARD_CENTER_POLL_MS)
        return
      }
      Taro.createSelectorQuery()
        .select(selector)
        .boundingClientRect((r) => {
          if (!centerAlive()) return
          const beat: 'first' | 'verify' = beats === 0 ? 'first' : 'verify'
          beats += 1
          const out = runCenter(r, beat)
          if (!out) return
          const dy = out.dy
          if (dy !== 0) {
            if (writes >= KEYBOARD_CENTER_MAX_WRITES) return
            // 居中轻推后 450ms 内屏蔽打字防遮挡回推，防「先推一下又推回来」的上下闪
            clearTimer(typingTimerRef)
            programmaticGuardUntilRef.current = Date.now() + 450
            // D-372：原生聚焦的自动滚动紧跟用户触点，会被记成「用户滚动」⇒ 非 force 的 scrollBy 会被让路屏蔽，必须 force
            kbRef.current.scrollBy(dy, { force: true })
            writes += 1
            inBand = 0
            armCenterBeat(KEYBOARD_CENTER_VERIFY_MS)
            return
          }
          inBand += 1
          if (inBand >= 2) {
            tr('reveal.done', { writes, beats })
            return
          }
          armCenterBeat(KEYBOARD_CENTER_VERIFY_MS)
        })
        .exec()
    }
    centerTimerRef.current = setTimeout(() => {
      centerTimerRef.current = null
      centerBeat()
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
    keyboardCursorSpacing: computeKeyboardCursorSpacing(),
    insertSymbol,
    deleteInPanel,
    newlineInPanel,
    nudgeInPanel,
    selectPanelPos,
    panelCaretSelectorRef,
    panelBoxSelectorRef,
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
