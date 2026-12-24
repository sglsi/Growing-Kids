// 模块 228：D-317 题号提取输入框 Android 错位根因 —— 根 ScrollView 整屏高度 + alwaysEmbed 仅 iOS（P-156）
//
// ── 触发（思傅 2026-12-24 12:2x，第 5 次反馈）────────────────────────────────
//   「题号提取框占位提示与输入文字都落在框内未修复好」（上传开发版 2026.12.24.2 后复测仍坏）。
//
// ── 归因（更正 D-315 / D-316 的方向）─────────────────────────────────────────
//   ① 微信官方 input 文档原文：always-embed「强制 input 处于同层状态…（仅在 iOS 下生效）2.10.4 及以上」。
//      思傅真机＝华为 ALT-AL10 / HarmonyOS 系统版本 31（Android 12 架构）/ 微信 8.0.81 / 基础库 3.18.3（1094）—— Android。
//      ⇒ D-315「加回 alwaysEmbed」对 Android 无效；D-316「删掉 alwaysEmbed」自然也不会修好。
//   ② Android 原生 input 在**占满整屏高度的 ScrollView** 里内部滚动（含 kb.reveal 受控写 scrollTop）时，
//      原生输入的文字/占位图层坐标错位、飘出框外甚至压到上方来源页图片上（社区长期 Bug，官方多年未修）。
//      社区稳定变通：根滚动容器高度比视口少 1px（height: calc(100% - 1px)），⛔ 100% / 100vh / h-full。
//   ③ 框内垂直居中仍由 D-316 的内层显式几何（height = lineHeight = 外壳高 − 2）负责，不能回退。
//   ④ iOS 端另用 alwaysEmbed 强制同层（仅 iOS 生效，Android 忽略，无副作用）。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 FramedInput：alwaysEmbed 可选项（仅 true 展开）+ 保留 D-316 内层显式几何 / 壳 flex 居中
//   A2 识别页根 ScrollView：height: calc(100% - 1px) 且不再 h-full / 100vh / h-screen
//   A3 识别页两处 FramedInput 均下发 alwaysEmbed + 受控 / 键盘避让纪律保留
//   B1 旧门禁同步：M53 / M60 / M128 / M216 / M218 / M226 / M227 按 D-317 口径
//   C1 文档闭环：P-156 六栏 / 台账 D-317 / 报告 / 规则 04 / MEMORY / 日志 / GK-SRS-03 v3.13 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M228', 'D-317 题号输入框 Android 错位根因：根 ScrollView calc(100% - 1px) + alwaysEmbed（仅 iOS，P-156）')

const ROOT = path.resolve(process.cwd(), '..')
const RECOG = 'src/pages/recognize/index.tsx'
const FRAMED = 'src/components/ui/framed-input.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-156-题号输入框根ScrollView整屏高度与alwaysEmbed分工-D317.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-317-题号输入框安卓错位根因ScrollView高度-20261224.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

m.test('A1 FramedInput：alwaysEmbed 可选项（仅 true 展开，仅 iOS 生效）+ 保留内层显式几何与壳居中', (c) => {
  const s = read(FRAMED)
  c.ok(/alwaysEmbed\?: boolean/.test(s), '须提供 alwaysEmbed?: boolean 可选项')
  c.ok(s.includes('...(alwaysEmbed ? { alwaysEmbed: true } : {})'), 'alwaysEmbed 只在 true 时展开（不传不占位）')
  const mProp = s.match(/\/\*\*([\s\S]{0,200})?\*\/\s*\n\s*alwaysEmbed\?: boolean/)
  c.ok(!!mProp && /iOS/.test(mProp[0]) && /Android/.test(mProp[0]), 'prop 注释须写明：仅 iOS 生效、Android 无效/另由根 ScrollView 规避')
  c.ok(/import \{ Input \} from '\.\/input'/.test(s) && /<Input\b/.test(s) && !/<TaroInput/.test(s), '仍复用成熟 ui/input 的 Input')
  c.ok(s.includes('const innerHeight = Math.max(1, height - 2)')
    && s.includes('height: innerHeight') && s.includes('minHeight: innerHeight') && s.includes('lineHeight: `${innerHeight}px`'),
  'D-316 内层显式 height / minHeight / lineHeight 不得回退')
  c.ok(s.includes("display: 'flex'") && s.includes("flexDirection: 'row'") && s.includes("alignItems: 'center'"),
    '壳保持 flex 行向居中')
  c.ok(s.includes("display: 'block'") && s.includes("width: '100%'") && s.includes("flex: '1 1 0%'") && s.includes('minWidth: 0'),
    '内层显式 block / width / flex / minWidth 不得回退')
  c.ok(s.includes("padding: 0") && s.includes("margin: 0") && s.includes("boxSizing: 'border-box'"), '内层 padding/margin 归零 + border-box')
  c.ok(s.includes('focus ? { focus: true } : {}'), 'focus 仍只在 true 时下发')
  c.ok(/D-317/.test(s) && /calc\(100% - 1px\)/.test(s), '注释须记 D-317 定论（Android 根因＝根 ScrollView 整屏高度）')
})

