#!/usr/bin/env node
/**
 * 数据库恢复（db-restore.mjs）—— 含「恢复演练」模式
 * ------------------------------------------------------------------
 * 为什么必须有演练模式：
 *   没有演练的备份等于没有备份。文件大小正常、能解密、能解压——都不代表能恢复。
 *   真正会翻车的地方在后面：迁移链跑不通、外键顺序错、序列没重置、列已改过。
 *   这些**只有真的灌进一个空库才会暴露**。
 *
 * 演练怎么做到不碰生产数据：
 *   用 postgres 超级用户（有 CREATEDB）建一个临时库 `gk_rehearsal`
 *   → 在这个空库里原样跑一遍 migrations/
 *   → 灌入备份数据 → 逐表按"行内容多重集 sha256"比对
 *   → 清空 public schema（库本身保留复用）。全程生产库一条语句都没碰。
 *   （migrator 角色没有 CREATE 权限，所以只能用超级用户串，见 .env.migrate.bak-postgres）
 *
 * 用法：
 *   node scripts/db-restore.mjs --verify                      演练最新一份本地备份
 *   node scripts/db-restore.mjs --verify --file backups/x.gkbk
 *   node scripts/db-restore.mjs --verify --netdisk gk-db-....gkbk   （先从网盘拉下来）
 *   node scripts/db-restore.mjs --inspect --file x.gkbk        只读清单，不连库、不建库
 *   node scripts/db-restore.mjs --apply --target <url> --yes   真恢复（会 TRUNCATE，慎用）
 *
 *   --skip-rebuild <表[,表]>   跳过指定派生表重建（演练常用：figure 要重下网盘 + 抽图，
 *                              实测 ~1 条/秒、3.1 万条 8h 以上，日常演练跑不完）。
 *                              `all` = 三张全跳。跳过的表**不算通过**，结论会标「部分通过」。
 *
 * 退出码：0 成功 ｜ 1 失败
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'
import crypto from 'node:crypto'
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import pg from 'pg'
import {
  databaseUrl,
  maskUrl,
  pgConfig,
  PROJECT_ROOT,
  SERVER_ROOT,
  superUserUrl,
  withDatabase,
} from './lib/gk-env.mjs'
import { BACKUP_DIR, createSealedReader, diagnoseDecryptFailure, ensurePassphrase } from './lib/backup-format.mjs'
import { Netdisk } from './lib/netdisk.mjs'
import { installBackupTypeParsers, pgValue } from './lib/pg-value-fidelity.mjs'

// 🔴 值保真：备份端与恢复端必须用同一套类型解析，否则摘要比对本身就会失真
installBackupTypeParsers()

const SERVER_ROOT_FOR_LOG = SERVER_ROOT

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(`--${n}`)
function opt(n, d) {
  const i = argv.indexOf(`--${n}`)
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]
  const inline = argv.find((a) => a.startsWith(`--${n}=`))
  return inline ? inline.slice(n.length + 3) : d
}

const MODE_VERIFY = flag('verify')
const MODE_INSPECT = flag('inspect')
const MODE_APPLY = flag('apply')
const FORCE_PROD = flag('force-prod')
const ASSUME_YES = flag('yes')
// B5：兼容「文件名自带 12 位口令指纹」的新格式（gk-db-YYYYMMDD-HHMMSS-<fp>.gkbk）
const FILE_RE = /^gk-db-\d{8}-\d{6}(?:-[0-9a-f]{12})?\.gkbk$/

/**
 * 演练专用：跳过指定派生表的重建。
 *   --skip-rebuild question_figures,question_inline_figures
 *   --skip-rebuild all
 * 🔴 跳过的表**不计入「完整恢复」验证**，末尾会单独标注；不要拿它当通过凭证。
 */
function parseSkipRebuild() {
  const raw = opt('skip-rebuild')
  if (!raw) return new Set()
  const parts = String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.includes('all')) {
    return new Set(['question_objects', 'question_figures', 'question_inline_figures'])
  }
  return new Set(parts)
}


/** 与 db-backup.mjs 完全一致的序列化规则（比对能成立的前提） */
function jsonReplacer(_k, v) {
  return v instanceof Buffer ? { $b64: v.toString('base64') } : v
}
function jsonReviver(_k, v) {
  if (v && typeof v === 'object' && typeof v.$b64 === 'string' && Object.keys(v).length === 1) {
    return Buffer.from(v.$b64, 'base64')
  }
  return v
}

function fail(msg) {
  console.error(`[restore] ❌ ${msg}`)
  process.exit(1)
}

function latestLocal() {
  if (!fs.existsSync(BACKUP_DIR)) fail(`本地备份目录不存在：${BACKUP_DIR}`)
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => FILE_RE.test(f)).sort((a, b) => b.localeCompare(a))
  if (!files.length) fail('本地没有任何备份文件')
  return path.join(BACKUP_DIR, files[0])
}

