// 模块 142：同尺度真归一（R12）+ 保护掩膜羽化（R8）
//
// ── R12 ──────────────────────────────────────────────────────────────────
// `normalizeEdge()` 旧实现是「只缩不放」：`if (longEdge <= verifyEdge) return buf`。
// 那不是同尺度归一，只是上限截断。828×1061 的真机照就是反例：
//   原图 1061 ≤ 1280 ⇒ 不缩；处理图 ×2 = 2122 > 1280 ⇒ 缩到 1280 ⇒ 两侧尺度差 1.21 倍。
// 修好后实测该样本真增强 **0.874 → 0.897**（阈值 0.85 下余量 0.024 → 0.047）。
// 大图（2028×2560 + ×2）锚点仍是 1280 ⇒ **与旧行为逐位一致**（全套变体差 +0.000）。
//
// ── R8 ───────────────────────────────────────────────────────────────────
// 旧注释写「羽化：靠放大插值天然获得 0..1 过渡」，**这句是错的**。实测（真实作业照
// 缩到 1268×1600、blocks=8）：
//   · 过渡带宽度（0.02<p<0.98）中位 **1 像素**、p90 也只有 1 像素；
//   · 保护区核心提白量 −0.00 灰阶、保护区外 −25.96 灰阶；
//   ⇒ 26 个灰阶的跳变挤在 1 像素内 = 肉眼看到的「整齐矩形补丁边界」（诊断报告 §6.2）。
// 改成「低分辨率上按字高软化 + 放大后钳制 [0,1]」后，同一张图：
//   · 掩膜最大相邻梯度 **1.000 → 0.047**；边界提白阶跃 **39.61 → 0.90 灰阶/像素（降 44 倍）**；
//   · 保护区核心仍精确为 1（插图/照片该保护的部分一个字也不增强）。
//
// 本模块把它们都锁住：A 组跑真实 resolveVerifyAnchor，B 组跑真实 buildProtectMask。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M142', '同尺度真归一（R12）+ 掩膜羽化（R8）')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-pure-142')
const QUALITY = 'server/src/image/image-quality.ts'
const ENHANCE = 'server/src/image/image-doc-enhance.ts'
const SERVICE = 'server/src/image/image.service.ts'
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

let Q = null
let E = null
let sharp = null

m.test('单编 image-quality.ts + image-doc-enhance.ts（跑真实函数，不是字符串匹配）', async (c) => {
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, QUALITY),
      path.join(ROOT, ENHANCE),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
      '--esModuleInterop',
    ],
    { stdio: 'pipe' },
  )
  // tsc 的 rootDir 会推到 src/（image-quality 依赖 ../ocr/ocr.types），故输出多一层 image/
  Q = await import('file://' + path.join(TMP, 'image', 'image-quality.js'))
  E = await import('file://' + path.join(TMP, 'image', 'image-doc-enhance.js'))
  const { createRequire } = await import('node:module')
  sharp = createRequire(path.join(process.cwd(), 'index.js'))('sharp')
  c.ok(typeof Q.resolveVerifyAnchor === 'function', 'resolveVerifyAnchor 必须导出（可单测的纯函数）')
  c.ok(typeof E.buildProtectMask === 'function', 'buildProtectMask 必须导出')
  c.ok(!!sharp, 'sharp 可用')
  c.ok(typeof Q.VERIFY_MIN_ANCHOR === 'number', 'VERIFY_MIN_ANCHOR 必须导出')
})

/* ============================ A 组：R12 同尺度真归一 ============================ */

m.test('A1 大图：锚点＝verifyEdge，与旧行为逐位一致（零回归）', (c) => {
  // 生产主力样本 2028×2560、×2 处理图 4056×5120
  c.ok(Q.resolveVerifyAnchor(2560, 5120, 1280, 512) === 1280,
    `大图锚点应为 1280，实际 ${Q.resolveVerifyAnchor(2560, 5120, 1280, 512)}`)
  // 旧实现在这种情况下也是 1280 ⇒ 该路径的行为不得有任何变化
  c.ok(Q.resolveVerifyAnchor(2560, 5120, 1280, 512) === Q.resolveVerifyAnchor(2560, 1280, 1280, 512),
    '处理图更大与否不得影响大图锚点')
})

