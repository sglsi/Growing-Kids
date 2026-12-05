// 模块 158：D-207/D-208「点一下题干，页面就跳走」+ 编辑时界面上下跳（2026-12-03）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 思傅报两件事，其实是两个独立病根：
//   ① 把光标点到题干中间某处后，屏幕跳到别的位置，得自己上下滑回来找光标；
//   ② 插入/删除时界面上下跳，删换行符时最频繁。
//
// ① 在 `useKeyboardAvoid.reveal` 的滚动量口径：旧公式只回答「让容器**底边**浮到键盘
//    上沿之上要滚多少」。短输入框没问题；题干/答案是 autoHeight 长文本，框高随内容
//    增长（1028 字已 448px，超长题干几千 px），溢出量跟着变成几百上千 px ⇒ 用户点的
//    那一行早滚出屏幕。计算抽成零依赖纯函数 `src/lib/scroll-reveal.ts`
//    （B 组真跑真值表 —— 开发者工具不弹软键盘，真实键盘高度在这里复现不了）。
// ② 在 `autoHeight`：框高完全由内容决定，删一个换行就矮一行，下面整片（配图/学科/
//    解答区）跟着上移。治法是在 `ui/textarea.tsx` 里加「编辑期高度地板」：聚焦那一刻
//    把内容高度锁成 min-height，编辑期间只增不减，失焦立刻解除。
//
// ── D-208：D-207 第一版为什么没治住（2026-12-03 晚，模拟器实测）──────────────
// 第一版指望 `caretRatio`（光标 ÷ 文本长度）算「光标那一行」，但微信 WebView 的
// `textarea` **`bindfocus` 事件 detail 只有 `{value, height}`，没有 `cursor`**
// （cursor 只在 bindblur / bindinput 里给）⇒ `caretRatio` 恒为 undefined ⇒ 每次聚焦
// 都退回底边口径。实测：同一张图同一个框（box 75→964、窗口 504），点**第 19 字**与
// 点**第 186 字**，页面向下滚的都是 **476px**（＝ 964 − (504 − 16)）—— 与光标无关。
// ⇒ 兜底口径必须自己就是安全的：**拿不到光标就不许盲滚**（长文本框聚焦一 px 不滚）。
// B 组 B9~B13 就是这条铁律的真值表。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 现场编译 scroll-reveal.ts（B 组跑真函数）
//   B computeRevealScroll 真值表：已在可见区不滚 / 有光标只滚刚好 / 无光标时长框不滚 /
//     短框顶上来且整块仍可见 / 整块被盖住时最小上移 / 顶边不许滚出屏幕上沿 / 非法输入
//   C 源码契约：调用点只在**真有光标**时才给 ratio；高度地板必须在 lineChange 与 blur 上成立
//   D 文档：D-207 / D-208 与 P-083 / P-084 存在
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块不验证「真机手感」：开发者工具不弹软键盘（`windowHeight` 不变），键盘高度只
// 能在真机出现。真机验收项写在 P-083 / P-084。⛔ 也不得据本模块宣称「跳屏已彻底消除」。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M158', 'D-207/D-208 光标定位跳屏 + 编辑期界面跳动：滚动量口径 / 高度地板')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-158')
const SCROLL = 'src/lib/scroll-reveal.ts'
const KB = 'src/lib/use-keyboard-avoid.ts'
const TA = 'src/components/ui/Textarea.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const ANS_EDITOR = 'src/components/answer-solution-editor.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-083-光标定位跳屏与编辑期跳动.md'
const PROPOSAL2 = 'docs/design/method/proposals/P-084-聚焦滚动兜底口径-拿不到光标就不许盲滚.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

let T = null

m.test('A 现场编译 scroll-reveal.ts（B 组真跑）', async (c) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, SCROLL),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2020',
      '--skipLibCheck',
      '--lib', 'es2020',
    ],
    { stdio: 'pipe' },
  )
  const out = [path.join(TMP, 'scroll-reveal.js'), path.join(TMP, 'lib', 'scroll-reveal.js')].find((p) => fs.existsSync(p))
  c.ok(!!out, 'scroll-reveal.js 编译产物应存在')
  T = await import('file://' + out)
  c.ok(typeof T.computeRevealScroll === 'function', '必须导出 computeRevealScroll（门禁跑的就是线上同一份）')
  c.eq(T.REVEAL_CARET_GAP, 44, 'CARET_GAP 必须是 44（比例估算的行误差靠它吸收）')
  c.eq(T.REVEAL_GAP, 16, '短输入框空隙必须保持 16（不许借本次改动调大）')
})

