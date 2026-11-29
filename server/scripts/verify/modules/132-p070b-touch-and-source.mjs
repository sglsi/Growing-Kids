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

m.test('A2 来源页切换条：选中项自动居中（微信无 alignment，必须手算 scrollLeft）', (c) => {
  const s = read(RECOG)
  // 2026-11-29 二次修正：微信 scroll-view 只有 scroll-into-view（滚到可见），
  // 没有 scroll-into-view-alignment —— 上一版靠它居中，真机根本不会居中。
  c.ok(!/scrollIntoViewAlignment/.test(s.slice(s.indexOf('多图切换条'), s.indexOf('多图切换条') + 2000)), '不得再用 scrollIntoViewAlignment：微信 scroll-view 无此属性，居中不会生效')
  c.ok(/const centerPageThumb = \(i: number\) => \{/.test(s), '须有手算居中函数 centerPageThumb')
  const fn = s.slice(s.indexOf('const centerPageThumb'), s.indexOf('const centerPageThumb') + 1600)
  c.ok(/boundingClientRect\(\)/.test(fn) && /scrollOffset\(\)/.test(fn), '须测量容器宽与当前滚动偏移')
  c.ok(/cw \/ 2/.test(fn), '目标偏移须扣掉容器半宽才叫居中')
  c.ok(/setBoardScrollLeft\(want\)/.test(fn), '须写回受控 scrollLeft')
  const stripStart = s.indexOf('多图切换条')
  const strip = s.slice(stripStart, s.indexOf('</ScrollView>', stripStart))
  c.ok(/scrollLeft=\{boardScrollLeft\}/.test(strip), 'ScrollView 须受控 scrollLeft')
  c.ok(!/scrollIntoView=\{/.test(strip), '不得回退 scrollIntoView（只能滚到可见，不居中）')
  c.ok(/id="boardPageStrip"/.test(strip), '切换条须有 id 供测量')
  const sw = s.slice(s.indexOf('const switchPage'), s.indexOf('const switchPage') + 500)
  c.ok(/centerPageThumb\(i\)/.test(sw), '切换页须触发居中')
})

m.test('A4 裁剪命中判定：四角优先 + 边按跨度独立 + 最小 24px 半径', (c) => {
  const s = read(EDITOR)
  const fn = s.slice(s.indexOf('const hitTarget ='), s.indexOf('const hitCorner ='))
  c.ok(/const MIN_HIT = 24/.test(fn), '命中半径下限 24px（旧 10px 真机手指点不中，表现为时好时坏）')
  c.ok(/inSpanX/.test(fn) && /inSpanY/.test(fn), '上下边/左右边须各自限定跨度，不能跨轴抢手势')
  c.ok(/corners\.sort/.test(fn), '四角须优先于四条边')
  c.ok(!/midBand/.test(fn), '旧的 midBand 特例须移除（新算法已覆盖窄图）')
  const ef = s.slice(s.indexOf('const enterFraming = '), s.indexOf('const enterFraming = ') + 1000)
  c.ok(/layerMeasuredRef\.current = false/.test(ef), '进入裁剪须作废旧矩形缓存，否则换算出的 rx/ry 整体偏移')
  c.ok(/measureLayer\(\)/.test(ef), '进入裁剪须重新测量触摸层')
})

m.test('A3 ＋承接 Word 续加，删除独立续加键', (c) => {
  const s = read(RECOG)
  // 统一入口存在且优先续加
  c.ok(/const handleAddSource = \(\) => \{/.test(s), '须有统一「＋」处理函数')
  const fn = s.slice(s.indexOf('const handleAddSource'), s.indexOf('const handleAddSource') + 1400)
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
m.test('A5 Word 图取完后「＋」提示真实原因，不误报 9 页', (c) => {
  const s = read(RECOG)
  // 最后一批加完时不得把游标置 null —— 置 null 会让「＋」退回拍照入口、撞 9 页上限
  const at = s.indexOf('const next = offset + added.length')
  c.ok(at > 0, '须能定位 Word 续加游标计算处')
  const seg = s.slice(at, at + 800)
  c.ok(/setWordBatch\(\{ doc: d, total: wordCap, next \}\)/.test(seg), '最后一批也须保留游标（next===total），否则「＋」退回拍照入口误报 9 页')
  c.ok(!/setWordBatch\(next < Math\.min\(r\.total, MAX_WORD_BOARD_PAGES\)/.test(seg), '不得再用三元把游标置 null')
  const fn = s.slice(s.indexOf('const handleAddSource'), s.indexOf('const handleAddSource') + 1800)
  c.ok(/wordBatch\.next >= wordBatch\.total && boardPages\.length >= MAX_BOARD_PAGES/.test(fn), '已加完且满页时须识别出「Word 已取完」')
  c.ok(/这份 Word 的图已全部加入/.test(fn), '文案须说明是文档结尾，而不是「最多 9 页」')
})

export default m
