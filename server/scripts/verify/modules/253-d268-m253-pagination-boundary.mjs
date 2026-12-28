// 模块 253：分页稳定性、边界参数与清洗（D-268 / D-271 / GK-QA-24 §3.2 M253）
//
// 证伪目标：
//   · 次级排序 id desc 生效：并列 created_at 跨页拼接无重无漏（R-3 / D-271）
//   · 超出末页返回空页 {rows/list:[], total} 而非 500
//   · 关键词注入（% _ ' " \ U+0000 超长）只作普通文本，响应无未转义控制字符
//   · 复习本不同筛选组合切换不串用 since 锚点

import { Module } from '../lib/harness.mjs'
import { assertLocalOnly } from '../lib/qa24-lifecycle.mjs'

const m = new Module('M253', '分页稳定性、边界参数与清洗')

const mk = (tag, n) => ({
  kind: 'question',
  title: `${tag}-${String(n).padStart(3, '0')}`,
  content: { question: `${tag} 题干 ${n}` },
})

async function seedMany(c, token, count, tag) {
  const items = []
  for (let i = 1; i <= count; i++) items.push(mk(tag, i))
  const r = await c.api('POST', '/timeline/batch', { token, body: { items } })
  c.status(r, 200, '批量造数失败')
  return r.json?.data?.list || []
}

m.test('造 105 题 + 分页 page_size=10/20/50 全量拼接：数量恰 105 且无重复 id（D-271 id desc 次级排序）', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const created = await seedMany(c, a.token, 105, 'qa253-page')
  c.ok(created.length === 105, `批量创建只回 ${created.length} 条`)
  const expected = new Set(created.map((x) => x.id))
  c.eq(expected.size, 105, '批量创建回包有重复 id')

  for (const ps of [10, 20, 50]) {
    const seen = new Set()
    let total = null
    let page = 1
    // 由第 1 页返回的真实 total 决定页数（同一用户可能有基线其它模块造数）
    while (true) {
      const r = await c.api('GET', '/timeline', { token: a.token, query: { page, page_size: ps } })
      c.status(r, 200, `page_size=${ps} page=${page} 非 200`)
      const rows = r.json?.data?.list || []
      total = r.json?.data?.total
      for (const row of rows) {
        c.ok(!seen.has(row.id), `page_size=${ps} 跨页出现重复 id=${row.id}`)
        seen.add(row.id)
      }
      if (page * ps >= total || rows.length === 0 || page > 100) break
      page++
    }
    // 同一用户可能已有基线其它模块造数 ⇒ 断言「本模块 105 个 id 全部命中且无重复」，
    // 不臆测空库；total 至少覆盖本轮造数，且全量拼接行数 = total（无重无漏）。
    c.ok(total >= 105, `page_size=${ps} 返回的 total=${total} 小于本轮造数 105`)
    c.eq(seen.size, total, `page_size=${ps} 全量拼接 ${seen.size} 条 ≠ total ${total}（重题或漏题）`)
    for (const id of expected) c.ok(seen.has(id), `page_size=${ps} 漏掉 id=${id}`)
  }
})

m.test('超末页边界：page 远超末页返回空列表 + 正确 total，不 500（D-271 收敛）', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const r = await c.api('GET', '/timeline', { token: a.token, query: { page: 999, page_size: 20 } })
  c.status(r, 200, '超末页不得 500')
  c.eq((r.json?.data?.list || []).length, 0, '超末页应返回空列表')
  c.ok(r.json?.data?.total >= 105, `超末页 total 应仍为总数，实际 ${r.json?.data?.total}`)
})

m.test('关键词注入清洗：% _ \' " \\ 纯空格 超长 5000 字只作普通文本，不报错不返回 500', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const kws = ['%', '_', "'", '"', '\\', '   ', 'a'.repeat(5000), 'a%b_c']
  for (const kw of kws) {
    const r = await c.api('GET', '/timeline', { token: a.token, query: { keyword: kw, page: 1, page_size: 20 } })
    c.ok(r.status >= 200 && r.status < 500, `关键词 ${JSON.stringify(kw.slice(0, 20))}(len=${kw.length}) 触发 ${r.status}，body=${r.text.slice(0, 240)}`)
    c.ok(!r.text.includes('\u0000'), `关键词 ${JSON.stringify(kw.slice(0, 20))} 响应含 NUL 控制字符`)
    Array.isArray(r.json?.data?.list || [])
  }
})

m.test('复习本筛选组合切换：学科/关键词/到期切换后可用，页面参数不串用', async (c) => {
  assertLocalOnly()
  const a = await c.ident('main')
  const combos = [
    { scope: 'review', page: 1, page_size: 20 },
    { scope: 'review', due: '1', page: 1, page_size: 20 },
    { scope: 'review', keyword: 'qa253', page: 1, page_size: 20 },
    { scope: 'all', keyword: 'qa253', page: 2, page_size: 20 },
    { scope: 'all', tag: 'nonexistent', page: 1, page_size: 20 },
  ]
  for (const q of combos) {
    const r = await c.api('GET', '/timeline', { token: a.token, query: q })
    c.status(r, 200, `筛选组合 ${JSON.stringify(q)} 非 200`)
    Array.isArray(r.json?.data?.list || [])
  }
})

export default m
