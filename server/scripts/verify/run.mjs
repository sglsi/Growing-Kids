#!/usr/bin/env node
// ============================================================
// 分模块验证套件 —— 总入口
//
//   node scripts/verify/run.mjs                    # 全量
//   node scripts/verify/run.mjs M01 M03            # 只跑指定模块
//   node scripts/verify/run.mjs --list             # 只列出用例清单（Markdown，不连后端）
//   GK_API_BASE=http://192.168.3.242:3001/api node scripts/verify/run.mjs
// ============================================================

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { fileURLToPath, pathToFileURL } from 'url'
import { Runner, BASE, VERIFY_HOST, runTag } from './lib/harness.mjs'
import { printSummary, writeReports } from './lib/reporter.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MOD_DIR = path.join(HERE, 'modules')
const REPO_ROOT = path.resolve(HERE, '../../..')

/**
 * 采集代码版本（GK-QA-15 §4.7 P1-2）。
 *
 * 为什么必须有：报告如果只写 base/total，跨轮比对时无法回答
 * 「这份 227/231 对应哪个 commit、哪个后端」。2026-12-12 那份就缺这两项，
 * 事后只能靠人回忆。`dirty` 尤其重要 —— 工作区有未提交改动时，
 * 结果**不等于**该 commit 的行为，必须在报告里说清（本次实测就是混载）。
 */
function collectGit() {
  const run = (args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const sha = run(['rev-parse', 'HEAD'])
    const branch = run(['rev-parse', '--abbrev-ref', 'HEAD'])
    const status = run(['status', '--porcelain']) || ''
    const dirtyFiles = status ? status.split('\n').filter(Boolean).length : 0
    return { sha, branch, dirty: dirtyFiles > 0, dirty_files: dirtyFiles }
  } catch (e) {
    // 不是仓库/没装 git 时不能让验证本身失败 —— 只如实留空并记原因
    return { sha: null, branch: null, dirty: null, dirty_files: null, error: String(e?.message || e).slice(0, 200) }
  }
}

/**
 * 采集「被后端实际运行的产物」身份（D-251）。
 *
 * 为什么必须有：`git.sha` 只说**套件/源码**是哪个 commit，说不了**后端跑的是哪份 dist**。
 * 2026-12-12 那次就是接口打生产机 11-13 构建的旧 dist、静态模块读本地 HEAD 源码，
 * 一次 run 混两个版本，231 条"全绿"其实不知道在测什么。这里读 build-dist.mjs 写的
 * 元数据，并做**阻断级校验**：产物 commit ≠ 当前 HEAD、或产物构建时工作区 dirty，
 * 直接失败 —— 宁可跑不起来，也不要产出对不上 commit 的绿灯。
 *
 * 元数据缺失时不阻断（静态层/命令门不需要后端产物），但如实记 `known:false`，
 * 由 reporter 在报告里标出来，避免又变成"没人知道打的是哪份"。
 */
