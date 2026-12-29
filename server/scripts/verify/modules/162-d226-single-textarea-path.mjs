// 模块 162：D-226「输入框收成一条路 —— ⛔ 不再有 iOS 专属分支」（2026-12-06）
//
// ── 为什么这个模块替代了原来的 D-218 模块 ────────────────────────────────────
//   本文件原名 `162-d218-ios-caret-native.mjs`，锁的是「iOS 光标归原生 + 我们只管滚动」。
//   那一版之后又叠了三层 iOS 专属修复（D-220 限高、D-222 按可见区压框高、D-224 关
//   `adjust-position`），2026-12-06 真机上出现「文本框被压成一行 + 一大片莫名空白」，
//   思傅据此下了一个判断：
//
//     「能不能**直接统一用安卓系统下当前比较成熟的文本框输入、编辑功能**，
//       不要针对 iOS 系统不停反复修改，但也修复不成功。」
//
//   判断成立：安卓侧这套代码**从来不需要补丁**（用户反复确认「安卓都没问题」），
//   而 iOS 侧的每一层都是为了让 iOS 看起来像安卓 —— 层与层互相打架。
//   ⇒ D-226 把「平台分支」本身当病根删掉：`ui/Textarea` 里不再出现 `platform` 判断，
//     限高与触摸摆位全部删除，两端走同一份字节。D-227 进一步统一滚动所有权：
//     接 `revealBox` 时只由项目滚 ScrollView，不再让微信同时推页面。
//
// ── 锁的是什么（以**反向断言**为主：删除类决策只有反向断言防得住复发）──
//   A 证伪资产仍在墓地（`textarea-hit-point.ts` ⛔ 不许请回来）
//   B 组件单一实现：无平台判定 / 无限高 / 无触摸摆位 / 无选区接管 / 无 `focus: false`
//   C 受控值那套**必须保留**（value 永远下发、flushSync、丢空 detail）
//   D 页面与 hook 接线：`revealBox` 只传三件套，⛔ 不许再传可见区反推框高
//   E 文档：D-226 必须带用户原话；D-211~D-225 的历史 ⛔ 不许删
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块**不验证真机效果**。它只能保证「代码里不再有 iOS 特判 + 受控值链路没被顺手改坏」。
// ⛔ 不得据本模块宣称「iOS 输入问题已解决」；真机验收清单见 P-101。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M162', 'D-226 输入框单一实现：两端同一条路径（iOS 不再特判）')

const ROOT = path.resolve(process.cwd(), '..')
const HIT = 'src/lib/textarea-hit-point.ts'
const TA = 'src/components/ui/textarea.tsx'
const KB = 'src/lib/use-keyboard-avoid.ts'
const DETAIL = 'src/pages/detail/index.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'
const KSV = 'src/components/ui/keyboard-scroll-view.tsx'
const DOCK = 'src/components/math-symbol-dock.tsx'
const INSERT = 'src/lib/use-symbol-insert.ts'
const CARET = 'src/utils/use-caret.ts'
const SCROLL = 'src/lib/scroll-reveal.ts'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/**
 * 去掉整行注释后再做「⛔ 不许出现 xxx」的断言。
 *
 * 必须去注释：本组件顶部留着 D-209~D-225 的历史说明（那是证据，⛔ 不许删），
 * 里面天然会出现 `capH` / `IS_IOS` / `settleReveal` 这些词。拿原文去断言「不许出现」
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

/* ==================== A 组：证伪的资产必须留在墓地 ==================== */

m.test('A 接管光标的算法库必须仍然不存在（⛔ 不许请回来）', (c) => {
  c.ok(!fs.existsSync(path.join(ROOT, HIT)),
    '🔴 `src/lib/textarea-hit-point.ts`（坐标 → 字符索引）必须保持删除：D-218 已证伪，' +
    '留着它会诱使下一个人再算一次光标位置')
  c.ok(!/textarea-hit-point/.test(stripComments(read(TA))), '⛔ textarea.tsx 不许再 import 那个算法库')
})

/* ==================== B 组：单一实现（反向断言）==================== */