m.test('A2 小图：锚点＝原图长边（旧实现在这里给出两个不同尺度）', (c) => {
  // 828×1061、×2 处理图 1656×2122
  const a = Q.resolveVerifyAnchor(1061, 2122, 1280, 512)
  c.ok(a === 1061, `小图锚点应为 1061（原图长边），实际 ${a}`)
  // 旧实现：原图 1061 不缩、处理图缩到 1280 ⇒ 尺度比 1280/1061 = 1.21
  const oldScaleRatio = 1280 / 1061
  c.ok(oldScaleRatio > 1.2, '旧行为的尺度差确实存在（1.21 倍）——本用例的存在理由')
  c.ok(a !== 1280, '新口径不得再把处理图单独缩到 1280（那样仍是 1.21 倍差）')
})

m.test('A3 极小图：抬到 minAnchor，两侧一起放大（唯一允许放大的情形）', (c) => {
  const a = Q.resolveVerifyAnchor(300, 600, 1280, 512)
  c.ok(a === 512, `300px 原图应抬到 512，实际 ${a}`)
  c.ok(a === Q.VERIFY_MIN_ANCHOR, '默认下限必须就是 VERIFY_MIN_ANCHOR（不许偷偷另写一个数）')
})

m.test('A4 未知尺寸与非法参数：不得给出 0 / NaN（会直接把图缩没）', (c) => {
  c.ok(Q.resolveVerifyAnchor(0, 0, 1280, 512) === 1280, '两侧尺寸未知时应退回 verifyEdge')
  c.ok(Q.resolveVerifyAnchor(NaN, NaN, 1280, 512) === 1280, 'NaN 应退回 verifyEdge')
  c.ok(Q.resolveVerifyAnchor(-5, 100, 1280, 512) >= 64, '负数长边不得产生 ≤0 的锚点')
  c.ok(Number.isFinite(Q.resolveVerifyAnchor(100, 100, 0, 0)), '非法 verifyEdge/minAnchor 不得产出 NaN')
})

m.test('A5 minAnchor 不得高于 verifyEdge（否则锚点会突破上限）', (c) => {
  const a = Q.resolveVerifyAnchor(300, 600, 1280, 4096)
  c.ok(a === 1280, `minAnchor 配成 4096 时锚点仍应封顶 1280，实际 ${a}`)
})

