#!/usr/bin/env node
/**
 * 生成 CI 测试库用的 service_role JWT（HS256，纯 Node crypto，无外部依赖）。
 * ------------------------------------------------------------------
 * jwt-secret 必须与 PostgREST 配置里的 jwt-secret 完全一致，
 * 且口调用 CI 一次性测试容器的固定公开值（库随作业销毁，⛔ 不是生产密钥）。
 *
 * 用法：node ci-make-jwt.mjs <jwt-secret>
 * 输出：单行 JWT 到 stdout
 */
import crypto from 'node:crypto'

const secret = process.argv[2]
if (!secret) {
  console.error('用法：node ci-make-jwt.mjs <jwt-secret>')
  process.exit(1)
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const h = b64({ alg: 'HS256', typ: 'JWT' })
const p = b64({ role: 'service_role', iss: 'supabase', iat: now, exp: now + 3600 })
const sig = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url')
process.stdout.write(`${h}.${p}.${sig}`)
