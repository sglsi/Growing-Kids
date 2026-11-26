#!/usr/bin/env node
/**
 * 敏感环境变量解密器（decrypt-env.mjs）
 * ------------------------------------------------------------------
 * 容器 startCmd 在启动服务前调用：
 *   node scripts/decrypt-env.mjs && npm run start
 * 把随包上传的 .env.secrets.enc 还原为 .env.secrets（仅容器内）。
 *
 * 🔴 P1-3（2026-11-26）：
 *   - v2 密文必须注入 GK_DEPLOY_PASSPHRASE，缺了直接 exit 1，**绝不回落 AppID**。
 *   - v1 读取分支永久保留，但打印 DEPRECATED 警告；存量包仍可启动。
 *   - 退出码 1 = 明确失败，避免服务带着缺失密钥静默跑起来（登录/存储全坏还难排查）。
 *
 * 用法：
 *   node scripts/decrypt-env.mjs           解密并写回 .env.secrets
 *   node scripts/decrypt-env.mjs --check   只在内存里解密自检，不写文件
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decryptPayload, maybeDeployPassphrase, ENV_PASS_NAME } from './lib/env-cipher.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(__dirname, '..')
const PLAIN_PATH = path.join(SERVER_ROOT, '.env.secrets')
const ENC_PATH = path.join(SERVER_ROOT, '.env.secrets.enc')

function fail(msg, hint) {
  console.error(`[decrypt-env] ✗ ${msg}`)
  if (hint) console.error(`[decrypt-env]   ${hint}`)
  process.exit(1)
}

function main() {
  const checkOnly = process.argv.includes('--check')

  if (!fs.existsSync(ENC_PATH)) {
    // 无密文 + 有明文 = 本地开发模式，静默跳过
    if (fs.existsSync(PLAIN_PATH)) {
      console.log('[decrypt-env] 无 .env.secrets.enc，检测到本地明文 .env.secrets，跳过解密（本地开发模式）')
      return
    }
    fail(
      `找不到 ${path.relative(SERVER_ROOT, ENC_PATH)}，也没有本地明文 .env.secrets`,
      '部署环境：检查 deploy-pack.mjs 是否误把 .env.secrets.enc 挪走；本地：直接编辑 .env.secrets',
    )
  }

  let payload
  try {
    payload = JSON.parse(fs.readFileSync(ENC_PATH, 'utf8'))
  } catch (e) {
    fail(`.env.secrets.enc 不是合法 JSON：${e.message}`, '请重新运行 node server/scripts/encrypt-env.mjs')
  }

  const version = payload.v ?? 1
  const passphrase = maybeDeployPassphrase()
  if (version === 2 && !passphrase) {
    fail(
      `v2 密文缺少 ${ENV_PASS_NAME}（≥16 字符）`,
      '平台必须在容器启动时注入同名 Secret；不允许回落到公开的 AppID。若需临时兼容，请用 v1 密文（不推荐）。',
    )
  }
  if (version === 1) {
    console.warn('[decrypt-env] ⚠ DEPRECATED：正在读取 v1（AppID 派生）密文，请尽快重新加密为 v2')
  }

  let plain
  try {
    plain = decryptPayload(payload, { passphrase }).plain
  } catch (e) {
    fail(`解密失败：${e.message}`, '口令/AppID 不对或文件损坏；不要删除密文，先用应急密钥包比对')
  }

  if (checkOnly) {
    const n = plain.toString('utf8').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length
    console.log(`[decrypt-env] ✓ 自检通过：可在内存中解密 v${version} 密文的 ${n} 项密钥（未写文件）`)
    return
  }

  // 原子写：先临时文件再 rename，避免容器重启时写到一半
  const tmp = `${PLAIN_PATH}.tmp`
  fs.writeFileSync(tmp, plain)
  try {
    fs.chmodSync(tmp, 0o600)
  } catch {
    /* 某些文件系统不支持 chmod，忽略 */
  }
  fs.renameSync(tmp, PLAIN_PATH)
  console.log(`[decrypt-env] ✓ 已还原 v${version} 密文到 .env.secrets（${plain.length} 字节，权限 600）`)
}

main()
