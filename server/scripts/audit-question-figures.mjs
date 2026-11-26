/**
 * 题目图形体检（只读，不改任何数据）
 *
 * 为什么要有它（思傅 2026-11-26）：
 *   「还有好几题的题目中的图片未裁剪出来，请再检查原因并修复。」
 *   零散地一题题点开看既慢又漏，必须先有一张「全库哪里有问题」的清单，
 *   再针对性地重切 —— 否则修完这一道，下一道还是坏的。
 *
 * 查六类问题（每条都能对应一次真实事故）：
 *   P1 mode=none 但有整题图      → 出卷只出文字、整题图也不出 ⇒ **图凭空消失**
 *   P2 题干有 [图N] 却缺该 slot   → 正文留着一个「[图N]」死标记，图不显示
 *   P3 inline 图读不到文件        → 裂图（blob 登记在、文件被 GC 删或没落盘）
 *   P4 题干说「如图」但 mode≠whole 且无 inline 图 → 该裁没裁（漏检）
 *   P5 inline 图 slot 不连续      → 中间缺一张（只裁出部分）
 *   P6 同题多整题图 + mode=none   → 被切成多块的分块题，图在另一块里，出卷看不到
 *
 * 用法（生产 /opt/gk/server）：
 *   sudo -u gk -H bash -c 'set -a; . .env; . .env.secrets; set +a; \
 *     cd /opt/gk/server && node scripts/audit-question-figures.mjs'
 *   加 --user-id <uid> 只看某用户；加 --json 输出机器可读结果。
 *
 * 🔴 只读：不 update、不 delete、不 acquire。排障先看清单再决定动什么。
 */
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const { loadEnv, getSupabaseClient } = require(path.join(DIST, 'storage/database/supabase-client.js'))
const { StorageService } = require(path.join(DIST, 'storage/storage.service.js'))

const ARGV = process.argv.slice(2)
const getArg = (n) => {
  const i = ARGV.indexOf(`--${n}`)
  return i >= 0 && ARGV[i + 1] ? ARGV[i + 1] : null
}
const USER_ID = getArg('user-id')
const JSON_OUT = ARGV.includes('--json')

const FIGURE_HINT = /如图|图中|上图|下图|见图|图所示|示意/
const INLINE_MARKER = /\[图(\d+)\]/g

/** 只读一次文件（同一 key 多题共用时复用结论） */
function makeReader(storage) {
  const cache = new Map()
  return async (key) => {
    if (!key) return false
    if (cache.has(key)) return cache.get(key)
    let ok = false
    try {
      const buf = await storage.readLocalObject(key)
      ok = !!buf && buf.length > 0
    } catch {
      ok = false
    }
    cache.set(key, ok)
    return ok
  }
}

async function fetchAll(client) {
  const rows = []
  const PAGE = 500
  for (let from = 0; ; from += PAGE) {
    let q = client
      .from('timeline_items')
      .select('id, user_id, title, content, created_at')
      .is('deleted_at', null)
      .eq('kind', 'question')
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1)
    if (USER_ID) q = q.eq('user_id', USER_ID)
    const { data, error } = await q
    if (error) throw new Error(`查询失败：${error.message}`)
    rows.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return rows
}

