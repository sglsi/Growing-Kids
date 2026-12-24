// 模块 229：D-318 输入框占位改为自绘层 —— 消除 Android 原生 placeholder 重影（P-157）
//
// ── 触发（思傅 2026-12-24 13:14，附华为 ALT-AL10 真机截图）────────────────────
//   题号提取框输入文字已能显示在框内，但聚焦后输入框**下方**仍残留一份相同的占位提示
//   「输入题号：如 3,5,8-12 或分节 一6,二5」，输入文字后也不消失；框内还有另一份正常占位。
//
// ── 归因 ────────────────────────────────────────────────────────────────────
//   D-317 已让 Android 原生 input 主文字层随根 ScrollView 落到框内；但原生 placeholder 是独立
//   系统图层，聚焦触发 kb.reveal 写 scrollTop 时旧坐标处的占位残影不被清除 ⇒ 同一占位两份。
//   always-embed 仅 iOS ⇒ Android 无法强制原生层刷新 ⇒ 不再把 placeholder 交给原生 Input，
//   改在 WebView 层自绘占位层（随布局滚动、!value 时显示、输入后随 value 消失）。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 FramedInput 不向原生 Input 传 placeholder/placeholderClass + 自绘占位层几何与样式
//   A2 调用点占位文案 / placeholderClass 保留（识别页两处、filter-header、重命名弹窗）
//   A3 D-317（根 ScrollView calc(100% - 1px) / 两处 alwaysEmbed）与 D-316/D-315 不回退
//   B1 旧门禁同步：M227 / M228 按 D-318 口径（GK-SRS-03 v3.14）
//   C1 文档闭环：P-157 六栏 / 台账 D-318 / 报告 / 规则 04 / MEMORY / 日志 / GK-SRS-03 v3.14 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M229', 'D-318 输入框占位改为自绘层（消除 Android 原生 placeholder 重影，P-157）')

const ROOT = path.resolve(process.cwd(), '..')
const FRAMED = 'src/components/ui/framed-input.tsx'
const UI_INPUT = 'src/components/ui/input.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const FILTER = 'src/components/filter-header.tsx'
const RENAME = 'src/components/rename-dialog.tsx'
const BATCH_RENAME = 'src/components/batch-rename-dialog.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-157-输入框占位改为自绘层消除Android原生占位重影-D318.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-318-输入框占位重影修复自绘占位层-20261224.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-24.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

m.test('A1 FramedInput：不再向原生 Input 传 placeholder + 自绘占位层几何与样式', (c) => {
  const s = read(FRAMED)
  c.ok(/import \{ Text, View \} from '@tarojs\/components'/.test(s) || /import \{[^}]*\bText\b[^}]*\} from '@tarojs\/components'/.test(s),
    '须从 @tarojs/components 引入 Text 用于自绘占位')
  const inputBlock = s.slice(s.indexOf('<Input'), s.indexOf('/>', s.indexOf('<Input')))
  c.ok(!/placeholder=\{placeholder\}/.test(inputBlock) && !/placeholderClass=\{placeholderClass\}/.test(inputBlock),
    'D-318：不得把 placeholder / placeholderClass 交给原生 Input（Android 滚动后系统占位层残影）')
  c.ok(!/\bplaceholder=/.test(inputBlock) && !/\bplaceholderClass=/.test(inputBlock),
    'D-318：原生 Input 上不得有任何 placeholder 透传')
  c.ok(s.includes("style={{ position: 'relative', ...style }}"), '外层容器须 position: relative（定位自绘占位层）')
  c.ok(s.includes('{!value && placeholder ? ('), '自绘占位层只在 !value && placeholder 时渲染（输入后立即消失）')
  c.ok(/className="absolute pointer-events-none flex flex-row items-center"/.test(s), '占位层须绝对定位且不拦截触摸')
  c.ok(s.includes('left: paddingX + 1') && s.includes('right: paddingX + 1'),
    '占位层左右须与内层内容对齐（外壳内边距 + 1px 边框）')
  c.ok(s.includes('top: 1') && s.includes('height: innerHeight') && s.includes("overflow: 'hidden'"),
    '占位层须 top: 1 / height: innerHeight / 裁剪')
  c.ok(s.includes("placeholderClass || 'text-muted-foreground'"), '占位颜色类保留默认 text-muted-foreground 并允许调用方覆盖')
  c.ok(s.includes('fontSize') && s.includes('lineHeight: `${innerHeight}px`'), '占位字号/行高须与内层输入一致')
  c.ok(s.includes("whiteSpace: 'nowrap'") && s.includes("textOverflow: 'ellipsis'"), '占位须单行省略（长文案不换行）')
  c.ok(/D-318/.test(s) && /⛔ 再把 placeholder 传回原生 Input/.test(s), '头注释须记 D-318 定论与禁令')
  // 仍保留 D-317 / D-316 契约
  c.ok(/alwaysEmbed\?: boolean/.test(s) && s.includes('alwaysEmbed ? { alwaysEmbed: true } : {}'), 'D-317：alwaysEmbed 可选项保留')
  c.ok(s.includes('const innerHeight = Math.max(1, height - 2)') && s.includes('height: innerHeight') && s.includes('lineHeight: `${innerHeight}px`'),
    'D-316：内层显式几何保留')
})