m.test('A2 识别页根 ScrollView：height calc(100% - 1px)，不得 h-full / 100vh', (c) => {
  const s = read(RECOG)
  const i = s.indexOf('id="recognize-scroll"')
  c.ok(i > 0, '须有根 ScrollView id="recognize-scroll"')
  const openStart = s.lastIndexOf('<ScrollView', i)
  const openEnd = s.indexOf('>', s.indexOf('onTouchEnd={edgeSwipe.onTouchEnd}', i))
  const tag = s.slice(openStart, openEnd + 1)
  c.ok(/style=\{\{ height: 'calc\(100% - 1px\)' \}\}/.test(tag), '根 ScrollView 须 style={{ height: \'calc(100% - 1px)\' }}')
  const cls = (tag.match(/className=\{`([^`]*)`\}/) || [])[1] || ''
  c.ok(!!cls && !/\bh-full\b/.test(cls) && !/\bh-screen\b/.test(cls), '根 ScrollView className 不得再含 h-full / h-screen')
  c.ok(!/height:\s*['"]100(?:%|vh)['"]/.test(tag) && !/height:\s*['"]100vh['"]/.test(tag), '根 ScrollView 高度不得为 100% / 100vh')
  c.ok(!/<ScrollView[\s\S]{0,400}className=\{`h-full/.test(s), '不得存在其他整屏高度根滚动容器')
  const note = s.slice(Math.max(0, openStart - 700), openStart)
  c.ok(/D-317/.test(note) && /calc\(100% - 1px\)/.test(note) && /改回 h-full/.test(note),
    '根 ScrollView 上方注释须记 D-317（含 ⛔ 改回 h-full / 100vh）')
  // 其他滚动锚点/行为保留
  c.ok(s.includes('scrollTop={kb.scrollTop}') && s.includes('onScroll={kb.onScroll}'), '键盘避让 scrollTop / onScroll 保留')
  c.ok(s.includes('onTouchStart={edgeSwipe.onTouchStart}') && s.includes('onTouchEnd={edgeSwipe.onTouchEnd}'), '贴边滑动手势保留')
})

m.test('A3 识别页两处 FramedInput 均下发 alwaysEmbed（仅 iOS 生效）+ 受控 / 避让纪律保留', (c) => {
  const s = read(RECOG)
  c.ok((s.match(/<FramedInput\b/g) || []).length === 2, '题号提取与序号快选两处统一 FramedInput')
  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  c.ok(cardStart > 0 && cardEnd > cardStart, '须能找到题号提取卡片段')
  const card = s.slice(cardStart, cardEnd)
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"[\s\S]{0,300}\balwaysEmbed\b/.test(card),
    '题号输入须下发 alwaysEmbed')
  c.ok(/\.\.\.\(seqTopFocus \? \{ focus: true \} : \{\}\)/.test(card), '条件 focus 保留')
  c.ok(/adjustPosition=\{false\}/.test(card) && /cursorSpacing=\{24\}/.test(card), 'adjustPosition={false} / cursorSpacing={24} 保留')
  c.ok(/value=\{seqInput\}/.test(card) && /onInput=\{handleSeqInput\}/.test(card), '受控 value / onInput 保留')
  c.ok(/flushSync\(\(\) => setSeqInput\(next\)\)/.test(s), 'flushSync 保留')
  c.ok(/onFocus=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card), '聚焦 kb.reveal 保留')
  c.ok(/onBlur=\{\(\) => setSeqTopFocus\(false\)\}/.test(card), '失焦复位保留')
  c.ok(/onConfirm=\{\(\) => void handleLocateBySeq\(\)\}/.test(card), '回车定位保留')
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-quick-input"[\s\S]{0,400}\balwaysEmbed\b/.test(s),
    '序号快选同样下发 alwaysEmbed')
  c.ok(/id="seq-quick-input"[\s\S]{0,600}height=\{36\}/.test(s), '序号快选高度 36 保留')
  // D-316 显式几何注释与 D-317 注释同步
  c.ok(/D-317/.test(card) && /alwaysEmbed 仅 iOS 生效/.test(card), '卡片注释须写明 alwaysEmbed 仅 iOS 生效、Android 真因由根 ScrollView 规避')
  // D-315 定位即标注不回退
  c.ok(s.includes('const splitQuestionsRef = useRef<SplitQuestion[]>([])')
    && s.includes('revealRecognitionResult(\'#split-region-board\')')
    && !s.includes('const handleSeqApply'), 'D-315 定位即标注 / 看板锚点不得回退')
})

