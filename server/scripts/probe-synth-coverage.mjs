#!/usr/bin/env node
// ============================================================
// D-236 P1「识别后质量自检」——配对合成负样本探针（只读，不改图/库/服务）
//
// 目的：真实负样本（正文中间整段没框）凑不齐时，用「同一页真实 ctx + 真实 OCR 框」
// 派生负样本：只删掉正文中间连续 N 行的框，模拟「这里有墨迹但没有任何文字框认领」，
// 这正是 P1 判据的靶心。⛔ rectify=false / 摆正失败 造的是 D-235 范畴故障，
// 不是本判据该抓的东西，不作为这里的负样本。
//
// 配对设计：每页产出 1 个正样本（全部框）+ 一组负样本（挖 1/2/3/4/6/8/10/12/15 行），
// 除此以外 ctx.ink / 阈值 / 判定函数完全相同 ⇒ 差异只来自「中间的框在不在」。
//
// 用法（生产 /opt/gk/server 下，需 .env 提供 OCR_PYTHON）：
//   node scripts/probe-synth-coverage.mjs --dir /tmp/gk-synth/ocr-input --out /tmp/gk-synth/run
//
// ⛔ 合成样本标 source=synth，必须与真实样本分开统计；不得拿它宣称召回率。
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

const DIR = arg('dir', '')
const DIST = arg('dist', './dist')
const OUT = arg('out', 'probe-synth-coverage')
const MAX_EDGE = 2000
const TIMEOUT = Number(process.env.OCR_TOOL_TIMEOUT_MS ?? 120_000)
// 挖除行数（按 medH 归一化的「连续文字行」数）
const CUT_ROWS = (arg('cut', '1,2,3,4,6,8,10,12,15')).split(',').map(Number).filter((n) => n > 0)

const sharp = require('sharp')
const { toolOcr } = require(path.resolve(DIST, 'ocr/ocr-tool.js'))
const { buildLayoutContext } = require(path.resolve(DIST, 'image/wrongq-layout.js'))
const {
  assessOcrCoverage,
  COVERAGE_THRESHOLDS_FAST,
  COVERAGE_THRESHOLDS_PRECISE,
} = require(path.resolve(DIST, 'image/ocr-coverage-check.js'))

function shrink(buf) {
  // 与 probe-ocr-coverage.mjs 同口径
  return sharp(buf).metadata().then((m) => {
    const ow = m.width ?? 0
    const oh = m.height ?? 0
    if (ow <= MAX_EDGE && oh <= MAX_EDGE) return Promise.resolve({ buf, s: 1 })
    const s = MAX_EDGE / Math.max(ow, oh)
    return sharp(buf)
      .resize({ width: Math.round(ow * s), height: Math.round(oh * s), fit: 'inside' })
      .png()
      .toBuffer()
      .then((b) => ({ buf: b, s }))
  })
}

function assess(ctx, regions) {
  const fast = assessOcrCoverage(ctx, regions, [], COVERAGE_THRESHOLDS_FAST)
  const precise = assessOcrCoverage(ctx, regions, [], COVERAGE_THRESHOLDS_PRECISE)
  return {
    checked: fast.checked,
    skipReason: fast.skipReason ?? '',
    uncovInk: fast.uncovInk,
    bandMax: fast.bandMax,
    bandInk: fast.bandInk,
    regionCount: fast.regionCount,
    chars: fast.chars,
    suspectFast: fast.suspect,
    suspectPrecise: precise.suspect,
    verdicts: fast.verdicts.join('|'),
  }
}

/**
 * 从 regions 中挖掉「正文中间连续 n 行」。
 * 选中段：按 y 排序后取中部 40%~60% 的那批框，尽量保证挖掉的是正文而非页眉页脚。
 */
function cutMiddle(regions, n) {
  const sorted = regions.slice().sort((a, b) => a.box[1] - b.box[1])
  if (sorted.length < 4) return regions
  const lo = Math.floor(sorted.length * 0.4)
  const hi = Math.ceil(sorted.length * 0.6)
  const candidates = sorted.slice(lo, hi)
  if (!candidates.length) return regions
  const start = Math.max(lo, Math.floor((lo + hi) / 2) - Math.floor(n / 2))
  const cut = sorted.slice(start, start + n)
  const cutSet = new Set(cut)
  return regions.filter((r) => !cutSet.has(r))
}

