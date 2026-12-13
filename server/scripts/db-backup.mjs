#!/usr/bin/env node
/**
 * 数据库备份（db-backup.mjs）—— 纯 Node，不依赖 pg_dump
 * ------------------------------------------------------------------
 * 背景（为什么不用 pg_dump）：
 *   本机未安装 PostgreSQL 客户端工具，而计划任务里"找不到命令"是典型的**静默失败**——
 *   任务显示已执行、备份目录空空如也，等到要恢复才发现三个月没有备份。
 *   所以这里用项目已有的 `pg` 依赖自己导数据，零外部二进制。
 *
 * 为什么只导数据、不导结构：
 *   本项目既定原则——`migrations/*.sql` 是 schema 的**唯一真相源**（Drizzle schema.ts 已失真，
 *   见 OPS-18 `R-工程-09`）。恢复流程就是「空库跑 migrations → 灌数据」，
 *   顺带每次演练都在验证迁移链本身是否可用。结构另存一份反而会与 migrations 漂移。
 *
 * 备份链路：
 *   一致性快照（REPEATABLE READ）→ 逐表导出 NDJSON → gzip → AES-256-GCM 加密
 *   → 本地 server/backups/ → 上传百度网盘 /apps/GrowingKids/GrowingKids备份/
 *   → 读回自检（解密+解压+比对 sha256，确认"这份文件真的能恢复"）
 *
 * 用法：
 *   node scripts/db-backup.mjs                 正常备份（本地 + 网盘）
 *   node scripts/db-backup.mjs --no-upload     只备份到本地（排障/离线）
 *   node scripts/db-backup.mjs --keep-local 7 --keep-remote 14
 *                                              本地 7 份 / 网盘 14 份（默认，推荐）
 *   node scripts/db-backup.mjs --keep 30        兼容旧写法：本地与网盘各 30 份
 *                                              显式 --keep-local/--keep-remote 优先
 *   node scripts/db-backup.mjs --out D:/bk     自定义本地目录
 *   node scripts/db-backup.mjs --quiet         只输出一行 JSON（计划任务用）
 *   node scripts/db-backup.mjs --no-purge      跳过「备份前软删残留清理」（排障对照用）
 *   node scripts/db-backup.mjs --purge-dry-run 只打印待清理清单、不真删
 *   node scripts/db-backup.mjs --new-passphrase  已有备份但口令丢了时才用：确认弃旧就新
 *   node scripts/db-backup.mjs --derived always  强制把三张派生表纳入本次备份（排障/手工触发）
 *   node scripts/db-backup.mjs --derived never   强制跳过派生表（⛔ 仅排障，常规备份不得用）
 *
 * D-252（2026-12-12）：派生表是否「有变化」改由 migrations/0046 的变更标记判定（O(1)），
 * 不再全量扫描三表算摘要——那一步实测 144~190 秒，撞上 statement_timeout=120000 会整次失败。
 *
 * D-156（2026-11-26）：备份前会先执行 `gk_purge_soft_deleted`（0044）把历史软删行物理清掉，
 * 保证「备份里不含用户早已删除的数据」。清理失败只告警、不阻断备份。
 *
 * ⚠️ 两道硬守卫（2026-10-31 服务器上真实踩到，别删）：
 *    1) RLS 守卫：备份角色若没有 BYPASSRLS，开了 RLS 的表会被**静默导出 0 行**
 *       ——备份成功、自检也通过，只是表是空的，恢复时才发现数据没了。见 main() 步骤 ⓪。
 *    2) 换锁守卫：.env.secrets 缺口令又检测到已有备份时，不再自动生成新口令
 *       （自动生成 = 让旧备份永久作废）。需用 --new-passphrase 显式确认。
 *
 * 退出码：0 成功 ｜ 1 致命失败 ｜ 2 本地成功但网盘上传失败（需人工关注）
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import pg from 'pg'
import { backupDatabaseUrl, env, maskUrl, pgConfig, PROJECT_ROOT, SERVER_ROOT } from './lib/gk-env.mjs'
import {
  BACKUP_DIR,
  createSealedReader,
  createSealedWriter,
  ensurePassphrase,
  passphraseFingerprint,
  recordFingerprint,
} from './lib/backup-format.mjs'
import { Netdisk } from './lib/netdisk.mjs'
import { installBackupTypeParsers } from './lib/pg-value-fidelity.mjs'

// 🔴 值保真：date 必须保留 PG 文本，否则备份文件里的日期就已经偏了一天
installBackupTypeParsers()

// ---------------- 参数 ----------------
const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
function opt(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]
  const inline = argv.find((a) => a.startsWith(`--${name}=`))
  return inline ? inline.slice(name.length + 3) : fallback
}

const NO_UPLOAD = flag('no-upload')
const QUIET = flag('quiet')
// 显式确认「弃用旧备份、启用新口令」。缺省状态下脚本拒绝自动换锁，见 lib/backup-format.mjs
const NEW_PASSPHRASE = flag('new-passphrase')
// 🔴 本地与网盘保留份数必须能分开设（D-154 续四）：本地盘只有几十 G，网盘空闲 TB 级。
//    --keep 是兼容别名（同时设两端）；显式 --keep-local / --keep-remote 优先。
const LEGACY_KEEP = opt('keep', '')
const KEEP_LOCAL = Math.max(1, Number(opt('keep-local', LEGACY_KEEP || '7')) || 7)
const KEEP_REMOTE = Math.max(1, Number(opt('keep-remote', LEGACY_KEEP || '14')) || 14)
const OUT_DIR = path.resolve(opt('out', BACKUP_DIR))
const PAGE_SIZE = 2000
// B5：文件名自带口令指纹后缀（可选，兼容历史文件）
export const FILE_RE = /^gk-db-(\d{8})-(\d{6})(?:-[0-9a-f]{12})?\.gkbk$/

// 🔴 派生表按需备份（2026-11-25 思傅指示；2026-12-12 D-252 把判据改成 O(1)）
//    三张派生表是源数据的确定性产物，体积大（question_objects 曾 1250MB）。
//    策略：无历史状态 / 变更标记变了 / 行数对不上 / 指向的那份备份已被清理 ⇒ 纳入本次备份；
//    否则跳过（沿用上一次已备份的快照）。状态存本地备份目录，随目录一起留存。
//    ⛔ 不要再退回「全量读三表算多重集摘要」：那是 144~190 秒的顺序扫描
//       （单页 2000 行 3.45s、读 800MB），撞上 pgConfig 的 statement_timeout=120000
//       就会像 2026-12-12 04:27 那次一样整次备份 failed（D-252）。
//    判据来源：migrations/0046 建标记表 + 0047 把触发器改成**行级**
//       （只有真正影响到行才刷新 build_batch；0 行 DML 与「UPDATE 成同样的值」都不刷）。
//       本脚本只读三行比对，毫秒级。⛔ 不能只按 count(*) 判「没变」——内容变而
//       行数不变（update 改正文/图形）会漏判，让备份里派生表变旧而 manifest 写「一致」。
//    ⚠️ 0046 的语句级触发器有过「0 行 DELETE 也刷标记」的缺陷：周 GC（每周日 06:00
//       无条件跑三条 DELETE）会让 06:35 的备份误判「派生表变了」，白备 466MB/18min
//       （D-254，2026-12-13 实证）。行级化后该情形已消除。
const DERIVED_TABLES = ['question_objects', 'question_figures', 'question_inline_figures']
const DERIVED_STATE_FILE = 'DERIVED-SNAPSHOT.json'
const DERIVED_MARKS_TABLE = 'derived_change_marks'
// 排障开关：auto（默认）/ always（强制纳入）/ never（强制跳过，⛔ 常规备份不得用）
const DERIVED_MODE = String(opt('derived', 'auto') || 'auto').toLowerCase()
if (!['auto', 'always', 'never'].includes(DERIVED_MODE)) {
  throw new Error(`--derived 只接受 auto|always|never，收到 "${DERIVED_MODE}"`)
}

/** 状态文件：记录最近一次「含派生表」备份的变更标记、行数与文件名（v2） */
function readDerivedState(dir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, DERIVED_STATE_FILE), 'utf8'))
    return s && typeof s === 'object' && s.tables ? s : null
  } catch {
    return null
  }
}
function writeDerivedState(dir, state) {
  const file = path.join(dir, DERIVED_STATE_FILE)
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

/**
 * O(1) 读三张派生表的变更标记（由 0046 的语句级触发器维护）。
 * 返回 { marks, missing, error }：表不存在/无权限时 error 非空，调用方一律保守纳入，
 * ⛔ 不得把「读不到」当成「没变化」。
 */
async function readChangeMarks(client) {
  try {
    const q = await client.query(
      `select table_name, build_batch, marked_at, last_op, last_by
         from public.${DERIVED_MARKS_TABLE}
        where table_name = any($1::text[])`,
      [DERIVED_TABLES],
    )
    const marks = {}
    for (const r of q.rows) marks[r.table_name] = r
    return { marks, missing: DERIVED_TABLES.filter((t) => !marks[t]), error: '' }
  } catch (e) {
    return { marks: {}, missing: DERIVED_TABLES.slice(), error: e?.message || String(e) }
  }
}

/** 三表行数（实测 count(*) 0.86s/表）——只做交叉校验，不单独作为「没变」的依据 */
async function countDerivedRows(client) {
  const rows = {}
  for (const t of DERIVED_TABLES) {
    const q = await client.query(`select count(*)::bigint as c from public."${t}"`)
    rows[t] = Number(q.rows[0].c)
  }
  return rows
}

function packFingerprints(rows, marks) {
  const fp = {}
  for (const t of DERIVED_TABLES) fp[t] = { rows: rows[t], batch: marks[t]?.build_batch ?? null }
  return fp
}

/**
 * 决定是否把派生表纳入本次备份。
 * 返回 { include, reason, fingerprints, state, costMs }：
 *   include=true  时把三张表并进 backupTables，并把指纹写进 manifest；
 *   include=false 时跳过，manifest.derivedSnapshot 指向上一次含派生表的备份。
 * 判据（任一命中即纳入，全部为「保守方向」）：
 *   标记不可读 / 缺某表标记 / 无状态文件 / 状态是 v1（无标记基线）/
 *   任一表 build_batch 与上次不同 / 行数与上次不同 / 上次快照文件已被清理。
 */
async function decideDerived(client, dir) {
  const t0 = Date.now()
  const state = readDerivedState(dir)
  const marksInfo = await readChangeMarks(client)
  const rows = await countDerivedRows(client)
  const fingerprints = packFingerprints(rows, marksInfo.marks)
  const costMs = Date.now() - t0
  const done = (include, reason) => ({ include, reason, fingerprints, state, costMs })

  if (DERIVED_MODE === 'always') {
    return done(true, '--derived=always 强制纳入（排障/手工触发用）')
  }
  if (DERIVED_MODE === 'never') {
    return { include: false, reason: '--derived=never 强制跳过（⛔ 仅排障，常规备份不得使用）', fingerprints, state, costMs }
  }

  if (marksInfo.error) {
    return done(true, `变更标记不可读（0046 未应用？${marksInfo.error}）—— 保守纳入`)
  }
  if (marksInfo.missing.length) {
    return done(true, `缺变更标记：${marksInfo.missing.join('、')} —— 保守纳入`)
  }
  if (!state) return done(true, '首次备份或状态文件缺失')
  if (!state.marks) {
    return done(true, `状态文件为 v${state.version || 1}（无变更标记基线）—— 纳入一次建立基线`)
  }
  for (const t of DERIVED_TABLES) {
    const prev = state.marks[t]
    const cur = fingerprints[t].batch
    if (!prev || !cur || prev !== cur) {
      const op = marksInfo.marks[t]?.last_op || '?'
      return done(
        true,
        `${t} 已变更（标记 ${String(prev).slice(0, 12)}… → ${String(cur).slice(0, 12)}…，last_op=${op}）`,
      )
    }
  }
  for (const t of DERIVED_TABLES) {
    const prevRows = state.tables?.[t]?.rows
    if (prevRows === undefined || Number(prevRows) !== rows[t]) {
      return done(true, `${t} 行数变化 ${prevRows} → ${rows[t]}（交叉校验，保守纳入）`)
    }
  }
  if (state.backupFile && !fs.existsSync(path.join(dir, state.backupFile))) {
    return done(true, '上一次派生表快照文件已被清理')
  }
  return done(false, '三表变更标记与行数均未变（O(1) 判定）')
}

const startedAt = Date.now()

function log(msg) {
  if (!QUIET) console.log(msg)
}

function writeRunLog(result) {
  try {
    const dir = path.join(SERVER_ROOT, 'logs')
    fs.mkdirSync(dir, { recursive: true })
    const day = new Date().toISOString().slice(0, 10)
    const line = JSON.stringify({ ts: new Date().toISOString(), script: 'db-backup', ...result }) + '\n'
    fs.appendFileSync(path.join(dir, `backup-${day}.log`), line, 'utf8')
  } catch (e) {
    console.error('[backup] 写运行日志失败（不阻断）', e?.message || e)
  }
}

/** JSON 序列化时把 Buffer 编成可逆标记（bytea 列极少，但不能想当然） */
function jsonReplacer(_k, v) {
  return v instanceof Buffer ? { $b64: v.toString('base64') } : v
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 文件名时间戳定长 ⇒ 字符串排序即时间排序；返回"第 keep 新"之外的旧文件 */
function pruneList(files, keep) {
  return [...files].sort((a, b) => b.localeCompare(a)).slice(keep)
}

function readMigrations() {
  const dir = path.join(PROJECT_ROOT, 'migrations')
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((x) => x.endsWith('.sql'))
    .sort()
    .map((f) => {
      const body = fs.readFileSync(path.join(dir, f))
      return { file: f, bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') }
    })
}

/**
 * 流式读回自检：解密 → 解压 → 统计行数 + 解析末行 manifest + 复算 payload sha256。
 *
 * 🔴 必须流式：旧实现是 `readFileSync` + `open` + `gunzipSync` + `split('\n')`，
 *    220MB 备份在 3.7G 内存的机器上吃 ~2GB —— 2026-11-19 那次「写盘成功但读回自检
 *    被 OOM 杀掉」就是这么来的。现在回读只保留一个 chunk + 末行。
 */
async function verifySealed(filePath, passphrase) {
  const reader = createSealedReader(filePath, passphrase)
  reader.stream.setEncoding('utf8') // 内部用 StringDecoder，中文不会在 chunk 边界被劈开
  let lines = 0
  let tail = ''
  let carry = ''
  for await (const text of reader.stream) {
    const buf = carry + text
    let idx = 0
    let nl
    while ((nl = buf.indexOf('\n', idx)) >= 0) {
      const line = buf.slice(idx, nl)
      if (line.trim()) {
        lines += 1
        tail = line
      }
      idx = nl + 1
    }
    carry = buf.slice(idx)
    // 单行不可能这么大；出现就是文件被截断/损坏，别继续吃内存
    if (carry.length > 8 * 1024 * 1024) throw new Error('读回自检失败：单行超过 8MB，文件可能已损坏')
  }
  if (carry.trim()) {
    lines += 1
    tail = carry
  }

  let manifestOk = false
  try {
    const obj = JSON.parse(tail)
    manifestOk = Array.isArray(obj?.__manifest?.tables)
  } catch {
    manifestOk = false
  }
  return { payloadSha256: reader.payloadDigest(), rows: lines, manifestOk }
}

async function main() {
  const url = backupDatabaseUrl()
  log(`[backup] 开始 · 源库 ${maskUrl(url)}`)
  log(`[backup] 保留策略：本地 ${KEEP_LOCAL} 份 / 网盘 ${KEEP_REMOTE} 份${LEGACY_KEEP ? '（--keep 兼容别名）' : ''}`)

  const client = new pg.Client(pgConfig(url))
  await client.connect()
  let tmpPath = ''

  try {
    // ⓪ RLS 守卫（2026-10-31 服务器上真实踩到，务必保留）
    //    开了 RLS 且没有 policy 的表，对「非 owner 且无 BYPASSRLS」的角色会**静默返回 0 行**：
    //    备份照常成功、读回自检照常通过，只是那张表的内容是空的——等到真正要恢复才发现。
    //    本项目 `ocr_results` 就是这种表（迁移后 14 行，备份却只导出 0 行）。
    //    ⇒ 宁可当场报错中止，也不要产出一份看起来完美、实则缺数据的备份。
    //    修法（一次性）：ALTER ROLE <备份角色> BYPASSRLS;
    const rlsRow = await client.query(
      `select coalesce(json_agg(c.relname order by c.relname), '[]'::json) as names
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (c.relrowsecurity or c.relforcerowsecurity)`,
    )
    const selfRow = await client.query(
      `select current_user as u,
              (select rolbypassrls from pg_roles where rolname = current_user) as bypass`,
    )
    const rlsTables = rlsRow.rows[0].names || []
    if (rlsTables.length && selfRow.rows[0].bypass !== true) {
      throw new Error(
        `备份角色 "${selfRow.rows[0].u}" 没有 BYPASSRLS，而以下表启用了 RLS：${rlsTables.join('、')}。\n` +
          `  ⇒ 这些表会被**静默导出为 0 行**（不报错、自检也过，但恢复时数据是空的）。\n` +
          `  解决：alter role ${selfRow.rows[0].u} bypassrls;`,
      )
    }
    if (rlsTables.length) log(`[backup] RLS 表 ${rlsTables.length} 张已确认可读（角色具备 BYPASSRLS）`)

    // ⓪-b 备份前清理软删残留（D-156 / 2026-11-26 思傅指令）
    //     「既然用户选择删除，那就从库里真正删除，或者在每天备份的时候统一进行清理，
    //       完成后再备份。」
    //   · 应用层六处 remove/removeMany 已改物理删除；03:00 的 gk-api 定时任务跑同一个
    //     SQL 函数（0044）做兜底。这里在快照**之前**再兜一次：即使 gk-api 挂了、
    //     定时任务没跑，备份里也不该混着用户早就删掉的垃圾行。
    //   · 必须放在 begin（REPEATABLE READ）**之前**：快照事务是 read only，写不进去。
    //   · 失败只告警不中止 —— 清理是「让备份更干净」，不是「能备份」的前置条件；
    //     备份角色若只有 SELECT 权限，这里会因权限不足跳过，属预期降级。
    if (!flag('no-purge')) {
      try {
        const purgeRow = await client.query('select public.gk_purge_soft_deleted($1, $2) as r', [
          Number(opt('purge-grace-days', '7')) || 7,
          flag('purge-dry-run'),
        ])
        const pr = purgeRow.rows[0]?.r || {}
        const prRows = pr.rowsDeleted || {}
        const prTotal = Object.values(prRows).reduce((s, n) => s + (Number(n) || 0), 0)
        if (flag('purge-dry-run')) {
          log(`[backup] 软删清理（dry-run 未执行）：待删 ${JSON.stringify(pr.rowsToDelete || {})}`)
        } else if (prTotal) {
          log(`[backup] 备份前软删清理：删 ${prTotal} 行 ${JSON.stringify(prRows)}，释放引用 ${pr.hashesReleased ?? 0} 个`)
        } else {
          log('[backup] 备份前软删清理：无残留')
        }
      } catch (e) {
        log(`[backup] ⚠️ 备份前软删清理跳过（${e.message}）；备份照常进行`)
      }
    }

    // ① 一致性快照：所有表必须同一时间点，否则会导出"有订单没用户"这种不可恢复的中间态
    await client.query('begin isolation level repeatable read read only')

    const ver = await client.query('select version() as v')
    const sizeRow = await client.query(
      'select pg_database_size(current_database()) as bytes, pg_size_pretty(pg_database_size(current_database())) as pretty',
    )
    const tbl = await client.query(
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
    )
    const tables = tbl.rows.map((r) => r.table_name)
    if (!tables.length) throw new Error('public schema 里没有任何表，疑似连错库')

    // 🔴 派生表按需备份（2026-11-25 思傅指示）：只备份一次、有更新才再备。
    //    历史：三张都是源表的确定性产物，可由迁移 + 构建脚本 100% 重建，且体积大
    //    （question_objects 曾 1250MB），2026-11-19 因三张全进 lines[] 读回自检 OOM。
    //    现在 D-154 已全流式、内存与库体积无关，故改为「按需纳入」：
    //      无快照 / 内容或行数变化 / 快照文件已清理 ⇒ 纳入；否则跳过沿用旧快照。
    //    判据一致：备份成功 = RC 0 且日志出现「读回自检通过」。
    //    ⚠️ 恢复端按 manifest.derivedSnapshot.included 决定「直接用快照」还是「重建」。
    const derived = await decideDerived(client, OUT_DIR)
    const excludedTables = derived.include ? [] : tables.filter((t) => DERIVED_TABLES.includes(t))
    const backupTables = derived.include ? tables : tables.filter((t) => !DERIVED_TABLES.includes(t))
    log(`[backup] 派生表决策：${derived.include ? '纳入' : '跳过'}（${derived.reason}；判定耗时 ${derived.costMs}ms）`)
    if (excludedTables.length) log(`[backup] 派生表跳过（沿用快照）：${excludedTables.join('、')}`)

    // ④ 口令 + 流式写入器（2026-11-25 D-154）
    //    🔴 必须流式：旧实现把整库 NDJSON 攒在 lines[] 里，再整体 gzipSync + seal，
    //       峰值≈3× 数据量。生产 3.7G 内存 + swap 已满 98% ⇒ 11-23/24/25 连续三天
    //       被 OOM killer 杀掉（EXIT=137），而 service 无 OnFailure=，完全静默。
    const { passphrase, created } = ensurePassphrase(true, {
      // 服务器上用 --out 指向独立目录，历史备份不在默认 BACKUP_DIR，也要纳入"换锁"检查
      extraDirs: [OUT_DIR],
      allowReplace: NEW_PASSPHRASE,
    })
    if (created) {
      log('')
      log('  ⚠️  已生成备份加密口令并写入 server/.env.secrets 的 BACKUP_PASSPHRASE')
      log('  ⚠️  同时托管在 server/backups/KEY-ESCROW.txt —— 请立刻抄进密码管理器！')
      log('  ⚠️  口令丢失 = 所有备份永久无法恢复，没有后门。')
      log('')
    }

    fs.mkdirSync(OUT_DIR, { recursive: true })
    // B5：指纹进文件名 —— 台账丢了也能从名字判代次（历史文件无后缀，读端兼容）
    const fileName = `gk-db-${stamp()}-${passphraseFingerprint(passphrase)}.gkbk`
    const filePath = path.join(OUT_DIR, fileName)
    tmpPath = `${filePath}.tmp`
    // 格式与旧版字节级一致（GKBK v1），只是改成边导出边加密：内存 O(分页)，与库体积无关
    const writer = createSealedWriter(tmpPath, passphrase)

    // 这些统计量在上传/日志阶段还要用，必须在 try 外声明
    const tableStats = []
    let totalRows = 0
    let ndjsonBytes = 0
    let payloadSha256 = ''
    let sealedBytes = 0

    // ② 逐表分页导出（ctid 键集分页：比 OFFSET 快，大表也不会一次性吃满内存）
    try {
      for (const name of backupTables) {
        let lastCtid = null
        let rows = 0
        for (;;) {
          const sql = lastCtid
            ? `select ctid::text as __ctid, * from public."${name}" where ctid > $1::tid order by ctid limit ${PAGE_SIZE}`
            : `select ctid::text as __ctid, * from public."${name}" order by ctid limit ${PAGE_SIZE}`
          const q = await client.query(sql, lastCtid ? [lastCtid] : [])
          if (!q.rows.length) break
          let buf = ''
          for (const row of q.rows) {
            lastCtid = row.__ctid
            delete row.__ctid
            buf += JSON.stringify({ t: name, r: row }, jsonReplacer) + '\n'
            rows += 1
          }
          ndjsonBytes += Buffer.byteLength(buf)
          await writer.write(buf)
          if (q.rows.length < PAGE_SIZE) break
        }
        tableStats.push({ name, rows })
        totalRows += rows
        log(`[backup]   ${name.padEnd(20)} ${String(rows).padStart(6)} 行`)
      }

      // ③ 清单放最后一行：写数据时还不知道最终行数
      const manifest = {
        format: 'gkbk',
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        source: maskUrl(url),
        pgVersion: String(ver.rows[0].v).split(',')[0],
        databaseBytes: Number(sizeRow.rows[0].bytes),
        databasePretty: sizeRow.rows[0].pretty,
        tables: tableStats,
        tableCount: tableStats.length,
        totalRows,
        excludedTables,
        // 🔴 派生表按需备份（2026-11-25）：恢复端据此判断「快照已在备份里」还是「需重建」。
        derivedSnapshot: {
          included: derived.include,
          reason: derived.reason,
          fingerprints: derived.fingerprints,
          backupFile: derived.include ? fileName : (derived.state?.backupFile || ''),
        },
        // 🔴 P0-②（2026-11-24）：三张派生表都排除、都必须重建。
        // 旧版 rebuild 单字符串只列 question_objects ⇒ 灾后恢复另两张永久空表
        // （question_figures 缺图、question_inline_figures 缺公式/内联图），且演练照样绿。
        // rebuildSteps 为结构化清单：script 是相对 server/ 的可移植路径（演练库 / 恢复库
        // 都用本地脚本 + DATABASE_URL 覆盖连接串），command 是生产人工恢复命令，供人照抄。
        rebuildSteps: DERIVED_TABLES.map((table) => ({
          table,
          script: {
            question_objects: 'scripts/question-objects-build.mjs',
            question_figures: 'scripts/netdisk-figure-build.mjs',
            question_inline_figures: 'scripts/netdisk-inline-build.mjs',
          }[table],
          command: {
            question_objects: 'cd /opt/gk/server && sudo -n -u gk node scripts/question-objects-build.mjs --apply',
            question_figures: 'cd /opt/gk/server && sudo -n -u gk node scripts/netdisk-figure-build.mjs --apply',
            question_inline_figures: 'cd /opt/gk/server && sudo -n -u gk node scripts/netdisk-inline-build.mjs --apply',
          }[table],
        })),
        // rebuild 保留作向后兼容（老备份解析不崩）；新流程一律读 rebuildSteps。
        rebuild: excludedTables.includes('question_objects')
          ? 'cd /opt/gk/server && sudo -n -u gk node scripts/question-objects-build.mjs --apply'
          : '',
        migrations: readMigrations(),
        tool: 'server/scripts/db-backup.mjs',
        node: process.version,
      }
      await writer.write(JSON.stringify({ __manifest: manifest }) + '\n')
      await client.query('commit')

      // ⑤ 收尾：回填 GCM 认证标签、拿到体积与 payload 摘要
      const sealedInfo = await writer.finish()
      payloadSha256 = sealedInfo.payloadSha256
      sealedBytes = sealedInfo.bytes
      fs.renameSync(tmpPath, filePath)
      tmpPath = ''
      log(
        `[backup] 快照完成：${tableStats.length} 表 / ${totalRows} 行 / ` +
          `NDJSON ${(ndjsonBytes / 1024).toFixed(1)} KB → 加密 ${(sealedBytes / 1024).toFixed(1)} KB`,
      )
      log(`[backup] 已写入 ${filePath}（${(sealedBytes / 1024).toFixed(1)} KB）`)
      // 记下这份备份用的口令代次指纹：以后解密失败时能分清"口令不对"与"文件真坏了"
      recordFingerprint(fileName, passphrase, OUT_DIR)

      // ⑥ 读回自检：解密 → 解压 → 比对 payload sha256 + 末行 manifest。
      //    🔴 流式做，否则 220MB 备份读回又要 ~2GB 内存，等于把 OOM 从写挪到读。
      const verified = await verifySealed(filePath, passphrase)
      if (verified.payloadSha256 !== payloadSha256) {
        throw new Error('读回自检失败：解密后 sha256 与写入前不一致')
      }
      if (!verified.manifestOk) throw new Error('读回自检失败：末行 manifest 缺失或无法解析（文件可能被截断）')
      if (verified.rows !== totalRows + 1) {
        throw new Error(`读回自检失败：回读 ${verified.rows} 行 ≠ 导出 ${totalRows} 行 + manifest 1 行`)
      }
      log(`[backup] 读回自检通过（解密 + 解压 + sha256 一致 + ${totalRows} 行 + manifest 可解析）`)

      // 派生表状态：只有「本次确实纳入了」才推进快照指针，指向这份已自检通过的文件。
      // 跳过时保持旧状态不动（它仍指向那份含派生表的备份）。写失败不阻断备份本身。
      // v2（D-252）：除行数外还记下**本次备份时的变更标记 build_batch**，
      //   下次只要三表标记与这里一致就判「没变」，不必再全量扫描。
      //   标记读不到（0046 未应用）时不写 marks —— 下次仍会纳入，⛔ 不得写假基线。
      if (derived.include) {
        try {
          const marks = {}
          let marksComplete = true
          const rowsByTable = {}
          for (const t of DERIVED_TABLES) {
            const fp = derived.fingerprints?.[t] || {}
            rowsByTable[t] = { rows: fp.rows ?? null }
            if (fp.batch) marks[t] = fp.batch
            else marksComplete = false
          }
          writeDerivedState(OUT_DIR, {
            version: 2,
            updatedAt: new Date().toISOString(),
            backupFile: fileName,
            ...(marksComplete ? { marks } : {}),
            tables: rowsByTable,
          })
          log(
            `[backup] 派生表快照状态已更新 → ${fileName}` +
              (marksComplete ? `（三表标记 ${Object.values(marks).map((m) => m.slice(0, 12)).join(' / ')}…）` : '（⚠️ 无变更标记，下次仍会纳入）'),
          )
        } catch (e) {
          console.error('[backup] 写派生表快照状态失败（下次会重新纳入，不丢数据）', e?.message || e)
        }
      }
    } catch (e) {
      await writer.abort()
      throw e
    }

    // ⑦ 本地保留策略
    const localPruned = pruneList(
      fs.readdirSync(OUT_DIR).filter((f) => FILE_RE.test(f)),
      KEEP_LOCAL,
    )
    for (const f of localPruned) {
      try {
        fs.unlinkSync(path.join(OUT_DIR, f))
      } catch (e) {
        console.error('[backup] 删旧备份失败', f, e?.message || e)
      }
    }
    if (localPruned.length) log(`[backup] 本地清理 ${localPruned.length} 份旧备份（本地保留 ${KEEP_LOCAL} 份）`)

    // ⑧ 上传网盘
    const result = {
      ok: true,
      file: fileName,
      bytes: sealedBytes,
      payloadSha256,
      tableCount: tableStats.length,
      totalRows,
      keepLocal: KEEP_LOCAL,
      keepRemote: KEEP_REMOTE,
      localPruned: localPruned.length,
      uploaded: false,
      uploadPath: '',
      uploadError: '',
      ms: 0,
    }

    if (!NO_UPLOAD) {
      const nd = new Netdisk()
      if (!nd.enabled()) {
        result.uploadError = `网盘未配置（缺 ${nd.missingKeys().join(' / ')}），仅保留本地副本`
        log(`[backup] ⚠️ ${result.uploadError}`)
      } else {
        try {
          // 🔴 走文件路径而不是把整个文件读进 Buffer：220MB 备份不解，3.5GB 文件归档必炸
          result.uploadPath = await nd.uploadFile(fileName, filePath)
          result.uploaded = true
          log(`[backup] 已上传 ${result.uploadPath}`)

          // 上传后核对大小：网盘"返回成功但文件不完整"是真实存在过的失败模式
          const listed = (await nd.list(nd.root)).find((f) => f.server_filename === fileName)
          if (!listed) throw new Error('上传后目录里找不到该文件')
          if (Number(listed.size) !== sealedBytes) {
            throw new Error(`上传大小不一致：本地 ${sealedBytes}B，网盘 ${listed.size}B`)
          }
          log(`[backup] 网盘校验通过（size ${listed.size}B 一致）`)

          const remote = (await nd.list(nd.root))
            .filter((f) => FILE_RE.test(String(f.server_filename)) && Number(f.isdir) !== 1)
            .map((f) => String(f.server_filename))
          const remotePruned = pruneList(remote, KEEP_REMOTE)
          for (const f of remotePruned) await nd.remove(`${nd.root}/${f}`)
          result.remotePruned = remotePruned.length
          if (remotePruned.length) log(`[backup] 网盘清理 ${remotePruned.length} 份旧备份（网盘保留 ${KEEP_REMOTE} 份）`)
        } catch (e) {
          result.uploadError = e?.message || String(e)
          log(`[backup] ⚠️ 网盘上传失败：${result.uploadError}（本地副本已成功，可人工补传）`)
        }
      }
    }

    result.ms = Date.now() - startedAt
    writeRunLog(result)

    if (QUIET) {
      console.log(
        JSON.stringify({
          ok: true,
          file: result.file,
          rows: result.totalRows,
          uploaded: result.uploaded,
          uploadError: result.uploadError || undefined,
        }),
      )
    } else {
      log(`[backup] 完成，用时 ${(result.ms / 1000).toFixed(1)}s`)
    }

    process.exitCode = result.uploaded || NO_UPLOAD ? 0 : 2
  } finally {
    if (tmpPath) fs.rmSync(tmpPath, { force: true })
    await client.end().catch(() => {})
  }
}

main().catch((e) => {
  const msg = e?.message || String(e)
  console.error(`[backup] ❌ 失败：${msg}`)
  if (e?.stack && env('BACKUP_DEBUG') === '1') console.error(e.stack)
  writeRunLog({ ok: false, error: msg, ms: Date.now() - startedAt })
  process.exitCode = 1
})
