// 模块 155：D-204 / P-080「系统不主动放大」三条口径（2026-12-02）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 思傅决策（2026-12-02）：除用户主动点的「高清扩展」，系统任何环节都不得放大图片。
// 本轮把上轮评估的四个「放大口子」按建议收口，其中三个改了代码：
//   ① `normalizeSrScale` 缺省从 **2 改为 1** —— 旧语义是「非 1 一律 2」，
//      等于漏传参数就静默 x2（耗时 ×2.2、体积 ×4），日志里看不出来；
//   ③ `conformSize` 从「无条件 fill 到原图尺寸」改为 **只缩不放** ——
//      小输出被插值放大是假放大（不增信息），`fill` 还会在比例容差内轻微拉伸；
//   ③b 高清扩展（scale=2）的成品此前会被入库 display 档（长边 1600）砍回去，
//      用户点了「高清扩展」拿到的文件与没点一样大 —— 现改为该路径放宽到 **2400**
//      （思傅定稿：2400 已看得出比 1600 清楚，3200 体积接近翻倍、收益递减）。
// ②（题块增强固定 2×）保留能力、只加「仅打印导出」注释；④（PDF 216dpi）按决策保留 3.0。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 三个真实模块现场编译（不照抄逻辑）
//   B `normalizeSrScale`：缺省/非法 ⇒ 1；显式 2 或旧包 3/4 ⇒ 2
//   C `conformSize` **真跑**：小输出原样保留、大输出等比缩回、单边超框也等比
//   D `preprocessImage` **真跑**：displayMaxEdge 覆盖生效、x2 成品在 2400 档等比 1873x2400、且不放大
//   E `resolveHdDisplayMaxEdge`：默认 2400、夹在 [1600, 4800]、脏值回落
//   F 源码契约：只有 scale=2 且非回退才放宽存储；wrongq 2× 标注仅打印；文档在场
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// 这里锁的是**代码契约 + 纯函数/管线真跑**。⛔ 不得据 M155 宣称「存储体积可接受」：
// 2400 长边 WebP 的实际体积必须实测（见报告），且真机观感仍需真机验收。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M155', 'D-204/P-080 不主动放大：sr_scale 缺省 1 / conformSize 只缩不放 / 高清扩展存储保尺寸')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-155')
const COMPAT = 'server/src/image/image-compat.ts'
const PREPROCESS = 'server/src/image/image-preprocess.ts'
const PIPELINE = 'server/src/storage/image-pipeline.ts'
const SERVICE = 'server/src/image/image.service.ts'
const WRONGQ = 'server/src/image/wrongq-render.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-080-系统不主动放大-sr_scale缺省与存储尺寸口径.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 剥掉整行注释，避免负向断言被「⛔ 不要写成 xxx」这类说明文字自己判红 */
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

const requireServer = createRequire(path.join(ROOT, 'server', 'package.json'))
const sharp = requireServer('sharp')

let C = null
let P = null
let PL = null

m.test('A 现场编译三个真实模块（D/E 组跑真函数，不是字符串匹配）', async (c) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, COMPAT),
      path.join(ROOT, PREPROCESS),
      path.join(ROOT, PIPELINE),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
      '--esModuleInterop',
    ],
    { stdio: 'pipe' },
  )

  const pick = (rel) => {
    const cands = [path.join(TMP, rel), path.join(TMP, path.basename(rel))]
    return cands.find((p) => fs.existsSync(p))
  }
  const compat = pick(path.join('image', 'image-compat.js'))
  const preproc = pick(path.join('image', 'image-preprocess.js'))
  const pipeline = pick(path.join('storage', 'image-pipeline.js'))
  c.ok(!!compat, 'image-compat.js 编译产物应存在')
  c.ok(!!preproc, 'image-preprocess.js 编译产物应存在')
  c.ok(!!pipeline, 'image-pipeline.js 编译产物应存在')

  C = await import('file://' + compat)
  P = await import('file://' + preproc)
  PL = await import('file://' + pipeline)
  c.ok(typeof C.normalizeSrScale === 'function', 'normalizeSrScale 必须导出')
  c.ok(typeof P.conformSize === 'function', 'conformSize 必须导出')
  c.ok(typeof PL.preprocessImage === 'function', 'preprocessImage 必须导出')
  c.ok(typeof PL.resolveHdDisplayMaxEdge === 'function', 'resolveHdDisplayMaxEdge 必须导出')
})

/* ==================== B 组：sr_scale 缺省不再放大 ==================== */

