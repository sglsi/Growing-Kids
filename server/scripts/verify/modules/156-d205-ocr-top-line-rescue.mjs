// 模块 156：D-205「OCR 丢失最上面一行」——贴边首行补检（2026-12-02）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 用户反馈：整页 OCR 时最上面一行文字丢失。
// 生产实证（`blobs/73/7351942e…/display.webp`，1164×1270 试卷页）：
//   图上第一行完整存在（y≈13~55）「16.如图，在△ABC,AC>AB…与BA的延长」，
//   但快速通道（RapidOCR）只从 y0=63 起给 20 行；精准通道（PP-StructureV3）的
//   版面块 `bbox=[65,18,1088,94]` 跨两行，content 却只有第二行。
// 两条通道都会漏**贴图顶那行**。
//
// 为什么不用「加白边」修：实测同图 pad 16/32/40/48 命中，24/64 又漏 ——
// DB 检测对「离边界距离 + 输入尺度对齐」高度敏感，调 pad 等于撞运气。
// 改为「顶部缺口补检」：首行框之上若真有墨迹，裁该条带单独再识别（实测立刻补回）。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A `ocr-top-gap.ts` 现场编译（B/C 组跑真函数，不是字符串匹配）
//   B `decideTopGap`：留白/贴顶/条带过薄/墨迹不足 一律不补检；真缺口给出 stripH
//   C `mergeRescuedTopLines`：条带外的行、重复行、纵向重叠行、纯符号行都不收
//   D 源码契约：三条 OCR 入口都接补检；精准通道**必须**同时补进 blocks；缓存键失效
//   E 文档在场：决策日志 D-205 + 提案 P-081
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// 这里锁的是**判定逻辑 + 接线**。⛔ 不得据 M156 宣称「顶行丢失已消除」：
// 真机/生产的识别效果必须用真实页图实测（见报告），且只覆盖「顶部」一个方向，
// 左侧/右侧/底部贴边的同类漏检未纳入本模块。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M156', 'D-205 OCR 顶部漏检：缺口判定 / 补检合并 / 三入口接线 / 缓存失效')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-156')
const TOPGAP = 'server/src/ocr/ocr-top-gap.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const IMG_SVC = 'server/src/image/image.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-081-OCR顶部漏检-贴边首行补检.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

let T = null

m.test('A 现场编译 ocr-top-gap.ts（B/C 组真跑）', async (c) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, TOPGAP),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2020',
      '--skipLibCheck',
      '--lib', 'es2020',
    ],
    { stdio: 'pipe' },
  )
  const out = [path.join(TMP, 'ocr-top-gap.js'), path.join(TMP, 'ocr', 'ocr-top-gap.js')].find((p) => fs.existsSync(p))
  c.ok(!!out, 'ocr-top-gap.js 编译产物应存在')
  T = await import('file://' + out)
  c.ok(typeof T.decideTopGap === 'function', 'decideTopGap 必须导出')
  c.ok(typeof T.mergeRescuedTopLines === 'function', 'mergeRescuedTopLines 必须导出')
  c.eq(T.TOP_GAP_MIN_INK, 0.004, '墨迹阈值常量为 0.4%（改成 0 会让每页都补检）')
})

/* ==================== B 组：缺口判定 ==================== */

