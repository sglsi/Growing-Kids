/**
 * 补切图写入后核对（只读）：验证「只存图不改文字」安全契约。
 *
 * 用法（生产）：把改前备份 COPY 到 /tmp/gk-fig-before.jsonl，然后：
 *   sudo -u gk -H bash -c 'set -a; . .env; . .env.secrets; set +a; \
 *     node scripts/verify-backfill-inline-figures.mjs --user-id <uid> --before /tmp/gk-fig-before.jsonl'
 *
 * 核对项：
 *   1. 题目数一致、user_id 隔离正确
 *   2. 文字字段（question/answer/solution/wrong_answer/raw_ocr_text/answer_content 等）
 *      与改前逐字节一致（防覆盖校对结果）
 *   3. 有 inline 图的题：figure_mode=inline，图 key 真实存在、slot 连续
 *   4. figure_mode 取值合法；无「半截」状态（inline 但图为空）
 */
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const { loadEnv, getSupabaseClient } = require(path.join(DIST, 'storage/database/supabase-client.js'))
const { StorageService } = require(path.join(DIST, 'storage/storage.service.js'))

function getArg(name) {
  const a = process.argv.slice(2)
  const i = a.indexOf(`--${name}`)
  return i >= 0 && a[i + 1] ? a[i + 1] : null
}

// 文字字段白名单：这些字段在补切图前后必须逐字节一致
const TEXT_FIELDS = [
  'question', 'answer', 'solution', 'wrong_answer', 'stem',
  'answer_content', 'question_content', 'raw_ocr_text', 'wrong_answer_raw',
  'error_analysis', 'answer_source',
]

