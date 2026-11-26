// ============================================================
// 身份令牌引导（2026-10-27 严格令牌化的前端配套）
//
// 身份契约（P-007 / D-010）：`X-Auth-Token` 唯一信任根 + `openid` 唯一身份
//   + `device_id` 临时锚点。`gk_device_id` 只是本机随机串，不是账号，
//   换手机 / 重装 / 清缓存后换不回匿名数据 —— 找回只能靠登录后的 openid。
//
// 背景：后端严格模式下业务请求只认 `X-Auth-Token`（裸 X-User-Id 一律不采信，
// 见 GK-OPS-18 R-技术-09）。首次启动的小程序手上没有令牌，会收到
// 401 + `data.reason = NEED_AUTH_TOKEN`。此时用 `X-Device-Id` 换一张令牌：
//   POST /api/auth/anonymous
// 同一设备永远换回同一匿名身份（device_id 唯一索引），不会每次新建号。
// ⚠️ 2026-11-05 起，陌生 device_id 的新建要过后端的匿名建号闸门
//    （P-007 / D-010）：本端点可能返回 429「请稍后重试」，此时放弃重试即可，
//    不要本地生成新 device_id 反复撞闸门（那正是 197 空壳的成因）。
//
// ⚠️ 本文件刻意**不 import `@/services/net`**：net.ts 依赖 Network，Network 又要
// 调本文件，三方成环在 Taro 打包后会出现「某个导出 undefined」的诡异问题。
// 因此这里自己读写 storage（key 与 net.ts 保持一致，改动需同步两处）。
// ============================================================
import Taro from '@tarojs/taro'
import { AUTH_STORAGE_KEY } from '@/types/auth'

const USER_ID_KEY = 'gk_user_id'
const DEVICE_ID_KEY = 'gk_device_id'
const AUTH_TOKEN_KEY = 'gk_auth_token'

function read(key: string): string {
  try {
    const v = Taro.getStorageSync(key)
    // 🔴 D-148：iOS 基础库 3.7.12 真机实证 `gk_auth_token` 被写成**对象/数组**
    // （响应头同名多次时底层合并、或响应体解析路径差异），`|| ''` 挡不住 truthy
    // 的对象，随后 isTokenExpired() 里 token.split('.') 抛 `e.split is not a
    // function` ⇒ Network.request 在发请求前就崩，首页三个 fetch 全被 catch 成
    // 「读取开关失败/加载列表失败/读取年级设置失败」，而接口根本没到后端。
    // 读取一律归一成字符串：脏值等价于「没有令牌」→ 走换牌自愈，而不是崩溃。
    return typeof v === 'string' ? v : ''
  } catch {
    return ''
  }
}

function write(key: string, v: string) {
  try {
    // 只接受字符串，杜绝把对象/数字写进 storage（污染会跨会话残留）。
    Taro.setStorageSync(key, typeof v === 'string' ? v : '')
  } catch {
    /* ignore */
  }
}

