#!/usr/bin/env node
// ============================================================
// D-236 P1「识别后质量自检」——真实图标定探针（只读）
//
// 目的：把 `assessOcrCoverage` 的阈值从「经验初值」变成「样本标定值」。
// 文档：docs/reports/OCR识别后质量自检-P1方法论与标定过程-20261208.md §四
//
// 跑什么：**线上同一份编译产物**（`dist/`）——
//   ① `buildLayoutContext`（与 /image/ocr-page 完全同一份版面分析，含 UVDoc 摆正）；
//   ② `toolOcr`（快速通道 RapidOCR，行级 regions）；
//   ③ `assessOcrCoverage`（纯函数，本次新增）。
// ⚠️ 只跑 **fast**：precise 的缩放/贴边补检/块坐标回算逻辑长在 `ocr.service` 里，
//    探针若要复刻必须抄一遍 ⇒ 两套口径迟早漂移。precise 的指标由灰度日志
//    `[ocr-page] 覆盖自检 mode=precise …` 在生产持续产出，直接 grep 即可（同一份代码，无复刻）。
//
// 用法（生产 /opt/gk/server 下，需能读 /var/lib/gk/storage）：
//   node probe-ocr-coverage.mjs --keys keys.txt --labels labels.csv --out probe-ocr-coverage
// 或对本地图片目录（不碰生产存储，适合先跑思傅给的样本）：
//   node probe-ocr-coverage.mjs --dir /path/to/imgs --labels labels.csv
//
// keys.txt ：每行一个 storage_key（`blobs/xx/…/original.jpg`），由 SQL 导出
// labels.csv：人工标注表，列 `file,label,note`
//            label ∈ ok（无肉眼可见缺行）| suspect（确实缺行/缺段）；
//            note 写豁免类型（图/表/公式/手写）或缺失位置（如 `y=0.42 整段`）。
//            没给 labels 也能跑：只出指标分布，不出召回/误报。
//
// 只读：不写库、不写存储、不重启任何服务。
// ============================================================

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const argv = process.argv.slice(2)
const arg = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def
}

const KEYS = arg('keys', '')
const DIR = arg('dir', '')
const LABELS = arg('labels', '')
/**
 * D-236 盲标支持：把每页识别文本单独落成 <name>.txt（按 y 排序）。
 * 标注时只看「原图 + 本文件」，⛔ 不看 CSV 指标——否则会被指标锚定，
 * 标签反推阈值就是循环论证。
 */
const TEXTS = arg('texts', '')
const LIMIT = Number(arg('limit', '0')) || 0
const STORAGE = arg('storage', '/var/lib/gk/storage')
const DIST = arg('dist', './dist')
const OUT = arg('out', 'probe-ocr-coverage')
const MAX_EDGE = 2000
const TIMEOUT = Number(process.env.OCR_TOOL_TIMEOUT_MS ?? 120_000)

const sharp = require('sharp')
const { toolOcr } = require(path.resolve(DIST, 'ocr/ocr-tool.js'))
const { buildLayoutContext } = require(path.resolve(DIST, 'image/wrongq-layout.js'))
const { assessOcrCoverage, COVERAGE_THRESHOLDS_FAST, COVERAGE_THRESHOLDS_PRECISE } = require(
  path.resolve(DIST, 'image/ocr-coverage-check.js'),
)

// ── 输入清单 ────────────────────────────────────────────────
function listInputs() {
  const out = []
  if (DIR) {
    for (const f of fs.readdirSync(DIR).sort()) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue
      out.push({ name: f, file: path.join(DIR, f) })
    }
  } else if (KEYS) {
    for (const line of fs.readFileSync(KEYS, 'utf8').split('\n')) {
      const k = line.trim()
      if (!k || k.startsWith('#')) continue
      out.push({ name: k, file: path.join(STORAGE, k) })
    }
  }
  return LIMIT > 0 ? out.slice(0, LIMIT) : out
}

function readLabels() {
  const map = new Map()
  if (!LABELS || !fs.existsSync(LABELS)) return map
  const lines = fs.readFileSync(LABELS, 'utf8').split('\n')
  for (const line of lines) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const [file, label, note] = t.split(',')
    if (!file || /^file$/i.test(file)) continue
    map.set(path.basename(file.trim()), { label: (label || '').trim().toLowerCase(), note: (note || '').trim() })
  }
  return map
}

// ── 与 ocr.service 同口径的最小实现（maxEdge 改了两处必须同步）──
async function shrinkForOcr(buf) {
  const meta = await sharp(buf).metadata()
  const ow = meta.width ?? 0
  const oh = meta.height ?? 0
  if (ow <= MAX_EDGE && oh <= MAX_EDGE) return { ocrBuf: buf, sx: 1, sy: 1 }
  const scale = MAX_EDGE / Math.max(ow, oh)
  const ocrBuf = await sharp(buf)
    .resize({ width: Math.round(ow * scale), height: Math.round(oh * scale), fit: 'inside' })
    .png()
    .toBuffer()
  return { ocrBuf, sx: 1 / scale, sy: 1 / scale }
}