m.test('B1 组件里⛔ 不许有任何平台判定', (c) => {
  const code = stripComments(read(TA))
  c.ok(!/IS_IOS/.test(code), '🔴 D-226：⛔ 不许再出现 `IS_IOS`（这就是「两套系统」的入口）')
  c.ok(!/getSystemInfoSync|getDeviceInfo/.test(code), '⛔ 组件不许读平台信息（读它就会有分支）')
  c.ok(!/platform\s*===/.test(code), '⛔ 不许按 platform 分支')
  c.ok(/两端同一条路径/.test(read(TA)), '头注释必须写明「两端同一条路径」（D-226 的唯一结论）')
})

m.test('B2 ⛔ 不许再有限高（真机上把框压成一行）', (c) => {
  const code = stripComments(read(TA))
  c.ok(!/\bcapH\b|cappedH|setCapped/.test(code),
    '🔴 D-226：⛔ `capH` / `cappedH` / `setCapped` 一律不许回来 —— 它们把框高绑在「可见区 − 键盘高」上，' +
    '而那个键盘高在真机上不可信 ⇒ 框被压成一行（2026-12-06 截图）')
  c.ok(!/\bmaxHeight\b/.test(code), '⛔ 组件不再接受 `maxHeight`（调用方也没有任何一处在传）')
  c.ok(!/CAP_VISIBLE_RESERVE|LOCK_RELEASE_SLACK/.test(code), '⛔ 那两个限高常量不许回来')
  c.ok(!/autoHeight:\s*false/.test(code), '⛔ 不许再临时关掉 autoHeight 去「锁住」框高（等于内部滚动）')
})

m.test('B3 ⛔ 不许再有触摸摆位（点击比例 → scrollTop 那条路）', (c) => {
  const code = stripComments(read(TA))
  c.ok(!/placeEnabled/.test(code), '🔴 ⛔ `placeEnabled` 不许回来：它让「iOS 与安卓行为不同」变成默认')
  c.ok(!/onTouchStart|onTouchEnd|onLongPress/.test(code),
    '🔴 ⛔ 组件不许再挂触摸监听 —— 触摸里做任何事都会打断长按选词（"选不中/一选就没了"）')
  c.ok(!/settleReveal|measureBox|tapPointRef|tapScrollRef|TAP_REVEAL_DELAY_MS|TAP_MOVE_TOLERANCE/.test(code),
    '⛔ 「点击比例 → 滚动」那套状态机（D-218）已整段删除，⛔ 不许请回来')
})

m.test('B4 ⛔ 不许接管光标 / 造聚焦边沿', (c) => {
  const code = stripComments(read(TA))
  // D-344 定向豁免（仅 iOS ← → 微调回焦那一批，由 useCaret 给值）：组件只透传单一受控 nudgeSel，
  // ⛔ 不自行计算选区、不挂触摸摆位（B3/A 仍锁死「不许坐标→索引、不许点文本接管光标」）。
  c.eq((code.match(/selectionStart/g) || []).length, 1, 'selectionStart 全组件仅允许 1 处（nudgeSel 透传）')
  c.eq((code.match(/selectionEnd/g) || []).length, 1, 'selectionEnd 全组件仅允许 1 处（nudgeSel 透传）')
  c.ok(/\{\s*\.\.\.\(typeof nudgeSel === "number" && nudgeSel >= 0 \? \{ selectionStart: nudgeSel, selectionEnd: nudgeSel \} : undefined\)\}/.test(code.replace(/\s+/g,' ')) ||
       /typeof nudgeSel === "number" && nudgeSel >= 0 \? \{ selectionStart: nudgeSel, selectionEnd: nudgeSel \} : undefined/.test(code),
    'selectionStart/End 必须且只能来自受控 nudgeSel prop（useCaret 算出），⛔ 不许组件自己算')
  // D-339 定向豁免（思傅 2026-12-27 拍板）：仅 iOS 光标微调走一次受控 `blurEdge ? { focus: false }`
  // 强制失焦边沿；组件自身⛔ 不做平台判断（见 B1），只听页面层 useCaret 算出的 blurEdge。
  c.eq((code.match(/\{\s*focus:\s*false\s*\}/g) || []).length, 1,
    '🔴 D-339：全组件仅允许恰好 1 处 `{ focus: false }`，且必须在 `blurEdge ?` 受控开关下')
  c.ok(/blurEdge \? \{ focus: false \} : \(focusProp \? \{ focus: true \} : undefined\)/.test(code),
    '🔴 `focus:false` 必须且只能由 `blurEdge` 受控开关触发，其余路径仍只下发 `focus:true`')
  c.ok(!/caretHitFromPoint|caretIndexFromPoint|solveWidthScale|caretRowRatio|iosSel|iosFocus/.test(code),
    '⛔ 换算函数 / 选区状态不许回到组件里（D-218：不该算，而不是算得更准）')
  c.ok(!/PLACE_BLUR_MS|PLACE_GUARD_MS|PLACE_METRICS_MS/.test(code), '⛔ 摆位常量不许回来')
  c.ok(/const cursorProp = typeof cursor === "number" && cursor >= 0 \? cursor : null/.test(code),
    '`-1` 在微信里是「置于末尾」，⛔ 不许当成定位请求；cursor 只走页面这一条通道')
})

