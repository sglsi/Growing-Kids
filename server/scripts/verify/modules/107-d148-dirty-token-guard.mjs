// 模块 107：D-148 脏令牌类型闸 —— 真机 e.split is not a function 根治
//
// 一级证据（微信开发者工具「真机调试」console，iPhone 12 / iOS 18.1.1 / 基础库 3.7.12）：
//   [ai-settings] 读取开关失败 {message: "e.split is not a function. (In 'e.split(\".\")', ...)"}
//   加载列表失败         {同上}
//   [index] 读取年级设置失败 {同上}
//   同一份 console 里另有 `[API Response] 200 {code:200,data:Array(10)}`
//   ⇒ 后端接口实际返回 200，是**前端在处理前就抛错**；生产 gk-api 21:00 后零 /api 请求
//     （请求在发出前就死了），三条失败是同一个异常的三个页面表现。
//
// 根因：真机本地 gk_auth_token 被写成对象/数组（老基础库响应头/响应体解析差异），
//   `Taro.getStorageSync(key) || ''` 挡不住 truthy 对象 ⇒ isTokenExpired 里
//   token.split('.') 抛错 ⇒ Network.request 的 tokenForRequest 一开场就崩 ⇒
//   首页三个 fetch 全被 catch 成「加载失败」，用户看到「登录成功但数据全空」。
//
// 本模块锁四条不变量：
//   C1 读取归一化：所有令牌/uid 读侧只接受字符串，脏值 = 空 → 走换牌自愈；
//   C2 写入归一化：响应头/响应体/静默重登写入前归一，脏值不入库（种子断掉）；
//   C3 类型闸：isTokenExpired 入参 unknown，非字符串直接判过期，绝不抛异常；
//   C4 不变量：buildHeaders 只带字符串头；安卓本就是字符串，行为逐字节不变。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M107', 'D-148 脏令牌类型闸 / 真机 e.split 根治')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const count = (s, sub) => s.split(sub).length - 1

m.test('C1 读取归一化：令牌/uid 非字符串一律归一为空', (c) => {
  const ab = read('src/services/auth-bootstrap.ts')
  const net = read('src/services/net.ts')
  // auth-bootstrap.read()：typeof 守卫
  c.ok(/typeof v === 'string' \? v : ''/.test(ab), 'auth-bootstrap.read() 必须做字符串类型守卫（注释不可信，看代码）')
  c.ok(/function read\(key: string\): string/.test(ab), 'read() 仍返回 string 契约，调用方零改动')
  // net.ts 三处读：token / uid / device
  c.ok(/function getAuthToken\(\): string[\s\S]{0,400}typeof v === 'string' \? v : ''/.test(net), 'getAuthToken() 必须对读出的值做字符串守卫')
  c.ok(/function getUserId\(\): string[\s\S]{0,120}typeof v === 'string' \? v : ''/.test(net), 'getUserId() 同样守卫（脏 uid 会污染身份头）')
  c.ok(/export function getDeviceId/.test(net), '设备锚点仍在（匿名找回路径不变）')
  // currentToken 仍走 read，没绕过守卫
  c.ok(/export function currentToken\(\): string \{\s*return read\(AUTH_TOKEN_KEY\)/.test(ab), 'currentToken 必须经 read()，不许直接 getStorageSync 绕过守卫')
})

m.test('C2 写入归一化：响应头/响应体/重登的脏值不入库', (c) => {
  const ab = read('src/services/auth-bootstrap.ts')
  const net = read('src/services/net.ts')
  // 统一的归一函数
  c.ok(/export function normalizeToken\(v: unknown\): string/.test(ab), '必须有统一归一函数（unknown → string）')
  c.ok(/return typeof v === 'string' \? v : ''/.test(ab), 'normalizeToken 非字符串返回空')
  // 匿名建号响应
  c.ok(/const token = normalizeToken\(body\?\.data\?\.auth_token\)/.test(ab), '匿名建号响应 token 必须归一')
  c.ok(/typeof body\?\.data\?\.user_id === 'string'/.test(ab), '匿名建号响应 uid 必须类型检查')
  // 静默重登响应
  c.ok(count(ab, 'const token = normalizeToken(body?.data?.auth_token)') >= 2, '匿名与静默重登两处响应都要归一')
  c.ok(/typeof body\?\.data\?\.user\?\.id === 'string'/.test(ab), '重登响应 uid 必须类型检查')
  // write() 写入闸
  c.ok(/Taro\.setStorageSync\(key, typeof v === 'string' \? v : ''\)/.test(ab), 'write() 只写字符串，杜绝脏值跨会话残留')
  // setAuthToken 入参 unknown + 归一
  c.ok(/export function setAuthToken\(token\?: unknown\)/.test(net), 'setAuthToken 入参放开到 unknown 才能挡住外部脏值')
  c.ok(/const t = typeof token === 'string' \? token : ''/.test(net), 'setAuthToken 写入前归一')
  // captureUserId 响应头类型检查（真机同名多次 header 会变数组）
  c.ok(/if \(typeof token === 'string' && token\) setAuthToken\(token\)/.test(net), '响应头 token 必须 typeof 检查后才写')
  c.ok(/if \(typeof uid === 'string' && uid\) setUserId\(uid\)/.test(net), '响应头 uid 必须 typeof 检查后才写')
})

m.test('C3 类型闸：isTokenExpired 非字符串直接判过期，绝不抛', (c) => {
  const ab = read('src/services/auth-bootstrap.ts')
  c.ok(/export function isTokenExpired\(token: unknown, skewSec = 60\)/.test(ab), '🔴 入参必须是 unknown（原来是 string，运行时拿到对象直接 split 崩）')
  c.ok(/if \(typeof token !== 'string' \|\| !token\) return true/.test(ab), '🔴 非字符串/空串一律判过期（安全侧），由调用方换牌，不许抛异常')
  c.ok(/const parts = token\.split\('\.'\)/.test(ab), '类型闸之后才 split，顺序不能反')
  // 源码里 split('.') 只有这一处（保证没有第二个未设防的入口）
  // 去掉行注释再查（本次修复的说明注释里提到了 split('.')，不能算代码入口）
  const fe = ['src/network.ts', 'src/services/net.ts', 'src/services/api.ts', 'src/services/memory.ts']
    .map((f) => read(f).split('\n').filter((ln) => !ln.trimStart().startsWith('//')).join('\n'))
    .join('\n')
  c.ok(!/\.split\('\.'\)/.test(fe), '其余网络/身份文件不得再有裸 split(\'.\')（否则又是一个崩溃入口）')
})

m.test('C4 不变量：buildHeaders 只带字符串头，安卓行为不变', (c) => {
  const net = read('src/services/net.ts')
  c.ok(/if \(token\) headers\['X-Auth-Token'\] = token/.test(net), '令牌头仍在（带牌口径 D-146 不变）')
  c.ok(/if \(uid\) headers\['X-User-Id'\] = uid/.test(net), 'uid 头仍在')
  c.ok(/if \(did\) headers\['X-Device-Id'\] = did/.test(net), 'device 头仍在')
  // 归一化只发生在读侧/写侧，不改动 header 键名与优先级（安卓逐字节一致）
  c.ok(/令牌优先：后端验签通过才认 uid/.test(net), '令牌优先注释与逻辑保留（未改变服务端验签口径）')
  // 没有引入新依赖（避免成环：auth-bootstrap 刻意不自 import net）
  const ab = read('src/services/auth-bootstrap.ts')
  c.ok(!/from '@\/services\/net'/.test(ab), 'auth-bootstrap 不得 import net（会成环，旧教训）')
})

export default m
