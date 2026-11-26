#!/usr/bin/env node
/**
 * 软删残留清理（purge-soft-deleted.mjs）—— D-156 / 2026-11-26
 * ------------------------------------------------------------------
 * 背景（思傅原话）：
 *   「项目中应该没有删除后再恢复的功能，既然用户选择删除，那就从库里真正删除，
 *     或者在每天备份的时候统一进行清理，完成后再备份。」
 *
 * 应用层已经改成物理删除（timeline / library / documents / memories / 两类 folder 的
 * remove/removeMany 都是 DELETE），本脚本负责清**历史遗留**的 `deleted_at` 行。
 * 真正的逻辑在 SQL 函数 `gk_purge_soft_deleted`（迁移 0044）里，一共有三个调用方：
 *   · gk-api 每日 03:00 定时任务（MaintenanceService.purgeSoftDeleted）
 *   · db-backup.mjs 备份前（保证「清理完再备份」）
 *   · 本脚本（人工执行 / 排障 / 演练）
 * 三处共用同一份 SQL，避免「app 里一套、脚本里一套」漂移。
 *
 * 为什么默认 dry-run：
 *   删除不可逆。人工执行的入口必须默认只看不动，确认清单后才 --apply。
 *
 * 用法：
 *   node scripts/purge-soft-deleted.mjs                    # 只读：打印各表待删行数
 *   node scripts/purge-soft-deleted.mjs --apply            # 真删（宽限期默认 7 天）
 *   node scripts/purge-soft-deleted.mjs --apply --grace-days 0   # 连宽限期内的一起清
 *   node scripts/purge-soft-deleted.mjs --json             # 只输出一行 JSON（自动化用）
 *
 * 🔴 执行前置：生产上先跑一次 db-backup.mjs（或带 --no-purge 的备份），再 --apply。
 *    删行会级联清掉 review_events / memory_media / library_ocr_index 等子行。
 *
 * 退出码：0 成功 ｜ 1 失败
 */
import pg from 'pg'
import { backupDatabaseUrl, databaseUrl, env, maskUrl, pgConfig } from './lib/gk-env.mjs'
import { installBackupTypeParsers } from './lib/pg-value-fidelity.mjs'

installBackupTypeParsers()

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
function opt(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]
  const inline = argv.find((a) => a.startsWith(`--${name}=`))
  return inline ? inline.slice(name.length + 3) : fallback
}

const APPLY = flag('apply')
const JSON_ONLY = flag('json')
const GRACE_DAYS = Number(opt('grace-days', env('SOFT_DELETE_GRACE_DAYS', '7'))) || 0

function log(msg) {
  if (!JSON_ONLY) console.log(msg)
}

/** 连接串优先级：PURGE_DATABASE_URL > DATABASE_URL（可写） > BACKUP_DATABASE_URL（只读兜底） */
function resolveUrl() {
  const explicit = env('PURGE_DATABASE_URL')
  if (explicit) return explicit
  try {
    return databaseUrl()
  } catch {
    return backupDatabaseUrl()
  }
}

async function main() {
  // 写操作必须用可写角色（gk_owner / gk_api 同权限链）；备份角色通常只有 SELECT，
  // 仅在完全没配可写串时退化为备份串（那时会因为权限不足失败——这是对的，别静默降级）
  const url = resolveUrl()
  log(`[purge] 目标库 ${maskUrl(url)} · 宽限期 ${GRACE_DAYS} 天 · ${APPLY ? 'APPLY（真删）' : 'dry-run（只读）'}`)

  const client = new pg.Client(pgConfig(url))
  await client.connect()
  try {
    const { rows } = await client.query('select public.gk_purge_soft_deleted($1, $2) as r', [
      GRACE_DAYS,
      !APPLY,
    ])
    const r = rows[0]?.r || {}
    if (JSON_ONLY) {
      console.log(JSON.stringify({ apply: APPLY, graceDays: GRACE_DAYS, result: r }))
      return
    }
    if (!APPLY) {
      const t = r.rowsToDelete || {}
      const total = Object.values(t).reduce((s, n) => s + (Number(n) || 0), 0)
      log('[purge] 待物理删除（dry-run，未执行）：')
      for (const [k, v] of Object.entries(t)) log(`  · ${k.padEnd(18)} ${v}`)
      log(`  · 合计 ${total} 行；待释放 blob 引用 ${r.hashesToRelease ?? 0} 个`)
      if (total) log('[purge] 确认无误后加 --apply 执行（建议先做一次备份）')
      return
    }
    const d = r.rowsDeleted || {}
    const total = Object.values(d).reduce((s, n) => s + (Number(n) || 0), 0)
    log(`[purge] 完成：删 ${total} 行 ${JSON.stringify(d)}，释放引用 ${r.hashesReleased ?? 0} 个`)
    if (!total) log('[purge] 无残留（应用层已是物理删除）')
  } finally {
    await client.end().catch(() => {})
  }
}

main().catch((e) => {
  console.error(`[purge] 失败：${e.message}`)
  process.exit(1)
})
