// 模块 240：D-329 汇总排版按母卷统一缩放系数 k（同卷字号一致 / 题干图形协调 / 超 A4 等比缩减）
//
// ── 触发（思傅 2026-12-26 匿名用户实测）────────────────────────────────────
//   存 6 题（第 1 道原图优化整页图 + 5 道同图自动分题裁图），汇总后第 1 道宽度最小、
//   裁条偏宽；另有「单独框选图形输出时比题干大不少，失去原始协调」。
//   根因：fitRow / singleImageParagraph 逐图各自 min(1, 页宽/w, 0.6×可用高/h)，
//   无统一像素→pt 基准。优化不改宽高比，非根因。
//
// ── 修复口径（D-329）─────────────────────────────────────────────────────
//   ① uniform-scale.ts 纯函数：按 refKey 分组，组内 k = min(1, avail.w/refW, avail.h/refH)
//      （放得下不缩、仅超 A4 才缩、绝不放大）；孤立图按自身尺寸套同公式，不强行铺满。
//   ② pdf.service：fetchImages 下母卷 display 档取尺寸（与裁图同像素空间）挂 scaleRef；
//      PDF/Word 双链先乘 k 再排版，高度上限放宽到 1；文本块不参与母卷缩放。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 契约：uniform-scale.ts 导出 computeUniformScales / uniformScaleForSheet，零 Nest 依赖
//   A2 同卷统一 k：同 refKey 的整页/题条/图形切图 k 相等，字号与比例一致
//   A3 放得下不缩 / 仅超 A4 等比缩减 / 绝不放大 / 孤立局部图不铺满
//   B1 PDF 链：母卷 display 尺寸读取 + 先乘 k + 高度上限放宽到 1
//   B2 Word 链：scalesDocx + singleImageParagraph 与 planImageRow 先乘 k
//   C1 台账 D-329 + 当日日志在场

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M240', 'D-329 汇总排版按母卷统一缩放系数 k')

const ROOT = path.resolve(process.cwd(), '..')
const SCALE = 'server/src/pdf/uniform-scale.ts'
const PDF = 'server/src/pdf/pdf.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-26.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

