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
//   node scripts/ui-check.mjs --update-budget     刷新内联字号下限预算（V4，仅上提后可跑）
//
// 退出码：0 通过｜1 有违规｜2 环境异常（基线缺失且非 --update-baseline）
//
// 刻意不并入 method:check（思傅要独立脚本）；不改任何源码。
//
// P-063 P2（2026-11-28）新增三条「视觉精修」护栏：
//   V4 内联字号下限：style={{ fontSize: 9 }} 这类绕过 V1 的写法，<12px 存量入预算，
//      只报「计数增加 / 新增文件」——践行 SRS-02 §9.2「8~11px 属既有例外，新增不得再降」。
//   V5 业务层任意值圆角：rounded-[10px] 之类绕过圆角令牌，业务层必须 0
//      （src/components/ui/ 是组件库，允许 calc(var(--radius)…) 派生的任意值）。
//   V6 业务层动效克制：禁 duration-300/500/700/1000、transition-all、animate-bounce/ping；
//      状态类 animate-pulse（骨架）与 animate-caret-blink（光标）不在此列。
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')
const BASELINE = path.join(ROOT, 'scripts', 'ui-baseline.json')
const BUDGET = path.join(ROOT, 'scripts', 'ui-budget.json')
const argv = process.argv.slice(2)
const UPDATE_BASELINE = argv.includes('--update-baseline')
const UPDATE_BUDGET = argv.includes('--update-budget')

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

// ── V4 内联字号下限 <12px：只准减少，不准新增（P-063 P2） ──────
// V1 只拦 text-[9px] 类名；`style={{ fontSize: 9 }}` 一直绕过门禁。
// SRS-02 §9.2：正文与可点元素 ≥12px，8~11px 仅限装饰性徽标且「新增不得再降」。
const RE_INLINE_FONT = /fontSize:\s*(?:'(\d+)px'|(\d+))/g
const inlineCurrent = {}
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8')
  let n = 0
  for (const mm of s.matchAll(RE_INLINE_FONT)) {
    const v = Number(mm[1] ?? mm[2])
    if (Number.isFinite(v) && v < 12) n += 1
  }
  if (n) inlineCurrent[rel(f)] = n
}
const inlineTotal = Object.values(inlineCurrent).reduce((a, b) => a + b, 0)

if (UPDATE_BUDGET) {
  fs.mkdirSync(path.dirname(BUDGET), { recursive: true })
  fs.writeFileSync(BUDGET, JSON.stringify({ inlineFontPx: inlineCurrent }, null, 2) + '\n')
  console.log(`[ui:check] 内联字号预算已刷新：${Object.keys(inlineCurrent).length} 个文件 / ${inlineTotal} 处 <12px`)
  process.exit(0)
}

if (!fs.existsSync(BUDGET)) {
  console.error('[ui:check] 缺少内联字号预算 scripts/ui-budget.json。先跑 `node scripts/ui-check.mjs --update-budget` 生成预算。')
  process.exit(2)
}
const budget = JSON.parse(fs.readFileSync(BUDGET, 'utf8'))
const inlineBase = budget.inlineFontPx || {}
let v4 = 0
for (const [f, n] of Object.entries(inlineCurrent)) {
  const prev = inlineBase[f] || 0
  if (n > prev) { violation('V4 内联字号下限', f, `${prev} → ${n}（新增 ${n - prev} 处 <12px；规范下限 12px，正文/可点元素请用 text-sm）`); v4 += n - prev }
}
if (!v4) pass('V4 内联字号下限', `无新增（存量 ${inlineTotal} 处属 8~11px 装饰徽标既有例外）`)

// ── V5/V6：只约束业务层，src/components/ui/ 是组件库，允许其令牌派生写法 ──
const business = files.filter((f) => !rel(f).includes('/components/ui/'))

// ── V5 业务层任意值圆角：圆角必须走 rounded-2xl(卡片)/xl(控件块)/lg(芯片)/full(徽标) ──
const RE_ARB_RADIUS = /rounded-\[[^\]]*\]/g
let v5 = 0
for (const f of business) {
  const n = count(fs.readFileSync(f, 'utf8'), RE_ARB_RADIUS)
  if (n) { violation('V5 任意值圆角', rel(f), `${n} 处 rounded-[…]，请改用令牌档位`); v5 += n }
}
if (!v5) pass('V5 任意值圆角', '业务层 0 处（组件库派生值不计）')

// ── V6 业务层动效克制：只允许状态变化，禁止长过渡与装饰性弹跳 ──
// 允许：animate-pulse（骨架）、animate-caret-blink（光标）、transition-colors/opacity/transform。
const RE_HEAVY_MOTION = /duration-(?:300|500|700|1000)\b|transition-all|animate-bounce|animate-ping/g
let v6 = 0
for (const f of business) {
  const n = count(fs.readFileSync(f, 'utf8'), RE_HEAVY_MOTION)
  if (n) { violation('V6 长动效/全属性过渡', rel(f), `${n} 处（改用 transition-colors 等具体属性 + duration-200 以内）`); v6 += n }
}
if (!v6) pass('V6 长动效/全属性过渡', '业务层 0 处（骨架 pulse 与光标 blink 不在此列）')

// ── V7 编辑器浅底白图标：bg-muted 圆底上的未激活图标不得再写白色（D-177） ──
// P-068 把圆底从「深色半透明白」换成 bg-muted(#F1EDE4) 后漏改图标色，
// 白图标在浅米底上对比度约 1.2:1，几乎看不见。墨底舞台上的白裁剪框是合法例外，
// 不写三元 BRAND_FOREGROUND:'#ffffff'，故不在此列。
const EDITOR = path.join(SRC, 'components', 'image-editor.tsx')
let v7 = 0
if (fs.existsSync(EDITOR)) {
  const n = count(fs.readFileSync(EDITOR, 'utf8'), /color=\{[^}]*BRAND_FOREGROUND\s*:\s*'#ffffff'\}/g)
  if (n) { violation('V7 编辑器浅底白图标', rel(EDITOR), `${n} 处未激活态白图标落在 bg-muted 上，改用 INK`); v7 += n }
}
if (!v7) pass('V7 编辑器浅底白图标', '0 处（墨底裁剪框白线属合法例外）')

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