m.test('B decideTopGap：留白/贴顶/过薄/墨迹不足一律不补检', (c) => {
  const line = (y0, h = 30) => [60, y0, 1000, y0 + h]

  // B1 无行框：整页无字属另一类问题
  c.eq(T.decideTopGap({ boxes: [], width: 1164, height: 1270, stripInkRatio: 0.2 }).stripH, 0, '无行框不补检')

  // B2 首行贴顶（topY=0）：上方没有可补空间
  c.eq(T.decideTopGap({ boxes: [line(0)], width: 1164, height: 1270, stripInkRatio: 0.2 }).stripH, 0, '首行贴顶不补检')

  // B3 首行上方不足 0.8 行高：属正常边距
  c.eq(T.decideTopGap({ boxes: [line(10)], width: 1164, height: 1270, stripInkRatio: 0.2 }).stripH, 0,
    'topY=10 < 0.8×30 不补检')

  // B4 条带墨迹不足：留白（这是最常见的正常页，不能每页都补检）
  c.eq(T.decideTopGap({ boxes: [line(63)], width: 1164, height: 1270, stripInkRatio: 0.001 }).stripH, 0,
    '墨迹 0.1% 属留白，不补检')

  // B5 真缺口：生产样本形态（首行被漏后 topY=63、行高 ~30、墨迹 5%）
  const d = T.decideTopGap({ boxes: [line(63), line(200), line(300)], width: 1164, height: 1270, stripInkRatio: 0.05 })
  c.eq(d.stripH, 63, '真缺口 stripH 必须等于首行框顶部（即整段被漏的高度）')
  c.ok(/2\.10 行高/.test(d.reason), `reason 应说明缺口约 2.1 行高（实际：${d.reason}）`)

  // B6 尺寸无效不得算出负/NaN
  c.eq(T.decideTopGap({ boxes: [line(63)], width: 0, height: 0, stripInkRatio: 0.5 }).stripH, 0, '尺寸无效返回 0')
})

/* ==================== C 组：补检结果合并 ==================== */

m.test('C mergeRescuedTopLines：条带外/重复/重叠/纯符号都不收', (c) => {
  const existing = [
    { text: '线交于点G，连结GD', box: [65, 63, 1088, 94], score: 0.9 },
    { text: '（1）如图1，在菱形ABCD中', box: [60, 200, 1000, 230], score: 0.9 },
  ]

  // C1 正常补回：落在条带内且不与已有行重叠 → 收入并排最前
  {
    const r = T.mergeRescuedTopLines(existing, [{ text: '16.如图，在△ABC,AC>AB', box: [57, 13, 1090, 55], score: 0.88 }], 63)
    c.eq(r.length, 3, '应补回 1 行')
    c.eq(r[0].text, '16.如图，在△ABC,AC>AB', '补回行必须排在最前（y0 最小）')
    c.eq(r[0].box[1], 13, '坐标按 -PAD 回算后应保持原图位置')
  }

  // C2 条带外的行（y0 >= stripH）不收：那是主通道已识别区间，收进来会造重影
  {
    const r = T.mergeRescuedTopLines(existing, [{ text: '重复区域的行', box: [60, 200, 900, 230] }], 63)
    c.eq(r.length, 2, '条带外的行不得收入')
  }

  // C3 文本完全重复不收入
  {
    const r = T.mergeRescuedTopLines(existing, [{ text: '  线交于点G，连结GD  ', box: [65, 20, 1088, 50] }], 63)
    c.eq(r.length, 2, '同文本（trim 后相同）不重复收')
  }

  // C4 与已有行纵向重叠过半不收入（同一物理行的碎片）
  {
    const r = T.mergeRescuedTopLines(existing, [{ text: '另一个碎片文本', box: [60, 10, 1000, 80] }], 63)
    c.eq(r.length, 2, '与首行重叠过半的行不收入')
  }

  // C5 纯符号/单字符不收入（版面装饰线常被识别成「—」）
  {
    const r = T.mergeRescuedTopLines(existing, [
      { text: '—', box: [10, 5, 1000, 9] },
      { text: '·', box: [10, 20, 40, 30] },
    ], 63)
    c.eq(r.length, 2, '纯符号行不收入')
  }

  // C6 空文本不收入、原数组不被就地改写
  {
    const before = existing.length
    const r = T.mergeRescuedTopLines(existing, [{ text: '   ', box: [1, 1, 2, 2] }], 63)
    c.eq(r.length, before, '空文本不收入')
    c.eq(existing.length, before, '不得就地改写入参（纯函数）')
  }
})

/* ==================== D 组：源码契约 ==================== */

