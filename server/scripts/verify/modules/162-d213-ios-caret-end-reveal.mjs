// 模块 162：D-213「iOS 光标摆位 + 光标行必须露在键盘上方」（2026-12-04）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 思傅真机复测（iPhone 12 / iOS 18.1.1 / 微信 8.0.56）给出两条结论：
//   ① 直接点 P5 → 光标仍在开头第 1 个标点之后（**已聚焦时写 selection 被忽略**）；
//   ② 先点灰按钮（走 focus false→true 边沿）再点 → 光标停在**结尾**，
//      思傅的验收线随之落定：**光标在结尾也可以，但结尾的文字必须露在软键盘上方**，
//      不能被键盘盖住 —— 否则用户在看不见的地方打字。
//
// ⇒ 光标位置由我们钉死（点哪去哪；换算不出就取末尾），滚动量必须按**同一个索引**算。
//    两者分开算就是 D-207 那类「滚到框尾、光标还在开头」的老 BUG。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 现场编译 `src/lib/textarea-hit-point.ts`（门禁跑的是线上同一份）
//   B `caretRowRatio` / `rowOfIndex` 真值表：空文本 / 单行 / 多行 / 行边界 / 单调 /
//     夹取 / 永不越界
//   C 接线契约：`ui/Textarea` 只读坐标不 setState、iOS 才摆位、`focus:false` 只出现一次、
//     `cursor` 与 `selection-*` 同值、边沿期间不回环、比例必须真传给 reveal
//   C2 页面不得再自己调一次 `kb.reveal`（会滚两下）
//   D 文档：D-213 与提案 P-088 在场
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块**不验证真机效果**。iOS 上「边沿之后光标是否真落在索引处」只有真机验收。
// ⛔ 不得据本模块宣称「iOS 光标问题已解决」。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M162', 'D-213 iOS 光标摆位 + 光标行露在键盘上方')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-162')
const HIT = 'src/lib/textarea-hit-point.ts'
const TA = 'src/components/ui/textarea.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-088-iOS光标摆位与可见区.md'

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
  c.ok(typeof H.caretRowRatio === 'function', '必须导出 caretRowRatio（滚动比例的唯一来源）')
  c.ok(typeof H.rowOfIndex === 'function', '必须导出 rowOfIndex（行号口径可测）')
})

/* ==================== B 组：真值表 ==================== */

