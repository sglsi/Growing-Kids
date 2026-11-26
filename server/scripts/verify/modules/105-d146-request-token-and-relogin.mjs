// 模块 105：D-146 请求带牌 / 正式号静默重登 / 控制台噪音收口
//
// 思傅 2026-11-23 报障：「iOS 调试中出现大量黄色和红色提示，真机中不能正常显示内容」。
//
// 一级证据（开发者工具实测，与真机同一条代码路径）：
//   `GET /api/memories` → 401 `{"reason":"NEED_AUTH_TOKEN"}`
//   ⇒ 记忆页「共 0 条 · 加载失败：缺少身份令牌，请重新进入小程序」
//   而本地 token / user_id / auth_state 三者都是好的。
//
// 根因（架构缺陷，不是令牌坏了）：
//   `Network.request` 从不主动带 `X-Auth-Token`，全靠「401 → 换牌 → 重放」那一跳兜底。
//   凡是调用方自己没写 `header: buildHeaders()` 的接口（`listMemories` 等一批），
//   第一次出手必然裸奔；D-145 又给正式登录态加了「不降级成匿名」早退，
//   这一跳被掐断 ⇒ 请求永远 401、页面永远空，且每个请求刷一条黄警 + 一条红色 401。
//
// 本模块锁六条不变量：
//   C1 出手前主动带牌（request 与 upload/download 三路一致）；
//   C2 过期牌不发（避免公开路由被服务端 401）；
//   C3 正式号 401 走静默重登，**绝不**静默降级成匿名；
//   C4 控制台警告按 key 节流（同一原因 30s 只打一条）；
//   C5 系统信息收口（除 device-info 外无裸 getSystemInfoSync 主调用）；
//   C6 出问题时留证据（gk_auth_last_fail + 原因码），且不引入成环依赖。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M105', 'D-146 请求带牌 / 正式号静默重登 / 控制台噪音收口')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const count = (s, sub) => s.split(sub).length - 1

m.test('C1 出手前主动带牌：request 与 upload/download 三路一致', (c) => {
  const net = read('src/network.ts')
  c.ok(/const preToken = await tokenForRequest\(\)/.test(net), '请求前必须取牌（旧实现从不主动加 X-Auth-Token）')
  c.ok(/const preHeaders = preToken \? \{ 'X-Auth-Token': preToken \} : undefined/.test(net), '取到的牌必须真的进 header')
  c.ok(count(net, 'run(preHeaders)') >= 2, '首次请求与连接失败重放都要带牌')
  c.ok(count(net, 'tokenForRequest()') === 2, 'request 与 withAuthRetry 各取一次牌（不许漏 upload/download）')
  c.ok(/res = await run\(preHeaders\)/.test(net), 'upload/download 的首发同样要带牌（旧实现只 ensure 不带）')
})

