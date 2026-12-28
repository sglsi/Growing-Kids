// 模块 251：匿名合并与跨表守恒（D-230 / D-340 / GK-QA-24 §3.2 M251）
//
// 证伪目标：
//   · 同名学科 UNIQUE(user_id,name) 撞键导致登录永久失败（D-230）
//   · 改挂引用漏 user_id 条件 / 跨账号脏引用被 ON DELETE SET NULL 清空（D-340）
//   · 合并丢题、串号、悬空 subject_id、重复合并炸库
//
// 方法：在 E1 隔离库（gk_qa）用 pg 造数，直调真实 mergeAnonSubjects（tsc 单编）
//       + supabase-js 连隔离栈 PostgREST，逐表核对守恒，finally 按测试 user_id 清干净。
//
// 契约边界（读 auth.service.ts 定，不臆测）：
//   · mergeAnonSubjects 只做「学科合并 + 6 张引用表的 subject_id 改挂」；
//   · 业务表 user_id 的迁移由 auth.service.migrateAnonymousData 后续遍历
//     MIGRATION_TABLES 完成，不在本函数职责内（本模块不臆测该阶段）。
// ⛔ 只在 E1 运行（qa24-lifecycle 防呆硬闸：非本机立即拒绝）。

import { Module } from '../lib/harness.mjs'
import { assertLocalOnly, adminPg, supabaseAdmin, compileSubjectMerge } from '../lib/qa24-lifecycle.mjs'

const m = new Module('M251', '匿名合并与跨表守恒')

const TAG = 'qa251'
const uid = (s) => `00000000-0000-4000-8000-${String(s).padStart(12, '0')}`
const TARGET = uid(1)
const ANON = uid(2)
const TARGET2 = uid(3)
const ANON2 = uid(4)
const ALL_USERS = [TARGET, ANON, TARGET2, ANON2]

async function wipe() {
  const pg = adminPg()
  await pg.connect()
  try {
    // users 是各业务表的外键根，ON DELETE CASCADE 连带清掉 subjects/timeline_items/...
    await pg.query('delete from users where id = any($1::text[])', [ALL_USERS])
  } finally {
    await pg.end()
  }
}

async function seedUser(pg, id, isAnon) {
  await pg.query(
    'insert into users (id, is_anonymous, expire_at) values ($1, $2, $3)',
    [id, isAnon, isAnon ? '2030-01-01 00:00:00+00' : null],
  )
}
async function seedSubject(pg, id, userId, name) {
  await pg.query('insert into subjects (id, user_id, name) values ($1, $2, $3)', [id, userId, name])
}
async function seedItem(pg, id, userId, subjectId, title) {
  await pg.query(
    "insert into timeline_items (id, user_id, subject_id, kind, title) values ($1, $2, $3, 'question', $4)",
    [id, userId, subjectId, title],
  )
}

m.test('单编：server/src/auth/subject-merge.ts 可独立编译（零 import 契约）', async (c) => {
  assertLocalOnly()
  const mod = compileSubjectMerge()
  c.ok(typeof mod.mergeAnonSubjects === 'function', 'mergeAnonSubjects 未导出')
  c.ok(Array.isArray(mod.SUBJECT_REF_TABLES) && mod.SUBJECT_REF_TABLES.length >= 6, 'SUBJECT_REF_TABLES 引用表清单不完整')
})

m.test('🔴 同名学科合并守恒：不撞 UNIQUE、题目总数守恒、引用全改挂、无悬空 subject_id（D-230/D-340）', async (c) => {
  assertLocalOnly()
  const { mergeAnonSubjects, SUBJECT_REF_TABLES } = compileSubjectMerge()
  const sb = supabaseAdmin()
  const pg = adminPg()
  await wipe()
  await pg.connect()
  try {
    await seedUser(pg, TARGET, false)
    await seedUser(pg, ANON, true)
    // 目标已有「数学」，匿名有同名「数学」+ 异名「英语」
    const tMath = uid(11), aMath = uid(12), aEng = uid(13)
    await seedSubject(pg, tMath, TARGET, '数学')
    await seedSubject(pg, aMath, ANON, '数学')
    await seedSubject(pg, aEng, ANON, '英语')
    // 3 道题：2 道指向匿名数学、1 道指向匿名英语
    await seedItem(pg, uid(21), ANON, aMath, `${TAG}-数学1`)
    await seedItem(pg, uid(22), ANON, aMath, `${TAG}-数学2`)
    await seedItem(pg, uid(23), ANON, aEng, `${TAG}-英语1`)
    // 目标侧已有 1 道题指向目标数学（用于核对总数守恒）
    await seedItem(pg, uid(24), TARGET, tMath, `${TAG}-目标原有`)

    const res = await mergeAnonSubjects(sb, TARGET, ANON)
    c.ok(!res.failed, `合并失败：${res.errors.join('; ')}`)
    c.eq(res.moved, 1, '异名学科「英语」应改挂 1 条到目标账号')

    // 学科：目标侧同名数学只 1 个，英语已迁入，匿名侧学科清空
    const subs = (await pg.query('select id, user_id, name from subjects where user_id = any($1::text[])', [ALL_USERS])).rows
    const names = subs.map((s) => s.name)
    c.eq(names.filter((n) => n === '数学').length, 1, '同名「数学」应只保留 1 个')
    c.ok(names.includes('英语'), '异名「英语」应迁到目标账号')
    c.eq(subs.filter((s) => s.user_id === ANON).length, 0, '匿名学科应全部清空')

    // 引用：原指向匿名数学的 2 题必须改挂目标数学；英语题指向迁入的英语学科
    const items = (await pg.query('select id, user_id, subject_id, title from timeline_items where user_id = any($1::text[])', [ALL_USERS])).rows
    c.eq(items.length, 4, '题目总数必须守恒为 4（目标原有 1 + 匿名 3）')
    const byTitle = new Map(items.map((i) => [i.title, i]))
    c.eq(byTitle.get(`${TAG}-数学1`).subject_id, tMath, '数学1 应改挂目标数学')
    c.eq(byTitle.get(`${TAG}-数学2`).subject_id, tMath, '数学2 应改挂目标数学')
    const engSubject = subs.find((s) => s.name === '英语')
    c.eq(byTitle.get(`${TAG}-英语1`).subject_id, engSubject.id, '英语题应指向迁入目标账号的英语学科')
    // mergeAnonSubjects 只改 subject_id，不改 user_id（user_id 迁移属 auth.service MIGRATION_TABLES 阶段）
    c.eq(items.filter((i) => i.user_id === ANON).length, 3, '本函数不改业务表 user_id（后续迁移阶段负责）')

    // 无悬空 subject_id（6 张引用表，限定本测试造数用户范围，避免扫到基线其它用例的历史数据）
    const validIds = new Set(subs.map((s) => s.id))
    for (const t of SUBJECT_REF_TABLES) {
      const r = await pg.query(
        `select count(*)::int as n from ${t} where user_id = any($1::text[]) and subject_id is not null and subject_id <> all($2::text[])`,
        [ALL_USERS, [...validIds]],
      )
      c.eq(r.rows[0].n, 0, `${t} 存在悬空 subject_id（合并后应全指向有效学科）`)
    }
  } finally {
    try { await pg.end() } catch {}
    await wipe()
  }
}, { ciCore: true })

