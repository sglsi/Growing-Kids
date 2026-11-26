/**
 * 部署密文加解密（单一真相源）
 * ------------------------------------------------------------------
 * P1-3：把 encrypt-env / decrypt-env / env-cipher-gate 三处的 KDF 与格式解析
 * 收敛到一个文件，避免"三份实现各自演进"造成新旧包互不可解。
 *
 * 格式（JSON）：
 *   v=1  legacy：key = scrypt(`${ENV_APPID}|${.../v1}`, salt)
 *        AppID 是公开标识，只能防随手翻看；仅作存量兼容，默认不再写出。
 *   v=2  当前：key = scrypt(`${GK_DEPLOY_PASSPHRASE}|${.../v2}`, salt)
 *        口令来自部署平台注入的环境变量，不落仓库、不进包。
 *   两者都用 aes-256-gcm；改一个字节即认证失败。
 *
 * 🔴 读取必须保留 v1 分支：升级算法只能"新增读取分支"，不能替换。
 */
import crypto from 'node:crypto'

export const ENV_PASS_NAME = 'GK_DEPLOY_PASSPHRASE'
export const LEGACY_APPID = process.env.ENV_APPID || 'wx48bf5ba9bae0bf39'
const LEGACY_KDF_INFO = 'growing-kids/.env.secrets/v1'
const V2_KDF_INFO = 'growing-kids/.env.secrets/v2'
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }
const KEY_LEN = 32
const ALG = 'aes-256-gcm'

function deriveKey(material, salt, params = SCRYPT) {
  return crypto.scryptSync(Buffer.from(material, 'utf8'), salt, KEY_LEN, {
    N: params.N ?? SCRYPT.N,
    r: params.r ?? SCRYPT.r,
    p: params.p ?? SCRYPT.p,
    maxmem: SCRYPT.maxmem,
  })
}

/** 取部署口令；缺失或过短直接抛错，绝不回落到 AppID */
export function requireDeployPassphrase() {
  const p = process.env[ENV_PASS_NAME]
  if (!p || p.length < 16) {
    throw new Error(
      `缺少或过短的 ${ENV_PASS_NAME}（至少 16 字符）。\n` +
        '  请从密码管理器/平台 Secret 注入；v2 密文不允许回落到公开的 AppID。',
    )
  }
  return p
}

function b64(v, name, expectLen) {
  if (typeof v !== 'string' || !v) throw new Error(`密文字段 ${name} 缺失或不是字符串`)
  const buf = Buffer.from(v, 'base64')
  if (expectLen && buf.length !== expectLen) {
    throw new Error(`密文字段 ${name} 长度异常（${buf.length} ≠ ${expectLen}）——文件损坏或格式不符`)
  }
  return buf
}

/**
 * 加密。legacy=true 才允许用 AppID；默认 v2。
 * @returns {object} 可直接 JSON.stringify 的 payload
 */
export function encryptPayload(plain, { passphrase, legacy = false } = {}) {
  if (!Buffer.isBuffer(plain)) throw new Error('encryptPayload 需要 Buffer')
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const material = legacy
    ? `${LEGACY_APPID}|${LEGACY_KDF_INFO}`
    : `${passphrase || requireDeployPassphrase()}|${V2_KDF_INFO}`
  const key = deriveKey(material, salt)
  const cipher = crypto.createCipheriv(ALG, key, iv)
  const ct = Buffer.concat([cipher.update(plain), cipher.final()])
  const payload = {
    v: legacy ? 1 : 2,
    alg: ALG,
    kdf: 'scrypt',
    kdfParams: { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
    kdfSource: legacy ? 'appid:ENV_APPID' : `env:${ENV_PASS_NAME}`,
  }
  if (legacy) payload.appid = LEGACY_APPID
  return payload
}

/**
 * 解密。返回 { plain, version, legacy }。
 * 🔴 v1 分支永久保留；v2 缺口令直接抛错，不静默降级。
 */
export function decryptPayload(payload, { passphrase, allowLegacy = true } = {}) {
  if (!payload || typeof payload !== 'object') throw new Error('.env.secrets.enc 不是合法 JSON 对象')
  if (payload.alg !== ALG || payload.kdf !== 'scrypt') {
    throw new Error(`不支持的算法组合：alg=${payload.alg} kdf=${payload.kdf}`)
  }
  const version = payload.v ?? 1
  if (version !== 1 && version !== 2) throw new Error(`不支持的密文版本：v${version}（本脚本支持 v1/v2）`)
  if (version === 1 && !allowLegacy) throw new Error('v1 密文已被策略禁用，请重新运行 encrypt-env.mjs 生成 v2')
  if (version === 2 && (!passphrase || passphrase.length < 16)) {
    throw new Error(`v2 密文必须提供 ${ENV_PASS_NAME}（≥16 字符），不允许回落到 AppID`)
  }

  const salt = b64(payload.salt, 'salt', 16)
  const iv = b64(payload.iv, 'iv', 12)
  const tag = b64(payload.tag, 'tag', 16)
  const ct = b64(payload.ct, 'ct')
  if (!ct.length) throw new Error('密文字段 ct 为空——文件损坏')

  const material =
    version === 1
      ? `${payload.appid || LEGACY_APPID}|${LEGACY_KDF_INFO}`
      : `${passphrase}|${V2_KDF_INFO}`
  const key = deriveKey(material, salt, payload.kdfParams)
  try {
    const decipher = crypto.createDecipheriv(ALG, key, iv)
    decipher.setAuthTag(tag)
    return {
      plain: Buffer.concat([decipher.update(ct), decipher.final()]),
      version,
      legacy: version === 1,
    }
  } catch (e) {
    const why =
      version === 1
        ? `AppID 不匹配（当前 ${payload.appid || LEGACY_APPID}）或密文被改动`
        : `${ENV_PASS_NAME} 不对或密文被改动`
    throw new Error(`GCM 认证失败：${why}。原始错误：${e.message}`)
  }
}

/** 取当前环境下的部署口令；没有就返回 undefined（供 v1 场景使用） */
export function maybeDeployPassphrase() {
  const p = process.env[ENV_PASS_NAME]
  return p && p.length >= 16 ? p : undefined
}
