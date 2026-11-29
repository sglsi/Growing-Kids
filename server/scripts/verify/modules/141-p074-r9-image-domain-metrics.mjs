// 模块 141：图像域质量指标（P-074 R9）
//
// 背景：§10.7 用窗口分析证明，**没有任何文本域指标**能把「无损」与「劣化」分开——
// 褪色 0.997 / 过锐化 0.996 / 轻压缩 0.998，字一个没少，只是图变难看了。
// 而 SR 最典型的失败模式恰恰是过锐化振铃，当前校验对它完全失明。
//
// 本模块锁三件事：
//   1) **指标语义正确**：跑真实函数（单编 image-domain-quality.ts），不是字符串匹配；
//   2) **只观测不判定**：imageMetrics 不得进入 similar / accept / reasonCode 任何判定表达式；
//   3) **真实区分力有边界**（实测，不是猜的）：
//        · contrastRatio 很强 —— 褪色 0.455，其余变体全在 0.99~1.00（零误伤）；
//        · sharpnessGain 弱 —— 强锐化 1.062 vs 真 SR 0.995，**间距仅 0.067**（edge=1024）
//          即便放大到 edge=1400 也只有 0.135。⇒ 它只能当趋势监控，⛔ 不能单指标当闸。
//      这条边界必须写死：否则以后有人看到 sharp 字段就拿来设阈值，会立刻误杀 SR。
//
// 踩过的坑（已修，回归锁住）：
//   · 锐度最初写成 `var(Laplacian) / var(gray)`，结果强锐化的比值仍是 **1.000**
//     —— 锐化同时放大分子分母，正好抵消。改成「先按 p5–p95 对比度归一再算 Laplacian」。
//   · 同尺度归一最初用固定 1024 上限，会把 828 宽的小图**放大**（插值污染锐度）；
//     改成「上限 / 原图长边 / 处理图长边」取最小值，谁都不放大。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M141', '图像域质量指标：只观测不判定（P-074 R9）')

const ROOT = path.resolve(process.cwd(), '..')
// 输出必须落在 server/ 内，否则 require('sharp') 解析不到（sharp 装在 server/node_modules）
const TMP = path.join(process.cwd(), '.tmp', 'verify-pure-141')
const DOMAIN = 'server/src/image/image-domain-quality.ts'
const QUALITY = 'server/src/image/image-quality.ts'
const SERVICE = 'server/src/image/image.service.ts'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

let D = null
let sharp = null

