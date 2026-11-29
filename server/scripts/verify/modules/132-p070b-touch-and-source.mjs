// 模块 132：裁剪纵向手势 + 来源页选中居中 + ＋承接 Word 续加（P-070b / D-180）
//
// 思傅 2026-11-29 反馈三处：
//   ① 上下裁剪框仍不能选择并移动——根因是 P-068 用 catchTouchMove: true（布尔值），
//      Taro 4 的 View 根本不认这个 prop，纵向 touchmove 冒泡到外层 ScrollView 被吞；
//      正确写法是 View 官方 prop catchMove。同型 bug 在 wrongq-box-editor 一并修。
//   ② 来源页多图切换时选中的页停在开头，每次要往后划——给 ScrollView 加
//      scrollIntoView + alignment=center，选中项自动居中。
//   ③ 「＋」满 9 页提示「最多添加 9 页」，但下方「续加 Word 图」能加到 60——
//      把续加能力并入「＋」，删掉两处独立续加键。
// 三处均纯前端，真机观感由思傅验收。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M132', '裁剪纵向手势与来源页交互（P-070b）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const EDITOR = 'src/components/image-editor.tsx'
const BOX = 'src/components/wrongq-box-editor.tsx'
const RECOG = 'src/pages/recognize/index.tsx'

m.test('A1 三处触摸层统一用 catchMove，杜绝 catchTouchMove 错误写法', (c) => {
  const editor = read(EDITOR)
  const box = read(BOX)

  // image-editor：裁剪层 + 框选补擦层两处都要 catchMove
  const cropAt = editor.indexOf('id="cropTouchLayer"')
  const crop = editor.slice(cropAt, cropAt + 500)
  c.ok(/\bcatchMove\b/.test(crop), '裁剪触摸层必须用 catchMove')
  c.ok(!/catchTouchMove:\s*true/.test(crop), '裁剪层不得回退到 catchTouchMove: true')
  const eraseAt = editor.indexOf('id="eraseTouchLayer"')
  c.ok(/\bcatchMove\b/.test(editor.slice(eraseAt, eraseAt + 500)), '框选补擦层必须用 catchMove')

  // wrongq-box-editor：同源 bug 一并修
  const boxAt = box.indexOf('id="wrongqBoxLayer"')
  const boxLayer = box.slice(boxAt, boxAt + 500)
  c.ok(/\bcatchMove\b/.test(boxLayer), '题号框选触摸层必须用 catchMove')
  c.ok(!/catchTouchMove:\s*true/.test(boxLayer), '题号框选层不得回退到 catchTouchMove: true')

  // 全仓源码不允许再有 catchTouchMove: true（注释里的说明文字含 catchTouchMove 不算）
  const all = [EDITOR, BOX, RECOG].map(read).join('\n')
  c.ok(!/\{\.\.\.\(\{\s*catchTouchMove:\s*true/.test(all), '不得再有 spread 形式的 catchTouchMove: true')
})

m.test('A2 来源页切换条：选中项自动居中', (c) => {
  const s = read(RECOG)
  const at = s.indexOf('scrollIntoView={`board-page-thumb-${activePage}`}')
  c.ok(at > 0, '切换条必须按 activePage 设 scrollIntoView')
  const strip = s.slice(s.indexOf('多图切换条'), s.indexOf('多图切换条') + 900)
  c.ok(/scrollIntoViewAlignment="center"/.test(strip), '必须居中对齐，选中页不能停在开头')
  c.ok(/scrollWithAnimation/.test(strip), '滚动要带动画，避免生硬跳变')
  c.ok(/id=\{`board-page-thumb-\$\{i\}`\}/.test(strip), '每个缩略页须有对应 id 供 scrollIntoView 定位')
})

m.test('A3 ＋承接 Word 续加，删除独立续加键', (c) => {
  const s = read(RECOG)
  // 统一入口存在且优先续加
  c.ok(/const handleAddSource = \(\) => \{/.test(s), '须有统一「＋」处理函数')
  const fn = s.slice(s.indexOf('const handleAddSource'), s.indexOf('const handleAddSource') + 500)
  c.ok(/wordBatch\.next < wordBatch\.total/.test(fn), '「＋」须判断有 Word 后续图')
  c.ok(/addBoardPagesFromLibraryDoc\(wordBatch\.doc, wordBatch\.next\)/.test(fn), '「＋」须调用续加')
  c.ok(/void addBoardPages\(\)/.test(fn), '无 Word 后续图时仍走原拍照/选图')
  // 切换条的 ＋ 走统一入口（缩略图列表较长，取到 ScrollView 结束）
  const stripStart = s.indexOf('多图切换条')
  const ui = s.slice(stripStart, s.indexOf('</ScrollView>', stripStart))
  c.ok(/onClick=\{handleAddSource\}/.test(ui), '切换条「＋」须接 handleAddSource')
  // 两处独立「续加 Word 图」按钮已删（只剩注释/提示文案里的说明）
  const btnCalls = [...s.matchAll(/续加 Word 图（/g)].length
  c.ok(btnCalls === 0, `不得再有独立「续加 Word 图」按钮，实际残留 ${btnCalls}`)
  c.ok(/点「＋」继续加/.test(s) || /点上方「＋」续加/.test(s), '提示文案须改指向「＋」')
})
export default m
