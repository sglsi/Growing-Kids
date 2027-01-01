#!/usr/bin/env node
/**
 * 构建「与当前 commit 严格对应」的后端产物，供接口层验证使用。
 *
 * 存在意义（D-251）：2026-12-12 之前，接口层测试环境用 `cp -al /opt/gk/server/dist`
 * 直接硬链**生产机上 11-13 构建的旧 dist**，而静态模块读的是本地 HEAD 的 src。
 * 结果：一次 run 里混着两个不同版本的代码，231 条"全绿"实际不知道在测什么。
 * 根因不是"这次忘了换"，而是**测试环境搭建没有可复现脚本**，每次靠手写临时命令，
 * 默认行为就是拿现成的（过期的）生产 dist。
 *
 * 本脚本把「构建 → 算指纹 → 打包 → （可选）上传」固化成一条命令：
 *
 *   node scripts/verify/env/build-dist.mjs              # 只构建 + 打包
 *   node scripts/verify/env/build-dist.mjs --upload     # 构建 + 打包 + 传到测试机 /tmp
 *
 * 产物与元数据：
 *   dist/                       全量重建（先删 tsbuildinfo，避免 nest 增量漏编）
 *   .tmp/verify-artifact.json   元数据（git sha/dirty、树指纹、文件数、构建时间）
 *   .tmp/verify-dist.tgz        tar 包（保留 ./ 相对路径，远端直接解压到 dist/）
 *
 * 铁律（与 rules/01 换 dist 六步一致）：
 *   - ⛔ 不跑 `nest build` 增量：先删 `dist/tsconfig.build.tsbuildinfo` 与整个 dist 再全量构建，
 *     否则改了文件也会因为缓存不重编，产物与源码静默不一致。
 *   - 工作区 dirty 时产物无法对应 commit，元数据照实记 dirty，套件侧会**拒绝**在
 *     dirty 产物上宣称「对应某 commit」（需 GK_ALLOW_DIRTY_ARTIFACT=1 显式放行）。
 */
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import zlib from 'zlib'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.resolve(HERE, '..', '..', '..')
const REPO = path.resolve(SERVER, '..')
const DIST = path.join(SERVER, 'dist')
const TMP = path.join(REPO, '.tmp')
const TGZ = path.join(TMP, 'verify-dist.tgz')
const META = path.join(TMP, 'verify-artifact.json')

const UPLOAD = process.argv.includes('--upload')
const REMOTE = process.env.GK_QA_REMOTE || 'ubuntu@42.192.36.120'
const REMOTE_TGZ = '/tmp/gk-qa-dist.tgz'

const log = (s) => console.log(s)

// ---------------------------------------------------------------- ustar 打包
// 只支持普通文件（dist 里全是 .js/.d.ts/.map），够用且行为可预期。
function ustarSplitName(name) {
  if (Buffer.byteLength(name) <= 99) return { prefix: '', base: name }
  const parts = name.split('/')
  const base = parts.pop()
  if (Buffer.byteLength(base) > 100) throw new Error(`tar: 文件名过长 ${name}`)
  return { prefix: parts.join('/'), base }
}

function ustarEntry(name, mtimeMs, buf) {
  const h = Buffer.alloc(512)
  const { prefix, base } = ustarSplitName(name)
  h.write(base, 0, 100, 'utf8')
  h.write('0000644\0', 100, 8, 'ascii')                       // mode
  h.write('0000000\0', 108, 8, 'ascii')                       // uid
  h.write('0000000\0', 116, 8, 'ascii')                       // gid
  h.write(`${buf.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  h.write(`${Math.floor(mtimeMs / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii')
  h.write('        ', 148, 8, 'ascii')                        // chksum 先填空格
  h.write('0', 156, 1, 'ascii')                               // typeflag: 普通文件
  h.write('ustar\0', 257, 6, 'ascii')
  h.write('00', 263, 2, 'ascii')
  h.write('root', 265, 32, 'ascii')                           // uname（远端会 chown，仅占位）
  h.write('root', 297, 32, 'ascii')
  h.write('0000000\0', 329, 8, 'ascii')
  h.write('0000000\0', 337, 8, 'ascii')
  if (prefix) h.write(prefix, 345, 155, 'utf8')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += h[i]
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  const pad = Buffer.alloc((512 - (buf.length % 512)) % 512)
  return Buffer.concat([h, buf, pad])
}

/** 把目录打成 .tar.gz（条目形如 `./main.js`，解压到任意目标目录即得该目录内容） */
function packTarGz(dir, outFile) {
  const chunks = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else {
        const rel = `./${path.relative(dir, p).replace(/\\/g, '/')}`
        const st = fs.statSync(p)
        chunks.push(ustarEntry(rel, st.mtimeMs, fs.readFileSync(p)))
      }
    }
  }
  walk(dir)
  chunks.push(Buffer.alloc(1024)) // 归档结束：两个全零块
  fs.writeFileSync(outFile, zlib.gzipSync(Buffer.concat(chunks), { level: 6 }))
}


function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts })
}

