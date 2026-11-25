#!/usr/bin/env node
/**
 * 月度恢复演练自动化（D-154 / 避免建议 B6）
 * ------------------------------------------------------------------
 * 为什么必须自动化：D-153 之前「恢复演练」从未真跑到逐表比对那层，于是两个
 * 静默数据损坏 bug（date 少一天、jsonb []→{}）藏了很久。只靠人记得手跑不可靠。
 *
 * 做什么：取 /var/lib/gk/backups 里**最新**一份 gk-db-*.gkbk → 在 gk_rehearsal
 * 临时库上跑 db-restore --verify → 逐表内容摘要比对 → 删壳库。
 *   · question_objects 仍真重建（1.5 分钟）
 *   · question_figures / question_inline_figures 跳过（重下网盘 + 抽图要 8h+）
 *     ⇒ 结论只会报「⚠️ 部分通过」，**绝不假绿**
 *
 * 前置：.env.secrets 里要有 DRILL_DATABASE_URL（专用 gk_drill 角色，仅 CREATEDB）。
 *       不给 gk_owner 长期 CREATEDB，避免日常账号权限过大。
 *
 * 用法：node scripts/backup-drill.mjs
 *       GK_BACKUP_DIR=/path node scripts/backup-drill.mjs
 * 退出码：0 演练通过 ｜ 1 失败（systemd OnFailure 会告警）
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseEnvFile, SERVER_ROOT } from './lib/gk-env.mjs'

const BACKUP_DIR = process.env.GK_BACKUP_DIR || '/var/lib/gk/backups'
const LOG_DIR = path.join(SERVER_ROOT, 'logs')
const LOG_FILE = path.join(LOG_DIR, 'backup-drill.log')
const BACKUP_RE = /^gk-db-\d{8}-\d{6}(?:-[0-9a-f]{12})?\.gkbk$/
const SKIP = 'question_figures,question_inline_figures'

function log(line) {
  const text = `${new Date().toISOString()} ${line}`
  console.log(text)
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.appendFileSync(LOG_FILE, text + '\n', 'utf8')
  } catch (e) {
    console.error('写演练日志失败：', e?.message || e)
  }
}

function fail(msg) {
  log(`[drill] ❌ ${msg}`)
  process.exit(1)
}

const secrets = parseEnvFile(path.join(SERVER_ROOT, '.env.secrets'))
const drillUrl = String(process.env.DRILL_DATABASE_URL || secrets.DRILL_DATABASE_URL || '').trim()
if (!drillUrl) fail('缺 DRILL_DATABASE_URL：请在 .env.secrets 配一个仅 CREATEDB 的演练角色连接串')

let names
try {
  names = fs.readdirSync(BACKUP_DIR).filter((f) => BACKUP_RE.test(f)).sort().reverse()
} catch (e) {
  fail(`读不到备份目录 ${BACKUP_DIR}：${e?.message || e}`)
}
if (!names.length) fail(`备份目录 ${BACKUP_DIR} 里没有 gk-db-*.gkbk`)

const file = path.join(BACKUP_DIR, names[0])
log(`[drill] 开始：${file}`)

const r = spawnSync(
  process.execPath,
  [path.join(SERVER_ROOT, 'scripts/db-restore.mjs'), '--verify', '--file', file, '--skip-rebuild', SKIP],
  {
    cwd: SERVER_ROOT,
    env: { ...process.env, SUPERUSER_DATABASE_URL: drillUrl, DRILL_MODE: '1' },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 90 * 60 * 1000,
  },
)
if (r.stdout) process.stdout.write(r.stdout)
if (r.stderr) process.stderr.write(r.stderr)
const rc = r.status ?? 1
log(`[drill] 结束：exit=${rc}${r.error ? `（${r.error.message}）` : ''}`)
process.exitCode = rc