async function one(file) {
  const t0 = Date.now()
  const buf = fs.readFileSync(file)
  const ctx = await buildLayoutContext(buf)
  const { buf: ocrBuf, s } = await shrink(ctx.flatBuf)
  const r = await toolOcr(ocrBuf, { op: 'recognize', engine: 'legacy', mode: 'rapid', timeoutMs: TIMEOUT })
  if (!r.ok || !r.data) throw new Error(`OCR 失败：${r.reason ?? 'unknown'}`)
  const raw = Array.isArray(r.data.text_regions) ? r.data.text_regions : []
  const regions = raw
    .filter((t) => String(t.text ?? '').trim().length && Array.isArray(t.box) && t.box.length >= 4)
    .map((t) => ({ text: t.text, box: t.box.map((v) => Math.round(v / s)) }))

  const rows = []
  const base = assess(ctx, regions)
  rows.push({ file: path.basename(file), source: 'real', cutRows: 0, ...base, ms: Date.now() - t0 })
  for (const n of CUT_ROWS) {
    if (regions.length - n < 3) continue
    const a = assess(ctx, cutMiddle(regions, n))
    rows.push({ file: path.basename(file), source: 'synth', cutRows: n, ...a, ms: 0 })
  }
  return rows
}

const files = fs.readdirSync(DIR).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort()
const all = []
for (let i = 0; i < files.length; i++) {
  process.stdout.write(`[${i + 1}/${files.length}] ${files[i]} … `)
  try {
    const rows = await one(path.join(DIR, files[i]))
    all.push(...rows)
    const pos = rows[0]
    const neg = rows.filter((r) => r.source === 'synth' && r.cutRows >= 4)
    console.log(`正 uncov=${pos.uncovInk} suspect=${pos.suspectFast}｜挖≥4行 触发 ${neg.filter((r) => r.suspectFast).length}/${neg.length}　${pos.ms}ms`)
  } catch (e) {
    console.log(`跳过：${e.message.slice(0, 120)}`)
  }
}

function writeCsv(rows, file) {
  const cols = [
    'file', 'source', 'cutRows', 'checked', 'skipReason', 'uncovInk', 'bandMax', 'bandInk',
    'regionCount', 'chars', 'suspectFast', 'suspectPrecise', 'verdicts',
  ]
  const lines = [cols.join(',')]
  for (const r of rows) {
    lines.push(cols.map((c) => {
      const s = r[c] === undefined || r[c] === null ? '' : String(r[c])
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }).join(','))
  }
  fs.writeFileSync(file, lines.join('\n') + '\n')
}

const pos = all.filter((r) => r.source === 'real' && r.checked)
const neg = all.filter((r) => r.source === 'synth' && r.checked)
console.log(`\n正样本(real) ${pos.length}｜合成负样本(synth) ${neg.length}`)
for (const n of CUT_ROWS) {
  const g = neg.filter((r) => r.cutRows === n)
  if (!g.length) continue
  const f = g.filter((r) => r.suspectFast).length
  const p = g.filter((r) => r.suspectPrecise).length
  const med = (k) => {
    const v = g.map((r) => r[k]).sort((a, b) => a - b)
    return v[Math.floor(v.length / 2)]
  }
  console.log(`挖 ${String(n).padStart(2)} 行：fast 触发 ${f}/${g.length} (${(f / g.length * 100).toFixed(0)}%)｜precise ${p}/${g.length}｜中位 uncov=${med('uncovInk')} band=${med('bandMax')} bandInk=${med('bandInk')}`)
}
const fp = pos.filter((r) => r.suspectFast).length
console.log(`正样本 fast 误报 ${fp}/${pos.length} (${(fp / pos.length * 100).toFixed(0)}%)`)
writeCsv(all, `${OUT}.csv`)
fs.writeFileSync(`${OUT}.json`, JSON.stringify({ rows: all, cutRows: CUT_ROWS }, null, 2))
console.log(`写出 ${OUT}.csv / ${OUT}.json`)
