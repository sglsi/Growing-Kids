// 模块 139：一致性校验必须走**无损通道**（P-074 R7 标定的直接产出）
//
// 起因（2026-11-29 生产实测）：R3 上线后 `enhance x2` 的 score=0.838，离阈值 0.83 只剩 0.008，
// 而同图标定时是 0.911。R7 标定把 0.073 的差逐层拆开：
//   · 不是抖动：同一输入重复 SR，分数完全一致（I1 0.911/0.911，I2 0.887/0.887）
//   · 不是输出尺度：SR(5120)→3200→1280 = 0.909 ≈ 0.911
//   · 不是输入分辨率：orig 先降到 1600 再 SR = 0.903 ≈ 0.911
//   · 不是输入 WebP：display.webp 输入 = 0.887，只低 0.016
//   · **是校验通道**：把同一批图先过 WebP q80 再比，SR 恰好 0.838——与生产日志逐位一致。
//
// 同一批变体、同一套判定口径，只换通道：
//   | 变体 | PNG | WebP q80 |
//   |---|---|---|
//   | SR ×2（真增强）      | 0.887 | 0.838 |
//   | BICUBIC ×2（零增强） | 0.907 | **0.750 误杀** |
//   | SHARPEN（轻锐化）    | 0.896 | 0.884 |
//   | JPEG q45（真劣化）   | 0.812 拦住 | **0.840 漏放** |
//   | JPEG q25            | 0.721 拦住 | — |
//   | 1/4 往返 / 模糊 σ2   | 0.431 / 0.539 | 0.374 / 0.354 |
//   ⇒ 窗口 PNG **+0.075**、WebP **-0.091**。结论：**不是阈值定高了，是通道在损图**。
//
// 所以本模块锁「通道必须无损」，并锁住「失败不得伪装成通过」。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M139', '一致性校验走无损通道：base64 直传、不落存储、失败不得伪装通过（P-074 R7）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const OCR = 'server/src/ocr/ocr.service.ts'
const SERVICE = 'server/src/image/image.service.ts'
const Q = 'server/src/image/image-quality.ts'

function fnBody(src, sig) {
  const at = src.indexOf(sig)
  if (at < 0) return ''
  const open = src.indexOf('{', at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  return src.slice(at)
}

m.test('A1 校验识别走 base64 无损通道，不得走 URL（URL 必经 WebP q80）', (c) => {
  const ocr = read(OCR)
  const body = fnBody(ocr, 'async recognizeConsistencyItems(')
  c.ok(body.length > 0, '需要 recognizeConsistencyItems')
  c.ok(
    /this\.ppsv3\.parse\(\s*\{\s*image_base64:/.test(body),
    '须以 image_base64 直传：URL 通道要求图先落存储，而落存储必经 preprocessImage → WebP q80，' +
      '实测把零增强的 BICUBIC 压到 0.750（误杀）、把 JPEG q45 抬到 0.840（漏放）',
  )
  c.ok(!/image_url/.test(body), '⛔ 不得传 image_url')
  c.ok(!/recognizeImages\(/.test(body), '⛔ 不得 VLM 兜底：VLM 与本地 OCR 的文本分布不同，混用失去可比性且必然超预算')
  // 归一后的图必须是 PNG（无损），防止有人「为省流量」改成 webp/jpeg
  const svc = read(SERVICE)
  c.ok(
    /\.png\(\)\s*\n?\s*\.toBuffer\(\)/.test(svc.slice(svc.indexOf('normalizeToOne'), svc.indexOf('normalizeToOne') + 900)),
    '归一后的校验图必须编码为 PNG（无损）',
  )
})

m.test('A2 失败必须抛错，不得返回空数组（否则「两侧都空」会被判成一致）', (c) => {
  const body = fnBody(read(OCR), 'async recognizeConsistencyItems(')
  c.ok(/failed === bufs\.length/.test(body), '须在「全部解析失败」时显式判断')
  c.ok(/throw new Error\(/.test(body), '全部失败须抛错 → 调用方归因 unavailable（fail-closed）')
  c.ok(
    !/return \[\]\s*$/m.test(body.split('if (failed === bufs.length)')[0] || ''),
    '⛔ 解析失败路径不得提前 return 空数组',
  )
  // 「两侧都空 = 一致」是 M137 A4 锁定的边界；配合抛错，才不会把服务故障变成「校验通过」
  c.ok(read(Q).includes('OCR_CONSISTENCY_THRESHOLD'), '判定口径仍在 image-quality（本模块只管通道）')
})

m.test('A3 校验主流程不再调用 URL 版识别，也不再落存储', (c) => {
  const svc = read(SERVICE)
  c.ok(!/recognizeRawItems\(/.test(svc), '⛔ 校验不得再用 recognizeRawItems(urls)：它是 URL 通道')
  c.ok(/recognizeConsistencyItems\(\[/.test(svc), '须用 buffer 版识别')
  const at = svc.indexOf('private async verifyOcrConsistency(')
  const body = svc.slice(at, at + 6000)
  c.ok(
    !/ingestService\.(ingest|ingestTemp)\(/.test(body),
    '⛔ 校验流程内不得出现任何落存储调用（R7 后连 tmp/ 都不建）',
  )
})

m.test('A4 阈值与校验尺度保持标定状态（无量纲改动）', (c) => {
  const q = read(Q)
  c.ok(
    /export const OCR_CONSISTENCY_THRESHOLD = 0\.85/.test(q),
    '阈值须为 0.85 —— R7 的结论是「改通道」，0.85 是**换通道之后**才重标的（D-191）；两件事不能混',
  )
  c.ok(
    /const score = Math\.min\(/.test(q),
    '判定分仍须为 min(msRecall, countKeep)：两条硬闸串联，不是加权',
  )
  const svc = read(SERVICE)
  c.ok(/IMG_OCR_VERIFY_EDGE \|\| 1280/.test(svc), '校验归一长边仍须 1280（改尺度等于换一把尺子）')
})

m.test('A5 标定结论落进代码注释：后来者能看到「为什么不能走 URL」', (c) => {
  const ocr = read(OCR)
  c.ok(/WebP q80/.test(ocr) && /0\.750/.test(ocr) && /0\.840/.test(ocr),
    'recognizeConsistencyItems 的注释须保留标定数字（0.750 误杀 / 0.840 漏放）——' +
      '否则下一个人看到「URL 更省事」就会改回去')
  c.ok(/窗口/.test(ocr), '须写出通道对窗口的影响（+0.075 vs -0.091），这是整个 R7 的结论')
})

export default m
