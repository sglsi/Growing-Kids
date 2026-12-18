#!/usr/bin/env node
// ============================================================
// 说明书「附录 A：11 个任务照着做」同步脚本（D-277 / GK-SRS-25 §8.8 / P3）
// ═══════════════════════════════════════════════════════════
// 为什么需要它：
//   `src/constants/help-content.ts`（小程序「学习手册」唯一内容源）与
//   `docs/用户使用操作说明书.md/.html` 是两套文案，人工维护必然漂移。
//   P3 约定：说明书的手工章节（设计来由、FAQ 长文）继续手写；
//   11 个任务卡的五段（一句话 / 步骤 / 做完的样子 / 常见卡点 / 常见问题 / 去这里）
//   由本脚本从 help-content.ts 生成，写进说明书带标记的「附录 A」区块。
//
// 用法（在仓库根目录）：
//   node scripts/manual-from-help.mjs          同步生成 md + html 的附录 A 区块
//   node scripts/manual-from-help.mjs --check  只校验：主题标题、步骤数、内容块是否与学习手册一致
//
// 退出码：0 一致｜1 不一致/缺标记（会指出具体主题与文件）
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CONTENT = path.join(ROOT, 'src/constants/help-content.ts')
const MANUAL_MD = path.join(ROOT, 'docs/用户使用操作说明书.md')
const MANUAL_HTML = path.join(ROOT, 'docs/用户使用操作说明书.html')
const START = '<!-- help-tasks:start -->'
const END = '<!-- help-tasks:end -->'
const CHECK = process.argv.includes('--check')

const require = createRequire(import.meta.url)

