// 模块 159：D-209「文本框固定高度 ⇒ 最后一行半行露在框外」（2026-12-03）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 思傅报：记忆页「内容」框文字较多时，最后一行有一半浮在文本框外侧。
// 真因不在这一个页面，而在「给 `ui/textarea` 传固定高度」这个用法本身：
// 组件把调用方的 `style.height` 原样下发**两份**（壳 + 内层原生 textarea），
// 而壳是 `box-sizing:border-box` 且带 `padding` + `border` ⇒ 壳的内容盒比 height 小。
// 模拟器实测（记忆页 160px 框）：壳 outer 160 / padding 9×2 / border 1×2 ⇒ 内容盒 140，
// 内层照 160 画 ⇒ 内层底边在壳底下方 **10px**（≈ 半行字高）；原生组件不裁剪 ⇒ 露在外面。
//
// 三条修法都实测过，只有「autoHeight + minHeight」成立：
//   ① 内层 `height:'100%'` ⇒ 微信 textarea 不解析百分比，实测塌成 16px；
//   ② 内层 `flex:1 1 auto` / `align-self:stretch` ⇒ 不撑开（宿主高度自己决定）；
//   ③ 把 height 降级成 minHeight 并强开 autoHeight ⇒ 原生内层仍只有 30px（内部滚动）；
//   ④ `autoHeight` + `minHeight` ⇒ 实测 600 字：壳 180→400、内层 380（= 壳内容盒）、
//      溢出 0、内层无内部滚动 ✅
// 所以本项目口径：**调用点一律不给 Textarea 传 `height`**，要初始高度就
// `autoHeight` + `style={{minHeight: N}}`。
//
// ── D-378 唯一例外（2027-01-01，思傅批准破例）─────────────────────────────
// 专注编辑最小实验页 `src/pages/focus-edit/index.tsx`（v2a）要固定高度铺满可用区，
// 写法 = 固定 `height` + 外壳上下 `paddingTop/paddingBottom: 0`（内容盒 === height，内层同高不溢出）
// + 不传 `autoHeight`。门禁 A 只放这一个文件，且必须满足这三条；⛔ 详情页/记忆页仍禁固定 height，
// ⛔ 实验未真机验收/成熟前不得扩散到别的调用点。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 全仓扫描：任何 `<Textarea …/>` 里都不许出现 `height:`（`minHeight:` 不算）
//   B 记忆页契约：内容框必须是 `autoHeight` + `minHeight`，且不再有固定高度
//   C 组件契约：头注释写明 D-209 与三条被否掉的路（防止有人再照「同一份数值写两遍」改）
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块不验证观感/真机手感：几何证据来自开发者工具模拟器的 CDP 实测（记在 D-209）。
// ⛔ 也不得据本模块宣称「所有文本框都不会溢出」——它只保证「不再有人给文本框塞固定高度」。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M159', 'D-209 文本框固定高度反模式：调用点禁 height / 记忆页改 autoHeight')

const ROOT = path.resolve(process.cwd(), '..')
const SRC = path.join(ROOT, 'src')
const TA = 'src/components/ui/textarea.tsx'
const MEM_EDIT = 'src/pages/memory/edit.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-085-文本框固定高度反模式.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 递归列出 src 下所有 .tsx */
const listTsx = (dir) => {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      out.push(...listTsx(p))
    } else if (e.name.endsWith('.tsx')) out.push(p)
  }
  return out
}

const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

