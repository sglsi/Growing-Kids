/**
 * 备份文件格式：gzip 压缩 + AES-256-GCM 加密（纯 Node，无外部依赖）
 * ------------------------------------------------------------------
 * 为什么要加密：数据库导出包含**全部用户**的数据（本项目是未成年人错题与学习轨迹）。
 * 落到「百度网盘个人账号」这种消费级存储上，如果明文存放，一次账号泄露 = 全体用户数据泄露。
 * 加密后即使备份文件被拿走，没有口令也读不出内容——这是把「存储位置不可信」的影响面压到最小。
 *
 * 文件布局（二进制，固定头 + 密文尾）：
 *   offset 0   4B   魔数 "GKBK"
 *   offset 4   1B   格式版本（当前 0x01）
 *   offset 5   16B  scrypt 盐
 *   offset 21  12B  GCM IV
 *   offset 33  16B  GCM 认证标签
 *   offset 49  ...  密文（= gzip(明文 NDJSON) 再加密）
 *
 * 为什么用 GCM 而不是 CBC：GCM 自带完整性认证——文件被改一个字节，解密直接失败。
 * 备份最怕的不是"打不开"，而是"能打开但内容是错的"。
 *
 * 口令来源：server/.env.secrets 的 BACKUP_PASSPHRASE。
 * ⚠️ 口令丢了 = 备份全部作废，没有后门。首次生成时会写一份本地托管文件并醒目标注。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { PassThrough, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import fsp from 'node:fs/promises'
import { env, SERVER_ROOT } from './gk-env.mjs'

const MAGIC = Buffer.from('GKBK', 'ascii')
const VERSION = 1
const SALT_LEN = 16
const IV_LEN = 12
const TAG_LEN = 16
const HEADER_LEN = MAGIC.length + 1 + SALT_LEN + IV_LEN + TAG_LEN
// scrypt 参数与 encrypt-env.mjs 一致：N=2^15 约 100ms，脚本场景足够且不拖慢计划任务
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }
const KEY_LEN = 32

export const BACKUP_DIR = path.join(SERVER_ROOT, 'backups')
export const KEY_ESCROW_FILE = path.join(BACKUP_DIR, 'KEY-ESCROW.txt')
const SECRETS_FILE = path.join(SERVER_ROOT, '.env.secrets')

function deriveKey(passphrase, salt) {
  return crypto.scryptSync(passphrase, salt, KEY_LEN, SCRYPT)
}

// 🔴 B5（D-154）：文件名自带口令指纹，换锁事故时**不依赖外部台账**也能判代次。
//    后缀是可选兼容：11-25 之前的历史备份没有后缀，仍须能识别（换锁守卫依赖此正则）。
const FILE_RE = /^gk-db-\d{8}-\d{6}(?:-[0-9a-f]{12})?\.gkbk$/

/** 一批目录里已存在的备份文件名（新→旧），用于阻止"换锁"事故 */
export function listPriorBackups(dirs = [BACKUP_DIR]) {
  const dirList = Array.isArray(dirs) ? dirs : [dirs]
  const out = []
  for (const dir of dirList) {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (FILE_RE.test(f) && fs.statSync(path.join(dir, f)).isFile()) out.push(f)
      }
    } catch {
      /* 目录不存在就当没有历史备份 */
    }
  }
  return [...new Set(out)].sort((a, b) => b.localeCompare(a))
}

/**
 * 取口令；不存在且 allowCreate 时生成并写入 .env.secrets。
 *
 * ⚠️ 2026-10-31 真实事故：口令被**静默重新生成**，导致此前 5 份备份全部变成打不开的死文件
 *    （现象：文件头 GKBK/版本都正常，唯独 GCM 校验过不去，容易误判成"文件损坏"）。
 *    根因不是磁盘或格式，而是「没有口令 → 自动生成一把新的」，老备份当场被换锁。
 *  ⇒ 现在的策略：如果 backups 目录里**已经存在备份**，缺口令时不再自动新建，
 *     而是报错让人明确选择——要不要真的启动一条新链。
 *
 * @returns {{ passphrase: string, created: boolean }}
 */
