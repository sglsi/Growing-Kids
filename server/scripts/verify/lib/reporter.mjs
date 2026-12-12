// 报告生成：控制台汇总 + Markdown + JSON 落盘

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
/**
 * 仓库根。⚠️ 这里曾经差一级：HERE 是 `server/scripts/verify/lib`，
 * 少退一层会把报告写进 `server/docs/test/`（而那目录在 .gitignore 里），
 * 于是"报告已写出"打出来了、CI 的 artifact 路径却永远找不到文件。
 */
export const ROOT = path.resolve(HERE, '../../../..')
const OUT_DIR = path.join(ROOT, 'docs', 'test')

function pct(n, d) { return d ? `${((n / d) * 100).toFixed(1)}%` : '—' }

export function printSummary(rep) {
  const { total, passed, failed, skipped = 0, byModule, sec } = rep
  console.log(`\n${'─'.repeat(64)}`)
  console.log(`\x1b[1m汇总\x1b[0m  用例 ${total}（执行 ${total - skipped}｜跳过 ${skipped}）｜通过 \x1b[32m${passed}\x1b[0m｜失败 \x1b[31m${failed}\x1b[0m｜耗时 ${sec.toFixed(1)}s\n`)
  console.log('模块'.padEnd(34) + '用例'.padEnd(8) + '通过'.padEnd(8) + '失败'.padEnd(8) + '跳过')
  for (const [k, m] of byModule) {
    // ⚠️ 先把每格补齐宽度再上色：ANSI 转义也算字符长度，
    //    `\x1b[31m0\x1b[0m`.padEnd(8) 会补不够，列就串位（失败 1 跳过 1 会印成 "11"）。
    const pass = m.total - m.failed - (m.skipped || 0)
    const failCell = String(m.failed).padEnd(8)
    console.log(
      k.padEnd(34) + String(m.total).padEnd(8) + String(pass).padEnd(8)
      + (m.failed ? `\x1b[31m${failCell}\x1b[0m` : failCell)
      + String(m.skipped || 0),
    )
  }
  if (skipped) {
    console.log('\n\x1b[33m跳过明细\x1b[0m（主机形态不匹配，非产品问题）')
    for (const r of rep.rows.filter((x) => x.kind === 'skip')) {
      console.log(`  · [${r.id}] ${r.name}\n    ${r.detail}`)
    }
  }
  if (failed) {
    console.log('\n\x1b[31m失败明细\x1b[0m')
    for (const r of rep.rows.filter((x) => !x.ok && x.kind !== 'skip')) {
      console.log(`  · [${r.id}] ${r.name}\n    ${r.detail.replace(/\n/g, '\n    ')}`)
    }
  }
  console.log('')
}

/**
 * 落盘报告。
 *
 * @param meta 必须带 `git` 与 `env`（GK-QA-15 §4.7 P1-2）：没有 commit 与
 *   运行环境的报告无法跨轮对比 —— 2026-12-12 那次就只有 base/total，
 *   事后无法回答「这份结果对应哪份代码、哪个后端」。
 */
export function writeReports(rep, meta = {}) {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const rows = rep.rows
  const skipped = rep.skipped ?? rows.filter((r) => r.kind === 'skip').length
  const failRows = rows.filter((r) => !r.ok && r.kind !== 'skip')
  const skipRows = rows.filter((r) => r.kind === 'skip')

  // ---- JSON（机器可读，便于比对历史） ----
  const jsonPath = path.join(OUT_DIR, `verify-results.json`)
  fs.writeFileSync(jsonPath, JSON.stringify({
    run_at: new Date().toISOString(),
    base: meta.base,
    host: rep.host ?? meta.host,
    git: meta.git ?? null,
    artifact: meta.artifact ?? null,
    env: meta.env ?? null,
    total: rep.total,
    executed: rep.executed ?? (rep.total - skipped),
    passed: rep.passed,
    failed: rep.failed,
    skipped,
    sec: Number(rep.sec.toFixed(2)),
    rows,
  }, null, 2), 'utf8')

  // ---- Markdown（人读，贴进测试文档） ----
  const lines = []
  lines.push('| 模块 | 用例 | 通过 | 失败 | 跳过 | 通过率 |')
  lines.push('|---|---:|---:|---:|---:|---:|')
  for (const [k, m] of rep.byModule) {
    const sk = m.skipped || 0
    lines.push(`| ${k} | ${m.total} | ${m.total - m.failed - sk} | ${m.failed} | ${sk} | ${pct(m.total - m.failed - sk, m.total - sk)} |`)
  }
  lines.push(`| **合计** | **${rep.total}** | **${rep.passed}** | **${rep.failed}** | **${skipped}** | **${pct(rep.passed, rep.total - skipped)}** |`)

  if (skipRows.length) {
    lines.push('')
    lines.push('### 跳过明细')
    lines.push('')
    lines.push('| 模块 | 用例 | 原因 |')
    lines.push('|---|---|---|')
    for (const r of skipRows) {
      lines.push(`| ${r.id} | ${r.name} | ${String(r.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`)
    }
  }

  if (failRows.length) {
    lines.push('')
    lines.push('### 失败明细')
    lines.push('')
    lines.push('| 模块 | 用例 | 类型 | 详情 |')
    lines.push('|---|---|---|---|')
    for (const r of failRows) {
      lines.push(`| ${r.id} | ${r.name} | ${r.kind} | ${String(r.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ') || '—'} |`)
    }
  }

  const g = meta.git || {}
  const e = meta.env || {}
  const a = meta.artifact || {}
  // 产物行必须紧贴代码版本：`git.sha` 只说套件源码是哪个 commit，
  // 说不了后端**实际运行**的是哪份 dist（D-251 的混载正是栽在这个缝里）。
  const artifactLine = a.known
    ? `> 后端产物：${a.tree_fingerprint ? `\`${String(a.tree_fingerprint).slice(0, 16)}…\`` : '(无指纹)'} ｜ ${a.files ?? '?'} 文件 ｜ 构建于 ${a.built_at || '?'} ｜ 产物 commit \`${String(a.sha || '?').slice(0, 12)}\`${a.matches_head ? '（**与 HEAD 一致**）' : ''}`
    : `> 后端产物：**身份未知** —— ${a.note || '未提供元数据'}（⛔ 本结果不能声称"对应某个 commit 的后端"）`
  const mdPath = path.join(OUT_DIR, 'verify-summary.md')
  fs.writeFileSync(mdPath, [
    `# 分模块验证结果（自动生成）`,
    '',
    `> 运行时间：${new Date().toISOString()} ｜ 目标：${meta.base} ｜ 耗时 ${rep.sec.toFixed(1)}s`,
    `> 代码版本：\`${g.sha || '(未知)'}\`${g.branch ? ` @ ${g.branch}` : ''}${g.dirty ? `（**工作区有 ${g.dirty_files} 个未提交改动，结果≠该 commit**）` : '（工作区干净）'}`,
    artifactLine,
    `> 执行主机形态：${rep.host ?? meta.host ?? '(未知)'} ｜ Node ${e.node || '?'} / ${e.platform || '?'} ｜ 后端库：${e.db_provider || '(unset)'}`,
    `> 由 \`server/scripts/verify/run.mjs\` 生成，请勿手工编辑。`,
    '',
    ...lines,
    '',
  ].join('\n'), 'utf8')

  return { jsonPath, mdPath }
}
