// 模块 119：详情页三段式区域顺序（D-162）
//
// 思傅 2026-11-27 实拍反馈：11.18 花坛题（b410966d）的「解答图（答题卡）」
// 排在题干文字之前，读起来像题面的一部分；而「答案与解题过程」又被
// 「相似 / 变式题」挤到视觉子项。本模块用源码位置断言锁死：
//   题目区（原图→题干文字→切图预览） → 解答区（解答图→文字解析→附件/搜题）
//   → 相似/变式题（最末、默认收起）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M119', '详情页区域划分与顺序')
const ROOT = path.resolve(process.cwd(), '..')
const src = fs.readFileSync(path.join(ROOT, 'src/pages/detail/index.tsx'), 'utf8')
const pos = (needle, from = 0) => src.indexOf(needle, from)

m.test('A1 题目条目：题目区 → 解答区 → 相似题 → 删除', (c) => {
  // 题目分支从 kind=image 的早 return 之后算起
  const branch = pos("if (item && item.kind === 'image')")
  c.ok(branch > 0, '能定位图片分支早 return')
  const q = pos('>题目区<', branch)
  const aimg = pos('>解答图（答题卡）<', q)
  const aText = pos('>答案与解题过程<', aimg)
  const similar = pos('相似 / 变式题', aText)
  const del = pos('删除这条记录', similar)
  c.ok(q > branch, '题目区须在题目分支开头')
  c.ok(aimg > q, '解答图须在题目区之后')
  c.ok(aText > aimg, '文字答案须与解答图同区、排在解答图之后')
  c.ok(similar > aText, '相似/变式题须在答案区之后')
  c.ok(del > similar, '相似/变式题须在删除入口之前、即整页最末功能块')
})

m.test('A2 解答图不再插在题目原图与题干文字之间', (c) => {
  const branch = pos("if (item && item.kind === 'image')")
  const qimg = pos('question_image_urls?.length ? (', branch)
  const qText = pos('题干文字', qimg)
  // figureSection 定义在两个分支之前，靠 {figureSection} 的**渲染位置**验证顺序
  const figRender = pos('{figureSection}', qText)
  const aimg = pos('>解答图（答题卡）<', figRender)
  c.ok(qimg > branch && qText > qimg, '题目原图在前、题干文字在后')
  c.ok(figRender > qText, '带图题干预览须紧跟题干文字（同属题目区）')
  c.ok(aimg > figRender, '解答图须在带图预览之后，不得夹在题干中间')
})

m.test('A3 相似题默认收起、按需拉取', (c) => {
  c.ok(/onClick=\{toggleSimilar\}/.test(src), '相似题区块须走 toggleSimilar 展开')
  c.ok(/if \(next && !similar\.length && item\)/.test(src), '仅在展开且未加载时请求后端')
  c.ok(/fetchSimilar\(item\.id, 5\)/.test(src), '保留后端相似题调用（思傅 2026-11-27 决定保留）')
})

m.test('A4 图片条目也按「题目区 → 解答区」分段', (c) => {
  const branch = pos("if (item && item.kind === 'image')")
  const next = pos("if (item && item.kind === 'question')", branch)
  const window = next > branch ? src.slice(branch, next) : src.slice(branch)
  const q = window.indexOf('>题目区<')
  const a = window.indexOf('>解答区<')
  c.ok(q > 0, '图片分支须有题目区标题')
  c.ok(a > q, '图片分支解答区须在题目区之后')
})

export default m
