// 模块 180：D-266「从题面图裁图」对图片条目 / 旧版 images 误报「本题没有题面图」
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-17 真机验收：新加入一道物理题（拍照只存图 → 识别文字 → 核对 →
//   保存修改），点「＋ 从题面图裁图」弹 toast「本题没有题面图，请用相册/拍照加图」，
//   但本题中是有题图的。
//   生产库该条 `kind='image'`：`content.question_images` 恒空（主图在 file_key → item.url），
//   识别文字写在 `content.question`（141 字）。旧实现只读 item.question_image_urls
//   （来自 content.question_images）⇒ 图片条目与旧版 content.images 条目恒误报。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 候选来源含三类：question_image_urls / kind==='image' 主图(url||thumb_url) / image_urls
//   A2 question_image_urls 必须仍是第一优先（题目条目多图语义不变）
//   B1 toast 提示必须在兜底之后（提前 return 就会把「有图」判成无图）
//   C1 决策台账 D-266 在场（含 kind=image 证据与未真机复验口径）

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M180', 'D-266 从题面图裁图：图片来源兜底（image 条目主图 / 旧版 images）')

const ROOT = path.resolve(process.cwd(), '..')
const DETAIL = 'src/pages/detail/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

const handlerBody = (s) => {
  const i = s.indexOf('const handleAddFigureFromQuestionImage = ')
  if (i < 0) return ''
  const j = s.indexOf('const handleFigureUploaded', i)
  return j > i ? s.slice(i, j) : s.slice(i, i + 1600)
}

m.test('A1 裁图源兜底覆盖图片条目主图与旧版 images', (c) => {
  const fn = handlerBody(stripComments(read(DETAIL)))
  c.ok(!!fn, '找不到 handleAddFigureFromQuestionImage（结构变了要同步本断言）')
  if (!fn) return
  c.ok(/item\?\.kind === 'image'/.test(fn) && /item\.url \|\| item\.thumb_url/.test(fn),
    '🔴 D-266：kind=image 条目主图在 item.url / thumb_url，question_images 恒空 —— 必须兜底')
  c.ok(/item\?\.image_urls/.test(fn),
    'D-266：旧版 question 条目兜底图在 content.images → item.image_urls，同样不在 question_image_urls')
})

m.test('A2 question_image_urls 仍是第一优先（题目条目语义不动）', (c) => {
  const fn = handlerBody(stripComments(read(DETAIL)))
  c.ok(!!fn, '找不到 handleAddFigureFromQuestionImage')
  if (!fn) return
  const qIdx = fn.indexOf('question_image_urls')
  const imgIdx = fn.indexOf("item?.kind === 'image'")
  const legIdx = fn.indexOf('item?.image_urls')
  c.ok(qIdx >= 0 && imgIdx > qIdx && legIdx > imgIdx,
    '🔴 顺序必须是 question_image_urls → kind=image 主图 → image_urls：先读专属数组，再兜底')
})

m.test('B1 「没有题面图」提示必须在全部兜底之后（不得提前 return）', (c) => {
  const fn = handlerBody(stripComments(read(DETAIL)))
  c.ok(!!fn, '找不到 handleAddFigureFromQuestionImage')
  if (!fn) return
  const toastIdx = fn.indexOf('本题没有题面图')
  const qIdx = fn.indexOf('question_image_urls')
  const imgIdx = fn.indexOf("item?.kind === 'image'")
  const legIdx = fn.indexOf('item?.image_urls')
  c.ok(toastIdx > 0 && toastIdx > qIdx && toastIdx > imgIdx && toastIdx > legIdx,
    '🔴 D-266：早退 toast 是本次缺陷本身；`!urls.length` 判空必须放在三类来源之后')
  c.ok(/if \(urls\.length === 1\) \{ setReframeSlot\(null\); setFigEditorSrc\(urls\[0\]\); return \}/.test(fn),
    '单图直进编辑器、多图 actionSheet 的原交互必须保留')
})

m.test('C1 决策台账 D-266 在场（含证据与未真机口径）', (c) => {
  const d = read(DECISION)
  const i = d.indexOf('## D-266')
  c.ok(i > 0, '`docs/design/method/decision-log.md` 缺 D-266 条目')
  const sec = i > 0 ? d.slice(i, i + 2400) : ''
  c.ok(/kind='image'|kind=image/.test(sec) && /question_images|question_image_urls/.test(sec),
    'D-266 必须记录根因：kind=image 的 question_images 恒空、主图在 url')
  c.ok(/M180/.test(sec) && /未真机|真机复验|复验/.test(sec),
    'D-266 必须写清门禁与真机复验状态（未复验不宣称已修复上线）')
})

export default m
