// 模块 160：D-210「iOS 点文本框任意位置，光标都跑到顶部 / 插符号后偶尔跳到结尾」（2026-12-03 夜）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 思傅报两件事，同一个病根的两张面孔：
//   ① iOS 上点文本框里任意位置，光标都落在**文本框顶部**，不是点击位置；
//      键盘还会盖住框的下半截，导致「点不到下面」；
//   ② 点数学符号插入后**偶尔**光标跳到结尾（这条以前在安卓出现过，几轮才治好）。
//
// ── 病根：聚焦之后我们还在往**原生 textarea** 上写属性 ────────────────────
// D-207 的「编辑期高度地板」把 `minHeight` 同时写给了壳和内层原生 textarea。
// 而 `handleFocus` **必然** `setLockMin(seenHRef.current)` ⇒ 组件重渲染 ⇒
// `innerStyle` 变化 ⇒ setData 到原生节点。iOS 的 textarea 是原生 UITextView，
// 重新布局时选区会被平台重置：落在**开头**（①，iOS 18 的现症）或**末尾**（②）。
// 安卓侧被 Taro 的受控值补丁与时序盖住，所以只在 iOS 稳定复现 —— 这就是「安卓好了、
// iOS 又犯」的来源。
//
// ── 改法：地板搬家，到一个「坐标系天然一致、又不是原生节点」的层 ───────────
//   原生 textarea  ← 不能碰（这是 D-210 的铁律）
//   外壳 View      ← 带 padding + border，内容高度比它矮 20px ⇒ 删一行仍缩 20px
//   **包裹层 View** ← 无 padding、无 border，高度＝内容高度 ⇒ 一个偏移量都不用算
// 所以 `ui/textarea` 里多了一层 `boxStyle` 包裹层，地板 `min-height` 只压它。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 现场编译 `src/lib/textarea-floor.ts`，B 组跑真函数真值表
//   B `applyHeightFloor`：无地板原样返回 / 只抬不降 / 支持 '160px' / 非法值不动 /
//     ⛔ 永不产生 height（D-209）
//   C 源码契约：innerStyle 依赖里不许有 lockMin、地板必须落在包裹层、cursorSpacing 必须含底部安全区
//   D 文档：D-210 与 P-086 在场
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块**不验证 iOS 真机**（开发者工具没有 iOS 键盘、也不弹软键盘）。
//    C 组锁的是「不再往原生节点写字」这个可验证的事实；「光标是否落在点击处」
//    只能在真机上验收（清单见 P-086 §六）。⛔ 不得据本模块宣称 iOS 光标问题已彻底解决。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M160', 'D-210 iOS：地板只压包裹层，原生 textarea 在聚焦期不许被写')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-160')
const FLOOR = 'src/lib/textarea-floor.ts'
const TA = 'src/components/ui/Textarea.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-086-iOS文本框光标落在点击处.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

let F = null

m.test('A 现场编译 textarea-floor.ts（B 组真跑）', async (c) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, FLOOR),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2020',
      '--skipLibCheck',
      '--lib', 'es2020',
    ],
    { stdio: 'pipe' },
  )
  const out = [path.join(TMP, 'textarea-floor.js'), path.join(TMP, 'lib', 'textarea-floor.js')].find((p) => fs.existsSync(p))
  c.ok(!!out, 'textarea-floor.js 编译产物应存在')
  F = await import('file://' + out)
  c.ok(typeof F.applyHeightFloor === 'function', '必须导出 applyHeightFloor（门禁跑的就是线上同一份）')
  c.eq(typeof F.pxOf, 'function', true, 'pxOf 必须导出（口径可测）')
})

/* ==================== B 组：地板真值表 ==================== */

