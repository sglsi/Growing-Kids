// 模块 170：D-236 OCR 识别后质量自检（覆盖判定）——纯函数行为 + 接线 + 灰度闸（2026-12-09）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   D-235 只解决了「摆正失败要告知」；「识别后漏了整段却没人发现」仍无自检。
//   P1 判据 = **页面上看得见的墨迹，有多少没有被任何文字框认领**（空间覆盖），
//   不是字符正确率（后者要人工逐字真值，无法在线算）。
//
// ── 锁什么（M170）──────────────────────────────────────────────────────────
//   A1 纯函数行为：全框覆盖→ok / 整条带无框→suspect / 图区豁免→ok / 白页→checked=false
//   A2 膨胀必须按字高（medH）——行框紧贴字形，不膨胀必然把上下标算成「未覆盖」
//   A3 口径：必须用归一化二值 ink；⛔ 不许退回原图灰度 / 绝对字符数（2026-12-08 实测：
//      三张真实图「灰度<160」占比 7.3% / 9.6% / 36.7%，语文那张是底色暗不是字多）
//   A4 ocr-page 接线：旁路 try/catch（⛔ 自检抛错不许把成功识别变 500）+ 灰度日志 + quality 下发
//   A5 🔴 灰度期闸：前端 ⛔ 不得消费 quality 弹提示（阈值未标定，误报会耗尽提示信任）
//   A6 阈值代码 ↔ 文档记录表一致（改阈值必须同时更新样本表与 ROC，文档 §四）

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M170', 'D-236 识别后质量自检（覆盖判定纯函数 + 灰度闸）')

const ROOT = path.resolve(process.cwd(), '..')
const CHECK = 'server/src/image/ocr-coverage-check.ts'
const SERVICE = 'server/src/image/image.service.ts'
const TYPES = 'server/src/image/image.types.ts'
const REPORT = 'docs/reports/OCR识别后质量自检-P1方法论与标定过程-20261208.md'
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

/** 单编纯函数模块（无外部依赖），供行为测试直接跑真实实现 */
async function loadCheck() {
  const TMP = path.join(ROOT, 'server', '.tmp', 'm170')
  fs.mkdirSync(TMP, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, CHECK),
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
  const js = fs.readdirSync(TMP, { recursive: true }).find((f) => String(f).endsWith('ocr-coverage-check.js'))
  if (!js) throw new Error('编译产物里找不到 ocr-coverage-check.js')
  return await import('file://' + path.join(TMP, String(js)))
}

/** 合成页面：白底 + 若干净矩形墨迹带（模拟文字行） */
function makePage({ w, h, medH, bands, unrulyDots }) {
  const ink = new Uint8Array(w * h)
  for (const b of bands) {
    for (let y = b.y0; y <= b.y1; y++) {
      const base = y * w
      for (let x = b.x0; x <= b.x1; x++) ink[base + x] = 1
    }
  }
  if (unrulyDots) {
    for (const d of unrulyDots) {
      for (let y = d.y0; y <= d.y1; y++) {
        const base = y * w
        for (let x = d.x0; x <= d.x1; x++) ink[base + x] = 1
      }
    }
  }
  return { w, h, medH, ink }
}

const box = (x0, y0, x1, y1) => [x0, y0, x1, y1]

m.test('A1 行为：全框覆盖 → suspect=false', async (c) => {
  const C = await loadCheck()
  c.eq(typeof C.assessOcrCoverage, 'function', '必须导出纯函数 assessOcrCoverage')
  const bands = [
    { x0: 40, y0: 30, x1: 360, y1: 50 },
    { x0: 40, y0: 120, x1: 360, y1: 160 },
    { x0: 40, y0: 270, x1: 360, y1: 290 },
  ]
  const page = makePage({ w: 400, h: 300, medH: 20, bands })
  const regions = bands.map((b) => ({ box: box(b.x0, b.y0, b.x1, b.y1), text: '正文行' }))
  const a = C.assessOcrCoverage(page, regions, [])
  c.eq(a.checked, true, '有墨迹且上下文完整 ⇒ checked=true')
  c.eq(a.suspect, false, '每个墨迹带都有框 ⇒ 不该判 suspect')
  c.ok(a.uncovInk < 0.05, `未覆盖墨迹应≈0，实际 ${a.uncovInk}`)
})