/* ==================== B 组：滚动量真值表 ==================== */

m.test('B computeRevealScroll：不滚 / 只滚刚好 / 长框不滚一屏', (c) => {
  const calc = T.computeRevealScroll

  // B1 光标本来就在可见区 ⇒ 一 px 都不许滚（这是「点一下就跳」的正面对照）
  {
    const dy = calc({ top: 100, bottom: 300, height: 200, windowHeight: 700, keyboardHeight: 300, caretRatio: 0.2 })
    c.eq(dy, 0, `光标在可见区必须不滚，实际 ${dy}`)
  }

  // B2 光标被键盘盖住 ⇒ 只滚到「光标行落在键盘上沿之上 44px」
  {
    const top = 250
    const height = 200
    const wh = 700
    const kb = 300
    const ratio = 0.9
    const dy = calc({ top, bottom: top + height, height, windowHeight: wh, keyboardHeight: kb, caretRatio: ratio })
    const caretY = top + ratio * height
    const after = caretY - dy
    c.ok(dy > 0, `光标被盖住时必须滚，实际 ${dy}`)
    c.ok(Math.abs(after - (wh - kb - T.REVEAL_CARET_GAP)) <= 1, `滚完光标行应正好落在键盘上沿之上 44px（实际落点 ${after}）`)
  }

  // B3 长题干（17035 字，框高 8000）：旧口径会滚 4000+ px，新口径只滚几十 px
  {
    const top = -3586
    const height = 8000
    const wh = 700
    const kb = 300
    const ratio = 0.5
    const dy = calc({ top, bottom: top + height, height, windowHeight: wh, keyboardHeight: kb, caretRatio: ratio })
    const caretY = top + ratio * height
    c.ok(dy > 0 && dy < 200, `长题干只能滚「刚好露出光标行」的小位移，实际 ${dy}px`)
    c.ok(Math.abs(caretY - dy - (wh - kb - T.REVEAL_CARET_GAP)) <= 1, '滚完光标行必须落在键盘上沿之上')
    // 旧公式（只认底边）在同一组输入下的值，用于断言「这不是微调，是口径换了」
    const legacy = Math.min(top + height - (wh - kb) + 16, height)
    c.ok(legacy > 3000, `旧口径在这组输入下应算出一屏以上（${legacy}px），否则本用例失去意义`)
    c.ok(dy * 10 < legacy, `新口径必须比旧口径小一个量级（新 ${dy} vs 旧 ${legacy}）`)
  }

  // B4 没给 ratio、但容器塞得进可见区（短输入框）⇒ 顶到键盘上方，且整块仍在屏幕内
  {
    const top = 400
    const height = 200
    const bottom = top + height
    const wh = 700
    const kb = 300
    const dy = calc({ top, bottom, height, windowHeight: wh, keyboardHeight: kb })
    c.ok(dy > 0, '短框被键盘盖住时必须滚')
    c.eq(dy, bottom - (wh - kb - T.REVEAL_GAP), `短框应正好把底边顶到键盘上沿之上（实际 ${dy}）`)
    c.ok(top - dy >= 0 && bottom - dy <= wh - kb, `滚完整块仍须在屏幕内（顶 ${top - dy}，底 ${bottom - dy}）`)
  }

  // B5 键盘未弹起（kb=0）⇒ 可见底边就是 windowHeight
  {
    const top = 300
    const height = 400
    const dy = calc({ top, bottom: 700, height, windowHeight: 504, keyboardHeight: 0, caretRatio: 0.5 })
    const caretY = top + 0.5 * height
    c.eq(dy, Math.round(caretY - (504 - T.REVEAL_CARET_GAP)), '无键盘时应按 windowHeight 判定')
  }

  // B6 ratio 越界必须夹到 [0,1]，不许算出反向滚动
  {
    const a = calc({ top: 0, bottom: 400, height: 400, windowHeight: 500, keyboardHeight: 100, caretRatio: -3 })
    const b = calc({ top: 0, bottom: 400, height: 400, windowHeight: 500, keyboardHeight: 100, caretRatio: 9 })
    c.ok(a >= 0 && b >= a, `ratio 越界要夹紧（-3 → ${a}，9 → ${b}）`)
  }

  // B7 非法/退化输入一律不滚（宁可不滚，也不能把页面甩飞）
  for (const bad of [
    { top: 0, bottom: 100, height: 100, windowHeight: 0, keyboardHeight: 0 },
    { top: 0, bottom: 100, height: 100, windowHeight: NaN, keyboardHeight: 0 },
    { top: 0, bottom: 100, height: 0, windowHeight: 100, keyboardHeight: 200 },
  ]) {
    c.eq(calc(bad), 0, `退化输入不得滚屏：${JSON.stringify(bad)}`)
  }

  // B8 目标行已在键盘上沿之上（overflow 为负）⇒ 不许「向上滚」
  {
    const dy = calc({ top: -50, bottom: 20, height: 70, windowHeight: 700, keyboardHeight: 300, caretRatio: 0 })
    c.eq(dy, 0, '负溢出必须归零，不能反向滚')
  }

  /* ---- B9~B13：D-208「拿不到光标就不许盲滚」（真机就是这个分支） ---- */

  // B9 报障现场：长题干框（box 75→964、窗口 504、无键盘），点中间一行
  //    旧口径＝964 − (504 − 16) = 476px ⇒ 框尾被顶到屏幕底，点的那行滚出屏幕
  {
    const dy = calc({ top: 75, bottom: 964, height: 889, windowHeight: 504, keyboardHeight: 0 })
    c.eq(dy, 0, `长文本框无光标时必须一 px 不滚（实测报障位移 476px，实际算出 ${dy}）`)
    const legacy = Math.min(964 - (504 - 16), 889)
    c.eq(legacy, 476, '旧口径在这组输入下必须复现 476px，否则本用例失去意义')
  }

  // B10 同一长框 + 键盘弹起（vb=204）：仍然不滚 —— 用户点的行本来就在眼前
  {
    const dy = calc({ top: 75, bottom: 964, height: 889, windowHeight: 504, keyboardHeight: 300 })
    c.eq(dy, 0, '长文本框 + 键盘弹起也不许盲滚')
  }

  // B11 长框但整块被键盘完全盖住（top 都在可见区底之下）⇒ 最少地把它顶边露出来
  {
    const top = 500
    const bottom = 1300
    const wh = 700
    const kb = 350
    const dy = calc({ top, bottom, height: 800, windowHeight: wh, keyboardHeight: kb })
    c.ok(dy > 0, '一行都看不见时必须顶上来')
    c.eq(top - dy, wh - kb - T.REVEAL_GAP, '顶上来后容器顶边应贴到键盘上沿之上 16px（不多滚）')
  }

  // B12 短框但顶边贴着屏幕上沿 ⇒ 不许把顶边滚出屏幕上沿（护栏）
  {
    const top = 60
    const height = 400
    const dy = calc({ top, bottom: top + height, height, windowHeight: 700, keyboardHeight: 300 })
    c.ok(dy <= top, `滚动量不得超过容器顶边位置（顶 ${top}，算出 ${dy}）`)
    c.ok(top - dy >= 0, '容器顶边不许滚出屏幕上沿')
  }

  // B13 短框已经完整可见（底边在键盘上方）⇒ 不滚
  {
    const dy = calc({ top: 100, bottom: 300, height: 200, windowHeight: 700, keyboardHeight: 300 })
    c.eq(dy, 0, '整块已可见时不滚')
  }
})