m.test('B applyHeightFloor：只抬不降 / 无地板不动 / 永不产生 height', (c) => {
  const apply = F.applyHeightFloor

  // B1 没有地板 ⇒ 原样返回**同一个对象**（不制造无意义的 diff）
  {
    const style = { width: '100%' }
    c.eq(apply(style, null), style, '无地板必须原样返回同一个对象')
    c.eq(apply(undefined, null), undefined, '没有基础样式、没有地板 ⇒ 仍是 undefined')
  }

  // B2 有地板、基础样式没有 minHeight ⇒ 地板生效
  {
    const out = apply({ width: '100%' }, 471)
    c.eq(out.minHeight, 471, '地板必须落到 minHeight 上')
    c.eq(out.width, '100%', '原有样式不许丢')
  }

  // B3 基础 minHeight 更大 ⇒ 保留调用方的（只抬不降）
  {
    const out = apply({ minHeight: 800 }, 471)
    c.eq(out.minHeight, 800, '地板不许把调用方更高的 minHeight 压下来')
  }

  // B4 基础 minHeight 更小 ⇒ 用地板
  {
    const out = apply({ minHeight: 96 }, 471)
    c.eq(out.minHeight, 471, '地板必须抬到 471')
  }

  // B5 minHeight 允许写成 '160px'（老调用方两种都写过）
  {
    c.eq(apply({ minHeight: '160px' }, 120).minHeight, 160, "'160px' 要按 160 比较（不许把地板降下来）")
    c.eq(apply({ minHeight: '160px' }, 400).minHeight, 400, "'160px' 与地板一起取大")
  }

  // B6 非法/退化地板一律不动（宁可不锁，也不能把框撑成一片空白）
  for (const bad of [null, 0, -20, NaN, Infinity]) {
    const style = { minHeight: 96 }
    c.eq(apply(style, bad), style, `非法地板不得改样式：${String(bad)}`)
  }

  // B7 🔴 任何分支都不得产生 height（D-209：固定高度在小程序里没有正确解）
  {
    for (const lock of [null, 0, 200, 800]) {
      const out = apply({ width: '100%' }, lock)
      c.ok(!('height' in out), `⛔ 地板不许产生 height（lock=${String(lock)}）`)
    }
  }

  // B8 不许改写入参（调用方可能复用同一个 style 对象）
  {
    const style = { minHeight: 96 }
    apply(style, 400)
    c.eq(style.minHeight, 96, '入参对象必须保持原样')
  }
})

/* ==================== C 组：源码契约 ==================== */