m.test('B caretRowRatio：行底比例（空文本 / 单行 / 多行 / 行边界）', (c) => {
  /** 固定 10px 等宽 + 宽 100 ⇒ 每行 10 字，排版能手算 */
  const even = () => 10
  const base = { width: 100, lineHeight: 20, fontSize: 10, measure: even }

  // B1 空文本 ⇒ 1（等于「露到尾部」，不会算出 0 把可见区拽回顶部）
  c.eq(H.caretRowRatio({ ...base, text: '', index: 0 }), 1, '空文本必须给 1')

  // B2 单行 ⇒ 恒为 1
  const one = 'abcdefghij'
  c.eq(H.caretRowRatio({ ...base, text: one, index: 0 }), 1, '单行：行首也是 1')
  c.eq(H.caretRowRatio({ ...base, text: one, index: 10 }), 1, '单行：行尾也是 1')

  // B3 两行（15 字）⇒ 第 1 行 0.5、第 2 行 1
  const wrap = 'abcdefghijklmno'
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 0 }), 0.5, '两行：第 1 行 ⇒ 0.5')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 9 }), 0.5, '两行：第 1 行末字 ⇒ 0.5')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 10 }), 1, '两行：第 2 行行首 ⇒ 1（**行边界归下一行**）')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 15 }), 1, '两行：末尾 ⇒ 1')

  // B4 硬换行：a\nb\nc 三行，每行一个字（索引 0='a' 1='\n' 2='b' 3='\n' 4='c'）
  const nl = 'a\nb\nc'
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 0 }), 1 / 3, '三行：第 1 行 ⇒ 1/3')
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 1 }), 1 / 3, '三行：`\\n` 本身不占位 ⇒ 仍算第 1 行')
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 2 }), 2 / 3, '三行：第 2 行行首 ⇒ 2/3')
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 4 }), 1, '三行：第 3 行 ⇒ 1')

  // B5 夹取：负数 / 超长都落在 [0,1]
  for (const idx of [-100, -1, 0, 3, 15, 9999]) {
    const r = H.caretRowRatio({ ...base, text: wrap, index: idx })
    c.ok(r >= 0 && r <= 1, `比例必须落在 [0,1]：index=${idx} ⇒ ${r}`)
  }
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: -100 }), H.caretRowRatio({ ...base, text: wrap, index: 0 }),
    '负数索引与 0 等价')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 9999 }), 1, '超长索引 ⇒ 1')

  // B6 单调不减：光标往后走，比例绝不许变小（否则滚动方向会反）
  const texts = [one, wrap, nl, '中文测试\n第二行', 'a'.repeat(37)]
  for (const text of texts) {
    let prev = -1
    for (let i = 0; i <= text.length; i += 1) {
      const r = H.caretRowRatio({ ...base, text, index: i })
      c.ok(r >= prev, `比例必须单调不减：text=${JSON.stringify(text)} index=${i}`)
      prev = r
    }
  }

  // B7 宽度极小 / 非法输入：不许崩、不许 NaN
  {
    const r1 = H.caretRowRatio({ ...base, text: 'abcdef', width: 1, index: 3 })
    c.ok(Number.isFinite(r1) && r1 >= 0 && r1 <= 1, '宽度 1px 时必须给出合法比例')
    const r2 = H.caretRowRatio({ text: 'abcdef', width: 0, lineHeight: 0, index: 3 })
    c.ok(Number.isFinite(r2) && r2 >= 0 && r2 <= 1, '宽度/行高非法时必须给出合法比例')
  }
})

m.test('B2 rowOfIndex：行边界归下一行（差一行就是「光标被盖住」）', (c) => {
  const rows = H.layoutRows('abcdefghijklmno', 100, 10, () => 10)
  c.eq(rows.length, 2, '15 字 / 每行 10 字 ⇒ 2 行')
  c.eq(H.rowOfIndex(rows, 0, 15).row, 0, '索引 0 ⇒ 第 1 行')
  c.eq(H.rowOfIndex(rows, 9, 15).row, 0, '索引 9 ⇒ 仍第 1 行')
  c.eq(H.rowOfIndex(rows, 10, 15).row, 1, '索引 10 = 第 2 行行首 ⇒ 第 2 行')
  c.eq(H.rowOfIndex(rows, 15, 15).row, 1, '索引 15 = 末尾 ⇒ 最后一行')
  c.eq(H.rowOfIndex(rows, 999, 15).row, 1, '超长索引 ⇒ 最后一行')
  c.eq(H.rowOfIndex(rows, -5, 15).row, 0, '负数 ⇒ 第 1 行')
})

/* ==================== C 组：接线契约 ==================== */

