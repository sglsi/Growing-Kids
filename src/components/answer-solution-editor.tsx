import { useState } from 'react'
import { View, Text } from '@tarojs/components'
import { Card } from '@/components/ui/card'
import { Textarea, type TextareaRevealBox } from '@/components/ui/textarea'
import type { SymbolDockController } from '@/lib/use-symbol-dock'
import MathText from '@/components/math-text'
import DockPanelEditor from '@/components/dock-panel-editor'
import { readableToLatex } from '@/utils/latex'
import { BRAND_TEXT } from '@/lib/theme'

/**
 * 「答案 + 解题过程」合并编辑框（思傅 2026-10-26）
 *
 * 原来详情页是两个框：正确答案（AnswerEditor 内置）+ 详细解题过程，各有一套预览态与
 * 保存按钮。问题有两个：
 *   ① 内容真正躺在各自的组件 state 里，没点各自的「保存/完成」时点底部「保存修改」，
 *      写进库的是编辑前的旧值 —— 表现为「输入了但存不上」；
 *   ② 答案框没设 maxlength，微信 textarea 默认截断 140 字。
 * 现在合并成一个框，内容由页面统管（页面底部「保存修改」一次写 answer + solution），
 * 框本身不再持有副本，所见即所存；长度不限。
 *
 * 拆回两个字段的规则见 utils/answer-merge.ts（按「解析：」小标题切分）。
 *
 * ⚠️ 不要把它写成页面内部的函数组件：那样每次父组件渲染都会新建组件类型，
 *    React 会把 Textarea 整个卸载重建，光标/输入法状态全丢（本页正在治的就是光标问题）。
 */
interface Props {
  /** 合并后的可读文本（非 LaTeX） */
  value: string
  /** 一次性光标定位请求（-1 = 不指定），由页面的 useCaret 提供 */
  cursor: number
  /**
   * 受控聚焦（思傅 2026-10-29「插完符号就退出输入状态，不能连续输入」）。
   * 点符号 chip 会让原生 textarea 失焦、键盘收起；只给 cursor 不会把输入态还回来。
   * 页面插入后调 `useCaret.refocus()` 制造一次 false→true 边沿，这里只负责透传。
   */
  focus?: boolean
  /** 🔴 D-339：iOS 光标微调的受控 focus:false 边沿开关（由页面 useCaret 按平台算出，组件只透传） */
  blurEdge?: boolean
  nudgeSel?: number
  /** 输入回调（第二个参数是原生事件给的光标位置，交给 useCaret.track） */
  onInput: (value: string, cursor?: number) => void
  /**
   * 光标位置回调（聚焦时给一次）。
   *
   * ⚠️ **真机上这里几乎总是 `undefined`**：微信 WebView 的 `textarea` `bindfocus`
   * 事件 `detail` 只有 `{value, height}`，**没有 `cursor`**（`cursor` 只在 `bindblur`
   * 与 `bindinput` 里给）。2026-12-03 实测：同一位置点第 19 字与第 186 字，
   * `reveal` 算出的位移完全相同，证明这条路在真机拿不到光标。
   * 保留参数是为了 H5 端等确实会给 cursor 的运行时；页面侧**不得依赖它存在**。
   */
  onCaret?: (cursor?: number) => void
  /**
   * 真实失焦（参数是离开时的光标位置）：页面的 useCaret.blur(cursor) 会记录它、
   * 并把它写进 cursor 属性（重新聚焦才落在用户离开处），同时让受控 focus 落下，
   * 否则用户收不起键盘。
   */
  onBlurCaret?: (cursor?: number) => void
  /**
   * 聚焦时通知页面（2026-11-02）：这个框在页面最下端，手机键盘一弹就把它盖住。
   * 页面接 `useKeyboardAvoid().reveal('#answer-box')` 把它滚到键盘上方。
   *
   * 参数是**光标位置**（可能为 `undefined`，真机基本如此，见 `onCaret` 的说明）。
   * 页面拿到就按「只露出光标那一行」算；拿不到则走兜底口径（本框高度通常塞得进
   * 可见区 ⇒ 顶到键盘上方；长到超过可见区则一 px 不滚，绝不盲滚到框末尾）。
   */
  onBoxFocus?: (cursor?: number) => void
  /**
   * 键盘避让 + iOS 光标摆位（D-213）：页面把 `{ selector: '#answer-box', reveal: kb.reveal }`
   * 传进来即可。传了之后由 `ui/Textarea` 统一调 `reveal`（带「光标行」比例），
   * ⛔ 页面就不要再在 `onBoxFocus` 里自己调一次，否则会滚两下。
   */
  revealBox?: TextareaRevealBox
  /**
   * P-040/D-124：给「收起」入口（可选）。详情页文字答案默认收起——
   * 本题已有解答图时，一个空的大框会让人以为要再手写一遍答案。
   * 收起逻辑由页面持有（`aTextOpen`），这里只负责把入口画出来。
   */
  onCollapse?: () => void
  /** D-351：数学符号与系统键盘交替停靠桥接（固定底栏 + 键盘位停靠面板，页内不再放符号栏） */
  symbolDock?: SymbolDockController
}

