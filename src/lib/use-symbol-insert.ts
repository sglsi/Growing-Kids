import { useCallback } from 'react'
import Taro from '@tarojs/taro'
import type { Caret } from '@/utils/use-caret'

/**
 * 数学符号插入的**唯一实现**（D-225）。
 *
 * ## 为什么抽出来
 *
 * 思傅 2026-12-06：「记忆页面中的文本框输入功能需**完全使用**题目详情页面中的相关功能……
 * 最好是相同功能的模块能够使用同一个模块」。原来这段逻辑只写在详情页，
 * 记忆页没有符号输入；两页各写一遍必然再次分叉 ⇒ 收成一个 hook，两页共用。
 *
 * ## 链路（⛔ 顺序不许改）
 *
 * ```
 * 点符号（页面层 View）
 *   ↓ 微信先让 textarea 失焦（我们已关 hold-keyboard，D-224）
 * Taro.hideKeyboard()                 ← 显式收，别赌 blur 的时机
 *   ↓ 60ms（键盘收起动画里，但插入只是改文本，不需要等动画）
 * 读 pos = caret.position(len)         ← 用户最后停下的光标位置
 * 拼 next = 前 + 符号 + 后
 * write(next) + caret.focusAt(pos2)    ← value / cursor / focus:true **同批**下发
 * ```
 *
 * - **先收键盘再插**：`setState(value)` 落在仍聚焦的原生框上，就是「值与原生文本不一致
 *   ⇒ 光标跳末尾」的成立条件（`ui/textarea` 顶部定性）。插入必须发生在失焦之后。
 * - **插完必须重新聚焦**（D-225 改回来）：不聚焦 = 没有光标 = 用户看不见自己插到哪
 *   （思傅 2026-12-06「光标不在文本框中显示」）。老做法（D-224）为了不赌落点而放弃聚焦，
 *   代价是「每插一个符号都要自己再点一次框」，同样不可接受。
 * - **聚焦必须带 cursor 且同批**：三次 setData（value / cursor / focus）之间的间隙，
 *   正是 iOS 把光标摆到开头或末尾的窗口。
 */

/** 点符号 → 插入之间等多久（手指无感；也是 `blur` 的落地窗口） */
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
        caret.focusAt(pos + caretOffset, next)
      }
      try {
        Taro.hideKeyboard({})
      } catch {
        /* 某些环境没有这个 API：照样插，只是键盘可能还开着 */
      }
      setTimeout(apply, SYMBOL_INSERT_DELAY_MS)
    },
    [caret, read, write, onDirty],
  )
}