async function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const src = read(rel)
  const js = ts.transpileModule(src, {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 契约：uniform-scale.ts 导出纯函数、零 Nest 依赖', (c) => {
  const s = read(SCALE)
  c.ok(/export function computeUniformScales\(/.test(s), '须导出 computeUniformScales')
  c.ok(/export function uniformScaleForSheet\(/.test(s), '须导出 uniformScaleForSheet')
  c.ok(!/@Injectable|from '\.|import .*nestjs/.test(s), '纯函数模块不得依赖 Nest/其他源')
  c.ok(/k = Math\.min\(1, availW \/ refW, availH \/ refH\)/.test(s), 'k 须为 min(1, 宽比, 高比)')
})

m.test('A2 同卷统一 k：整页/题条/图形切图 k 相等，题干∶图形保持原始比例', async (c) => {
  const { computeUniformScales } = await loadTs(SCALE, 'd329-scale')
  // 母卷整页 1200×1700（A4 比例）；题条 1100×220；图形切图 300×260（同卷裁出）
  const avail = { width: 527, height: 748 }
  const items = [
    { id: 'whole', width: 1200, height: 1700, refKey: 'm1', refWidth: 1200, refHeight: 1700 },
    { id: 'stem', width: 1100, height: 220, refKey: 'm1', refWidth: 1200, refHeight: 1700 },
    { id: 'fig', width: 300, height: 260, refKey: 'm1', refWidth: 1200, refHeight: 1700 },
  ]
  const r = computeUniformScales(items, avail)
  const ks = items.map((i) => r.get(i.id).k)
  c.ok(ks.every((k) => Math.abs(k - ks[0]) < 1e-9), '同卷三图 k 须严格相等')
  c.ok(r.get('whole').width <= avail.width + 1e-6 && r.get('whole').height <= avail.height + 1e-6,
    '整页乘 k 后须放进 A4 可用区')
  // 题干裁条与图形切图的排版宽比 == 原始宽比（协调关系不失真）
  const ratioBefore = items[1].width / items[2].width
  const ratioAfter = r.get('stem').width / r.get('fig').width
  c.ok(Math.abs(ratioBefore - ratioAfter) < 1e-6, '题干与图形排版宽比须等于原始宽比（协调）')
  // 图形不再比题干大
  c.ok(r.get('fig').width < r.get('stem').width, '图形排版宽须小于题干（不再倒挂）')
})

m.test('A3 放得下不缩 / 仅超 A4 才缩 / 绝不放大 / 孤立局部图不铺满', async (c) => {
  const { computeUniformScales, uniformScaleForSheet } = await loadTs(SCALE, 'd329-scale')
  const avail = { width: 527, height: 748 }
  // 小母卷（能放下）⇒ k=1，不放大
  c.ok(Math.abs(uniformScaleForSheet({ width: 400, height: 560 }, avail) - 1) < 1e-9,
    '母卷小于可用区时 k=1，不放大')
  // 大母卷（超 A4）⇒ 等比缩减、整页放进可用区
  const kBig = uniformScaleForSheet({ width: 1600, height: 2260 }, avail)
  c.ok(kBig > 0 && kBig < 1, '超 A4 时 k∈(0,1) 等比缩减')
  c.ok(1600 * kBig <= avail.width + 1e-6 && 2260 * kBig <= avail.height + 1e-6, '缩减后整页须放进可用区')
  // 孤立局部图（无 refKey）：按自身尺寸，不强行铺满、不放大
  const solo = computeUniformScales([{ id: 'part', width: 300, height: 200 }], avail)
  c.ok(Math.abs(solo.get('part').k - 1) < 1e-9 && Math.abs(solo.get('part').width - 300) < 1e-6,
    '局部小图 k=1 保持原尺寸，不铺满到 527pt')
  // 孤立宽图仍受页宽约束
  const wide = computeUniformScales([{ id: 'wide', width: 1000, height: 400 }], avail)
  c.ok(wide.get('wide').width <= avail.width + 1e-6 && wide.get('wide').k < 1, '超宽孤立图受页宽等比缩减')
})

m.test('B1 PDF 链：母卷 display 尺寸 + 先乘 k + 高度上限放宽', (c) => {
  const s = read(PDF)
  c.ok(/import \{ computeUniformScales \}/.test(s), 'PDF 须引入 computeUniformScales')
  c.ok(/scaleRef\?: \{ key: string; refWidth: number; refHeight: number \}/.test(s), 'SourceMeta 须带 scaleRef')
  c.ok(/source_image_urls\?\.\[0\]/.test(s), '母卷 URL 须取 source_image_urls[0]')
  c.ok(/normalizeImageSource\(await this\.download\(motherUrl\)/.test(s),
    '母卷尺寸须走 download（display 档）而非 downloadOriginalPreferred，与裁图同像素空间')
  c.ok(/const scalesPdf = computeUniformScales\(/.test(s), 'PDF 须算 scalesPdf')
  c.ok(/const sc = scaledPdf\(d\)\s*[\s\S]{0,120}width: sc\.width, height: sc\.height/.test(s),
    '图片行须先乘 k 再进 rows')
  c.ok(/maxRowHeightRatio: 1/.test(s), '高度上限须放宽到 1（放得下就不缩）')
})

m.test('B2 Word 链：scalesDocx + 单图与并排均先乘 k', (c) => {
  const s = read(PDF)
  c.ok(/const scalesDocx = computeUniformScales\(/.test(s), 'Word 须算 scalesDocx')
  c.ok(/\{ width: DOCX_MAX_W, height: DOCX_MAX_H \}/.test(s), 'Word avail 须用 DOCX_MAX_W/H')
  c.ok(/const base = scaledDocx\(s\)/.test(s), 'singleImageParagraph 须先乘 k')
  c.ok(/const b = scaledDocx\(s\)/.test(s), 'planImageRow 输入须先乘 k（并排也同比例）')
})

m.test('C1 台账 D-329 + 当日日志在场', (c) => {
  c.ok(/## D-329/.test(read(DECISION)), 'decision-log 须有 D-329 条目')
  c.ok(fs.existsSync(path.join(ROOT, LOG)), '当日日志 2026-12-26.md 须存在')
})

export default m
