#!/usr/bin/env node
// ============================================================
// D-206 贴边缺口补检 —— 生产实测探针
//
// 目的：用**线上同一份编译产物**（`dist/ocr/ocr-edge-rescue.js` + 线上 `toolOcr`）
// 对题库真实图跑一遍，回答三个问题：
//   ① 判定是否会被误触发（正常页被补出垃圾）？
//   ② 真丢行的图能否补回，补回的行对不对？
//   ③ 每边多花多少时间？
//
// 用法（在 /opt/gk/server 下，需能读 /var/lib/gk/storage）：
//   node probe-edge-gap.mjs --keys keys.txt [--limit 30] [--sides top,bottom,left,right]
//   node probe-edge-gap.mjs --keys keys.txt --sides ''     # 基线：完全关闭补检
//
// keys.txt：每行一个 storage_key（`blobs/xx/…/display.webp`），由 SQL 导出。
// 只读，不写库、不写存储、不重启任何服务。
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

const KEYS = arg('keys', 'keys.txt')
const LIMIT = Number(arg('limit', '30'))
const SIDES = arg('sides', 'top,bottom')
const STORAGE = arg('storage', '/var/lib/gk/storage')
const OUT = arg('out', 'probe-edge-gap.json')
/**
 * `--audit`：**归因模式**。对每条边**无条件**裁「最靠边 3 行高」的条带再识别一次，
 * 看条带里有没有「主通道没收到、而判定也没触发」的完整行。
 *
 * 为什么需要它：判定触发才补检，只能证明「补到的那几行是真的」，
 * 证明不了「没触发的边没漏」。审计模式牺牲时间换一个反面证据 ——
 * 若候选为空，说明判据没有系统性漏判；若非空，说明阈值偏保守，必须调判据而不是加白边。
 */
const AUDIT = argv.includes('--audit')

const sharp = require('sharp')
const { toolOcr } = require('./dist/ocr/ocr-tool.js')
const { rescueEdgeGapsCore } = require('./dist/ocr/ocr-edge-rescue.js')

const MAX_EDGE = 2000
const TIMEOUT = Number(process.env.OCR_TOOL_TIMEOUT_MS ?? 120_000)

/** 与 ocr.service#shrinkForOcr 同口径：长边 >2000 等比缩图（fit:inside，不裁边） */
async function shrink(buf) {
  const meta = await sharp(buf).metadata()
  const ow = meta.width ?? 0
  const oh = meta.height ?? 0
  if (ow <= MAX_EDGE && oh <= MAX_EDGE) return { buf, ow, oh, scale: 1 }
  const scale = MAX_EDGE / Math.max(ow, oh)
  const out = await sharp(buf)
    .resize({ width: Math.round(ow * scale), height: Math.round(oh * scale), fit: 'inside' })
    .png()
    .toBuffer()
  return { buf: out, ow, oh, scale }
}

const runOcr = async (png) => {
  const r = await toolOcr(png, { op: 'recognize', engine: 'legacy', mode: 'rapid', timeoutMs: TIMEOUT })
  if (!r.ok || !r.data) throw new Error(`ocr fail: ${r.reason ?? 'unknown'}`)
  return (r.data.text_regions ?? []).map((t) => ({ text: t.text, box: t.box, score: t.score }))
}

const keys = fs
  .readFileSync(KEYS, 'utf8')
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean)
  .slice(0, LIMIT)