m.test('C 接线：地板只压包裹层，原生节点在聚焦期不被写', (c) => {
  const ta = stripComments(read(TA))

  // C1 内层原生的样式依赖里**不许**有 lockMin —— 有它就是「聚焦即 setData 原生节点」
  c.ok(
    /const innerStyle = React\.useMemo<React\.CSSProperties>\(\(\) => \{[\s\S]*?\}, \[style, autoHeight, cappedH\]\)/.test(ta),
    '🔴 innerStyle 的依赖只能有 [style, autoHeight, cappedH]（cappedH 只在跨过内容上限时变一次，' +
      '不是聚焦那一拍；⛔ 含 lockMin 就会在聚焦时写原生节点）',
  )
  c.ok(
    !/\[style, autoHeight[^\]]*lockMin/.test(ta),
    '🔴 负向断言：lockMin 一旦进了 innerStyle 依赖，D-210 的「聚焦后一个字节都不许写给原生节点」就破了',
  )
  c.ok(!/\[style, autoHeight, lockMin\]/.test(ta), '⛔ innerStyle 依赖里不许再出现 lockMin')

  // C2 地板必须落在**包裹层**上，且包裹层是普通 View、没有 padding
  c.ok(/applyHeightFloor\(\{ width: "100%" \}, lockMin\)/.test(ta), '地板必须由 applyHeightFloor 并进包裹层样式')
  c.ok(/<View id=\{boxIdRef\.current\} style=\{boxStyle\}>/.test(ta), '包裹层必须带测量锚点 id 与 boxStyle')
  c.ok(
    /const boxStyle = React\.useMemo<React\.CSSProperties>\([\s\S]{0,320}\[lockMin, cappedH\],?\s*\)/.test(ta),
    'boxStyle 只依赖 [lockMin, cappedH]（D-220 加了「锁高」这一支；⛔ 不许掺 style / autoHeight）',
  )
  /* 🔴 D-220：锁高时包裹层与内层必须写**同一个数值**，否则会重演 D-209「半行浮在框外」 */
  c.ok(
    /if \(cappedH > 0\) return \{ width: "100%", height: cappedH \}/.test(ta),
    '🔴 锁高时包裹层必须写 height: cappedH（与 innerStyle 同值）；⛔ 不许只给其中一层',
  )
  c.ok(
    /if \(cappedH > 0\) return \{ width: "100%", alignSelf: "stretch", height: cappedH \}/.test(ta),
    '🔴 锁高时内层必须写同一个 cappedH，且⛔ 不许再叠 minHeight（CSS 里 min-height 压过 height，等于没锁）',
  )
  const boxStyleBody = (ta.match(/const boxStyle = React\.useMemo<React\.CSSProperties>\(([\s\S]{0,160})/) || [])[1] || ''
  c.ok(!/padding|border/.test(boxStyleBody), '⛔ 包裹层不许有 padding/border（有就不再等于内容高度，地板会算矮）')

  // C3 量高度量的是包裹层（不是原生节点：原生 rect 在部分机型是「原生层坐标」）
  c.ok(/\.select\(`#\$\{boxIdRef\.current\}`\)/.test(ta), '高度查询必须量包裹层的 id')

  // C4 地板语义不变（D-207）：只增不减 + 失焦解除 + 历史高度清零
  c.ok(
    /if \(focusRef\.current && !overCap\) setLockMin\(\(prev\) => \(prev == null \|\| h > prev \? h : prev\)\)/.test(ta),
    '聚焦期地板只能升不能降（且 D-220：被限高时⛔ 不许再动地板 —— min-height 会压过 height）',
  )
  c.ok(/setLockMin\(null\)/.test(ta), '失焦必须解除地板')
  c.ok(/seenHRef\.current = 0/.test(ta), '失焦必须清零历史高度（否则把上一题的高度背过来）')

  // C5 内层仍然不许出现固定高度（D-209）
  c.ok(!/autoHeight\s*\?[^\n]*height:\s*css\.height/.test(ta), '⛔ autoHeight 分支不得下发 height')
})

/* ==================== C2 组：iOS 光标与键盘距离 ==================== */

m.test('C2 iOS：cursorSpacing 必须含底部安全区（安卓逐像素不变）', (c) => {
  const ta = stripComments(read(TA))
  // 文档口径：光标与键盘的最小距离；iOS 不算 home indicator 就会少留那 34px
  c.ok(/cursorSpacing = 24 \+ getSafeAreaInsets\(\)\.bottom/.test(ta), 'cursorSpacing 默认值必须是 24 + 底部安全区')
  const sa = read('src/lib/safe-area.ts')
  c.ok(/bottom: clamp\(h -/.test(sa), '安全区底部按「窗口高 − safeArea.bottom」算（安卓为 0）')
  c.ok(/return cache/.test(sa) && /cache = ZERO/.test(sa), '安全区必须缓存，且无信息时返回 0（安卓不受影响）')
})

/* ==================== D 组：文档 ==================== */

m.test('D 文档：决策日志 D-210 与提案 P-086', (c) => {
  const log = read(DECISION)
  c.ok(/## D-210/.test(log), '决策日志必须有 D-210')
  c.ok(/原生/.test(log) && /包裹层|wrapper/.test(log), 'D-210 必须写清「地板搬到包裹层、原生节点不许碰」')
  c.ok(/iOS/.test(log), 'D-210 必须写明这是 iOS 现象')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '必须留下提案 P-086')
})

export default m