m.test('A1 行为：整条带无框 → suspect=true（触发 band）', async (c) => {
  const C = await loadCheck()
  // 中间那条是「整段说明文字」：高 130px/300 = 43% 页高，远超 T_BAND=0.18
  const bands = [
    { x0: 40, y0: 30, x1: 360, y1: 50 },
    { x0: 40, y0: 120, x1: 360, y1: 250 },
    { x0: 40, y0: 270, x1: 360, y1: 290 },
  ]
  const page = makePage({ w: 400, h: 300, medH: 20, bands })
  // 只给首尾两行框 —— 正是「中段整段没被任何文本行覆盖」的事故形态
  const regions = [
    { box: box(40, 30, 360, 50), text: '首行' },
    { box: box(40, 270, 360, 290), text: '末行' },
  ]
  const a = C.assessOcrCoverage(page, regions, [])
  c.eq(a.suspect, true, '整段无框必须判 suspect')
  c.ok(a.verdicts.includes('band'), `必须命中 band 判据（丢段的用户感知是「中间少了一块」），实际 ${a.verdicts}`)
  c.ok(a.bandMax > 0.3, `bandMax 应≈0.43（130/300），实际 ${a.bandMax}`)
  c.ok(a.bandInk > 0.25, `带内墨迹占比应显著，实际 ${a.bandInk}`)
  c.ok(a.uncovInk > 0.35, `主判据也该触发，实际 ${a.uncovInk}`)
})

m.test('A1 行为：图/表区豁免 → suspect=false（否则图页 100% 误报）', async (c) => {
  const C = await loadCheck()
  const bands = [
    { x0: 40, y0: 30, x1: 360, y1: 50 },
    { x0: 40, y0: 120, x1: 360, y1: 250 },
    { x0: 40, y0: 270, x1: 360, y1: 290 },
  ]
  const page = makePage({ w: 400, h: 300, medH: 20, bands })
  const regions = [
    { box: box(40, 30, 360, 50), text: '首行' },
    { box: box(40, 270, 360, 290), text: '末行' },
  ]
  const blocks = [{ label: 'image', bbox: box(0, 110, 400, 260), content: '' }]
  const a = C.assessOcrCoverage(page, regions, blocks)
  c.eq(a.suspect, false, '图区墨迹被豁免后不该判 suspect')
  c.ok(a.exemptRatio > 0.2, `豁免面积应被计入（实际 ${a.exemptRatio}）`)
  // 反向：把豁免块拿掉就应回到 suspect —— 证明「豁免」是真的在起作用
  const b = C.assessOcrCoverage(page, regions, [])
  c.eq(b.suspect, true, '去掉豁免块应恢复 suspect（对照组）')
})

m.test('A1 行为：白页 / 尺寸不匹配 → checked=false（⛔ 不许据此判 suspect）', async (c) => {
  const C = await loadCheck()
  const blank = makePage({ w: 100, h: 100, medH: 10, bands: [] })
  const a = C.assessOcrCoverage(blank, [{ box: box(0, 0, 10, 10) }], [])
  c.eq(a.checked, false, '近乎白页应 checked=false')
  c.eq(a.suspect, false, '⛔ checked=false 时绝不许判 suspect')
  c.ok(/墨迹过少/.test(a.skipReason ?? ''), `skipReason 应说明原因，实际 ${a.skipReason}`)

  const bad = { w: 100, h: 100, medH: 10, ink: new Uint8Array(50) }
  const b = C.assessOcrCoverage(bad, [], [])
  c.eq(b.checked, false, 'ink 长度与 w*h 不匹配应拒绝判定（不许拿错位像素算覆盖）')
})

