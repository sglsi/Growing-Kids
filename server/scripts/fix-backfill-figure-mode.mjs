/**
 * 一次性修正（D-155 补跑）：把补跑写入的 figure_mode='inline' 改回 'whole'。
 *
 * 原因：存量题题干没有 [图N] 锚点，显式 inline 档会让出卷丢图
 * （withStem=true 但无标记 ⇒ 只有纯文字；withWhole=false ⇒ 整题图也不进卷）。
 * 改 whole 后：整题图照常出卷（零回归），切出的 inline 图保留作数据预留。
 *
 * 安全：只改 figure_mode 一个字段；只处理 figure_mode==='inline' 且 question_inline_figures
 * 非空且 question 里没有 [图N] 的题（有锚点的真 inline 题不动）。--user-id 隔离，默认 DRY-RUN。
 */
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const { loadEnv, getSupabaseClient } = require(path.join(ROOT, 'dist/storage/database/supabase-client.js'))

function getArg(name) {
  const a = process.argv.slice(2)
  const i = a.indexOf(`--${name}`)
  return i >= 0 && a[i + 1] ? a[i + 1] : null
}

async function main() {
  loadEnv()
  const userId = getArg('user-id')
  const apply = process.argv.includes('--apply')
  if (!userId) { console.error('必须 --user-id'); process.exit(1) }
  const client = getSupabaseClient()
  const { data: rows, error } = await client
    .from('timeline_items')
    .select('id, content')
    .eq('user_id', userId)
    .eq('kind', 'question')
    .is('deleted_at', null) // 只修用户能看到的条目；回收站不动
  if (error) { console.error(error.message); process.exit(1) }

  const targets = (rows || []).filter((r) => {
    const c = r.content || {}
    const q = typeof c.question === 'string' ? c.question : ''
    return c.figure_mode === 'inline'
      && Array.isArray(c.question_inline_figures) && c.question_inline_figures.length > 0
      && !/\[图\d+\]/.test(q)   // 无锚点 ⇒ 真是补跑写入的，改 whole 安全
  })
  console.log(`[fix-mode] ${apply ? '【写入】' : '【DRY-RUN】'} 待修正 ${targets.length} 题：${targets.map((r) => r.id.slice(0, 8)).join(',')}`)

  let done = 0
  for (const r of targets) {
    const c = r.content || {}
    if (apply) {
      const patch = { ...c, figure_mode: 'whole' }
      const { data: upd, error: e } = await client
        .from('timeline_items')
        .update({ content: patch, updated_at: new Date().toISOString() })
        .eq('id', r.id)
        .eq('user_id', userId)
        .select('id')
      if (e || !(upd || []).length) { console.warn(`[fail] ${r.id.slice(0,8)} ${e?.message || '0行'}`); continue }
    }
    done += 1
    console.log(`[fixed] ${r.id.slice(0, 8)} inline → whole（保留 ${c.question_inline_figures.length} 张预留图）`)
  }
  console.log(`[fix-mode] 完成 ${done}/${targets.length}`)
}
main().catch((e) => { console.error(e); process.exit(1) })
