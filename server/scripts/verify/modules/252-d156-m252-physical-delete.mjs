// 模块 252：物理删除、批量删除与幂等（D-156 / GK-QA-24 §3.2 M252）
//
// 证伪目标：
//   · 删除即物理删除（⛔ 软删/重造回收站，D-156）
//   · batch-delete 混入不存在 id / 他人 id / 重复 id 不误删他人、不 500
//   · 删除后列表/详情/复习本/搜索/汇总候选 5 处一致查不到（R-5）
//   · 越权他人 id 绝不被删、响应不泄露他人题内容

import { Module } from '../lib/harness.mjs'
import { assertLocalOnly } from '../lib/qa24-lifecycle.mjs'

const m = new Module('M252', '物理删除、批量删除与幂等')

const mk = (tag, n) => ({
  kind: 'question',
  title: `${tag}-${n}`,
  content: { question: `${tag} 题 ${n}`, answer: `答案 ${n}` },
})

async function createOne(c, token, tag, n) {
  const r = await c.api('POST', '/timeline', { token, body: mk(tag, n) })
  c.status(r, 200, `造数失败 ${tag}-${n}`)
  return r.json?.data?.id
}

m.test('单删 1 题：详情 404、列表不再出现、total 减 1（D-156 物理删除）', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const before = await c.api('GET', '/timeline', { token: a.token, query: { page: 1, page_size: 20 } })
  c.status(before, 200)
  const id = await createOne(c, a.token, 'qa252-single', 1)
  const afterAdd = await c.api('GET', '/timeline', { token: a.token, query: { page: 1, page_size: 20 } })
  c.eq(afterAdd.json?.data?.total, before.json?.data?.total + 1, '新增后 total 应 +1')

  const del = await c.api('DELETE', `/timeline/${id}`, { token: a.token })
  c.status(del, 200, '单删应 200')
  const detail = await c.api('GET', `/timeline/${id}`, { token: a.token })
  c.status(detail, [404, 400], '物理删除后详情应 404/约定码，不得仍可访问')
  const afterDel = await c.api('GET', '/timeline', { token: a.token, query: { page: 1, page_size: 20 } })
  c.eq(afterDel.json?.data?.total, before.json?.data?.total, '删除后 total 应回到原值')
  c.ok(!(afterDel.json?.data?.list || []).some((x) => x.id === id), '列表仍出现已删题')
})

m.test('🔴 batch-delete 混入不存在/他人/重复 id：只删本人有效题，他人题绝不被删且响应不泄露内容', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const b = await c.foe()
  const mine = []
  for (let i = 1; i <= 4; i++) mine.push(await createOne(c, a.token, 'qa252-batch', i))
  const theirs = await createOne(c, b.token, 'qa252-foe', 9)

  const ids = [
    ...mine,
    mine[0],                              // 重复 id
    'ffffffff-ffff-4fff-8fff-ffffffffffff', // 不存在 id
    theirs,                               // 他人 id
  ]
  const del = await c.api('POST', '/timeline/batch-delete', { token: a.token, body: { ids } })
  c.status(del, 200, 'batch-delete 混入脏 id 不得 500')
  const text = JSON.stringify(del.json || {})
  c.ok(!text.includes('qa252-foe'), '响应泄露了他人题内容')

  // 本人 4 题全删
  const aList = await c.api('GET', '/timeline', { token: a.token, query: { page: 1, page_size: 50 } })
  const aIds = (aList.json?.data?.list || []).map((x) => x.id)
  for (const id of mine) c.ok(!aIds.includes(id), `${id} 未被删除`)

  // 他人题完好（用 B 自己的 token 复查）
  const bDetail = await c.api('GET', `/timeline/${theirs}`, { token: b.token })
  c.status(bDetail, 200, '他人题被误删了！')
  c.eq(bDetail.json?.data?.title, 'qa252-foe-9', '他人题内容被改动')
})

m.test('删除已删 id 重放：不返回未捕获 500，按现行契约明确结果', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const id = await createOne(c, a.token, 'qa252-replay', 1)
  c.status(await c.api('DELETE', `/timeline/${id}`, { token: a.token }), 200)
  const replay = await c.api('DELETE', `/timeline/${id}`, { token: a.token })
  c.ok(replay.status >= 200 && replay.status < 500, `重放删除返回异常状态 ${replay.status}`)
  const batchReplay = await c.api('POST', '/timeline/batch-delete', { token: a.token, body: { ids: [id] } })
  c.status(batchReplay, 200, 'batch-delete 重放已删 id 不得 500')
})

m.test('🔴 越权单删他人题：B 删 A 的题 → A 的数据仍在', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const b = await c.foe()
  const id = await createOne(c, a.token, 'qa252-idor', 1)
  const atk = await c.api('DELETE', `/timeline/${id}`, { token: b.token })
  c.ok(atk.status < 500, `越权单删产生未捕获 500：${atk.status}`)
  const check = await c.api('GET', `/timeline/${id}`, { token: a.token })
  c.status(check, 200, 'A 的题被 B 删掉了（越权物理删除）')
})

export default m
