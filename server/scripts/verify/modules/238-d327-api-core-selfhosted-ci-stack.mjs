// 模块 238：D-327 接口契约进 CI —— api-core 改自起隔离栈（去外部密钥依赖）
//
// ── 触发（思傅 2026-12-25）──────────────────────────────────────────────────
//   「进行①消角标阻断并传开发版；③ 接口契约进 CI」。
//   ① 开发版 2026.12.25.1；③ ci.yml api-core 改自起栈，摆脱已撤销 supabase.co 密钥。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 ci.yml：无 precheck / 无 GK_SUPABASE_* 密钥 gate，api-core 自起隔离栈
//      （postgres:17 + ci-bootstrap.sql + 47 迁移 + PostgREST 12.2.3 +
//       rest-proxy.js + 最小 env + M01–M08/M15），无 continue-on-error
//   A2 三份辅助脚本落位：ci-bootstrap.sql / ci-default-privileges.sql / ci-make-jwt.mjs
//   B1 QA-15 v1.11 已回填 api-core 绿色 run 实证（51803538334 / 115/115）
//   C1 文档闭环：台账 D-327 / 当日日志 2026-12-25

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M238', 'D-327 接口契约进 CI：api-core 自起隔离栈（去外部密钥依赖）')

const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

const ci = read('.github/workflows/ci.yml')
const boot = read('server/scripts/verify/env/ci-bootstrap.sql')
const dp = read('server/scripts/verify/env/ci-default-privileges.sql')
const jwt = read('server/scripts/verify/env/ci-make-jwt.mjs')
const qa15 = read('docs/design/GK-QA-15-测试策略与用例设计.md')
const dec = read('docs/design/method/decision-log.md')
const log = read('.workbuddy/memory/2026-12-25.md')

m.test('A1 ci.yml：api-core 自起隔离栈、去外部密钥 gate、无跳过开关', (c) => {
  c.ok(!ci.includes('precheck') && !ci.includes('needs.precheck.outputs.enabled'),
    'ci.yml 须移除 precheck 密钥探测作业与跳过条件')
  c.ok(!ci.includes('secrets.GK_SUPABASE_URL') && !ci.includes('secrets.GK_SUPABASE_SERVICE_ROLE_KEY')
    && !ci.includes('secrets.GK_DATABASE_URL'),
    'ci.yml 不得再依赖 GK_SUPABASE_* / GK_DATABASE_URL 密钥')
  const activeLines = ci.split('\n').filter((l) => !l.trim().startsWith('#'))
  c.ok(!activeLines.some((l) => l.includes('continue-on-error')),
    'ci.yml 不得用 continue-on-error 掩盖接口契约失败')
  c.ok(ci.includes('image: postgres:17') && ci.includes('ci-bootstrap.sql')
    && ci.includes('ci-default-privileges.sql') && ci.includes('node scripts/migrate.mjs'),
    'api-core 须起 postgres:17 + 角色/默认特权初始化 + 全量迁移')
  c.ok(ci.includes('PostgREST 12.2.3') && ci.includes('rest-proxy.js')
    && ci.includes('SERVER_PORT=3001') && ci.includes('SUPABASE_URL=http://127.0.0.1:3004'),
    'api-core 须起 PostgREST 12.2.3 + /rest/v1 代理 + 最小 env gk-api')
  c.ok(ci.includes('node scripts/verify/run.mjs M01 M02 M03 M04 M05 M06 M07 M08 M15'),
    'api-core 须执行 M01–M08 + M15 接口契约套件')
  c.ok(ci.includes('needs: [gate]'),
    'api-core 须在 gate 后无条件执行')
})

// D-6（GK-QA-24）：M251 合并守恒 + M256 越权矩阵精简子集纳入 api-core
m.test('A1b D-6 CI 精简子集：M251/M256 ciCore 子集步骤落位且不放宽失败', (c) => {
  c.ok(ci.includes('GK_CI_CORE_SUBSET: \'1\'') && ci.includes('run.mjs M251 M256'),
    'api-core 须以 GK_CI_CORE_SUBSET=1 执行 M251 M256 精简子集')
  c.ok(ci.includes('GK_QA_PG_PORT: \'5432\'') && ci.includes('GK_QA_REST_URL: http://127.0.0.1:3004'),
    'M251 子集在 CI 须连隔离栈 5432/3004（非 E1 本机 15432/13004）')
})

m.test('A2 三份辅助脚本落位且职责完整', (c) => {
  for (const r of ['gk_owner', 'authenticator', 'gk_rest_anon', 'service_role', 'gk_backup']) {
    c.ok(boot.includes(r), `ci-bootstrap.sql 须建 ${r} 角色（对齐生产 D-248 拓扑）`)
  }
  c.ok(boot.includes('GRANT gk_rest_anon, service_role TO authenticator')
    && boot.includes('GRANT pg_read_all_data TO gk_backup'),
    'ci-bootstrap.sql 须配角色成员关系')
  c.ok(dp.includes('ALTER DEFAULT PRIVILEGES FOR ROLE gk_owner IN SCHEMA public')
    && dp.includes('GRANT ALL ON TABLES TO service_role, gk_backup'),
    'ci-default-privileges.sql 须给 service_role/gk_backup 默认特权')
  c.ok(jwt.includes('createHmac') && jwt.includes('HS256') && jwt.includes('service_role'),
    'ci-make-jwt.mjs 须能签发 service_role HS256 JWT')
})

m.test('B1 QA-15 v1.11 已回填 api-core 绿色 run 实证（纳入＝生效）', (c) => {
  c.ok(/版本：v1\.13/.test(qa15) && /日期：2026-12-27/.test(qa15),
    'QA-15 须为 v1.13 / 2026-12-27（M234 锚点同步；D-346 后）')
  c.ok(qa15.includes('51803538334') && qa15.includes('115/115')
    && qa15.includes('接口契约'),
    '§8.1/§8.3 须回填 api-core 绿色 run 51803538334 与 115/115 实证')
})

m.test('C1 文档闭环：台账 D-327 / 当日日志', (c) => {
  c.ok(dec.includes('## D-327') && dec.includes('自起隔离栈') && dec.includes('115/115'),
    '决策台账须有 D-327 与自起栈离线验证结论')
  c.ok(log.includes('2026.12.25.1') && log.includes('D-327') && log.includes('M238'),
    '当日日志须记录开发版上传与接口契约进 CI')
})

export default m
