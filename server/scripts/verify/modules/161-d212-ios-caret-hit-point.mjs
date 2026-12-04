// 模块 161：D-212「iOS 点哪光标去哪」——坐标 → 字符索引的排版换算（2026-12-04）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// D-211 用裸 textarea 实测确认：iOS 18 + 微信 8.0.56 上，**轻点聚焦时光标一律回到
// 文本开头**，与我们的封装、autoHeight、页面容器全都无关（官方社区置顶帖同款）。
// 于是「点哪光标去哪」在组件层已无路可走 —— 除非换个思路。
//
// 2026-12-04 上午的两条真机实测把路重新打开了：
//   ① 点原生 textarea 时，**外层 View 的 onTouchStart 收到了坐标**（实测 x=202 y=260）
//      ⇒ 「用户点在哪」这件事我们是知道的；
//   ② 受控 `focus` + `selection-start`/`selection-end` **能把光标钉到指定位置**
//      ⇒ 「把光标搬过去」这件事我们做得到（实测「聚焦到第三段行首」成功）。
// 中间缺的只有一件事：**(x, y) → 第几个字**。这个模块锁的就是这件事。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 现场编译 `src/lib/textarea-hit-point.ts`（门禁跑的是线上同一份）
//   B 真值表：空文本 / 单行左右边界 / 多行按 y 定行 / `\n` 空行 / 折行 / 越界夹取 /
//     索引永不越界 / 宽度极小不崩
//   C 接线契约：对照页必须记录触摸坐标、按 computedStyle 量字号行高、下发 selection
//   D 文档：D-212 与提案 P-087 在场
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块**不验证真机命中精度**。微信内部排版走 iOS CoreText，与这里的逐字累加
//    存在亚像素差异，同一处点两次可能落在相邻字符上。B 组锁的是「换算逻辑自洽」，
//    「点完光标是否在你手指下」只能真机验收（P-087 §验收）。
// ⛔ 不得据本模块宣称 iOS 光标问题已解决。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M161', 'D-212 iOS 点哪光标去哪：坐标 → 字符索引换算')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-161')
const HIT = 'src/lib/textarea-hit-point.ts'
const TA = 'src/components/ui/textarea.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-087-iOS点哪光标去哪.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

let H = null

m.test('A 现场编译 textarea-hit-point.ts（B 组真跑）', async (c) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, HIT),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2020',
      '--skipLibCheck',
      '--lib', 'es2020',
    ],
    { stdio: 'pipe' },
  )
  const out = [path.join(TMP, 'textarea-hit-point.js'), path.join(TMP, 'lib', 'textarea-hit-point.js')].find((p) => fs.existsSync(p))
  c.ok(!!out, 'textarea-hit-point.js 编译产物应存在')
  H = await import('file://' + out)
  c.ok(typeof H.caretIndexFromPoint === 'function', '必须导出 caretIndexFromPoint')
  c.ok(typeof H.layoutRows === 'function', '必须导出 layoutRows（折行口径可测）')
})

/* ==================== B 组：真值表 ==================== */

