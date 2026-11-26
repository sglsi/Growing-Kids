/**
 * D-143 生产端到端自检（只读 + 自建自删，不碰用户已有数据）。
 *
 * 运行（在生产机，按 rules/01 的精准发货口径）：
 *   scp server/scripts/e2e/d143-platform-smoke.cjs <host>:/tmp/
 *   ssh <host> 'cd /opt/gk/server && sudo -u gk GK_E2E_UID=<uuid> node /tmp/d143-platform-smoke.cjs'
 *
 * 覆盖：① 跨端本地时间 → UTC ISO 写入记忆；② 媒体魔数直传（1x1 PNG）；
 *      ③ 记忆 + 媒体追加成功；④ 复习本 since / due 两个筛选口径；
 *      ⑤ 自检产物软删清理。任何一步失败即以非零码退出并打印原因码。
 */
const P = '/opt/gk/server'
require(P + '/node_modules/dotenv').config({ path: P + '/.env' })
require(P + '/node_modules/dotenv').config({ path: P + '/.env.secrets' })
const http = require('http')
const { createClient } = require(P + '/node_modules/@supabase/supabase-js')
const { signAuthToken } = require(P + '/dist/shared/auth-token.js')

const UID = process.env.GK_E2E_UID || 'ef0db026-37eb-4b07-878d-b4c5ff12436b'
const TOKEN = signAuthToken(UID)
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
})

function request(method, path, body, extraHeaders = {}) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : null
    const headers = { 'X-Auth-Token': TOKEN, ...extraHeaders }
    if (payload) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = http.request({ host: '127.0.0.1', port: 3000, path, method, headers }, (res) => {
      let raw = ''
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        let json = raw
        try { json = JSON.parse(raw) } catch { /* 保留原文 */ }
        resolve({ status: res.statusCode, body: json })
      })
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e.message) }))
    if (payload) req.write(payload)
    req.end()
  })
}

/** 复刻前端 src/lib/datetime.ts 的数字分量解析（不依赖引擎宽松解析） */
function localIso(y, mo, d, h, mi) {
  return new Date(y, mo - 1, d, h, mi, 0, 0).toISOString()
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFjBQ7kAAAAAElFTkSuQmCC',
  'base64',
)

function uploadPng() {
  return new Promise((resolve) => {
    const boundary = '----gkd143' + Date.now()
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="d143.png"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n',
    )
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
    const body = Buffer.concat([head, PNG, tail])
    const req = http.request({
      host: '127.0.0.1', port: 3000, path: '/api/upload?purpose=memory', method: 'POST',
      headers: {
        'X-Auth-Token': TOKEN,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
      },
    }, (res) => {
      let raw = ''
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        let json = raw
        try { json = JSON.parse(raw) } catch { /* 保留原文 */ }
        resolve({ status: res.statusCode, body: json })
      })
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e.message) }))
    req.write(body)
    req.end()
  })
}

const unwrap = (r) => (r.body && r.body.data !== undefined ? r.body.data : r.body)
let failures = 0
function step(name, ok, evidence) {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} :: ${evidence}`)
  if (!ok) failures++
}

;(async () => {
  // ① 时间：本机本地时间 → ISO，写入请求必须接受（iOS 旧写法这里直接 Invalid Date）
  const occurred = localIso(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate(), 12, 0)
  step('D143-DATE', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(occurred), `occurred_at=${occurred}`)

  // ② 上传：文件名故意不给 .png 之外的线索，靠魔数判定
  const up = await uploadPng()
  const upData = unwrap(up) || {}
  step('D143-UPLOAD', up.status === 200 && !!upData.key,
    `status=${up.status} key=${String(upData.key || '').slice(0, 24)} type=${upData.type || '-'}`)

  // ③ 记忆写入 + 媒体追加
  let memoryId = ''
  if (up.status === 200 && upData.key) {
    const created = await request('POST', '/api/memories', {
      title: 'D143probe', content: 'platform smoke', category: 'life', occurred_at: occurred,
    })
    const mem = unwrap(created) || {}
    memoryId = mem.id || ''
    step('D143-MEMORY', created.status === 200 && !!memoryId,
      `status=${created.status} id=${String(memoryId).slice(0, 8)}`)

    if (memoryId) {
      const media = await request('POST', `/api/memories/${memoryId}/media`, {
        kind: 'image', file_key: upData.key, mime_type: upData.type || 'image/png',
        size_bytes: PNG.length, sort_order: 0,
      })
      step('D143-MEDIA', media.status === 200,
        `status=${media.status} mediaId=${String((unwrap(media) || {}).id || '').slice(0, 8)}`)
      // 自检产物必须软删，不留在用户数据里
      const del = await request('DELETE', `/api/memories/${memoryId}`)
      step('D143-CLEAN', del.status === 200, `status=${del.status} id=${memoryId.slice(0, 8)}`)
    }
  } else {
    failures += 2
    console.log('FAIL D143-MEMORY :: 上传未成功，跳过')
    console.log('FAIL D143-MEDIA  :: 上传未成功，跳过')
  }

  // ④ 复习本两个筛选口径（只读）
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const all = unwrap(await request('GET', '/api/timeline?scope=review&page=1&page_size=100'))
  const day = unwrap(await request('GET', `/api/timeline?scope=review&since=${encodeURIComponent(since)}&page=1&page_size=100`))
  const due = unwrap(await request('GET', '/api/timeline?scope=review&due=1&page=1&page_size=100'))
  step('D143-FILTER', !!(all && day && due) && (day.list || []).length <= (all.list || []).length,
    `all=${all && all.total} since24h=${day && day.total} due=${due && due.total} since=${since}`)

  // ⑤ 库侧确认自检记忆已软删
  const residue = await db.from('memories').select('id,title,deleted_at').eq('user_id', UID).eq('title', 'D143probe')
  const visible = (residue.data || []).filter((r) => !r.deleted_at)
  step('D143-RESIDUE', visible.length === 0, `rows=${(residue.data || []).length} visible=${visible.length}`)

  console.log(`RESULT failures=${failures}`)
  process.exit(failures ? 1 : 0)
})().catch((e) => {
  console.error('FATAL', { code: 'D143-E2E', message: e && e.message })
  process.exit(1)
})
