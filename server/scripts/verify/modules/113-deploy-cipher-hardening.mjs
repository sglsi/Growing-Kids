// 模块 113：P1-3 部署密文加固静态守卫
//
// 纯静态断言，不连库、不改文件。
// 防回归：默认不得再用公开 AppID 加密；v1 读取分支不能被删；
// pack 必须在挪文件之前过硬闸；status 不能再只查 exists。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M113', 'P1-3 部署密文 v2 与硬闸')
const SERVER = process.cwd()
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')

m.test('P1-3 共享加解密库存在且保留 v1 读取分支', async (c) => {
  const lib = read('scripts/lib/env-cipher.mjs')
  c.ok(fs.existsSync(path.join(SERVER, 'scripts/lib/env-cipher.mjs')), '缺共享加解密库')
  c.ok(lib.includes("version !== 1 && version !== 2"), '未限制支持版本为 v1/v2')
  c.ok(lib.includes('if (version === 1 && !allowLegacy)'), 'v1 读取分支可能被删')
  c.ok(lib.includes('version === 2 && (!passphrase'), 'v2 缺口令未 fail-closed')
  c.ok(lib.includes('不允许回落到 AppID'), 'v2 可能静默降级到 AppID')
})

m.test('P1-3 默认加密为 v2，v1 需显式逃生开关', async (c) => {
  const s = read('scripts/encrypt-env.mjs')
  c.ok(s.includes("process.argv.includes('--legacy-appid')"), '缺 --legacy-appid 逃生口')
  c.ok(s.includes('maybeDeployPassphrase()'), '未从环境变量取部署口令')
  c.ok(s.includes('拒绝生成 v1 弱保护密文'), '缺口令不再拒绝打包')
  c.ok(s.includes('assertDeploySecretsFresh'), '加密后未自检')
})

m.test('P1-3 解密保留 v1 警告且 v2 缺口令退出', async (c) => {
  const s = read('scripts/decrypt-env.mjs')
  c.ok(s.includes('DEPRECATED'), 'v1 兼容读取无弃用提示')
  c.ok(s.includes('v2 密文缺少'), 'v2 缺口令未明确失败')
  c.ok(!s.includes('ENV_APPID ||'), '出现 AppID 兜底风险')
})

m.test('P1-3 硬闸逐字节比对且检查 mtime', async (c) => {
  const s = read('scripts/lib/env-cipher-gate.mjs')
  c.ok(s.includes('assertDeploySecretsFresh'), '缺硬闸入口')
  c.ok(s.includes('plain.equals(original)'), '未逐字节比对明文')
  c.ok(s.includes('skewMs > maxSkewMs'), '未检查新鲜度')
  c.ok(s.includes('requireV2'), '无 GK_REQUIRE_V2 严格开关')
})

m.test('P1-3 pack 在挪文件之前调用硬闸', async (c) => {
  const s = read('scripts/deploy-pack.mjs')
  const gateAt = s.indexOf('assertDeploySecretsFresh(gateOptions())')
  const moveAt = s.indexOf('fs.mkdirSync(STAGING')
  c.ok(gateAt > 0, 'pack 未调用硬闸')
  c.ok(gateAt < moveAt, '硬闸在挪文件之后才跑（来不及拦）')
  c.ok(s.includes('describeGate(gateOptions())'), 'status 未显示一致性')
  c.ok(s.includes('process.exit(1)'), '硬闸失败未终止打包')
})

m.test('P1-2 游客身份不再有代码回落路径', async (c) => {
  const client = read('src/storage/database/supabase-client.ts')
  c.ok(!client.includes("envAny('SUPABASE_ANON_KEY'"), '仍读取 anonKey 兜底')
  c.ok(!client.includes('const anonKey'), '仍声明 anonKey 变量')
  c.ok(!client.includes('key = serviceRoleKey ?? anonKey'), '匿名回落未移除')
  c.ok(client.includes('游客 anon 兜底已按 P1-2 移除'), '缺 fail-closed 提示')

  const role = read('scripts/setup-migrator-role.sql')
  c.ok(role.includes('GRANT ALL ON TABLES TO service_role;'), 'migrator 默认特权仍带给游客')
  c.ok(!role.includes('GRANT ALL ON TABLES TO anon,'), '游客被重新授权')

  c.ok(fs.existsSync(path.join(SERVER, '..', 'migrations/0043_drop_public_api_roles.sql')), '缺 0043 收权迁移')
  c.ok(fs.existsSync(path.join(SERVER, 'scripts/drop-public-api-roles.sql')), '缺 superuser 删角色脚本')
  const mg = readRootSafe('migrations/0043_drop_public_api_roles.sql')
  c.ok(!/^\s*DROP\s+ROLE\b/im.test(mg), '0043 以 gk_owner 执行，不能含 DROP ROLE 语句')
  c.ok(mg.includes('gk_rest_anon'), '0043 缺前置守卫')
})

function readRootSafe(rel) {
  return fs.readFileSync(path.join(SERVER, '..', rel), 'utf8')
}

export default m
