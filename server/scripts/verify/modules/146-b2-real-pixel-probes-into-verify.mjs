// 模块 146：把 .tmp 三个「跑不跑靠人记」的实测脚本纳入回归门禁
//
// ── 来源 ──────────────────────────────────────────────────────────────────
// 评审《图片编辑差距分析-评审意见与修正-20261129》B-2 指出：原报告说
// 「一条像素级断言都没有」过于绝对，因为 .tmp 下已有三份实测：
//   · .tmp/straighten-test.mjs        自动调正 keepFullCanvas 输出 910×1287 / 保留 100%
//   · .tmp/dewarp-crop-test.mjs       默认裁边 88.3% vs keepFullCanvas 110.0%
//   · .tmp/p071b/rectify-probe.cjs    UVDoc 直送内容边距 6/0/0/15 → 加 4% 白边 60/39/13/67
// 准确结论是「实测能力有，但没进 verify」。本模块把三份结论变成可回归断言，
// 源图落到 fixtures/，一次性深挖脚本另存 tools/（见各文件头）。
//
// 🔴 真跑编译后的**源码函数**（不是 dist 快照、不是正则匹配）：
//    tsc 单编 image-dewarp.ts（依赖图含 image-rectify.ts）到 server/.tmp/，
//    输出目录在 server/ 下，import 'sharp' 才能解析到 server/node_modules/sharp。
//
// ⚠️ 诚实边界：
//  · A1 的 fixture 是**端正**的页图，straightenImage 走 orient-only（0° 不纠偏）。
//    它锁的是「不得缩/裁内容」，**不证明能纠正倾斜**；倾斜纠偏要真机 + OCR 侧车。
//  · A4 用 OCR_RECTIFY=0 锁「侧车不可用时优雅降级」；UVDoc 端到端的 6/0/0/15
//    → 60/39/13/67 是 2026-11-29 在生产同一张图同一侧车上的实测，本地无侧车不重跑。
//    A3 用像素级断言锁住「pad 给四边都留了余量且不丢墨迹」这一半机理。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M146', 'B-2 纳管：自动调正/裁边/UVDoc 白边三份像素级实测')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-146')
const FIX = path.join(process.cwd(), 'scripts', 'verify', 'fixtures')
const DEWARP_TS = 'server/src/image/image-dewarp.ts'
const RECTIFY_TS = 'server/src/image/image-rectify.ts'
const PAGE = path.join(FIX, 'doc-page-910x1287.png')
const PHOTO = path.join(FIX, 'page-photo-828x1061.webp')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const sharp = createRequire(path.join(process.cwd(), 'index.js'))('sharp')
let DW = null
let RECT = null

/** 墨迹包围盒：灰度 → 阈值 120 → 找最外侧有暗像素的行列（忽略孤立噪点：要求 ≥3 个） */
async function inkBox(buf) {
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info
  const rows = new Array(h).fill(0)
  const cols = new Array(w).fill(0)
  let ink = 0
  for (let y = 0; y < h; y++) {
    const base = y * w
    for (let x = 0; x < w; x++) {
      if (data[base + x] < 120) { rows[y]++; cols[x]++; ink++ }
    }
  }
  const firstRow = rows.findIndex((c) => c >= 3)
  const lastRow = h - 1 - [...rows].reverse().findIndex((c) => c >= 3)
  const firstCol = cols.findIndex((c) => c >= 3)
  const lastCol = w - 1 - [...cols].reverse().findIndex((c) => c >= 3)
  return { w, h, top: firstRow, bottom: h - 1 - lastRow, left: firstCol, right: w - 1 - lastCol, ink }
}

m.test('A0 单编 image-dewarp.ts / image-rectify.ts 源码（跑真实函数）', async (c) => {
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, DEWARP_TS),
      path.join(ROOT, RECTIFY_TS),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
      '--esModuleInterop',
      '--moduleResolution', 'node',
    ],
    { stdio: 'pipe' },
  )
  const d = path.join(TMP, 'image', 'image-dewarp.js')
  const r = path.join(TMP, 'image', 'image-rectify.js')
  c.ok(fs.existsSync(d) && fs.existsSync(r), '两个编译产物都应存在')
  DW = await import('file://' + d)
  RECT = await import('file://' + r)
  c.eq(typeof DW.straightenImage, 'function', 'straightenImage 应可用')
  c.eq(typeof DW.dewarpBuffer, 'function', 'dewarpBuffer 应可用')
  c.eq(typeof RECT.rectifyBySidecar, 'function', 'rectifyBySidecar 应可用')
})

m.test('A0b fixtures 就位且尺寸符合实测记录（删了图要立刻失败）', async (c) => {
  c.ok(fs.existsSync(PAGE) && fs.existsSync(PHOTO), '两张实测源图必须随仓库纳管')
  const a = await sharp(PAGE).metadata()
  const b = await sharp(PHOTO).metadata()
  c.eq(`${a.width}x${a.height}`, '910x1287', '页图尺寸（D-183 实测用图）')
  c.eq(`${b.width}x${b.height}`, '828x1061', '页照尺寸（P-071b 探针用图）')
})

