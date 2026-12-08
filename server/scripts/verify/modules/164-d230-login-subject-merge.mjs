// 模块 164：D-230 登录时匿名学科必须「按行合并」（不能批量改 user_id）（2026-12-08）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-08 报障：**电脑端微信开发者工具**点登录 → 弹「微信登录失败」。
//
// ── 定因（生产日志 + 库内实据）──────────────────────────────────────────────
//   前端只是把后端 `msg` 原样弹出来，失败发生在服务端迁移匿名数据：
//     `[AuthService] 迁移 subjects（3fe5d251…）失败`
//     `duplicate key value violates unique constraint "subjects_user_id_name_key"`
//     → `400 数据迁移未完成，原数据已保留，请稍后重新登录重试`
//
//   `subjects` 有 `UNIQUE (user_id, name)`；注册时会自动建一批**默认学科**
//   （语文/数学/英语/物理/化学/生物/历史/地理/道法/生活），匿名号与正式号
//   名字一字不差 ⇒ 「一句 update 改 user_id」**必然撞键**。
//   实测该用户：匿名 3fe5d251 与正式 cc6d7b10 各有 10 个同名学科，全部撞。
//
//   ⚠️ 这不是偶发：任何「先在未登录态用过、之后才登录」的账号都会撞，
//      而且**重试永远失败**（每次重试撞同一行）⇒ 用户永久登不进来。
//      旧代码里的 `dedupeSubjects` 排在迁移**之后**，撞键时根本走不到。
//
// ── 修复口径 ────────────────────────────────────────────────────────────────
//   唯一实现 `server/src/auth/subject-merge.ts`：
//     · 目标账号无同名学科 → **单行** update 改挂（逐行，永不撞键）
//     · 目标账号有同名学科 → 先把 6 张引用表的 `subject_id` 改指向目标学科，
//       再删匿名那份（同名默认学科内容等价；先改挂 ⇒ 不留悬挂外键/CASCADE 误删）
//   ⚠️ 必须在其它表 `update user_id` **之前**跑（改挂引用要靠 `.eq('user_id', anonId)` 圈行）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 唯一实现存在 + 引用表清单含全部 6 张（生产实测外键）
//   B ⛔ 禁止对 subjects 走批量 update；两个迁移入口（登录/扫码）都必须走合并函数
//   C 删学科前必须先改挂引用（questions 是 CASCADE，顺序错会连带删题）
//   D 错误日志用 errText（PostgREST 错误不是 Error 实例，只取 .message 是空串）
//   E 文档：D-230 必须在决策日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M164', 'D-230 登录匿名学科按行合并（唯一键冲突）')

const ROOT = path.resolve(process.cwd(), '..')
const MERGE = 'server/src/auth/subject-merge.ts'
const AUTH = 'server/src/auth/auth.service.ts'
const QR = 'server/src/auth/qr-login.service.ts'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

/** 生产实测：这 6 张表的外键指向 subjects.id（漏一张 ⇒ 删行撞外键 / 留悬挂引用） */
const REF_TABLES = [
  'timeline_items',
  'library_docs',
  'memories',
  'questions',
  'materials',
  'documents',
]

/* ==================== A 组：唯一实现 ==================== */

m.test('A1 `subject-merge.ts` 必须存在（唯一实现）', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, MERGE)),
    '🔴 D-230：`server/src/auth/subject-merge.ts` 缺失 —— subjects 有 UNIQUE (user_id, name)，' +
    '批量改 user_id 必撞键，登录会 400 且重试永远失败')
})

m.test('A2 引用表清单必须覆盖全部 6 张（生产实测外键）', (c) => {
  const s = read(MERGE)
  const missing = REF_TABLES.filter((t) => !new RegExp(`['"]${t}['"]`).test(s))
  c.ok(missing.length === 0,
    `🔴 引用改挂清单缺 ${missing.join(', ')} —— 删匿名字科行时会撞外键；` +
    'questions 是 ON DELETE CASCADE，顺序错了会连带删掉题目')
})

m.test('A3 必须「逐行」处理且带同名判断（拿目标账号现有学科建 map）', (c) => {
  const s = read(MERGE)
  c.ok(/byName/.test(s) && /for \(const row of rows\)/.test(s),
    '必须逐行处理：`byName`（目标账号 name → id）+ 按行循环，⛔ 不能对 subjects 批量 update')
  c.ok(/\.eq\('id', row\.id\)[\s\S]{0,120}\.eq\('user_id', anonId\)/.test(s),
    '单行改挂必须同时锁 `id` 与 `user_id`（无 RLS 的库，删除/改挂都要能校出作用行）')
})

