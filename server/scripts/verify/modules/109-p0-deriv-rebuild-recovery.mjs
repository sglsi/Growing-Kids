// 模块 109：P0-② 派生表恢复链（备份 manifest 三表重建 + 演练/真恢复均验重建）
//
// 纯静态断言：只读源码文本，不连库、不触发真实备份/恢复/删除。
// 防回归：避免有人把 rebuildSteps 改回只列 question_objects，
// 或把演练里的重建断言去掉（那样「✅ 完整恢复」是假绿，图形/公式表永久空）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M109', 'P0-② 派生表恢复链')
const SERVER = process.cwd()
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')

const DERIVED = ['question_objects', 'question_figures', 'question_inline_figures']

m.test('backup manifest.rebuildSteps 列全三张派生表且各有可移植脚本', async (c) => {
  const s = read('scripts/db-backup.mjs')
  c.ok(s.includes('rebuildSteps:'), 'manifest 未生成 rebuildSteps 字段')
  for (const t of DERIVED) {
    c.ok(s.includes(`question_objects: 'scripts/` ) && s.includes(t), `rebuildSteps 缺 ${t} 映射`)
  }
  for (const script of [
    'scripts/question-objects-build.mjs',
    'scripts/netdisk-figure-build.mjs',
    'scripts/netdisk-inline-build.mjs',
  ]) {
    c.ok(s.includes(script), `rebuildSteps 缺脚本 ${script}`)
    c.ok(fs.existsSync(path.join(SERVER, script)), `脚本文件不存在 ${script}`)
  }
})

m.test('restore 定义 rebuildDerivedTables 并用 DATABASE_URL 覆盖目标库（绝不写生产）', async (c) => {
  const s = read('scripts/db-restore.mjs')
  c.ok(s.includes('function rebuildDerivedTables'), '缺 rebuildDerivedTables 函数')
  c.ok(/DATABASE_URL:\s*targetUrl/.test(s), '重建未用 DATABASE_URL 覆盖为 targetUrl（会写错库）')
  c.ok(s.includes("'--apply', '--force'"), '重建未以 --apply --force 全量重建')
  c.ok(s.includes('count(*)::int as n'), '重建后未断言行数')
  c.ok(s.includes('rows <= 0'), '空表未判失败')
  for (const t of DERIVED) c.ok(s.includes(t), `restore 未覆盖派生表 ${t}`)
})

m.test('演练模式接入重建，且 rebuild.ok 参与通过判据', async (c) => {
  const s = read('scripts/db-restore.mjs')
  c.ok(s.includes('const rebuild = await rebuildDerivedTables'), '未调用重建函数')
  const passLine = s.split('\n').find((l) => l.includes('const pass =') && l.includes('rebuild.ok'))
  c.ok(!!passLine, '演练通过判据未包含 rebuild.ok（重建失败仍报绿）')
  c.ok(s.includes('derivedRebuild:'), '演练日志未记录重建结果')
})

m.test('真恢复模式同样重建，失败即中止', async (c) => {
  const s = read('scripts/db-restore.mjs')
  c.ok(s.includes('派生表重建失败，恢复未完成'), '真恢复重建失败未抛错中止')
  const applyCount = (s.match(/const rebuild = await rebuildDerivedTables/g) || []).length
  c.ok(applyCount >= 2, `重建调用仅 ${applyCount} 处（演练 + 真恢复都要有）`)
})

export default m
