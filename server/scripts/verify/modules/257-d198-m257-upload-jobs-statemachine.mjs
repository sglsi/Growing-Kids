// 模块 257：上传魔数/dedup 与异步 Jobs 状态机（D-198 / D-199 / GK-QA-24 §3.2 M257）
//
// 证伪目标：
//   · 伪装扩展名（txt 改名 .png）、0 字节文件 → 魔数校验拒绝，错误信息人类可读
//   · purpose=save 落库、attach 不建条目、同文件重复上传命中 #121 去重（不重复建条目/不虚增 ref_count）
//   · /api/jobs 提交 202、非法类型 400、未登录 401、越权/不存在 404（不区分存在与否）
//   · 状态只沿 pending/running → done/failed 收敛，终态不回跳；20 并发 GET 一致；DELETE 清理
//
// 方法：E1 隔离栈真实调用，不依赖 OCR 侧车（用无效图片 URL 让任务走失败收敛分支）。
// ⛔ 只在 E1 运行（qa24-lifecycle 防呆硬闸：非本机立即拒绝）。

import { Module } from '../lib/harness.mjs'
import { assertLocalOnly, adminPg } from '../lib/qa24-lifecycle.mjs'

const m = new Module('M257', '上传校验与异步 Jobs 状态机')

async function uploadBuf(c, token, buf, name, purpose) {
  const form = new FormData()
  form.append('file', new Blob([buf], { type: 'image/png' }), name)
  if (purpose) form.append('purpose', purpose)
  return c.api('POST', '/upload', { token, form, timeout: 60000 })
}

async function makePng(c, token, seed) {
  const sharp = (await import('sharp')).default
  const buf = await sharp(Buffer.from(
    `<svg width="80" height="50"><rect width="100%" height="100%" fill="white"/>`
    + `<rect x="8" y="${6 + (seed % 6) * 5}" width="50" height="5" fill="black"/></svg>`,
  )).png().toBuffer()
  return { buf, res: await uploadBuf(c, token, buf, `qa257-${seed}.png`, 'attach') }
}

m.test('上传魔数校验：伪装 .png（实为文本）、0 字节 → 400 且文案可读', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const fake = await uploadBuf(c, id.token, Buffer.from('hello not an image at all'), 'evil.png', 'attach')
  c.status(fake, 400, '伪装扩展名应被魔数校验拒绝')
  c.ok(/不支持的文件类型/.test(fake.json?.msg || ''), `错误信息不可读：${fake.json?.msg}`)

  const zero = await uploadBuf(c, id.token, Buffer.alloc(0), 'empty.png', 'attach')
  c.ok(zero.status >= 400 && zero.status < 500, `0 字节文件应 4xx，实际 ${zero.status}`)
})

m.test('purpose 语义与 #121 同文件去重：save 落库、attach 不建条目、重复 save 不重复建条目', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const pg = adminPg()
  await pg.connect()
  try {
    const { buf, res: att } = await makePng(c, id.token, 1)
    c.status(att, 200, `attach 上传失败：${att.text.slice(0, 200)}`)
    c.ok(!att.json?.data?.timeline_id, 'attach 不应建 timeline 条目')
    const before = await pg.query('select count(*)::int as n from timeline_items where user_id=$1', [id.userId])

    const s1 = await uploadBuf(c, id.token, buf, 'same.png', 'save')
    c.status(s1, 200)
    c.ok(!!s1.json?.data?.timeline_id, 'save 应建 timeline 条目')
    const s2 = await uploadBuf(c, id.token, buf, 'same.png', 'save')
    c.status(s2, 200)
    c.ok(s2.json?.data?.duplicated === true && s2.json?.data?.deduped === true, `同文件重复上传应命中去重：${JSON.stringify(s2.json?.data).slice(0, 200)}`)
    c.eq(s2.json?.data?.timeline_id, s1.json?.data?.timeline_id, '去重应复用同一条目 id')

    const after = await pg.query('select count(*)::int as n from timeline_items where user_id=$1', [id.userId])
    c.eq(after.rows[0].n - before.rows[0].n, 1, '重复 save 只应新增 1 条业务条目')
  } finally {
    await pg.query('delete from timeline_items where user_id = $1', [id.userId])
    await pg.end()
  }
})