/** 取备份文件路径：--file > --netdisk > 本地最新（流式要求落成文件，不再传 Buffer） */
async function resolveSource(tmpDir) {
  const file = opt('file')
  if (file) {
    const p = path.resolve(file)
    if (!fs.existsSync(p)) fail(`文件不存在：${p}`)
    return { filePath: p, label: p }
  }
  const remoteName = opt('netdisk')
  if (remoteName) {
    const nd = new Netdisk()
    if (!nd.enabled()) fail(`网盘未启用（缺 ${nd.missingKeys().join(' / ')}）`)
    const buf = await nd.download(`${nd.root}/${remoteName}`)
    if (!buf) fail(`从网盘下载失败：${remoteName}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    const p = path.join(tmpDir, `download-${remoteName}`)
    fs.writeFileSync(p, buf)
    console.log(`[restore] 已从网盘下载 ${remoteName}（${(buf.length / 1024).toFixed(1)} KB）`)
    return { filePath: p, label: `netdisk:${remoteName}` }
  }
  const p = latestLocal()
  return { filePath: p, label: p }
}

/* ==================================================================
 * 流式解析（2026-11-25 / D-154）
 * ------------------------------------------------------------------
 * 🔴 旧实现 readFileSync → open → gunzipSync → toString → split('\n')，
 *    220MB 备份在 3.7G 内存的机器上要吃掉 3~4GB：2026-11-19 那次「写盘成功、
 *    读回自检被 OOM 杀掉」就是这么来的。恢复端若继续全量读，
 *    「能备份、不能恢复」＝假备份。
 *
 * 做法：扫一遍流，把每张表的数据行**按表落到临时 NDJSON 文件**（用磁盘换内存），
 *      顺带算好行数与内容摘要；之后按外键拓扑序逐表流式读回、分批 INSERT。
 *      内存 ≈ 一个 INSERT 批次，与库体积无关。临时目录在退出时清掉。
 * ================================================================== */

const DIGEST_MOD = 1n << 256n
const DIGEST_ZERO = 0n

/** 单行基数：sha256(规范化 JSON)，与 db-backup 的序列化规则逐字一致 */
function rowHash(row) {
  return BigInt('0x' + crypto.createHash('sha256').update(JSON.stringify(row, jsonReplacer)).digest('hex'))
}
/** 表摘要 = Σ 行基数 mod 2^256：与行顺序无关 ⇒ 等价"内容多重集"比对 */
function digestHex(sum) {
  return (sum % DIGEST_MOD).toString(16).padStart(64, '0')
}

/** 解密 → 解压 → 解析成 { manifest, store }；失败时把「代次不对」与「真损坏」分开说 */
async function openDump(filePath, passphrase, label, tmpDir) {
  fs.mkdirSync(tmpDir, { recursive: true })
  const counts = new Map()
  const sums = new Map()
  const streams = new Map()
  const streamErrs = []
  let manifest = null
  let carry = ''
  const tmpOf = (t) => path.join(tmpDir, `${Buffer.from(t, 'utf8').toString('hex')}.ndjson`)

  const ensureStream = (t) => {
    let ws = streams.get(t)
    if (!ws) {
      ws = fs.createWriteStream(tmpOf(t))
      ws.on('error', (e) => streamErrs.push(e))
      streams.set(t, ws)
    }
    return ws
  }

  const onLine = async (line) => {
    if (!line.trim()) return
    const obj = JSON.parse(line, jsonReviver)
    if (obj.__manifest) {
      manifest = obj.__manifest
      return
    }
    if (!obj.t) return
    counts.set(obj.t, (counts.get(obj.t) || 0) + 1)
    sums.set(obj.t, ((sums.get(obj.t) || DIGEST_ZERO) + rowHash(obj.r)) % DIGEST_MOD)
    const ws = ensureStream(obj.t)
    if (!ws.write(line + '\n')) await once(ws, 'drain')
  }

  try {
    const reader = createSealedReader(filePath, passphrase)
    reader.stream.setEncoding('utf8')
    for await (const text of reader.stream) {
      const buf = carry + text
      let idx = 0
      let nl
      while ((nl = buf.indexOf('\n', idx)) >= 0) {
        await onLine(buf.slice(idx, nl))
        idx = nl + 1
      }
      carry = buf.slice(idx)
    }
    if (carry.trim()) await onLine(carry)
  } catch (e) {
    // ⚠️ 「口令代次不对」与「文件损坏」的报错可能一模一样（GCM / 解压失败），必须补一句区分，
    //    否则会重演 2026-10-31：把旧口令加密的可用备份误判成损坏而丢弃。
    const isNetdisk = String(label).startsWith('netdisk:')
    const name = isNetdisk ? String(label).slice(8) : label ? path.basename(String(label)) : ''
    const dirs = [BACKUP_DIR]
    if (label && !isNetdisk && fs.existsSync(String(label))) {
      dirs.unshift(path.dirname(path.resolve(String(label))))
    }
    let hint = ''
    for (const d of dirs) {
      hint = name ? diagnoseDecryptFailure(name, passphrase, d) : ''
      if (hint) break
    }
    throw new Error(`${e.message}${hint ? `\n  ${hint}` : ''}`)
  }

  for (const ws of streams.values()) {
    const closed = once(ws, 'close').catch(() => {})
    ws.end()
    await closed // 必须等真正 flush，否则随后读临时文件可能是空的
  }
  if (streamErrs.length) throw streamErrs[0]
  if (!manifest) throw new Error('备份文件缺少 manifest（最后一行），文件可能被截断')

  const tables = manifest.tables.map((t) => t.name)
  return {
    manifest,
    store: {
      tables,
      has: (t) => tables.includes(t),
      countOf: (t) => counts.get(t) || 0,
      digestOf: (t) => digestHex(sums.get(t) || DIGEST_ZERO),
      /** 逐行异步迭代（内部按行读临时文件，不会把整表读进内存） */
      rowsOf: async function* (t) {
        const p = tmpOf(t)
        if (!fs.existsSync(p)) return
        const rl = readline.createInterface({ input: fs.createReadStream(p, 'utf8'), crlfDelay: Infinity })
        for await (const line of rl) {
          if (!line.trim()) continue
          // ⚠️ 临时文件里存的是完整行 `{"t":表,"r":行}`，这里必须取 .r：
          //    忘了取就会把 t / r 当成列名（实测报 column "t" of relation ... does not exist）
          const obj = JSON.parse(line, jsonReviver)
          if (obj?.r !== undefined) yield obj.r
        }
      },
    },
  }
}

/** 目标侧表摘要：对任意行集合算同样的加法摘要 */
async function tableDigestOf(rowIter) {
  let sum = DIGEST_ZERO
  for await (const r of rowIter) sum = (sum + rowHash(r)) % DIGEST_MOD
  return digestHex(sum)
}

/**
 * D-154 续（2026-11-25 演练实证）：目标侧核对不能 `select *` 把整表拉进内存。
 * 首次月度演练在 question_objects 重建出 615671 行后，逐表核对阶段
 * `client.query('select * from ...')` 直接把 Node 堆撑到 600MB 上限并 OOM，
 * 演练判红但日志里只留一段 V8 stacktrace——又是一次「备份可用、演练跑不完」。
 *
 * 用 ctid 做 keyset 分页：每批默认 500 行，内存与表大小无关。
 * ctid 只在「无并发写入的恢复库/真恢复目标库」上稳定，符合本脚本的使用前提。
 */
async function* dbRowsOf(client, table, batch = 500) {
  let last = null
  const rel = `public."${table}"`
  for (;;) {
    // 🔴 首页不能只传 $2：pg 会把未绑定的 $1 当成「类型无法确定」而整条失败
    //    （2026-11-25 演练实证：could not determine data type of parameter $1）
    const sql = last
      ? `select ctid, * from ${rel} where ctid > $1::tid order by ctid limit $2`
      : `select ctid, * from ${rel} order by ctid limit ${batch}`
    const { rows } = await client.query(sql, last ? [last, batch] : [])
    if (!rows.length) return
    for (const { ctid, ...row } of rows) yield row
    last = rows[rows.length - 1].ctid
    if (rows.length < batch) return
  }
}

/** 流式核对一张表：返回内容摘要 + 实际行数，供演练/真恢复统一使用 */
async function digestTableFromDb(client, table, batch = 500) {
  let sum = DIGEST_ZERO
  let count = 0
  for await (const row of dbRowsOf(client, table, batch)) {
    sum = (sum + rowHash(row)) % DIGEST_MOD
    count += 1
  }
  return { digest: digestHex(sum), count }
}

/**
 * D-152：恢复后回填迁移账本 schema_migrations。
 *
 * 问题：db-restore 灌完数据后，恢复库里 schema_migrations 是空的（演练库由
 * runMigrations 建表但没记账；真恢复的 --apply 根本不跑 runMigrations）。下次
 * 对这个库跑 migrate.mjs 会把全部 40+ 迁移当「未执行」重跑一遍。
 *
 * 做法：按备份 manifest.migrations 里记录的 filename + sha256 回填。sha256 是
 * 备份那一刻的迁移内容摘要，与 migrate.mjs 的记账口径逐字一致。用 upsert，
 * 已存在的行不覆盖（演练库里 runMigrations 可能已建过同文件，保留其 executed_at）。
 */
async function backfillMigrationLedger(client, manifest, log) {
  const list = Array.isArray(manifest?.migrations) ? manifest.migrations : []
  if (!list.length || !Array.isArray(manifest?.migrations)) {
    log('[restore]   ⚠ 备份无 migrations 清单，跳过账本回填（老版本备份）')
    return { filled: 0 }
  }
  let filled = 0
  for (const m of list) {
    if (!m?.file || !m?.sha256) continue
    const esc = (s) => `'${String(s).replace(/'/g, "''")}'`
    await client.query(
      `insert into schema_migrations (filename, checksum)
       values (${esc(m.file)}, ${esc(m.sha256)})
       on conflict (filename) do nothing`,
    )
    filled++
  }
  log(`[restore]   迁移账本回填 ${filled}/${list.length} 条（恢复库下次 migrate 不会重跑）`)
  return { filled }
}