m.test('A4 引用改挂 ⛔ 不得加 user_id 条件（会漏掉跨账号脏引用 ⇒ SET NULL 清空归属）', (c) => {
  const s = stripComments(read(MERGE))
  const i = s.indexOf(".update({ subject_id: sameId })")
  c.ok(i > 0, '找不到引用改挂语句（结构变了要同步本断言）')
  const tail = s.slice(i, i + 200)
  c.ok(!/\.eq\('user_id'/.test(tail),
    '🔴 D-230：改挂引用**不能**按 `.eq(\'user_id\', anonId)` 圈行 —— 生产实测正式号自己有 2 条 ' +
    'timeline_items 指向匿名号学科，漏掉它们会在删行时被 ON DELETE SET NULL 静默清空学科归属。' +
    '`subject_id = row.id` 已是强定位，只改 subject_id 一个字段')
})

/* ==================== B 组：两个入口都必须走合并 ==================== */

m.test('B1 登录与扫码两个迁移入口都调用 `mergeAnonSubjects` 且跳过 subjects 批量迁移', (c) => {
  for (const [name, f, tag] of [['登录', AUTH, 'auth'], ['扫码', QR, 'qr-login']]) {
    const s = read(f)
    c.ok(/mergeAnonSubjects\(client, targetUserId, anonId\)/.test(s),
      `🔴 ${name}迁移必须调用 mergeAnonSubjects（否则同名默认学科又会让 ${tag} 登录 400）`)
    c.ok(/if \(table === 'subjects'\) continue/.test(s),
      `🔴 ${name}的批量循环必须跳过 subjects —— 它由合并函数负责`)
  }
})

m.test('B2 ⛔ 两处都不许再对 subjects 批量 update user_id', (c) => {
  const bad = []
  for (const f of [AUTH, QR]) {
    const code = stripComments(read(f))
    // 批量形态：from('subjects').update({ user_id: … }).eq('user_id', anonId)
    if (/from\('subjects'\)\s*\.update\(\s*\{\s*user_id[\s\S]{0,200}\.eq\('user_id', anonId\)/.test(code)) {
      bad.push(f)
    }
  }
  c.ok(bad.length === 0,
    `🔴 D-230：以下文件仍对 subjects 批量改 user_id：${bad.join(', ')}。` +
    '撞 `subjects_user_id_name_key` ⇒ 登录永久 400')
})

/* ==================== C 组：顺序 ==================== */

m.test('C1 合并函数内「改挂引用」必须在「删除学科行」之前', (c) => {
  const s = stripComments(read(MERGE))
  const repoint = s.indexOf('SUBJECT_REF_TABLES')
  const del = s.indexOf(".from('subjects')\n    .delete()")
  const del2 = s.indexOf(".delete()")
  c.ok(repoint > 0, '找不到引用改挂段（结构变了要同步本断言）')
  c.ok(del2 > 0, '找不到删除匿名字科段')
  c.ok(repoint < del2,
    '🔴 D-230：必须先改挂引用再删行 —— questions 的外键是 CASCADE，反序会连带删掉用户的题')
  c.ok(del >= 0 || /delData/.test(s), '删除要有 `.select(\'id\')` 校行数（否则删了 0 行当成功）')
})

m.test('C2 改挂引用失败时不许继续删行', (c) => {
  const s = stripComments(read(MERGE))
  c.ok(/refFailed/.test(s) && /if \(refFailed\)[\s\S]{0,120}continue/.test(s),
    '🔴 引用没全改挂就删行 ⇒ 外键报错或悬挂引用，必须保留匿名行等下次重试补齐')
})

/* ==================== D 组：错误日志口径 ==================== */

m.test('D1 PostgREST 错误必须用 errText 格式化（只取 .message 是空串）', (c) => {
  const s = read(AUTH)
  c.ok(/from '\.\.\/shared\/err-text'/.test(s),
    '登录迁移的错误日志要走共享 errText —— 否则日志里只有 `[auth] 迁移 subjects（…）失败`，' +
    '看不到 `duplicate key … subjects_user_id_name_key`，本次排查就卡在这里')
  c.ok(/errText\(error\)/.test(s), '打日志时把 errText(error) 作为第二个参数（异常详情）')
})

/* ==================== E 组：文档 ==================== */

m.test('E1 决策日志必须记录 D-230', (c) => {
  const s = read(DECISION)
  c.ok(/## D-230/.test(s), '`docs/design/method/decision-log.md` 缺 D-230')
  c.ok(/subjects_user_id_name_key/.test(s),
    'D-230 必须写明约束名（下次有人看到「登录失败」要能一眼认出是唯一键冲突）')
})

export default m
