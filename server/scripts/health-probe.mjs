#!/usr/bin/env node
/**
 * 后端健康拨测（替代当前「没有告警」的状态）
 *
 * 作用：定时探活后端关键端点并把结果落盘，异常时可被计划任务/告警脚本识别。
 * 目前没有外部告警通道，因此定位是**可巡检 + 可挂计划任务**：
 *   · 单次探测     node scripts/health-probe.mjs
 *   · 常驻轮询     node scripts/health-probe.mjs --watch 5     （分钟，默认 5）
 *   · 关注指标     health 状态码 / 响应时间 / OCR 侧车可用性 / 数据库备份新鲜度
 *
 * ⚠️ 设计要点（别改坏）：
 *   1) OCR 侧车**空闲 900s 会被回收**，属于设计行为而非故障 ⇒ 侧车不可用时只降级
 *      记为 warn，不影响整体退出码（否则计划任务会天天误报）。
 *   2) health 不可用、或最新数据库备份超过 26 小时，才 warn + exit 1。
 *      备份新鲜度是 D-154 补的第四项：timer 的 LAST「跑过了」不等于「备份成功」，
 *      11-23/24/25 连续 OOM 时 timer 看着正常但一份备份都没落盘。
 *   3) Node 的 fetch 不走系统代理（与 curl --noproxy 等价），局域网地址直连。
 *   4) 日志追加写 server/logs/health-probe.log，不会自动轮转——定期人工清理。
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

// 生产 gk-api 监听 3000（旧默认 3001 是开发机端口，直接拿去巡检会得到假 404）
const BASE = process.env.PROBE_BASE || process.env.PROJECT_DOMAIN || 'http://127.0.0.1:3000'
const OCR_BASE = process.env.PPSV3_URL || 'http://127.0.0.1:9301'
const TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS || 8000)
const BACKUP_DIR = process.env.GK_BACKUP_DIR || '/var/lib/gk/backups'
const BACKUP_MAX_AGE_H = Number(process.env.GK_BACKUP_MAX_AGE_H || 26)
const BACKUP_RE = /^gk-db-\d{8}-\d{6}(?:-[0-9a-f]{12})?\.gkbk$/

const LOG_DIR = path.resolve(process.cwd(), 'logs')
const LOG_FILE = path.join(LOG_DIR, 'health-probe.log')

function log(level, msg) {
  const line = `${new Date().toISOString()} [${level}] ${msg}`
  console.log(line)
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8')
  } catch (e) {
    console.error('写健康检查日志失败', e)
  }
}

async function probe(name, url) {
  const started = Date.now()
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    return { name, ok: res.ok, status: res.status, ms: Date.now() - started }
  } catch (e) {
    return { name, ok: false, status: 0, ms: Date.now() - started, err: String(e?.message || e) }
  }
}

/** 备份新鲜度：只看「最新一份数据库备份距今多久」，不用 timer 的 LAST 自欺 */
function probeBackup() {
  let names
  try {
    names = fs.readdirSync(BACKUP_DIR).filter((f) => BACKUP_RE.test(f))
  } catch (e) {
    // 本地开发机没有 /var/lib/gk/backups，不是故障；生产路径存在才严格判定
    log('INFO', `backup freshness skipped（目录不存在：${BACKUP_DIR}）`)
    return { ok: true, skipped: true }
  }
  if (!names.length) {
    log('WARN', 'backup freshness FAIL：备份目录里一份数据库备份都没有')
    return { ok: false }
  }
  let newest = null
  let newestMs = 0
  for (const name of names) {
    try {
      const ms = fs.statSync(path.join(BACKUP_DIR, name)).mtimeMs
      if (ms > newestMs) {
        newestMs = ms
        newest = name
      }
    } catch {
      /* 文件刚好被清理，跳过 */
    }
  }
  const ageH = (Date.now() - newestMs) / 3_600_000
  const ok = ageH <= BACKUP_MAX_AGE_H
  const line = `backup freshness ${ok ? 'ok' : 'FAIL'}：最新 ${newest}，距今 ${ageH.toFixed(1)}h（阈值 ${BACKUP_MAX_AGE_H}h）`
  log(ok ? 'INFO' : 'WARN', line)
  return { ok, ageH }
}

async function runOnce() {
  const results = []
  // 后端主健康检查：影响退出码
  results.push(await probe('api/health', `${BASE.replace(/\/$/, '')}/api/health`))
  // OCR 侧车：可缺失（空闲回收是设计行为），只做 warn
  results.push(await probe('ocr/sidecar', `${OCR_BASE.replace(/\/$/, '')}/healthz`))

  const api = results[0]
  const ocr = results[1]
  const backup = probeBackup()

  if (api.ok) log('INFO', `health ok status=${api.status} ${api.ms}ms`)
  else log('WARN', `health FAIL status=${api.status} ${api.ms}ms ${api.err || ''}`)

  if (ocr.ok) log('INFO', `ocr sidecar ok ${ocr.ms}ms`)
  else log('INFO', `ocr sidecar unavailable（空闲 900s 回收属正常） ${ocr.err || ocr.status}`)

  return api.ok && backup.ok
}

const argWatch = process.argv.indexOf('--watch')
let intervalMin = 0
if (argWatch >= 0) {
  const raw = Number(process.argv[argWatch + 1])
  intervalMin = Number.isFinite(raw) && raw > 0 ? raw : 5
}

const ok = await runOnce()

if (intervalMin > 0) {
  log('INFO', `进入常驻巡检模式，每 ${intervalMin} 分钟一次`)
  setInterval(() => {
    void runOnce()
  }, intervalMin * 60 * 1000)
  // 常驻模式下退出码始终为 0：由日志承载告警，避免宿主把它当失败重启
  process.exitCode = 0
} else {
  process.exitCode = ok ? 0 : 1
}
