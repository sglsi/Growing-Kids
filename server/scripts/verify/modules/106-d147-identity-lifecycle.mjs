// 模块 106：D-147 身份生命周期（匿名滑续期 / 迁移全表 / 失败保留匿名号）
//
// 思傅 2026-11-23 追问：「后续可能出现的用户账户登录不进去，或登录进去后
// 数据不能使用的问题，就像今天的 iOS 测试机一样」。
//
// 查出来的两条确定性定时炸弹：
//   ① 匿名 expire_at 只在 /api/auth/anonymous 的 find 分支续期；日常带令牌
//      请求走 loadUser() 只 findById ⇒ 活跃用户第 30 天照样被判过期 ⇒ 401，
//      换牌时账号可能已被 maintenance 清掉 ⇒ 数据永久丢失。
//   ② 登录/扫码迁移只搬 subjects/timeline_items/library_docs/documents 4 张表，
//      而库里带 user_id 的表近 20 张；搬完就删匿名壳 ⇒ 记忆/复习/文件夹
//      随匿名号一起消失 ⇒ 用户「登录成功但什么都没有」。
//
// 本模块锁五条不变量（静态门禁，与 M28/M96/M97/M105 同形态）：
//   C1 两条迁移链路共用同一份表清单，不许再各写 4 表字面量；
//   C2 用户直接可见的表全部纳入（记忆/媒体/复习事件/文件夹/题库/材料）；
//   C3 核心表迁移失败 ⇒ 抛错且**不删匿名号**（重试幂等）；
//   C4 带令牌的日常请求也滑续匿名 expire_at，且临近到期才写库；
//   C5 不迁移的缓存/唯一键/派生表 stayed out，避免撞约束拖垮整批。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M106', 'D-147 身份生命周期：匿名滑续期 / 迁移全表 / 失败保留数据')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const count = (s, sub) => s.split(sub).length - 1

m.test('C1 两条迁移链路共用同一份表清单', (c) => {
  const tables = read('server/src/auth/migration-tables.ts')
  const login = read('server/src/auth/auth.service.ts')
  const qr = read('server/src/auth/qr-login.service.ts')
  c.ok(/export const MIGRATION_TABLES/.test(tables), '必须导出统一清单')
  c.ok(/export function emptyMigrationCounts/.test(tables), '必须显式置 0，避免新增表 += 得 NaN')
  for (const [name, src] of [['auth.service', login], ['qr-login.service', qr]]) {
    c.ok(/\bMIGRATION_TABLES\b/.test(src), `${name} 必须用统一清单`)
    c.ok(!/\['subjects', 'timeline_items', 'library_docs', 'documents'\]/.test(src), `${name} 不许再写 4 表字面量`)
  }
})

m.test('C2 用户可见数据全部纳入迁移', (c) => {
  const tables = read('server/src/auth/migration-tables.ts')
  for (const t of ['subjects', 'timeline_items', 'library_docs', 'documents',
    'memories', 'memory_media', 'review_events',
    'library_folders', 'document_folders', 'questions', 'materials']) {
    c.ok(new RegExp(`'${t}'`).test(tables), `清单必须包含 ${t}`)
  }
  const login = read('server/src/auth/auth.service.ts')
  const qr = read('server/src/auth/qr-login.service.ts')
  c.ok(/for \(const table of MIGRATION_TABLES\)/.test(login), '登录链路逐表迁移')
  c.ok(/for \(const table of MIGRATION_TABLES\)/.test(qr), '扫码授权链路同样逐表迁移')
})

m.test('C3 核心表失败 ⇒ 保留匿名号，不许偷偷删数据', (c) => {
  for (const [name, f] of [['登录', 'server/src/auth/auth.service.ts'],
    ['扫码', 'server/src/auth/qr-login.service.ts']]) {
    const src = read(f)
    c.ok(/isCoreMigrationTable\(table\)/.test(src), `${name}：必须区分核心表与渐进增强表`)
    c.ok(/coreFailed = true/.test(src), `${name}：核心表失败要置标志`)
    c.ok(/if \(coreFailed\)/.test(src), `${name}：失败后必须有明确分支`)
    c.ok(/throw new BadRequestException\('数据迁移未完成，原数据已保留/.test(src), `${name}：失败要如实抛错，让前端重试`)
    const throwAt = src.indexOf("throw new BadRequestException('数据迁移未完成")
    const removeAt = src.indexOf('removeByIds([...anonIds])')
    c.ok(throwAt > 0 && removeAt > throwAt, `${name}：🔴 抛错必须发生在删除匿名号之前`)
  }
  const types = read('server/src/auth/auth.types.ts')
  c.ok(/migrated: MigrationCounts/.test(types), 'migrated 返回类型要跟着扩展')
})

m.test('C4 日常带令牌请求也滑续匿名身份', (c) => {
  const users = read('server/src/users/users.service.ts')
  const uc = read('server/src/shared/user-context.ts')
  c.ok(/async renewAnonymousExpiry\(/.test(users), 'UsersService 必须有匿名滑续期方法')
  c.ok(/7 \* 24 \* 3600_000/.test(users), '只在剩余不足 7 天时写库，避免每请求一次写')
  c.ok(/exp > Date\.now\(\) \+ thresholdMs/.test(users), '未临近到期直接返回，不加数据库写压力')
  c.ok(/if \(upErr \|\| !renewed\)[\s\S]{0,160}return u/.test(users), '续期失败只记日志、不阻断请求')
  c.ok(/this\.usersService\.renewAnonymousExpiry\(id\)/.test(uc), 'loadUser 必须调用滑续期')
  c.ok(/else if \(found\.is_anonymous && found\.expire_at\)/.test(uc), '缓存命中也要在临近到期时回查')
})

m.test('C5 缓存/唯一键/派生表 stayed out', (c) => {
  const tables = read('server/src/auth/migration-tables.ts')
  const notMigrated = read('server/src/auth/migration-tables.ts')
  for (const t of ['user_quota', 'question_inline_done', 'doc_convert_done', 'netdisk_files',
    'answer_cache', 'async_jobs', 'question_objects', 'question_figures', 'question_inline_figures']) {
    c.ok(new RegExp(`'${t}'`).test(notMigrated), `${t} 必须在 NOT_MIGRATED_TABLES 中（提醒后来人别顺手加）`)
  }
  c.ok(/export const NOT_MIGRATED_TABLES/.test(tables), '不迁移清单必须是显式常量，不能只写在注释里')
  c.ok(/CORE_MIGRATION_TABLES/.test(tables) && /EXTRA_MIGRATION_TABLES/.test(tables), '核心/增强分两层，新增表不阻断登录')
})

export default m
