// /rest/v1 前缀剥离代理（测试环境专用）。
//
// 为什么需要：supabase-js 请求 `{SUPABASE_URL}/rest/v1/<path>`，而裸 PostgREST 只监听根路径。
// 生产由 Caddy 做这层剥离；测试环境没有 Caddy，就用本代理等价替代
// （少了它，一切请求会被 Nest 中间件包成「缺少 X-Device-Id」，看着像鉴权 bug）。
//
// 端口约定：3002 = 测试 PostgREST，3004 = 本代理，3003 = 测试 gk-api。
const http = require('http')
const TARGET_PORT = Number(process.env.GK_QA_REST_PORT || 3002)
const LISTEN_PORT = Number(process.env.GK_QA_PROXY_PORT || 3004)

http
  .createServer((req, res) => {
    let url = req.url || '/'
    if (url.startsWith('/rest/v1')) url = url.slice('/rest/v1'.length) || '/'
    const up = http.request(
      {
        host: '127.0.0.1',
        port: TARGET_PORT,
        path: url,
        method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${TARGET_PORT}` },
      },
      (r) => {
        res.writeHead(r.statusCode || 502, r.headers)
        r.pipe(res)
      },
    )
    up.on('error', (e) => {
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'proxy upstream error', detail: String(e && e.message) }))
    })
    req.pipe(up)
  })
  .listen(LISTEN_PORT, '127.0.0.1', () => console.log(`[gk-qa-proxy] 127.0.0.1:${LISTEN_PORT} -> ${TARGET_PORT}`))
