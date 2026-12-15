// 模块 178：D-264 PDF 批量预设只作用在图片内容区（方案 A）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-15：资料库 PDF 批量增亮（及灰度/增强/黑白）后「图片中间位置处理较好，
//   但四角出现明显黑块」；检查后：PDF 路径与图片路径用同一个 `applyPresetPixels`（经
//   `processOneImage`），差别在**输入**——PDF 路径先由 pdfium 渲染整页 A4（自带 34pt 白边），
//   白边被 `normalizeIllumination` 的 maxFilter/boxBlur 与全图背景中位数一并纳入估计，
//   角部阴影增益被压低、D-255 自适应闸门失效，文档曲线再把残留暗部压黑。
//   思傅拍板「先按方案 A 进行修复」= PDF 路径的预设**只作用在图片内容区域**。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 内容区检测与只处理内容区：白底阈值/最小命中像素/包围盒判定/裁→像素引擎→贴回
//   A2 三处 PDF 渲染页调用点全部改走 processRenderedPage；图片路径仍走 processOneImage
//   A3 ⛔ 不碰共享像素引擎 preset-pixels.ts（单一真源）；⛔ 不整页覆盖（内容区外像素原样）
//   A4 无内容/满版页退回整页处理（行为与旧口径一致，⛔ 截断尺寸）
//   B1 台账 D-264 + 实测数字在场

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M178', 'D-264 PDF 批量预设只作用在图片内容区（方案 A）')

const ROOT = path.resolve(process.cwd(), '..')
const SVC_BATCH = 'server/src/library/library-batch-process.service.ts'
const SVC_EDIT = 'server/src/library/library-file-edit.service.ts'
const SHARED = 'server/src/shared/preset-pixels.ts'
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

const svcSource = () => stripComments(read(SVC_BATCH))
const helperFn = () => {
  const s = svcSource()
  const i = s.indexOf('export function detectPageContentBox(')
  const j = s.indexOf('export async function processRenderedPage(')
  const k = s.indexOf('@Injectable()')
  return { detect: i > 0 && j > i ? s.slice(i, j) : '', render: j > 0 && k > j ? s.slice(j, k) : '', s }
}

m.test('A1 内容区检测：近白阈值 + 行列命中阈值 + 返回包围盒', (c) => {
  const s = svcSource()
  c.ok(/export const PAGE_BLANK_CHANNEL = 250\b/.test(s),
    '内容区检测必须以近白阈值 250 判定页面白底（三通道均 ≥ 250；实测白边像素恒为 255、JPEG 振铃只贴内容边）')
  c.ok(/export const PAGE_CONTENT_MIN_PIXELS = 2\b/.test(s),
    '行/列须至少命中 2 个非空白像素才计内容（防孤立 JPEG 噪点把包围盒撑到页边）')
  const { detect } = helperFn()
  c.ok(!!detect, '缺少 detectPageContentBox')
  c.ok(/px\[j\] < PAGE_BLANK_CHANNEL \|\| px\[j \+ 1\] < PAGE_BLANK_CHANNEL \|\| px\[j \+ 2\] < PAGE_BLANK_CHANNEL/.test(detect),
    '非空白判定须看 RGB 三通道最小值（彩色/浅黄标记也算内容）')
  c.ok(/const minRowHits = Math\.max\(PAGE_CONTENT_MIN_PIXELS, Math\.round\(w \* 0\.002\)\)/.test(detect) &&
    /const minColHits = Math\.max\(PAGE_CONTENT_MIN_PIXELS, Math\.round\(h \* 0\.002\)\)/.test(detect),
    '行列最小命中数须按尺寸 0.2% 自适应并保底 2 像素')
  c.ok(/if \(y0 >= h\) return null/.test(detect) && /if \(x0 >= w\) return null/.test(detect),
    '全空白页必须返回 null（由调用方兜底整页处理）')
  c.ok(/return \{ x0, y0, x1, y1 \}/.test(detect), '必须返回内容包围盒 {x0,y0,x1,y1}')
})