function collectGit() {
  const run = (args) =>
    execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const sha = run(['rev-parse', 'HEAD'])
    const branch = run(['rev-parse', '--abbrev-ref', 'HEAD'])
    // D-380：⛔ 不能对整段输出 trim()——porcelain 每行前 3 字符是状态码列（首行以空格开头），
    // 全局 trim 会吃掉首行前导空格使路径解析错位（首轮「dirty 1 个文件」即此假象）。只去尾部换行。
    const porcelain = execFileSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/[\r\n]+$/, '')
    // D-380：`.workbuddy/` 是台账/记忆（约定**不入 commit**，D-369 起），从不进构建产物
    // ⇒ 不参与 D-251 dirty 判定；否则台账每轮更新都会让产物「永远无法对应 commit」。
    const LEDGER_PREFIX = '.workbuddy/'
    const dirtyFiles = porcelain
      ? porcelain.split('\n').filter(Boolean).filter((l) => {
          const p = l.slice(3).replace(/^"(.*)"$/, '$1')
          return !p.startsWith(LEDGER_PREFIX)
        })
      : []
    return { sha, branch, dirty: dirtyFiles.length > 0, dirty_files: dirtyFiles.length, dirty_list: dirtyFiles.slice(0, 20) }
  } catch {
    return { sha: '(unknown)', branch: '(unknown)', dirty: true, dirty_files: -1, dirty_list: [] }
  }
}

/** 逐文件 sha256 + 按相对路径排序后取总指纹（与远端复核用同一算法） */
function fingerprintDist(root) {
  const rows = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else {
        const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
        rows.push(`${h}  ./${path.relative(root, p).replace(/\\/g, '/')}`)
      }
    }
  }
  walk(root)
  rows.sort((a, b) => a.slice(66).localeCompare(b.slice(66)))
  const tree = crypto.createHash('sha256').update(rows.join('\n')).digest('hex')
  return { files: rows.length, tree_fingerprint: tree }
}

// ---------------------------------------------------------------- 1. 全量重建log('\n▸ 全量重建 dist（先清 tsbuildinfo，避免增量漏编）')
for (const f of ['tsconfig.build.tsbuildinfo', 'tsconfig.tsbuildinfo']) {
  const p = path.join(DIST, f)
  if (fs.existsSync(p)) fs.rmSync(p, { force: true })
}
if (process.env.GK_BUILD_KEEP_OLD_DIST === '1') {
  // 本机（WorkBuddy 沙箱）删除守卫会拦 rmSync(recursive)（ETIMEDOUT on trash binary）。
  // 改为改名保留，由人工确认后清理；只影响本地产物重建，不改产物内容与指纹口径。
  // ⚠️ 必须放到 `.tmp/`：`dist.bak-*` 不被 .gitignore 的 `dist` 规则覆盖，
  //    留在 server/ 下会让工作区变 dirty ⇒ 产物无法对应 commit（D-251 口径失效）。
  if (fs.existsSync(DIST)) {
    const bakDir = path.join(REPO, '.tmp')
    fs.mkdirSync(bakDir, { recursive: true })
    const bak = path.join(bakDir, `dist.bak-${Date.now()}`)
    fs.renameSync(DIST, bak)
    log(`  旧 dist 已改名 .tmp/${path.basename(bak)}（删除守卫拦截，人工清理）`)
  }
} else {
  fs.rmSync(DIST, { recursive: true, force: true })
  log('  dist 已清空')
}

