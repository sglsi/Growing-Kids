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
 * @returns `(snippet) => void`；snippet 里的 `|` 表示插入后光标的落点，
 *          没有 `|` 就落在插入内容之后。
 */
export function useSymbolInsert(opts: SymbolInsertOptions): (snippet: string) => void {
  const { caret, read, write, onDirty } = opts
  return useCallback(
    (snippet: string) => {
      const apply = () => {
        const cur = read()
        const pos = caret.position(cur.length)
        const marker = snippet.indexOf('|')
        const plain = snippet.replace('|', '')
        const next = cur.slice(0, pos) + plain + cur.slice(pos)
        write(next)
        onDirty?.()
        caret.focusAt(marker >= 0 ? pos + marker : pos + plain.length, next)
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