function scaleBox(b, sx, sy) {
  return [Math.round(b[0] * sx), Math.round(b[1] * sy), Math.round(b[2] * sx), Math.round(b[3] * sy)]
}

// ── 逐页 ────────────────────────────────────────────────────
async function one(item) {
  const t0 = Date.now()
  const buf = fs.readFileSync(item.file)
  const ctx = await buildLayoutContext(buf)
  const { ocrBuf, sx, sy } = await shrinkForOcr(ctx.flatBuf)
  const r = await toolOcr(ocrBuf, { op: 'recognize', engine: 'legacy', mode: 'rapid', timeoutMs: TIMEOUT })
  if (!r.ok || !r.data) throw new Error(`fast OCR 失败：${r.reason ?? 'unknown'}${r.stderr ? ` ${r.stderr.slice(0, 80)}` : ''}`)
  const raw = Array.isArray(r.data.text_regions) ? r.data.text_regions : []
  const regions = raw
    .filter((t) => String(t.text ?? '').trim().length > 0 && Array.isArray(t.box) && t.box.length >= 4)
    .map((t) => ({ text: t.text, box: scaleBox(t.box, sx, sy) }))

  if (TEXTS) {
    fs.mkdirSync(TEXTS, { recursive: true })
    const stem = path.basename(item.name, path.extname(item.name))
    const lines = regions.slice().sort((a, b) => a.box[1] - b.box[1]).map((t) => t.text)
    fs.writeFileSync(path.join(TEXTS, `${stem}.txt`), lines.join('\n') + '\n')
  }

  const fast = assessOcrCoverage(ctx, regions, [], COVERAGE_THRESHOLDS_FAST)
  // 同一份数值换算到 precise 阈值下的判定（指标与阈值无关，只是换线比较）
  const precise = assessOcrCoverage(ctx, regions, [], COVERAGE_THRESHOLDS_PRECISE)

  return {
    file: item.name,
    page: `${ctx.w}x${ctx.h}`,
    medH: ctx.medH,
    rectifyFailed: ctx.rectifyFailed === true,
    checked: fast.checked,
    skipReason: fast.skipReason ?? '',
    uncovInk: fast.uncovInk,
    bandMax: fast.bandMax,
    bandInk: fast.bandInk,
    rowCoverage: fast.rowCoverage,
    charDensity: fast.charDensity,
    chars: fast.chars,
    inkTotal: fast.inkTotal,
    exemptRatio: fast.exemptRatio,
    regionCount: fast.regionCount,
    suspectFast: fast.suspect,
    suspectPrecise: precise.suspect,
    verdicts: fast.verdicts.join('|'),
    ms: Date.now() - t0,
  }
}

// ── 统计 ────────────────────────────────────────────────────
const pct = (arr, p) => {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))]
}

function describe(rows, key) {
  const v = rows.filter((r) => r.checked).map((r) => r[key])
  if (!v.length) return `${key}: 无可判定样本`
  return `${key}: p10=${pct(v, 0.1)} p50=${pct(v, 0.5)} p90=${pct(v, 0.9)} max=${pct(v, 1)}`
}

/**
 * 阈值网格搜索（文档 §四 Step 2）。
 * 约束：负样本召回 ≥ RECALL_MIN 且 正样本误报 ≤ FP_MAX；在满足约束的点里取「误报最小 → 召回最高」。
 * ⛔ 不许为了让网格好看去改人工标签 —— 标签是唯一真值。
 */
const RECALL_MIN = 0.9
const FP_MAX = 0.05
function sweep(rows, labels) {
  const pos = [] // 正样本：人工标 ok
  const neg = [] // 负样本：人工标 suspect
  for (const r of rows) {
    if (!r.checked) continue
    const l = labels.get(path.basename(r.file))
    if (!l) continue
    if (l.label === 'ok') pos.push(r)
    else if (l.label === 'suspect') neg.push(r)
  }
  if (!pos.length || !neg.length) return { pos: pos.length, neg: neg.length, points: [] }

  const grid = (from, to, step) => {
    const a = []
    for (let v = from; v <= to + 1e-9; v += step) a.push(Number(v.toFixed(2)))
    return a
  }
  const points = []
  for (const tu of grid(0.2, 0.65, 0.05)) {
    for (const tb of grid(0.1, 0.4, 0.05)) {
      for (const ti of grid(0.1, 0.5, 0.05)) {
        const hit = (r) => r.uncovInk > tu || (r.bandMax > tb && r.bandInk > ti)
        const tp = neg.filter(hit).length
        const fp = pos.filter(hit).length
        const recall = tp / neg.length
        const fpRate = fp / pos.length
        points.push({ uncovInk: tu, band: tb, bandInk: ti, recall, fpRate, tp, fp })
      }
    }
  }
  const okPoints = points.filter((p) => p.recall >= RECALL_MIN && p.fpRate <= FP_MAX)
  okPoints.sort((a, b) => a.fpRate - b.fpRate || b.recall - a.recall)
  return { pos: pos.length, neg: neg.length, points: okPoints.slice(0, 8), total: points.length }
}

