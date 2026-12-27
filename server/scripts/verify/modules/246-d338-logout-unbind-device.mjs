// 模块 246：D-338 退出登录解绑 device_id（P0 隐私越权 / 数据串号）
//
// ── 触发（思傅 2026-12-26 双真机矩阵 iOS 第 1 项）──────────────────────────────
//   「在微信端退出登录后，题目列表中显示的内容仍然为登录时的内容，新加入内容也会
//    显示在该题目列表中，同时复习本、资料库中的内容在未登录状态下也能看到」。
//   命中矩阵停止条件「隐私异常 / 数据串号」⇒ P0，不进入提审。
//
// ── 根因 ───────────────────────────────────────────────────────────────────────
//   logout() 只 bump token_version + 清本地，未解绑 users.device_id（登录时
//   transferDevice 已把 device_id 绑到正式账号）。退出后本机仍带 X-Device-Id，
//   ensureAuthToken() → /api/auth/anonymous → findOrCreateByDeviceId() 又查回
//   正式账号并签发新令牌 ⇒ UI 显示「未登录」，数据却仍是登录账号的。
//
// ── 口径（D-338，思傅拍板「后端退出时解绑 device_id」）─────────────────────────
//   controller 透传 req.deviceId；authService.logout 在 bumpTokenVersion 之后调
//   usersService.unbindDevice(userId, deviceId)，条件更新只置 device_id=null，
//   openid / token_version / 全部业务数据不动。退出后匿名引导走新建匿名号，
//   重新微信登录按 openid 找回正式账号并 transferDevice 重新绑定，匿名期间
//   录入的数据由 migrateAnonymousData 迁移回去。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M246', 'D-338 退出登录解绑 device_id（隐私越权修复）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const CTRL = 'server/src/auth/auth.controller.ts'
const AUTH = 'server/src/auth/auth.service.ts'
const USERS = 'server/src/users/users.service.ts'
const DECISION = 'docs/design/method/decision-log.md'

m.test('A1 controller 透传 req.deviceId 给 logout', (c) => {
  const s = read(CTRL)
  c.ok(/async logout\(@Req\(\) req: RequestWithUser\)/.test(s), 'logout 签名不变')
  c.ok(/this\.authService\.logout\(req\.userId, req\.deviceId\)/.test(s),
    '必须把 req.deviceId 透传给 authService.logout，否则解绑条件缺设备锚点')
})

m.test('A2 authService.logout 先 bump 版本再解绑 device_id', (c) => {
  const s = read(AUTH)
  const fn = s.slice(s.indexOf('async logout('), s.indexOf('async logout(') + 600)
  c.ok(/async logout\(userId\?: string, deviceId\?: string\)/.test(fn), 'logout 须接受 deviceId')
  c.ok(fn.includes('bumpTokenVersion(userId)'), '保留 D-152 令牌版本吊销')
  const iBump = fn.indexOf('bumpTokenVersion(userId)')
  const iUnbind = fn.indexOf('unbindDevice(userId, deviceId)')
  c.ok(iUnbind > iBump, '解绑须在 bump 之后（同一次退出闭环）')
})

m.test('A3 usersService.unbindDevice 只清 device_id 锚点，不动 openid/数据', (c) => {
  const s = read(USERS)
  const start = s.indexOf('async unbindDevice(')
  const fn = s.slice(start, s.indexOf('async findOrCreateByOpenId(', start))
  const body = fn.slice(fn.indexOf('if (!userId'), fn.indexOf('console.warn'))
  c.ok(body.includes('.update({ device_id: null })'), '只置 device_id=null')
  c.ok(body.includes(".eq('id', userId)") && body.includes(".eq('device_id', deviceId)"),
    '须按 (id, device_id) 双条件更新，防并发误清别人刚接管的设备')
  c.ok(!/open_id/.test(body) && !/\.delete\(/.test(body),
    '⛔ 不得动 openid 或删号：退出后数据仍保留在账号里，重新登录可恢复')
})

m.test('C1 台账 D-338 在场', (c) => {
  c.ok(/## D-338/.test(read(DECISION)), 'decision-log 须有 D-338 条目')
})

export default m
