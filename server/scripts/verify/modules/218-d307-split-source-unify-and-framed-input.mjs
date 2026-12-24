// 模块 218：D-307 题答同传来源入口收口 + 通用带框输入框（P-146）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   ① 题答同传来源页有「看大图、添加图片、资料库」：看大图→图片优化；添加图片+资料库合并为添加图片（含两条路径）；
//   ② 题号提取还有「从 PDF 取页图 / 从资料库选择」，与来源页入口不一致、为什么再输入一次资料；
//   ③ 题号提取输入框打字文字不在框内，输入框应是通用功能、要求模块化。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 来源页收口：空态单卡「添加图片」；已有图「图片优化」+「添加图片」；ActionSheet 两条路径；
//      题号提取不再重复放来源输入按钮
//   A2 共享带框输入框：FramedInput 单一实现（外壳管几何/内层不写 height/lineHeight），
//      题号提取与序号快选统一使用；页面不再直接引入原生 Input；受控/焦点/键盘纪律保留
//   B1 旧门禁同步：M60 / M128 / M216 已按 D-307 修订
//   C1 文档闭环：P-146 六栏 + T/D/X + M218 / 台账 D-307 / 报告 / 规则 04 / MEMORY / 日志 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M218', 'D-307 题答同传来源入口收口与通用带框输入框（P-146）')

const ROOT = path.resolve(process.cwd(), '..')
const RECOG = 'src/pages/recognize/index.tsx'
const FRAMED = 'src/components/ui/framed-input.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-146-题答分传来源入口收口与通用带框输入框-D307.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-307-题答分传来源入口收口与通用带框输入框-20261223.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-23.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

