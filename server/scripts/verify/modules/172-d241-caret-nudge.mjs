// 模块 172：D-241 通用光标微调键（思傅「方案 2」）
//
// 背景（2026-12-10）：iOS 点击连续字母串（SHDJ）会按词边界吸附到词首/词尾。
//   这是系统标准交互，小程序侧没有开关；D-218/D-225 又锁死「点击定位归原生」。
//   方案 2 = 在符号栏加 ← → 单字符微调键，让用户点词首/词尾后自己挪到目标位。
//
// 🔴 本模块只锁「走共享 caret 通道、两端都有、没有平台分支」这一契约。
//   ⛔ 不宣称修好了 iOS 词边界吸附；真机行为未验收。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M172', 'D-241 通用光标微调键')
const ROOT = path.resolve(process.cwd(), '..')
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
/** 去注释，避免把注释里的历史反面教材当成实现 */
const bare = (file) => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const HOOK = 'src/lib/use-symbol-insert.ts'
const BAR = 'src/components/math-symbol-bar.tsx'
const SOLUTION = 'src/components/answer-solution-editor.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'
const CARET = 'src/utils/use-caret.ts'

const hook = bare(HOOK)
const bar = bare(BAR)
const solution = bare(SOLUTION)
const detail = bare(DETAIL)
const memory = bare(MEMORY)

m.test('D-241/D-344：useCaretNudge 是唯一的微调入口，统一委托 caret.nudge', async (c) => {
  c.ok(/export function useCaretNudge\(/.test(hook), '缺 useCaretNudge 共享 hook')
  const body = hook.slice(hook.indexOf('export function useCaretNudge('))
  c.ok(/caret\.nudge\(direction,\s*read\(\)\)/.test(body), '微调须委托 caret.nudge(direction, read())（D-344 位置计算收口）')
  c.ok(!/\bcaret\.focusAt\(/.test(body), '⛔ 不许在 hook 里再先算位置再 focusAt（iOS 起点必须先等 blur 真实 cursor）')
  // 安卓非 iOS 分支仍在 useCaret.nudge 内沿用 position → releaseCursor → focusAt
  const caretSrc = bare(CARET)
  c.ok(/export function useCaret\(/.test(caretSrc) && /\bnudge: \(direction: -1 \| 1, value: string\) => void/.test(caretSrc), 'Caret 须暴露 nudge 接口')
  c.ok(!/Math\.max|pos\s*\+\s*direction/.test(bar), '⛔ 符号栏不许自己算位置，只发方向')
})

m.test('D-241：微调不收键盘、不改文本、不做平台分支', async (c) => {
  const body = hook.slice(hook.indexOf('export function useCaretNudge('))
  c.ok(!/hideKeyboard/.test(body), '微调连点场景不得收键盘')
  c.ok(!/\bwrite\(/.test(body), '微调不得改文本')
  c.ok(!/\bonDirty\b/.test(body), '微调没有内容变化，不该标脏')
  for (const file of [HOOK, BAR, SOLUTION, DETAIL, MEMORY]) {
    const src = bare(file)
    c.ok(!/IS_IOS|PLATFORM|isIOS/.test(src), `${file} 出现平台分支（D-226 明令禁止）`)
  }
  c.ok(!/selection-start|selection-end|selectionStart|selectionEnd/.test(hook), '⛔ hook 层不许直接碰 selection-*（只由 useCaret/组件受控下发）')
  c.ok(!/caretIndexFromPoint|textareaHitPoint/.test(hook), '⛔ 不许坐标→索引（D-218/D-225 已否）')
})

m.test('D-241：useCaret 的 400ms 用过即撤未被破坏', async (c) => {
  const src = bare(CARET)
  c.ok(/CARET_RELEASE_MS\s*=\s*400/.test(src), 'CARET_RELEASE_MS 被改')
  c.ok(/const releaseCursor = useCallback/.test(src), 'releaseCursor 被删')
  c.ok(/const focusAt = useCallback/.test(src), 'focusAt 被删')
  c.ok(!/decideBlurCursor\(/.test(src), '⛔ blur 不许再写 cursor（D-225）')
})

m.test('D-241：符号栏 ← → 两端都有，且只在提供回调时显示', async (c) => {
  c.ok(/onMoveCaret\?: \(direction: -1 \| 1\) => void/.test(bar), 'Props 缺 onMoveCaret 契约')
  c.ok(/\{onMoveCaret \? \(/.test(bar), '没有条件渲染判断')
  c.ok(/onClick=\{\(\) => onMoveCaret\(-1\)\}/.test(bar), '缺左移按钮')
  c.ok(/onClick=\{\(\) => onMoveCaret\(1\)\}/.test(bar), '缺右移按钮')
  c.ok(/Math\.max|pos\s*\+\s*direction/.test(bar) === false, '⛔ 符号栏不许自己算位置，只发方向')
})

m.test('D-241：题干/答案/记忆三处输入框全部接到同一个 hook', async (c) => {
  const qNudge = /useCaretNudge\(\{ caret: qCaret, read: \(\) => qDraftRef\.current \}\)/.test(detail)
  const aNudge = /useCaretNudge\(\{ caret: aCaret, read: \(\) => aDraftRef\.current \}\)/.test(detail)
  const mNudge = /useCaretNudge\(\{ caret: contentCaret, read: \(\) => contentRef\.current \}\)/.test(memory)
  c.ok(qNudge, '详情页题干未创建 nudgeQuestionCaret')
  c.ok(aNudge, '详情页答案未创建 nudgeAnswerCaret')
  c.ok(mNudge, '记忆页内容框未创建 nudgeContentCaret')
  const questionBars = (detail.match(/<MathSymbolBar id="question-sym-bar" onInsert=\{insertQuestionSymbol\} onMoveCaret=\{nudgeQuestionCaret\} onOpenChange=\{setQSymOpen\} \/>/g) || []).length
  c.ok(questionBars === 2, `详情页题干两个分支应都接微调键与 D-350 符号栏接线，实得 ${questionBars}`)
  const answerEditors = (detail.match(/onInsert=\{insertAnswerSymbol\}\s+onMoveCaret=\{nudgeAnswerCaret\}/g) || []).length
  c.ok(answerEditors === 2, `答案编辑框两个分支应都接微调键，实得 ${answerEditors}`)
  c.ok(/<MathSymbolBar id="memory-sym-bar" onInsert=\{insertContentSymbol\} onMoveCaret=\{nudgeContentCaret\} onOpenChange=\{setContentSymOpen\} \/>/.test(memory), '记忆页符号栏未接微调键与 D-350 接线')
  c.ok(/onMoveCaret/.test(solution), '答案合并编辑框未透传 onMoveCaret')
  c.ok(/<MathSymbolBar id="answer-sym-bar" onInsert=\{onInsert\} onMoveCaret=\{onMoveCaret\} onOpenChange=\{onSymbolOpenChange\} \/>/.test(solution), '答案合并编辑框的符号栏未透传')
})

export default m