m.test('🔴 跨账号脏引用保护：正式号的行指向匿名字科时，改挂到同名目标学科而非被 SET NULL（D-340）', async (c) => {
  assertLocalOnly()
  const { mergeAnonSubjects } = compileSubjectMerge()
  const sb = supabaseAdmin()
  const pg = adminPg()
  await wipe()
  await pg.connect()
  try {
    await seedUser(pg, TARGET, false)
    await seedUser(pg, ANON, true)
    const tMath = uid(31), aMath = uid(32)
    await seedSubject(pg, tMath, TARGET, '数学')
    await seedSubject(pg, aMath, ANON, '数学')
    // 正式号自己的题指向匿名数学（生产实测存在的跨账号脏引用）
    await seedItem(pg, uid(33), TARGET, aMath, `${TAG}-脏引用`)

    const res = await mergeAnonSubjects(sb, TARGET, ANON)
    c.ok(!res.failed, `合并失败：${res.errors.join('; ')}`)
    const row = (await pg.query('select subject_id from timeline_items where id=$1', [uid(33)])).rows[0]
    c.eq(row.subject_id, tMath, '跨账号脏引用应改挂同名目标学科，绝不能被 SET NULL 清空归属')
  } finally {
    try { await pg.end() } catch {}
    await wipe()
  }
}, { ciCore: true })

m.test('合并幂等：连续触发 2 次不炸、不重复造学科', async (c) => {
  assertLocalOnly()
  const { mergeAnonSubjects } = compileSubjectMerge()
  const sb = supabaseAdmin()
  const pg = adminPg()
  await wipe()
  await pg.connect()
  try {
    await seedUser(pg, TARGET2, false)
    await seedUser(pg, ANON2, true)
    await seedSubject(pg, uid(41), TARGET2, '物理')
    await seedSubject(pg, uid(42), ANON2, '物理')
    await seedSubject(pg, uid(43), ANON2, '化学')
    await seedItem(pg, uid(44), ANON2, uid(42), `${TAG}-幂等1`)
    await seedItem(pg, uid(45), ANON2, uid(43), `${TAG}-幂等2`)

    const r1 = await mergeAnonSubjects(sb, TARGET2, ANON2)
    const r2 = await mergeAnonSubjects(sb, TARGET2, ANON2)
    c.ok(!r1.failed && !r2.failed, `两次合并均应成功：${r1.errors.join(';')} ${r2.errors.join(';')}`)
    c.eq(r2.moved, 0, '第二次合并应无新学科可迁（幂等）')
    const subs = (await pg.query('select name from subjects where user_id=any($1::text[])', [ALL_USERS])).rows
    c.eq(subs.length, 2, '学科总数应为 物理 + 化学 = 2')
    const items = (await pg.query('select id from timeline_items where user_id=any($1::text[])', [ALL_USERS])).rows
    c.eq(items.length, 2, '题目总数应守恒为 2')
  } finally {
    try { await pg.end() } catch {}
    await wipe()
  }
})

m.test('清理复查：测试用户造数在 E1 隔离库残留 = 0', async (c) => {
  assertLocalOnly()
  const pg = adminPg()
  await pg.connect()
  try {
    const u = (await pg.query('select count(*)::int as n from users where id=any($1::text[])', [ALL_USERS])).rows[0].n
    c.eq(u, 0, 'users 残留非 0')
    const it = (await pg.query('select count(*)::int as n from timeline_items where user_id=any($1::text[])', [ALL_USERS])).rows[0].n
    c.eq(it, 0, 'timeline_items 残留非 0')
  } finally {
    await pg.end()
  }
})

export default m