m.test('D 源码契约：三条入口都接补检，精准通道必须补进 blocks', (c) => {
  const svc = stripComments(read(OCR_SVC))

  // D1 三条 OCR 入口（快速面板 / 精准面板 / 错题提取）都必须调用
  //    D-206 起入口方法名改为 rescueEdgeGaps（内部分派四边），仍必须是三处
  const calls = (svc.match(/rescueEdgeGaps\(/g) || []).length
  c.ok(calls >= 3, `rescueEdgeGaps 至少被调用 3 处（快速/精准/错题），实际 ${calls}`)
  c.ok(!/rescueTopGap\(/.test(svc), '不得残留旧的单边入口 rescueTopGap（四边已统一）')
  c.ok(/OCR_EDGE_GAP_SIDES/.test(svc), '四边补检须有开关（OCR_EDGE_GAP_SIDES，填 top 可退回 D-205 行为）')

  // D2 精准通道：补回的行必须同时进 blocks —— buildSegments 优先 blocks，
  //    只补 regions 等于白补（这是最容易漏的一步）
  c.ok(/blocks\.unshift\(\.\.\.extra\)/.test(svc), '精准通道必须把补回行 unshift 进 blocks')
  c.ok(/const extra = fixed\.added\.map/.test(svc), '补块必须来自 fixed.added（不能重新扫 regions）')

  // D3 快速通道返回值必须用补检后的 regions
  c.ok(/text_regions: fixed\.regions/.test(svc), '快速/缩放路径必须用补检后的 regions')

  // D4 缩图必须显式写 fit（不依赖 sharp 默认 cover 的裁切语义）
  //    判据：凡**同时**给了 width 与 height 的 resize，必须显式写 fit，否则 sharp 默认 cover。
  //    ⚠️ 诚实口径：本项是防「未来改目标尺寸时悄悄裁边」的语义显式，
  //    实测对顶行丢失无可测收益（两种 fit 输出同尺寸、顶端墨迹行同为 y=0），
  //    ⛔ 不得据本项宣称「顶行漏检已修」。
  const resizes = [...svc.matchAll(/\.resize\(\{([^}]*)\}\)/g)].map((x) => x[1])
  const coverRisk = resizes.filter((s) => /width:/.test(s) && /height:/.test(s) && !/fit:/.test(s))
  c.eq(coverRisk.length, 0, `同时给 width+height 的 resize 必须写 fit（默认 cover 会裁边）：${coverRisk.join(' || ').slice(0, 120)}`)
  c.ok(/fit: 'inside'/.test(svc), '应存在 fit:\'inside\' 的显式声明')

  // D5 补检失败不得影响主链路：必须有 catch 且返回原结果
  c.ok(/\[ocr-edge-gap\] 补检失败，保留原结果/.test(svc), '补检必须有 catch 兜底，不得抛到主链路')

  // D6 缓存键必须 bump，否则用户重试同一张图仍拿旧结果（缺首行）
  const img = stripComments(read(IMG_SVC))
  c.ok(/fig-v2-topgap/.test(img), 'ocrPage 缓存键必须含 fig-v2-topgap（旧缓存缺首行，必须失效）')
  c.ok(!/\|fig-v1`/.test(img), '不得残留 fig-v1 旧键')

  // D7 题块通道必须把裁图 buffer 传下去（块顶那行常是题号行）
  c.ok(/recognizeBlockFull\(cropUrl, cropBuf\)/.test(img), '块识别必须传 cropBuf 做补检')
  c.ok(/recognizeBlockFull\(url: string, buf\?: Buffer\)/.test(svc), 'recognizeBlockFull 必须支持可选 buffer')

  // D8 坐标系：补检必须在**缩图**坐标系里做，不得把 scaleRegions 之后的 box 喂给补检
  //    （D-205 旧实现在 recognizePageForPanel 里就是错的，长边 >2000 的图会错配）
  c.ok(
    /const fixed = await this\.rescueEdgeGaps\(ocrBuf, localRaw\.text_regions/.test(svc),
    'panel 通道必须用缩图坐标（localRaw）做补检，补完再 scaleRegions',
  )
})

/* ==================== E 组：文档在场 ==================== */

m.test('E 文档在场：决策日志 D-205 + 提案 P-081', (c) => {
  const d = read(DECISION)
  c.ok(/D-205/.test(d), '决策日志应有 D-205')
  c.ok(/顶部|首行/.test(d.slice(d.indexOf('D-205'), d.indexOf('D-205') + 3000)), 'D-205 条目应描述顶部/首行问题')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `提案应存在：${PROPOSAL}`)
})

export default m