export function ensurePassphrase(allowCreate = true, options = {}) {
  const { allowReplace = false, extraDirs = [] } = options
  const existing = env('BACKUP_PASSPHRASE')
  if (existing && existing.length >= 16) return { passphrase: existing, created: false }

  if (!allowCreate) {
    throw new Error(
      'server/.env.secrets 缺少 BACKUP_PASSPHRASE（至少 16 字符）。\n' +
        '  首次使用请先跑一次 `node scripts/db-backup.mjs`（会自动生成并提示托管），\n' +
        '  或手工写入一个你妥善保存的口令。',
    )
  }

  // 已有的备份文件 —— 继续自动生成新口令 = 让它们永久失效，必须拦下来
  const prior = listPriorBackups([BACKUP_DIR, ...extraDirs])
  if (prior.length && !allowReplace) {
    throw new Error(
      `server/.env.secrets 里没有 BACKUP_PASSPHRASE，但 backups 目录已有 ${prior.length} 份备份：\n` +
        `    ${prior.slice(0, 3).join('\n    ')}${prior.length > 3 ? '\n    …' : ''}\n` +
        `  这些备份是用**别的口令**加密的。若此刻自动生成新口令，它们将永远打不开。\n` +
        `  请二选一：\n` +
        `    A. 找回旧口令（查 KEY-ESCROW.txt / 密码管理器），写回 BACKUP_PASSPHRASE；\n` +
        `    B. 确认旧备份可以放弃，显式执行：node scripts/db-backup.mjs --new-passphrase\n` +
        `      （建议先把旧文件挪到 server/backups/orphaned/ 留档，别直接删）`,
    )
  }

  const passphrase = crypto.randomBytes(32).toString('base64url')
  fs.appendFileSync(
    SECRETS_FILE,
    `\n# 备份加密口令（AES-256-GCM）。⚠️ 丢失=所有备份永久不可恢复，务必另存到密码管理器\nBACKUP_PASSPHRASE=${passphrase}\n`,
    'utf8',
  )

  // 🔴 B4（D-154）：不再写单槽位 KEY-ESCROW.txt（换一次锁就覆盖一次，旧代次必丢）。
  //    改为按口令指纹一份、只创建不覆盖，任何一次换锁都不会抹掉上一代钥匙。
  writeEscrow(passphrase)

  return { passphrase, created: true }
}

/**
 * 口令指纹：sha256(口令) 的前 12 位十六进制。
 *
 * 存在理由（2026-10-31 事故的直接教训）：口令被静默换掉后，老备份的解密报错是
 * GCM 校验失败 —— 与「文件真的损坏」**完全同一个报错**，于是被误判成文件损坏，
 * 白白丢掉 5 份本来可能救回的备份。
 * 记下每份备份的口令指纹后，恢复时能一句话分清：
 *   · 文件指纹 ≠ 当前口令指纹 ⇒ **口令代次不对**（找回旧口令即可恢复）
 *   · 文件指纹 = 当前口令指纹 ⇒ 才是真的文件损坏
 * 43 字符随机口令无法从 12 位指纹反推，指纹本身不含可用信息。
 */
export function passphraseFingerprint(passphrase) {
  return crypto.createHash('sha256').update(String(passphrase)).digest('hex').slice(0, 12)
}

/**
 * 🔴 B4（D-154）：多代次口令托管。
 * 每把口令写一份 `KEY-ESCROW-<指纹>.txt`，**只创建、绝不覆盖**。
 * 历史事故（2026-10-27→10-30 换锁 2 次、6 份备份里 2 份永久作废）的结构性根因
 * 就是单槽位 `KEY-ESCROW.txt` 被就地覆盖，旧代次钥匙当场消失。
 */