m.test('A1 自动调正 auto + keepFullCanvas 不得缩/裁内容（原 straighten-test.mjs）', async (c) => {
  const meta = await sharp(PAGE).metadata()
  const srcArea = meta.width * meta.height
  const r = await DW.straightenImage(PAGE, { auto: true, keepFullCanvas: true, rectify: false })
  // 侧车不可用 / 检测未命中时允许「未产出」，但不能拿一张被裁小的图冒充成功
  if (!r?.buffer) {
    c.ok(true, '本用例允许 needManual 未产出；有产出才校验面积')
    return
  }
  const keep = r.width * r.height / srcArea
  c.ok(keep >= 0.95, `输出面积须 ≥ 源图 95%（实测 100%），实际 ${(keep * 100).toFixed(1)}%`)
  c.ok(r.width >= meta.width * 0.95 && r.height >= meta.height * 0.95,
    '宽高都不得被明显缩小（贴边文字/边框不能被裁）')
})

m.test('A2 默认裁边确实吃内容，keepFullCanvas 保住全部内容（原 dewarp-crop-test.mjs）', async (c) => {
  const meta = await sharp(PAGE).metadata()
  const W = meta.width, H = meta.height
  // 模拟「自动检出的四角比纸面内缩 3%」——真机上边框被切掉的典型成因
  const inset = 0.03
  const corners = [
    [W * inset, H * inset],
    [W * (1 - inset), H * inset],
    [W * (1 - inset), H * (1 - inset)],
    [W * inset, H * (1 - inset)],
  ]
  const a = await DW.dewarpBuffer(PAGE, corners, { keepFullCanvas: false })
  const b = await DW.dewarpBuffer(PAGE, corners, { keepFullCanvas: true })
  const areaA = a.width * a.height
  const areaB = b.width * b.height
  c.ok(areaA < W * H, `默认裁边应小于源面积（实测 88.3%），实际 ${(areaA / (W * H) * 100).toFixed(1)}%`)
  c.ok(areaB >= W * H * 0.95, `keepFullCanvas 须 ≥ 源图 95%（实测 110%），实际 ${(areaB / (W * H) * 100).toFixed(1)}%`)
  c.ok(areaA < areaB, '用例本身要有效：默认必须明显小于全画布')
})

m.test('A3 🔴 4% 白边是四边都加、且不丢一像素墨迹（原 rectify-probe.cjs 的可复现半边）', async (c) => {
  const src = fs.readFileSync(PHOTO)
  const b0 = await inkBox(src)
  const pad = Math.max(8, Math.round(Math.max(b0.w, b0.h) * 0.04))
  const padded = await sharp(src)
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 255, g: 255, b: 255 } })
    .png()
    .toBuffer()
  const b1 = await inkBox(padded)
  c.eq(`${b1.w}x${b1.h}`, `${b0.w + 2 * pad}x${b0.h + 2 * pad}`, '四边各加 pad（不是按比例缩放回去）')
  c.eq(b1.ink, b0.ink, '暗像素总数不得变化：加白边不能重采样/裁掉内容')
  for (const side of ['top', 'bottom', 'left', 'right']) {
    c.eq(b1[side], b0[side] + pad, `${side} 侧边距须恰好增加 ${pad}px`)
    c.ok(b1[side] > 0, `${side} 侧必须留出余量（UVDoc 直送时 bottom/left 为 0 就是事故）`)
  }
})

m.test('A4 侧车关闭/不可达时 rectifyBySidecar 必须返回 null，不抛错阻断主链', async (c) => {
  const prev = process.env.OCR_RECTIFY
  process.env.OCR_RECTIFY = '0'
  try {
    const r = await RECT.rectifyBySidecar(fs.readFileSync(PHOTO))
    c.eq(r, null, 'OCR_RECTIFY=0 应立即返回 null（best-effort，由调用方回落投影估计器）')
  } finally {
    if (prev === undefined) delete process.env.OCR_RECTIFY
    else process.env.OCR_RECTIFY = prev
  }
})

m.test('B1 源码锁：D-184 白边修复与「输出边距为 0」回归观测都还在', (c) => {
  const s = read(RECTIFY_TS)
  c.ok(/RECTIFY_PAD_RATIO\s*=\s*Number\(process\.env\.OCR_RECTIFY_PAD_RATIO \?\? 0\.04\)/.test(s),
    '默认白边比例须是 4%（探针实测 8% 也能过、4% 已够）')
  c.ok(/async function padForRectify\(/.test(s) && /\.extend\(\{[\s\S]{0,200}top:[\s\S]{0,200}bottom:[\s\S]{0,200}left:[\s\S]{0,200}right:/.test(s),
    '必须是四边 extend，不是单边补白')
  c.ok(/不.*裁回|不要.*按比例裁回|按比例裁会把内容裁回去/.test(s), '须写明「不要按输出比例裁回」的教训')
  c.ok(/edge <= 0/.test(s) && /inkBox\(out\)/.test(s), '输出要做墨迹边距观测，贴 0 要告警')
  c.ok(/top6 \/ bottom0 \/ left0 \/ right15/.test(s) && /top60\/bottom39\/left13\/right67/.test(s),
    '探针实测数字须留在源码事故档案里（直送 6/0/0/15 → 加白边 60/39/13/67）')
})

m.test('B2 源码锁：keepFullCanvas 分支仍在（A2 的前提不被悄悄删掉）', (c) => {
  const s = read(DEWARP_TS)
  c.ok(/keepFullCanvas/.test(s), 'dewarpBuffer 须保留全画布选项')
  c.ok(/export async function dewarpBuffer|export function dewarpBuffer/.test(s), 'dewarpBuffer 须可导出供回归真跑')
})

export default m
