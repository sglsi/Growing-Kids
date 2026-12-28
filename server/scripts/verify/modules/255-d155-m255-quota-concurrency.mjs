// 模块 255：配额策略边界、用量口径与并发对账（quota / GK-QA-24 §3.2 M255）
//
// 契约边界（读 quota.service.ts / quota-policy.ts 定，不臆测）：
//   · 本项目配额是「上传前预检 + 实时用量统计」，QUOTA_MODE=off|shadow|warn|block，默认 warn
//     （算用量、超限记日志但不阻断；1 万用户前不开硬阻断）；
//   · 逻辑口径：仅统计 display+thumb（不计 original），删除立见效；带 60s 缓存，上传成功后 invalidate；
//   · **无原子扣减、无失败退还机制** ⇒ 不制造「并发抢最后 1 次必须只成功 1 次」的伪 FAIL；
//     改为验证「策略纯函数边界 + 并发读一致 + 并发上传后用量与业务条目数守恒」。
//
// 方法：tsc 单编 quota-policy.ts 真跑纯函数 + E1 隔离库预置 user_quota 档位，
//       并发 10 次上传与 10 次 usage 查询，按 user_id 对账，finally 清干净。
// ⛔ 只在 E1 运行（qa24-lifecycle 防呆硬闸：非本机立即拒绝）。

import { createRequire } from 'node:module'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Module } from '../lib/harness.mjs'
import { assertLocalOnly, adminPg } from '../lib/qa24-lifecycle.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../../../..')
const req = createRequire(path.join(ROOT, 'server/package.json'))

const m = new Module('M255', '配额策略边界与并发用量对账')

function compilePolicy() {
  const fs = req('node:fs')
  const out = path.join(ROOT, '.tmp', 'verify-pure', 'quota')
  fs.mkdirSync(out, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      'server/src/quota/quota-policy.ts',
      '--outDir', out, '--module', 'commonjs', '--target', 'es2019',
      '--skipLibCheck', '--moduleResolution', 'node',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
  return req(path.join(out, 'quota-policy.js'))
}

async function uploadPng(c, token, seed) {
  const sharp = (await import('sharp')).default
  const buf = await sharp(Buffer.from(
    `<svg width="60" height="40"><rect width="100%" height="100%" fill="white"/>`
    + `<rect x="5" y="${5 + (seed % 5) * 5}" width="40" height="4" fill="black"/></svg>`,
  )).png().toBuffer()
  const form = new FormData()
  form.append('file', new Blob([buf], { type: 'image/png' }), `qa255-${seed}.png`)
  form.append('purpose', 'save')
  return c.api('POST', '/upload', { token, form, timeout: 60000 })
}

m.test('单编：quota-policy.ts 纯函数边界（双阈值先到先触发、模式归一化、百分比）', async (c) => {
  assertLocalOnly()
  const p = compilePolicy()
  const tier = { tier: 'test', quotaBytes: 1000, quotaCount: 3, monthlyBytes: 1000 }
  c.ok(!p.decideQuota({ usedBytes: 900, usedCount: 2 }, tier, 100).over, '刚好用满 1000B 不算超')
  const b = p.decideQuota({ usedBytes: 900, usedCount: 2 }, tier, 101)
  c.ok(b.over && b.code === 'QUOTA_BYTES', '超 1 字节应触发 QUOTA_BYTES')
  const n = p.decideQuota({ usedBytes: 0, usedCount: 3 }, tier, 1)
  c.ok(n.over && n.code === 'QUOTA_COUNT', '张数超 1 应触发 QUOTA_COUNT')
  const both = p.decideQuota({ usedBytes: 1000, usedCount: 3 }, tier, 1)
  c.ok(both.over && both.code === 'QUOTA_BYTES', '双阈值同时超时先报 QUOTA_BYTES（按实现口径）')
  c.eq(p.normalizeMode(undefined), 'warn', '默认模式 warn')
  c.eq(p.normalizeMode('BLOCK'), 'block', '模式归一化大小写不敏感')
  c.eq(p.normalizeMode('garbage'), 'warn', '非法值退回 warn')
  c.eq(p.usagePct(500, 1000), 50, 'usagePct 50%')
  c.eq(p.usagePct(2000, 1000), 100, 'usagePct 上限 100')
})

m.test('GET /api/quota/usage：匿名/登录档位与字段结构正确，10 并发读一致', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  // D-135：未登录可用≠无鉴权，usage 含用户用量，必须登录
  const anon = await c.api('GET', '/quota/usage')
  c.status(anon, 401, '未登录读 usage 应 401')
  c.ok(typeof anon.json?.data?.usedCount !== 'number', '401 不应泄露用量数据')

  const logged = await c.api('GET', '/quota/usage', { token: id.token })
  c.status(logged, 200)
  c.eq(logged.json?.data?.tier, 'free', '无 user_quota 记录时默认 free 档')

  const parallel = await Promise.all(
    Array.from({ length: 10 }, () => c.api('GET', '/quota/usage', { token: id.token })),
  )
  for (const r of parallel) {
    c.status(r, 200)
    c.eq(r.json?.data?.usedCount, logged.json?.data?.usedCount, '并发 usage 读取结果不一致')
    c.eq(r.json?.data?.usedBytes, logged.json?.data?.usedBytes, '并发 usage 字节数不一致')
  }
})

m.test('并发 10 次上传：无 500、用量与业务条目数守恒（warn 模式不阻断，如实记录无原子扣减）', async (c) => {
  assertLocalOnly()
  // 独立身份：避开前一条用例在 quota.service 里留下的 60s 档位缓存
  const id = await c.ident('quota-conc')
  const pg = adminPg()
  await pg.connect()
  try {
    // 预置一个极小档位（quota_count=2），验证 warn 模式超限仍放行（设计口径：1 万用户前不开硬阻断）
    await pg.query(
      `insert into user_quota (user_id, tier, quota_bytes, quota_count, monthly_bytes)
       values ($1, 'qa255', 1048576, 2, 1048576)
       on conflict (user_id) do update set tier='qa255', quota_bytes=1048576, quota_count=2`,
      [id.userId],
    )
    const before = await c.api('GET', '/quota/usage', { token: id.token })
    c.status(before, 200)
    c.eq(before.json?.data?.quotaCount, 2, '自定义档位未生效')
    const baseCount = before.json?.data?.usedCount

    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => uploadPng(c, id.token, i + 1)))
    for (const r of results) c.ok(r.status < 500, `并发上传触发 500：${r.status} ${r.text.slice(0, 150)}`)

    // 用量对账：usedCount 增量 = 成功上传且落库条目数（逻辑口径，删除立见效）
    const after = await c.api('GET', '/quota/usage', { token: id.token })
    c.status(after, 200)
    const dbRows = await pg.query(
      "select count(*)::int as n from timeline_items where user_id=$1 and deleted_at is null",
      [id.userId],
    )
    c.eq(after.json?.data?.usedCount, dbRows.rows[0].n, 'usage.usedCount 与 timeline_items 实际条目数不一致')
    c.ok(after.json?.data?.usedCount - baseCount > 0, '上传后用量应增长')
    c.ok(after.json?.data?.usedBytes >= 0 && after.json?.data?.pct >= 0, '用量/百分比不得为负')
  } finally {
    await pg.query('delete from timeline_items where user_id = $1', [id.userId])
    await pg.query('delete from user_quota where user_id = $1', [id.userId])
    await pg.end()
  }
})

export default m