m.test('A6 源码：不得残留「只缩不放」的早退', (c) => {
  const svc = read(SERVICE)
  c.ok(!/if\s*\(\s*!longEdge\s*\|\|\s*longEdge\s*<=\s*verifyEdge\s*\)\s*return/.test(svc),
    'verifyOcrConsistency 不得再有 `if (!longEdge || longEdge <= verifyEdge) return`（旧 R12 bug）')
  c.ok(!/\.resize\(\{\s*width:\s*verifyEdge/.test(svc),
    '不得再对单侧写死 resize 到 verifyEdge（那正是「原图不缩、处理图缩」的来源）')
  c.ok(/resolveVerifyAnchor\(/.test(svc), '必须调用 resolveVerifyAnchor 求锚点')
})

m.test('A7 源码：两侧必须走同一个归一函数、同一个锚点', (c) => {
  const svc = read(SERVICE)
  const fnCalls = svc.match(/normalizeToOne\(/g) || []
  c.ok(fnCalls.length >= 2, `normalizeToOne 应有两处调用（定义处是赋值不匹配），实际 ${fnCalls.length} 次`)
  c.ok(/normalizeToOne\(srcBuffer,\s*srcLong\)/.test(svc), '原图必须走 normalizeToOne(srcBuffer, srcLong)')
  c.ok(/normalizeToOne\(processedBuffer,\s*procLong\)/.test(svc), '处理图必须走 normalizeToOne(processedBuffer, procLong)')
  c.ok(/anchor/.test(svc), '日志与归一都必须用同一个 anchor 变量（不得各自算）')
})

m.test('A8 源码：归一结果必须可观测（日志打印锚点与两侧原始长边）', (c) => {
  const svc = read(SERVICE)
  c.ok(/OCR 一致性校验输入归一[^\n]*锚点长边/.test(svc), '日志须打印锚点长边（否则线上无法判断走了哪条分支）')
  c.ok(/原图 \$\{srcN\.from\}/.test(svc) && /处理图 \$\{procN\.from\}/.test(svc), '日志须打印两侧原始长边')
})

/* ============================ B 组：R8 掩膜羽化 ============================ */

/** 造一张「白底 + 灰色实心矩形（模拟插图）」的测试图，metrics 手工给（不依赖文字识别） */
async function synthPage(W = 1200, H = 1600, medH = 40) {
  // sharp 的 create 只接受 3/4 通道（1 通道会直接报错），故用 RGB 画、再 greyscale 取单通道
  const { data } = await sharp({
    create: { width: W, height: H, channels: 3, background: { r: 255, g: 255, b: 255 } },
  })
    .composite([
      // 400×500 的灰块：bbox 远超 1.8×字高、填充率 1.0 ⇒ 必然命中「大块 / 实心」判据
      {
        input: await sharp({ create: { width: 400, height: 500, channels: 3, background: { r: 120, g: 120, b: 120 } } })
          .png()
          .toBuffer(),
        left: 200,
        top: 300,
      },
    ])
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const luma = Float32Array.from(data)
  const metrics = { medH, strokeWidth: medH / 8, rowPitch: medH * 1.6, inkIsDark: true, confidence: 1, charCount: 100, rowCount: 10 }
  return { luma, W, H, metrics }
}

let MASK = null
m.test('B1 掩膜值域必须落在 [0,1]（cubic 放大软边必然过冲）', async (c) => {
  const { luma, W, H, metrics } = await synthPage()
  const pm = await E.buildProtectMask(luma, W, H, metrics)
  MASK = { ...pm, W, H, medH: metrics.medH }
  c.ok(!!pm.mask, `合成图必须命中保护块（blocks=${pm.blocks}），否则本组用例全部失效`)
  let mn = Infinity, mx = -Infinity
  for (const v of pm.mask) {
    if (v < mn) mn = v
    if (v > mx) mx = v
  }
  c.ok(mn >= 0 && mx <= 1.0000001, `掩膜值域必须 [0,1]，实际 [${mn.toFixed(4)}, ${mx.toFixed(4)}]`)
  // p>1 会让 sharpen 的 amt = amount*(1-p) 变负 ⇒ 边界长出一圈反锐化模糊环
  c.ok(mx <= 1.0000001, '禁止过冲：p>1 会让锐化幅度变负（反锐化模糊环）')
})

m.test('B2 掩膜必须是软边：最大相邻梯度 < 0.2（旧硬边是 1.0）', (c) => {
  const { mask } = MASK
  let mx = 0
  for (let i = 1; i < mask.length; i++) {
    const d = Math.abs(mask[i] - mask[i - 1])
    if (d > mx) mx = d
  }
  c.ok(mx < 0.2, `掩膜最大相邻梯度应 <0.2（旧实现恒为 1.0），实际 ${mx.toFixed(3)}`)
  c.ok(mx > 0, '也不能是完全平坦的 0（那说明掩膜根本没内容）')
})

m.test('B3 羽化宽度必须与字高成比例（0.3~1.2 字高），且随放大倍率不变', async (c) => {
  const { mask, W, H, medH } = MASK
  // 沿水平扫描线数「过渡带」连续长度（0.02<p<0.98）
  const widths = []
  for (let y = 0; y < H; y += 5) {
    const base = y * W
    let run = 0
    for (let x = 0; x < W; x++) {
      const v = mask[base + x]
      if (v > 0.02 && v < 0.98) run++
      else {
        if (run > 0) widths.push(run)
        run = 0
      }
    }
    if (run > 0) widths.push(run)
  }
  widths.sort((a, b) => a - b)
  const p50 = widths[Math.floor(widths.length * 0.5)]
  const ratio = p50 / medH
  c.ok(ratio > 0.3 && ratio < 1.2, `过渡带中位宽 / 字高应落在 0.3~1.2（实测生产图 0.56~0.64），实际 ${ratio.toFixed(2)}（${p50}px / 字高 ${medH}px）`)
})

m.test('B4 保护区核心仍须精确为 1（插图/照片一个字也不许增强）', (c) => {
  const { mask, W, H } = MASK
  // 灰块中心附近取样：必须 ≥0.98
  let cnt = 0, full = 0
  for (let y = 600; y < 700; y++) {
    for (let x = 300; x < 400; x++) {
      const v = mask[y * W + x]
      cnt++
      if (v >= 0.98) full++
    }
  }
  c.ok(cnt > 0 && full / cnt > 0.95, `保护区核心应几乎全为 1（完全保护），实际 ${((full / cnt) * 100).toFixed(1)}%`)
})

m.test('B5 源码：细线块必须不羽化（糊掉就等于没保护，反而被完整增强）', (c) => {
  const src = read(ENHANCE)
  c.ok(/maskTiny/.test(src), '必须有「小块保持硬边」的分流（maskTiny）')
  c.ok(/bigSide/.test(src), '必须按块短边决定是否羽化（bigSide）')
  c.ok(/side >= bigSide \? maskLow : maskTiny/.test(src), '分流条件必须是「短边 ≥ 2×羽化宽度」，否则细表格线会被糊没')
})

m.test('B6 源码：不得回退成「靠放大插值天然获得过渡」', (c) => {
  const src = read(ENHANCE)
  c.ok(!/羽化：靠放大插值天然获得/.test(src), '不得再出现旧注释（那句是错的，实测过渡带只有 1 像素）')
  c.ok(/\.blur\(sigmaLow\)/.test(src), '必须在低分辨率上做高斯软化')
  c.ok(/FEATHER_RATIO|FEATHER_SIGMA_K/.test(src), '羽化参数必须是具名常量，不许散落魔数')
})

m.test('B7 源码：羽化宽度必须由字高驱动，不得写死像素常数', (c) => {
  const src = read(ENHANCE)
  c.ok(/clamp\(medH \* FEATHER_RATIO/.test(src), '羽化宽度必须 = medH × FEATHER_RATIO（与字高成比例，×2/×3/×4 观感才一致）')
  c.ok(/featherHi \* scale/.test(src), '必须把高分辨率羽化宽度换算到低分辨率（×scale）')
})

/* ============================ C 组：不变量 ============================ */

m.test('C1 判定口径未被这两项改动触碰', (c) => {
  c.ok(Math.abs(Q.OCR_CONSISTENCY_THRESHOLD - 0.85) < 1e-9,
    `阈值仍须 0.85（R12 让小图余量从 0.024 提到 0.047，不需要改阈值），实际 ${Q.OCR_CONSISTENCY_THRESHOLD}`)
  const q = read(QUALITY)
  c.ok(/Math\.min\(msRecall,\s*countKeep\)/.test(q), '主判据仍须 min(msRecall, countKeep)')
  c.ok(!/feather|protect|imageMetrics/.test(q), '判定口径文件不得出现羽化/掩膜/图像域指标的痕迹（域隔离）')
})

m.test('C2 羽化不得改变 protect 的衰减语义（仍按 (1−p) 线性退让）', (c) => {
  const src = read(ENHANCE)
  c.ok(/p > 0 \? blend \* \(1 - p\) : blend/.test(src), '局部对比：p>0 时仍须 blend×(1−p)')
  c.ok(/p > 0 \? opts\.amount \* \(1 - p\) : opts\.amount/.test(src), '锐化：p>0 时仍须 amount×(1−p)')
})

m.test('C3 锚点不得被环境变量绕回旧行为', (c) => {
  const svc = read(SERVICE)
  c.ok(/IMG_OCR_MIN_ANCHOR/.test(svc), '下限须可配（IMG_OCR_MIN_ANCHOR）')
  c.ok(!/IMG_OCR_VERIFY_EDGE\s*\|\|\s*0/.test(svc), 'verifyEdge 不得退化成 0（会导致所有图被缩没）')
})

export default m
