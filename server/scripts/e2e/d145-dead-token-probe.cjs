// D-145 生产端到端探针：死号令牌 → 401；换新牌 → 200
// 只发 GET/POST，不写业务表（匿名换牌会建一个匿名探针账号，30 天 TTL 自动清）
const crypto = require('crypto')
const s = process.env.AUTH_TOKEN_SECRET || ''
const base = 'http://127.0.0.1:3000'
const uid = 'deadbeef-0000-4000-8000-000000000000'
const exp = Math.floor(Date.now() / 1000) + 3600
const p = `v1.${uid}.${exp}`
const dead = `${p}.${crypto.createHmac('sha256', s).update(p).digest('hex').slice(0, 40)}`

;(async () => {
  const r1 = await fetch(`${base}/api/auth/me`, { headers: { 'X-Auth-Token': dead } })
  const b1 = await r1.text()
  console.log('① 死号令牌（签名有效/用户不存在）→', r1.status, b1.slice(0, 120))

  const r2 = await fetch(`${base}/api/auth/anonymous`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'dev_d145_probe2' },
    body: '{}',
  })
  const j2 = await r2.json()
  const ntk = j2?.data?.auth_token || ''
  console.log('② 换新牌 →', r2.status, ntk ? `${ntk.slice(0, 14)}…` : '(无 token)')

  const r3 = await fetch(`${base}/api/auth/me`, { headers: { 'X-Auth-Token': ntk } })
  const b3 = await r3.text()
  console.log('③ 新牌 → /api/auth/me:', r3.status, b3.slice(0, 100))

  const ok = r1.status === 401 && r3.status === 200
  console.log(ok ? '结论 OK：死号令牌必 401，换新牌即可恢复（前端 force 换牌后同一路径可行）' : '结论 FAIL')
  process.exit(ok ? 0 : 1)
})().catch((e) => { console.log('探针异常', e?.message || e); process.exit(2) })