export function writeEscrow(passphrase, dir = BACKUP_DIR) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const fp = passphraseFingerprint(passphrase)
    const file = path.join(dir, `KEY-ESCROW-${fp}.txt`)
    if (fs.existsSync(file)) return file // 幂等：同一代次不重写
    const escrow =
      `Growing-Kids 备份口令托管副本（代次 ${fp}）\n` +
      `生成时间：${new Date().toISOString()}\n` +
      `路径：${SECRETS_FILE} 的 BACKUP_PASSPHRASE\n\n` +
      `${passphrase}\n\n` +
      `⚠️ 本文件只在本机，磁盘损坏时会与备份一起丢失。\n` +
      `   请立刻抄进项目外的密码管理器；换锁时不要删除本文件。\n`
    fs.writeFileSync(file, escrow, { encoding: 'utf8', mode: 0o600 })
    return file
  } catch (e) {
    console.error('[backup] 写多代次口令托管失败（不影响备份本身）', e?.message || e)
    return ''
  }
}

const FINGERPRINT_HEADER =
  '# 备份文件\t口令指纹\t写入时间\n' +
  '# 指纹 = sha256(口令) 前 12 位；恢复失败时用它区分「口令代次不对」与「文件真损坏」\n'

/** 把「文件名 → 口令指纹」追加到 dir/KEY-FINGERPRINTS.txt；失败只告警，绝不影响备份 */
export function recordFingerprint(fileName, passphrase, dir = BACKUP_DIR) {
  try {
    // 🔴 B4：每次备份都保证「当前代次钥匙」有一份独立托管（幂等，不覆盖旧代次）
    writeEscrow(passphrase, dir)
    const file = path.join(dir, 'KEY-FINGERPRINTS.txt')
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(file)) fs.writeFileSync(file, FINGERPRINT_HEADER, 'utf8')
    if (fs.readFileSync(file, 'utf8').includes(`\n${fileName}\t`)) return // 幂等
    const line = `${fileName}\t${passphraseFingerprint(passphrase)}\t${new Date().toISOString()}\n`
    fs.appendFileSync(file, line, 'utf8')
  } catch (e) {
    console.error('[backup] 记录口令指纹失败（不影响备份本身）', e?.message || e)
  }
}

/** 查某份备份记录的口令指纹；无记录返回 '' */
export function recordedFingerprint(fileName, dir = BACKUP_DIR) {
  try {
    const file = path.join(dir, 'KEY-FINGERPRINTS.txt')
    if (!fs.existsSync(file)) return ''
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue
      const [name, fp] = line.split('\t')
      if (name === fileName) return fp || ''
    }
  } catch {
    /* 读不到就当没记录 */
  }
  return ''
}

/** 解密失败时的有区分度诊断；无指纹记录返回 ''（表示无法判断） */
export function diagnoseDecryptFailure(fileName, passphrase, dir = BACKUP_DIR) {
  const expected = recordedFingerprint(fileName, dir)
  if (!expected) {
    // 指纹台账是 2026-10-31 才加的，此前的备份没有登记 ⇒ 无法自动比对代次。
    // 但「说不出一句话」本身就是坑：恢复脚本会把空串当成"没有额外信息"直接略过。
    return (
      '该文件未登记口令指纹（生成于指纹台账启用之前），无法自动判断代次。\n' +
      '  ⇒ 若手头有历史口令副本（KEY-ESCROW.txt / 密码管理器 / 截图），可用\n' +
      '    `node scripts/recover-export.mjs --file <该文件> --from-desktop` 逐个候选口令试解；\n' +
      '    解开了会自动补登指纹，下次就不再靠猜。'
    )
  }
  const actual = passphraseFingerprint(passphrase)
  if (expected !== actual) {
    return (
      `口令代次不匹配：该备份用「${expected}」代口令加密，当前口令是「${actual}」代。\n` +
      '  ⇒ 文件本身大概率完好，找回旧口令即可恢复（查 KEY-ESCROW.txt 历史副本 / 密码管理器）。'
    )
  }
  return `口令指纹一致（${actual}）但 GCM 仍失败 ⇒ 这才是真的文件损坏或被改动过。`
}

/** 加密：返回完整文件 Buffer */
export function seal(plainBuffer, passphrase) {  const salt = crypto.randomBytes(SALT_LEN)
  const iv = crypto.randomBytes(IV_LEN)
  const key = deriveKey(passphrase, salt)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plainBuffer), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv, tag, ciphertext])
}

