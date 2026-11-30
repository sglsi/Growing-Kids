// 一次性深挖脚本（从 .tmp/p071b/rectify-probe.cjs 搬入 verify/tools/）
//
// ⚠️ 这份是**需要 UVDoc 侧车**的端到端探针，本地无侧车跑不出结果：
//    rectifyBySidecar 会返回 null，脚本只打印「侧车不可用」。
//    要在生产复现：把本文件放到 /opt/gk/server 下（或设 GK_IMAGE_DIST=/opt/gk/server/dist/image），
//    并保证 gk-ppsv3 :9301 /ppsv3/rectify 可用。
//
// 历史实测（2026-11-29，生产同一张 828×1061 页照、同一侧车）：
//   A-direct     828×1061  内容边距 top6 / bottom0 / left0 / right15  ⇒ 底两行、左侧行首被切
//   B-pad4-white 912×1145  内容边距 top60/bottom39/left13/right67      ⇒ 内容完整
// 结论已固化进 server/src/image/image-rectify.ts 的 padForRectify（D-184）。
//
// 日常回归跑 M146 A3/A4（纯 sharp 像素断言 + 侧车关闭降级），不依赖侧车。
//
// 用法：node scripts/verify/tools/rectify-probe.cjs [源图路径]

const fs = require('fs')
const path = require('path')
const { createRequire } = require('module')

const HERE = __dirname
const SRC = process.argv[2] || path.join(HERE, '..', 'fixtures', 'page-photo-828x1061.webp')
// 默认不连侧车：本地 supervisor 会尝试 spawn 并等最多 120s，探针不该把人卡住。
// 真要在生产跑端到端，显式 GK_RECTIFY_PROBE_ONLINE=1。
if (process.env.GK_RECTIFY_PROBE_ONLINE !== '1' && process.env.OCR_RECTIFY === undefined) {
  process.env.OCR_RECTIFY = '0'
  console.log('[probe] 本地默认离线模式（OCR_RECTIFY=0）；端到端请设 GK_RECTIFY_PROBE_ONLINE=1')
}
const DIST = process.env.GK_IMAGE_DIST || path.join(HERE, '..', '..', '..', 'dist', 'image')
const req = createRequire(path.join(HERE, '..', '..', '..', 'package.json'))
const sharp = req('sharp')
const { rectifyBySidecar } = req(path.join(DIST, 'image-rectify.js'))

async function bbox(buf) {
  // 墨迹包围盒：灰度 → 阈值 120 → 最外侧有暗像素的行列（忽略孤立噪点：要求 ≥3）
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info
  const rows = new Array(h).fill(0)
  const cols = new Array(w).fill(0)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[y * w + x] < 120) { rows[y]++; cols[x]++ }
    }
  }
  const firstRow = rows.findIndex((c) => c >= 3)
  const lastRow = h - 1 - [...rows].reverse().findIndex((c) => c >= 3)
  const firstCol = cols.findIndex((c) => c >= 3)
  const lastCol = w - 1 - [...cols].reverse().findIndex((c) => c >= 3)
  return { w, h, top: firstRow, bottom: h - 1 - lastRow, left: firstCol, right: w - 1 - lastCol }
}

async function pad(buf, pct) {
  const m = await sharp(buf).metadata()
  const px = Math.max(8, Math.round(Math.max(m.width, m.height) * pct))
  return sharp(buf)
    .extend({ top: px, bottom: px, left: px, right: px, background: { r: 255, g: 255, b: 255 } })
    .png()
    .toBuffer()
}

;(async () => {
  const src = fs.readFileSync(SRC)
  console.log('源图', JSON.stringify(await bbox(src)))
  for (const [name, pct] of [['A-direct', 0], ['B-pad4-white', 0.04], ['C-pad8-white', 0.08]]) {
    // 注意：现网 rectifyBySidecar 内部已统一加 4% 白边，本探针的 A-direct
    // 是「绕过内置 pad」的历史对照，需要 GK_RECTIFY_LEGACY_NOPAD=1 的旧 dist 才能复现。
    const input = pct > 0 ? await pad(src, pct) : src
    const r = await rectifyBySidecar(input)
    if (!r) { console.log(name, 'rectify 返回 null（侧车不可用 / OCR_RECTIFY=0）'); continue }
    const outPath = path.join(process.cwd(), `.tmp/rectify-probe-${name}.png`)
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, r.buffer)
    console.log(name, `${r.width}x${r.height} ${r.elapsed_ms}ms`, JSON.stringify(await bbox(r.buffer)), outPath)
  }
})()