async function main() {
  loadEnv()
  const client = getSupabaseClient()
  const storage = new StorageService()
  const fileOk = makeReader(storage)

  const rows = await fetchAll(client)
  const issues = { P1: [], P2: [], P3: [], P4: [], P5: [], P6: [] }
  const seenFiles = new Set()

  for (const r of rows) {
    const c = r.content || {}
    const question = String(c.question || '')
    const mode = c.figure_mode
    const wholeKeys = (Array.isArray(c.question_images) ? c.question_images : []).filter(
      (k) => typeof k === 'string' && k,
    )
    const inline = (Array.isArray(c.question_inline_figures) ? c.question_inline_figures : []).filter(
      (f) => f && typeof f === 'object',
    )
    const brief = { id: r.id, title: r.title, mode: mode ?? null, whole: wholeKeys.length, inline: inline.length }

    // P1：none 档 + 「题里确实有图」的证据 ⇒ 出卷只出文字，整题图也不出，**真丢图**。
    //     证据有两种：题干自己说「如图」；或整题图 ≥2 张（题被拆成文字块+图块，P6）。
    //     ⚠️ 只有 1 张整题图、题干也不提图的 none 是**纯文字题的正常档位**
    //     （2026-11-26 抽查：数学 11-18 第2/7题就是纯文字，出文字比出截图更好），
    //     不计入问题，否则每次复查都要人工翻一遍假警报。
    const looksLikeImageQuestion = FIGURE_HINT.test(question) || wholeKeys.length >= 2
    if (mode === 'none' && wholeKeys.length > 0 && looksLikeImageQuestion) issues.P1.push(brief)
    // P6：多整题图（分块题）且 none
    if (mode === 'none' && wholeKeys.length >= 2) issues.P6.push(brief)

    // P2：题干 [图N] 与 inline slot 对不上
    const slotsInText = new Set()
    for (const m of question.matchAll(INLINE_MARKER)) slotsInText.add(Number(m[1]))
    const slotsInFigs = new Set(inline.map((f) => Number(f.slot)))
    const missing = [...slotsInText].filter((s) => !slotsInFigs.has(s))
    if (missing.length) issues.P2.push({ ...brief, missingSlots: missing })

    // P5：slot 不连续（1..n 有洞）
    if (inline.length) {
      const sorted = [...slotsInFigs].sort((a, b) => a - b)
      const gaps = []
      for (let i = 0; i < sorted.length; i += 1) if (sorted[i] !== i + 1) gaps.push(i + 1)
      if (gaps.length) issues.P5.push({ ...brief, slots: sorted })
    }

    // P3：inline 图读不到文件（每 key 只查一次）
    if (inline.length) {
      const dead = []
      for (const f of inline) {
        const key = f.file_key
        if (!key || seenFiles.has(key)) continue
        seenFiles.add(key)
        const ok = await fileOk(key)
        if (!ok) dead.push(key.slice(-24))
      }
      if (dead.length) issues.P3.push({ ...brief, deadKeys: dead })
    }

    // P4：题干说「如图」但既没裁出图、也没走整题图档
    if (FIGURE_HINT.test(question) && inline.length === 0 && mode !== 'whole' && mode !== 'page') {
      issues.P4.push(brief)
    }
  }

  const summary = {
    total: rows.length,
    P1_none_but_has_whole: issues.P1.length,
    P2_marker_without_figure: issues.P2.length,
    P3_inline_file_missing: issues.P3.length,
    P4_hint_but_no_figure: issues.P4.length,
    P5_slot_gap: issues.P5.length,
    P6_split_block_none: issues.P6.length,
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({ summary, issues }, null, 2))
    return
  }

  console.log(`[audit] 扫描题目 ${rows.length} 条（${USER_ID ? `user=${USER_ID.slice(0, 8)}` : '全库'}）`)
  console.log(
    `[audit] P1 none 但有整题图=${summary.P1_none_but_has_whole} ` +
      `P2 标记缺图=${summary.P2_marker_without_figure} ` +
      `P3 图文件缺失=${summary.P3_inline_file_missing} ` +
      `P4 说如图却无图=${summary.P4_hint_but_no_figure} ` +
      `P5 slot 不连续=${summary.P5_slot_gap} ` +
      `P6 分块题 none=${summary.P6_split_block_none}`,
  )
  const names = {
    P1: 'P1 mode=none 但有整题图（出卷丢图）',
    P2: 'P2 题干 [图N] 缺对应图',
    P3: 'P3 内嵌图文件读不到（裂图）',
    P4: 'P4 题干说「如图」但没图',
    P5: 'P5 内嵌图 slot 不连续',
    P6: 'P6 分块题 mode=none',
  }
  for (const key of Object.keys(issues)) {
    const list = issues[key]
    if (!list.length) continue
    console.log(`\n── ${names[key]}（${list.length}）`)
    for (const it of list.slice(0, 25)) {
      console.log(`   ${it.id.slice(0, 8)} ${String(it.title || '').slice(0, 30)} mode=${it.mode} whole=${it.whole} inline=${it.inline}${it.deadKeys ? ' dead=' + it.deadKeys.join(',') : ''}${it.missingSlots ? ' missing=' + it.missingSlots.join(',') : ''}`)
    }
    if (list.length > 25) console.log(`   …其余 ${list.length - 25} 条用 --json 看全量`)
  }
}

main().catch((e) => {
  console.error('[audit] 失败', e)
  process.exit(1)
})