/** 解密：失败抛错（改过字节 / 口令错 / 不是本格式） */
export function open(fileBuffer, passphrase) {
  if (fileBuffer.length < HEADER_LEN + 1) throw new Error('文件过短，不是有效的备份文件')
  if (!fileBuffer.subarray(0, 4).equals(MAGIC)) throw new Error('魔数不匹配：不是 GKBK 备份文件')
  const version = fileBuffer[4]
  if (version !== VERSION) throw new Error(`备份格式版本不支持：${version}（本脚本支持 ${VERSION}）`)
  let off = 5
  const salt = fileBuffer.subarray(off, (off += SALT_LEN))
  const iv = fileBuffer.subarray(off, (off += IV_LEN))
  const tag = fileBuffer.subarray(off, (off += TAG_LEN))
  const ciphertext = fileBuffer.subarray(off)

  const key = deriveKey(passphrase, salt)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    throw new Error('解密失败：口令不对，或备份文件已损坏（GCM 校验不通过）')
  }
}

export const FORMAT_INFO = { MAGIC: 'GKBK', VERSION, HEADER_LEN }

/* ==================================================================
 * 流式 API（2026-11-25 / D-154）
 * ------------------------------------------------------------------
 * 为什么必须流式：旧实现把整库 NDJSON 累积在 `lines[]` 里，再整体
 * gzipSync + seal（三个完整 Buffer 同时在内存）⇒ 峰值 ≈ 3× 数据量。
 * 生产 3.7GB 内存 + swap 已满 98%，`gk-backup-db` 2026-11-23/24/25
 * 连续三天被 OOM killer 杀掉，`gk-backup-files` 自 11-08 起再没成功过。
 *
 * 🔴 格式**零变化**：仍是 "GKBK" + 版本 1 + 16B salt + 12B IV + 16B tag
 *    + 密文。做法是先写 49 字节占位头（tag 位写 0），密文边算边落盘，
 *    最后用 `writeSync(tag, 0, 16, 33)` 把认证标签**回填到固定偏移**。
 *    ⇒ 新写出的文件，老的 `open()`（全量读）照样能解；旧备份，新的
 *      `createSealedReader()` 也能读。没有任何迁移/双格式负担。
 *
 * 内存：读写都是 O(chunk)，与备份体积无关。
 * ================================================================== */

const TAG_OFFSET = MAGIC.length + 1 + SALT_LEN + IV_LEN // 33

/** 在 gzip 之后、加密之前旁路一份 sha256 —— 保持 payloadSha256 语义与旧版一致 */
function hashTap(hash) {
  return new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk)
      cb(null, chunk)
    },
  })
}

/**
 * 流式加密写入器。用法：
 *   const w = createSealedWriter(tmpPath, passphrase)
 *   await w.write('一行\n')            // 或 w.input 交给 pipeline
 *   const info = await w.finish()      // { bytes, payloadSha256 }
 *
 * @param {string} filePath 目标路径（建议先写 .tmp，成功后 rename）
 * @param {string} passphrase
 * @param {{compress?: boolean}} [opts] compress=false 时不做 gzip（files 归档本身已是 tar.gz）
 */