async function runMigrations(client, log) {
  const dir = path.join(PROJECT_ROOT, 'migrations')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()

  // ⚠️ schema_migrations 是 migrate.mjs 自己的记账表，**不在 migrations/ 里**。
  //    空库直接跑迁移会缺它 ⇒ 后面灌数据报 "relation does not exist"（演练踩过一次）。
  //    DDL 与 migrate.mjs 保持逐字一致，改一边必须改另一边。
  await client.query(`
    create table if not exists schema_migrations (
      id          serial primary key,
      filename    text unique not null,
      checksum    text not null,
      executed_at timestamp with time zone not null default now()
    )
  `)

  for (const f of files) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8')
    await client.query('begin')
    try {
      await client.query(sql)
      await client.query('commit')
      log(`[restore]   迁移 ${f} ✓`)
    } catch (e) {
      await client.query('rollback').catch(() => {})
      throw new Error(`迁移 ${f} 执行失败：${e.message}`)
    }
  }
  return files
}

/**
 * 🔴 P0-②（2026-11-24）：重建三张派生表并断言行数。
 * 派生表不进备份，恢复/演练灌完源数据后必须重建，否则 question_figures /
 * question_inline_figures 永久空表（题目缺图/公式），而旧演练却照样报绿。
 *
 * 关键点：重建脚本读 process.env.DATABASE_URL（question-objects-build.mjs:309-317 /
 * netdisk-figure-build.mjs:120 / netdisk-inline-build.mjs:65），因此这里用 targetUrl
 * 显式覆盖，确保脚本指向演练库/恢复目标库，绝不写到生产库。脚本路径取 manifest.rebuildSteps
 * 的 script（相对 server/），老的 .gkbk 没有该字段时回退到三张表的默认脚本。
 *
 * 返回 { ok:boolean, results:[{table, rows}], reason }；非 0 退出码或空表都判失败。
 */