const t0 = Date.now()
// 直接跑 nest CLI 的入口 js，而不是 `npx nest`：Windows 上 npx 是 .cmd，
// execFileSync 不认会 ENOENT；走 process.execPath 跨平台且不经过 shell。
const NEST_CLI = path.join(SERVER, 'node_modules/@nestjs/cli/bin/nest.js')
if (!fs.existsSync(NEST_CLI)) {
  console.error(`找不到 nest CLI：${NEST_CLI}（先在 server/ 下 pnpm install）`)
  process.exit(1)
}
sh(process.execPath, [NEST_CLI, 'build'], { cwd: SERVER })
log(`  nest build 完成，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`)

// tsbuildinfo 是构建缓存，不进产物（否则远端 diff 噪声）
for (const f of ['tsconfig.build.tsbuildinfo', 'tsconfig.tsbuildinfo']) {
  fs.rmSync(path.join(DIST, f), { force: true })
}

// ---------------------------------------------------------------- 2. 指纹 + 元数据
const fp = fingerprintDist(DIST)
const git = collectGit()
const meta = {
  git,
  dist: { ...fp, bytes: 0 },
  built_at: new Date().toISOString(),
  built_on: { node: process.version, platform: `${process.platform}-${process.arch}` },
  builder: 'scripts/verify/env/build-dist.mjs',
}
meta.dist.bytes = (() => {
  let n = 0
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else n += fs.statSync(p).size
    }
  }
  walk(DIST)
  return n
})()

log(`\n▸ 产物`)
log(`  文件数        ${fp.files}`)
log(`  树指纹        ${fp.tree_fingerprint}`)
log(`  体积          ${(meta.dist.bytes / 1048576).toFixed(2)} MiB`)
log(`  commit        ${git.sha.slice(0, 12)} (${git.branch})${git.dirty ? `  ⚠️ dirty ${git.dirty_files} 个文件` : '  clean'}`)

fs.mkdirSync(TMP, { recursive: true })
fs.writeFileSync(META, JSON.stringify(meta, null, 2) + '\n', 'utf8')
log(`  元数据        ${path.relative(REPO, META)}`)

// ---------------------------------------------------------------- 3. 打包
log('\n▸ 打包')
fs.rmSync(TGZ, { force: true })
// 不用系统 tar / Compress-Archive：Windows 上是 bsdtar，对盘符路径与 -C 组合经常报
// "Command failed"，而 zip 又要求远端装 unzip。这里直接写 ustar，GNU tar 通吃，
// 且不依赖任何外部命令（macOS / Linux / Windows 行为一致）。
packTarGz(DIST, TGZ)
const tgzSize = fs.statSync(TGZ).size
log(`  ${path.relative(REPO, TGZ)}  ${(tgzSize / 1024).toFixed(0)} KiB`)

// ---------------------------------------------------------------- 4. 上传（可选）
if (UPLOAD) {
  log(`\n▸ 上传到 ${REMOTE}:${REMOTE_TGZ}`)
  sh('scp', ['-o', 'ConnectTimeout=20', '-o', 'BatchMode=yes', TGZ, `${REMOTE}:${REMOTE_TGZ}`])
  const remote = sh('ssh', [
    '-o', 'ConnectTimeout=20', '-o', 'BatchMode=yes', REMOTE,
    `ls -l ${REMOTE_TGZ} && tar tzf ${REMOTE_TGZ} | wc -l`,
  ])
  log(`  远端：${remote.trim().split('\n').join(' | ')}`)
}

if (git.dirty) {
  log(`\n⚠️ 工作区 dirty：产物**不对应**任何 commit。`)
  log(`   dirty 文件（前 20）：`)
  for (const f of git.dirty_list) log(`     ${f}`)
  log(`   套件侧会拒绝把它记成「对应 ${git.sha.slice(0, 12)}」，除非显式 GK_ALLOW_DIRTY_ARTIFACT=1。`)
}

log('\n✅ 产物已就绪\n')
