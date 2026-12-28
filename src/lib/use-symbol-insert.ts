import { useCallback } from 'react'
import type { Caret } from '@/utils/use-caret'

/**
 * 数学符号插入的**唯一实现**（D-225 共用模块；**D-350 改为不主动收键盘**）。
 *
 * ## 为什么抽出来
 *
 * 思傅 2026-12-06：「记忆页面中的文本框输入功能需**完全使用**题目详情页面中的相关功能……
 * 最好是相同功能的模块能够使用同一个模块」。原来这段逻辑只写在详情页，
 * 记忆页没有符号输入；两页各写一遍必然再次分叉 ⇒ 收成一个 hook，两页共用。
 *
 * ## D-350 链路（⛔ 不再先 `hideKeyboard`）
 *
 * 思傅 2026-12-28 实测反馈：插符号后软键盘隐藏再显示、文本框随之上下移动、长文本时
 * 上方符号面板被顶出屏幕、连续输入被打断。根因正是 D-225 留下的「先 `Taro.hideKeyboard()`
 * → 60ms → `focusAt` 重弹键盘」＋ blur 立即清零键盘高导致一屏留白塌陷 ＋ 回焦触发 `reveal` 重滚。
 *
 * 现链路与 `useCaretNudge` 同纪律：**连点场景禁止 `hideKeyboard`**。
 * ```
 * 点符号（页面层 View，tap 早于原生 blur）
 *   ↓ 等 SYMBOL_INSERT_DELAY_MS = 60ms：只为等 `blur.detail.cursor` 把真实光标写进 caret
 *     （官方：blur 晚于 tap；⛔ 这 60ms 不是为了等键盘收起——键盘根本不主动收）
 * 读 pos = caret.position(len)         ← 优先拿到用户离开时的真实光标
 * 拼 next = 前 + 符号 + 后
 * write(next) + caret.insertAt(pos2, next)
 *   · 安卓：已聚焦不走 focus:false 边沿，value+cursor 同批，键盘不动（顺带治 BUG-03）
 *   · iOS：受控 focus 边沿 + cursor + selection 同批保证落点；面板展开期由 holdKeyboard
 *           阻止「点页面按钮收键盘」，底部键盘高延迟确认清零 ⇒ 留白不塌、页面不滚
 * ```
 *
 * - 插后仍定位光标（继承 D-225「不定位=用户看不见插到哪」的目标），但不收弹键盘、不重滚页面。
 * - 平台差异全部收在 `useCaret.insertAt`（`src/utils/use-caret.ts`）内，本模块⛔ 不读平台。
 */

/** 点符号 → 插入前等 blur 真实 cursor 落地的窗口（⛔ 不是等键盘收起的动画） */
export const SYMBOL_INSERT_DELAY_MS = 60

/**
 * 光标停留位标记（D-240）：片段里的这个字符**不插入**，插入后光标落在它原来的位置。
 *
 * 🔴 2026-12-10 修：旧实现用 `|` 当标记且只删**第一个**（旧 snippet.replace 写法），
 * 于是「分数 `(|)/(|)`」→ 插入 `()/(|)`（分母残留一个竖线、分母变 `|`），
 *「绝对值 `|(|)`」→ 插入 `(|)`（左侧绝对值竖线被当标记吃掉）。三个最常用模板全错。
 *
 * 根因是 `|` 在数学里本身就是合法字符（绝对值、条件概率），拿它当控制标记必然冲突。
 * 改用 U+0001（SOH 控制字符）：用户键盘打不出来、不会与任何数学符号冲突；
 * 同时换成全局替换，多个停留位都清掉、光标落在第一个。
 */
export const CURSOR_MARK = '\u0001'

/** 把模板片段拆成「真正插入的纯文本」+「光标相对落点」；无标记时落在末尾 */
export function parseSymbolSnippet(snippet: string): { plain: string; caretOffset: number } {
  const marker = snippet.indexOf(CURSOR_MARK)
  const plain = snippet.split(CURSOR_MARK).join('')
  return { plain, caretOffset: marker >= 0 ? marker : plain.length }
}