m.test('Jobs 契约：非法类型 400 / 未登录 401 / 提交 202 / 越权与不存在 404 / DELETE 清理', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const foe = await c.foe()

  const bad = await c.api('POST', '/jobs', { token: id.token, body: { type: 'not-a-job' } })
  c.status(bad, 400)
  const noAuth = await c.api('POST', '/jobs', { body: { type: 'ocr-page', params: {} } })
  c.status(noAuth, 401)

  const sub = await c.api('POST', '/jobs', {
    token: id.token,
    body: { type: 'ocr-page', params: { image_url: 'https://invalid.example.com/qa257.png' } },
  })
  c.status(sub, 202, '提交任务应 202 Accepted')
  const jobId = sub.json?.data?.id
  c.ok(!!jobId, '未返回任务 id')
  c.ok(['pending', 'running'].includes(sub.json?.data?.status), `初始状态异常：${sub.json?.data?.status}`)

  const own = await c.api('GET', `/jobs/${jobId}`, { token: id.token })
  c.status(own, 200)
  const other = await c.api('GET', `/jobs/${jobId}`, { token: foe.token })
  c.status(other, 404, '越权读他人任务应 404')
  const missing = await c.api('GET', '/jobs/00000000-0000-4000-8000-999999999999', { token: id.token })
  c.status(missing, 404, '不存在任务应 404')

  // 20 并发 GET 同一 job：一致且不 500
  const parallel = await Promise.all(Array.from({ length: 20 }, () => c.api('GET', `/jobs/${jobId}`, { token: id.token })))
  for (const r of parallel) {
    c.status(r, 200)
    c.eq(r.json?.data?.id, jobId, '并发查询返回了不同任务')
  }

  const del = await c.api('DELETE', `/jobs/${jobId}`, { token: id.token })
  c.status(del, 200)
  const afterDel = await c.api('GET', `/jobs/${jobId}`, { token: id.token })
  c.status(afterDel, 404, '删除后应 404')
})

m.test('Jobs 状态机收敛：无侧车时走到 failed 终态，终态后不回跳', async (c) => {
  assertLocalOnly()
  const id = await c.ident('job-converge')
  const sub = await c.api('POST', '/jobs', {
    token: id.token,
    body: { type: 'ocr-page', params: { image_url: 'https://invalid.example.com/qa257-no-sidecar.png' } },
  })
  c.status(sub, 202)
  const jobId = sub.json?.data?.id
  const seen = []
  const deadline = Date.now() + 20000
  let last = null
  while (Date.now() < deadline) {
    const r = await c.api('GET', `/jobs/${jobId}`, { token: id.token })
    if (r.status !== 200) break
    last = r.json?.data
    seen.push(last.status)
    if (last.status === 'done' || last.status === 'failed') break
    await new Promise((r2) => setTimeout(r2, 400))
  }
  c.ok(!!last, '任务从未返回结果')
  c.ok(['done', 'failed'].includes(last.status), `任务未收敛到终态：status=${last.status} 轨迹=${seen.join('→')}`)
  // 合法状态机流转：pending/running 只能到 done/failed，不得出现其它态
  for (const s of seen) c.ok(['pending', 'running', 'done', 'failed'].includes(s), `非法任务状态：${s}`)
  if (last.status === 'failed') {
    c.ok(typeof last.error === 'string' || typeof last.stage === 'string', 'failed 终态缺可读错误/阶段信息')
  }
  // 终态后再查一次，确认不回跳
  const again = await c.api('GET', `/jobs/${jobId}`, { token: id.token })
  c.eq(again.json?.data?.status, last.status, '终态后状态回跳')
  await c.api('DELETE', `/jobs/${jobId}`, { token: id.token })
})

export default m
