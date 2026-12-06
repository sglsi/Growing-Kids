// 模块 162：D-218「iOS 光标归原生，Textarea 只负责滚动避让」（2026-12-04）
//
// ── 为什么这个模块长这样（一轮一轮的真机结论，全都留着）────────────────────
//   ① D-211：iOS 18 + 微信原生 textarea 轻点聚焦光标一律回开头（社区置顶帖 + 裸组件复现）。
//   ② D-212/D-213：拿触摸坐标算字符索引 + `selection-*` + `focus` 边沿去钉光标，
//      真机上「大致对（会串行）」，且多次点击后失效（`placedRef` 只在 blur 复位）。
//   ③ D-214：为绕开串行把光标一律放末尾 ⇒ 思傅立刻指出「用户不能修改别处的内容」。
//   ④ D-215/D-216/D-217：回到「点哪去哪」，用 `lineCount` 反算真实行高去校准。
//      D-217 已证明这条反算会被 `minHeight` 撑高（32px vs 真实 22.4px）⇒ 越往下偏越多。
//   ⑤ **D-218（本模块）—— 决定性证据，来自思傅 2026-12-04 22:50 的原话：**
//      「光标第一次点击的时候落在正确的位置，**然后程序将光标又重新计算了一个位置**，
//        光标又从正确位置跳到不正确的位置上。」
//      ⇒ **原生点击定位本来就是准的**；那个「正确位置」只停留了几十毫秒（`PLACE_BLUR_MS=90`
//        的回焦边沿），随后被我们自己算出来的索引覆盖 ⇒ 越往下错得越多。
//      ⇒ **不是算得不够准，是不该算。** 整套「接管光标」连同算法库一并删除。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 证伪的资产必须真的消失（`src/lib/textarea-hit-point.ts` ⛔ 不许请回来）
//   B 组件源码契约：
//     · ⛔ 不许下发 `selection-start/end`、⛔ 不许造 `focus: false` 边沿
//     · ⛔ 不许再持有 `iosSel` / `iosFocus` 这类选区状态，也没有第二套行高反算
//     · ✅ `cursor` 仍只走**页面**那条通道（插数学符号 / OCR 回填 / 清空定位）
//     · 触摸三件套仍只在 iOS + revealBox 时挂；handler 里一次 setState 都没有
//     · 滚动比例 = 点击点在框内的**相对高度**（`(y − top) / height`），夹在 [0,1]
//     · 长按 / 划动 / 度量未到 三种情况分别让步；`handleFocus` 与 touchend 只滚一次
//   C 页面接线：三处长文本框仍把 `revealBox` 交给 Textarea，自己⛔ 不许再调 `kb.reveal`
//   D 文档：D-218 在场并保留用户原话；D-211~D-217 与 P-087~P-093 的历史⛔ 不许删
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块**不验证真机效果**：光标到底落在哪、那一行是否真的露出键盘上方，只有真机验收。
// ⛔ 不得据本模块宣称「iOS 光标问题已解决」。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M162', 'D-218 iOS 光标归原生：Textarea 只负责滚动避让')

const ROOT = path.resolve(process.cwd(), '..')
const HIT = 'src/lib/textarea-hit-point.ts'
const TA = 'src/components/ui/textarea.tsx'
const KB = 'src/lib/use-keyboard-avoid.ts'
const DETAIL = 'src/pages/detail/index.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'
const KSV = 'src/components/ui/keyboard-scroll-view.tsx'
const DOCK = 'src/components/math-symbol-dock.tsx'
const BAR = 'src/components/math-symbol-bar.tsx'
const INSERT = 'src/lib/use-symbol-insert.ts'
const CARET = 'src/utils/use-caret.ts'
const DECISION = 'docs/design/method/decision-log.md'
const P093 = 'docs/design/method/proposals/P-093-光标归原生.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/**
 * 去掉整行注释后再做「⛔ 不许出现 xxx」的断言。
 *
 * 必须去注释：本组件顶部留着 D-211~D-217 的历史说明（那是证据，⛔ 不许删），
 * 里面天然会出现 `caretHitFromPoint` / `placedRef` 这些词。拿原文去断言「不许出现」
 * 只会逼下一个人去删历史。
 */
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

/* ==================== A 组：证伪的资产必须消失 ==================== */

m.test('A 接管光标的算法库必须真的删掉（⛔ 不许请回来）', (c) => {
  c.ok(!fs.existsSync(path.join(ROOT, HIT)),
    '🔴 `src/lib/textarea-hit-point.ts`（坐标 → 字符索引）必须删除：D-218 已证伪这条路，' +
    '留着它会诱使下一个人再算一次光标位置')
  c.ok(!/textarea-hit-point/.test(stripComments(read(TA))), '⛔ textarea.tsx 不许再 import 那个算法库')
})

/* ==================== B 组：组件源码契约 ==================== */

m.test('B1 ⛔ 不许再接管光标：没有 selection、没有 focus 边沿、没有第二套行高', (c) => {
  const code = stripComments(read(TA))

  c.ok(!/selectionStart|selectionEnd/.test(code),
    '🔴 ⛔ 不许下发 `selection-start/end` —— 那就是「程序又把光标重新算了一遍」的那只手')
  c.ok(!/setIosSel|setIosFocus|iosFocus|iosSel/.test(code),
    '🔴 ⛔ 不许再持有选区 / 聚焦三态（D-218 整段删除；iOS 的选区归原生）')
  c.eq((code.match(/\{\s*focus:\s*false\s*\}/g) || []).length, 0,
    '🔴 全组件⛔ 一处 `{ focus: false }` 都不许有：那是强制失焦造边沿，`false` 在微信里还会直接收键盘')
  c.ok(!/caretHitFromPoint|caretIndexFromPoint|solveWidthScale|caretRowRatio/.test(code),
    '⛔ 换算函数不许回到组件里（D-218：不该算，而不是算得更准）')
  c.ok(!/nativeLineHeightRef|lineMetricsRef|minHeightRef/.test(code),
    '⛔ 不许再反算原生行高：`height / lineCount` 在 autoHeight+minHeight 下必被撑高（D-217 实测 32px vs 22.4px）')
  c.ok(!/PLACE_BLUR_MS|PLACE_GUARD_MS|PLACE_METRICS_MS/.test(code),
    '⛔ 摆位那三个常量必须一起走（只剩滚动的两个：TAP_REVEAL_DELAY_MS / REVEAL_METRICS_MS）')

  // 页面通过 cursor 发起的定位必须保留（插数学符号 / OCR 回填 / 清空）
  c.ok(/cursorProp !== null \? \{ cursor: cursorProp \}/.test(code),
    '🔴 `cursor` 必须仍然只走页面这一条通道（不许因为撤销接管而把页面的定位能力一起废掉）')
  c.ok(/const cursorProp = typeof cursor === "number" && cursor >= 0 \? cursor : null/.test(code),
    '`-1` 在微信里是「置于末尾」，⛔ 不许当成定位请求')
})