m.test('B caretIndexFromPoint：定行 / 定字 / 夹取全对', (c) => {
  /** 固定 10px 等宽的测量器：排版可手算 */
  const even = () => 10
  const base = { width: 100, lineHeight: 20, fontSize: 10, measure: even }

  // B1 空文本 ⇒ 0（不许返回 -1 或 NaN）
  c.eq(H.caretIndexFromPoint({ ...base, text: '', x: 0, y: 0 }), 0, '空文本必须给 0')

  // B2 单行：10 个字刚好一行（宽 100 / 每字 10）
  const one = 'abcdefghij'
  c.eq(H.caretIndexFromPoint({ ...base, text: one, x: 0, y: 0 }), 0, '点最左 ⇒ 0')
  c.eq(H.caretIndexFromPoint({ ...base, text: one, x: 9, y: 0 }), 1, '点第 1 个字右侧 ⇒ 1')
  c.eq(H.caretIndexFromPoint({ ...base, text: one, x: 55, y: 0 }), 6, '点第 6 个字中间偏右 ⇒ 6')
  c.eq(H.caretIndexFromPoint({ ...base, text: one, x: 100, y: 0 }), 10, '点行尾之外 ⇒ 行尾')
  c.eq(H.caretIndexFromPoint({ ...base, text: one, x: 999, y: 0 }), 10, '远远超过行宽 ⇒ 仍夹在行尾')

  // B3 多行：按 y 定行（行高 20）
  const two = 'abc\ndef'
  c.ok(H.caretIndexFromPoint({ ...base, text: two, x: 0, y: 0 }) === 0, '第 1 行行首 ⇒ 0')
  c.eq(H.caretIndexFromPoint({ ...base, text: two, x: 0, y: 20 }), 4, '第 2 行行首 ⇒ 4（`\\n` 只断行不占位）')
  c.eq(H.caretIndexFromPoint({ ...base, text: two, x: 999, y: 20 }), 7, '第 2 行行尾 ⇒ 文本长度')

  // B4 `\n` 造成的空行：光标落在该行行首
  const blank = 'a\n\nb'
  c.eq(H.caretIndexFromPoint({ ...base, text: blank, x: 0, y: 20 }), 2, '空行 ⇒ 该空行的行首索引')

  // B5 折行：15 个字 / 每行 10 个字 ⇒ 第 2 行从索引 10 开始
  const wrap = 'abcdefghijklmno'
  c.eq(H.caretIndexFromPoint({ ...base, text: wrap, x: 0, y: 20 }), 10, '折行后第 2 行行首 ⇒ 10')
  c.eq(H.caretIndexFromPoint({ ...base, text: wrap, x: 20, y: 20 }), 12, '折行后第 2 行第 2 个字后 ⇒ 12')

  // B6 越界：y 为负 ⇒ 第 1 行；y 远超总高 ⇒ 最后一行
  c.eq(H.caretIndexFromPoint({ ...base, text: two, x: 0, y: -50 }), 0, 'y 为负 ⇒ 第 1 行')
  c.eq(H.caretIndexFromPoint({ ...base, text: two, x: 0, y: 9999 }), 4, 'y 远超总高 ⇒ 最后一行行首')

  // B7 索引永不超过文本长度（任何输入）
  for (const text of ['', 'a', one, two, blank, wrap, '中文测试\n第二行']) {
    for (const x of [-50, 0, 37, 500]) {
      for (const y of [-10, 0, 25, 999]) {
        const idx = H.caretIndexFromPoint({ ...base, text, x, y })
        c.ok(
          Number.isInteger(idx) && idx >= 0 && idx <= text.length,
          `索引必须落在 [0, ${text.length}]：text=${JSON.stringify(text)} x=${x} y=${y} ⇒ ${idx}`,
        )
      }
    }
  }

  // B8 宽度极小 / 行高非法：不许崩、不许 NaN
  {
    const idx = H.caretIndexFromPoint({ ...base, text: 'abcdef', width: 1, lineHeight: 0, x: 0, y: 0 })
    c.ok(Number.isInteger(idx) && idx >= 0 && idx <= 6, '宽度 1px、行高 0 时必须给出合法索引')
  }

  // B9 不给 measure 时按内置估算走，中文整字宽 / 英文半宽（不出 NaN）
  {
    const idx = H.caretIndexFromPoint({ text: '中文abc', width: 100, lineHeight: 20, fontSize: 16, x: 30, y: 0 })
    c.ok(Number.isInteger(idx) && idx >= 0 && idx <= 5, '估算路径必须给出合法索引')
    c.ok(H.estimateCharWidth('中', 16) === 16, '中文按整字宽')
    c.ok(H.estimateCharWidth('a', 16) < 16, '英文按半宽')
  }
})

m.test('B2 layoutRows：折行只在行内已有内容时发生（不会死循环）', (c) => {
  const rows = H.layoutRows('abcdefghijklmno', 100, 10, () => 10)
  c.eq(rows.length, 2, '15 字 / 每行 10 字 ⇒ 2 行')
  c.eq(rows[0].start, 0, '第 1 行从 0 开始')
  c.eq(rows[0].end, 10, '第 1 行到 10 结束')
  c.eq(rows[1].start, 10, '第 2 行从 10 开始')
  c.eq(rows[1].end, 15, '第 2 行到 15 结束')
  // 宽度小于单个字宽：每个字自成一行，且行数 = 字数（不死循环、不丢字）
  const narrow = H.layoutRows('abcd', 1, 10, () => 10)
  c.eq(narrow.length, 4, '宽度小于字宽时每字一行')
  c.eq(narrow.reduce((n, r) => n + (r.end - r.start), 0), 4, '不许丢字')
})

/* ==================== C 组：接线契约 ==================== */

m.test('C 接线：坐标来源 / computedStyle 度量 / selection 下发（对照页已退役，契约改锁在 ui/textarea）', (c) => {
  const src = read(TA)

  // 🔴 对照实验已完成历史使命（思傅 2026-12-04 19:48 要求清掉），⛔ 不许再回到页面里
  c.ok(
    !fs.existsSync(path.join(ROOT, 'src/components/dev/plain-textarea-probe.tsx')),
    '⛔ 对照实验组件必须已删除（它会出现在记忆页，用户看到的是测试内容）',
  )
  c.ok(!/PlainTextareaProbe/.test(read(MEMORY)), '⛔ 记忆页不许再挂任何对照实验组件')

  c.ok(/onTouchStart: handleTouchStart/.test(src), '必须在外层 View 上监听 onTouchStart（坐标来源）')
  c.ok(/computedStyle:\s*\[[^\]]*fontSize[^\]]*lineHeight/.test(src),
    '必须用 computedStyle 取 fontSize / lineHeight（页面有字体缩放，不能写死）')
  c.ok(/caretHitFromPoint\(\{/.test(src), '必须调用 caretHitFromPoint（门禁跑的是同一份算法）')
  c.ok(/selectionStart: iosSel, selectionEnd: iosSel/.test(src),
    '必须把换算结果写进 selection-start / selection-end')
})

/* ==================== D 组：文档 ==================== */

m.test('D 文档：决策日志 D-212 与提案 P-087', (c) => {
  const log = read(DECISION)
  c.ok(/## D-212/.test(log), '决策日志必须有 D-212')
  c.ok(/selection-start|selection-start\/end|selection/.test(log), 'D-212 必须写清「靠 selection 搬光标」')
  c.ok(/onTouchStart/.test(log), 'D-212 必须写清坐标来源是外层 View 的 onTouchStart')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '必须留下提案 P-087')
})

export default m