export interface SymbolInsertOptions {
  /** 光标庇护所（`useCaret()`） */
  caret: Caret
  /** 读**最新**文本：必须走 ref，⛔ 不能用闭包里的 state（会读到上一拍） */
  read: () => string
  /** 写回：页面 setState + 同步更新 ref（ref 供下一次 `read` 用） */
  write: (next: string) => void
  /** 可选：标记有未保存改动 */
  onDirty?: () => void
}

/**
 * @returns `(snippet) => void`；snippet 里的 `CURSOR_MARK`（U+0001）表示插入后光标的落点，
 *          没有标记就落在插入内容之后。⛔ 别再用 `|`：见 `parseSymbolSnippet` 注释。
 */
export function useSymbolInsert(opts: SymbolInsertOptions): (snippet: string) => void {
  const { caret, read, write, onDirty } = opts
  return useCallback(
    (snippet: string) => {
      const apply = () => {
        const cur = read()
        const pos = caret.position(cur.length)
        const { plain, caretOffset } = parseSymbolSnippet(snippet)
        const next = cur.slice(0, pos) + plain + cur.slice(pos)
        write(next)
        onDirty?.()
        caret.insertAt(pos + caretOffset, next)
      }
      setTimeout(apply, SYMBOL_INSERT_DELAY_MS)
    },
    [caret, read, write, onDirty],
  )
}

/** 光标微调方向：-1 = 左移一个字符，+1 = 右移一个字符 */
export type CaretNudgeDirection = -1 | 1

/**
 * 光标单字符微调（2026-12-10，思傅选定的「方案 2」/ D-241）。
 *
 * ## 为什么需要它（⛔ 别把它当成「修好 iOS」）
 *
 * iOS 的 textarea 在点击连续字母串（如 `SHDJ`）时会按**词边界**吸附：
 * 光标落在 S 之前或 J 之后，而不是点中的那一格。这是系统标准交互，
 * 微信/小程序没有开关；D-218/D-225 又锁死了「点击定位归原生」
 *（⛔ 不再写坐标→索引、`selection-*`、平台分支）。
 * 所以只能**绕**：让用户点词首/词尾后，用 ← → 逐字符挪到目标位置。
 * 两端都提供，**不是 iOS 特判**。
 *
 * ## 链路（与 `useSymbolInsert` 共用同一个 caret 通道）
 *
 * ```
 * 点 ← / → → caret.nudge(direction, read())（D-344 起位置计算收口到 useCaret.nudge）
 *   · 安卓：caret.position → releaseCursor → focusAt（原路径不变）
 *   · iOS：失焦 → 等 blur.detail.cursor（失焦前真实光标）定基准 → 280ms 后
 *           selectionStart/End + cursor + focus:true 同批回焦 → 400ms 后撤光标属性
 * ```
 *
 * - ⛔ **不收键盘**：微调用户会连点多次，`hideKeyboard` 会打断；
 *   `focusAt()` 自带聚焦边沿，失焦后仍能把输入态还回来。
 * - ⛔ **不改文本**：没有插入/删除，不标脏、不写 `value`；
 *   本 hook 只请求一次光标位置（这正是 `caret.request/focusAt` 的用途）。
 * - ⚠️ 起点取自 `caret.position()`：它优先用 blur 事件带回来的真实光标；
 *   真机若 blur 也不带 cursor，则退化为「上一次输入/插入的位置」——
 *   那种情况下第一次微调可能偏一格，连点之后以我们下发的位置为准。
 *   ⛔ 因此不许宣称「已解决 iOS 光标问题」，只说「提供逐字符微调手段」。
 */
export function useCaretNudge(
  opts: Pick<SymbolInsertOptions, 'caret' | 'read'>,
): (direction: CaretNudgeDirection) => void {
  const { caret, read } = opts
  return useCallback(
    (direction: CaretNudgeDirection) => {
      // D-344：位置计算与平台分支统一收在 caret.nudge 内（iOS 等 blur 真实 cursor 作起点，
      // 同批 selection+cursor+focus 回焦；安卓沿用原 position→focusAt）。本 hook 不再先算位置。
      caret.nudge(direction, read())
    },
    [caret, read],
  )
}