m.test('B sr_scale 缺省 = 1（漏传不得静默 x2）', (c) => {
  c.eq(C.normalizeSrScale(undefined), 1, '缺省必须 1 —— 漏传参数不得静默放大')
  c.eq(C.normalizeSrScale(null), 1, 'null 等同缺省 ⇒ 1')
  c.eq(C.normalizeSrScale(''), 1, '空串 ⇒ 1（不当 0 也不当 2）')
  c.eq(C.normalizeSrScale(0), 1, '0 ⇒ 1（不放大，也不透传）')
  c.eq(C.normalizeSrScale(-1), 1, '负数 ⇒ 1')
  c.eq(C.normalizeSrScale(NaN), 1, 'NaN ⇒ 1')
  c.eq(C.normalizeSrScale('abc'), 1, '乱码 ⇒ 1')
  c.eq(C.normalizeSrScale(1), 1, '显式 1 = 不放大')
  c.eq(C.normalizeSrScale('1'), 1, "字符串 '1' = 不放大")
  c.eq(C.normalizeSrScale(2), 2, '显式 2 = 高清扩展')
  c.eq(C.normalizeSrScale('2'), 2, "字符串 '2' 按数字解析为 2")
  c.eq(C.normalizeSrScale(3), 2, '旧包 3 静默降 2（不 400）')
  c.eq(C.normalizeSrScale(4), 2, '旧包 4 静默降 2（不 400）')
  const src = stripComments(read(COMPAT))
  c.ok(!/return\s+v\s*===\s*1\s*\?\s*1\s*:\s*2/.test(src), '⛔ 不得恢复「非 1 一律 2」的旧实现')
})

/* ==================== C 组：conformSize 只缩不放（真跑） ==================== */

const plainPng = (w, h) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 210, g: 210, b: 210 } } })
    .png()
    .toBuffer()

m.test('C conformSize 只缩不放（真跑像素）', async (c) => {
  const src = { width: 1600, height: 1200 }

  // C1 输出比源小 ⇒ 原样保留，绝不放大（旧实现会 fill 到 1600×1200）
  {
    const small = await plainPng(1200, 900)
    const r = await P.conformSize(small, src)
    c.eq(r.action, 'none', '小输出必须原样保留（action=none）')
    c.eq(r.width, 1200, '宽度必须保持 1200（不得插值放大到 1600）')
    c.eq(r.height, 900, '高度必须保持 900')
    c.ok(r.buffer.equals(small), '字节必须逐字相同（不重编码）')
  }

  // C2 输出比源大 ⇒ 等比缩回源尺寸（不丢细节过头、不拉伸）
  {
    const big = await plainPng(3200, 2400)
    const r = await P.conformSize(big, src)
    c.eq(r.action, 'down', '大输出必须缩回（action=down）')
    c.eq(r.width, 1600, '缩回后宽 1600')
    c.eq(r.height, 1200, '缩回后高 1200（等比，不是 fill 拉伸）')
  }

  // C3 单边超框：等比 inside，不得把另一边拉大
  {
    const wide = await plainPng(1700, 1200)
    const r = await P.conformSize(wide, src)
    c.eq(r.action, 'down', '单边超框也要缩（否则超框）')
    c.eq(r.width, 1600, '宽收到框内 1600')
    c.ok(r.height <= 1200, `高不得超源（实际 ${r.height}）`)
    c.eq(r.height, 1129, '高按等比 1129（1600×1200/1700），不是 fill 的 1200')
  }

  // C4 尺寸完全相同 ⇒ 不重编码
  {
    const same = await plainPng(1600, 1200)
    const r = await P.conformSize(same, src)
    c.eq(r.action, 'none', '同尺寸 ⇒ none')
    c.ok(r.buffer.equals(same), '同尺寸必须逐字相同（不做无谓重编码）')
  }
})

/* ==================== D 组：display 档上限可覆盖且不放大 ==================== */

m.test('D preprocessImage：高清扩展放宽 display 档，且任何情况下不放大', async (c) => {
  // D1 3200 源 + 默认上限 ⇒ display 收到 1600
  {
    const buf = await plainPng(3200, 2400)
    const r = await PL.preprocessImage(buf, 'image/png')
    const long = Math.max(r.display.width, r.display.height)
    c.eq(long, 1600, `默认 display 长边须 1600（实际 ${long}）`)
    c.eq(r.original.width, 3200, 'original 留档必须是原尺寸 3200（不转码）')
  }

  // D2 3200 源 + 放宽到 3200 ⇒ display 保持 3200（这就是「存储保放大尺寸」）
  {
    const buf = await plainPng(3200, 2400)
    const r = await PL.preprocessImage(buf, 'image/png', { displayMaxEdge: 3200 })
    c.eq(Math.max(r.display.width, r.display.height), 3200, '放宽后 display 长边须保持 3200')
    c.eq(r.display.height, 2400, 'display 高须 2400（等比）')
  }

  // D3 小图 + 放宽上限 ⇒ 绝不放大（withoutEnlargement 仍然生效）
  {
    const buf = await plainPng(1200, 900)
    const r = await PL.preprocessImage(buf, 'image/png', { displayMaxEdge: 3200 })
    c.eq(Math.max(r.display.width, r.display.height), 1200, '放宽上限不等于允许放大：小图仍保持原尺寸')
  }

  // D4 真实口径：x2 成品 2498x3200 + 默认上限 2400 ⇒ display 等比缩到 1874x2400（不裁切、不拉伸）
  {
    const buf = await plainPng(2498, 3200)
    const r = await PL.preprocessImage(buf, 'image/png', { displayMaxEdge: PL.resolveHdDisplayMaxEdge({}) })
    c.eq(r.display.height, 2400, `默认档 display 高须 2400（实际 ${r.display.height}）`)
    // 2498 × 2400 / 3200 = 1873.5 ⇒ sharp 向上圆整到 1874，属等比而非 fill
    c.eq(r.display.width, 1874, `宽按等比 1874（实际 ${r.display.width}），不得裁切或拉伸`)
    const ratio = r.display.width / r.display.height
    c.ok(Math.abs(ratio - 2498 / 3200) < 0.002, `宽高比须保持（${ratio.toFixed(4)} vs ${(2498 / 3200).toFixed(4)}）`)
    c.eq(r.original.width, 2498, 'original 仍留档 2498x3200（放宽只影响 display，不动留档）')
  }
})