/**
 * 派生表是否随备份一起带进来了（2026-11-25 按需备份）。
 * 新备份 manifest.derivedSnapshot.included=true ⇒ 三张表已在备份里、已随数据灌入，
 * 此时**绝不能**再跑重建脚本（会重复耗时 8h，且重建产物覆盖备份原值导致比对失败）。
 * 老备份无该字段 ⇒ 走原重建逻辑，保持向后兼容。
 */
function derivedBundled(manifest) {
  return manifest?.derivedSnapshot?.included === true
}

async function rebuildDerivedTables(targetUrl, manifest, log, skipSet = new Set()) {
  const DEFAULT_SCRIPTS = {
    question_objects: 'scripts/question-objects-build.mjs',
    question_figures: 'scripts/netdisk-figure-build.mjs',
    question_inline_figures: 'scripts/netdisk-inline-build.mjs',
  }
  const steps = Array.isArray(manifest?.rebuildSteps) && manifest.rebuildSteps.length
    ? manifest.rebuildSteps
    : Object.entries(DEFAULT_SCRIPTS).map(([table, script]) => ({ table, script }))

  const results = []
  const skipped = []
  for (const step of steps) {
    if (skipSet.has(step.table)) {
      // 🔴 演练专用：figure 重建要重新从网盘下载全部源文件再抽图，实测约 1 条/秒
      //    （3.1 万条 ⇒ 8h 以上），演练里跑不完。跳过时**不算通过**，只在末尾
      //    明确标注「本次未验证该派生表」，避免又一次假绿。
      skipped.push(step.table)
      log(`[restore]   skip ${step.table}（--skip-rebuild 指定，未重建、未验证）`)
      continue
    }
    const script = step.script || DEFAULT_SCRIPTS[step.table]
    if (!script) {
      return { ok: false, results, skipped, reason: `派生表 ${step.table} 无重建脚本配置` }
    }
    const scriptPath = path.join(SERVER_ROOT, script)
    if (!fs.existsSync(scriptPath)) {
      return { ok: false, results, skipped, reason: `重建脚本不存在：${scriptPath}` }
    }
    log(`[restore]   rebuild ${step.table} ← ${script}`)
    const r = spawnSync(process.execPath, [scriptPath, '--apply', '--force'], {
      cwd: SERVER_ROOT,
      env: { ...process.env, DATABASE_URL: targetUrl },
      encoding: 'utf8',
      // 🔴 原来是 30 分钟：figure/inline 重建要逐份从网盘下载 + Python 抽图，
      //    30 分钟内必然被 SIGTERM 杀掉 ⇒ 真恢复一定失败。放宽到 12h（仍是上限，
      //    不是预期耗时），同时保留 --skip-rebuild 供演练绕开。
      timeout: 12 * 60 * 60 * 1000,
    })
    if (r.error) return { ok: false, results, reason: `重建 ${step.table} 启动失败：${r.error.message}` }
    if (r.status !== 0) {
      return {
        ok: false, results,
        reason: `重建 ${step.table} 退出码 ${r.status}：${String(r.stderr || r.stdout || '').slice(-500)}`,
      }
    }
    const check = new pg.Client(pgConfig(targetUrl))
    await check.connect()
    let rows = -1
    try {
      const q = await check.query(`select count(*)::int as n from public."${step.table}"`)
      rows = q.rows[0]?.n ?? -1
    } finally {
      await check.end().catch(() => {})
    }
    results.push({ table: step.table, rows })
    log(`[restore]   rebuild ${step.table} → ${rows} 行`)
    if (rows <= 0) return { ok: false, results, skipped, reason: `重建后 ${step.table} 仍为空（0 行）` }
  }
  return { ok: true, results, skipped }
}

