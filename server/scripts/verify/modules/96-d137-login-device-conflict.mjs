// 模块 96：D-137 首次微信登录撞 users_device_id_key 的回归锁（身份数据红线）
//
// 根因（2026-11-22 iOS 真机）：冷启动 `/api/auth/anonymous` 用 X-Device-Id 建了
// `(is_anonymous=true, open_id=NULL, device_id=D)`；点登录时 openid 是新的，
// `findOrCreateByOpenId` 直接 insert 带 device_id=D，撞 0011 的部分唯一索引，
// PG 原文被透传到「微信登录失败」弹窗。
//
// 锁四条不变量：
//   C1 不再裸 insert：先按 device_id 解析占用者；
//   C2 匿名空壳只能「原地升级」（双条件更新），正式账号绝不改绑 openid；
//   C3 冲突/异常一律中文包装，不暴露 PG duplicate key 原文；
//   C4 迁移后补绑设备，避免老账号下次冷启动又建匿名壳；唯一索引未删。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M96', 'D-137 登录设备唯一键冲突修复')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

m.test('C1 登录建号前先解析设备占用者，不再裸 insert 撞唯一键', (c) => {
  const s = read('server/src/users/users.service.ts')
  const fn = slice(s, 'async findOrCreateByOpenId', 'private async findByOpenId')
  c.ok(fn.includes('await this.findByOpenId(openId)'), '先按 openid 找老账号')
  const iResolve = fn.indexOf('await this.resolveLoginByDevice(openId, deviceId)')
  const iInsert = fn.indexOf('.insert({ open_id: openId')
  c.ok(iResolve > -1 && iInsert > iResolve, '设备解析必须在 insert 之前')
  c.ok(/isUniqueViolation\(error, 'users_device_id_key'\)/.test(fn), 'insert 撞 device 唯一键须走重查路径')
  c.ok(/isUniqueViolation\(error, 'users_open_id_key'\)/.test(fn), '并发同 openid 冲突须按 openid 重查')
  c.ok(fn.includes("throw new BadRequestException('微信登录失败：暂时无法创建账号，请稍后重试')"), '建号失败须中文包装')
  c.ok(!fn.includes('throw new Error(error.message)'), '不得把 PG 原文直接抛出')
})

m.test('C2 匿名壳原地升级；正式账号只解绑设备，绝不覆盖 openid', (c) => {
  const s = read('server/src/users/users.service.ts')
  const fn = slice(s, 'private async resolveLoginByDevice', 'async bindDevice')
  c.ok(fn.includes('if (!holder.is_anonymous || holder.open_id)'), '非匿名或已有 openid 的占用者必须走换绑分支')
  c.ok(fn.includes("update({ device_id: null })") && fn.includes(".eq('device_id', deviceId)"), '旧账号只清 device_id 且带条件更新')
  c.ok(!fn.includes('该设备已绑定其它微信账号'), '思傅已拍板支持自动换绑，不得再留拒绝文案')
  c.ok(fn.includes('return null'), '解绑后须让主流程继续 insert 新 openid')
  c.ok(fn.includes("update({ open_id: openId, is_anonymous: false, expire_at: null })"), '匿名号须原地升级为正式号')
  c.ok(fn.includes(".eq('is_anonymous', true)") && fn.includes(".is('open_id', null)"), '升级必须双条件更新，防并发串号')
  c.ok(fn.includes('await this.findByOpenId(openId)'), '并发升级失败后按 openid 重查同一行')
  c.ok((fn.match(/update\(\{ open_id:/g) || []).length === 1, '全链路只允许一处 openid 写入，杜绝旁路覆盖')
})

m.test('C3 用户可见面不露 PG 唯一约束原文', (c) => {
  const s = read('server/src/users/users.service.ts')
  c.ok(/import \{ BadRequestException, Injectable \}/.test(s), '须用 Nest HTTP 异常回中文消息')
  const fn = slice(s, 'async findOrCreateByOpenId', 'async bindDevice')
  const msgs = [...fn.matchAll(/'(微信登录失败[^']*|该设备[^']*)'/g)].map((x) => x[1])
  c.ok(msgs.length >= 3, `关键分支须各有中文提示（实测 ${msgs.length} 条）`)
  const thrown = [...fn.matchAll(/throw new BadRequestException\('([^']*)'\)/g)].map((x) => x[1])
  c.ok(thrown.length >= 3 && thrown.every((t) => !/duplicate key|users_/.test(t)), '抛给用户的异常不得含 PG 约束原文')
  c.ok(/function isUniqueViolation[\s\S]{0,200}e\.code === '23505'/.test(s), '约束判断只看 23505 + 约束名')
  c.ok(s.includes("isUniqueViolation(error, 'users_open_id_key')"), 'open_id 唯一约束也在识别范围')
  const loginUi = read('src/services/auth.ts')
  c.ok(loginUi.includes("title: '微信登录失败'"), '前端弹窗标题保持原样（只改 content 来源）')
})

m.test('C4 迁移后补绑设备；0011 唯一索引仍在', (c) => {
  const auth = read('server/src/auth/auth.service.ts')
  const qr = read('server/src/auth/qr-login.service.ts')
  c.ok(/migrateAnonymousData\(user\.id, anonymousId, deviceId\)[\s\S]{0,500}transferDevice\(finalUser\.id, deviceId\)/.test(auth),
    '主登录链路：迁移删匿名壳后再补绑/换绑设备')
  c.ok(/migrateAnonymous\(user\.id, anonymousId, deviceId\)[\s\S]{0,400}transferDevice\(user\.id, deviceId\)/.test(qr),
    '扫码链路同口径')
  const svc = read('server/src/users/users.service.ts')
  const transfer = slice(svc, 'async transferDevice', 'findOrCreateByDeviceId')
  c.ok(transfer.includes("if (holder && holder.id !== userId)"), '换绑须识别占用者')
  c.ok(transfer.includes("update({ device_id: null })"), '换绑只清旧账号 device_id')
  const bind = slice(svc, 'async bindDevice', 'async transferDevice')
  c.ok(bind.includes("if (holder && holder.id !== userId) return null"), '补绑本身不得抢别人设备')
  c.ok(bind.includes(".is('device_id', null)"), '补绑只填空设备，不覆盖已有绑定')
  const mig = read('migrations/0011_user_device_id.sql')
  c.ok(/CREATE UNIQUE INDEX IF NOT EXISTS users_device_id_key/.test(mig), '不得删除 0011 唯一索引来「修」冲突')
})

export default m
