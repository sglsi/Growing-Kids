#!/usr/bin/env node
/**
 * 敏感环境变量加密器（encrypt-env.mjs）
 * ------------------------------------------------------------------
 * 后端部署包随 tar 上传，.env.secrets 明文必须离开 server/，只传密文；
 * 容器启动由 decrypt-env.mjs 还原。
 *
 * 🔴 P1-3（2026-11-26）：默认改为 v2。
 *   - 密钥从环境变量 GK_DEPLOY_PASSPHRASE（≥16 字符）派生，不再用公开 AppID。
 *   - 旧 v1 只能用显式 `--legacy-appid` 生成，且打印弃用警告；v1 读取分支永久保留。
 *   - 加密成功后自动跑硬闸（比对解密结果与明文逐字节一致）。
 *
 * 用法（项目根执行）：
 *   GK_DEPLOY_PASSPHRASE='<≥16位>' node server/scripts/encrypt-env.mjs [--verify]
 *   node server/scripts/encrypt-env.mjs --legacy-appid        # 紧急逃生口，不推荐
 *
 * 注意：每次修改 .env.secrets 都必须重跑，否则 deploy-pack pack 会硬闸拦下。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { encryptPayload, decryptPayload, ENV_PASS_NAME, maybeDeployPassphrase } from './lib/env-cipher.mjs'
import { assertDeploySecretsFresh } from './lib/env-cipher-gate.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(__dirname, '..')
const PLAIN_PATH = path.join(SERVER_ROOT, '.env.secrets')
const ENC_PATH = path.join(SERVER_ROOT, '.env.secrets.enc')

function countKeys(text) {
  return text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length
}

function main() {
  if (!fs.existsSync(PLAIN_PATH)) {
    console.error(`[encrypt-env] ✗ 找不到明文文件：${PLAIN_PATH}`)
    console.error('[encrypt-env]   请先创建 .env.secrets 并填入敏感密钥。')
    process.exit(1)
  }
  const plain = fs.readFileSync(PLAIN_PATH)
  if (plain.length === 0) {
    console.error(`[encrypt-env] ✗ 明文文件为空：${PLAIN_PATH}`)
    process.exit(1)
  }

  const legacy = process.argv.includes('--legacy-appid')
  if (legacy) {
    console.warn('[encrypt-env] ⚠ 正在用 --legacy-appid 生成 v1 弱保护密文（AppID 是公开的）。')
    console.warn('[encrypt-env]   仅限紧急逃生；正式发货请改用 v2。')
  }
  const passphrase = legacy ? undefined : maybeDeployPassphrase()
  if (!legacy && !passphrase) {
    console.error(`[encrypt-env] ✗ 缺少 ${ENV_PASS_NAME}（至少 16 字符），拒绝生成 v1 弱保护密文。`)
    console.error(`[encrypt-env]   请先 export ${ENV_PASS_NAME}='...'（口令只放密码管理器/平台 Secret）。`)
    console.error('[encrypt-env]   如确需旧格式，显式加 --legacy-appid。')
    process.exit(1)
  }

  const payload = encryptPayload(plain, { passphrase, legacy })
  fs.writeFileSync(ENC_PATH, `${JSON.stringify(payload, null, 2)}\n`)
  console.log(
    `[encrypt-env] ✓ 已加密 .env.secrets（${plain.length} 字节，${countKeys(plain.toString('utf8'))} 项）` +
      ` → v${payload.v}（${payload.kdfSource}）`,
  )
  console.log(`[encrypt-env] ✓ 已写出 .env.secrets.enc（${fs.statSync(ENC_PATH).size} 字节，可随部署包上传）`)

  // 生成即自检：解密后逐字节比对，保证 pack 一定能过硬闸
  try {
    const r = assertDeploySecretsFresh({ plainPath: PLAIN_PATH, encPath: ENC_PATH, passphrase })
    console.log(`[encrypt-env] ✓ 硬闸自检通过（v${r.version}，指纹 ${r.fingerprint}）`)
  } catch (e) {
    console.error(`[encrypt-env] ✗ 硬闸自检失败：${e.message}`)
    process.exit(1)
  }

  if (process.argv.includes('--verify')) {
    try {
      const back = decryptPayload(JSON.parse(fs.readFileSync(ENC_PATH, 'utf8')), { passphrase }).plain
      if (!back.equals(plain)) throw new Error('解密结果与原文不一致')
      console.log('[encrypt-env] ✓ 往返自检通过：解密结果与原文逐字节一致')
    } catch (e) {
      console.error(`[encrypt-env] ✗ 往返自检失败：${e.message}`)
      process.exit(1)
    }
  }
}

main()
