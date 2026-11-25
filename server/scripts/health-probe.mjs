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
 *   4) 日志追加写 server/logs/health-probe.log，超过阈值自动轮转（保留 3 份）；
 *      失败时额外可推送 GK_HEALTH_ALERT_WEBHOOK，并落 health-probe-FAILED.log。
 *   5) P2-1/P2-6：周 GC 由 maintenance.service 写 logs/maintenance-heartbeat.json。
 *      心跳缺失/过期/ok=false 一律判 FAIL（只在生产形态目录存在时启用，本地不误报）。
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
/** 周 GC 心跳：与 maintenance.service.ts 的 GC_HEARTBEAT_FILE 同一路径 */
const GC_HEARTBEAT_FILE = process.env.GK_GC_HEARTBEAT_FILE || path.join(process.cwd(), 'logs', 'maintenance-heartbeat.json')
/** 周日 06:00 跑一次；192h＝8 天，给重启/延迟留余量 */
const GC_MAX_AGE_H = Number(process.env.GK_GC_MAX_AGE_H || 192)
const ALERT_WEBHOOK = process.env.GK_HEALTH_ALERT_WEBHOOK || ''
const LOG_MAX_BYTES = Number(process.env.GK_HEALTH_LOG_MAX_BYTES || 5 * 1024 * 1024)
const LOG_KEEP = 3

const LOG_DIR = path.resolve(process.cwd(), 'logs')
const LOG_FILE = path.join(LOG_DIR, 'health-probe.log')
const FAILED_FILE = path.join(LOG_DIR, 'health-probe-FAILED.log')
let lastAlertKey = ''

/** 失败告警去重：同一批失败原因只推一次，恢复后自动复位 */
function alertFailure(reasons) {
  const key = reasons.join(' | ')
  if (!key || key === lastAlertKey) return
  lastAlertKey = key
  const line = `${new Date().toISOString()} ${key}\n`
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.appendFileSync(FAILED_FILE, line, 'utf8')
  } catch (e) {
    console.error('写失败标记失败', e)
  }
  if (ALERT_WEBHOOK) {
    void fetch(ALERT_WEBHOOK, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `[Growing-Kids 健康检查失败] ${key}`, at: new Date().toISOString() }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((e) => console.error(`告警推送失败：${e?.message || e}`))
  }
}

function rotateLogIfNeeded() {
  try {
    if (!fs.existsSync(LOG_FILE) || fs.statSync(LOG_FILE).size <= LOG_MAX_BYTES) return
    // 先删最旧，再从旧到新改名；只动本脚本自己的日志，不碰其它文件
    const oldest = `${LOG_FILE}.${LOG_KEEP}`
    if (fs.existsSync(oldest)) fs.unlinkSync(oldest)
    for (let i = LOG_KEEP - 1; i >= 1; i--) {
      const src = i === 1 ? LOG_FILE : `${LOG_FILE}.${i - 1}`
      if (fs.existsSync(src)) fs.renameSync(src, `${LOG_FILE}.${i}`)
    }
  } catch (e) {
    console.error('日志轮转失败', e)
  }
}

function log(level, msg) {
  const line = `${new Date().toISOString()} [${level}] ${msg}`
  console.log(line)
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8')
    rotateLogIfNeeded()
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

/** P2-1：周 GC 心跳。生产形态（备份目录在架）下缺失/过期/失败都判 FAIL */
function probeGcHeartbeat() {
  if (!fs.existsSync(BACKUP_DIR)) {
    log('INFO', 'weekly-gc heartbeat skipped（生产备份目录不存在）')
    return { ok: true, skipped: true }
  }
  let raw
  try {
    raw = fs.readFileSync(GC_HEARTBEAT_FILE, 'utf8')
  } catch {
    log('WARN', `weekly-gc heartbeat FAIL：找不到 ${GC_HEARTBEAT_FILE}`)
    return { ok: false }
  }
  let hb
  try {
    hb = JSON.parse(raw)
  } catch (e) {
    log('WARN', `weekly-gc heartbeat FAIL：JSON 损坏 ${e?.message || e}`)
    return { ok: false }
  }
  const at = Date.parse(hb.at)
  if (!Number.isFinite(at)) {
    log('WARN', 'weekly-gc heartbeat FAIL：时间戳无效')
    return { ok: false }
  }
  const ageH = (Date.now() - at) / 3_600_000
  if (hb.ok === false) {
    log('WARN', `weekly-gc heartbeat FAIL：上次执行失败 failed=${JSON.stringify(hb.failed || [])} ${hb.error || ''}`)
    return { ok: false, ageH }
  }
  const ok = ageH <= GC_MAX_AGE_H
  log(
    ok ? 'INFO' : 'WARN',
    `weekly-gc heartbeat ${ok ? 'ok' : 'FAIL'}：距今 ${ageH.toFixed(1)}h（阈值 ${GC_MAX_AGE_H}h）`,
  )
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
  const gc = probeGcHeartbeat()
  const reasons = []
  if (!api.ok) reasons.push(`api/health status=${api.status} ${api.err || ''}`.trim())
  if (!backup.ok) reasons.push('backup freshness FAIL')
  if (!gc.ok) reasons.push('weekly-gc heartbeat FAIL')

  if (api.ok) log('INFO', `health ok status=${api.status} ${api.ms}ms`)
  else log('WARN', `health FAIL status=${api.status} ${api.ms}ms ${api.err || ''}`)

  if (ocr.ok) log('INFO', `ocr sidecar ok ${ocr.ms}ms`)
  else log('INFO', `ocr sidecar unavailable（空闲 900s 回收属正常） ${ocr.err || ocr.status}`)

  if (reasons.length === 0) lastAlertKey = '' // 恢复后允许下一轮再次告警
  else alertFailure(reasons)
  return { ok: reasons.length === 0, reasons }
}

const argWatch = process.argv.indexOf('--watch')
let intervalMin = 0
if (argWatch >= 0) {
  const raw = Number(process.argv[argWatch + 1])
  intervalMin = Number.isFinite(raw) && raw > 0 ? raw : 5
}

const first = await runOnce()

if (intervalMin > 0) {
  log('INFO', `进入常驻巡检模式，每 ${intervalMin} 分钟一次`)
  setInterval(() => {
    void runOnce()
  }, intervalMin * 60 * 1000)
  // 常驻模式退出码仍恒为 0，避免宿主反复重启；失败改由 FAILED.log + webhook 承载
  process.exitCode = 0
} else {
  process.exitCode = first.ok ? 0 : 1
}