/* ==================== C 组：源码契约 ==================== */

m.test('C 接线：三处长文本必须真把光标位置传进去', (c) => {
  const kb = stripComments(read(KB))
  const detail = stripComments(read(DETAIL))
  const ans = stripComments(read(ANS_EDITOR))
  const ta = stripComments(read(TA))

  // C1 reveal 必须走纯函数，且不得残留「只按底边算」的旧公式
  c.ok(/computeRevealScroll\(\{/.test(kb), 'reveal 必须调用 computeRevealScroll')
  c.ok(!/rect\.bottom\s*-\s*visibleBottom/.test(kb), '⛔ 不得残留「底边 − 可见底」旧公式')
  c.ok(
    /caretRatio:\s*(?:wholeBoxFits\s*\?\s*undefined\s*:\s*)?opts\?\.caretRatio/.test(kb),
    'reveal 必须把 caretRatio 透传进纯函数（短框整块置顶时例外，见下一条）',
  )
  c.ok(
    /const wholeBoxFits = h > 0 && h <= visibleBottom/.test(kb),
    '🔴 D-219：整块塞得进可见区时必须改走「整块顶到键盘上方」—— 思傅 2026-12-05 要的是' +
      '「看见整块内容」而不只是看见光标那一行；长框仍按比例（物理上放不下整块）',
  )

  // C2 题干：两个分支都要走 revealQuestionBox；比例口径必须**真的是个位置**
  //
  // D-213 起比例不再由页面拼（页面拿不到光标），页面把 `revealBox` 交给 `ui/Textarea`，
  // 由组件按「点击坐标 → 字符索引 → 行底比例」算完再调 `kb.reveal`（D-215 起用
  // `caretHitFromPoint` 一次算出索引＋比例）。三条路都认，但**都必须是真实位置**：
  // ⛔ 不许写死常量（D-214 的「恒 1」＝点哪都到末尾，已被思傅否掉）。
  c.ok(
    /caretRatio:\s*typeof cursor === 'number'[^\n]*cursor \/ len/.test(detail) ||
      /caretRatio:\s*target\.ratio/.test(ta) ||
      /caretRatio:\s*ratio/.test(ta),
    '聚焦时必须给 caretRatio，且比例来自真实光标/索引（D-215：组件侧用 caretHitFromPoint 算）',
  )
  c.ok(!/caretRatio:\s*1\b/.test(ta), '⛔ 不许把 caretRatio 写死成 1（＝点哪都到末尾，D-214 已否）')
  c.ok((detail.match(/revealQuestionBox\(c\)/g) || []).length >= 2, '题干两个分支（question / image）都必须调 revealQuestionBox')
  c.ok(!/kb\.reveal\('#question-box'\)/.test(detail), '⛔ 不得再出现无 ratio 的 kb.reveal(\'#question-box\')')

  // C3 答案：聚焦回调必须把 cursor 传出来
  c.ok(/onBoxFocus\?:\s*\(cursor\?:\s*number\)\s*=>\s*void/.test(ans), 'onBoxFocus 必须带 cursor 参数')
  c.ok(/onBoxFocus\?\.\(c\)/.test(ans), '聚焦时必须把 cursor 交给页面')
  c.ok(/onBoxFocus=\{\(c\) => revealAnswerBox\(c\)\}/.test(detail), '页面必须接住 cursor 并走 revealAnswerBox')

  // C3b 聚焦即钉住展开态：删空内容时框不许被换成占位卡（输入框消失同样是「界面跳」）
  c.ok(/const revealQuestionBox[\s\S]{0,400}setQTextOpen\(true\)/.test(detail), '聚焦题干必须 setQTextOpen(true)（删空不许收起）')
  c.ok(/const revealAnswerBox[\s\S]{0,400}setATextOpen\(true\)/.test(detail), '聚焦答案必须 setATextOpen(true)（删空不许收起）')

  // C4 高度地板：lineChange 取值 + 聚焦门控 + 失焦清空
  c.ok(/onLineChange=\{handleLineChange/.test(ta), 'autoHeight 的高度地板必须来自 onLineChange')
  c.ok(/if \(focusRef\.current && !overCap\) setLockMin/.test(ta),
    '只有聚焦期间、且没被限高时才能锁地板（未聚焦时高度该跟着内容走；限高时写的是 height，min-height 会压过它）')
  /* 🔴 D-220：限高 + 框内滚动 —— 让滑动由原生 textarea 消化，页面不滚 ⇒ iOS 不收起键盘 */
  c.ok(/h > capH\) setCapped\(true\)/.test(ta),
    '🔴 D-220：内容越过 maxHeight 必须锁高。不锁 ⇒ 框高＝内容高 ⇒ 滑动必然传导到 ScrollView ' +
    '⇒ iOS 收键盘、失焦、光标回开头（思傅 2026-12-05 报的死循环）')
  c.ok(/h < capH - LOCK_RELEASE_SLACK\) setCapped\(false\)/.test(ta),
    '🔴 解除锁高必须带滞回（LOCK_RELEASE_SLACK）：卡在边界上每按一键就切一次状态，光标必被打断')
  c.ok(/if \(!IS_IOS\) return 0/.test(ta),
    '🔴 限高只许在 iOS 生效 —— 安卓的滑动本来就不收键盘（思傅原话），限高对它只有代价没有收益')
  c.ok(/prev == null \|\| h > prev \? h : prev/.test(ta), '地板只能升不能降（降了就回到「删一行缩一行」）')
  c.ok(/setLockMin\(null\)/.test(ta), '失焦必须解除地板，让框收拢回真实内容高度')
  c.ok(/seenHRef\.current = 0/.test(ta), '失焦必须清零历史高度，否则会把上一题的高度背到下一题')
  c.ok(/setLockMin\(seenHRef\.current\)/.test(ta), '聚焦时要先用已上报的高度立即锁住（不依赖异步查询）')

  // C5 ⛔ 不许用「固定高度 + 内部滚动」来治跳动（2026-10-31 已实测：长按选字手柄对不上）
  c.ok(!/autoHeight\s*\?[^\n]*height:\s*css\.height/.test(ta), '⛔ autoHeight 分支不得下发 height（那会变成固定高度内部滚动）')
})

/* ==================== C2 组：D-208 兜底口径（防复发） ==================== */

m.test('C2 D-208：兜底口径必须自己安全，且事实必须写进源码', (c) => {
  const src = read(SCROLL)
  const code = stripComments(src)
  const kbRaw = read(KB)
  const kb = stripComments(kbRaw)

  // C2-1 「拿不到光标就不许盲滚」的分支必须在场（长框 ≥ 可见区高 ⇒ 不滚）
  c.ok(/h\s*>\s*visibleBottom/.test(code), '必须有「容器比可见区还高」的分支')
  c.ok(/h\s*>\s*visibleBottom\)\s*\{[\s\S]{0,600}return 0/.test(code), '该分支必须能返回 0（长文本框不盲滚）')
  // C2-2 护栏：短框分支不许把容器顶边滚出屏幕上沿
  c.ok(/Math\.min\(desired,\s*Math\.max\(0,\s*top\)\)/.test(code), '短框分支必须夹紧「不把顶边滚出屏幕上沿」')
  // C2-3 只有 h 为 0（没量到高）时才可以退化，不许拿 bottom 当唯一目标去滚长框
  c.ok(!/targetY\s*=\s*bottom/.test(code), '⛔ 不许再出现「把容器底边当唯一目标」的老口径')

  // C2-4 事实必须留在源码里：focus 事件没有 cursor（下一个人照着注释改代码，注释错了就再犯一次）
  c.ok(/bindfocus/.test(src) && /没有\s*`?cursor`?/.test(src), 'scroll-reveal.ts 顶部必须写明「bindfocus 没有 cursor」的实测事实')
  c.ok(/bindfocus|focus 事件里没有光标/.test(kbRaw), 'use-keyboard-avoid.ts 必须写明同一事实（否则又会把它当光标来源）')
  // C2-5 兜底口径必须在纯函数里（hook 只负责量位置、传参数，不自己算位移）
  c.ok(/caretRatio:\s*(?:wholeBoxFits\s*\?\s*undefined\s*:\s*)?opts\?\.caretRatio/.test(kb), 'reveal 必须把 caretRatio 交给纯函数')
  c.ok(!/rect\.bottom\s*-\s*visibleBottom/.test(kb), '⛔ 不得在 hook 里再写一套「底边 − 可见底」')
})

/* ==================== D 组：文档 ==================== */

m.test('D 文档：决策日志 D-207/D-208 与提案 P-083/P-084', (c) => {
  const log = read(DECISION)
  c.ok(/## D-207/.test(log), '决策日志必须有 D-207')
  c.ok(/computeRevealScroll|scroll-reveal/.test(log), 'D-207 必须写明滚动量口径的落点')
  c.ok(/高度地板|lockMin|onLineChange/.test(log), 'D-207 必须写明编辑期高度地板的做法')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '必须留下提案 P-083')
  // D-208：D-207 第一版没治住的真因与兜底口径
  c.ok(/## D-208/.test(log), '决策日志必须有 D-208（兜底口径）')
  c.ok(/bindfocus/.test(log), 'D-208 必须写明「bindfocus 无 cursor」这条实测事实')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL2)), '必须留下提案 P-084')
})

export default m