m.test('A 全仓 `<Textarea/>` 调用点不得出现固定 height（D-209 反模式）', (c) => {
  const files = listTsx(SRC)
  c.ok(files.length > 20, `应扫到足够多的页面（实际 ${files.length} 个 .tsx）`)
  const bad = []
  let callSites = 0
  /** D-378（v2a 最小实验，思傅批准破例）：唯一获准的固定高度调用点 */
  const FOCUS_FILL_OK = 'src/pages/focus-edit/index.tsx'
  let focusFillSites = 0
  for (const f of files) {
    const src = stripComments(fs.readFileSync(f, 'utf8'))
    // 只截每个 <Textarea … /> 的属性区（D-378：实验页铺满式调用点属性区约 2.4KB，窗口 2000→3200；非贪婪，遇首个 /> 即止）
    const re = /<Textarea\b([\s\S]{0,3200}?)\/>/g
    let hit
    while ((hit = re.exec(src))) {
      callSites++
      const attrs = hit[1]
      // 大小写敏感：`minHeight:` / `maxHeight:` / `lineHeight:` 的 H 是大写，不会误伤
      if (/\bheight\s*:/.test(attrs)) {
        const rel = path.relative(ROOT, f).replace(/\\/g, '/')
        /**
         * D-378 例外（只认这一个文件，且必须按 v2a 合规写法）：
         * 外壳 `box-sizing:border-box` 带 `py-2` 时，内层同高会溢出 16px（D-209 的「半行露框外」）。
         * 获准条件 = 固定 height + 上下 padding 显式归零（外壳内容盒 === height）+ 不传 autoHeight。
         * 其它任何文件传 height 一律照旧阻断；例外不得扩散（成熟前只有实验页）。
         */
        if (rel === FOCUS_FILL_OK) {
          const okFill =
            /paddingTop\s*:\s*0\b/.test(attrs) &&
            /paddingBottom\s*:\s*0\b/.test(attrs) &&
            !/\bautoHeight\b/.test(attrs)
          if (okFill) {
            focusFillSites++
            continue
          }
        }
        bad.push(`${rel}@${src.slice(0, hit.index).split('\n').length}`)
      }
    }
  }
  c.ok(callSites >= 8, `应扫到 ≥8 个 Textarea 调用点（实际 ${callSites}，低于此值说明正则失配）`)
  c.eq(bad.length, 0, `⛔ 这些调用点还在传固定 height（改成 autoHeight + minHeight）：${bad.join(' , ') || '无'}`)
  c.eq(focusFillSites, 1, 'D-378：唯一例外（focus-edit 实验页 v2a 固定高度铺满）必须存在且写法合规（height + 上下 padding 0、无 autoHeight）')
})

m.test('B 记忆页「内容」框：autoHeight + minHeight，不再固定 160px', (c) => {
  const src = stripComments(read(MEM_EDIT))
  // 取内容框那一段（id 锚点到闭合）
  const seg = src.split("id=\"memory-content-box\"")[1] || ''
  // D-351 起中间多了 DockPanelEditor 分支（面板态自绘文本视图），窗口 1200 已被 revealBox 行顶出切片 ⇒ 放到 2400
  const block = seg.slice(0, 2400)
  c.ok(/<Textarea/.test(block), '记忆页内容框应仍在 #memory-content-box 里')
  c.ok(/\bautoHeight\b/.test(block), '内容框必须开 autoHeight（框随内容长高，文字不会跑出去）')
  c.ok(/minHeight\s*:\s*160/.test(block), '内容框保底高度必须是 minHeight:160（初始观感不变）')
  c.eq(/\bheight\s*:/.test(block), false, '⛔ 内容框不得再写固定 height（那正是半行露在框外的成因）')
  c.ok(
    // D-351 起记忆页与详情页同一套：reveal 先走 useSymbolDock.revealBoxReveal（其内部再调 kb.reveal），不再直传 kb.reveal
    /revealBox=\{\{ selector: '#memory-content-box', reveal: (?:kb\.reveal|contentSymbolDock\.revealBoxReveal)[\s\S]{0,120}?\}\}/.test(block) ||
      /kb\.reveal\('#memory-content-box'\)/.test(block),
    '聚焦仍要把框顶进可见区（键盘避让不能丢；D-351 起记忆页走 revealBoxReveal）',
  )
  c.ok(!/caretRatio/.test(block), '⛔ 记忆页拿不到光标（D-208），不许硬传 caretRatio')
})

m.test('C 组件契约：ui/textarea 头注释写明 D-209 与「固定高度三条路都不行」', (c) => {
  const raw = read(TA)
  c.ok(/D-209/.test(raw), '组件头注释必须写明 D-209（否则下一个人还会把 height 写两遍）')
  c.ok(/不要给这个组件传|⛔/.test(raw), '组件头注释必须有「别传 height」的显式禁止')
  c.ok(/minHeight/.test(raw), '组件头注释必须给出替代写法（autoHeight + minHeight）')
  // 反向契约：autoHeight 分支不得下发 height（否则又变成固定高度内部滚动）
  const code = stripComments(raw)
  c.ok(/height:\s*"100%"/.test(code) === false, '⛔ 不许再写 height:"100%"（微信 textarea 不解析百分比，实测塌成 16px）')
  c.ok(/autoHeight\)\s*return\s*\{[^}]*minHeight/.test(code), 'autoHeight 分支只能给 minHeight（高度由内容决定）')
})

m.test('D 文档在场：决策日志 D-209 + 提案 P-085', (c) => {
  const d = read(DECISION)
  c.ok(/## D-209/.test(d), '决策日志应有 D-209')
  c.ok(/minHeight/.test(d), 'D-209 必须写明替代写法（autoHeight + minHeight）')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `提案应存在：${PROPOSAL}`)
})

export default m