m.test('单编：image-domain-quality.ts 可独立编译（纯函数 + sharp 契约）', async (c) => {
  try {
    execFileSync(
      process.execPath,
      [
        path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
        path.join(ROOT, DOMAIN),
        '--outDir', TMP,
        '--module', 'commonjs',
        '--target', 'es2019',
        '--skipLibCheck',
        '--lib', 'es2019,dom',
        // sharp 用的是 `export =` 语义，必须开 esModuleInterop 才能 `import sharp from 'sharp'`
        '--esModuleInterop',
      ],
      { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
    )
  } catch (e) {
    throw new Error(`image-domain-quality.ts 单编失败：${`${e.stdout || ''}${e.stderr || ''}`.slice(0, 500)}`)
  }
  D = await import('file://' + path.join(TMP, 'image-domain-quality.js'))
  sharp = (await import('sharp')).default
  c.ok(typeof D.measureImageDomain === 'function', 'measureImageDomain 应可调用')
  c.ok(typeof D.grayStats === 'function', 'grayStats 应可调用（纯函数，便于单测）')
  c.ok(typeof D.composeMetrics === 'function', 'composeMetrics 应可调用')
})

// 合成一张有结构的灰度图：白底 + 若干深色横条（模拟文档行）
function docPng(w = 480, h = 640) {
  const rects = []
  let y = 40
  for (let i = 0; i < 16; i++) {
    const len = 220 + ((i * 97) % 180)
    rects.push(`<rect x="40" y="${y}" width="${len}" height="10" fill="#141414"/>`)
    y += i % 4 === 3 ? 56 : 32
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#ffffff"/>${rects.join('')}</svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

m.test('A1 同图自比：四项必须精确中性（ratio=1 / delta=0）', async (c) => {
  const base = await docPng()
  const r = await D.measureImageDomain(base, base)
  c.ok(Math.abs(r.contrastRatio - 1) < 1e-9, `contrastRatio 应 1.000，实际 ${r.contrastRatio}`)
  c.ok(Math.abs(r.sharpnessGain - 1) < 1e-9, `sharpnessGain 应 1.000，实际 ${r.sharpnessGain}`)
  c.ok(Math.abs(r.clipRatioDelta) < 1e-9, `clipRatioDelta 应 0，实际 ${r.clipRatioDelta}`)
  c.ok(Math.abs(r.flatBlockDelta) < 1e-9, `flatBlockDelta 应 0，实际 ${r.flatBlockDelta}`)
})

m.test('A2 褪色（对比度压缩）：contrastRatio 必须明显掉下来', async (c) => {
  const base = await docPng()
  const faded = await sharp(base).linear(0.45, 100).png().toBuffer()
  const r = await D.measureImageDomain(base, faded)
  c.ok(r.contrastRatio < 0.6, `褪色后 contrastRatio 应 < 0.6（实测生产样本 0.455），实际 ${r.contrastRatio.toFixed(3)}`)
  // 关键：褪色时**锐度不能跟着假性下降**——这正是「先对比度归一再算 Laplacian」的目的
  c.ok(r.sharpnessGain > 0.8,
    `褪色不该被算成"变糊"（对比度归一后锐度应≈1），实际 ${r.sharpnessGain.toFixed(3)}`)
})

m.test('A3 重度模糊：sharpnessGain 必须塌下来（锐度指标方向正确）', async (c) => {
  const base = await docPng()
  const blurred = await sharp(base).blur(2).png().toBuffer()
  const r = await D.measureImageDomain(base, blurred)
  c.ok(r.sharpnessGain < 0.3, `高斯模糊后 sharpnessGain 应 < 0.3，实际 ${r.sharpnessGain.toFixed(3)}`)
})

m.test('A4 局部空白化：flatBlockDelta 必须为正值（抓灰块/空白）', async (c) => {
  const base = await docPng()
  const blanked = await sharp(base)
    .composite([{ input: { create: { width: 140, height: 640, channels: 4, background: '#ffffff' } }, left: 340, top: 0 }])
    .png()
    .toBuffer()
  const r = await D.measureImageDomain(base, blanked)
  c.ok(r.flatBlockDelta > 0.02,
    `右侧 25% 涂白后 flatBlockDelta 应 > 2%，实际 ${(r.flatBlockDelta * 100).toFixed(2)}%`)
})

m.test('A5 同尺度归一：不同分辨率同内容必须可比（不许放大、不许尺度错配）', async (c) => {
  const base = await docPng()
  // 同一内容的 2 倍放大版，语义上"没有任何劣化"
  const up = await sharp(base).resize({ width: 960, kernel: 'lanczos3' }).png().toBuffer()
  const r = await D.measureImageDomain(base, up)
  c.ok(Math.abs(r.contrastRatio - 1) < 0.03,
    `纯放大不应改变对比度，实际 ${r.contrastRatio.toFixed(3)}`)
  // 实际比较尺度必须是两者中较矮的长边（480x640），绝不能把小图放大到 1024
  c.ok(r.detail.edge <= 640,
    `同尺度锚点应取较矮一方（≤640），实际 ${r.detail.edge} —— 放大原图会引入插值、污染锐度`)
  c.ok(r.detail.src.width === r.detail.proc.width && r.detail.src.height === r.detail.proc.height,
    `两侧统计尺寸必须完全一致，实际 ${r.detail.src.width}x${r.detail.src.height} vs ${r.detail.proc.width}x${r.detail.proc.height}`)
})

m.test('A6 退化输入不炸：纯白图 / 空尺寸给中性值，不给 NaN·Infinity', async (c) => {
  const white = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#ffffff' } }).png().toBuffer()
  const r = await D.measureImageDomain(white, white)
  for (const [k, v] of Object.entries({
    contrastRatio: r.contrastRatio,
    sharpnessGain: r.sharpnessGain,
    clipRatioDelta: r.clipRatioDelta,
    flatBlockDelta: r.flatBlockDelta,
  })) {
    c.ok(Number.isFinite(v), `${k} 必须是有限数，实际 ${v}`)
  }
  // 纯白图无纹理 ⇒ 锐度比"无从判断"，给中性 1（给 0 或 inf 都会在日志里误导排查）
  c.ok(Math.abs(r.sharpnessGain - 1) < 1e-9, `纯白图 sharpnessGain 应为中性 1，实际 ${r.sharpnessGain}`)

  const empty = D.grayStats(new Uint8Array(0), 0, 0)
  c.ok(Number.isFinite(empty.normalizedSharpness) && empty.p95 === 0,
    'grayStats 对空输入应返回全 0 而不是 NaN')
})

m.test('B1 只观测不判定：imageMetrics 不得进入任何判定表达式', async (c) => {
  const svc = read(SERVICE)
  // 判定只有两处：similar 的赋值、accept 的取值。两者都不许读图像域指标。
  const judgeLines = svc
    .split('\n')
    .filter((l) => /similar\s*[:=]/.test(l) || /accept\s*:/.test(l) || /reasonCode\s*:/.test(l))
  c.ok(judgeLines.length > 0, '应能找到判定相关行（否则本断言失效）')
  const polluted = judgeLines.filter((l) => /imageMetrics|contrastRatio|sharpnessGain|flatBlockDelta/.test(l))
  c.ok(polluted.length === 0,
    `判定表达式里出现了图像域指标（R9 第一阶段只许记录）：\n${polluted.join('\n')}`)
  // 观测字段只应出现在 debug 组装与日志
  c.ok(/imageMetrics:\s*verifyInfo\?\.imageMetrics/.test(svc),
    'debug 里应带上 imageMetrics 观测快照')
})

m.test('B2 失败路径也要采集：OCR 失败时更需要知道「是不是图本身就烂」', async (c) => {
  const svc = read(SERVICE)
  const catchAt = svc.indexOf('OCR 一致性校验失败，回退原图')
  c.ok(catchAt > 0, '应存在 OCR 失败分支')
  const tail = svc.slice(catchAt, catchAt + 900)
  c.ok(/collectDomainMetrics\(\)/.test(tail),
    'catch 分支里也要调用 collectDomainMetrics —— 不能只采成功路径')
  // 成功路径同样要采
  const okAt = svc.indexOf('accept: consistency.similar')
  c.ok(okAt > 0 && /collectDomainMetrics\(\)/.test(svc.slice(Math.max(0, okAt - 400), okAt)),
    '成功路径应也调用 collectDomainMetrics')
})

m.test('B3 诊断不许拖垮主链路：采集必须自带 try/catch，失败只记 error', async (c) => {
  const svc = read(SERVICE)
  const at = svc.indexOf('collectDomainMetrics = async')
  c.ok(at > 0, '应存在 collectDomainMetrics 定义')
  const body = svc.slice(at, at + 1200)
  c.ok(/try\s*\{/.test(body) && /catch\s*\(/.test(body),
    '采集逻辑必须自带 try/catch，绝不允许向主链路抛')
  c.ok(/imageMetricsError/.test(body) || /domainError/.test(body),
    '失败应落成 error 字段而不是抛出')
  c.ok(/IMG_DOMAIN_METRICS/.test(body),
    '应保留 IMG_DOMAIN_METRICS=off 开关（排查/压测用）')
})

m.test('C1 域隔离：图像域模块不得反向依赖 OCR / 文本域', async (c) => {
  const src = read(DOMAIN)
  c.ok(!/from\s+['"].*ocr/.test(src), 'image-domain-quality.ts 不得 import OCR 相关模块')
  c.ok(!/from\s+['"].*image-quality['"]/.test(src), '图像域模块不得依赖文本域模块（两者职责独立）')
  const q = read(QUALITY)
  c.ok(!/image-domain-quality/.test(q),
    'image-quality.ts 不得 import 图像域模块 —— 文本域判定不许被图像域污染')
})

m.test('C2 文本域判定未被改动（阈值与主判据不变）', async (c) => {
  const q = read(QUALITY)
  c.ok(/export const OCR_CONSISTENCY_THRESHOLD = 0\.85/.test(q),
    '阈值应仍为 0.85（R9 只加观测，不动判定）')
  c.ok(/const score = Math\.min\(msRecall, countKeep\)/.test(q),
    '主判据应仍是 min(msRecall, countKeep)')
})

m.test('D1 真实样本回归：褪色必被抓、真 SR 必不误伤', async (c) => {
  const sample = path.join(ROOT, '.tmp', 'p074', 'orig.png')
  if (!fs.existsSync(sample)) {
    c.ok(true, `跳过（样本 ${sample} 不存在，本机临时图已被清理）`)
    return
  }
  const base = await sharp(sample).resize({ width: 1600, height: 1600, fit: 'inside' }).png().toBuffer()
  const meta = await sharp(base).metadata()

  const faded = await sharp(base).linear(0.45, 100).png().toBuffer()
  const rFade = await D.measureImageDomain(base, faded)
  c.ok(rFade.contrastRatio < 0.6,
    `真实作业照褪色后 contrastRatio 应 < 0.6（标定实测 0.455），实际 ${rFade.contrastRatio.toFixed(3)}`)

  // 真 SR：bicubic 放大 + 轻锐化（等于 enhance 的实际形态）——这是"好图"，绝不能被判成劣化
  const sr = await sharp(base)
    .resize({ width: meta.width * 2, kernel: 'lanczos3' })
    .sharpen({ sigma: 1.2, m1: 1, m2: 0.5 })
    .png()
    .toBuffer()
  const rSr = await D.measureImageDomain(base, sr)
  c.ok(rSr.contrastRatio > 0.95,
    `真 SR 不得被判成褪色（contrastRatio 应 > 0.95），实际 ${rSr.contrastRatio.toFixed(3)}`)
})

m.test('D2 灵敏度边界：sharpnessGain 对过锐化区分力有限，⛔ 不许单指标当闸', async (c) => {
  const sample = path.join(ROOT, '.tmp', 'p074', 'orig.png')
  if (!fs.existsSync(sample)) {
    c.ok(true, '跳过（样本不存在）')
    return
  }
  const base = await sharp(sample).resize({ width: 1600, height: 1600, fit: 'inside' }).png().toBuffer()
  const meta = await sharp(base).metadata()
  const strong = await sharp(base).sharpen({ sigma: 3, m1: 3, m2: 0 }).png().toBuffer()
  const sr = await sharp(base)
    .resize({ width: meta.width * 2, kernel: 'lanczos3' })
    .sharpen({ sigma: 1.2, m1: 1, m2: 0.5 })
    .png()
    .toBuffer()
  const a = await D.measureImageDomain(base, strong)
  const b = await D.measureImageDomain(base, sr)
  const gap = a.sharpnessGain - b.sharpnessGain

  // 实测 edge=1024 间距 0.067、edge=1400 也仅 0.135。若哪天间距变到 >0.3，
  // 说明归一化被改坏了；若变到 <0.02，说明指标失去区分力。两个方向都要报。
  c.ok(gap > 0.02,
    `强锐化应比真 SR 更锐（间距应 > 0.02），实际 ${gap.toFixed(3)} —— 指标已失去区分力`)
  c.ok(gap < 0.3,
    `间距 ${gap.toFixed(3)} 超出标定范围（实测 0.067~0.135）—— 归一化逻辑可能被改了`)

  // 这条是本模块最重要的结论：间距这么小，任何把 sharpnessGain 接进判定的写法都会误杀 SR
  const svc = read(SERVICE)
  c.ok(!/sharpnessGain\s*[<>]=?\s*[0-9]/.test(svc),
    '⛔ 不允许在服务里对 sharpnessGain 设阈值：与真 SR 的间距只有 ~0.07，必误杀')
})


export default m