m.test('B5 高度地板仍在：只压包裹层、聚焦锁一次只升不降、失焦解除、lineChange 不再增长', (c) => {
  const code = stripComments(read(TA))
  c.ok(/applyHeightFloor\(\{ width: "100%" \}, lockMin\)/.test(code),
    '🔴 地板必须由 `applyHeightFloor` 并进**包裹层**（D-210：写原生节点会让平台重置选区）')
  c.ok(/<View id=\{boxIdRef\.current\} style=\{boxStyle\}>/.test(code), '包裹层必须带测量锚点 id')
  c.ok(/if \(h > 0\) setLockMin\(\(prev\) => \(prev == null \|\| h > prev \? h : prev\)\)/.test(code),
    '聚焦那一刻量高锁地板、且只升不降（删行时页面才不跳）')
  // 🔴 D-360：lineChange 每次回车/折行 setLockMin 会触发重渲染 + Taro setData，聚焦中的原生 textarea 被重新布局
  const lcStart = code.search(/const handleLineChange = (?:React\.)?useCallback/)
  const lc = lcStart < 0 ? '' : code.slice(lcStart, code.indexOf('const handleBlur = ', lcStart))
  c.ok(lc.length > 0 && !/setLockMin\(/.test(lc),
    'D-360：⛔ handleLineChange 里不许再 setLockMin（打字/回车链路零 setState，地板只由聚焦那一刻锁）')
  c.ok(/setLockMin\(null\)/.test(code), '失焦必须解除地板')
  c.ok(/seenHRef\.current = 0/.test(code), '失焦必须清零历史高度（否则把上一题的高度背到下一题）')
})

/* ==================== C 组：受控值链路⛔ 不许被顺手改坏 ==================== */

m.test('C 受控 value：永远下发 + flushSync + 丢空 detail', (c) => {
  const code = stripComments(read(TA))
  c.ok(/typeof displayValue === "string" \? \{ value: displayValue \}/.test(code),
    '🔴 `value` 必须**始终**出现：省掉这个键 = 下发 `value: null` = 清空用户刚打的字')
  c.ok(/flushSync\(\)/.test(code),
    '🔴 onInput 里必须 `flushSync()`：否则 Taro 的 `restoreStateIfNeeded` 会拿上一拍的值把文本改回去（英文逐字必现）')
  c.ok(/if \(typeof next !== "string"\) return/.test(code),
    '🔴 `detail` 里没有 value 的 input 是回声，必须丢掉（上抛就是 `setContent("")`）')
  c.ok(/\.\.\.\(blurEdge \? \{ focus: false \} : \(focusProp \? \{ focus: true \} : undefined\)\)/.test(code),
    '🔴 `focus` 默认只下发 `true`；`false` 仅 D-339 的 `blurEdge` 受控边沿允许')
})

/* ==================== D 组：接线（页面 / hook / 滚动容器）==================== */

m.test('D1 三处长文本框仍把 revealBox 交给 Textarea，且只传三件套', (c) => {
  const detail = stripComments(read(DETAIL))
  const memory = stripComments(read(MEMORY))

  const all = detail + memory
  c.eq((all.match(/revealBox=\{\{ selector:/g) || []).length, 5,
    '必须仍有 5 处接线（详情页两套分支各 2 处 + 记忆页 1 处）')
  c.eq((all.match(/visibleHeight/g) || []).length, 0,
    '🔴 D-226：⛔ 页面不许再传 `visibleHeight`（那是「按可见区反推框高」的入口，真机把框压成一行）')
  c.ok(!/textVisibleH|memoryVisibleH|SYMBOL_BAR_RESERVE/.test(detail + memory),
    '⛔ 「可见区 − 符号栏」这类预算不许回来：框高只由内容决定')
  c.ok(/reportKeyboardHeight: kb\.reportKeyboardHeight/.test(detail), '题干/答案框必须回写键盘高（D-221）')
  c.ok(/reportKeyboardHeight: kb\.reportKeyboardHeight/.test(memory), '记忆框必须与详情页同款接线')
  c.ok(!/kb\.reveal\('#question-box'\)/.test(all), '⛔ 页面不许自己再调 `kb.reveal`（组件已经调了一次，再调会滚两下）')
  c.ok(memory.includes('<KeyboardScrollView kb={kb} className={`h-full bg-background ${fontClass}`}>'),
    '🔴 D-228：记忆页根滚动容器必须与详情页一致使用 h-full；竖向 scroll-view 需要确定高度，' +
    '页面根节点用 flex-1 会让滑动手势落回原生 textarea，iOS 随 blur 收键盘')
  c.ok(!/<KeyboardScrollView[^>]*(?:flex-1|enhanced)/.test(memory),
    '⛔ 记忆页不得恢复 flex-1 或重复传 enhanced；增强滚动只由 KeyboardScrollView 统一拥有')
})

m.test('D2 hook：⛔ 不许再有「可见区反推框高」的出口', (c) => {
  const kb = stripComments(read(KB))
  c.ok(!/visibleHeight/.test(kb), '🔴 D-226：`visibleHeight` 已整段删除，⛔ 不许请回来')
  c.ok(!/baseWinH/.test(kb), '⛔ `baseWinH`（只为算 visibleHeight 而存在的可渲染副本）必须一起走')
  c.ok(/opts\?\.keyboardHeight/.test(kb), '仍要用 `bindfocus` 带回来的键盘高（D-220 的唯一同步来源）')
  c.ok(/const wholeBoxFits = h > 0 && h <= visibleBottom/.test(kb),
    '短框「整块顶到键盘上方」的判据仍在（D-219）')
  c.ok(!/KB_FALLBACK_RATIO|PLATFORM|platform\s*===/.test(kb),
    '🔴 D-227：⛔ 键盘高只认 bindfocus / onKeyboardHeightChange 两个真实来源，' +
    '不许再按 iOS 屏高比例估值（真值到达后二次改留白会让滚动跳一下）')
  c.ok(/const kb = winShrunk \? 0 : kbEvent/.test(kb),
    '窗口已被键盘压缩时不得重复减键盘高；否则只使用真实事件高度')
})

m.test('D3 滚动容器：留白必须写在内容容器，⛔ 不许写到 ScrollView 上', (c) => {
  const ksv = stripComments(read(KSV))
  c.ok(/paddingBottom: kb\.bottomPadding/.test(ksv), '底部留白必须由 `kb.bottomPadding` 写进内容容器')
  const beforeContent = ksv.slice(0, ksv.indexOf('<View className={contentClassName}'))
  c.ok(!/<ScrollView[\s\S]{0,600}paddingBottom/.test(beforeContent),
    '🔴 `scroll-view` 的 padding 不产生可滚内容高 ⇒ 留白写在它上面等于键盘避让整体失效')
  c.ok(/<ScrollView[\s\S]*?\senhanced[\s\S]*?\sscrollAnchoring/.test(ksv),
    '🔴 D-227：共用滚动容器必须开启增强滚动与官方 scroll-anchoring，' +
    '内容高度变化时不得抢走用户当前滚动位置')
})

m.test('D4 符号输入：D-351 共用 useSymbolDock 交替停靠，面板内连插零键盘动作', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, INSERT)), '旧符号插入兼容模块保留（answer-editor 等旧调用方仍在用）')
  const insert = stripComments(read(INSERT))
  c.ok(!/hideKeyboard/.test(insert), '插符号连点场景 ⛔ 不得调 hideKeyboard')
  const dockLib = 'src/lib/use-symbol-dock.ts'
  c.ok(fs.existsSync(path.join(ROOT, dockLib)), 'D-351 共用停靠模块 use-symbol-dock.ts 必须存在（详情页与记忆页同一份）')
  const dockSrc = stripComments(read(dockLib))
  const insBody = dockSrc.slice(dockSrc.indexOf('const insertSymbol = useCallback'), dockSrc.indexOf('const nudgeInPanel'))
  c.ok(!/hideKeyboard|focusAt|insertAt|setTimeout/.test(insBody), 'D-351 面板态 insertSymbol 不得收键盘、重聚焦或设回焦定时器')
  for (const f of [DETAIL, MEMORY]) {
    c.ok(stripComments(read(f)).includes('useSymbolDock'), `${f} 必须接入共用 useSymbolDock`)
  }
  c.ok(fs.existsSync(path.join(ROOT, DOCK)) === false, '⛔ D-223 旧双入口 math-symbol-dock.tsx 必须保持删除（现行 SymbolDockLayer 为 D-351 思傅拍板方案）')
  c.ok(/CARET_RELEASE_MS/.test(read(CARET)), '`cursor` 必须「用过即撤」（否则下一次点击被旧值顶掉）')
})

