// 模块 247：D-339 iOS 光标微调 focus:false 边沿试探（思傅 2026-12-27 拍板「仅 iOS 放宽 focus:false 边沿试探」）
//
// 这是 D-226「两端同一条路径 / ⛔ 平台分支」的定向豁免，仅用于 iOS A3「← → 不能移动」：
//   · 平台判断只出现在 src/utils/use-caret.ts（isIOS），⛔ 不进 ui/textarea.tsx 等组件；
//   · 组件收一个语义无关的受控布尔 blurEdge，focus:false 全组件恰好 1 处且只在 blurEdge 下；
//   · 仅「微调 + iOS」走 focus:false → IOS_BLUR_EDGE_MS(320ms) → cursor + focus:true 同批重聚焦；
//     D-342 真机复测：去掉「已聚焦」门槛（手指点框聚焦时 caret 状态仍是 false），90→320ms 等键盘收起动画；
//   · 安卓 / 插入 / 打字链路 blurEdge 恒 false、逐字节不变；CARET_RELEASE_MS=400 未破。
//
// ⚠️ 试探性质：真机未验证，⛔ 不宣称「已解决 iOS 光标问题」；删掉 focusAt 的 opts.blurEdge
//   分支即可整体回退。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M247', 'D-339 iOS 光标微调 focus:false 边沿试探')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const bare = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const CARET = 'src/utils/use-caret.ts'
const INSERT = 'src/lib/use-symbol-insert.ts'
const TA = 'src/components/ui/textarea.tsx'
const SOLUTION = 'src/components/answer-solution-editor.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'
const LOG = 'docs/design/method/decision-log.md'

m.test('D-339：平台判断只在 use-caret.ts，组件收受控 blurEdge 不做平台分支', async (c) => {
  const caret = bare(CARET)
  c.ok(/getSystemInfoSync\(\)\.platform === 'ios'/.test(caret), 'use-caret 须有 isIOS 判定')
  c.ok(/IOS_BLUR_EDGE_MS\s*=\s*320/.test(caret), '边沿窗口须为 320ms（D-342：等 iOS 键盘收起动画）')
  for (const f of [TA, SOLUTION, DETAIL, MEMORY, INSERT]) {
    const src = bare(f)
    c.ok(!/IS_IOS|PLATFORM|isIOS|getSystemInfoSync/.test(src), `${f} 不得出现平台判断（D-339 只放 use-caret）`)
  }
  c.ok(/blurEdge\?: boolean/.test(read(TA)), 'TextareaProps 须声明 blurEdge')
  c.ok(/blurEdge\?: boolean/.test(read(SOLUTION)), 'AnswerSolutionEditor 须声明 blurEdge')
})

m.test('D-339/D-342：focusAt 仅 iOS + 微调才走 focus:false 边沿，其余逐字节不变', async (c) => {
  const caret = bare(CARET)
  c.ok(/focusAt:\s*\(pos:\s*number,\s*value\?: string,\s*opts\?: \{ blurEdge\?: boolean \}\)/.test(caret),
    'focusAt 须支持 opts.blurEdge 第三参')
  c.ok(/if \(opts\?\.blurEdge && isIOS\(\)\)/.test(caret),
    '须「微调 + iOS」两条件即走边沿分支（D-342 去掉 focusedRef 门槛）')
  c.ok(/setBlurEdge\(true\)/.test(caret) && /setBlurEdge\(false\)/.test(caret),
    '须先置 blurEdge=true 再在边沿窗口后置 false')
  c.ok(/applyShot\(p, len, true\)[\s\S]{0,120}setFocused\(true\)/.test(caret),
    '边沿窗口后须 cursor 与 focus:true 同批下发')
  c.ok(/CARET_RELEASE_MS\s*=\s*400/.test(caret), '400ms 用过即撤不得破（D-225）')
  c.ok(/clearBlurEdge\(\)/.test(caret), '须有 clearBlurEdge 清理残留开关')
  c.ok(!/hideKeyboard/.test(caret), '⛔ use-caret 不得直接收键盘（与 useSymbolInsert 分工清晰）')
})

m.test('D-339：useCaretNudge 请求 blurEdge，且不收键盘 / 不改文本 / 无平台分支', async (c) => {
  const body = bare(INSERT).slice(bare(INSERT).indexOf('export function useCaretNudge('))
  c.ok(/caret\.focusAt\(next,\s*cur,\s*\{\s*blurEdge:\s*true\s*\}\)/.test(body),
    '微调须请求 blurEdge:true')
  c.ok(/caret\.releaseCursor\(\)/.test(body) && body.indexOf('caret.releaseCursor()') < body.indexOf('caret.focusAt('),
    '仍须先 releaseCursor 再 focusAt')
  c.ok(!/hideKeyboard/.test(body) && !/\bwrite\(/.test(body), '微调本身不收键盘、不改文本')
})

m.test('D-339：focus:false 全组件恰好 1 处且只由 blurEdge 触发；五处接线齐全', async (c) => {
  const ta = bare(TA)
  c.eq((ta.match(/\{\s*focus:\s*false\s*\}/g) || []).length, 1, 'focus:false 全组件恰好 1 处')
  c.ok(/blurEdge \? \{ focus: false \} : \(focusProp \? \{ focus: true \} : undefined\)/.test(ta),
    'focus:false 必须只在 blurEdge 受控开关下')
  c.eq((read(DETAIL).match(/blurEdge=\{[qa]Caret\.blurEdge\}/g) || []).length, 4,
    '详情页题干 2 + 答案 2 共 4 处须接 blurEdge')
  c.ok(/blurEdge=\{contentCaret\.blurEdge\}/.test(read(MEMORY)), '记忆页内容框须接 blurEdge')
  c.ok(/blurEdge=\{blurEdge\}/.test(read(SOLUTION)), 'AnswerSolutionEditor 须透传 blurEdge')
})

m.test('D-339：台账在场并标注试探性质', async (c) => {
  const log = read(LOG)
  c.ok(/## D-339/.test(log), 'decision-log 须有 D-339')
  c.ok(/试探|不宣称.*已解决/.test(log), '须诚实标注试探性质')
})

export default m
