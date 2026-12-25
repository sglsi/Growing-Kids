// 模块 239：D-328 复习本「今天→自动」仍只显示今天 —— auto 锚点被固定档 onLoaded 污染
//
// ── 触发（思傅 2026-12-25 安卓真机）─────────────────────────────────────────
//   「复习本点击今天后显示今天新加入的题目，切回自动时依然只显示今天的题目，
//     这个功能以前修复过（D-268），不知道为什么现在又重现了」。
//   根因：点「今天」时 resetAndLoad 清了 autoAnchorRef，但 load() 的 onLoaded
//     又无条件用「今天」列表首条（今天的时间）写回 autoAnchorRef；切回「自动」
//     时 sinceFor('auto') 见 key 匹配、ts=今天 → getSinceFromRange('auto', 今天)
//     算出近 24h 窗口 ⇒ 自动档依旧只显示今天，D-268「今天→自动恢复全量」自救失效。
//   修复：auto 锚点只由「无时间筛选的全量查询」(since 为空) 定，
//     onLoaded 中 autoAnchorRef.current 写入受 `if (!since)` 保护，
//     固定档（今天/近N天）加载不改写锚点 ⇒ 切回自动锚点不匹配 → 全量恢复。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 onLoaded：autoAnchorRef 写入受 if (!since) 保护（带 since 的查询不得改写锚点）
//   A2 resetAndLoad：切非 auto 仍清锚点、切回 auto 上下文未变才算窗口（M182 B3 不回退）
//   B1 文档闭环：台账 D-328 + 当日日志 2026-12-25

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M239', 'D-328 复习本 auto 锚点不被固定档 onLoaded 污染（今天→自动恢复全量）')

const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

const SUBJECT = 'src/pages/subject/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-25.md'

/** 截取具名 const 函数体（到下一个顶层 const 为止，最多 cap 字符） */
function fnBody(src, name, cap = 6000) {
  const i = src.indexOf(`const ${name} = `)
  if (i < 0) return ''
  const rest = src.slice(i + name.length + 8)
  const next = rest.search(/\n  const [a-zA-Z_]+ = /)
  return rest.slice(0, Math.min(next > 0 ? next : cap, cap))
}

const s = stripComments(read(SUBJECT))

m.test('A1 onLoaded：autoAnchorRef 写入受 if (!since) 保护，固定档不改写锚点', (c) => {
  const fn = fnBody(s, 'load', 5000)
  c.ok(!!fn, '找不到 load 函数体')
  if (!fn) return
  const i = fn.indexOf('onLoaded:')
  c.ok(i > 0, 'load 须有 onLoaded 回调')
  const cb = fn.slice(i, i + 900)
  // 关键：if (!since) 必须包住 autoAnchorRef.current 的写入
  c.ok(/if \(!since\) \{[\s\S]{0,260}autoAnchorRef\.current = \{ key: reviewCtxKey\(subjectId, kw, tag, due\), ts \}/.test(cb),
    '🔴 D-328：autoAnchorRef 写入必须受 if (!since) 保护——带 since 的固定档加载不得改写 auto 锚点')
  c.ok(/activeSinceRef\.current = since/.test(cb),
    'activeSinceRef 仍须无条件记录本次列表实际使用的 since（刷新/翻页沿用）')
})

m.test('A2 resetAndLoad：切非 auto 清锚点、切回 auto 上下文未变才算窗口（不回退 M182）', (c) => {
  const fn = fnBody(s, 'resetAndLoad', 3200)
  c.ok(/if \(patch\.range !== 'auto'\) autoAnchorRef\.current = \{ key: '', ts: undefined \}/.test(fn),
    '切到非自动档仍须清掉 auto 锚点（切回自动时才因 key 不匹配 → 全量恢复）')
  c.ok(/sinceFor\('auto', next\.subjectId, next\.keyword, next\.tag, nextDue\)/.test(fn),
    '显式点时间段且上下文未变时才按锚点算 auto 窗口')
})

m.test('B1 文档闭环：台账 D-328 + 当日日志', (c) => {
  const dec = read(DECISION)
  const i = dec.indexOf('## D-328')
  c.ok(i > 0, 'decision-log 须有 D-328 条目')
  const sec = i > 0 ? dec.slice(i, i + 2600) : ''
  c.ok(/onLoaded/.test(sec) && /if \(!since\)|全量查询|since 为空/.test(sec),
    'D-328 须写明根因：onLoaded 无条件写 auto 锚点 / 仅全量查询定锚')
  c.ok(/M239/.test(sec) && /未真机/.test(sec), 'D-328 须登记 M239 与未真机口径')
  const log = read(LOG)
  c.ok(log.includes('D-328') && log.includes('今天→自动'), '当日日志须记 D-328 与今天→自动回归')
})

export default m