const median = (a) => {
  const s = [...a].sort((x, y) => x - y)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * 审计一条边：无条件裁「最靠边 3 行高」条带 OCR，报出**主通道没收到**的行。
 * top/bottom 判「y 上与主结果无重叠的完整行」；left/right 判「y 有重叠、但主结果文本不含它」。
 */
async function auditSide(buf, w, h, regions, side, medH) {
  const boxes = regions.map((r) => r.box)
  const depth = Math.ceil(3 * medH)
  const PAD = 16
  let area
  let ox = 0
  let oy = 0
  if (side === 'top') {
    const to = Math.min(Math.floor(Math.min(...boxes.map((b) => b[1]))), depth)
    if (to < 0.5 * medH) return { side, skip: 'no-strip' }
    area = { left: 0, top: 0, width: w, height: to }
    oy = 0
  } else if (side === 'bottom') {
    const from = Math.min(h, Math.max(Math.ceil(Math.max(...boxes.map((b) => b[3]))), h - depth))
    if (h - from < 0.5 * medH) return { side, skip: 'no-strip' }
    area = { left: 0, top: from, width: w, height: h - from }
    oy = from
  } else if (side === 'left') {
    const to = Math.min(Math.floor(Math.min(...boxes.map((b) => b[0]))), depth)
    if (to < 0.5 * medH) return { side, skip: 'no-strip' }
    area = { left: 0, top: 0, width: to, height: h }
    ox = 0
  } else {
    const from = Math.min(w, Math.max(Math.ceil(Math.max(...boxes.map((b) => b[2]))), w - depth))
    if (w - from < 0.5 * medH) return { side, skip: 'no-strip' }
    area = { left: from, top: 0, width: w - from, height: h }
    ox = from
  }

  const strip = await sharp(buf).extract(area).png().toBuffer()
  const padded = await sharp(strip)
    .extend({ top: PAD, bottom: PAD, left: PAD, right: PAD, background: { r: 255, g: 255, b: 255 } })
    .png()
    .toBuffer()
  let lines = []
  try {
    lines = await runOcr(padded)
  } catch (e) {
    return { side, error: e.message?.slice(0, 80) }
  }
  const mapped = lines.map((l) => ({
    text: l.text,
    box: [l.box[0] - PAD + ox, l.box[1] - PAD + oy, l.box[2] - PAD + ox, l.box[3] - PAD + oy],
  }))
  const missed = []
  for (const l of mapped) {
    const t = (l.text || '').trim()
    if (t.length < 2) continue
    const [x0, y0, x1, y1] = l.box
    const host = regions.find((b) => {
      const ov = Math.min(y1, b.box[3]) - Math.max(y0, b.box[1])
      return ov >= 0.5 * Math.min(y1 - y0, b.box[3] - b.box[1])
    })
    if (!host) {
      // 条带里一条完整行，主结果里没有任何行与它纵向重叠 ⇒ 整行被漏
      if (side === 'top' || side === 'bottom') missed.push({ y0: Math.round(y0), text: t.slice(0, 60) })
      continue
    }
    // 有宿主行：左侧看行首、右侧看行尾有没有被切
    const ht = (host.text || '').trim()
    if (!ht.includes(t)) missed.push({ y0: Math.round(y0), text: t.slice(0, 40), host: ht.slice(0, 40) })
  }
  return { side, strip: [area.top === 0 && area.left === 0 ? 0 : Math.max(area.top, area.left), Math.max(area.top + area.height, area.left + area.width)], lines: mapped.length, missed }
}

const sides = SIDES.split(',').map((s) => s.trim()).filter(Boolean)
const rows = []

for (const key of keys) {
  const file = path.join(STORAGE, key)
  const rec = { key, ok: false }
  try {
    if (!fs.existsSync(file)) {
      rec.error = 'file-missing'
      rows.push(rec)
      continue
    }
    const t0 = Date.now()
    const raw = fs.readFileSync(file)
    const sh = await shrink(raw)
    const tShrink = Date.now()
    const base = await runOcr(sh.buf)
    const tBase = Date.now()
    const baseSorted = [...base].sort((a, b) => a.box[1] - b.box[1])
    rec.size = `${sh.ow}x${sh.oh}` + (sh.scale === 1 ? '' : `→${Math.round(sh.ow * sh.scale)}x${Math.round(sh.oh * sh.scale)}`)
    rec.baseLines = base.length
    rec.baseFirstY = baseSorted.length ? Math.round(baseSorted[0].box[1]) : null
    rec.baseFirstText = baseSorted.length ? baseSorted[0].text.slice(0, 46) : ''
    rec.baseLastY = baseSorted.length ? Math.round(baseSorted[baseSorted.length - 1].box[3]) : null

    const res = await rescueEdgeGapsCore(
      sh.buf,
      base,
      async (png) => {
        try {
          return await runOcr(png)
        } catch (e) {
          return null
        }
      },
      { sides, log: () => {} },
    )
    const tRescue = Date.now()
    const afterSorted = [...res.regions].sort((a, b) => a.box[1] - b.box[1])
    rec.afterLines = res.regions.length
    rec.afterFirstY = afterSorted.length ? Math.round(afterSorted[0].box[1]) : null
    rec.afterFirstText = afterSorted.length ? afterSorted[0].text.slice(0, 46) : ''
    rec.decisions = res.decisions.map((d) => `${d.side}:${d.rescue ? 'Y' : '-'}:${d.addedCount}a/${d.patchedCount}p:${d.reason}`)
    rec.addedLines = res.added.map((a) => ({ y0: Math.round(a.box[1]), text: a.text.slice(0, 60) }))
    rec.patches = res.patches.map((p) => ({ before: p.before.slice(0, 40), after: p.after.slice(0, 40) }))

    if (AUDIT && base.length) {
      const meta2 = await sharp(sh.buf).metadata()
      const sw = meta2.width ?? 0
      const sh2 = meta2.height ?? 0
      const medH = median(base.map((b) => Math.max(1, b.box[3] - b.box[1])))
      rec.audit = []
      for (const side of ['top', 'bottom', 'left', 'right']) {
        rec.audit.push(await auditSide(sh.buf, sw, sh2, base, side, medH))
      }
      const missCount = rec.audit.reduce((s, a) => s + ((a.missed && a.missed.length) || 0), 0)
      rec.auditMissed = missCount
    }
    rec.ms = { shrink: tShrink - t0, base: tBase - tShrink, rescue: tRescue - tBase, total: tRescue - t0 }
    rec.ok = true
  } catch (e) {
    rec.error = e.message?.slice(0, 160) ?? String(e)
  }
  rows.push(rec)
  const tag = rec.error ? `ERR ${rec.error}` : `${rec.baseLines}→${rec.afterLines} 行, +${rec.addedLines?.length ?? 0} 行, ${rec.ms.rescue}ms`
  console.log(`${key.split('/').slice(-2).join('/')} ${rec.size ?? ''} ${tag}`)
}

const okRows = rows.filter((r) => r.ok)
const summary = {
  total: rows.length,
  ok: okRows.length,
  error: rows.length - okRows.length,
  triggered: okRows.filter((r) => (r.addedLines?.length ?? 0) > 0 || (r.patches?.length ?? 0) > 0).length,
  withAdded: okRows.filter((r) => (r.addedLines?.length ?? 0) > 0).length,
  withPatched: okRows.filter((r) => (r.patches?.length ?? 0) > 0).length,
  sides,
  ...(AUDIT
    ? {
        auditMode: true,
        auditMissedImages: okRows.filter((r) => (r.auditMissed ?? 0) > 0).length,
        auditMissedTotal: okRows.reduce((s, r) => s + (r.auditMissed ?? 0), 0),
      }
    : {}),
  rescueMs: {
    min: Math.min(...okRows.map((r) => r.ms.rescue)),
    median: okRows.length
      ? [...okRows.map((r) => r.ms.rescue)].sort((a, b) => a - b)[okRows.length >> 1]
      : 0,
    max: Math.max(...okRows.map((r) => r.ms.rescue)),
  },
}

fs.writeFileSync(OUT, JSON.stringify({ summary, rows }, null, 2))
console.log('\n=== 汇总 ===')
console.log(JSON.stringify(summary, null, 2))
console.log(`明细已写 ${OUT}`)