/** D-371 临时：黑匣子埋点（由详情页诊断组件注入 globalThis.__gkTrace；未注入时静默跳过） */
function tr(tag: string, data?: unknown): void {
  try {
    const f = (globalThis as unknown as { __gkTrace?: (tag: string, data?: unknown) => void }).__gkTrace
    if (typeof f === 'function') f(tag, data)
  } catch { /* 诊断绝不影响业务 */ }
}

export default function AnswerSolutionEditor({ value, cursor, focus, blurEdge, nudgeSel, onInput, onCaret, onBlurCaret, onBoxFocus, onCollapse, revealBox, symbolDock }: Props) {
  // 预览是纯展示开关，放组件内部即可（不涉及入库）
  const [preview, setPreview] = useState(false)

  return (
    // id 供 useKeyboardAvoid.reveal('#answer-box') 定位：键盘弹出时把这一整块滚到键盘上方
    <View className="mt-4" id="answer-box">
      <View className="flex flex-row items-center justify-between mb-2">
        <Text className="block text-sm font-semibold text-foreground">答案与解题过程</Text>
        <View className="flex flex-row items-center gap-3">
          {onCollapse ? (
            <View className="block text-sm" style={{ color: BRAND_TEXT }} onClick={onCollapse}>收起</View>
          ) : null}
          <View className="block text-xs" style={{ color: BRAND_TEXT }} onClick={() => setPreview((v) => !v)}>
            {preview ? '收起预览' : '数学式预览'}
          </View>
        </View>
      </View>

      <Card className="rounded-2xl border-border p-4 mb-2">
        {symbolDock?.open ? (
          <DockPanelEditor
            className="border-0 ring-0 focus-within:ring-0 rounded-xl"
            style={{ minHeight: 128 }}
            text={symbolDock.panelText}
            pos={symbolDock.pos}
            subscribe={symbolDock.subscribePanel}
            getSnapshot={symbolDock.getPanelSnapshot}
            onSelectPos={symbolDock.selectPanelPos}
            caretSelectorRef={symbolDock.panelCaretSelectorRef}
            boxSelectorRef={symbolDock.panelBoxSelectorRef}
            placeholder="先写答案，另起一行写「解析：」再写解题过程（长度不限，1/2、√3、x² 等写法都认）"
          />
        ) : (
          <Textarea
            className="border-0 ring-0 focus-within:ring-0 rounded-xl"
            // autoHeight：答案/解题过程动辄几十行，固定 128px 高度意味着长按选一段文字时
            // 要靠在原生组件内部滚动，选择手柄和文字对不上（思傅 2026-10-31「选择很不方便」）。
            // 改成随内容长高、滚动交给外层页面，手感与微信聊天输入框一致。
            autoHeight
            style={{ minHeight: 128 }}
            value={value}
            placeholder="先写答案，另起一行写「解析：」再写解题过程（长度不限，1/2、√3、x² 等写法都认）"
            maxlength={-1}
            cursor={cursor}
            focus={focus}
            blurEdge={blurEdge}
            nudgeSel={nudgeSel}
            showConfirmBar={symbolDock ? symbolDock.textareaBridge.showConfirmBar : true}
            cursorSpacing={symbolDock?.keyboardCursorSpacing}
            revealBox={revealBox && symbolDock ? { ...revealBox, reveal: symbolDock.revealBoxReveal } : revealBox}
            onClick={(e) => symbolDock?.textareaBridge.onDockTap(e)}
            onTouchEnd={(e) => symbolDock?.textareaBridge.onDockTouchEnd(e)}
            onInput={(e) => {
              tr('ans.onInput', { len: e.detail.value.length, cur: typeof e.detail.cursor === 'number' ? e.detail.cursor : -1, tail: e.detail.value.slice(-2) })
              onInput(e.detail.value, e.detail.cursor)
              symbolDock?.textareaBridge.onDockInput(e.detail.cursor, e.detail.value)
            }}
            // 失焦：把离开时的真实光标交给页面（useCaret.blur 会记下它并写进 cursor 属性，
            // 重新聚焦才落在用户离开处）；聚焦只补记位置（手指点选换位没有输入事件）
            onBlur={(e) => {
              const c = (e.detail as { cursor?: number } | undefined)?.cursor
              onBlurCaret?.(c)
              symbolDock?.textareaBridge.onDockBlur(c)
            }}
            onFocus={(e) => {
              if (symbolDock?.textareaBridge.onDockFocus(e) === false) return
              const c = (e.detail as { cursor?: number } | undefined)?.cursor
              onCaret?.(c)
              onBoxFocus?.(c)
            }}
          />
        )}

        <Text className="block text-xs text-muted-foreground mt-2">
          「解析：」之后的内容会单独存为解题过程，导出 Word/PDF 时分「正确答案」「解析」两段；不写这一行就整段当答案。
        </Text>
      </Card>

      {preview ? (
        <Card className="rounded-2xl border-border p-4 mb-2">
          {value.trim() ? (
            <MathText text={readableToLatex(value)} />
          ) : (
            <Text className="block text-sm text-muted-foreground">（暂无内容，写点什么再预览）</Text>
          )}
        </Card>
      ) : null}
    </View>
  )
}