m.test('A2 膨胀必须按字高：行框外的上下标/贴边墨迹应被吸收', async (c) => {
  const C = await loadCheck()
  // 墨迹比行框上下各多 5px（模拟上下标、行框打得太紧）；medH=20 ⇒ padY=7 应吸收
  const page = makePage({
    w: 400, h: 300, medH: 20,
    bands: [{ x0: 40, y0: 25, x1: 360, y1: 55 }],
    unrulyDots: [{ x0: 200, y0: 90, x1: 240, y1: 96 }],
  })
  const tight = [{ box: box(40, 30, 360, 50), text: '紧贴行框' }]
  const a = C.assessOcrCoverage(page, tight, [])
  c.eq(a.suspect, false, '按 medH 膨胀后，紧贴行框外的墨迹应被覆盖')
  c.ok(a.uncovInk < 0.1, `未被覆盖应只剩远离行框的那一小块，实际 ${a.uncovInk}`)

  // 对照组：把 medH 压到 1（膨胀≈0）⇒ 同样的紧框就不再够用
  const flat = C.assessOcrCoverage({ ...page, medH: 1 }, tight, [])
  c.ok(flat.uncovInk > a.uncovInk,
    `⛔ 不许把膨胀写死成固定像素：medH=1 时未覆盖率必须更大（${flat.uncovInk} vs ${a.uncovInk}）`)
})

m.test('A2 🔴 带内行间空隙必须容忍：整段缺行不能被行距切成一串单行', async (c) => {
  const C = await loadCheck()
  // 14 行正文（每行 10px 墨、行距 16px），挖掉中间 4 行：
  //   uncovInk = 4/14 ≈ 0.286 < 0.35 ⇒ 主判据不该触发，**只能靠 band** 抓到。
  // 若 band 不容忍行间空隙，带会被切成最多 1 行高（10/400=0.025）⇒ 漏判。
  // 这条是 2026-12-09 真实图的回归：语文页挖掉中间 30% 行，bandMax 只算出 0.119。
  const w = 400, h = 400, medH = 20
  const rows = []
  for (let i = 0; i < 14; i++) {
    const y0 = 20 + i * 26
    rows.push({ x0: 40, y0, x1: 360, y1: y0 + 9 })
  }
  const page = makePage({ w, h, medH, bands: rows })
  const missing = new Set([5, 6, 7, 8])
  const regions = rows
    .map((b, i) => ({ b, i }))
    .filter(({ i }) => !missing.has(i))
    .map(({ b }) => ({ box: box(b.x0, b.y0, b.x1, b.y1), text: '正文行' }))
  const a = C.assessOcrCoverage(page, regions, [])
  c.ok(a.uncovInk < 0.35, `主判据应未触发（uncovInk=${a.uncovInk}），本用例专门考 band`)
  c.ok(a.verdicts.includes('band'), `整段缺行必须触发 band，实际 verdicts=${a.verdicts} bandMax=${a.bandMax}`)
  c.ok(a.bandMax > 0.18, `带高度应跨过行距（实际 ${a.bandMax}）；若≈0.025 说明又按行严格连续算了`)
  c.ok(a.bandInk > 0.25, `带内墨迹占比应≈0.29，实际 ${a.bandInk}`)
})

m.test('A3 口径：必须用归一化二值 ink，⛔ 不许退回原图灰度 / 绝对字符数', (c) => {
  const s = stripComments(read(CHECK))
  c.ok(/src\.ink|ink\[i\]/.test(s), '覆盖判定必须基于 ctx.ink（归一化 Otsu 二值墨迹）')
  c.ok(/Math\.round\(medH \* thr\.dilateY\)/.test(s), '纵向膨胀必须由 medH 推导')
  c.ok(/Math\.round\(medH \* thr\.dilateX\)/.test(s), '横向膨胀必须由 medH 推导')
  c.ok(!/\.luma/.test(s),
    '⛔ 不许碰 luma（原图灰度）：2026-12-08 实测同一批图「灰度<160」占比 7.3%/9.6%/36.7%，' +
      '语文页 36.7% 是底色暗不是字多，绝对灰度必被底色污染')
  c.ok(/charDensity/.test(s) && !/chars\s*<\s*\d+/.test(s),
    'charDensity 只作参考指标，⛔ 不许拿绝对字符数当判定阈值（跨页不可比：1348 / 454 都正常）')
  c.ok(/function isExemptBlock/.test(s) && /NON_TEXT_LABELS/.test(s) && /TABLE_LABELS/.test(s),
    '必须留图/表豁免逻辑（否则带图页 100% 误报）')
  c.ok(/FORMULA_LABELS/.test(s), '纯图形公式块（无 content）也要豁免')
})

