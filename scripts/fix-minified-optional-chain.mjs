#!/usr/bin/env node
// ============================================================
// 压缩产物「三元 + 小数」歧义修复（2026-12-14 / D-256）
// ═══════════════════════════════════════════════════════════
// 病灶：`opacity: cond ? 0.6 : 1` 被压缩器（esbuild 与 terser **都会**）
//   输出成 `cond?.6:1`。V8 能用（`?.` 后接 `.6` 时按三元解析），
//   但微信开发者工具内置解析器把它当**可选链** → `compilejs` 抛
//   `Error: dist/pages/recognize/index.js: undefined` ⇒ 上传失败（code 10）。
//   ⛔ 换 jsMinimizer='terser' 无效（已实测 terser 同样输出 `o?.6:1`）。
//
// 修法：只在**代码态**把 `?.` + 数字 改成 `? .` + 数字（插一个空格）。
//   语义零变化（仍是三元 + 数字字面量），产物字节仅 +1/处。
//   字符串 / 模板串 / 注释 / 正则里的内容一律不动。
//
// 用法：
//   node scripts/fix-minified-optional-chain.mjs           修 dist 并报告
//   node scripts/fix-minified-optional-chain.mjs --check    只检查（有残留则 exit 1）
//   node scripts/fix-minified-optional-chain.mjs --dir <p>  指定目录（默认 dist）
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const CHECK_ONLY = argv.includes('--check')
const dirIdx = argv.indexOf('--dir')
const DIR = dirIdx >= 0 && argv[dirIdx + 1] ? path.resolve(argv[dirIdx + 1]) : path.join(ROOT, 'dist')

const isDigit = (c) => c >= '0' && c <= '9'

// 逐字符扫描：只在代码态替换 `?` + `.` + 数字 → `? ` + `.` + 数字
function fixSource(code) {
  let out = ''
  let hits = 0
  let i = 0
  const n = code.length
  // 状态：0=代码 1=单引号 2=双引号 3=模板串 4=行注释 5=块注释 6=正则
  let st = 0
  while (i < n) {
    const c = code[i]
    const prev = i > 0 ? code[i - 1] : ''
    if (st === 0) {
      if (c === "'") { st = 1; out += c; i++; continue }
      if (c === '"') { st = 2; out += c; i++; continue }
      if (c === '`') { st = 3; out += c; i++; continue }
      if (c === '/' && code[i + 1] === '/') { st = 4; out += '//'; i += 2; continue }
      if (c === '/' && code[i + 1] === '*') { st = 5; out += '/*'; i += 2; continue }
      // 正则起点：`/` 出现在运算符/括号/逗号/return 等之后（粗判，够用）
      if (c === '/' && /[=(,:;[!&|?{};\n]|^$/.test(prev)) { st = 6; out += c; i++; continue }
      // ★ 目标形态：? . 数字
      if (c === '?' && code[i + 1] === '.' && isDigit(code[i + 2] || '')) {
        out += '? '
        hits++
        i++
        continue
      }
      out += c
      i++
      continue
    }
    if (st === 1 || st === 2) {
      const quote = st === 1 ? "'" : '"'
      if (c === '\\') { out += c + (code[i + 1] || ''); i += 2; continue }
      if (c === quote) st = 0
      out += c
      i++
      continue
    }
    if (st === 3) {
      if (c === '\\') { out += c + (code[i + 1] || ''); i += 2; continue }
      if (c === '`') st = 0
      out += c
      i++
      continue
    }
    if (st === 4) {
      if (c === '\n') st = 0
      out += c
      i++
      continue
    }
    if (st === 5) {
      if (c === '*' && code[i + 1] === '/') { out += '*/'; i += 2; st = 0; continue }
      out += c
      i++
      continue
    }
    // 正则
    if (c === '\\') { out += c + (code[i + 1] || ''); i += 2; continue }
    if (c === '[') { // 字符类内 `/` 不结束
      out += c
      i++
      while (i < n && code[i] !== ']') {
        if (code[i] === '\\') { out += code[i] + (code[i + 1] || ''); i += 2; continue }
        out += code[i]
        i++
      }
      if (i < n) { out += code[i]; i++ }
      continue
    }
    if (c === '/') { st = 0 }
    out += c
    i++
    continue
  }
  return { out, hits }
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.js')) out.push(p)
  }
  return out
}

if (!fs.existsSync(DIR)) {
  console.error(`✗ 目录不存在：${DIR}（先构建）`)
  process.exit(2)
}

const files = walk(DIR)
let totalHits = 0
const changed = []
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  const { out, hits } = fixSource(src)
  if (hits > 0) {
    totalHits += hits
    changed.push({ file: path.relative(DIR, f), hits })
    if (!CHECK_ONLY) fs.writeFileSync(f, out)
  }
}

if (CHECK_ONLY) {
  if (totalHits > 0) {
    console.error(`✗ 发现 ${totalHits} 处「三元+小数」歧义（?.数字），IDE 上传会报 compilejs undefined：`)
    for (const c of changed) console.error(`  ${c.hits}×  ${c.file}`)
    console.error('  修法：node scripts/fix-minified-optional-chain.mjs')
    process.exit(1)
  }
  console.log('✅ 无「三元+小数」歧义（?.数字）')
  process.exit(0)
}

if (totalHits === 0) {
  console.log('✅ 无「三元+小数」歧义，未改动任何文件')
  process.exit(0)
}
console.log(`✅ 已修复 ${totalHits} 处「三元+小数」歧义：`)
for (const c of changed) console.log(`  ${c.hits}×  ${c.file}`)