function collectArtifact(git) {
  const p = process.env.GK_ARTIFACT_META || path.join(REPO_ROOT, '.tmp/verify-artifact.json')
  if (!fs.existsSync(p)) {
    return { known: false, source: p, note: '未提供产物元数据（先跑 scripts/verify/env/build-dist.mjs）' }
  }
  let meta
  try {
    meta = JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch (e) {
    return { known: false, source: p, note: `元数据解析失败：${String(e?.message || e).slice(0, 160)}` }
  }

  const art = {
    known: true,
    source: p,
    sha: meta.git?.sha ?? null,
    branch: meta.git?.branch ?? null,
    dirty_at_build: meta.git?.dirty ?? null,
    dirty_files_at_build: meta.git?.dirty_files ?? null,
    tree_fingerprint: meta.dist?.tree_fingerprint ?? null,
    files: meta.dist?.files ?? null,
    built_at: meta.built_at ?? null,
    built_on_node: meta.built_on?.node ?? null,
    matches_head: meta.git?.sha && git?.sha ? meta.git.sha === git.sha : null,
  }

  // ---- 阻断级校验 ----
  const problems = []
  if (art.matches_head === false) {
    problems.push(`产物对应 ${String(art.sha).slice(0, 12)}，但当前 HEAD 是 ${String(git.sha).slice(0, 12)} —— 测试会跑在别人的代码上`)
  }
  if (art.dirty_at_build === true && process.env.GK_ALLOW_DIRTY_ARTIFACT !== '1') {
    problems.push(`产物构建时工作区 dirty（${art.dirty_files_at_build} 个文件），无法对应任何 commit`)
  }
  if (art.matches_head === null) {
    problems.push('缺少 git sha（套件不在仓库内运行？），无法核对产物身份')
  }
  if (problems.length) {
    console.error('\n\x1b[31m产物一致性校验未通过\x1b[0m（D-251）')
    for (const s of problems) console.error(`  · ${s}`)
    console.error('  处理：node scripts/verify/env/build-dist.mjs --upload 重新构建对应 HEAD 的产物')
    console.error('        确属临时排查可加 GK_ALLOW_DIRTY_ARTIFACT=1 显式放行（结果不得记作某 commit 的结论）\n')
    process.exit(1)
  }
  return art
}

/** 采集运行环境（只取白名单键，⛔ 不落任何密钥/口令） */
function collectEnv() {
  return {
    // ⚠️ 口径：这里记的是**套件进程**的环境，不是后端实例的环境。
    //    后端实例自己的覆盖项（SERVER_PORT / SUPABASE_URL / THROTTLE_LIMIT …）
    //    在部署侧，不在本文件里；别把这里的 (unset) 读成"后端用的是默认值"。
    scope: 'suite-process',
    // 本次跑了哪些模块（§4.7 的 `scope`）：空=全量，否则是模块 id 列表
    module_scope: filter.length ? filter.join(',') : 'all',
    module_count: runner.modules.filter((m) => !filter.length || filter.includes(m.id)).length,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    verify_host: VERIFY_HOST,
    verify_host_source: process.env.GK_VERIFY_HOST ? 'env' : 'auto',
    run_tag: runTag,
    api_base: BASE,
    db_provider: process.env.DB_PROVIDER || '(unset)',
    throttle_limit: process.env.THROTTLE_LIMIT || '(unset/default 300)',
    timeout_ms: Number(process.env.GK_TIMEOUT || 60000),
    node_env: process.env.NODE_ENV || '(unset)',
  }
}

const argv = process.argv.slice(2)
/**
 * `--list`：把「有哪些用例、断言什么」输出成 Markdown 表格。
 *
 * 存在意义：GK-QA-15 的接口用例清单如果手写，第一次改代码就会与套件脱节。
 * 让它由套件自述生成，文档才可能长期是真的（生成命令写进文档）。
 */
const LIST_ONLY = argv.includes('--list')
const filter = argv.filter((a) => !a.startsWith('-'))

const files = fs.readdirSync(MOD_DIR).filter((f) => f.endsWith('.mjs')).sort()
const runner = new Runner()

for (const f of files) {
  const mod = (await import(pathToFileURL(path.join(MOD_DIR, f)).href)).default
  runner.register(mod)
}

if (LIST_ONLY) {
  // 输出给文档用（GK-QA-15 §4.5 直接贴）：按模块分节，一条用例一行。
  // 表格形式会把 177 条挤进一列，人没法读，也没法在 PR 里 diff。
  let total = 0
  const lines = []
  for (const mod of runner.modules) {
    total += mod.cases.length
    lines.push(`#### ${mod.id} ${mod.title}（${mod.cases.length} 条）`, '')
    for (const c of mod.cases) lines.push(`- ${c.name}`)
    lines.push('')
  }
  lines.push(`合计 **${runner.modules.length} 个模块 / ${total} 条用例**。`)
  console.log(lines.join('\n'))
  process.exit(0)
}

// 产物一致性校验必须**先于**跑用例（D-251）：宁可跑不起来，也不产出一份
// 「不知道在测哪份 dist」的绿灯。校验不过直接 exit 1，不白跑 78s。
const git = collectGit()
const artifact = collectArtifact(git)

const rep = await runner.run(filter)
printSummary(rep)
const env = collectEnv()
const { jsonPath, mdPath } = writeReports(rep, { base: BASE, host: rep.host, git, env, artifact })

console.log(`报告已写出：`)
console.log(`  · ${path.relative(process.cwd(), mdPath)}`)
console.log(`  · ${path.relative(process.cwd(), jsonPath)}`)
console.log(`  · 代码版本 ${git.sha || '(未知)'}${git.dirty ? `（工作区 ${git.dirty_files} 个未提交改动）` : ''}`)
if (artifact.known) {
  console.log(`  · 后端产物 ${String(artifact.tree_fingerprint || '').slice(0, 16)}…（${artifact.files} 文件，构建于 ${artifact.built_at}）✅ 与 HEAD 一致`)
} else {
  console.log(`  · ⚠️ 后端产物身份未知：${artifact.note}`)
}

process.exit(rep.failed > 0 ? 1 : 0)
