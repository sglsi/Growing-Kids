#!/usr/bin/env node
// ============================================================
// UI 呈现层门禁（D-115 / P-038，思傅 2026-11-20 拍板「独立脚本」）
// ═══════════════════════════════════════════════════════════
// 《视觉美学设计方案 v2.1》把字阶/配色定得很细，但没有护栏——
// 新功能把已修好的问题又带回来（text-xs 复活、任意值字号、硬编码红）。
// 本脚本把能机检的部分做成**独立门禁**，违规即红，回归即挡。
//
// 用法：
//   node scripts/ui-check.mjs               只读校验（可反复跑）
//   node scripts/ui-check.mjs --update-baseline   刷新 text-xs 基线（上提正文后跑一次）
//
// 退出码：0 通过｜1 有违规｜2 环境异常（基线缺失且非 --update-baseline）
//
// 刻意不并入 method:check（思傅要独立脚本）；不改任何源码。
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')
const BASELINE = path.join(ROOT, 'scripts', 'ui-baseline.json')
const argv = process.argv.slice(2)
const UPDATE_BASELINE = argv.includes('--update-baseline')

// ── 工具 ────────────────────────────────────────────────────
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    // 只扫 .tsx（JSX 使用面）：.ts 里是设计令牌定义（types 映射表）/常量注释，
    // 它们本就该出现 red 类与历史色值，不是违规使用。
    else if (/\.tsx$/.test(e.name)) out.push(p)
  }
  return out
}
const rel = (p) => path.relative(ROOT, p).replaceAll('\\', '/')
const count = (s, re) => (s.match(re) || []).length

const files = walk(SRC)
const results = []
const violation = (rule, file, detail) => results.push({ level: 'error', rule, file, detail })
const pass = (rule, detail) => results.push({ level: 'ok', rule, detail })

// ── V1 任意值字号：text-[Npx]（排除 text-[color:...] 颜色值） ──
const RE_FONT_ARBITRARY = /text-\[\d+px\]/g
let v1 = 0
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8')
  const n = count(s, RE_FONT_ARBITRARY)
  if (n) { violation('V1 任意值字号', rel(f), `${n} 处 text-[Npx]`); v1 += n }
}
if (!v1) pass('V1 任意值字号', '全仓 0 处')

// ── V2 硬编码红：#ef4444/#BE3E2D/bg-red-/text-red-/border-red- ──
const RE_HARD_RED = /#ef4444|#BE3E2D|bg-red-|text-red-|border-red-/g
let v2 = 0
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8')
  const n = count(s, RE_HARD_RED)
  if (n) { violation('V2 硬编码红', rel(f), `${n} 处裸红值/类`); v2 += n }
}
if (!v2) pass('V2 硬编码红', '全仓 0 处')

// ── V3 text-xs 回归：基线快照（只报计数「增加」，不卡历史存量） ──
// 每文件 text-xs 计数；上提正文后计数下降属改进，刷新基线即可。
// 例外：**新增控件**（D4 小按钮）且与同一行既有按钮同字号时，可只把该文件那一项
// 手工 +N（不要整表 --update-baseline，否则其它文件的下降会被一起抹平、护栏变松）。
// 这类加法必须在 decision-log 记 D 号说明是控件而非正文，例：D-158 详情页「转到题目/解答」。
const RE_TINY = /text-xs/g
const current = {}
for (const f of files) {
  const n = count(fs.readFileSync(f, 'utf8'), RE_TINY)
  if (n) current[rel(f)] = n
}

if (UPDATE_BASELINE) {
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true })
  fs.writeFileSync(BASELINE, JSON.stringify(current, null, 2) + '\n')
  console.log(`[ui:check] 基线已刷新：${Object.keys(current).length} 个文件 / ${Object.values(current).reduce((a, b) => a + b, 0)} 处 text-xs`)
  process.exit(0)
}

if (!fs.existsSync(BASELINE)) {
  console.error('[ui:check] 缺少基线 scripts/ui-baseline.json。先跑 `node scripts/ui-check.mjs --update-baseline` 生成基线。')
  process.exit(2)
}
const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
let v3 = 0
for (const [f, n] of Object.entries(current)) {
  const prev = baseline[f] || 0
  if (n > prev) { violation('V3 text-xs 回归', f, `${prev} → ${n}（新增 ${n - prev}，正文应使用 text-sm）`); v3 += n - prev }
}
// 新增文件里出现 text-xs 也算回归（基线没有该文件）
for (const f of Object.keys(current)) {
  if (!(f in baseline) && current[f] > 0) {
    violation('V3 text-xs 新增文件', f, `基线无此文件，含 ${current[f]} 处 text-xs`)
    v3 += current[f]
  }
}
if (!v3) pass('V3 text-xs 回归', `无文件计数增加（当前共 ${Object.values(current).reduce((a, b) => a + b, 0)} 处，均属 D4 控件/D5 角标）`)

// ── R5 危险色令牌检查：内联 style 里的 red 十六进制（V2 已覆盖常见值） ──
// 与 V2 合并报数，不重复计违规。

// ── 输出 ────────────────────────────────────────────────────
const errors = results.filter((r) => r.level === 'error')
console.log('UI 门禁（字阶/配色）：')
for (const r of results) {
  if (r.level === 'error') console.log(`  ✗ [${r.rule}] ${r.file} — ${r.detail}`)
  else console.log(`  ✓ [${r.rule}] ${r.detail}`)
}
console.log(`—— 违规 ${errors.length} 项 / 扫描 ${files.length} 文件`)
if (errors.length) {
  console.error('UI 门禁未通过：请按上面提示修复后重跑。')
  process.exit(1)
}
console.log('UI 门禁通过。')