m.test('B1 旧门禁同步：M53 / M60 / M128 / M216 / M218 / M226 / M227 已按 D-317 口径修订', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  for (const f of [
    '53-recognize-seq-crop.mjs',
    '60-seq-input-sheet-and-library-source.mjs',
    '128-p067-word-source-and-caret.mjs',
    '216-d305-box-gesture-shared-and-source-entries.mjs',
    '218-d307-split-source-unify-and-framed-input.mjs',
    '226-d315-seq-input-reuse-and-locate-marks-board.mjs',
    '227-d316-rename-and-seq-input-explicit-geometry.mjs',
  ]) {
    c.ok(mod(f).includes('D-317'), `门禁 ${f} 须同步 D-317 口径`)
  }
  for (const f of [
    '53-recognize-seq-crop.mjs',
    '60-seq-input-sheet-and-library-source.mjs',
    '128-p067-word-source-and-caret.mjs',
    '216-d305-box-gesture-shared-and-source-entries.mjs',
    '218-d307-split-source-unify-and-framed-input.mjs',
    '226-d315-seq-input-reuse-and-locate-marks-board.mjs',
    '227-d316-rename-and-seq-input-explicit-geometry.mjs',
  ]) {
    c.ok(/alwaysEmbed\?: boolean|alwaysEmbed\\b|alwaysEmbed\b/.test(mod(f)) && mod(f).includes('alwaysEmbed'),
      `门禁 ${f} 须重新锁 alwaysEmbed 下发`)
  }
  c.ok(mod('226-d315-seq-input-reuse-and-locate-marks-board.mjs').includes('alwaysEmbed ? { alwaysEmbed: true } : {}'),
    'M226 A2 须锁 alwaysEmbed 条件展开')
  c.ok(mod('227-d316-rename-and-seq-input-explicit-geometry.mjs').includes('/版本：v3\\.14/'),
    'M227 C1 须同步改断 GK-SRS-03 v3.14（D-318）')
})

m.test('C1 文档闭环：P-156 六栏 / 台账 D-317 / 报告 / 规则 04 / MEMORY / 日志 / SRS-03 v3.14（D-318） / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/提案号：\s*P-156/.test(p) && /状态：\s*已实施/.test(p) && /关联决策：\s*D-317/.test(p), 'P-156 须标已实施并关联 D-317')
  c.ok(/关联缺口：/.test(p), 'P-156 须写关联缺口')
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-156 缺少六栏「${h}」`)
  }
  c.ok(/T（共享输入与页面容器）[\s\S]*D（调用方）[\s\S]*X（门禁与文档）/.test(p), 'P-156 ④ 须写 T / D / X 算子')
  c.ok(p.includes('M228') && p.includes('calc(100% - 1px)') && p.includes('alwaysEmbed') && p.includes('仅 iOS'),
    'P-156 须引用 M228 / calc(100% - 1px) / alwaysEmbed 仅 iOS')

  const dec = read(DECISION)
  c.ok(dec.includes('## D-317') && dec.includes('P-156'), 'decision-log 须记 D-317（关联 P-156）')
  c.ok(dec.includes('calc(100% - 1px)') && dec.includes('仅在 iOS'), 'D-317 台账须写明 calc(100% - 1px) 与 always-embed 仅 iOS')

  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/未真机/.test(rep) && /calc\(100% - 1px\)/.test(rep) && /alwaysEmbed/.test(rep) && /仅.*iOS/.test(rep) && /ALT-AL10/.test(rep),
    '报告须写明 calc(100% - 1px) / alwaysEmbed 仅 iOS / 真机型号 ALT-AL10 / 未真机边界')

  const r4 = read(RULE04)
  c.ok(r4.includes('D-317') && r4.includes('calc(100% - 1px)') && r4.includes('alwaysEmbed'), '规则 04 须记 D-317')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-317') && mem.includes('calc(100% - 1px)') && mem.includes('alwaysEmbed'), 'MEMORY 须记 D-317')
  const log = read(LOG)
  c.ok(log.includes('D-317') && log.includes('calc(100% - 1px)') && log.includes('alwaysEmbed'), '当日日志须记 D-317')

  const srs = read(SRS03)
  c.ok(/版本：v3\.14/.test(srs) && srs.includes('D-317'), 'GK-SRS-03 须为 v3.14 并含 D-317')
  c.ok(/\|\s*v3\.13\s*\|\s*2026-12-24\s*\|/.test(srs), 'GK-SRS-03 版本历史须有 v3.13 行（2026-12-24）')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 html', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('D-317'), `${label} 须写 D-317`)
    c.ok(!s.includes('题答分传'), `${label} 不得残留「题答分传」`)
  }
})

export default m