m.test('B2 触摸只做滚动：handler 里一次 setState 都没有，比例来自框内相对高度', (c) => {
  const code = stripComments(read(TA))

  c.ok(/const placeEnabled = IS_IOS && \.\.\.?/.test(code) || /const placeEnabled = IS_IOS && !!revealBox/.test(code),
    '必须同时满足「iOS」与「调用方传了 revealBox」才挂触摸')
  c.ok(/\.\.\.\(placeEnabled[\s\S]{0,220}?onTouchStart/.test(code),
    '触摸三件套只许在 placeEnabled 时挂载（安卓一个监听器都不加）')

  const touch = code.slice(code.indexOf('const handleTouchStart'), code.indexOf('const handleTouchEnd'))
  c.ok(/tapPointRef\.current = pt/.test(touch), '按下必须记下点击坐标（滚动比例要用它）')
  c.ok(/rectRef\.current = null/.test(touch),
    '🔴 按下必须作废旧矩形再量：上一次点击滚过一段，旧 `top` 会让比例整体偏掉')
  c.ok(/measureBox\(\)/.test(touch), '按下必须当场量一次包裹层（top + height）')
  c.ok(/tapScrollRef\.current = "pending"/.test(touch), '按下必须把这次点击标成 pending')
  c.ok(!/set[A-Z][A-Za-z]*\(/.test(touch),
    '⚠️ onTouchStart 里⛔ 不许 setState（会打断长按选词，也把触摸链路拖进 commit）')

  const end = code.slice(code.indexOf('const handleTouchEnd'), code.indexOf('const handleLongPress'))
  c.ok(/settleReveal\(\)/.test(end), '抬手必须结算滚动')
  c.ok(/longPressRef\.current/.test(end), '长按必须跳过（系统选词/放大镜正在进行，滚一下就把选区推走了）')
  c.ok(/TAP_MOVE_TOLERANCE/.test(end), '滑动超过阈值不算点击（正在看内容时别把页面推走）')

  const settle = code.slice(code.indexOf('const settleReveal'), code.indexOf('const measureBox'))
  c.ok(/\(pt\.y - rect\.top\) \/ rect\.height/.test(settle),
    '🔴 滚动比例必须是「点击点在框内的相对高度」 —— 与排版无关，一行都不用猜（D-218）')
  c.ok(/Math\.min\(1, Math\.max\(0, /.test(settle), '比例必须夹在 [0,1]（点在外壳 padding 上也不能越界）')
  c.ok(!/caretRatio:\s*1\b/.test(code),
    '⛔ 不许把比例写死成 1（＝点哪都到末尾，D-214 已被思傅否掉：那样改不了别处的内容）')
  c.ok(/REVEAL_METRICS_MS/.test(settle),
    '度量迟迟不回来必须有兜底（按 D-208 的「不许盲滚」口径，⛔ 不许拿旧矩形硬算）')
  c.ok(!/cursor:|selection|focus:/.test(settle),
    '🔴 settleReveal 里⛔ 不许出现任何 cursor / selection / focus 下发 —— 它只许调 reveal')
})

m.test('B3 聚焦只滚一次：点击路径与程序化聚焦分开（iOS 上两种事件顺序都见过）', (c) => {
  const code = stripComments(read(TA))
  const focus = code.slice(code.indexOf('const handleFocus'), code.indexOf('const handleLineChange'))

  c.ok(/if \(!placeEnabled\) \{[\s\S]{0,260}?rb\.reveal\(measureSelector\)/.test(focus),
    '非 iOS（或没传 revealBox）必须原样调 reveal（不带比例），安卓行为⛔ 不许变')
  c.ok(/tapScrollRef\.current === "pending"/.test(focus),
    '点击引起的聚焦：滚动交给 settleReveal，这里⛔ 不许自己再滚一次')
  c.ok(/tapScrollRef\.current === "done" && Date\.now\(\) - tapAtRef\.current < TAP_WINDOW_MS/.test(focus),
    '本次点击的 reveal 已排上时⛔ 不许滚第二下（否则页面连滚两次，第二下通常还带错误假设）')
  c.ok(/rb\.reveal\(measureSelector\)\s*$|rb\.reveal\(measureSelector\)\n/.test(focus),
    '程序化聚焦（页面 focus 属性 / useCaret 回焦）只按 D-208 安全口径滚，不掺点击位置')
})

m.test('B4 lineChange 只管高度地板：行数/行高不再参与任何判断', (c) => {
  const code = stripComments(read(TA))
  const lineChange = code.slice(code.indexOf('const handleLineChange'), code.indexOf('const handleBlur'))

  c.ok(/if \(h > 0\) \{/.test(lineChange), '高度仍然要写给地板（D-207：删行时页面不许跳）')
  c.ok(!/const rows = /.test(lineChange), '⛔ 不许再把 lineCount 取出来用（那条换算已整段删除）')
  c.ok(!/h \/ rows/.test(lineChange), '⛔ 不许再反算行高（autoHeight+minHeight 下必被撑高）')
  c.ok(/if \(focusRef\.current && !overCap\) setLockMin/.test(lineChange),
    '只有聚焦期间、且没被限高时才能锁地板（未聚焦时高度该跟着内容走；限高时 min-height 会压过 height）')
  /* 🔴 D-220：lineChange 现在多了「内容越过上限 ⇒ 锁高」这一职责（不再是只管地板） */
  c.ok(/h > capH\) setCapped\(true\)/.test(lineChange),
    '🔴 D-220：越过上限必须锁高 —— 框高＝内容高时滑动一定会滚到页面上，iOS 随即收键盘并让框失焦')
  c.ok(/h < capH - LOCK_RELEASE_SLACK\) setCapped\(false\)/.test(lineChange),
    '🔴 解除锁高必须带滞回，卡在边界上反复切换会把光标打断')
  c.ok(/prev == null \|\| h > prev \? h : prev/.test(lineChange), '地板只能升不能降')
})

/* ==================== B5：D-219 键盘常驻 ==================== */

m.test('B5 iOS 编辑框开 holdKeyboard，但⛔ 别指望它管滑动（真机已证伪）', (c) => {
  const raw = read(TA)
  const code = stripComments(raw)

  /**
   * 思傅 2026-12-05 真机描述（死循环）：
   *   点框 → 键盘弹出、光标在开头 → 手指滑动想找要改的那句 → **iOS 把滑动当点击页面，
   *   键盘收起 / 失焦** → 找到位置点一下 → 重新聚焦，光标又回开头 ⇒ 永远改不到别处。
   * 安卓没有这个问题（滑动不失焦）。
   *
   * 官方属性 `hold-keyboard`（Taro：`holdKeyboard`）语义是「focus 时，点击页面的时候
   * 不收起键盘」。**D-219 曾拿它当解药，D-220 真机证伪，D-224 撤掉自动注入** ——
   * 这里是历史留痕，⛔ 不要看到这段就以为它在生效。
   */
  c.ok(/holdKeyboard/.test(code), '保留 holdKeyboard（微信 hold-keyboard：官方只管「点击页面不收起键盘」）')
  /**
   * 🔴 D-220：`hold-keyboard` **从设计上就不管滑动** —— 字节版官方文档原文
   * 「hold-keyboard 时点击页面不会收起键盘，但**滑动页面仍会收起键盘**」。
   * 思傅 2026-12-05 真机也证伪了它（加上之后滑动、点别处都照收）。
   * 这条知识必须留在源码里，否则下一个人会以为「已经解决了」。
   */
  c.ok(
    /滑动页面仍会收起键盘|滑动.*不影响|不管滑动/.test(raw),
    '🔴 源码必须写明「hold-keyboard 不管滑动」这一官方事实，⛔ 不许再把它当解法',
  )
  c.ok(
    /typeof holdKeyboard === "boolean" \? holdKeyboard : false/.test(code),
    '🔴 D-224：`holdKeyboard` ⛔ **不许再自动注入**（D-219 已撤）。理由：官方语义够不着滑动，' +
    '而它会把焦点留在原处 ⇒「先收键盘再插符号」就不再成立',
  )
  c.ok(
    /\{\.\.\.\(holdKeyboardProp \? \{ holdKeyboard: true \} : undefined\)\}/.test(code),
    '⛔ 必须条件展开：安卓不许出现这个键（逐字节不变），也⛔ 不许写死 false（微信里 false 就是默认值，但会多一处差异）',
  )
  c.ok(!/\{ holdKeyboard: false \}/.test(code), '⛔ 不许下发 holdKeyboard: false')
  c.ok(
    !/holdKeyboard[\s\S]{0,120}focus: false/.test(code),
    '⛔ 不许用 `focus: false` 实现收键盘 —— D-218 已删掉的那套「强制失焦」会重置选区',
  )
})

m.test('B6 键盘高度必须两个来源：bindfocus 的 detail.height 才是同步可用的那个', (c) => {
  const ta = stripComments(read(TA))
  const kb = stripComments(read(KB))

  /**
   * 思傅 2026-12-05 报的第二个问题：「iOS 下软键盘弹出后，会覆盖住文本框的一部分内容」。
   *
   * 根因不是公式，是**输入缺失**：`reveal` 在 320ms 后用 `kbRef.current` 算「可见区底」，
   * 而那个值只由 `onKeyboardHeightChange` 填 —— 它在 iOS 上常常晚于聚焦、甚至不来 ⇒
   * `keyboardHeight = 0` ⇒ `visibleBottom = 屏幕高` ⇒ 框在屏幕内 ⇒ 公式返回 0 ⇒ 一 px 不滚。
   *
   * 微信 `textarea` 的 `bindfocus` 事件 `detail.height` **就是键盘高度**，聚焦那一刻同步就有。
   */
  c.ok(
    /detail\?\.height/.test(ta),
    '🔴 `handleFocus` 必须从 `detail.height` 取键盘高度（同步可得，不能只靠 onKeyboardHeightChange）',
  )
  c.ok(
    /keyboardHeight: kbFromFocus/.test(ta),
    '🔴 取到的键盘高度必须放进 reveal 的 opts（否则整块置顶那条会因 kb=0 而失效）',
  )
  c.ok(
    /focusKbRef\.current = kbFromFocus/.test(ta),
    '🔴 还要存进 ref：`focus` 与 `touchend` 两种到达顺序都见过，settleReveal 那条路也要能用',
  )
  c.ok(
    /Math\.max\([\s\S]{0,120}?kbRef\.current[\s\S]{0,140}?opts\?\.keyboardHeight/.test(kb),
    '🔴 两个来源取 `max`：键盘只会在弹起过程中变高，取大的那个对「别被盖住」永远更安全',
  )
  c.ok(
    /keyboardHeight: kb(?: \+ reserve)?,/.test(kb),
    '🔴 传给纯函数的必须是合并后的 kb（D-224 起还要 `+ reserve` 让出工具条那一条），⛔ 不许还是 `kbRef.current`',
  )
  c.ok(
    !/keyboardHeight: kbRef\.current/.test(kb),
    '⛔ 负向断言：不许再把「只有 hook 实时值」的旧口径写回去',
  )
})

m.test('B7 D-221：键盘高度必须回写状态 + 窗口语义甄别 + 拿不到时的兜底', (c) => {
  const ta = stripComments(read(TA))
  const kb = stripComments(read(KB))

  /**
   * 🔴 这是 D-221 修的**真实断裂**，不是又调一个常量。
   *
   * D-220 把 `bindfocus` 的 `detail.height` 拿到了，但只塞进 `reveal` 的局部参数，
   * **从未写回 hook 的 `keyboardHeight` 状态**。而 `bottomPadding = basePadding + keyboardHeight`
   * 用的是状态 ⇒ 底部没有键盘那么高的留白 ⇒ `scroll-view` 的内容高度不够
   * ⇒ `scrollTop` 被钳制（社区定论：内容高必须 > 容器高才滚）⇒ **框永远推不到键盘上方**。
   */
  c.ok(
    /reportKeyboardHeight/.test(kb),
    '🔴 hook 必须暴露 `reportKeyboardHeight`（组件把 bindfocus 的高度写回来的唯一入口）',
  )
  c.ok(
    /revealBoxRef\.current\?\.reportKeyboardHeight\?\.\(kbFromFocus\)/.test(ta),
    '🔴 `handleFocus` 必须把 detail.height 回写到 hook —— 只放进 opts 的话 bottomPadding 永远缺这段',
  )
  c.ok(
    /reportKeyboardHeight\?\.\(0\)/.test(ta),
    '🔴 失焦必须归零：否则页面底部永久多出一块「键盘高」的空白，还能一直滚进那片空白',
  )
  c.ok(
    /setKeyboardHeight\(\(prev\) => \(prev === kb \? prev : kb\)\)/.test(kb),
    '🔴 `reveal` 里必须把合并后的 kb 写回 state，并与 setScrollTop 同一批 —— ' +
      '状态不涨，内容高度就不够，scrollTop 会被钳制，「算出该滚多少却滚不动」',
  )

  /**
   * `visibleBottom = windowHeight − 键盘高` 的前提是「windowHeight 不含键盘」。
   * 若键盘弹起时 windowHeight 已经变小，就会双重相减 ⇒ 可见区被算成极小值 ⇒ 误判长框 ⇒ 不滚。
   */
  c.ok(
    /baseWinRef/.test(kb) && /winShrunk/.test(kb),
    '🔴 必须用「键盘弹起前的窗口高」作基准判断 windowHeight 是否已被键盘压缩，⛔ 不许无条件 double-subtract',
  )
  c.ok(
    /const visibleBottomBase = windowHeight - kb/.test(kb) &&
      /const visibleBottom = visibleBottomBase - reserve/.test(kb),
    '可见区底必须是 `windowHeight − kb`（kb 已按窗口语义甄别过），再减掉 D-224 的工具条让位 `reserve`',
  )
  /** 拿不到任何键盘高度时的最后一道保险：否则 kb=0 ⇒ visibleBottom=整屏 ⇒ 一 px 不滚 */
  c.ok(
    /KB_FALLBACK_RATIO/.test(kb),
    '🔴 必须有兜底：两个来源都为 0 时按屏高比例估一个（只 iOS），⛔ 不许让 kb=0 直接决定「不用滚」',
  )
  c.ok(
    /PLATFORM === 'ios'/.test(kb),
    '🔴 兜底只给 iOS：安卓的键盘事件一直可靠，给它加兜底只会在「程序化聚焦但键盘没弹」时多滚',
  )
  /**
   * `scroll-view` 只有「内容高 > 容器高」才滚。内容本身很短时，`basePadding + 键盘高`
   * 仍凑不满一屏 ⇒ `scrollTop` 被钳制成 0 ⇒ 框再怎么算都推不上去。
   */
  c.ok(
    /Math\.max\(basePadding \+ keyboardHeight, winH\)/.test(kb),
    '🔴 键盘弹起时留白下限必须是「一屏」：否则内容极短的页面（新建记忆）滚不动，框永远推不上去',
  )
})

/* ==================== B8：D-222 量点 / 框高 / 留白位置 ==================== */

m.test('B8 D-222：量点必须是框自己 + 框高受可见区约束 + 留白只许写在内层', (c) => {
  const ta = stripComments(read(TA))
  const kb = stripComments(read(KB))
  const ksv = stripComments(read(KSV))
  const detail = stripComments(read(DETAIL))
  const memory = stripComments(read(MEMORY))

  /**
   * 🔴 思傅 2026-12-05 的两个新问题：
   *   ①「记忆页的文本框故障依旧，题目详情页好一些」——两个页面用的是**同一份** `ui/Textarea`，
   *     差别只在 `ScrollView` 的留白摆放位置；
   *   ②「框有高度，但编辑时不会全部显示在屏幕中……程序需要适配不同机型」。
   *
   * ①的真因：`paddingBottom` 写在 `ScrollView` **自身**的 style 上。`scroll-view` 的 padding
   *   只压可视内容盒，**不增加可滚内容高度** ⇒ `maxScroll` 不变 ⇒ `scrollTop` 被钳制 ⇒
   *   框永远推不上去。②的真因：`reveal` 量的是 `#answer-box` 这种**整个区块**
   *   （含标题/符号栏/提示语/卡片 padding，实测多 130~180px）⇒ 判成「长框」⇒ 一 px 不滚。
   */

  /* ① 量点必须是框自身的包裹层，⛔ 不许再量区块 */
  c.ok(/const measureSelector = React\.useMemo\(\(\) => `#\$\{boxIdRef\.current\}`/.test(ta),
    '🔴 D-222：`reveal` 的量点必须是 `boxIdRef`（框自己的包裹层，无 padding，高度＝内容/限高）')
  c.ok(!/rb\.reveal\(rb\.selector|revealBoxRef\.current\?\.reveal\(\s*revealBoxRef\.current\.selector/.test(ta),
    '🔴 ⛔ 不许再把页面给的区块 selector 当量点：它含标题/符号栏/提示语，会把「框放得下」误判成「长框」⇒ 不滚')

  /* ② 框高必须受可见区约束（机型适配的那一刀） */
  c.ok(/CAP_VISIBLE_RESERVE/.test(ta),
    '🔴 必须有「框高比可见区再留多少」的常量，且写明它不是补偿容器 padding')
  c.ok(/const vh = Number\(revealBox\?\.visibleHeight\)/.test(ta),
    '🔴 框高上限必须读 `revealBox.visibleHeight`（键盘弹起后的可见区高）')
  c.ok(/Math\.min\(raw, avail\)/.test(ta),
    '🔴 上限 = min(调用方 maxHeight, 可见区 − 余量)：写死 280 在小屏/横屏/大字体下会超可见区 ⇒ 判成长框 ⇒ 不滚')
  c.ok(/if \(!IS_IOS\) return 0/.test(ta),
    '⛔ 安卓仍然一律 0：安卓滑动本来就不收键盘，限高对它只有代价')

  /* ③ hook 必须把可见区高暴露出去 */
  c.ok(/keyboardHeight > 0 && baseWinH > 0 \? Math\.max\(0, baseWinH - keyboardHeight\) : 0/.test(kb),
    '🔴 `visibleHeight` 必须用 `baseWinH`（键盘弹起前窗口高）算，⛔ 不许用可能已被压缩的当前值')
  c.ok(/^\s*visibleHeight,$/m.test(kb), '🔴 `visibleHeight` 必须出现在 hook 的返回值里')

  /* ④ 留白只许写在内层内容容器上 */
  c.ok(/<View className=\{contentClassName\} style=\{\{ paddingBottom: kb\.bottomPadding \}\}>/.test(ksv),
    '🔴 `KeyboardScrollView` 必须把 `paddingBottom` 写在内层 `<View>` 上，⛔ 不许挂在 ScrollView 自身')
  c.ok(/<KeyboardScrollView kb=\{kb\}/.test(detail),
    '🔴 详情页必须改用 `KeyboardScrollView`（接线固化，页面没有机会再摆错留白）')
  c.ok(/<KeyboardScrollView kb=\{kb\}/.test(memory),
    '🔴 记忆页必须改用 `KeyboardScrollView` —— 它就是本轮「故障依旧」的病灶所在')
  c.ok(!/style=\{\{ paddingBottom: kb\.bottomPadding \}\}>/.test(memory),
    '🔴 ⛔ 记忆页不许再写 `ScrollView style={{paddingBottom}}`：scroll-view 的 padding 不产生可滚内容高度')
  c.ok(!/paddingBottom: kb\.bottomPadding/.test(detail),
    '⛔ 详情页也不许自己摆留白：位置只许由 `KeyboardScrollView` 决定')
})

/* ==================== B9：D-225 符号栏回页面、插入后同批定位 ==================== */

m.test('B9 D-225：符号面板⛔ 已删除；插入走共用模块且必须把光标显示出来', (c) => {
  const detail = stripComments(read(DETAIL)).replace(/\r/g, '')
  const memory = stripComments(read(MEMORY)).replace(/\r/g, '')
  const bar = stripComments(read(BAR)).replace(/\r/g, '')
  const insert = stripComments(read(INSERT)).replace(/\r/g, '')
  const caret = stripComments(read(CARET)).replace(/\r/g, '')

  /**
   * 🔴 思傅 2026-12-06 判定：「可去掉数学符号与键盘切换功能……现在还是两套系统，
   * 出现数学符号的时候软键盘收起，出现软键盘的时候会覆盖住数学符号……所以这个设计等于白设计」。
   *
   * 为什么这个判定无法反驳：系统键盘由微信客户端绘制，小程序**无法**把自己的视图放进
   * 同一个键盘容器。任何「占键盘位」的做法都只是另一个 fixed 层，与键盘互相覆盖 ⇒
   * 本质仍是两套。⛔ 不许再以任何形式复活它。
   */
  c.ok(!fs.existsSync(path.join(ROOT, 'src/components/math-symbol-dock.tsx')),
    '🔴 D-225：符号面板组件必须已删除（与键盘「切换」是两套视图互相覆盖，思傅判定为白设计）')
  c.ok(!/MathSymbolDock/.test(detail), '⛔ 详情页不许再引用符号面板')
  c.ok(!/symPanel|openSymbolPanel|backToKeyboard/.test(detail),
    '⛔ 面板状态机（`symPanel` / `openSymbolPanel` / `backToKeyboard`）必须整块删除')
  c.ok((detail.match(/<MathSymbolBar /g) || []).length >= 2,
    '🔴 页内符号栏必须保留（题干两分支 / 答案）—— 符号能力不能因此消失')

  /* ---------- 插入：一个模块、两页共用 ---------- */
  c.ok(/export function useSymbolInsert/.test(insert),
    '🔴 插入逻辑必须收在 `lib/use-symbol-insert.ts` 一个模块里（两页共用，⛔ 各写一套）')
  c.ok(/Taro\.hideKeyboard/.test(insert),
    '🔴 必须先收键盘再插入：`setState(value)` 落在仍聚焦的原生框上就是「光标跳末尾」')
  c.ok(/setTimeout\(apply, SYMBOL_INSERT_DELAY_MS\)/.test(insert),
    '插入要等一拍（blur 事件常晚于 tap 回调），⛔ 抢在 blur 之前插入会用旧光标位置')
  c.ok(/caret\.focusAt\(/.test(insert),
    '🔴 D-225：插入后**必须** `focusAt()` —— 只改文本不聚焦＝光标不显示（思傅「光标不在文本框中显示」）')
  c.ok(/const insertAnswerSymbol = useSymbolInsert\(/.test(detail) &&
       /const insertQuestionSymbol = useSymbolInsert\(/.test(detail),
    '详情页两个入口都必须走 `useSymbolInsert`')
  c.ok(!/runSymbolInsert/.test(detail), '⛔ D-224 的执行器 `runSymbolInsert` 已被共用模块取代，不许残留')
  c.ok(/const insertContentSymbol = useSymbolInsert\(/.test(memory),
    '🔴 记忆页必须用**同一个** `useSymbolInsert`（思傅：记忆页要完全使用详情页的功能）')
  c.ok(/<MathSymbolBar onInsert=\{insertContentSymbol\}/.test(memory),
    '🔴 记忆页必须有符号栏，且插到内容框（与详情页同组件、同数据源）')
  c.ok(/export const SYMBOL_PAGES/.test(bar), '🔴 符号数据必须导出成 `SYMBOL_PAGES`（单一来源）')

  /* ---------- 光标：只在这两处出现，用过即撤 ---------- */
  c.ok(/const CARET_RELEASE_MS/.test(caret),
    '🔴 D-225：必须有 `CARET_RELEASE_MS` —— 程序化定位的 `cursor` 用过就撤')
  c.ok(/const focusAt = useCallback/.test(caret), '必须有 `focusAt`（定位 + 聚焦同批）')
  const focusAtBody = caret.slice(caret.indexOf('const focusAt = useCallback'))
  c.ok(/applyShot\(p[\s\S]{0,700}?setFocused\(true\)/.test(focusAtBody),
    '🔴 `focusAt` 必须把 cursor 与 focus 放在同一批：分两拍时 iOS 会先按自己的规则摆好光标')
  c.ok(/const releaseCursor = useCallback/.test(caret), '必须有 `releaseCursor`')
  const blurBody = caret.slice(caret.indexOf('const blur = useCallback'), caret.indexOf('const position = useCallback'))
  c.ok(/releaseCursor\(\)/.test(blurBody),
    '🔴 D-225：失焦必须**撤掉** cursor —— 老实现把旧位置写进 cursor 并一直挂着，' +
    '于是用户点框的任何位置，光标都回到那个旧值（「点击后光标在开头」的直接原因）')
  c.ok(!/applyShot|decideBlurCursor/.test(blurBody),
    '⛔ 失焦⛔ 不许再写 cursor（`decideBlurCursor` 那条口径已废）')

  /* ---------- 框高预算要扣掉符号栏 ---------- */
  c.ok(/const SYMBOL_BAR_RESERVE = 52/.test(detail),
    '🔴 框的可见高度必须扣掉页内符号栏（约 52px），否则「框整块可见」会把符号栏顶出屏幕')
  c.ok(/const memoryVisibleH = kb\.visibleHeight > 0 \? Math\.max\(120, kb\.visibleHeight - 52\)/.test(memory),
    '记忆页同一口径：可见区扣掉符号栏')

  /* ---------- 限高的第二条判定源 ---------- */
  c.ok(/if \(capHRef\.current > 0 && h > capHRef\.current\) setCapped\(true\)/.test(
    stripComments(read(TA)).replace(/\r/g, '')),
    '🔴 D-225：聚焦后要量一次实际框高兜底 `capped` —— 唯一的 `onLineChange` 判定源真机上没生效，' +
    '表现为「滑动范围不受框限制」')
})/* ==================== B10：D-224 单一推手 ==================== */

m.test('B10 D-224：`adjust-position` 必须显式关掉，页面只由 reveal 一处移动', (c) => {
  const raw = read(TA)
  const code = stripComments(raw)

  /**
   * 🔴 思傅 2026-12-06（iOS 已升级 26.7.3）：「系统程序有时会控制文本框或光标的位置，
   * 使其显示在其认为『更合理』的区域，但给用户造成的感觉就是用户在滑动页面时，页面有时会乱跳」。
   *
   * 官方文档：`adjust-position` **默认 `true`** —— 键盘弹起时微信**自己把页面往上推**。
   * 本项目长文本编辑页的可见内容是一个固定高 `KeyboardScrollView`，被推的是整页容器；
   * 我们同时用 `reveal` 改它的 `scrollTop` ⇒ **同一张页面两个推手**。
   * ⇒ 「滑动时乱跳」「收起后底部留一截空白」的第二个成因（D-221 只记了留白那半个）。
   */
  c.ok(
    /adjustPositionProp/.test(code) && /adjustPosition=\{adjustPositionProp\}/.test(code),
    '🔴 必须走 `adjustPositionProp` 下发，⛔ 直接把 props 透给原生（那等于恢复双推）',
  )
  c.ok(
    /typeof adjustPosition === "boolean" \? adjustPosition : !placeEnabled/.test(code),
    '🔴 默认值必须是「没有 revealBox 才 `true`」：传了 revealBox 的框由 `reveal` 独占页面移动，' +
    '安卓/搜索框这类没有 reveal 的仍交给原生上推',
  )
  c.ok(
    /adjust-position[\s\S]{0,600}?两个推手|两个系统同时移动/.test(raw),
    '🔴 源码必须写明「双推」这条机制，否则下一个人会把它改回默认 true',
  )
  c.ok(
    /!placeEnabled/.test(code),
    '⛔ 不许写成无条件 `false`：没有 revealBox 的输入框（搜索框等）要靠原生上推，否则一定被键盘盖住',
  )

  /* ---- 同一组：visibleHeight 必须真的影响「框推到哪」，不能只拿来压框高 ---- */
  const kbHook = stripComments(read(KB)).replace(/\r/g, '')
  c.ok(/reserve/.test(kbHook) && /visibleBottomBase/.test(kbHook),
    '🔴 `reveal` 必须把调用方给的 `visibleHeight` 换算成让位量（reserve）：' +
    '只拿来压框高的话，框会被顶到键盘上沿，框**下面**那行工具条落在键盘底下 ⇒ 点不到 Σ')
  c.ok(/keyboardHeight: kb \+ reserve/.test(kbHook),
    '🔴 让位必须通过 `keyboardHeight: kb + reserve` 交给 `computeRevealScroll`（公式一行不动）；' +
    '⛔ 在公式里加参数、⛔ 改 `scroll-reveal.ts`（M158 真值表锁死）')
  c.ok(/visibleHeight\?: number/.test(kbHook), '`RevealOptions` 必须声明 `visibleHeight`')
  c.ok((code.match(/visibleHeight: (?:b|revealBoxRef\.current)\.visibleHeight/g) || []).length >= 2,
    '🔴 Textarea 的 `reveal` 调用（点击路径 + 程序化聚焦路径）都必须带上 `visibleHeight`')
})

/* ==================== C 组：页面接线 ==================== */
m.test('C 三处长文本框仍把 revealBox 交给 Textarea，页面⛔ 不许自己再调 kb.reveal', (c) => {
  const detail = read(DETAIL)
  const memory = read(MEMORY)

  c.ok(/export interface TextareaRevealBox/.test(read(TA)), '必须导出 TextareaRevealBox（页面要传的类型）')
  c.ok(/revealBox=\{\{ selector: '#question-box', reveal: kb\.reveal[\s\S]{0,160}?reportKeyboardHeight: kb\.reportKeyboardHeight, visibleHeight: (?:kb\.visibleHeight|textVisibleH) \}\}/.test(detail),
    '题干框必须把 revealBox（含 D-222 的 visibleHeight）交给 Textarea')
  c.ok(!/kb\.reveal\('#question-box'/.test(detail), '题干框页面侧⛔ 不许再调 kb.reveal（会滚两下）')
  c.ok(/revealBox=\{\{ selector: '#answer-box', reveal: kb\.reveal[\s\S]{0,160}?reportKeyboardHeight: kb\.reportKeyboardHeight, visibleHeight: (?:kb\.visibleHeight|textVisibleH) \}\}/.test(detail),
    '答案框（AnswerSolutionEditor）必须把 revealBox（含 visibleHeight）透传下去')
  c.ok(!/kb\.reveal\('#answer-box'/.test(detail), '答案框页面侧⛔ 不许调 kb.reveal')

  c.ok(/revealBox=\{\{ selector: '#memory-content-box', reveal: kb\.reveal[\s\S]{0,160}?reportKeyboardHeight: kb\.reportKeyboardHeight, visibleHeight: (?:kb\.visibleHeight|textVisibleH|memoryVisibleH) \}\}/.test(memory),
    '记忆页内容框必须把 revealBox（含 visibleHeight）交给 Textarea')
  c.ok(!/kb\.reveal\('#memory-content-box'/.test(memory), '记忆页内容框⛔ 不许再自己调 kb.reveal')
})

/* ==================== D 组：文档 ==================== */

m.test('D 文档：D-218 在场并保留用户原话；D-211~D-217 与提案历史⛔ 不许删', (c) => {
  const log = read(DECISION)

  c.ok(/## D-218/.test(log), '🔴 决策日志必须有 D-218（光标归原生，撤销接管）')
  c.ok(/又重新计算了一个位置/.test(log),
    '🔴 必须保留思傅 2026-12-04 22:50 的原话「然后程序将光标又重新计算了一个位置」—— ' +
    '这是「原生本来就准」的直接证据，也是这次回退的唯一依据')
  c.ok(/越往后，差别越大|越往下/.test(log), '必须写清「越往下差别越大」这个现象及其归因')

  // 历史⛔ 不许洗掉：每一步都是真机走过来的，删了就会有人重走一遍
  for (const d of ['D-211', 'D-212', 'D-213', 'D-214', 'D-215', 'D-216', 'D-217']) {
    c.ok(new RegExp(`## ${d}`).test(log), `历史决策 ${d} 必须留着（⛔ 不许因为是「错的版本」就删掉）`)
  }
  for (const p of ['P-088', 'P-089', 'P-090', 'P-091', 'P-092']) {
    c.ok(fs.existsSync(path.join(ROOT, `docs/design/method/proposals/${p}`)) ||
      fs.readdirSync(path.join(ROOT, 'docs/design/method/proposals')).some((f) => f.startsWith(p)),
      `历史提案 ${p} 必须留着`)
  }
  c.ok(fs.existsSync(path.join(ROOT, P093)), '🔴 必须留下提案 P-093（光标归原生）')

  c.ok(/## D-219/.test(log), '🔴 决策日志必须有 D-219（holdKeyboard 破死循环 + 短框整块置顶）')
  c.ok(/死循环/.test(log),
    '🔴 必须写清「滑动 → 收键盘 → 再点 → 光标回开头」这个死循环（思傅 2026-12-05 的原话场景）')
  c.ok(/hold-keyboard/.test(log),
    '必须写明用的是官方 `hold-keyboard`（2.8.2）而不是又去算光标 —— 这是「先参考业界、不埋头死磕」的落点')
  c.ok(/点击页面的时候不收起键盘/.test(log), '必须照录官方属性说明原文，防止下一个人靠猜理解它')
  c.ok(/没有明说是否覆盖「滚动手势」|没有明说/.test(log),
    '⚠️ 必须写明诚实边界：官方原文只说「点击页面」，滚动手势是否覆盖未确证，⛔ 不许当成已解决')
  c.ok(fs.existsSync(path.join(ROOT, 'docs/design/method/proposals/P-094-键盘常驻.md')),
    '必须留下提案 P-094（键盘常驻 + 业界做法对照）')

  /* 🔴 D-220：D-219 被真机证伪后的一轮，必须留下「为什么 hold-keyboard 不管用」的官方依据 */
  c.ok(/## D-220/.test(log), '🔴 决策日志必须有 D-220（锁高 + 框内滚动 / 键盘高度双来源）')
  c.ok(/滑动页面仍会收起键盘/.test(log),
    '🔴 必须照录字节版官方 Tip「hold-keyboard 时点击页面不会收起键盘，但滑动页面仍会收起键盘」—— ' +
    '这是「属性层面无解」的唯一依据，删了就会有人再试一次 hold-keyboard')
  c.ok(/scrollView 滑动会导致键盘收起/.test(log),
    '必须写清社区实测结论（收键盘的是「滚动」这个动作本身，安卓无此问题）')
  c.ok(/只要获得光标焦点，就无法滑动它|无法滑动它/.test(log),
    '必须写清「textarea 聚焦时自身不可滑动」这条，它是「锁高后滑动由原生消化」的推论前提')
  c.ok(/锁高|框内滚动/.test(log), '必须写清本轮的机制性做法：限高让内容在框内滚动')
  c.ok(/detail\.?height|`detail\.height`/.test(log),
    '必须写清「键盘高度还有 bindfocus 的 detail.height 这个同步来源」，否则下一个人还会只靠 onKeyboardHeightChange')
  c.ok(fs.existsSync(path.join(ROOT, 'docs/design/method/proposals/P-095-锁高与键盘高度.md')),
    '🔴 必须留下提案 P-095（锁高与键盘高度：业界对照 + 四级备选 + 验收清单）')

  /* 🔴 D-221：把「推不上去」的四个环节写清楚，防止下一轮又在同一个位置打补丁 */
  c.ok(/## D-221/.test(log), '🔴 决策日志必须有 D-221（键盘高度回写状态）')
  c.ok(/从未写回|只用于局部|只进了这一次调用/.test(log),
    '🔴 必须写清 D-220 的真正断裂：取到了键盘高度却只放进局部变量、没回写状态 —— ' +
    '这是本轮所有现象的共同根因，不写下来就会有人再踩一次')
  c.ok(/bottomPadding/.test(log), '必须写清「留白用的是状态」，所以局部变量再对也没用')
  c.ok(/double-subtract|两次相减|双重相减/.test(log),
    '必须写清 windowHeight 语义歧义：已含键盘时再减一次会把可见区算成极小值')
  c.ok(/maxScroll|滚得动|内容高.*容器高/.test(log),
    '必须写清「scroll-view 只有内容高 > 容器高才滚」这一环 —— 它是「算出 dy 也滚不动」的机制')
  c.ok(/42%|KB_FALLBACK_RATIO/.test(log), '必须写清兜底估值的口径与「只 iOS」的理由')
  c.ok(fs.existsSync(path.join(ROOT, 'docs/design/method/proposals/P-096-键盘遮挡的完整排查.md')),
    '🔴 必须留下提案 P-096（把「推上去」拆成四个可验证环节 + 业界对照 + 验收清单）')

  /* 🔴 D-222：两个页面的文本框其实是同一份组件，坏的是接线 —— 这一条最容易被误诊 */
  c.ok(/## D-222/.test(log), '🔴 决策日志必须有 D-222（量点归框 / 框高随可见区 / 留白归组件）')
  c.ok(/同一份|同一个.*组件|不是两套模板/.test(log),
    '🔴 必须写清「记忆页与详情页用的是同一份 `ui/Textarea`，不是两套模板」—— ' +
    '否则下一轮还会有人去「统一组件」，而真正坏的是 ScrollView 的留白位置')
  c.ok(/可滚动的尾部空白|不产生可滚|不增加可滚/.test(log),
    '🔴 必须写清机制：`scroll-view` 的 padding 只压可视内容盒，**不增加可滚内容高度** ⇒ scrollTop 被钳制')
  c.ok(/130~180|整块区域|量的是整个区块|把标题.*算进/.test(log),
    '🔴 必须写清第二处真因：`reveal` 原来量的是整块区域（含标题/符号栏/提示语），框放得下也会被误判成长框')
  c.ok(/visibleHeight/.test(log), '必须写清框高由 `visibleHeight` 钳制（机型自适应的落点）')
  c.ok(fs.existsSync(path.join(ROOT, 'docs/design/method/proposals/P-097-文本框统一与机型适配.md')) ||
    fs.readdirSync(path.join(ROOT, 'docs/design/method/proposals')).some((f) => f.startsWith('P-097')),
    '🔴 必须留下提案 P-097（文本框统一与机型适配）')

  /* 🔴 D-223：三个现象同一个病根的定性，以及「面板占键盘位」这条结构性解法 */
  c.ok(/## D-223/.test(log), '🔴 决策日志必须有 D-223（符号面板占键盘位，面板期间不聚焦）')
  c.ok(/未修复|官方.*缺陷|官方.*bug/.test(log),
    '🔴 必须写清 iOS 18「textarea 失焦再聚焦光标回开头」是**微信官方未修复的缺陷** —— ' +
    '这是「不再在页面层赌重聚焦」的唯一依据，删了就会有人再写一次 setTimeout + refocus')
  c.ok(/占键盘的位置|占住键盘|与键盘互相切换/.test(log),
    '🔴 必须写清面板「占键盘的位置」而不是「键盘上方再加一条」——思傅明确否掉了后者会挤压可见区')
  c.ok(/键盘已占|占屏幕 1\/2|可显示区域就更小/.test(log),
    '🔴 必须保留思傅的原话理由（键盘已占半屏，再加一条可显示区域更小）')
  c.ok(/面板期间.*不聚焦|没有一次「失焦 → 重聚焦」|不失焦/.test(log),
    '🔴 必须写清「面板期间完全不聚焦」是止血点：整条链上没有失焦→重聚焦，才碰不到那个缺陷')
  c.ok(/keyboard-accessory/.test(log) && /⛔|不许|否掉/.test(log),
    '🔴 必须记下 `keyboard-accessory` 被否掉的原因（会再占一条高度），防止下一轮又被提出来')
  c.ok(fs.existsSync(path.join(ROOT, 'docs/design/method/proposals/P-098-符号面板占键盘位.md')) ||
    fs.readdirSync(path.join(ROOT, 'docs/design/method/proposals')).some((f) => f.startsWith('P-098')),
    '🔴 必须留下提案 P-098（符号面板占键盘位）')

  /* 🔴 D-224：iOS 26 上「故障依旧」的定性 —— 是我们自己的补丁在犯病 */
  c.ok(/## D-224/.test(log), '🔴 决策日志必须有 D-224（清掉 iOS 18 时代的修复型操作）')
  c.ok(/26\.7\.3/.test(log),
    '🔴 必须记下触发版本（思傅 2026-12-06：iOS 已升到 26.7.3）—— 版本变了，补丁的假设也要重估')
  c.ok(/遗留|修复型操作/.test(log),
    '🔴 必须写清这一轮的判定方法：系统升级后「老问题还在」可能是**我们为老系统写的补丁在犯病**')
  c.ok(/默认 `true`|默认 true/.test(log) && /自己把页面上?推|微信自己.*推/.test(log),
    '🔴 必须写清 `adjust-position` 官方默认 `true`（微信自己推页面）—— 这是「两个推手」的事实前提')
  c.ok(/两个推手|两个系统同时移动|同一张页面/.test(log),
    '🔴 必须写清「同一张页面被两个系统同时移动」就是「滑动时页面乱跳」的成因')
  c.ok(/always-embed/.test(log) && /input/.test(log),
    '🔴 必须记下 `always-embed` 只属于 `input`、`textarea` 没有这个属性 —— 防止下一轮又拿它当解药')
  c.ok(/iOS 26/.test(log) && /掉下去|失焦掉下去/.test(log),
    '必须记下社区在 iOS 26 报的「auto-position=true 首焦后键盘掉下去」——关掉 adjust-position 顺带绕开')
  c.ok(/谁移动页面/.test(log) && /只能是?有一个来源/.test(log),
    '🔴 必须立下总原则：「谁移动页面 / 谁决定光标」各自只能有一个来源')
  c.ok(fs.existsSync(path.join(ROOT, 'docs/design/method/proposals/P-099-iOS26清理遗留修复型操作.md')) ||
    fs.readdirSync(path.join(ROOT, 'docs/design/method/proposals')).some((f) => f.startsWith('P-099')),
    '🔴 必须留下提案 P-099（iOS 26 下清理遗留操作 + 「仍不对」的排查顺序）')

  /* 🔴 D-225：cursor 只在程序化定位那一拍存在；符号面板已删 */
  c.ok(/## D-225/.test(log), '🔴 决策日志必须有 D-225（光标属性用过即撤 + 删除符号面板）')
  c.ok(/光标不在文本框中显示/.test(log),
    '🔴 必须保留思傅原话「光标不在文本框中显示」—— 这是「不聚焦」那条取舍被推翻的证据')
  c.ok(/点击.*光标.*开始位置/.test(log),
    '🔴 必须保留「点击文本框光标在开始位置」这条 —— 它是 `cursor` 属性常驻的直接后果')
  c.ok(/两套系统|等于白设计/.test(log),
    '🔴 必须保留思傅对「与键盘切换」的判定（两套系统 / 白设计），⛔ 防止再复活面板方案')
  c.ok(/focus 时的光标位置|focus 时.*位置/.test(log),
    '🔴 必须写清 `cursor` 的官方语义是「focus 时的光标位置」，所以它无法区分点击与程序化聚焦')
  c.ok(fs.existsSync(path.join(ROOT, 'docs/design/method/proposals/P-100-光标属性用过即撤.md')) ||
    fs.readdirSync(path.join(ROOT, 'docs/design/method/proposals')).some((f) => f.startsWith('P-100')),
    '🔴 必须留下提案 P-100（光标属性用过即撤 + 删除符号面板）')
})

export default m