/** 把任意来源的令牌规范成字符串；非字符串（脏响应头/响应体）一律当空 */
export function normalizeToken(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** 当前存储的令牌（可能为空） */
export function currentToken(): string {
  return read(AUTH_TOKEN_KEY)
}

/** 设备锚点：一次生成、永存（与 net.ts 同逻辑） */
export function ensureDeviceId(): string {
  let id = read(DEVICE_ID_KEY)
  if (!id) {
    id = 'dev_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
    write(DEVICE_ID_KEY, id)
  }
  return id
}

function baseUrl(url: string): string {
  if (url.startsWith('http://') || url.startsWith('https://')) return url
  const base = PROJECT_DOMAIN || (TARO_ENV === 'h5' ? '' : 'http://127.0.0.1:3001')
  return `${base}${url}`
}

/** 单飞：并发 10 个请求同时 401 时只换一次令牌，避免把设备号刷出一堆匿名账号 */
let inflight: Promise<string> | null = null

/**
 * 🔴 D-145（2026-11-23 iOS 真机「图片/录音保存失败 · 身份校验没通过」）：
 * 服务端日志实证 `[user-context] 令牌有效但用户不存在/已被清理 ef0db026-…`
 * ⇒ 本地这张令牌**签名有效但指向的账号已被删除**，服务端只能 401。
 *
 * 旧实现两个坑叠在一起：
 *   ① `ensureAuthToken()` 只要本地有牌就直接返回，**force 不了** ⇒ 401 后
 *      「换牌」换回的仍是那张指向死号的旧牌，重放必然再 401；
 *   ② 换牌失败（429 匿名闸门 / 网络）只在 console 留一行，页面拿不到任何证据，
 *      用户只能看到笼统的「身份校验没通过」。
 * 现在：`force` 强制重换；失败把 statusCode 落到 storage 供页面显示原因码。
 */
const AUTH_FAIL_KEY = 'gk_auth_last_fail'

export interface AuthBootstrapFailure {
  /** 失败发生在哪一步 */
  stage: 'request' | 'status' | 'no-token'
  statusCode?: number
  /** 服务端 body 里的 msg / reason（截断，不含令牌） */
  detail?: string
  at: number
}

/** 最近一次换牌失败（页面用它区分「令牌过期」与「连新身份都换不到」） */
export function readAuthBootstrapFailure(): AuthBootstrapFailure | null {
  try {
    const v = Taro.getStorageSync(AUTH_FAIL_KEY)
    return v && typeof v === 'object' ? (v as AuthBootstrapFailure) : null
  } catch {
    return null
  }
}

function recordFailure(f: Omit<AuthBootstrapFailure, 'at'>) {
  try { Taro.setStorageSync(AUTH_FAIL_KEY, { ...f, at: Date.now() }) } catch { /* ignore */ }
}

function clearFailure() {
  try { Taro.removeStorageSync(AUTH_FAIL_KEY) } catch { /* ignore */ }
}

/**
 * 换取（或直接返回已有的）匿名身份令牌。
 * @param force 忽略本地已有令牌，强制换一张（401 自愈时必须为 true，否则会拿回同一张死牌）
 * @returns 令牌字符串；失败返回 ''（调用方应放弃重试，按原错误处理）
 */
export function ensureAuthToken(force = false): Promise<string> {
  const existing = currentToken()
  if (existing && !force) return Promise.resolve(existing)
  if (inflight) return inflight

  inflight = new Promise<string>((resolve) => {
    const deviceId = ensureDeviceId()
    if (!deviceId) {
      resolve('')
      return
    }
    // 必须直连 Taro.request（不能用 Network）：本文件被 Network 依赖（401 换令牌），
    // 反过来 import Network 会成环，打包后可能出现 Network 为 undefined
    // （Taro 编译到 CJS，环引用拿到的是半成品）。此处属经评估的例外。
    // eslint-disable-next-line no-restricted-properties
    Taro.request({
      url: baseUrl('/api/auth/anonymous'),
      method: 'POST',
      header: { 'X-Device-Id': deviceId, 'Content-Type': 'application/json' },
      data: {},
      success: (res) => {
        const body = res.data as { data?: { auth_token?: unknown; user_id?: unknown }; msg?: string }
        // 🔴 D-148：响应里的 token/uid 归一成字符串再写，脏响应头/解析差异
        // 不会把对象/数组种进 storage（种子断了，后续请求才不会集体崩）。
        const token = normalizeToken(body?.data?.auth_token)
        const uid = typeof body?.data?.user_id === 'string' ? body.data.user_id : ''
        if (uid) write(USER_ID_KEY, uid)
        if (token) write(AUTH_TOKEN_KEY, token)
        if (!token) {
          // D-145：429（匿名建号闸门）/ 5xx 时 body 里根本没有 auth_token。
          // 旧实现只 console.warn 一句，页面上就只能看到「身份校验没通过」。
          recordFailure({
            stage: res.statusCode && res.statusCode >= 400 ? 'status' : 'no-token',
            statusCode: res.statusCode,
            detail: String(body?.msg || '').slice(0, 80),
          })
          console.warn('[auth-bootstrap] 换令牌失败：响应里没有 auth_token', res.statusCode)
        } else {
          clearFailure()
        }
        resolve(token)
      },
      fail: (e) => {
        recordFailure({ stage: 'request', detail: String(e?.errMsg || '').slice(0, 80) })
        console.warn('[auth-bootstrap] 换令牌请求失败', e?.errMsg || e)
        resolve('')
      },
    })
  }).finally(() => {
    inflight = null
  })

  return inflight
}

/** 令牌失效时清掉本地（保留 device id：靠它换回同一匿名身份） */
export function clearAuthToken() {
  try {
    Taro.removeStorageSync(AUTH_TOKEN_KEY)
  } catch {
    /* ignore */
  }
}

// ============================================================
// 🔴 D-146（思傅 2026-11-23「调试里大量黄红提示、真机内容不显示」）
//
// 一级证据（模拟器实测，与真机同路径）：
//   `GET /api/memories` → 401 `{"reason":"NEED_AUTH_TOKEN"}`
//   ⇒ 记忆页「共 0 条 · 加载失败：缺少身份令牌，请重新进入小程序」
//   而本地 `gk_auth_token` / `gk_user_id` / `gk_auth_state` 全都是好的。
//
// 原因是**架构缺陷，不是令牌坏了**：`Network.request` 从不主动带 `X-Auth-Token`，
// 全靠「401 → 换牌 → 带牌重放一次」这一跳兜底。凡是调用方自己没写
// `header: buildHeaders()` 的接口（`listMemories` 等一大批），第一次出手必然裸奔。
// D-145 又给正式登录态加了「不降级成匿名」的早退，这一跳被掐断 ⇒ 请求永远 401、
// 页面永远空，且每个请求刷一条黄色警告 + 一条红色 401。
//
// 正确口径（本次）：
//   ① 出手前就把牌带上（`tokenForRequest()`），过期牌**不发**（避免公开路由被 401）；
//   ② 正式登录态 401 不再「什么都不做」，而是**静默重登**（wx.login → /api/auth/login），
//      拿回绑定同一 openid 的令牌后重放——既不降级成匿名，也不把用户锁死；
//   ③ 全都失败才如实 401，页面提示重新登录（此时已不是偶发，人必须介入）。
// ============================================================

/** 令牌格式 `v1.<uid>.<exp>.<sig>`；这里只读 exp 判过期，验签在服务端 */
export function isTokenExpired(token: unknown, skewSec = 60): boolean {
  // 🔴 D-148：入参放开到 unknown 并先做类型闸。真机上曾因 token 是对象，
  // split 抛异常把所有请求打死在这里——判不了过期就当过期（安全侧），
  // 由调用方换一张新牌，绝不让一个脏值把整个 App 的请求链瘫痪。
  if (typeof token !== 'string' || !token) return true
  const parts = token.split('.')
  if (parts.length < 3) return true
  const exp = Number(parts[2])
  if (!Number.isFinite(exp) || exp <= 0) return true
  return exp * 1000 <= Date.now() + skewSec * 1000
}

/**
 * 请求前取一张「可以安全发出去」的令牌。
 *
 * 为什么不直接 `currentToken()`：服务端中间件对**验签失败**的令牌连公开路由都会 401
 * （user-context `strict && !bootstrap` 分支）。所以过期牌宁可不发，先换新的。
 */
export async function tokenForRequest(): Promise<string> {
  const cur = currentToken()
  if (cur && !isTokenExpired(cur)) return cur
  if (cur) {
    console.warn('[auth-bootstrap] 本地令牌已过期，先换新牌再发请求')
    clearAuthToken()
  }
  // 🔴 正式账号过期时**不许**掉成匿名（那样页面会显示"数据全丢"）。
  // 先静默重登拿回同一 openid 的令牌；重登失败就返回 ''，
  // 让调用方拿到诚实的 401，页面提示「请重新登录」，而不是悄悄换成另一个身份。
  if (isFormalLoggedIn()) return silentRelogin()
  return ensureAuthToken()
}

/** 本地是否处于正式账号登录态（匿名壳不算） */
export function isFormalLoggedIn(): boolean {
  try {
    const raw = Taro.getStorageSync(AUTH_STORAGE_KEY)
    const st = typeof raw === 'string' ? JSON.parse(raw) : raw
    return !!st && !!st.userId && !st.isAnonymous
  } catch {
    return false
  }
}

/** 只把 token/userId 合并进登录态，昵称头像等保持不动（避免二次拉取把头像冲掉） */
function patchAuthState(patch: Record<string, unknown>) {
  try {
    const raw = Taro.getStorageSync(AUTH_STORAGE_KEY)
    const cur = (typeof raw === 'string' ? JSON.parse(raw) : raw) || {}
    Taro.setStorageSync(AUTH_STORAGE_KEY, JSON.stringify({ ...cur, ...patch }))
  } catch {
    /* ignore */
  }
}

/** 失败后的冷却：同一台设备 60s 内最多重登一次，避免 401 风暴里反复拿 code */
const RELOGIN_COOLDOWN_MS = 60_000
let reloginInflight: Promise<string> | null = null
let reloginCooldownUntil = 0

/**
 * 正式登录态的静默重登：`wx.login()` 拿 code → `POST /api/auth/login`。
 *
 * 服务端按 openid 找/建账号（openid 是唯一身份），所以即使本地令牌指向的账号
 * 已被清理，这一步也能回到**同一个微信账号**，不会变成匿名号、不会\"数据全丢\"。
 * 不传 `anonymous_id`：当前是正式号，不该把它的数据当匿名数据迁移。
 *
 * @returns 新令牌；失败返回 ''（调用方按原错误返回，页面提示重新登录）
 */
export function silentRelogin(): Promise<string> {
  if (reloginInflight) return reloginInflight
  if (Date.now() < reloginCooldownUntil) return Promise.resolve('')

  reloginInflight = new Promise<string>((resolve) => {
    const done = (token: string) => {
      if (!token) reloginCooldownUntil = Date.now() + RELOGIN_COOLDOWN_MS
      resolve(token)
    }
    const login = (Taro as unknown as { login?: (o: unknown) => void }).login
    if (typeof login !== 'function') {
      done('')
      return
    }
    login.call(Taro, {
      success: (r: { code?: string }) => {
        if (!r?.code) {
          done('')
          return
        }
        // eslint-disable-next-line no-restricted-properties
        Taro.request({
          url: baseUrl('/api/auth/login'),
          method: 'POST',
          header: { 'Content-Type': 'application/json', 'X-Device-Id': ensureDeviceId() },
          data: { code: r.code },
          success: (res) => {
            const body = res.data as {
              data?: { auth_token?: unknown; user?: { id?: unknown; nickname?: string | null; avatar_url?: string | null; role?: string } }
              msg?: string
            }
            const token = normalizeToken(body?.data?.auth_token)
            const uid = typeof body?.data?.user?.id === 'string' ? body.data.user.id : ''
            if (!token || !uid) {
              recordFailure({
                stage: res.statusCode && res.statusCode >= 400 ? 'status' : 'no-token',
                statusCode: res.statusCode,
                detail: String(body?.msg || '静默重登未返回 auth_token').slice(0, 80),
              })
              done('')
              return
            }
            write(AUTH_TOKEN_KEY, token)
            write(USER_ID_KEY, uid)
            patchAuthState({ userId: uid, isAnonymous: false })
            clearFailure()
            console.warn('[auth-bootstrap] 正式账号静默重登成功，令牌已更新')
            done(token)
          },
          fail: (e) => {
            recordFailure({ stage: 'request', detail: String(e?.errMsg || '静默重登请求失败').slice(0, 80) })
            done('')
          },
        })
      },
      fail: () => done(''),
    })
  }).finally(() => {
    reloginInflight = null
  })

  return reloginInflight
}
