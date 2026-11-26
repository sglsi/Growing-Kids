// 模块 110：数据库审查整改（P1 周级 GC/并发锁 + P2 N+1/索引 + P3 文档/监控/回滚）
//
// 纯静态断言：只读源码文本，不连库、不执行 GC、不跑迁移。
// 防回归：避免有人删掉 advisory lock、把周 GC 摘掉、把批量查询改回 N+1，
// 或让文档再次回到「pg_dump / 尚无演练 / 无 RPO」的过时口径。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M110', 'DB GC/发版锁/索引/文档加固')
const SERVER = process.cwd()
const ROOT = path.resolve(SERVER, '..')
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

m.test('0040 迁移提供四个 GC/维护函数 + 批量 CAS + 索引与监控修正', async (c) => {
  const s = readRoot('migrations/0040_ops_gc_and_indexes.sql')
  for (const fn of [
    'gk_gc_answer_cache',
    'gk_gc_ocr_cache',
    'gk_gc_orphan_derived',
    'gk_weekly_analyze',
    'gk_blob_release_many',
  ]) {
    c.ok(s.includes(`function public.${fn}`), `0040 缺函数 ${fn}`)
  }
  c.ok(s.includes('questions_user_recognized_idx'), '未新增与真实查询对齐的复合索引')
  c.ok(s.includes("where review_paused = true and deleted_at is null"), '0035 冗余索引未缩列')
  c.ok(s.includes("where status = 'pending'"), '0039 冗余索引未缩列')
  c.ok(s.includes('pg_stat_statements'), '未做慢查询监控守卫')
  c.ok(s.includes('0013') && s.includes('0038'), '缺历史迁移回滚口径')
})

m.test('维护服务每周调用 GC 且不改用户留存口径', async (c) => {
  const s = read('src/maintenance/maintenance.service.ts')
  c.ok(s.includes("Cron('0 6 * * 0'"), '未配置周级 GC 定时任务')
  c.ok(s.includes('weeklyCacheAndDerivedGc'), '缺周级 GC 方法')
  for (const fn of ['gk_gc_answer_cache', 'gk_gc_ocr_cache', 'gk_gc_orphan_derived', 'gk_weekly_analyze']) {
    c.ok(s.includes(fn), `周任务未调用 ${fn}`)
  }
  c.ok(s.includes('cleanupExpiredAnonymous'), '匿名 30 天清理被误删（用户留存口径被改）')
})

m.test('migrate 加 advisory lock，抢不到立即退出且 finally 释放', async (c) => {
  const s = read('scripts/migrate.mjs')
  c.ok(s.includes('MIGRATION_LOCK_KEY'), '缺固定发版锁常量')
  c.ok(s.includes('pg_try_advisory_lock'), '未用 try advisory lock（排队会重复跑 DDL）')
  c.ok(s.includes('pg_advisory_unlock'), 'finally 未释放锁')
  const lockBeforeRead = s.indexOf('pg_try_advisory_lock') < s.indexOf('select filename, checksum from schema_migrations')
  c.ok(lockBeforeRead, '锁必须在读 schema_migrations 之前获取，否则两进程都读到「未执行」')
})

m.test('N+1 已消除：批量抽正文 + 批量释放 blob', async (c) => {
  const lib = read('src/library/library.service.ts')
  c.ok(!/\bawait\s+this\.textStatusOf\(/.test(lib), 'reindexText 仍在逐条 await 查 before/after 状态')
  c.ok(lib.includes("return 'ok'"), 'indexText 未返回最终状态')
  const blob = read('src/storage/blob.service.ts')
  c.ok(blob.includes('async releaseMany'), 'BlobService 缺批量释放')
  for (const file of [
    'src/timeline/timeline.service.ts',
    'src/documents/documents.service.ts',
    'src/library/library.service.ts',
    'src/maintenance/maintenance.service.ts',
  ]) {
    c.ok(read(file).includes('releaseMany('), `${file} 未使用批量释放`)
  }
})

m.test('文档对齐现状：加密备份/演练/RPO-RTO/监控/回滚均已写入', async (c) => {
  const add = readRoot('docs/design/GK-ADD-05-数据库设计说明书.md')
  c.ok(add.includes('RPO（最多丢多久的数据）'), 'ADD-05 缺 RPO 定义')
  c.ok(add.includes('RTO（多久必须恢复）'), 'ADD-05 缺 RTO 定义')
  c.ok(!add.includes('| 恢复演练记录 | ⬜ 尚无 |'), 'ADD-05 仍留「恢复演练尚无」过时表格')
  const qa = readRoot('docs/design/GK-QA-16-运维、发布与故障处置手册.md')
  c.ok(qa.includes('pg_stat_statements'), 'QA-16 缺慢查询监控步骤')
  c.ok(qa.includes('checksum 变更只警告不阻断'), 'QA-16 缺 checksum 待决说明')
})

export default m