m.test('A2 调用点占位文案 / placeholderClass 保留（识别页两处、filter-header、重命名弹窗）', (c) => {
  const r = read(RECOG)
  c.ok(r.includes('placeholder="输入题号：如 3,5,8-12 或分节 一6,二5"'), '题号提取框占位文案保留')
  c.ok(r.includes('placeholder="如 3,5,8-12"'), '序号快选框占位文案保留')
  c.ok((r.match(/placeholderClass="text-muted-foreground"/g) || []).length >= 2, '识别页两处 placeholderClass 保留')
  const f = read(FILTER)
  c.ok(f.includes('placeholder={placeholder}') && f.includes('placeholderClass="text-muted-foreground"'),
    'filter-header 仍向 FramedInput 传 placeholder / placeholderClass')
  c.ok(read(RENAME).includes('placeholder="输入新名称"'), '重命名弹窗占位保留')
  c.ok(/placeholder=/.test(read(BATCH_RENAME)), '批量重命名弹窗占位保留')
  const u = read(UI_INPUT)
  c.ok(u.includes('placeholderClass="text-muted-foreground"') && u.includes('{...props}'),
    'ui/input 不改：其他直接调用方仍走原生 placeholder 默认行为')
})

m.test('A3 D-317（根 ScrollView / alwaysEmbed）与 D-316/D-315 不回退', (c) => {
  const r = read(RECOG)
  const i = r.indexOf('id="recognize-scroll"')
  c.ok(i > 0, '须有根 ScrollView id="recognize-scroll"')
  const openStart = r.lastIndexOf('<ScrollView', i)
  const tag = r.slice(openStart, r.indexOf('>', r.indexOf('onTouchEnd={edgeSwipe.onTouchEnd}', i)) + 1)
  c.ok(/style=\{\{ height: 'calc\(100% - 1px\)' \}\}/.test(tag), 'D-317：根 ScrollView height calc(100% - 1px) 保留')
  c.ok(!/\bh-full\b/.test(tag), 'D-317：根 ScrollView 不得回到 h-full')
  c.ok((r.match(/<FramedInput\b/g) || []).length === 2, '两处 FramedInput 保留')
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"[\s\S]{0,300}\balwaysEmbed\b/.test(r), '题号输入 alwaysEmbed 保留')
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-quick-input"[\s\S]{0,300}\balwaysEmbed\b/.test(r), '序号快选 alwaysEmbed 保留')
  c.ok(r.includes('const splitQuestionsRef = useRef<SplitQuestion[]>([])')
    && r.includes("revealRecognitionResult('#split-region-board')")
    && !r.includes('const handleSeqApply'), 'D-315 定位即标注 / 看板锚点不回退')
})

m.test('B1 旧门禁同步：M227 / M228 已按 D-318 口径修订（GK-SRS-03 v3.14）', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  for (const f of ['227-d316-rename-and-seq-input-explicit-geometry.mjs', '228-d317-android-input-scrollview-height-and-always-embed.mjs']) {
    c.ok(mod(f).includes('D-318'), `门禁 ${f} 须同步 D-318 口径`)
    c.ok(mod(f).includes('/版本：v3\\.14/'), `门禁 ${f} 的 GK-SRS-03 版本断言须改为 v3.14`)
  }
})

m.test('C1 文档闭环：P-157 六栏 / 台账 D-318 / 报告 / 规则 04 / MEMORY / 日志 / SRS-03 v3.14 / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/提案号：\s*P-157/.test(p) && /状态：\s*已实施/.test(p) && /关联决策：\s*D-318/.test(p), 'P-157 须标已实施并关联 D-318')
  c.ok(/关联缺口：/.test(p), 'P-157 须写关联缺口')
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-157 缺少六栏「${h}」`)
  }
  c.ok(/T（共享输入适配层）[\s\S]*D（调用方）[\s\S]*X（门禁与文档）/.test(p), 'P-157 ④ 须写 T / D / X 算子')
  c.ok(p.includes('M229') && p.includes('自绘占位') && p.includes('placeholderClass') && p.includes('innerHeight'),
    'P-157 须引用 M229 / 自绘占位 / placeholderClass / innerHeight')

  const dec = read(DECISION)
  c.ok(dec.includes('## D-318') && dec.includes('P-157'), 'decision-log 须记 D-318（关联 P-157）')
  c.ok(dec.includes('自绘占位') && dec.includes('原生 placeholder'), 'D-318 台账须写明自绘占位与不交原生 placeholder')

  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/未真机/.test(rep) && /自绘占位/.test(rep) && /ALT-AL10/.test(rep) && /placeholder/.test(rep) && /innerHeight/.test(rep),
    '报告须写明自绘占位 / placeholder / innerHeight / ALT-AL10 / 未真机边界')

  const r4 = read(RULE04)
  c.ok(r4.includes('D-318') && r4.includes('自绘占位') && r4.includes('placeholder'), '规则 04 须记 D-318')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-318') && mem.includes('自绘占位') && mem.includes('placeholder'), 'MEMORY 须记 D-318')
  const log = read(LOG)
  c.ok(log.includes('D-318') && log.includes('自绘占位') && log.includes('placeholder'), '当日日志须记 D-318')

  const srs = read(SRS03)
  c.ok(/版本：v3\.14/.test(srs) && srs.includes('D-318'), 'GK-SRS-03 须为 v3.14 并含 D-318')
  c.ok(/\|\s*v3\.14\s*\|\s*2026-12-24\s*\|/.test(srs), 'GK-SRS-03 版本历史须有 v3.14 行（2026-12-24）')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 html', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('D-318'), `${label} 须写 D-318`)
    c.ok(!s.includes('题答分传'), `${label} 不得残留「题答分传」`)
  }
})

export default m