m.test('D5 滚动只能有一个所有者：revealBox 与微信原生推页互斥', (c) => {
  const ta = stripComments(read(TA))
  c.ok(/const adjustPositionProp =\s*typeof adjustPosition === "boolean" \? adjustPosition : revealBox \? false : undefined/.test(ta),
    '🔴 D-227：接 revealBox 时必须默认 adjustPosition=false；未接时保持微信默认；显式传参优先')
  c.ok(/\{\.\.\.\(typeof adjustPositionProp === "boolean" \? \{ adjustPosition: adjustPositionProp \} : undefined\)\}/.test(ta),
    '原生 textarea 必须实际收到这个统一计算出的 adjustPosition，⛔ 不许只算不下发')
  c.ok(!/IS_IOS|PLATFORM|platform\s*===/.test(ta),
    '单推手按「是否有 revealBox」判定，⛔ 不许按平台判定')
})

/* ==================== E 组：文档 ==================== */

m.test('E1 文档：D-226 在场并保留用户原话；历史条目⛔ 不许删', (c) => {
  const log = read(DECISION)
  c.ok(/## D-226/.test(log), '🔴 决策日志必须有 D-226')
  c.ok(/直接统一用安卓系统下/.test(log),
    '🔴 必须保留思傅原话「直接统一用安卓系统下当前比较成熟的文本框输入、编辑功能」—— 这是本轮取舍的唯一依据')
  c.ok(/不停反复修改|修复不成功/.test(log), '🔴 必须保留「针对 iOS 不停反复修改但也修复不成功」这句')
  c.ok(/压成一行/.test(log), '🔴 必须记下真机现象「文本框被压成一行」')
  for (const d of ['D-211', 'D-218', 'D-220', 'D-222', 'D-224', 'D-225']) {
    c.ok(log.includes(`## ${d}`) || log.includes(`### ${d}`), `⛔ ${d} 的历史条目不许删（那是每一轮真机结论的证据）`)
  }
})

m.test('E2 滚动公式一行未改（M158 真值表仍然锁死）', (c) => {
  const src = read(SCROLL)
  c.ok(/export function computeRevealScroll/.test(src), '纯函数必须在场')
  c.ok(/h > visibleBottom/.test(src), '「长框一 px 不滚」的分支必须在场')
  c.ok(!/visibleHeight/.test(stripComments(src)), '⛔ 纯函数不许引入「调用方可见区」这种新入参')
})

export default m
