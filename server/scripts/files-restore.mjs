#!/usr/bin/env node
/**
 * 文件恢复（files-restore.mjs）—— 解开 files-backup.mjs 产出的 gk-files-*.gkbk
 * ------------------------------------------------------------------
 * 为什么单独写一个：备份如果只是"能写不能读"，等于没备份。
 *   db-restore.mjs 处理 NDJSON；这一归档里装的是 **tar.gz 流**，
 *   所以这里解密后直接喂给 tar 解包，不再自己解析。
 *
 * 用法：
 *   node scripts/files-restore.mjs <备份文件> [目标目录]       解到目标目录
 *   node scripts/files-restore.mjs <备份文件> --list          只看清单，不落盘（体检用）
 *   node scripts/files-restore.mjs <备份文件> --dest /tmp/r   显式指定目录
 *
 * ⚠️ 默认**不覆盖**已有同名文件？不——恢复的语义就是"覆盖回去"，
 *    但目标目录必须是空的或明确指定的，脚本会先拒绝往非空系统目录解压，防止手滑。
 *
 * 退出码：0 成功 ｜ 1 失败
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { createSealedReader, diagnoseDecryptFailure, ensurePassphrase } from './lib/backup-format.mjs'

const argv = process.argv.slice(2)
const flags = new Set(argv.filter((a) => a.startsWith('--')))
const pos = argv.filter((a) => !a.startsWith('--'))

function opt(name, fallback) {
  const inline = argv.find((a) => a.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  const i = argv.indexOf(`--${name}`)
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]
  return fallback
}

const LIST_ONLY = flags.has('--list')
const file = pos[0]
const dest = path.resolve(opt('dest', pos[1] || ''))

if (!file) {
  console.error(
    '用法：node scripts/files-restore.mjs <备份文件.gkbk> [目标目录]\n' +
      '      node scripts/files-restore.mjs <备份文件.gkbk> --list',
  )
  process.exit(1)
}
if (!fs.existsSync(file)) {
  console.error(`找不到备份文件：${file}`)
  process.exit(1)
}

// ① 口令（恢复永不生成新口令，见 ensurePassphrase(false)）
const { passphrase } = ensurePassphrase(false)

function decryptHint() {
  // 区分「旧口令加密」与「文件真损坏」——两者的 GCM 报错可能完全相同
  const hint = diagnoseDecryptFailure(
    path.basename(String(file)),
    passphrase,
    path.dirname(path.resolve(String(file))),
  )
  return hint || '口令不对，或文件被改过（GCM 完整性校验未通过）。'
}

/**
 * 流式列出归档内容（2026-11-25 / D-154）。
 * 🔴 旧实现 readFileSync 把整份归档读进内存 —— 3.5GB 的 files 备份根本不可能，
 *    这也是 gk-backup-files 长期 OOM 的另一半原因。现在边解密边喂 tar。
 */
async function listArchive() {
  const reader = createSealedReader(file, passphrase, { compressed: false })
  const tz = spawn('tar', ['-tzf', '-'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let fileCount = 0
  let entryCount = 0
  const head = []
  let pending = ''
  let stderr = ''
  tz.stdout.setEncoding('utf8')
  tz.stdout.on('data', (d) => {
    const buf = pending + d
    const lines = buf.split('\n')
    pending = lines.pop()
    for (const l of lines) {
      if (!l) continue
      entryCount += 1
      if (!l.endsWith('/')) {
        fileCount += 1
        if (head.length < 20) head.push(l)
      }
    }
  })
  tz.stderr.setEncoding('utf8')
  tz.stderr.on('data', (d) => {
    if (stderr.length < 8000) stderr += d
  })
  const closed = once(tz, 'close')
  try {
    await pipeline(reader.stream, tz.stdin)
  } catch (e) {
    throw new Error(`解密/解压失败：${e?.message || e}\n   ${decryptHint()}`)
  }
  const [code] = await closed
  if (pending) {
    entryCount += 1
    if (!pending.endsWith('/')) {
      fileCount += 1
      if (head.length < 20) head.push(pending)
    }
  }
  if (code !== 0) throw new Error(`归档无法列出（exit=${code}）：${stderr.slice(0, 300)}`)
  return { fileCount, entryCount, head }
}

/** 流式解包到目标目录（再开一路解密流，避免把归档缓存到内存/磁盘） */
async function extractArchive(dest) {
  const reader = createSealedReader(file, passphrase, { compressed: false })
  // ⚠️ --no-overwrite-dir 不是可选项：目标目录若已存在且属主不是当前用户（典型的
  //    「root 建的目录 + gk 用户解包」），tar 会去改它的 mode/utime 而被拒，
  //    报 `Cannot utime: Operation not permitted` 并以失败退出——
  //    文件内容其实已经写出来了，却因为"改不了目录属性"整包判失败，这种假失败最容易误判成备份损坏。
  // ⚠️ 目标目录用 cwd 传、不塞进 -C：Windows 下 `D:\...` 的冒号会被 tar 当成「远程主机:路径」
  //    解析（实测报 Cannot open），Linux 生产不受影响但没必要留这个坑。
  const untar = spawn('tar', ['-xzf', '-', '--no-overwrite-dir', '-C', '.'], {
    cwd: dest,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  untar.stderr.setEncoding('utf8')
  untar.stderr.on('data', (d) => {
    if (stderr.length < 8000) stderr += d
  })
  untar.stdout.resume() // 解包时 tar 不输出内容，排空避免管道阻塞
  const closed = once(untar, 'close')
  try {
    await pipeline(reader.stream, untar.stdin)
  } catch (e) {
    throw new Error(`解密/解压失败：${e?.message || e}\n   ${decryptHint()}`)
  }
  const [code] = await closed
  if (code !== 0) throw new Error(`解包失败（exit=${code}）：${stderr.slice(0, 300)}`)
}

let listing
try {
  listing = await listArchive()
} catch (e) {
  console.error(`❌ ${e?.message || e}`)
  process.exit(1)
}
console.log(`[files-restore] 清单：${listing.fileCount} 个文件 / ${listing.entryCount} 项`)

if (LIST_ONLY) {
  for (const f of listing.head) console.log(`   ${f}`)
  if (listing.fileCount > listing.head.length) console.log(`   … 其余 ${listing.fileCount - listing.head.length} 项`)
  console.log('[files-restore] --list 模式，未落盘')
  process.exit(0)
}

if (!dest) {
  console.error('请指定目标目录：node scripts/files-restore.mjs <文件> <目标目录>')
  process.exit(1)
}

// ③ 目标目录保护：已存在且非空时必须显式确认，避免误解压到错误的根
if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0 && !flags.has('--force')) {
  console.error(
    `目标目录非空：${dest}\n` +
      `  若确认要覆盖，请追加 --force（会与已有同名文件合并覆盖）。`,
  )
  process.exit(1)
}
fs.mkdirSync(dest, { recursive: true })

try {
  await extractArchive(dest)
} catch (e) {
  console.error(`❌ ${e?.message || e}`)
  process.exit(1)
}

// ④ 落盘后自检：数一遍实际文件数，必须和清单一致
let n = 0
const stack = [dest]
while (stack.length) {
  const cur = stack.pop()
  for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
    if (e.isDirectory()) stack.push(path.join(cur, e.name))
    else n += 1
  }
}
if (n !== listing.fileCount) {
  console.error(`❌ 落盘文件数 ${n} ≠ 清单 ${listing.fileCount}，恢复结果不可信，请检查`)
  process.exit(1)
}
console.log(`[files-restore] ✅ 已恢复到 ${dest}（${n} 个文件，数量与清单一致）`)
