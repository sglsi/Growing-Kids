// ============================================================
// 身份令牌（Auth Token）—— 防伪造身份头（2026-10-24，思傅选方案 A）
//
// 背景：此前身份只靠 `X-User-Id` 请求头传递，**无任何校验** ⇒ 任何人带任意
// user id 即可读写他人数据（.eq('user_id') 只是把「猜 id」当成了边界）。
// 小程序前端不能持有签名密钥（JS 可被提取），所以采用**服务端签发票据**：
//   登录/建号时后端签发 token，前端存 storage，后续请求带 `X-Auth-Token`。
//
// 格式（D-152 令牌版本号，两代并存）：
//   · 4 段存量：v1.<userId>.<expSec>.<sig>
//       payload = `v1.${userId}.${expSec}`，版本隐含为 0
//   · 5 段带版本：v1.<userId>.<expSec>.<version>.<sig>
//       payload = `v1.${userId}.${expSec}.${version}`
//   sig = HMAC-SHA256(payload, AUTH_TOKEN_SECRET) 取 hex 前 40 位
//
// 为什么不改版本号前缀（仍用 v1）：前端 isTokenExpired 只读 parts[2]=exp，
//   5 段的第 2 段仍是 exp ⇒ 前端零改动；存量 4 段照旧验签通过（版本 0）。
//   退出登录把 users.token_version +1 ⇒ 旧令牌版本不符即 401，前端收到
//   TOKEN_INVALID 走既有的静默重登（正式号）/ 换匿名牌链路自愈。
//
// 过渡策略（不破坏现有版本）：
//   - 未配置 AUTH_TOKEN_SECRET ⇒ 不签、不验，行为与改造前完全一致（打 warn）；
//   - 配置后：后端优先验 X-Auth-Token，通过则用令牌里的 userId；
//     X-User-Id 仍兼容（老版本小程序/真机缓存），但每次都会打 warn，
//     待前端全量带上 token 后再禁用它（登记 GK-OPS-18 R-技术-09）。
// ============================================================

import crypto from 'crypto'

const HEADER = 'x-auth-token'
const TTL_SECONDS = 30 * 24 * 60 * 60 // 30 天，与匿名身份 TTL 对齐；后端滑动续期

function secret(): string | undefined {
  const s = process.env.AUTH_TOKEN_SECRET
  return s && s.length >= 16 ? s : undefined
}

/** 是否启用了令牌签发（密钥已配置） */
export function authTokenEnabled(): boolean {
  return !!secret()
}

/**
 * 为某用户签发身份令牌。
 * @param tokenVersion 库内 users.token_version；>0 时签发 5 段带版本令牌，
 *                     =0（默认）时仍签发 4 段存量格式，保证未迁移环境零影响。
 */
export function signAuthToken(userId: string, tokenVersion = 0): string {
  const s = secret()
  if (!s) return ''
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS
  const version = Number.isFinite(tokenVersion) && tokenVersion > 0 ? Math.floor(tokenVersion) : 0
  // 版本 0 继续签 4 段：存量脚本/E2E 签的令牌、未迁移用户全部照旧。
  const payload = version > 0 ? `v1.${userId}.${exp}.${version}` : `v1.${userId}.${exp}`
  const sig = crypto.createHmac('sha256', s).update(payload).digest('hex').slice(0, 40)
  return `${payload}.${sig}`
}

/** 验签结果：userId + 令牌内版本（存量 4 段恒为 0） */
export interface AuthTokenClaims {
  userId: string
  version: number
}

/**
 * 验签；成功返回 { userId, version }，失败（过期/篡改/格式错/未启用）返回 null。
 * 4 段存量与 5 段带版本都接受，各自用**对应 payload** 验签，互不串味。
 */
export function verifyAuthTokenDetailed(
  token: string | undefined | null,
): AuthTokenClaims | null {
  const s = secret()
  if (!s || !token) return null
  const parts = token.split('.')
  if (parts.length !== 4 && parts.length !== 5) return null
  const [ver, userId, expStr] = parts
  const sig = parts[parts.length - 1]
  if (ver !== 'v1' || !userId || !expStr || !sig) return null
  const exp = Number(expStr)
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null

  let version = 0
  let payload = `v1.${userId}.${expStr}`
  if (parts.length === 5) {
    const versionStr = parts[3]
    if (!/^\d+$/.test(versionStr)) return null
    version = Number(versionStr)
    if (!Number.isSafeInteger(version) || version < 0) return null
    payload = `v1.${userId}.${expStr}.${version}`
  }
  const expect = crypto.createHmac('sha256', s).update(payload).digest('hex').slice(0, 40)
  // 定长比较，防时序侧信道
  const a = Buffer.from(sig)
  const b = Buffer.from(expect)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  return { userId, version }
}

/** 兼容旧调用点：只取 userId（版本校验走 verifyAuthTokenDetailed） */
export function verifyAuthToken(token: string | undefined | null): string | null {
  return verifyAuthTokenDetailed(token)?.userId ?? null
}

/** 请求头里取令牌（大小写不敏感） */
export function readAuthHeader(headers: Record<string, unknown>): string | undefined {
  const v = headers?.[HEADER]
  const raw = Array.isArray(v) ? v[0] : v
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}
