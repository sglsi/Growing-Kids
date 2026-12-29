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

m.test('D-241/D-351：题干/答案/记忆全部接入 useSymbolDock（键盘态 caret.nudge + 面板态零键盘 nudgeInPanel）', async (c) => {
  const dockHook = bare('src/lib/use-symbol-dock.ts')
  const dockLayer = bare('src/components/symbol-dock.tsx')
  // D-356（思傅 2026-12-29 真机反馈 + 拍板 A）：键盘态固定栏只留 Ω 数学符号 / 完成，
  // 删除/回车/←→ 全部并入数学符号面板（面板态零聚焦零键盘动作，不再出现键盘收放/框架跳动）
  c.ok(dockHook.includes('const nudgeInPanel = useCallback') && !/keyboardNudge|keyboardDelete|keyboardNewline|enqueueKeyboardOp/.test(dockHook), 'D-356：键盘态编辑入口/队列已移除，仅面板保留 nudgeInPanel')
  const panelNudge = dockHook.slice(dockHook.indexOf('const nudgeInPanel = useCallback'), dockHook.indexOf('const newlineInPanel'))
  c.ok(panelNudge.includes('nudgeDockPos('), '面板态 ← → 须走 nudgeDockPos 纯位置推进')
  c.ok(!/write\(|onDirty|hideKeyboard|focusAt|insertAt|setTimeout/.test(panelNudge), '⛔ 面板态 nudgeInPanel 不得改文本、标脏、收键盘、聚焦或设定时器')

  c.ok(/qSymbolDock = useSymbolDock\(\{[\s\S]{0,200}caret: qCaret/.test(detail), '详情页题干未创建 qSymbolDock')
  c.ok(/aSymbolDock = useSymbolDock\(\{[\s\S]{0,200}caret: aCaret/.test(detail), '详情页答案未创建 aSymbolDock')
  c.ok(/contentSymbolDock = useSymbolDock\(\{[\s\S]{0,200}caret: contentCaret/.test(memory), '记忆页内容框未创建 contentSymbolDock')
  c.ok((detail.match(/<SymbolDockLayer dock=\{qSymbolDock\} \/>/g) || []).length === 2, '详情页两分支须挂 qSymbolDock 的 SymbolDockLayer')
  c.ok((detail.match(/symbolDock=\{aSymbolDock\}/g) || []).length === 2, '答案合并编辑框两分支须接 aSymbolDock')
  c.ok(memory.includes('<SymbolDockLayer dock={contentSymbolDock} />'), '记忆页须挂 contentSymbolDock 的 SymbolDockLayer')
  c.ok(!dockLayer.includes('keyboardNudge') && !dockLayer.includes('keyboardDelete') && !dockLayer.includes('keyboardNewline'), 'D-356：键盘态固定栏不再有 ←→/删除/回车 按钮')
  c.ok(dockLayer.includes('dock.openSymbols') && dockLayer.includes('dock.finishKeyboard'), '键盘态固定栏只保留 Ω 数学符号 / 完成')
  c.ok(dockLayer.includes('dock.panelNudgeSupported ?') && dockLayer.includes('dock.deleteInPanel') && dockLayer.includes('dock.newlineInPanel'), '数学符号面板须接 ←→（按 panelNudgeSupported 条件渲染，安卓不显示）/删除/回车')
  c.ok(dockLayer.includes('dock.nudgeInPanel(-1)') && dockLayer.includes('dock.nudgeInPanel(1)'), '符号面板须接 nudgeInPanel ±1')
  for (const f of ['src/lib/use-symbol-dock.ts', 'src/components/symbol-dock.tsx', SOLUTION, DETAIL, MEMORY]) {
    c.ok(!/IS_IOS|PLATFORM|isIOS/.test(bare(f)), `${f} 出现平台分支（D-226 明令禁止）`)
  }
})

export default m
