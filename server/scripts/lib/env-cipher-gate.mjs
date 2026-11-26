/**
 * 部署密文新鲜度 + 内容一致性硬闸（P1-3）
 * ------------------------------------------------------------------
 * 事故背景：11-25 重授权后 .env.secrets 变了，.env.secrets.enc 还是 10-25 的，
 * 若照旧 pack 就会把旧 service_role key / WX_SECRET 发上生产。
 *
 * 只比 mtime 不够（复制文件会改时间、改内容也可能不改时间），
 * 所以必须**解密后逐字节比对明文**。全程内存，不落盘、不打印密钥内容。
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import { decryptPayload } from './env-cipher.mjs'

/**
 * @param {object} o
 * @param {string} o.plainPath  明文 .env.secrets 路径
 * @param {string} o.encPath    密文 .env.secrets.enc 路径
 * @param {string} [o.passphrase]  v2 口令；v1 可不传
 * @param {number} [o.maxSkewMs]  允许密文比明文旧的时间，默认 60s
 * @param {boolean} [o.requireV2] 为 true 时拒绝 v1 密文
 * @returns {{version:number, plainBytes:number, skewMs:number, fingerprint:string}}
 */
export function assertDeploySecretsFresh({
  plainPath,
  encPath,
  passphrase,
  maxSkewMs = 60000,
  requireV2 = false,
}) {
  for (const [label, p] of [
    ['明文 .env.secrets', plainPath],
    ['密文 .env.secrets.enc', encPath],
  ]) {
    if (!fs.existsSync(p)) throw new Error(`找不到${label}：${p}`)
  }

  const plainStat = fs.statSync(plainPath)
  const encStat = fs.statSync(encPath)
  if (plainStat.size === 0) throw new Error('明文 .env.secrets 为空，拒绝打包')

  let payload
  try {
    payload = JSON.parse(fs.readFileSync(encPath, 'utf8'))
  } catch (e) {
    throw new Error(`.env.secrets.enc 不是合法 JSON：${e.message}`)
  }
  if (requireV2 && (payload.v ?? 1) !== 2) {
    throw new Error('策略要求 v2 密文，但当前是 v1（AppID 弱保护）；请重跑 encrypt-env.mjs')
  }

  const { plain, version } = decryptPayload(payload, { passphrase })
  const original = fs.readFileSync(plainPath)
  if (!plain.equals(original)) {
    throw new Error(
      '密文内容与 .env.secrets **不一致**——请先运行 `node server/scripts/encrypt-env.mjs` 重新加密。' +
        `（解密得到 ${plain.length} 字节，明文 ${original.length} 字节）`,
    )
  }

  const skewMs = plainStat.mtimeMs - encStat.mtimeMs
  if (skewMs > maxSkewMs) {
    const hours = (skewMs / 3600000).toFixed(1)
    throw new Error(`密文比 .env.secrets 旧 ${hours} 小时，已过期；请重新运行 encrypt-env.mjs`)
  }

  return {
    version,
    plainBytes: original.length,
    skewMs: Math.max(0, Math.round(skewMs)),
    fingerprint: crypto.createHash('sha256').update(original).digest('hex').slice(0, 12),
  }
}

/** 供 status 使用：把硬闸结果翻译成人话，不抛异常 */
export function describeGate(opts) {
  try {
    const r = assertDeploySecretsFresh(opts)
    return { ok: true, text: `✓ 与 .env.secrets 一致（v${r.version}，指纹 ${r.fingerprint}）`, info: r }
  } catch (e) {
    return { ok: false, text: `✗ ${e.message.split('\n')[0]}` }
  }
}