function writeCsv(rows, file) {
  const cols = [
    'file', 'page', 'medH', 'rectifyFailed', 'checked', 'skipReason', 'uncovInk', 'bandMax',
    'bandInk', 'rowCoverage', 'charDensity', 'chars', 'inkTotal', 'exemptRatio', 'regionCount',
    'suspectFast', 'suspectPrecise', 'verdicts', 'label', 'note', 'ms',
  ]
  const lines = [cols.join(',')]
  for (const r of rows) {
    lines.push(cols.map((c) => {
      const v = r[c]
      const s = v === undefined || v === null ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }).join(','))
  }
  fs.writeFileSync(file, lines.join('\n') + '\n')
}

// ── 主流程 ──────────────────────────────────────────────────
const items = listInputs()
if (!items.length) {
  console.error('没有输入：给 --keys <keys.txt> 或 --dir <图片目录>')
  process.exit(2)
}
const labels = readLabels()
console.log(`样本 ${items.length} 页｜标注 ${labels.size} 条｜dist=${path.resolve(DIST)}`)

const rows = []
for (let i = 0; i < items.length; i++) {
  const it = items[i]
  process.stdout.write(`[${i + 1}/${items.length}] ${it.name} … `)
  try {
    const r = await one(it)
    const l = labels.get(path.basename(it.name))
    r.label = l?.label ?? ''
    r.note = l?.note ?? ''
    rows.push(r)
    console.log(`uncovInk=${r.uncovInk} bandMax=${r.bandMax} suspect=${r.suspectFast} ${r.ms}ms`)
  } catch (e) {
    console.log(`跳过：${e.message}`)
  }
}

const checked = rows.filter((r) => r.checked)
const skipped = rows.filter((r) => !r.checked)
console.log('\n── 指标分布（checked 样本）──────────────────────')
console.log(describe(checked, 'uncovInk'))
console.log(describe(checked, 'bandMax'))
console.log(describe(checked, 'bandInk'))
console.log(describe(checked, 'rowCoverage'))
console.log(`checked=${checked.length} skipped=${skipped.length} rectifyFailed=${rows.filter((r) => r.rectifyFailed).length}`)
const rate = checked.length ? checked.filter((r) => r.suspectFast).length / checked.length : 0
console.log(`当前初值 suspect 率（fast 阈值）= ${(rate * 100).toFixed(1)}%  ⚠️ 未标定，仅作量级参考`)
if (skipped.length) console.log(`skipped 原因：${[...new Set(skipped.map((r) => r.skipReason))].join(' / ')}`)

// 坐标系错位的自检：整批几乎全未覆盖 ⇒ 多半是 box 与 ctx 不同坐标系（缩放/摆正未同步）
if (checked.length >= 5 && pct(checked.map((r) => r.uncovInk), 0.5) > 0.85) {
  console.log('\n🔴 中位 uncovInk > 0.85：先怀疑坐标错位（regions 未按 ctx 坐标系回算），不要先去调阈值')
}

const sw = sweep(rows, labels)
if (sw.points.length) {
  console.log(`\n── 网格搜索（正样本 ${sw.pos} / 负样本 ${sw.neg}，约束 召回≥${RECALL_MIN} 误报≤${FP_MAX}）──`)
  for (const p of sw.points) {
    console.log(`uncovInk>${p.uncovInk} || (band>${p.band} && bandInk>${p.bandInk}) ⇒ recall=${(p.recall * 100).toFixed(1)}% fp=${(p.fpRate * 100).toFixed(1)}%`)
  }
} else if (labels.size) {
  console.log(`\n⚠️ 网格搜索没有满足约束的工作点（正 ${sw.pos} / 负 ${sw.neg}）：要么样本量不足，要么判据需要改（文档 §四 Step 2：改判据，⛔ 不改标签）`)
} else {
  console.log('\n（未提供 --labels：只输出指标分布，不计算召回/误报）')
}

const csv = `${OUT}.csv`
writeCsv(rows, csv)
fs.writeFileSync(`${OUT}.json`, JSON.stringify({ rows, sweep: sw }, null, 2))
console.log(`\n写出：${csv} / ${OUT}.json`)