export function createSealedWriter(filePath, passphrase, opts = {}) {
  const compress = opts.compress !== false
  const salt = crypto.randomBytes(SALT_LEN)
  const iv = crypto.randomBytes(IV_LEN)
  const key = deriveKey(passphrase, salt)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const hash = crypto.createHash('sha256')
  const input = new PassThrough()
  const out = fs.createWriteStream(filePath)

  // 先占位写头：tag 此时还不知道，最后回填到偏移 33
  out.write(Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv, Buffer.alloc(TAG_LEN)]))

  const stages = compress
    ? [input, zlib.createGzip({ level: 9 }), hashTap(hash), cipher, out]
    : [input, hashTap(hash), cipher, out]
  const pumping = pipeline(...stages)

  let finished = false

  return {
    /** 直接写一块（内部处理背压；返回 Promise 而不是布尔） */
    async write(chunk) {
      if (!input.write(chunk)) {
        await new Promise((resolve, reject) => {
          const onDrain = () => {
            input.off('error', onErr)
            resolve()
          }
          const onErr = (e) => {
            input.off('drain', onDrain)
            reject(e)
          }
          input.once('drain', onDrain)
          input.once('error', onErr)
        })
      }
    },
    /** 交给 pipeline 用（调用方负责 end 它） */
    input,
    /** 收尾：等落盘、回填认证标签，返回体积与 payload sha256 */
    async finish() {
      if (finished) throw new Error('finish() 只能调用一次')
      finished = true
      // 调用方可能已经用 pipeline 把 input 关掉（tar 归档链路），别二次 end
      if (!input.writableEnded) input.end()
      await pumping // out 已 flush
      const tag = cipher.getAuthTag()
      const fh = await fsp.open(filePath, 'r+')
      try {
        await fh.write(tag, 0, TAG_LEN, TAG_OFFSET)
        await fh.sync() // 头先落盘，断电也不会留下"tag 为 0"的半成品
      } finally {
        await fh.close()
      }
      const st = fs.statSync(filePath)
      return { bytes: st.size, payloadSha256: hash.digest('hex') }
    },
    /** 异常路径：中止并尽力删掉半成品 */
    async abort() {
      try {
        await pumping
      } catch {
        /* 已经在错误路径上 */
      }
      fs.rmSync(filePath, { force: true })
    },
  }
}

/**
 * 流式解密读取器。返回的 `stream` 是**明文**（compress=true 时已解压）。
 * 读完整个流后 GCM 标签才校验 —— 中途 destroy 不会触发完整性检查，
 * 所以「自检」必须把流读到底（见 db-backup 的读回自检）。
 */
export function createSealedReader(filePath, passphrase, opts = {}) {
  const compress = opts.compressed !== false
  const fd = fs.openSync(filePath, 'r')
  let head
  try {
    const st = fs.fstatSync(fd)
    if (st.size < HEADER_LEN + 1) throw new Error('文件过短，不是有效的备份文件')
    head = Buffer.alloc(HEADER_LEN)
    fs.readSync(fd, head, 0, HEADER_LEN, 0)
  } finally {
    fs.closeSync(fd)
  }
  if (!head.subarray(0, 4).equals(MAGIC)) throw new Error('魔数不匹配：不是 GKBK 备份文件')
  const version = head[4]
  if (version !== VERSION) throw new Error(`备份格式版本不支持：${version}（本脚本支持 ${VERSION}）`)
  let off = 5
  const salt = head.subarray(off, (off += SALT_LEN))
  const iv = head.subarray(off, (off += IV_LEN))
  const tag = head.subarray(off, (off += TAG_LEN))

  const key = deriveKey(passphrase, salt)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)

  const hash = crypto.createHash('sha256')
  const src = fs.createReadStream(filePath, { start: HEADER_LEN })
  const out = new PassThrough()
  // 错误要逐级转交，否则解密失败会表现为 out 永远不结束（调用方卡死）
  src.on('error', (e) => decipher.destroy(e))
  decipher.on('error', (e) => out.destroy(e))
  const tapped = hashTap(hash)
  tapped.on('error', (e) => out.destroy(e))

  if (compress) {
    const gunzip = zlib.createGunzip()
    gunzip.on('error', (e) => out.destroy(e))
    tapped.pipe(gunzip).pipe(out)
  } else {
    tapped.pipe(out)
  }
  src.pipe(decipher).pipe(tapped)

  return {
    stream: out,
    /** 读完后取 payload 摘要（未读完前调用会抛错） */
    payloadDigest() {
      try {
        return hash.digest('hex')
      } catch {
        throw new Error('payloadDigest() 必须在流读完之后调用')
      }
    },
  }
}

/**
 * 一次性小工具：流式解密并返回明文 sha256（不保留明文），用于读回自检。
 * @returns {Promise<{ payloadSha256: string, plainBytes: number }>}
 */
export async function digestSealedFile(filePath, passphrase, opts = {}) {
  const reader = createSealedReader(filePath, passphrase, opts)
  let plainBytes = 0
  for await (const chunk of reader.stream) plainBytes += chunk.length
  return { payloadSha256: reader.payloadDigest(), plainBytes }
}
