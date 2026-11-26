#!/usr/bin/env node
/**
 * D-133 / P-046：把**用户自己上传**的图片 / 无文字层扫描 PDF 排进低峰 OCR 队列。
 *
 * 边界：只查 library_docs（每个用户只能看到自己的条目），公共库 netdisk_files 一行不碰；
 * 只入队 pending/running 尚未存在的资料；不读/不写 ocr_text 内容。
 *
 * 用法（server/ 下）：
 *   node scripts/library-ocr-enqueue.mjs                 # 干跑：只统计
 *   node scripts/library-ocr-enqueue.mjs --apply          # 真入队（全部用户）
 *   node scripts/library-ocr-enqueue.mjs --apply --user X # 只入队某用户
 */
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const APPLY = process.argv.includes('--apply')
const arg = (name, fallback = '') => {
  const i = process.argv.indexOf(name)
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const USER_ID = arg('--user')

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const p = path.resolve(process.cwd(), '.env.migrate')
  if (!fs.existsSync(p)) throw new Error(`找不到 ${p}`)
  const line = fs.readFileSync(p, 'utf8').split(/\r?\n/).find((l) => l.trim().startsWith('DATABASE_URL='))
  if (!line) throw new Error('.env.migrate 里没有 DATABASE_URL')
  return line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')
}

async function main() {
  const client = new pg.Client({ connectionString: databaseUrl() })
  await client.connect()
  const params = USER_ID ? [USER_ID] : []
  const userCond = USER_ID ? 'and d.user_id = $1' : ''
  const select = `
    select d.user_id, d.id, d.name, d.mime_type
      from library_docs d
     where d.deleted_at is null
       and d.ocr_status = 'pending'
       and (d.mime_type like 'image/%' or (d.mime_type like '%pdf%' and coalesce(d.text_content, '') = ''))
       ${userCond}
       and not exists (
         select 1 from library_ocr_jobs j
          where j.library_doc_id = d.id and j.status in ('pending', 'running')
       )
  `
  const { rows } = await client.query(select, params)
  const images = rows.filter((r) => /^image\//i.test(r.mime_type || '')).length
  console.log(`待入队：${rows.length} 份（图片 ${images} / 其它 ${rows.length - images}）`)
  if (!APPLY || !rows.length) {
    await client.end()
    console.log(APPLY ? '没有需要入队的资料。' : '干跑结束，加 --apply 才真入队。')
    return
  }
  let ok = 0
  for (const r of rows) {
    try {
      await client.query(
        `insert into library_ocr_jobs (user_id, library_doc_id) values ($1, $2)
         on conflict do nothing`,
        [r.user_id, r.id],
      )
      ok++
    } catch (e) {
      console.warn('入队失败：', r.id, e instanceof Error ? e.message : e)
    }
  }
  await client.end()
  console.log(`已入队 ${ok}/${rows.length} 份。低峰 worker 会在窗口内按独立侧车逐份处理。`)
}

main().catch((e) => { console.error(e); process.exit(1) })