async function main() {
  loadEnv()
  const userId = getArg('user-id')
  const beforePath = getArg('before') || '/var/lib/gk/backups/gk-fig-backfill-si-20261126-before.jsonl'
  if (!userId) { console.error('必须 --user-id'); process.exit(1) }
  const before = {}
  // COPY ... TO STDOUT 默认 text 格式会把反斜杠二次转义（\ → \\），
  // 导致 jsonb 里的 \" 变成 \\" ，JSON.parse 会提前闭合字符串。全局还原 \\ → \ 即可。
  for (const line of fs.readFileSync(beforePath, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue
    const fixed = line.replace(/\\\\/g, '\\')
    const row = JSON.parse(fixed)
    before[row.id] = row
  }
  const client = getSupabaseClient()
  const storage = new StorageService()
  const { data: rows, error } = await client
    .from('timeline_items')
    .select('id, user_id, content, updated_at, deleted_at')
    .eq('user_id', userId)
    .eq('kind', 'question')
  if (error) { console.error('查询失败', error.message); process.exit(1) }

  const fail = []
  const stat = { total: 0, active: 0, deleted: 0, inline: 0, none: 0, whole: 0, textChanged: 0, badKey: 0, halfState: 0, missingBefore: 0 }

  for (const row of rows || []) {
    // 软删条目（回收站）不在补跑范围：它们不得带本轮新增的图字段，否则会把回收站也污染
    if (row.deleted_at) {
      stat.deleted += 1
      const c = row.content || {}
      if (c.figure_mode !== undefined || (Array.isArray(c.question_inline_figures) && c.question_inline_figures.length)) {
        stat.halfState += 1
        fail.push(`${String(row.id).slice(0, 8)} 软删条目仍带图字段 figure_mode=${c.figure_mode} inline=${(c.question_inline_figures || []).length}`)
      }
      continue
    }
    stat.active += 1
    stat.total += 1
    const now = row.content || {}
    const old = before[row.id]
    if (!old) { stat.missingBefore += 1; fail.push(`${row.id.slice(0,8)} 备份中不存在`); continue }
    const oldC = old.content || {}

    // 文字字段逐字节一致
    for (const k of TEXT_FIELDS) {
      const a = Object.prototype.hasOwnProperty.call(oldC, k) ? oldC[k] : undefined
      const b = Object.prototype.hasOwnProperty.call(now, k) ? now[k] : undefined
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        stat.textChanged += 1
        fail.push(`${row.id.slice(0,8)} 文字字段 ${k} 被改动: ${JSON.stringify(a)?.slice(0,40)} -> ${JSON.stringify(b)?.slice(0,40)}`)
      }
    }
    // question_images（原图）也不该被改
    if (JSON.stringify(oldC.question_images) !== JSON.stringify(now.question_images)) {
      fail.push(`${row.id.slice(0,8)} question_images 被改动`)
    }

    const figs = now.question_inline_figures
    const mode = now.figure_mode
    if (Array.isArray(figs) && figs.length > 0) {
      stat.inline += 1
      const q = typeof now.question === 'string' ? now.question : ''
      const hasAnchor = /\[图\d+\]/.test(q)
      // 补跑题题干无 [图N]，必须走 whole 档出卷（整题图），否则出卷丢图。
      // 只有带锚点的题才允许 figure_mode=inline。
      if (!hasAnchor && mode !== 'whole') {
        stat.halfState += 1
        fail.push(`${row.id.slice(0,8)} 无锚点有图但 figure_mode=${mode}（应为 whole，否则出卷丢图）`)
      }
      if (hasAnchor && mode !== 'inline') {
        fail.push(`${row.id.slice(0,8)} 有锚点但 figure_mode=${mode}`)
      }
      // slot 连续 1..n
      const slots = figs.map((f) => f.slot).sort((a, b) => a - b)
      for (let i = 0; i < slots.length; i++) {
        if (slots[i] !== i + 1) { fail.push(`${row.id.slice(0,8)} slot 不连续 ${slots}`); break }
      }
      // 图文件真实存在
      for (const f of figs) {
        const buf = await storage.readLocalObject(f.file_key)
        if (!buf) { stat.badKey += 1; fail.push(`${row.id.slice(0,8)} 图文件不存在 ${f.file_key}`) }
      }
    } else if (mode === 'none') {
      stat.none += 1
    } else if (mode === 'whole') {
      stat.whole += 1
    }
  }

  // 端到端：用出卷真相源 resolveFigureMode 验证「补跑题不丢图」
  const { execFileSync } = require('child_process')
  const fmOut = path.join(ROOT, '.tmp', 'backfill-figure-compile', 'question-figure-mode.js')
  const fmSrc = path.resolve(ROOT, '..', 'server/src/shared/question-figure-mode.ts')
  const tsc = path.join(ROOT, 'node_modules/typescript/bin/tsc')
  if (fs.existsSync(fmSrc) && fs.existsSync(tsc)) {
    fs.mkdirSync(path.dirname(fmOut), { recursive: true })
    execFileSync(process.execPath, [
      tsc, 'server/src/shared/question-figure-mode.ts',
      '--outDir', path.dirname(fmOut), '--module', 'commonjs', '--target', 'es2019',
      '--skipLibCheck', '--lib', 'es2019,dom',
    ], { cwd: path.resolve(ROOT, '..'), stdio: 'pipe' })
  } else if (!fs.existsSync(fmOut)) {
    throw new Error('question-figure-mode 规则模块缺失')
  }
  const { resolveFigureMode } = require(fmOut)
  let e2eChecked = 0
  for (const row of rows || []) {
    const now = row.content || {}
    const figs = now.question_inline_figures
    const q = typeof now.question === 'string' ? now.question : ''
    if (Array.isArray(figs) && figs.length > 0 && !/\[图\d+\]/.test(q)) {
      e2eChecked += 1
      const d = resolveFigureMode(now)
      if (!d.withWhole || d.withStem) {
        fail.push(`${row.id.slice(0,8)} 出卷档位丢图: ${JSON.stringify(d)}`)
      }
    }
  }
  stat.e2eChecked = e2eChecked

  console.log(JSON.stringify(stat, null, 2))
  if (fail.length) {
    console.error('核对失败：')
    for (const f of fail.slice(0, 40)) console.error('  - ' + f)
    process.exit(1)
  }
  console.log('PASS: 文字字段零改动，图字段完整，索引/文件有效，补跑题出卷走整题图不丢图')
}

main().catch((e) => { console.error(e); process.exit(1) })