/* ==================== E 组：上限解析与夹取 ==================== */

m.test('E resolveHdDisplayMaxEdge：默认 2400，夹在 [1600, 4800]', (c) => {
  c.eq(PL.HD_DISPLAY_MAX_EDGE, 2400, '常量默认值须 2400（D-204 定稿口径）')
  c.eq(PL.resolveHdDisplayMaxEdge({}), 2400, '未配置 ⇒ 2400')
  c.eq(PL.resolveHdDisplayMaxEdge({ GK_HD_DISPLAY_MAX_EDGE: '' }), 2400, '空值 ⇒ 2400')
  c.eq(PL.resolveHdDisplayMaxEdge({ GK_HD_DISPLAY_MAX_EDGE: '3000' }), 3000, '合法值原样生效')
  c.eq(PL.resolveHdDisplayMaxEdge({ GK_HD_DISPLAY_MAX_EDGE: '1600' }), 1600, '可回退到日常档 1600')
  c.eq(PL.resolveHdDisplayMaxEdge({ GK_HD_DISPLAY_MAX_EDGE: '800' }), 1600, '低于日常档须夹到 1600（否则「放宽」变「收紧」）')
  c.eq(PL.resolveHdDisplayMaxEdge({ GK_HD_DISPLAY_MAX_EDGE: '99999' }), 4800, '超高值夹到 4800（只有成本没有收益）')
  c.eq(PL.resolveHdDisplayMaxEdge({ GK_HD_DISPLAY_MAX_EDGE: 'abc' }), 2400, '脏值回落 2400')
  c.eq(PL.resolveHdDisplayMaxEdge({ GK_HD_DISPLAY_MAX_EDGE: '0' }), 2400, '0 视为未配置')
})

/* ==================== F 组：源码契约 + 文档在场 ==================== */

m.test('F 源码契约：只有「用户主动 x2 且未回退」才放宽存储', (c) => {
  const svc = stripComments(read(SERVICE))
  c.ok(/const\s+hdKeepFullRes\s*=\s*scale\s*===\s*2\s*&&\s*!ocrFallback/.test(svc),
    '放宽条件必须同时满足 scale===2 与 !ocrFallback')
  c.ok(/displayMaxEdge:\s*resolveHdDisplayMaxEdge\(\)/.test(svc),
    '存储放宽必须走上限解析函数（可 env 回退），不得写死数字')
  c.ok(/ingest\(\s*outputBuffer,\s*'image\/png',\s*hdKeepFullRes/.test(svc.replace(/\s+/g, ' ')) ||
    /hdKeepFullRes\s*\?\s*\{\s*displayMaxEdge/.test(svc),
    'ingest 必须按 hdKeepFullRes 决定是否放宽')

  // process()：conformSize 返回对象，日志/入库都用真实尺寸
  c.ok(/const\s+aligned\s*=\s*await\s+conformSize\(tone\.buffer,\s*srcMeta\)/.test(svc), 'process 须调用 conformSize')
  c.ok(/ingest\(aligned\.buffer,\s*'image\/png'\)/.test(svc), 'process 入库必须用 aligned.buffer')
  c.ok(/输出 \$\{aligned\.width\}x\$\{aligned\.height\}/.test(svc), '日志必须打真实输出尺寸（不能沿用原图尺寸）')

  // wrongq：2× 保留但必须标注仅打印导出
  const wq = read(WRONGQ)
  c.ok(/scale:\s*2/.test(wq), '题块增强 2× 能力须保留（打印确实需要）')
  c.ok(/仅打印导出/.test(wq), '必须标注「仅打印导出」，防止日后误接到展示路径')
})

m.test('G 文档在场：提案 P-080 + 决策 D-204', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `提案须存在：${PROPOSAL}`)
  const log = read(DECISION)
  c.ok(/##\s*D-204\b/.test(log), '决策日志须有 D-204 章节')
})

export default m