/** 读取 help-content.ts（用 TypeScript transpile 后动态 import，避免依赖 ts-node） */
async function loadHelpContent() {
  let ts = null
  for (const p of ['server/node_modules/typescript', 'node_modules/typescript']) {
    try {
      ts = require(path.join(ROOT, p))
      break
    } catch {
      /* 试下一个位置 */
    }
  }
  if (!ts) throw new Error('找不到 typescript，无法解析 src/constants/help-content.ts')
  const js = ts.transpileModule(fs.readFileSync(CONTENT, 'utf8'), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const tmp = path.join(ROOT, '.tmp', 'manual-help-content.mjs')
  fs.mkdirSync(path.dirname(tmp), { recursive: true })
  fs.writeFileSync(tmp, js)
  return import(pathToFileURL(tmp).href + '?t=' + Date.now())
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const NOTE = '本节由 `scripts/manual-from-help.mjs` 从 `src/constants/help-content.ts` 生成，与小程序「学习手册」同一份内容；请勿手改，改动后运行 `pnpm manual:sync` 更新（`pnpm manual:check` / 门禁 `M191` 校验一致）。'

function countFaq(tasks) {
  return tasks.reduce((n, t) => n + (t.faq ? t.faq.length : 0), 0)
}

function buildMdInner(tasks) {
  const out = []
  out.push('## 附录 A：11 个任务照着做（与「学习手册」同源）')
  out.push('')
  out.push(`> ${NOTE}`)
  tasks.forEach((t, i) => {
    out.push('')
    out.push(`### A.${i + 1} ${t.title}`)
    out.push('')
    out.push(t.lead)
    out.push('')
    t.steps.forEach((s, j) => out.push(`${j + 1}. ${s}`))
    out.push('')
    out.push(`**做完的样子**：${t.done}`)
    out.push('')
    out.push('**常见卡点**')
    out.push('')
    t.pitfalls.forEach((p) => out.push(`- ${p}`))
    if (t.faq && t.faq.length) {
      out.push('')
      out.push('**常见问题**')
      out.push('')
      t.faq.forEach((f) => out.push(`- **问**：${f.q}　**答**：${f.a}`))
    }
    if (t.go) {
      out.push('')
      out.push(`**去这里**：${t.go.label}`)
    }
  })
  return out.join('\n') + '\n'
}

function buildHtmlInner(tasks) {
  const out = []
  out.push('<h2 id="help-appendix">附录 A：11 个任务照着做（与「学习手册」同源）</h2>')
  out.push(
    '<blockquote><p>本节由 <code>scripts/manual-from-help.mjs</code> 从 <code>src/constants/help-content.ts</code> 生成，与小程序「学习手册」同一份内容；请勿手改，改动后运行 <code>pnpm manual:sync</code> 更新（<code>pnpm manual:check</code> / 门禁 <code>M191</code> 校验一致）。</p></blockquote>',
  )
  tasks.forEach((t, i) => {
    out.push(`<h3 id="help-appendix-${i + 1}">A.${i + 1} ${esc(t.title)}</h3>`)
    out.push(`<p>${esc(t.lead)}</p>`)
    out.push('<ol>' + t.steps.map((s) => `<li>${esc(s)}</li>`).join('') + '</ol>')
    out.push(`<p><strong>做完的样子</strong>：${esc(t.done)}</p>`)
    out.push('<p><strong>常见卡点</strong></p>')
    out.push('<ul>' + t.pitfalls.map((p) => `<li>${esc(p)}</li>`).join('') + '</ul>')
    if (t.faq && t.faq.length) {
      out.push('<p><strong>常见问题</strong></p>')
      out.push(
        '<ul>' +
          t.faq.map((f) => `<li><strong>问</strong>：${esc(f.q)}　<strong>答</strong>：${esc(f.a)}</li>`).join('') +
          '</ul>',
      )
    }
    if (t.go) out.push(`<p><strong>去这里</strong>：${esc(t.go.label)}</p>`)
  })
  return out.join('\n') + '\n'
}

function locate(text, label) {
  const a = text.indexOf(START)
  const b = text.indexOf(END)
  if (a < 0 || b < 0 || b < a) {
    throw new Error(`${label} 缺少 ${START} / ${END} 标记（附录 A 区块的首尾标记）`)
  }
  return { inner: text.slice(a + START.length, b).replace(/^\n/, '').replace(/\n$/, '') }
}

function replaced(text, inner, label) {
  const a = text.indexOf(START)
  const b = text.indexOf(END)
  if (a < 0 || b < 0 || b < a) {
    throw new Error(`${label} 缺少 ${START} / ${END} 标记（附录 A 区块的首尾标记）`)
  }
  return text.slice(0, a + START.length) + '\n' + inner + '\n' + text.slice(b)
}

/** 数某个任务在 md 附录里的步骤行数（`### A.N` 到下一个 `###` 或末尾） */
function mdStepCount(block, i) {
  const start = block.indexOf(`### A.${i + 1} `)
  if (start < 0) return -1
  const next = block.indexOf('\n### A.', start + 4)
  const seg = next >= 0 ? block.slice(start, next) : block.slice(start)
  return (seg.match(/^\d+\. /gm) || []).length
}

/** 数某个任务在 html 附录里的 `<ol><li>` 个数 */
function htmlStepCount(block, i) {
  const start = block.indexOf(`<h3 id="help-appendix-${i + 1}">`)
  if (start < 0) return -1
  const next = block.indexOf('<h3 id="help-appendix-', start + 10)
  const seg = next >= 0 ? block.slice(start, next) : block.slice(start)
  const ol = seg.match(/<ol>([\s\S]*?)<\/ol>/)
  return ol ? (ol[1].match(/<li>/g) || []).length : -1
}

function compare(tasks, mdText, htmlText) {
  const issues = []
  const mdBlock = locate(mdText, 'docs/用户使用操作说明书.md').inner
  const htmlBlock = locate(htmlText, 'docs/用户使用操作说明书.html').inner
  tasks.forEach((t, i) => {
    const mdHead = `### A.${i + 1} ${t.title}`
    if (!mdBlock.includes(mdHead)) issues.push(`md 缺主题标题：${mdHead}`)
    if (!htmlBlock.includes(`<h3 id="help-appendix-${i + 1}">A.${i + 1} ${esc(t.title)}</h3>`)) {
      issues.push(`html 缺主题标题：A.${i + 1} ${t.title}`)
    }
    const mdN = mdStepCount(mdBlock, i)
    if (mdN >= 0 && mdN !== t.steps.length) {
      issues.push(`md 任务「${t.title}」步骤数 ${mdN} ≠ 学习手册 ${t.steps.length}`)
    }
    const htmlN = htmlStepCount(htmlBlock, i)
    if (htmlN >= 0 && htmlN !== t.steps.length) {
      issues.push(`html 任务「${t.title}」步骤数 ${htmlN} ≠ 学习手册 ${t.steps.length}`)
    }
  })
  if (!issues.length) {
    if (mdBlock !== buildMdInner(tasks)) issues.push('md 附录 A 内容与 help-content 不一致（卡点/FAQ/完成标志等有改动）')
    if (htmlBlock !== buildHtmlInner(tasks)) issues.push('html 附录 A 内容与 help-content 不一致（卡点/FAQ/完成标志等有改动）')
  }
  return issues
}

const { HELP_TASKS } = await loadHelpContent()
const tasks = HELP_TASKS
const faqCount = countFaq(tasks)

if (CHECK) {
  const mdText = fs.readFileSync(MANUAL_MD, 'utf8')
  const htmlText = fs.readFileSync(MANUAL_HTML, 'utf8')
  let issues = []
  try {
    issues = compare(tasks, mdText, htmlText)
  } catch (e) {
    issues = [e instanceof Error ? e.message : String(e)]
  }
  if (issues.length) {
    console.error('✗ 说明书与学习手册不一致：')
    issues.forEach((s) => console.error('  - ' + s))
    console.error('  修复：pnpm manual:sync')
    process.exit(1)
  }
  console.log(`✓ 说明书附录与学习手册一致：${tasks.length} 个任务主题、${faqCount} 条 FAQ`)
} else {
  const mdText = fs.readFileSync(MANUAL_MD, 'utf8')
  const htmlText = fs.readFileSync(MANUAL_HTML, 'utf8')
  const nextMd = replaced(mdText, buildMdInner(tasks), 'docs/用户使用操作说明书.md')
  const nextHtml = replaced(htmlText, buildHtmlInner(tasks), 'docs/用户使用操作说明书.html')
  const mdChanged = nextMd !== mdText
  const htmlChanged = nextHtml !== htmlText
  if (mdChanged) fs.writeFileSync(MANUAL_MD, nextMd)
  if (htmlChanged) fs.writeFileSync(MANUAL_HTML, nextHtml)
  console.log(
    `✓ 已同步说明书附录 A：${tasks.length} 个任务主题、${faqCount} 条 FAQ（md ${mdChanged ? '已更新' : '无变化'}，html ${htmlChanged ? '已更新' : '无变化'}）`,
  )
}