/** 按外键依赖拓扑排序（父表先插入）；自引用边忽略 */
async function topoOrder(client, tables) {
  const q = await client.query(
    `select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent
       from pg_constraint c
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace`,
  )
  const parents = new Map(tables.map((t) => [t, new Set()]))
  for (const { child, parent } of q.rows) {
    const c = child.replace(/^public\./, '').replace(/"/g, '')
    const p = parent.replace(/^public\./, '').replace(/"/g, '')
    if (c === p) continue // 自引用：先插父行再回填，本脚本按单批插入，交给约束延迟即可
    if (parents.has(c) && tables.includes(p)) parents.get(c).add(p)
  }
  const out = []
  const done = new Set()
  let guard = 0
  while (out.length < tables.length && guard++ < tables.length * tables.length + 10) {
    for (const t of tables) {
      if (done.has(t)) continue
      const need = [...parents.get(t)].filter((p) => !done.has(p))
      if (!need.length) {
        out.push(t)
        done.add(t)
      }
    }
  }
  // 兜底：环引用（真实存在时只能靠 SET CONSTRAINTS ALL DEFERRED 或事后修）
  for (const t of tables) if (!done.has(t)) out.push(t)
  return out
}

/**
 * 分批 INSERT。rowIter 可以是数组，也可以是异步迭代器 —— 后者是流式恢复的关键：
 * 按批次推进，内存只有一个批次，不会把整张表（更不会整库）读进内存。
 */
async function insertRows(client, table, rowIter, log) {
  let cols = null
  let colList = ''
  let limit = 200
  let batch = []
  let total = 0
  /** 列名 → data_type：jsonb 与原生数组列的传参方式相反，必须按真实类型分流 */
  let colTypes = new Map()

  const flush = async () => {
    if (!batch.length) return
    const values = []
    const params = []
    let n = 0
    for (const row of batch) {
      const ph = cols.map((c) => {
        // 🔴 必须过 pgValue 且带上列类型：jsonb 直传 JS 数组会被当成 PG 数组字面量
        //    （`[]` → `{}` 静默变形），而 text[] 等原生数组列反而必须原样交给 pg。
        params.push(row[c] === undefined ? null : pgValue(row[c], colTypes.get(c)))
        n += 1
        return `$${n}`
      })
      values.push(`(${ph.join(', ')})`)
    }
    await client.query(`insert into public."${table}" (${colList}) values ${values.join(', ')}`, params)
    total += batch.length
    batch = []
  }

  for await (const row of rowIter) {
    if (!cols) {
      cols = Object.keys(row)
      colList = cols.map((c) => `"${c}"`).join(', ')
      const meta = await client.query(
        `select column_name, data_type from information_schema.columns
          where table_schema = 'public' and table_name = $1`,
        [table],
      )
      colTypes = new Map(meta.rows.map((r) => [r.column_name, r.data_type]))
      // 单条 SQL 的参数上限 65535，按列数算批次
      limit = Math.max(1, Math.min(200, Math.floor(60000 / Math.max(1, cols.length))))
    }
    batch.push(row)
    if (batch.length >= limit) await flush()
  }
  await flush()
  if (total) log(`[restore]   ${table.padEnd(20)} 灌入 ${total} 行`)
}

async function resetSequences(client) {
  const q = await client.query(
    `select table_name, column_name
       from information_schema.columns
      where table_schema = 'public'
        and (column_default like 'nextval%' or is_identity = 'YES')`,
  )
  for (const { table_name, column_name } of q.rows) {
    const seq = await client.query(`select pg_get_serial_sequence($1, $2) as s`, [
      `public.${table_name}`,
      column_name,
    ])
    const seqName = seq.rows[0]?.s
    if (!seqName) continue
    await client.query(
      `select setval($1, coalesce((select max("${column_name}") from public."${table_name}"), 0) + 1, false)`,
      [seqName],
    )
  }
}

/**
 * 把库里的 public schema 清空重建（等价于"回到刚建库的空状态"）。
 *
 * 为什么用「清 schema」而不是「删库再建」：
 *   Supabase 走 pooler，客户端 end() 之后服务端会话仍会滞留几十秒，
 *   `drop database` 会稳定报 "is being accessed by other users"（实测连试 10 次 50 秒仍失败）。
 *   而我们本来就是该库的客户端，`drop schema` 不会撞这个限制 —— 更快也更可靠。
 *   附带好处：演练结束后数据被擦掉，实例上**不残留一份用户数据副本**。
 */
async function resetSchema(client) {
  await client.query('drop schema if exists public cascade')
  await client.query('create schema public')
}

async function main() {
  const passphrase = ensurePassphrase(false).passphrase
  // 流式解析的临时落盘目录（按表拆分），退出时一定清掉
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-restore-'))
  process.on('exit', () => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* 退出阶段尽力而为 */
    }
  })

  const { filePath, label } = await resolveSource(tmpDir)
  const t0 = Date.now()

  let parsed
  try {
    parsed = await openDump(filePath, passphrase, label, tmpDir)
  } catch (e) {
    fail(`解析备份失败：${e.message}`)
  }
  const { manifest, store } = parsed
  // 0 行的表在 NDJSON 里没有任何行 ⇒ 不会产生临时文件。store.digestOf 对空表返回零摘要，
  // 这样「空表在恢复后变成不存在」这类问题仍能被比对抓到。

  console.log(`[restore] 来源 ${label}`)
  console.log(
    `[restore] 备份时间 ${manifest.createdAt} ｜ ${manifest.tableCount} 表 / ${manifest.totalRows} 行 ｜ ` +
      `源库 ${manifest.databasePretty} ｜ ${manifest.pgVersion}`,
  )

  if (MODE_INSPECT) {
    console.log('\n表'.padEnd(24) + '行数')
    for (const t of manifest.tables) console.log(`  ${t.name.padEnd(22)} ${String(t.rows).padStart(6)}`)
    console.log(`\n迁移快照（${manifest.migrations.length} 个）：`)
    for (const m of manifest.migrations) console.log(`  ${m.file}  ${m.sha256.slice(0, 12)}`)
    return
  }

  // ---------------- 演练 ----------------
  if (MODE_VERIFY) {
    const suUrl = superUserUrl()
    // 固定库名：反复演练只用一个壳，不会在实例上越积越多
    const dbName = 'gk_rehearsal'
    const admin = new pg.Client(pgConfig(suUrl))
    await admin.connect()
    const log = (m) => console.log(m)

    let target = null
    try {
      const exists = (
        await admin.query('select 1 from pg_database where datname = $1', [dbName])
      ).rowCount
      if (!exists) {
        await admin.query(`create database "${dbName}"`)
        log(`[restore] 已建演练库 ${dbName}（${maskUrl(suUrl)}）`)
      } else {
        log(`[restore] 复用演练库 ${dbName}`)
      }

      target = new pg.Client(pgConfig(withDatabase(suUrl, dbName)))
      await target.connect()
      await resetSchema(target)
      log('[restore] public schema 已清空（回到空库状态）')

      {
        const migFiles = await runMigrations(target, log)
        log(`[restore] 迁移链 ${migFiles.length} 个文件全部执行成功`)

        const order = await topoOrder(target, store.tables)
        log(`[restore] 按外键依赖排序：${order.join(' → ')}`)

        await target.query('begin')
        // 🔴 runMigrations 已经往 schema_migrations 写了记录，而备份里同样有这张表
        //    ⇒ 必须先清空再按备份原样灌入，否则 id 主键必冲突。
        //    （D-152 遗留缺口：这套演练此前没有真正在生产跑过，第一次跑就撞
        //      `duplicate key value violates unique constraint "schema_migrations_pkey"`）
        if (order.includes('schema_migrations')) {
          await target.query('truncate table public.schema_migrations restart identity')
        }
        for (const t of order) await insertRows(target, t, store.rowsOf(t), log)
        await resetSequences(target)
        await target.query('commit')
        log('[restore] 数据灌入完成，序列已重置')

        // D-152：回填迁移账本 —— 放在灌数据之后（备份里若缺某条则补齐，已有则 do nothing）
        const ledger = await backfillMigrationLedger(target, manifest, log)

        // 🔴 P0-②：灌完源数据后重建三张派生表并断言非空——重建失败演练必须判红
        //    2026-11-25 按需备份：若快照已随本备份带入，则跳过重建（数据已在），
        //    且这次演练可对三张表做真实内容比对——结论升级为「完整通过」。
        const skipRebuild = parseSkipRebuild()
        let rebuild
        if (derivedBundled(manifest)) {
          log('[restore] 派生表已随备份带入（derivedSnapshot.included=true），跳过重建，直接校验内容')
          rebuild = { ok: true, results: [], skipped: [] }
        } else {
          rebuild = await rebuildDerivedTables(
            withDatabase(suUrl, dbName),
            manifest,
            log,
            skipRebuild,
          )
        }
        if (!rebuild.ok) log(`[restore]   ✗ 派生表重建失败：${rebuild.reason}`)

        // 逐表比对：内容多重集 sha256
        let okCount = 0
        const mismatches = []
        for (const t of store.tables) {
          // 🔴 不能 select * 整表进内存：question_objects 重建后 61.5 万行，实测 OOM
          const { digest: gotDigest, count: gotCount } = await digestTableFromDb(target, t)
          if (gotDigest === store.digestOf(t)) {
            okCount += 1
          } else {
            mismatches.push({ table: t, want: store.countOf(t), got: gotCount })
          }
        }

        const gotTables = (
          await target.query(
            `select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'`,
          )
        ).rows.map((r) => r.table_name)
        const missing = gotTables.filter((t) => !store.has(t))
        const extra = store.tables.filter((t) => !gotTables.includes(t))

        console.log('')
        console.log(`[restore] ===== 演练结果 =====`)
        console.log(`[restore] 逐表内容比对：${okCount}/${store.tables.length} 表完全一致`)
        if (mismatches.length) {
          for (const m of mismatches) console.log(`[restore]   ✗ ${m.table}：备份 ${m.want} 行 / 恢复后 ${m.got} 行`)
        }
        if (missing.length) console.log(`[restore]   ⚠️ 迁移新建但备份中没有的表（正常，须经 rebuild 重建）：${missing.join(', ')}`)
        if (extra.length) console.log(`[restore]   ⚠️ 备份有但迁移后不存在（schema 漂移）：${extra.join(', ')}`)
        if (rebuild.results.length) {
          console.log(`[restore] 派生表重建：${rebuild.results.map((r) => `${r.table}=${r.rows}行`).join('、')}`)
        }
        const skippedRebuild = Array.isArray(rebuild.skipped) ? rebuild.skipped : []
        if (skippedRebuild.length) {
          console.log(
            `[restore]   ⚠️ 本次跳过派生表重建：${skippedRebuild.join('、')}` +
              `（--skip-rebuild 指定 ⇒ 这几张表未被验证，不能算「完整恢复」）`,
          )
        }

        // 🔴 D-152：账本未回填也算演练失败——否则恢复库下次 migrate 会重跑全部迁移
        const listLen = Array.isArray(manifest.migrations) ? manifest.migrations.length : 0
        const ledgerOk = listLen === 0 || ledger.filled === listLen
        if (!ledgerOk) log(`[restore]   ✗ 迁移账本回填不全：${ledger.filled}/${listLen}`)

        // 🔴 重建失败也算演练失败：否则「✅ 完整恢复」是假绿，派生表仍空
        const pass = !mismatches.length && !extra.length && rebuild.ok && ledgerOk
        const partial = pass && skippedRebuild.length > 0
        const verdict = partial
          ? `⚠️ 演练部分通过：源数据可完整恢复，但跳过了 ${skippedRebuild.join('、')} 的重建验证`
          : pass
            ? '✅ 演练通过：这份备份可以在空库上完整恢复'
            : '❌ 演练未通过：见上面差异'
        console.log(`[restore] ${verdict}（用时 ${((Date.now() - t0) / 1000).toFixed(1)}s）`)
        if (!pass) process.exitCode = 1

        // 演练留证据：计划任务跑的时候控制台输出会被任务计划程序丢掉，
        // 没有落盘记录就等于"没人能证明演练做过"（合规与自证都需要这条）。
        try {
          fs.mkdirSync(path.join(SERVER_ROOT_FOR_LOG, 'logs'), { recursive: true })
          const line =
            JSON.stringify({
              ts: new Date().toISOString(),
              script: 'db-restore',
              mode: 'verify',
              ok: pass,
              source: label,
              backupCreatedAt: manifest.createdAt,
              tables: store.tables.length,
              rows: manifest.totalRows,
              matched: okCount,
              mismatch: mismatches,
              driftTables: extra,
              derivedRebuild: { ok: rebuild.ok, results: rebuild.results, reason: rebuild.reason || '' },
              migrationLedger: { ok: ledgerOk, filled: ledger.filled, expected: listLen },
              ms: Date.now() - t0,
            }) + '\n'
          fs.appendFileSync(
            path.join(SERVER_ROOT_FOR_LOG, 'logs', `drill-${new Date().toISOString().slice(0, 10)}.log`),
            line,
            'utf8',
          )
        } catch (e) {
          console.error('[restore] 写演练日志失败（不阻断）', e?.message || e)
        }
      }
    } finally {
      // 演练数据是用户数据的副本 ⇒ 结束必须擦掉，实例上不留第二份（隐私）
      if (target) {
        // 失败路径上事务可能已 abort，不先回滚的话 resetSchema 第一条语句就报
        // "current transaction is aborted"（实测踩过），演练库会残留一份用户数据副本
        await target.query('rollback').catch(() => {})
        await resetSchema(target).catch((e) => {
          console.error(`[restore] ⚠️ 清空演练数据失败（请手工 drop schema public cascade）：${e.message}`)
        })
        await target.end().catch(() => {})
      }
      await admin.end().catch(() => {})
    }
    return
  }

  // ---------------- 真恢复 ----------------
  if (MODE_APPLY) {
    const targetUrl = opt('target')
    if (!targetUrl) fail('--apply 必须显式给 --target <连接串>，不允许默认打生产库')
    const prodUrl = databaseUrl()
    const isProd = targetUrl === prodUrl
    if (isProd && !FORCE_PROD) fail('目标就是生产库：确认无误请再加 --force-prod')
    if (!ASSUME_YES) fail('--apply 会清空目标库现有数据，请加 --yes 表示明白')

    console.log(`[restore] ⚠️ 即将把备份灌入 ${maskUrl(targetUrl)}（现有数据将被 TRUNCATE）`)
    const client = new pg.Client(pgConfig(targetUrl))
    await client.connect()
    try {
      const order = await topoOrder(client, store.tables)
      const all = order.map((t) => `public."${t}"`).join(', ')
      await client.query('begin')
      await client.query(`truncate table ${all} restart identity cascade`)
      for (const t of order) await insertRows(client, t, store.rowsOf(t), console.log)
      await resetSequences(client)
      await client.query('commit')
      let okCount = 0
      for (const t of store.tables) {
        // 🔴 与演练路径同一规则：目标侧核对必须流式分批，禁止整表 select *
        const { digest: gotDigest, count: gotCount } = await digestTableFromDb(client, t)
        if (gotDigest === store.digestOf(t)) okCount += 1
        else console.error(`[restore]   ✗ ${t} 比对不一致（备份 ${store.countOf(t)} / 恢复 ${gotCount}）`)
      }
      console.log(`[restore] 恢复完成：${okCount}/${store.tables.length} 表内容一致`)

      // 🔴 P0-②：真恢复同样重建三张派生表；重建失败即抛错，避免交付一个缺图/缺公式的库
      //    2026-11-25 按需备份：快照已随备份带入则不重建（数据已在，避免 8h 白等）。
      const skipRebuildApply = parseSkipRebuild()
      if (derivedBundled(manifest)) {
        console.log('[restore] 派生表已随备份带入，跳过重建（数据已在备份中）')
      } else if (skipRebuildApply.size) {
        console.warn(
          `[restore] ⚠️ --skip-rebuild 生效：${[...skipRebuildApply].join('、')} 不会被重建，` +
            `恢复后这些表是空的（缺图/缺公式），必须择机手动补跑重建脚本`,
        )
      }
      const rebuild = derivedBundled(manifest)
        ? { ok: true, results: [], skipped: [] }
        : await rebuildDerivedTables(targetUrl, manifest, console.log, skipRebuildApply)
      if (!rebuild.ok) throw new Error(`派生表重建失败，恢复未完成：${rebuild.reason}`)
      if (rebuild.results.length) {
        console.log(`[restore] 派生表重建完成：${rebuild.results.map((r) => `${r.table}=${r.rows}行`).join('、')}`)
      }
      if (rebuild.skipped?.length) {
        console.log(`[restore] 派生表跳过：${rebuild.skipped.join('、')}（需手动补跑）`)
      }

      // 🔴 D-152：回填迁移账本，真恢复库下次 migrate 不会把全部迁移重跑
      await backfillMigrationLedger(client, manifest, console.log)
    } finally {
      await client.end().catch(() => {})
    }
    return
  }

  console.log('[restore] 未指定模式。用 --verify（演练）、--inspect（看清单）或 --apply（真恢复）')
  process.exitCode = 1
}

main().catch((e) => fail(e?.message || String(e)))
