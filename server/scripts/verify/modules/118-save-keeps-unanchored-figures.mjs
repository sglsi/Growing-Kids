// 模块 118：详情页「保存修改」不得冲掉无 [图N] 锚点的切图（D-160）
//
// 事故（思傅 2026-11-27 实拍反馈）：
//   11.17 数学24（5e368b4e）题干预览里三幅图都在；11.29 周长之和（3b30d2e5）
//   与 11.18 花坛（b410966d）在「识别文字 → 追加/替换题干 → 保存修改」后
//   图全没了。生产核对 question_inline_figures 被写成 []，blob 文件仍在。
//
// 根因：handleSave 旧代码按题干里的 [图N] 标记过滤要保存的图。
//   D-155 契约「只存图不改文字」⇒ D-158 补跑写入的切图**故意不带标记**，
//   于是任何一次保存都把全部切图写成空数组。
// 本模块用源码断言锁死这条写链，防止回归。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M118', '保存修改保留无锚点切图')
const ROOT = path.resolve(process.cwd(), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

m.test('A1 handleSave 不再按标记过滤内嵌图', (c) => {
  const src = read('src/pages/detail/index.tsx')
  const start = src.indexOf('const handleSave = async () => {')
  const end = src.indexOf('const handleMoveImage', start)
  c.ok(start > 0 && end > start, '能定位 handleSave 函数体')
  const body = src.slice(start, end > start ? end : start + 8000)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n')
  c.ok(!/usedSlots/.test(body), 'handleSave 代码中不得出现 usedSlots（旧过滤变量）')
  c.ok(!/inlineFigures\.filter\(/.test(body), 'handleSave 中不得按标记 filter 内嵌图')
  c.ok(/const figsToSave = inlineFigures\s*(\r?\n|$)/.test(body), '须原样保留当前 state 里的全部图')
  c.ok(/question_inline_figures:\s*figsToSave\.map\(/.test(body), '保存时须写入完整图数组')
})

m.test('A2 图删除仍有单一显式入口', (c) => {
  const src = read('src/pages/detail/index.tsx')
  c.ok(/const handleRemoveInlineFigure = \(slot: number\) => \{/.test(src), '须保留显式移除函数')
  c.ok(/handleRemoveInlineFigure\(f\.slot\)/.test(src), '图缩略图须挂移除按钮')
  c.ok(/setInlineFigures\(\(prev\) => prev\.filter\(\(f\) => f\.slot !== slot\)\)/.test(src), '移除须同步删 state')
})

m.test('A3 OCR 追加/替换只改题干、不碰图', (c) => {
  const src = read('src/pages/detail/index.tsx')
  const start = src.indexOf('const applyOcrText = (')
  const end = src.indexOf('/**', start)
  const body = src.slice(start, end > start ? end : start + 2500)
  c.ok(start > 0, '能定位 applyOcrText')
  c.ok(!/setInlineFigures/.test(body), 'OCR 追加/替换不得清空或改写内嵌图 state')
  c.ok(/setQContent\(next\)/.test(body), 'OCR 结果须写进题干草案')
})

m.test('A4 补跑脚本仍不写 [图N]（D-155 契约）', (c) => {
  const src = read('server/scripts/backfill-inline-figures.mjs')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n')
  c.ok(!/\[图\$\{/.test(code), '补跑脚本不得生成 [图N] 标记')
  c.ok(/question_inline_figures:\s*built/.test(code), '补跑脚本须写入切图数组')
})

m.test('A5 题干文字不重复显示（D-164：恢复原编辑器 + 配图区只显示图）', (c) => {
  const src = read('src/pages/detail/index.tsx')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n')
  const rule = code.match(/const qTextVisible = qTextOpen === null[\s\S]{0,180}/)
  c.ok(!!rule, '须能定位 qTextVisible 默认规则')
  c.ok(/const qTextVisible = qTextOpen === null \? qContent\.trim\(\)\.length > 0 : qTextOpen/.test(code),
    'D-164：恢复 D-124「有字就展开」，不再因有切图而收起经过光标调试的编辑器')
  c.ok(!/qContent\.trim\(\)\.length > 0 && inlineFigures\.length === 0/.test(code),
    '不得再按 inlineFigures 关掉题干文字框')
  c.ok(/questionRichHtml\('', inlineFigures\.map/.test(code),
    '配图区 RichText 只渲染切出的图，题干文字只由 Textarea 显示一遍')
  c.ok((code.match(/\{qTextVisible \? \(/g) || []).length >= 2,
    '题目条目(kind=question)与图片条目(kind=image)两个分支都须受同一折叠状态控制')
  c.ok((code.match(/id="question-box"/g) || []).length >= 4,
    '两个分支的展开/收起态都须保留 question-box 锚点（键盘避让依赖）')
  // D-351：题干数学符号入口从框上方文档流 MathSymbolBar 升级为底部交替停靠（qSymbolDock + SymbolDockLayer）
  c.ok((code.match(/showConfirmBar=\{qSymbolDock\.textareaBridge\.showConfirmBar\}/g) || []).length >= 2,
    '两个分支的题干编辑器都须接入 qSymbolDock 停靠桥接（保留符号能力，D-351）')
})

export default m