m.test('A1 来源页收口：空态单入口「添加图片」+ 已有图「图片优化 / 添加图片」+ ActionSheet 两路径', (c) => {
  const s = read(RECOG)
  const emptyStart = s.indexOf('{!curPage ? (')
  const emptyEnd = s.indexOf(') : (', emptyStart)
  c.ok(emptyStart > 0 && emptyEnd > emptyStart, '须能找到来源页空态分支')
  const empty = s.slice(emptyStart, emptyEnd)
  c.ok((empty.match(/w-full h-36 rounded-xl/g) || []).length === 1, 'D-307：空态只保留一个「添加图片」卡片')
  c.ok(/onClick=\{\(\) => setAddSourceSheet\(true\)\}/.test(empty), '空态卡片点击打开统一菜单')
  c.ok(/添加图片/.test(empty) && !/从资料库选择文件/.test(empty), '空态入口文案统一为「添加图片」')
  c.ok(!/mt-2 rounded-lg border border-border px-3 py-1/.test(empty), '不得再嵌小按钮')

  const srcEnd = s.indexOf('D-303：按题号提取 ——', emptyStart)
  const src = s.slice(emptyStart, srcEnd)
  c.ok(/图片优化/.test(src) && !/>看大图</.test(src), 'D-307：看大图须改为图片优化')
  c.ok(/setPageEditImg\(\{ pageIdx: activePage, url: curPage\.url \}\)/.test(src), '图片优化须打开来源页编辑器')
  c.ok(!/Taro\.previewImage\(\{ urls: boardPages/.test(s), '来源页不再 previewImage 看大图')
  c.ok(!/>资料库</.test(src), '来源页不得再单列「资料库」按钮')
  c.ok(/onClick=\{\(\) => setAddSourceSheet\(true\)\}/.test(src), '添加图片按钮打开统一菜单')
  c.ok(/from '@\/components\/action-sheet'/.test(s) && /<ActionSheet/.test(s), '复用页内 ActionSheet')
  c.ok(/拍照 \/ 相册选择/.test(s) && /从资料库选择（PDF \/ Word 提取内嵌图片 \/ 图片）/.test(s) && /从微信文件选 PDF/.test(s),
    '菜单须含拍照/相册、从资料库（PDF/Word/图片）、从微信文件选 PDF 三条路径')
  c.ok(/if \(i === 0\) void addBoardPages\(\)/.test(s), '拍照/相册路径分派 addBoardPages')
  c.ok(/else if \(i === 1\) \{ setPickerForBoard\(true\); setPicker\(true\) \}/.test(s), '资料库路径分派 MaterialPicker')
  c.ok(/else if \(i === 2\) void addBoardPagesFromPdf\(\)/.test(s), '本地 PDF 路径分派 addBoardPagesFromPdf')

  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  const card = s.slice(cardStart, cardEnd)
  c.ok(!/从 PDF 取页图<\/Text>/.test(card) && !/从资料库选择<\/Text>/.test(card), 'D-307：题号提取不再放来源输入按钮')
  c.ok(!/资料库里 PDF 生成页图/.test(card), 'D-307：题号提取不再重复说明资料库来源规则')
})

m.test('A2 通用带框输入框 FramedInput：成熟 ui/input 的样式适配层 + 内层显式几何 + 受控纪律保留（D-307 / D-315 / D-316）', (c) => {
  const framed = read(FRAMED)
  c.ok(/export function FramedInput\(/.test(framed), 'D-307：framed-input.tsx 须导出 FramedInput')
  c.ok(/import \{ Input \} from '\.\/input'/.test(framed) && /<Input\b/.test(framed),
    'D-315：FramedInput 须复用 ui/input 的 Input（不再手写外壳 + 原生 TaroInput）')
  c.ok(!/<TaroInput/.test(framed), 'D-315：FramedInput 不得再直接渲染原生输入')
  c.ok(/shellStyle=\{\{[\s\S]{0,400}boxSizing: 'border-box'[\s\S]{0,200}overflow: 'hidden'/.test(framed),
    '高度/圆角/边框/底色/盒模型/裁剪经 Input 的 shellStyle 交给成熟壳')
  c.ok(/inputStyle=\{\{/.test(framed) && framed.includes('fontSize') && framed.includes('color: textColor'),
    '字号/字色经 inputStyle 传给内层')
  c.ok(framed.includes('const innerHeight = Math.max(1, height - 2)') && framed.includes('height: innerHeight') && framed.includes('lineHeight: `${innerHeight}px`'),
    'D-316：内层原生输入显式 height/lineHeight = 外壳高 − 2（占位/输入文字稳定落框内）')
  c.ok(!/alwaysEmbed\?: boolean/.test(framed) && !framed.includes('alwaysEmbed: true'),
    'D-316：不下发 alwaysEmbed（D-305 真机：同层渲染下文字脱离边框）')

  const uiInput = read('src/components/ui/input.tsx')
  c.ok(uiInput.includes('shellStyle?: React.CSSProperties') && uiInput.includes('inputStyle?: React.CSSProperties'),
    'D-315：ui/input 须开放壳/内层样式入口（不传时既有调用不变）')
  c.ok(uiInput.includes('style={shellStyle}') && uiInput.includes('style={inputStyle}'),
    'D-315：ui/input 须把壳样式挂到壳 View、内层样式挂到原生输入')

  const s = read(RECOG)
  c.ok(/from '@\/components\/ui\/framed-input'/.test(s), '页面须引入共享 FramedInput')
  c.ok(!/import \{[^}]*\bInput\b[^}]*\} from '@tarojs\/components'/.test(s), '页面不得再直接引入原生 Input')
  c.ok((s.match(/<FramedInput\b/g) || []).length === 2, '题号提取与序号快选两处统一用 FramedInput')
  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  const card = s.slice(cardStart, cardEnd)
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"/.test(card), '题号输入保留容器 id')
  c.ok(!/<FramedInput[\s\S]{0,400}\balwaysEmbed\b/.test(card), 'D-316：题号输入不下发 alwaysEmbed')
  c.ok(/\.\.\.\(seqTopFocus \? \{ focus: true \} : \{\}\)/.test(card), '条件 focus 保留')
  c.ok(/adjustPosition=\{false\}/.test(card) && /cursorSpacing=\{24\}/.test(card), '键盘避让参数保留')
  c.ok(/value=\{seqInput\}/.test(card) && /flushSync\(\(\) => setSeqInput\(next\)\)/.test(s), '受控 value + flushSync 保留')
  c.ok(/onFocus=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card), '聚焦 reveal 保留')
  c.ok(/onBlur=\{\(\) => setSeqTopFocus\(false\)\}/.test(card), '失焦复位保留')
  c.ok(/<FramedInput[\s\S]{0,400}id="seq-quick-input"/.test(s) && !/alwaysEmbed\b/.test(s.split('id="seq-quick-input"')[0].slice(-200)) && !/<FramedInput[\s\S]{0,400}id="seq-quick-input"[\s\S]{0,300}\balwaysEmbed\b/.test(s), '序号快选同样走共享组件、保留 id 且不下发 alwaysEmbed')
})

m.test('B1 旧门禁同步：M60 / M128 / M216 已按 D-307 口径修订', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  const m60 = mod('60-seq-input-sheet-and-library-source.mjs')
  c.ok(m60.includes('D-307') && m60.includes('FramedInput') && m60.includes('setAddSourceSheet'),
    'M60 须同步 D-307（共享输入 + 来源统一入口）')
  const m128 = mod('128-p067-word-source-and-caret.mjs')
  c.ok(m128.includes('D-307') && m128.includes('FramedInput') && m128.includes('framed-input.tsx'),
    'M128 A4 须同步 D-307（FramedInput 契约）')
  const m216 = mod('216-d305-box-gesture-shared-and-source-entries.mjs')
  c.ok(m216.includes('D-307') && m216.includes('图片优化') && m216.includes('FramedInput'),
    'M216 A4 须同步 D-307（来源入口收口 + FramedInput）')
})

m.test('C1 文档闭环：P-146 六栏 / 台账 D-307 / 报告 / 规则 04 / MEMORY / 日志 / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/提案号：\s*P-146/.test(p) && /状态：\s*已实施/.test(p) && /关联决策：\s*D-307/.test(p), 'P-146 须标已实施并关联 D-307')
  c.ok(/关联缺口：/.test(p), 'P-146 须写关联缺口')
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-146 缺少六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-146 ④ 须写 T / D / X 算子')
  c.ok(p.includes('M218') && p.includes('FramedInput'), 'P-146 须引用 M218 与 FramedInput')
  const dec = read(DECISION)
  c.ok(dec.includes('## D-307') && dec.includes('P-146'), 'decision-log 须记 D-307')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/未真机/.test(rep) && /FramedInput/.test(rep) && /图片优化/.test(rep) && /ActionSheet/.test(rep),
    '报告须写明 FramedInput / 图片优化 / ActionSheet 与未真机边界')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-307') && r4.includes('FramedInput') && r4.includes('addSourceSheet'),
    '规则 04 须记 D-307 与 FramedInput / addSourceSheet')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-307') && mem.includes('FramedInput') && mem.includes('图片优化'), 'MEMORY 须记 D-307')
  const log = read(LOG)
  c.ok(log.includes('D-307') && log.includes('FramedInput'), '当日日志须记 D-307')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('D-307') && s.includes('图片优化') && s.includes('FramedInput'),
      `${label} 须写 D-307 / 图片优化 / FramedInput`)
    c.ok(s.includes('拍照 / 相册选择') && s.includes('从资料库选择'), `${label} 须写两条来源路径`)
    c.ok(!s.includes('「看大图」「添加图片」「资料库」「重新识别本页」'), `${label} 不得残留旧按钮行`)
  }
})

export default m
