// 模块 111：令牌版本号可吊销 + 迁移严格校验 + 恢复库账本回填
//
// 纯静态断言：只读源码文本，不连库、不发令牌、不跑迁移。
// 防回归：避免有人把 5 段令牌改回 4 段、把退出 bump 摘掉、
// 把 --strict-checksum 删掉，或让恢复库再次漏填 schema_migrations。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M111', '令牌版本号/严格校验/恢复账本')
const SERVER = process.cwd()
const ROOT = path.resolve(SERVER, '..')
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

m.test('0041 迁移提供 token_version 列与原子自增函数', async (c) => {
  const s = readRoot('migrations/0041_token_version.sql')
  c.ok(s.includes('add column if not exists token_version'), '缺 token_version 列（幂等写法）')
  c.ok(s.includes('gk_bump_token_version'), '缺原子自增函数')
  c.ok(s.includes('token_version = token_version + 1'), '自增非原子，可能丢更新')
})

m.test('令牌签发/验签两代并存：5 段带版本 + 4 段存量兼容', async (c) => {
  const s = read('src/shared/auth-token.ts')
  c.ok(s.includes('export function signAuthToken(userId: string, tokenVersion = 0)'), '签令牌未带版本参数')
  c.ok(s.includes('export function verifyAuthTokenDetailed'), '缺带版本的验签函数')
  c.ok(s.includes('parts.length !== 4 && parts.length !== 5'), '未同时接受 4/5 段令牌')
  c.ok(s.includes('const payload = version > 0'), '版本 0 未保持 4 段存量格式')
  c.ok(s.includes('export function verifyAuthToken('), '兼容性旧函数被删（外部脚本会挂）')
})

m.test('退出即吊销：logout bump 版本 + 中间件验签比对 + 登录签发带版本', async (c) => {
  const svc = read('src/auth/auth.service.ts')
  c.ok(svc.includes('bumpTokenVersion(userId)'), 'logout 未自增版本号')
  const users = read('src/users/users.service.ts')
  c.ok(users.includes('async bumpTokenVersion('), 'UsersService 缺 bumpTokenVersion')
  c.ok(users.includes("client.rpc('gk_bump_token_version'"), '未优先用原子 RPC')
  c.ok(users.includes('async getTokenVersion('), 'UsersService 缺 getTokenVersion')
  const ctx = read('src/shared/user-context.ts')
  c.ok(ctx.includes('verifyAuthTokenDetailed(headerToken)'), '中间件未解析令牌版本')
  c.ok(ctx.includes('claims.version !== current'), '中间件未比对令牌版本与库内版本')
  c.ok(ctx.includes("'TOKEN_INVALID'"), '版本不符未复用前端可自愈的 TOKEN_INVALID')
  const ctrl = read('src/auth/auth.controller.ts')
  c.ok(ctrl.includes('private async issueToken('), '登录签发未统一走带版本的 issueToken')
  c.ok(!/signAuthToken\(data\.user\.id\)/.test(ctrl), 'login 仍签无版本令牌（退出吊销不闭环）')
  const qr = read('src/auth/qr-login.service.ts')
  c.ok(qr.includes('signAuthToken(user.id, v)'), '扫码登录签发未带版本')
})

m.test('migrate 有 --strict-checksum 且 checksum 漂移非零退出', async (c) => {
  const s = read('scripts/migrate.mjs')
  c.ok(s.includes("argv.includes('--strict-checksum')"), '缺 --strict-checksum 开关')
  c.ok(s.includes('STRICT_CHECKSUM) {'), '漂移时未按严格模式分支处理')
  const exit = s.indexOf('process.exit(6)')
  c.ok(exit > 0 && exit > s.indexOf('STRICT_CHECKSUM) {'), '严格模式漂移未非零退出')
})

m.test('恢复库回填 schema_migrations：演练与真恢复都接了', async (c) => {
  const s = read('scripts/db-restore.mjs')
  c.ok(s.includes('async function backfillMigrationLedger('), '缺账本回填函数')
  c.ok(s.includes('on conflict (filename) do nothing'), '回填非 upsert，会覆盖 executed_at')
  const verify = s.indexOf('const ledger = await backfillMigrationLedger(target, manifest, log)')
  const apply = s.lastIndexOf('await backfillMigrationLedger(client, manifest, console.log)')
  c.ok(verify > 0, '演练模式未回填账本')
  c.ok(apply > verify, '真恢复模式未回填账本')
  c.ok(s.includes('ledgerOk'), '演练判据未纳入账本回填结果')
  c.ok(s.includes('migrationLedger:'), '演练日志未记录账本回填证据')
})

export default m