m.test('C ui/Textarea：只在 iOS 摆位，坐标只进 ref，比例必须真传', (c) => {
  const src = read(TA)

  c.ok(/export interface TextareaRevealBox/.test(src), '必须导出 TextareaRevealBox（页面要传的类型）')
  c.ok(/revealBox\?:\s*TextareaRevealBox/.test(src), '必须有 revealBox 这个可选入参（不传则行为不变）')
  c.ok(/const IS_IOS = PLATFORM === "ios"/.test(src), '必须按 getSystemInfoSync().platform 判定 iOS')
  c.ok(/const placeEnabled = IS_IOS && !!revealBox/.test(src), '摆位必须同时满足「iOS」与「调用方传了 revealBox」')

  // 触摸里只写 ref，不许 setState —— 组件顶部那条纪律：触摸制造渲染会打断长按选词
  const touch = src.slice(src.indexOf('const handleTouchStart'), src.indexOf('const handleFocus'))
  c.ok(/rawTouchRef\.current = \{ x: cx, y: cy \}/.test(touch), '必须先把视口坐标记进 ref')
  c.ok(/touchRef\.current = \{ x: cx - left, y: cy - top \}/.test(touch), '必须换算成**盒内**坐标（键盘弹起后视口坐标作废）')
  c.ok(!/setState\(|setIos|setLockMin|setShot/.test(touch), '⚠️ onTouchStart 里不许出现任何 setState（会打断长按选词）')

  c.ok(/caretIndexFromPoint\(\{/.test(src), '必须用 D-212 的换算把坐标变成索引')
  c.ok(/caretRowRatio\(\{/.test(src), '必须用同一个索引算「行底比例」')
  c.ok(/setIosSel\(idx\)/.test(src), '必须把索引写进受控选区')
  c.ok(/cursor: iosSel, selectionStart: iosSel, selectionEnd: iosSel/.test(src),
    '`cursor` 与 `selection-*` 必须**同值**下发（iOS 只认其中一条，谁生效结果都要一样）')
  c.ok(/rb\.reveal\(rb\.selector, \{ caretRatio: ratio \}\)/.test(src), '比例必须真的传给 reveal')
  c.ok(/let idx = len/.test(src) && /let ratio = 1/.test(src), '换算不出时必须兜底「末尾 + 比例 1」')

  // `focus: false` 全程只允许出现在摆位这一处（注释里提到不算，认的是真正的属性下发）
  const falseHits = src.match(/\{\s*focus:\s*false\s*\}/g) || []
  c.eq(falseHits.length, 1, '`{ focus: false }` 只允许出现一次（摆位的强制失焦），多了就是一打字就收键盘')
  c.ok(/iosFocus === false \? \{ focus: false \}/.test(src), '必须由 iosFocus 三态控制（null / true / false）')

  // 边沿回环护栏
  c.ok(/expectBlurRef/.test(src), '必须消费自己制造的那次失焦（否则回焦→摆位→失焦死循环）')
  c.ok(/placingRef/.test(src), '边沿期间必须挡住重复摆位')
  c.ok(/PLACE_GUARD_MS/.test(src), '必须有护栏时长（边沿期间不认 focus 事件）')

  // 安卓逐字节不变
  c.ok(/if \(!placeEnabled\) \{[\s\S]{0,240}?rb\.reveal\(rb\.selector\)/.test(src),
    '非 iOS 必须原样调 reveal（不带比例），安卓行为不许变')
})

m.test('C2 页面不得再自己调一次 kb.reveal（会滚两下）', (c) => {
  const detail = read(DETAIL)
  const memory = read(MEMORY)

  c.ok(/revealBox=\{\{ selector: '#question-box', reveal: kb\.reveal \}\}/.test(detail),
    '题干框必须把 revealBox 交给 Textarea')
  c.ok(!/kb\.reveal\('#question-box'/.test(detail), '题干框页面侧不许再调 kb.reveal')
  c.ok(/revealBox=\{\{ selector: '#answer-box', reveal: kb\.reveal \}\}/.test(detail),
    '答案框（AnswerSolutionEditor）必须把 revealBox 透传下去')
  c.ok(!/kb\.reveal\('#answer-box'/.test(detail), '答案框页面侧不许再调 kb.reveal')

  c.ok(/revealBox=\{\{ selector: '#memory-content-box', reveal: kb\.reveal \}\}/.test(memory),
    '记忆页内容框必须把 revealBox 交给 Textarea')
  c.ok(!/kb\.reveal\('#memory-content-box'/.test(memory), '记忆页内容框不许再自己调 kb.reveal')
})

/* ==================== D 组：文档 ==================== */

m.test('D 文档：决策日志 D-213 与提案 P-088', (c) => {
  const log = read(DECISION)
  c.ok(/## D-213/.test(log), '决策日志必须有 D-213')
  c.ok(/caretRowRatio/.test(log), 'D-213 必须写清「滚动量按同一个索引算」')
  c.ok(/focus/.test(log), 'D-213 必须写清「靠 focus 边沿才生效」')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '必须留下提案 P-088')
})

export default m