m.test('A4 ocr-page 接线：旁路 try/catch + 灰度日志 + quality 下发', (c) => {
  const svc = stripComments(read(SERVICE))
  c.ok(/assessOcrCoverage\(layoutCtx/.test(svc), '识别完成后必须调用覆盖自检（喂 layoutCtx + 本次 regions/blocks）')
  c.ok(/coverageThresholdsFor\(mode\)/.test(svc), '必须按模式选阈值（fast 无版面豁免，不能与 precise 共用一套）')
  const at = svc.indexOf('assessOcrCoverage(layoutCtx')
  const seg = svc.slice(at - 1200, at + 1400)
  c.ok(/catch \(e\)[\s\S]{0,200}覆盖自检失败（已忽略）/.test(seg),
    '🔴 自检必须包在 try/catch 里：它是旁路观测，⛔ 绝不许把一次成功的识别变成 500')
  c.ok(/\[ocr-page\] 覆盖自检/.test(seg), '必须用一行结构化日志输出指标（灰度期靠它统计真实 suspect 率）')
  c.ok(/\.\.\.\(quality \? \{ quality \} : \{\}\)/.test(svc), '结果必须带 quality（可选字段，旧前端不受影响）')
  const types = stripComments(read(TYPES))
  c.ok(/export interface OcrPageQuality/.test(types) && /quality\?: OcrPageQuality/.test(types),
    'image.types.ts 必须有 OcrPageQuality 且挂在 OcrPageResult 上')
  c.ok(/suspect: boolean/.test(types) && /verdicts: string\[\]/.test(types), 'quality 需带 suspect 与 verdicts')
})

m.test('A5 🔴 灰度期闸：前端 ⛔ 不得消费 quality 弹提示', (c) => {
  const files = ['src/services/api.ts', 'src/pages/recognize/index.tsx', 'src/components/image-editor.tsx']
  for (const f of files) {
    const s = stripComments(read(f))
    // ⚠️ 不能用裸 /quality/：前端本就有压缩质量参数（`quality: 0.95`、`for (const quality of …)`），
    //    那不是自检字段。只认「读 quality 的字段」与自检专属字段名。
    c.ok(!/\bquality\s*(\?\.|\.)/.test(s) && !/uncov_ink|band_max/.test(s),
      `🔴 ${f} 消费了 quality 自检字段 —— 灰度第一步只写日志（文档 S6）：阈值未标定就弹提示，` +
        '误报会耗尽提示信任（D-150/Q2 踩过一次）。要开提示必须先跑完 ROC 标定')
  }
})

m.test('A6 阈值与文档记录表一致（改阈值必须同时更新样本表与 ROC）', (c) => {
  const s = stripComments(read(CHECK))
  const get = (name) => {
    const i = s.indexOf(name)
    if (i < 0) return null
    const seg = s.slice(i, i + 1400)
    const v = (k) => {
      const mm = new RegExp(`${k}:\\s*([0-9.]+)`).exec(seg)
      return mm ? Number(mm[1]) : null
    }
    return {
      uncovInk: v('uncovInk'), band: v('band'), bandInk: v('bandInk'),
      dilateX: v('dilateX'), dilateY: v('dilateY'), bandGap: v('bandGap'),
    }
  }
  const precise = get('COVERAGE_THRESHOLDS_PRECISE')
  const fast = get('COVERAGE_THRESHOLDS_FAST')
  c.ok(precise && precise.uncovInk != null, '必须有 COVERAGE_THRESHOLDS_PRECISE 常量')
  c.ok(fast && fast.uncovInk != null, '必须有 COVERAGE_THRESHOLDS_FAST 常量')
  c.ok(fast.uncovInk > precise.uncovInk && fast.band > precise.band,
    'fast 阈值必须比 precise 宽松：RapidOCR 无版面能力（blocks 恒空）⇒ 图/表拿不到豁免框')

  const rep = read(REPORT)
  const i = rep.indexOf('阈值记录表')
  c.ok(i > 0, '报告里必须有「阈值记录表」（阈值只能由样本标定产生，⛔ 不许散落在代码注释里）')
  const tbl = rep.slice(i, i + 1600)
  for (const v of [precise.uncovInk, precise.band, precise.bandInk, precise.bandGap, fast.uncovInk, fast.band]) {
    c.ok(tbl.includes(String(v)), `阈值记录表缺 ${v} —— 代码与文档必须一致（标定后两处一起改）`)
  }
})

m.test('A7 决策台账 D-236 在场且写明「阈值未标定」', (c) => {
  const log = read(DECISION)
  c.ok(/## D-236/.test(log), '`docs/design/method/decision-log.md` 缺 D-236')
  const i = log.indexOf('## D-236')
  const seg = log.slice(i, i + 6000)
  c.ok(/(未标定|待标定)/.test(seg), '必须写明阈值尚未标定（否则后任会把初值当结论）')
  c.ok(/(只写日志|灰度)/.test(seg), '必须写明灰度第一步只写日志、不弹提示')
  c.ok(/uncovInk/.test(seg) && /bandMax/.test(seg), '必须记录主判据与辅助判据的定义')
})

m.test('A8 D-237 分母健全性：strip 剔除过多时 checked=false，⛔ 不许拿失真分母误报', async (c) => {
  const C = await loadCheck()
  c.ok(typeof C.STRIP_KEEP_MIN === 'number' && C.STRIP_KEEP_MIN > 0 && C.STRIP_KEEP_MIN < 1,
    '必须有保留率下限常量 STRIP_KEEP_MIN')

  const w = 100, h = 100, medH = 10
  // strip 后只剩 30px，但 inkRatio=0.2 ⇒ 原本 2000px（仅剩 1.5%）
  const thin = new Uint8Array(w * h)
  for (let i = 0; i < 30; i++) thin[i] = 1
  const bad = C.assessOcrCoverage({ w, h, medH, ink: thin, inkRatio: 0.2 }, [], [], C.COVERAGE_THRESHOLDS_PRECISE)
  c.eq(bad.checked, false, 'strip 掉 98.5% 墨迹 ⇒ 分母失真，必须 checked=false')
  c.ok(/剔除异常/.test(bad.skipReason || ''), 'skipReason 要写明是剔除异常，不能混同为「近乎白页」')
  c.eq(bad.suspect, false, '⛔ 失真分母不许判 suspect')

  // 反向：保留率 100% 且墨迹足够 ⇒ 无框仍须正常判 suspect（闸门不能变成全局豁免）
  const full = new Uint8Array(w * h)
  for (let i = 0; i < 1000; i++) full[i] = 1
  const good = C.assessOcrCoverage({ w, h, medH, ink: full, inkRatio: 0.01 }, [], [], C.COVERAGE_THRESHOLDS_PRECISE)
  c.eq(good.checked, true, '保留率正常的页不许被误跳过')
  c.eq(good.suspect, true, '无框的真缺页仍须判 suspect')

  const src = read(CHECK)
  c.ok(/inkRatio/.test(src) && /STRIP_KEEP_MIN/.test(src), '源码必须用 inkRatio 做健全性检查')
  const log = read(DECISION)
  c.ok(/## D-237/.test(log), '台账必须有 D-237（真实样本暴露的分母失真）')
})

export default m