m.test('A2 processRenderedPage 只把内容区交给同一像素引擎、再贴回原页', (c) => {
  const { render } = helperFn()
  c.ok(!!render, '缺少 processRenderedPage')
  c.ok(/const box = detectPageContentBox\(px, w, h\)/.test(render), '必须先用 detectPageContentBox 找内容区')
  c.ok(/const bw = box\.x1 - box\.x0 \+ 1/.test(render) && /const bh = box\.y1 - box\.y0 \+ 1/.test(render),
    '内容区宽高必须由包围盒计算')
  c.ok(/applyPresetPixels\(crop, bw \* bh, bw, bh, preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT\)/.test(render),
    '🔴 内容区必须交给共享 applyPresetPixels，参数与 processOneImage 同一口径（medium + PRESET_SLIDER_DEFAULT）')
  c.ok(/px\.set\(crop\.subarray\(y \* bw \* 4, \(y \+ 1\) \* bw \* 4\), dst\)/.test(render),
    '处理后的内容区必须贴回原页（页边像素不参与光照估计、也不被重写）')
  c.ok(/encodePresetRgba\(px, w, h, preset\)/.test(render),
    '输出必须保持原渲染页尺寸（编码口径不变：gray/bw 无损 PNG、brighten/enhance JPEG q90）')
  c.ok(!/maxFilter|boxBlur|applyDocumentCurve|gammaLut|binarize/.test(render),
    '⛔ processRenderedPage 不许自写/改写像素算法，只能调用共享引擎')
})

m.test('A3 ⛔ 不改共享像素引擎；三处 PDF 渲染页改走 processRenderedPage、图片路径保持 processOneImage', (c) => {
  const shared = read(SHARED)
  c.ok(!/PAGE_BLANK_CHANNEL|detectPageContentBox|processRenderedPage/.test(shared),
    '🔴 共享引擎 preset-pixels.ts 不得混入 PDF 内容区逻辑（单一真源、双端同步）')

  const s = svcSource()
  const pdfLoops = s.match(/await processRenderedPage\(rawPage, preset, `第\$\{p\.index \+ 1\}页`\)/g) || []
  c.ok(pdfLoops.length >= 2, `processPdf 与 buildPresetPdfFromSource 两处渲染页循环都必须走 processRenderedPage（实际 ${pdfLoops.length} 处）`)
  c.ok(/images\.push\(await processOneImage\(buf, preset, doc\.name\)\)/.test(s),
    '🔴 图片路径 processImages 必须继续直接处理原图（processOneImage）')
  c.ok(/previewImagesList\.push\(await processOneImage\(buf, preset, head\[i\]\.name\)\)/.test(s),
    '🔴 合成预览仍直接处理原图（不经过 PDF 渲染，无白边问题）')

  const edit = stripComments(read(SVC_EDIT))
  c.ok(/processRenderedPage/.test(edit) && !/processOneImage/.test(edit),
    '编辑页 pdf-page-thumbs 带 preset 必须走 processRenderedPage（且不再直接调用 processOneImage）')
  c.ok(/const norm = await processRenderedPage\(buf, preset, `第\$\{p\.index \+ 1\}页`\)/.test(edit),
    'pdfPageThumbs 带 preset 必须对渲染页只处理内容区')
})

m.test('A4 无内容/满版页退回整页处理（与旧口径一致）', (c) => {
  const { render } = helperFn()
  c.ok(/if \(!box\) \{[\s\S]{0,260}applyPresetPixels\(px, w \* h, w, h, preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT\)[\s\S]{0,120}encodePresetRgba\(px, w, h, preset\)/.test(render),
    '全空白页（无包围盒）必须退回整页处理并保持尺寸')
  c.ok(/if \(bw === w && bh === h\) \{[\s\S]{0,260}applyPresetPixels\(px, w \* h, w, h, preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT\)/.test(render),
    '内容铺满整页（如满版扫描页）必须走整页处理，与旧口径逐字节一致')
})

m.test('B1 台账 D-264 与实测数字在场', (c) => {
  const d = read(DECISION)
  const i = d.indexOf('## D-264（2026-12-15）')
  c.ok(i > 0, '台账缺少 D-264 条目')
  const sec = i > 0 ? d.slice(i, i + 6000) : ''
  c.ok(/方案\s*A/.test(sec) && /内容(区|区域|包围盒)/.test(sec), 'D-264 必须写明方案 A（只处理图片内容区）')
  c.ok(/preset-pixels\.ts/.test(sec) && /不动|未改|⛔/.test(sec), 'D-264 必须写明不改共享像素引擎')
  c.ok(/processRenderedPage/.test(sec), 'D-264 必须记录新增 processRenderedPage')
  c.ok(/12\.6%/.test(sec) && /27\.1%/.test(sec), 'D-264 必须记录原始合成页四档旧值（BR 12.6% / gray 27.1%）')
  c.ok(/猜测|包围盒|实测/.test(sec), 'D-264 必须记录实测依据')
  c.ok(/未真机|真机/.test(sec), 'D-264 必须标注真机验收状态（未真机验收不宣称已上线可用）')
})

export default m