m.test('C2 过期牌不发：先换新牌，公开路由不会被 401', (c) => {
  const ab = read('src/services/auth-bootstrap.ts')
  c.ok(/export function isTokenExpired/.test(ab), '必须能判过期（服务端对验签失败的令牌连公开路由都 401）')
  c.ok(/parts\[2\]/.test(ab), '令牌格式 v1.<uid>.<exp>.<sig>：读第 3 段 exp')
  c.ok(/if \(cur && !isTokenExpired\(cur\)\) return cur/.test(ab), '未过期直接复用')
  c.ok(/if \(cur\) \{[\s\S]{0,120}clearAuthToken\(\)/.test(ab), '过期牌必须先清掉再换')
})

m.test('C3 正式号 401：静默重登拿回同一 openid 的令牌，绝不降级成匿名', (c) => {
  const ab = read('src/services/auth-bootstrap.ts')
  const net = read('src/network.ts')
  c.ok(/export function silentRelogin/.test(ab), '必须有静默重登（wx.login → /api/auth/login）')
  c.ok(/url: baseUrl\('\/api\/auth\/login'\)/.test(ab), '重登走服务端登录端点（服务端按 openid 找回账号）')
  c.ok(/data: \{ code: r\.code \}/.test(ab), '🔴 不传 anonymous_id：正式号的数据不该被当匿名数据迁移')
  c.ok(/patchAuthState\(\{ userId: uid, isAnonymous: false \}\)/.test(ab), '重登成功后登录态要跟着更新')
  // tokenForRequest：正式号过期 → 重登，不许 ensureAuthToken 掉成匿名
  c.ok(/if \(isFormalLoggedIn\(\)\) return silentRelogin\(\)/.test(ab), '🔴 正式号过期不得掉成匿名令牌（会表现为数据全丢）')
  // network 三处 401 分支都要先试重登
  c.ok(count(net, 'await silentRelogin()') >= 3, 'request / 上传 / 下载三路的 401 都要先试静默重登')
  c.ok(!/formalLoggedIn\(\)\) \{\s*console\.warn\([^)]*不换匿名令牌[^)]*\)\s*return res/.test(net),
    '🔴 不许再有「正式号直接放弃」的死路（D-145 的缺陷就在这）')
})

m.test('C4 控制台不刷屏：同一原因 30s 只打一条', (c) => {
  const net = read('src/network.ts')
  c.ok(/const warnOnce = \(key: string, \.\.\.args: unknown\[\]\)/.test(net), '必须有按 key 节流的 warnOnce')
  c.ok(/30_000/.test(net), '节流窗口 30s')
  c.ok(count(net, 'warnOnce(') >= 5, '401 / 连接失败 / 换牌失败等高频分支都要走节流')
  c.ok(count(net, 'console.warn(') === 1, 'network.ts 里只允许 warnOnce 内部出现一次裸 console.warn')
})

m.test('C5 系统信息收口：除 device-info 外不许裸调 getSystemInfoSync', (c) => {
  const di = read('src/lib/device-info.ts')
  c.ok(/getWindowInfo/.test(di) && /getDeviceInfo/.test(di), '优先用微信推荐的分片 API')
  c.ok(/export function getWindowSize/.test(di) && /export function getPlatform/.test(di), '对外两个函数：尺寸 / 平台')
  const files = ['src/components/image-editor.tsx', 'src/components/ui/popover.tsx', 'src/components/wrongq-box-editor.tsx',
    'src/lib/measure.ts', 'src/lib/safe-area.ts', 'src/pages/library/index.tsx', 'src/pages/memory/edit.tsx',
    'src/presets/dev-debug.ts']
  const bad = files.filter((f) => /Taro\.getSystemInfoSync\(\)/.test(read(f)))
  c.ok(bad.length === 0, `这些文件都已收口，不许回退：${bad.join(',')}`)
})

m.test('C6 证据链与依赖方向：失败留原因码，且不许成环', (c) => {
  const ab = read('src/services/auth-bootstrap.ts')
  c.ok(/RELOGIN_COOLDOWN_MS/.test(ab), '重登失败要冷却，避免 401 风暴里反复拿 code')
  c.ok(/recordFailure\(\{ stage: 'request'/.test(ab), '重登失败要落 gk_auth_last_fail（页面显示原因码）')
  // 依赖方向：auth-bootstrap 不许 import network / services/auth（成环会让导出变 undefined）
  c.ok(!/from '@\/network'/.test(ab), 'auth-bootstrap 不许 import network（Network 依赖它）')
  c.ok(!/from '@\/services\/auth'/.test(ab), 'auth-bootstrap 不许 import services/auth（保持单向依赖）')
  const mem = read('src/pages/memory/edit.tsx')
  c.ok(/MEM-AUTH-EXPIRED/.test(mem) && /MEM-AUTH-REBUILD/.test(mem), '页面仍要能区分「牌失效」与「换不到牌」')
})

export default m
