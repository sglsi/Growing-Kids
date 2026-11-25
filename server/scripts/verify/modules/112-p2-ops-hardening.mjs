// 模块 112：数据库复核 P2-1~P2-7 整改静态守卫
//
// 纯静态断言，不连库、不删文件、不跑迁移。
// 防回归：周 GC 心跳/告警不能被摘掉；文件备份要有真恢复演练；
// dry-run 不能悄悄回到「只记账不删」；GC 索引不能被后续改表时漏掉。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M112', 'P2 运维/GC/备份加固')
const SERVER = process.cwd()
const ROOT = path.resolve(SERVER, '..')
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

m.test('P2-1 周 GC 落心跳，失败也写盘', async (c) => {
  const s = read('src/maintenance/maintenance.service.ts')
  c.ok(s.includes('maintenance-heartbeat.json'), '未定义周 GC 心跳文件')
  c.ok(s.includes('writeGcHeartbeat'), '周 GC 未写心跳')
  c.ok(s.includes('ok: failed.length === 0'), 'RPC 失败没有反映到心跳 ok 字段')
  c.ok(s.includes("ok: false, failed, error"), '异常分支未写失败心跳')
})

m.test('P2-6 健康探针检查 GC 心跳、轮转日志、外部告警', async (c) => {
  const s = read('scripts/health-probe.mjs')
  for (const token of [
    'probeGcHeartbeat',
    'GC_HEARTBEAT_FILE',
    'GK_HEALTH_ALERT_WEBHOOK',
    'rotateLogIfNeeded',
    'FAILED_FILE',
    'weekly-gc heartbeat FAIL',
  ]) {
    c.ok(s.includes(token), `health-probe 缺 ${token}`)
  }
  c.ok(s.includes('process.exitCode = first.ok ? 0 : 1'), '单次模式退出码被改坏')
})

m.test('P2-2 有季度文件恢复演练脚本（真解包 + 抽样 + 清理）', async (c) => {
  const p = path.join(SERVER, 'scripts/files-restore-drill.mjs')
  c.ok(fs.existsSync(p), '缺 files-restore-drill.mjs')
  const s = fs.readFileSync(p, 'utf8')
  for (const token of ["'--list'", "'--dest'", 'purgeDir', 'magicOf', 'files-restore-drill.log']) {
    c.ok(s.includes(token), `恢复演练脚本缺 ${token}`)
  }
})

m.test('P2-3 扫码登录错误日志保留 code/details', async (c) => {
  const s = read('src/auth/qr-login.service.ts')
  c.ok(s.includes('function errText'), '缺统一错误格式化')
  c.ok(s.includes('o.code, o.details, o.hint'), '未输出 PostgREST 错误码/详情')
  c.ok(!s.includes('清理过期票据异常: ${(e as Error).message}'), '清扫异常仍吞掉详情')
})

m.test('P2-4 PG 连接池有超时闸门', async (c) => {
  const s = read('src/storage/database/tencent-pg.provider.ts')
  for (const token of ['statement_timeout', 'query_timeout', 'connectionTimeoutMillis']) {
    c.ok(s.includes(token), `Pool 缺 ${token}`)
  }
})

m.test('P2-5 GC dry-run 默认 false，仅显式打开', async (c) => {
  const s = read('src/maintenance/maintenance.service.ts')
  c.ok(s.includes("process.env.STORAGE_GC_DRY_RUN ?? 'false'"), 'dry-run 默认值不是 false')
  c.ok(s.includes("=== 'true'"), 'dry-run 判定方向不对')
})

m.test('P2-7 0042 补齐 GC 扫描索引', async (c) => {
  const s = readRoot('migrations/0042_gc_scan_indexes.sql')
  for (const idx of [
    'answer_cache_gc_source_time_idx',
    'ocr_results_gc_lru_idx',
    'question_objects_gc_source_idx',
    'question_figures_gc_source_idx',
    'question_inline_figures_gc_source_idx',
  ]) {
    c.ok(s.includes(idx), `0042 缺索引 ${idx}`)
  }
  c.ok(s.includes("(result ->> 'source'), created_at"), 'answer_cache GC 索引未对齐表达式')
  c.ok(s.includes('(source_type, source_id)'), '派生表孤儿 GC 索引未对齐前导列')
})

export default m
