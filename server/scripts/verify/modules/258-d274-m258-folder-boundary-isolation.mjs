// 模块 258：资料库/我的文档/记忆目录边界与两表隔离（D-274 / GK-QA-24 §3.2 M258）
//
// 证伪目标：
//   · 文件夹移动到自身 / 自身子目录（成环）→ 拒绝且不产生循环父子指针（否则前端 folderPathOf 死循环）
//   · folder_id 填他人文件夹 id → 拒绝（owned 校验，无 RLS）
//   · 批量删除混入他人 id / 不存在 id → 只删本人、不泄露/不动他人数据
//   · library_docs（资料库）与 documents（我的文档）操作互不影响对方表（D-274 ⛔ 两表合并红线）
//
// 方法：E1 隔离栈 API 造文件夹/删文件 + pg 造文档与只读核对，finally 按 user_id 清干净。
// ⛔ 只在 E1 运行（qa24-lifecycle 防呆硬闸：非本机立即拒绝）。

import { Module } from '../lib/harness.mjs'
import { assertLocalOnly, adminPg } from '../lib/qa24-lifecycle.mjs'

const m = new Module('M258', '目录边界与两表隔离')

m.test('目录成环防护：移动到自身 / 自身子目录被拒，且父子指针不产生环', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const mk = async (name, parent_id = null) => {
    const r = await c.api('POST', '/library/folders', { token: id.token, body: { name, parent_id } })
    c.status(r, 200, `建文件夹失败：${r.text.slice(0, 200)}`)
    return r.json.data.id
  }
  const a = await mk('QA258-A', null)
  const b = await mk('QA258-B', a)
  const d = await mk('QA258-C', b)

  const self = await c.api('PATCH', `/library/folders/${a}`, { token: id.token, body: { parent_id: a } })
  c.status(self, 400, '移动到自身应 400')
  const cycle = await c.api('PATCH', `/library/folders/${a}`, { token: id.token, body: { parent_id: d } })
  c.status(cycle, 400, '移动到自身子目录应 400')

  const list = await c.api('GET', '/library/folders', { token: id.token })
  c.status(list, 200)
  const byId = new Map((list.json.data || []).map((f) => [f.id, f]))
  c.eq(byId.get(a)?.parent_id, null, '成环被拒后 A 的 parent_id 不应改变')
  c.eq(byId.get(b)?.parent_id, a, 'B 仍应挂在 A 下')
  c.eq(byId.get(d)?.parent_id, b, 'C 仍应挂在 B 下')
})

m.test('越权文件夹：改他人文件夹 / 以他人文件夹为父建目录均被拒（404）', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const foe = await c.foe()
  const mk = async (token, name, parent_id = null) => {
    const r = await c.api('POST', '/library/folders', { token, body: { name, parent_id } })
    return r
  }
  const foeFolder = await mk(foe.token, 'QA258-FOE')
  c.status(foeFolder, 200)
  const foeId = foeFolder.json.data.id

  const patch = await c.api('PATCH', `/library/folders/${foeId}`, { token: id.token, body: { name: 'HACK' } })
  c.status(patch, 404, '越权改他人文件夹应 404')
  const child = await mk(id.token, 'QA258-CHILD', foeId)
  c.status(child, 404, '以他人文件夹为父建目录应 404')
  const asParent = await c.api('PATCH', '/library/folders/' + (await mk(id.token, 'QA258-OWN')).json.data.id, {
    token: id.token, body: { parent_id: foeId },
  })
  c.ok(asParent.status >= 400 && asParent.status < 500, `移动到他人文件夹下应被拒，实际 ${asParent.status}`)
  c.ok(!/HACK|QA258-FOE/.test(asParent.text), '拒绝信息不得泄露他人文件夹名')
})

m.test('批量删除混入他人 id / 不存在 id：只删本人、他人数据不动', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const foe = await c.foe()
  const pg = adminPg()
  await pg.connect()
  const own = ['00000000-0000-4000-8040-000000000001', '00000000-0000-4000-8040-000000000002']
  const theirs = ['00000000-0000-4000-8040-000000000003']
  try {
    for (const did of own) {
      await pg.query(
        "insert into library_docs (id, user_id, name, file_key) values ($1, $2, $3, 'qa258/key')",
        [did, id.userId, `QA258-own-${did.slice(-2)}`],
      )
    }
    await pg.query(
      "insert into library_docs (id, user_id, name, file_key) values ($1, $2, 'QA258-foe', 'qa258/foe')",
      [theirs[0], foe.userId],
    )
    const r = await c.api('POST', '/library/batch-delete', {
      token: id.token, body: { ids: [...own, ...theirs, '00000000-0000-4000-8040-999999999999'] },
    })
    c.status(r, 200, `批量删除失败：${r.text.slice(0, 200)}`)
    c.eq(r.json?.data?.removed, 2, '只应删除本人的 2 条')
    const foeRows = await pg.query('select count(*)::int as n from library_docs where id = $1', [theirs[0]])
    c.eq(foeRows.rows[0].n, 1, '他人资料被动了')
  } finally {
    await pg.query('delete from library_docs where id = any($1::text[])', [[...own, ...theirs]])
    await pg.end()
  }
})

m.test('两表隔离（D-274）：同名单内容跨库操作互不污染 library_docs 与 documents', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const pg = adminPg()
  await pg.connect()
  const libId = '00000000-0000-4000-8041-000000000001'
  const docId = '00000000-0000-4000-8041-000000000002'
  try {
    await pg.query(
      "insert into library_docs (id, user_id, name, file_key) values ($1, $2, 'QA258-SAME', 'qa258/same')",
      [libId, id.userId],
    )
    await pg.query(
      "insert into documents (id, user_id, title, type, file_key) values ($1, $2, 'QA258-SAME', 'pdf', 'qa258/same')",
      [docId, id.userId],
    )
    // 通过 documents 删除文档，不应碰到 library_docs
    const r = await c.api('POST', '/documents/batch-delete', { token: id.token, body: { ids: [docId] } })
    c.status(r, 200)
    c.eq(r.json?.data?.removed, 1, '应删掉 1 条我的文档')
    const libRows = await pg.query('select count(*)::int as n from library_docs where id = $1', [libId])
    c.eq(libRows.rows[0].n, 1, '删 documents 误伤了 library_docs（D-274 红线）')
  } finally {
    await pg.query('delete from library_docs where id = $1', [libId])
    await pg.query('delete from documents where id = $1', [docId])
    await pg.end()
  }
})

export default m
