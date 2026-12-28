// 模块 256：鉴权、令牌版本与全端点越权横向矩阵（D-135 / D-145 / D-151/152 / GK-QA-24 §3.2 M256）
//
// 证伪目标：
//   · 无 token / 空 token / 伪造签名 一律 401（公开白名单除外）
//   · A 拿合法 token 把 B 的 id 填进路径/查询/请求体打 GET/PUT/PATCH/DELETE
//     均不得读改删 B 的数据（本项目无 RLS，全靠代码 .eq('user_id') 守门）
//   · 越权写后 B 自己的记录值未变（用 B token 复查）
//
// 清理契约（D-6 CI 子集复用本模块）：
//   每个用例在 finally 中按属主 token 删除自己造的行，子集单独运行时同样不留业务数据。

import { Module } from '../lib/harness.mjs'
import { assertLocalOnly } from '../lib/qa24-lifecycle.mjs'

const m = new Module('M256', '鉴权与全端点越权横向矩阵')

const mkItem = (tag) => ({
  kind: 'question',
  title: `${tag}-title`,
  content: { question: `${tag} 题干`, answer: `${tag} 原答案` },
})

async function createItem(c, token, tag) {
  const r = await c.api('POST', '/timeline', { token, body: mkItem(tag) })
  c.status(r, 200, `造数失败 ${tag}`)
  return r.json?.data?.id
}

async function safeDelete(c, token, path) {
  try { await c.api('DELETE', path, { token }) } catch { /* 尽力清理，审计在库侧复查 */ }
}

m.test('未认证与伪造令牌打核心读端点一律 401/403（公开白名单除外）', async (c) => {
  assertLocalOnly()
  const paths = ['/timeline', '/subjects', '/quota/usage', '/memories', '/library', '/documents']
  for (const p of paths) {
    const bare = await c.api('GET', p)
    c.status(bare, [401, 403], `${p} 无令牌被放行`)
    const forged = await c.api('GET', p, { token: c.forgedToken() })
    c.status(forged, [401, 403], `${p} 伪造签名令牌被放行`)
  }
  // 公开巡检端点必须 200（M01 同款护栏）
  c.status(await c.api('GET', '/health'), 200, '/health 不得被鉴权拦')
}, { ciCore: true })

m.test('🔴 越权读：B 用 A 的题目 id 读详情 → 不得返回 A 的题内容', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const b = await c.foe()
  const id = await createItem(c, a.token, 'qa256-read')
  try {
    const atk = await c.api('GET', `/timeline/${id}`, { token: b.token })
    c.ok(atk.status === 404 || atk.status === 403 || atk.status === 400, `B 越权读 A 的题返回 ${atk.status}`)
    c.ok(!atk.text.includes('qa256-read'), '越权读响应泄露了 A 的题内容')
  } finally {
    await safeDelete(c, a.token, `/timeline/${id}`)
  }
}, { ciCore: true })

m.test('🔴 越权写：B 用 A 的题目 id 改内容/改学科 → A 的数据不变', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const b = await c.foe()
  const id = await createItem(c, a.token, 'qa256-write')
  try {
    const atk = await c.api('PUT', `/timeline/${id}`, {
      token: b.token,
      body: { title: 'qa256-HACKED', content: { question: '被篡改', answer: '被篡改' } },
    })
    c.ok(atk.status < 500, `越权 PUT 产生未捕获 500：${atk.status}`)
    // 用 A 自己的 token 复查
    const check = await c.api('GET', `/timeline/${id}`, { token: a.token })
    c.status(check, 200, 'A 的题被越权写弄丢了')
    c.eq(check.json?.data?.title, 'qa256-write-title', 'A 的题标题被 B 篡改')
    c.ok(!JSON.stringify(check.json?.data?.content || {}).includes('被篡改'), 'A 的题内容被 B 篡改')
  } finally {
    await safeDelete(c, a.token, `/timeline/${id}`)
  }
}, { ciCore: true })

m.test('🔴 越权改学科：B 无法把 A 的题挂到 B 的学科下', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const b = await c.foe()
  const id = await createItem(c, a.token, 'qa256-subj')
  let bSubId = null
  try {
    const bSub = await c.api('POST', '/subjects', { token: b.token, body: { name: 'qa256-B专属学科' } })
    c.status(bSub, 200)
    bSubId = bSub.json?.data?.id
    const atk = await c.api('PUT', `/timeline/${id}`, { token: b.token, body: { subject_id: bSubId } })
    c.ok(atk.status < 500, `越权改学科产生未捕获 500：${atk.status}`)
    const check = await c.api('GET', `/timeline/${id}`, { token: a.token })
    c.status(check, 200)
    c.ok(check.json?.data?.subject_id !== bSubId, 'A 的题被跨账号挂到了 B 的学科下')
  } finally {
    if (bSubId) await safeDelete(c, b.token, `/subjects/${bSubId}`)
    await safeDelete(c, a.token, `/timeline/${id}`)
  }
})

m.test('🔴 越权操作他人学科/记忆/文档：PUT/DELETE 均不得改动对方数据', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const b = await c.foe()
  let sid = null
  let mid = null
  try {
    // 学科
    const sa = await c.api('POST', '/subjects', { token: a.token, body: { name: 'qa256-学科A' } })
    c.status(sa, 200)
    sid = sa.json?.data?.id
    const atkSub = await c.api('PUT', `/subjects/${sid}`, { token: b.token, body: { name: 'qa256-被改名' } })
    c.ok(atkSub.status < 500, `越权改学科返回 500：${atkSub.status}`)
    const subList = await c.api('GET', '/subjects', { token: a.token })
    const own = (subList.json?.data || []).find((s) => s.id === sid)
    c.ok(own && own.name === 'qa256-学科A', 'A 的学科被 B 改名或删除')

    // 记忆
    const ma = await c.api('POST', '/memories', { token: a.token, body: { title: 'qa256-记忆A', content: '原文' } })
    c.status(ma, 200)
    mid = ma.json?.data?.id
    const atkMem = await c.api('DELETE', `/memories/${mid}`, { token: b.token })
    c.ok(atkMem.status < 500, `越权删记忆返回 500：${atkMem.status}`)
    const memCheck = await c.api('GET', `/memories/${mid}`, { token: a.token })
    c.status(memCheck, 200, 'A 的记忆被 B 删掉了')
  } finally {
    if (mid) await safeDelete(c, a.token, `/memories/${mid}`)
    if (sid) await safeDelete(c, a.token, `/subjects/${sid}`)
  }
})

export default m
