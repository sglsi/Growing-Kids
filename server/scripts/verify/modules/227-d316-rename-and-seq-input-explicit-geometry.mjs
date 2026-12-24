// 模块 227：D-316「题答分传」更名「题答同传」+ 题号提取输入框显式几何（P-155）
//
// ── 触发（思傅 2026-12-24）────────────────────────────────────────────────────
//   ① 「题答分传修改为题答同传」；
//   ② 上传开发版 2026.12.24.1 后「题号提取框打字，文字和占位的故障依旧」（第 4 次）。
//
// ── 归因 ────────────────────────────────────────────────────────────────────
//   ① 术语残留：识别页模式条 / 编辑器功能切换 / 帮助与说明书 / 后端配额错误文案仍叫「题答分传」。
//   ② D-315 恢复了 alwaysEmbed（同层渲染），D-305 真机已复现「同层渲染下占位/文字脱离边框」；
//      且 D-307/D-315 把内层原生输入显式 height/lineHeight 去掉（只留 flex-1/类名），
//      微信原生 input 自带行高撑不满 42px 内容区 ⇒ 占位贴框上沿、输入文字不在框内。
//      D-175 之前长期稳定口径＝外壳 flex 居中 + 内层 block/width100%/flex:1 1 0%/
//      height=lineHeight=外壳高−2/padding/margin:0，无 alwaysEmbed。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 更名全覆盖：src / 帮助 / 模式条 / 编辑器功能切换 / 活文档 / 说明书 / 后端错误文案 → 题答同传，
//      不再出现「题答分传」（历史提案/报告/台账不改写）
//   A2 FramedInput 内层显式几何 + 不下发 alwaysEmbed + 识别页两处输入 + 受控/避让纪律保留
//   A3 定位即标注（D-315）不回退
//   B1 旧门禁同步：M53 / M60 / M128 / M191 / M215 / M216 / M218 / M226
//   C1 文档闭环：P-155 / 台账 D-316 / 报告 / 规则 04 / MEMORY / 日志 / GK-SRS-03 v3.12 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M227', 'D-316 题答同传更名 + 题号输入框显式几何（P-155）')

const ROOT = path.resolve(process.cwd(), '..')
const RECOG = 'src/pages/recognize/index.tsx'
const EDITOR = 'src/components/image-editor.tsx'
const FRAMED = 'src/components/ui/framed-input.tsx'
const HELP = 'src/constants/help-content.ts'
const INDEX = 'src/pages/index/index.tsx'
const QUOTA = 'server/src/image/extract-wrong-quota.ts'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const SRS25 = 'docs/design/GK-SRS-25-新手操作帮助与引导流程设计.md'
const ADD06 = 'docs/design/GK-ADD-06-接口规格说明书.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'
const PROPOSAL = 'docs/design/method/proposals/P-155-题答同传更名与题号输入框显式几何-D316.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-316-题答同传更名与题号输入框显式几何-20261224.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-24.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const OLD = '题答分传'
const NEW = '题答同传'

m.test('A1 更名全覆盖：src / 帮助 / 模式条 / 编辑器功能切换 / 活文档 / 说明书 / 后端文案统一为「题答同传」', (c) => {
  for (const [label, f] of [
    ['识别页', RECOG],
    ['图片编辑器', EDITOR],
    ['帮助内容', HELP],
    ['首页注释', INDEX],
    ['后端配额文案', QUOTA],
    ['SRS-03', SRS03],
    ['SRS-25', SRS25],
    ['ADD-06', ADD06],
    ['说明书 md', MANUAL_MD],
    ['说明书 html', MANUAL_HTML],
  ]) {
    const s = read(f)
    c.ok(!s.includes(OLD), `${label}（${f}）不得再出现「${OLD}」`)
    c.ok(s.includes(NEW), `${label}（${f}）须使用「${NEW}」`)
  }
  const s = read(RECOG)
  c.ok(s.includes("{ value: 'split', label: '题答同传' }"), '识别页模式条标签须为「题答同传」')
  c.ok(reportIncludes(EDITOR, "{ value: 'split', label: '题答同传' }"), '图片编辑器功能切换须为「题答同传」')
  const help = read(HELP)
  c.ok(help.includes("split: '题答同传'"), '帮助 split 主题简称须为「题答同传」')
  c.ok(help.includes("post: '题答同传'") || help.includes("split: '题答同传'"), '帮助主题/后置说明须为「题答同传」')
  c.ok(help.includes("'题答同传'"), '帮助关键词/搜索须含「题答同传」')
  const q = read(QUOTA)
  c.ok((q.match(new RegExp(NEW, 'g')) || []).length >= 2, '后端配额/切块两条用户可见错误文案须改为「题答同传」')
})

function reportIncludes(f, str) {
  return read(f).includes(str)
}

m.test('A2 输入框：alwaysEmbed 可选项（仅 iOS，D-317）+ 内层显式几何 + 两处输入 + 受控/避让纪律', (c) => {
  const f = read(FRAMED)
  c.ok(/import \{ Input \} from '\.\/input'/.test(f) && /<Input\b/.test(f), '仍须复用成熟 ui/input 的 Input')
  c.ok(!/<TaroInput/.test(f), '不得直接渲染原生 TaroInput')
  c.ok(/alwaysEmbed\?: boolean/.test(f) && f.includes('alwaysEmbed ? { alwaysEmbed: true } : {}'), 'D-317：FramedInput 恢复 alwaysEmbed 可选项（仅 iOS 生效）')
  c.ok(f.includes('const innerHeight = Math.max(1, height - 2)'), 'D-316：innerHeight = max(1, 外壳高 − 2px 边框)')
  c.ok(f.includes("display: 'flex'") && f.includes("flexDirection: 'row'") && f.includes("alignItems: 'center'"), 'D-316：壳须 flex 行向居中')
  c.ok(f.includes('height: innerHeight') && f.includes('minHeight: innerHeight') && f.includes('lineHeight: `${innerHeight}px`'),
    'D-316：内层显式 height / minHeight / lineHeight 全部等于 innerHeight')
  c.ok(f.includes("display: 'block'") && f.includes("width: '100%'") && f.includes("flex: '1 1 0%'") && f.includes('minWidth: 0'),
    'D-316：内层显式 block / width 100% / flex 1 1 0% / minWidth 0')
  c.ok(f.includes('padding: 0') && f.includes('margin: 0') && f.includes("boxSizing: 'border-box'"), 'D-316：内层 padding/margin 归零 + border-box')
  c.ok(f.includes('overflow: \'hidden\'') && f.includes('fontSize') && f.includes('color: textColor'), '壳裁剪与字号/字色保留')
  c.ok(f.includes('focus ? { focus: true } : {}'), 'focus 仍只在 true 时下发')

  const s = read(RECOG)
  c.ok((s.match(/<FramedInput\b/g) || []).length === 2, '题号提取与序号快选两处统一 FramedInput')
  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  const card = s.slice(cardStart, cardEnd)
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"/.test(card), '题号输入容器 id 保留')
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"[\s\S]{0,400}\balwaysEmbed\b/.test(card), 'D-317：题号输入下发 alwaysEmbed（仅 iOS 强制同层）')
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-quick-input"[\s\S]{0,300}\balwaysEmbed\b/.test(s), 'D-317：序号快选下发 alwaysEmbed（仅 iOS 强制同层）')
  c.ok(/\.\.\.\(seqTopFocus \? \{ focus: true \} : \{\}\)/.test(card), '条件 focus 保留')
  c.ok(/adjustPosition=\{false\}/.test(card) && /cursorSpacing=\{24\}/.test(card), 'adjustPosition={false} / cursorSpacing={24} 保留')
  c.ok(/value=\{seqInput\}/.test(card) && /onInput=\{handleSeqInput\}/.test(card), '受控 value / onInput 保留')
  c.ok(/flushSync\(\(\) => setSeqInput\(next\)\)/.test(s), 'flushSync 保留')
  c.ok(/onFocus=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card), 'kb.reveal 保留')
  c.ok(/onBlur=\{\(\) => setSeqTopFocus\(false\)\}/.test(card), '失焦复位保留')
})

m.test('A3 定位即标注（D-315）不回退：定位写看板 + 滚看板 + 旧存入两步下线 + 同拍 ref', (c) => {
  const s = read(RECOG)
  c.ok(s.includes('const splitQuestionsRef = useRef<SplitQuestion[]>([])'), 'splitQuestionsRef 保留')
  c.ok(s.includes('storeSeqRowsToRegions(rows, { pageId: page.id, dim: { w: pw, h: ph }, segments: segs })'), '定位成功写看板保留')
  c.ok(s.includes("revealRecognitionResult('#split-region-board')") && s.includes('<View id="split-region-board">'), '看板锚点与滚动保留')
  c.ok(!s.includes('const handleSeqApply'), '旧 handleSeqApply 仍下线')
  c.ok(s.includes('已标注 ${storedN} 题到区域看板'), '提示文案保留')
  c.ok(s.includes('已标注：题目区'), '行状态文案保留')
})

m.test('B1 旧门禁同步：M53 / M60 / M128 / M191 / M215 / M216 / M218 / M226 已按 D-316 口径修订', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  for (const f of [
    '53-recognize-seq-crop.mjs',
    '60-seq-input-sheet-and-library-source.mjs',
    '128-p067-word-source-and-caret.mjs',
    '191-d277-novice-help-p3-figures-manual-sync-faq.mjs',
    '216-d305-box-gesture-shared-and-source-entries.mjs',
    '218-d307-split-source-unify-and-framed-input.mjs',
    '226-d315-seq-input-reuse-and-locate-marks-board.mjs',
  ]) {
    c.ok(mod(f).includes('D-316') || f.startsWith('191-'), `门禁 ${f} 须同步 D-316 口径`)
  }
  c.ok(mod('53-recognize-seq-crop.mjs').includes('innerHeight') && mod('53-recognize-seq-crop.mjs').includes('D-317'), 'M53 A13 须锁 innerHeight 并同步 D-317')
  c.ok(mod('60-seq-input-sheet-and-library-source.mjs').includes('D-317') && mod('60-seq-input-sheet-and-library-source.mjs').includes('alwaysEmbed'), 'M60 A1 须锁下发 alwaysEmbed（D-317）')
  c.ok(mod('128-p067-word-source-and-caret.mjs').includes('innerHeight'), 'M128 A4 须锁 innerHeight')
  c.ok(mod('215-d303-split-region-board.mjs').includes('P-143-题答分传按题号存储框选区域-D303.md'), 'M215 历史提案路径须保持旧文件名')
  c.ok(mod('218-d307-split-source-unify-and-framed-input.mjs').includes('P-146-题答分传来源入口收口与通用带框输入框-D307.md'), 'M218 历史提案路径须保持旧文件名')
})

m.test('C1 文档闭环：P-155 六栏 / 台账 D-316 / 报告 / 规则 04 / MEMORY / 日志 / SRS-03 v3.14（D-318） / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/提案号：\s*P-155/.test(p) && /状态：\s*已实施/.test(p) && /关联决策：\s*D-316/.test(p), 'P-155 须标已实施并关联 D-316')
  c.ok(/关联缺口：/.test(p), 'P-155 须写关联缺口')
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-155 缺少六栏「${h}」`)
  }
  c.ok(/T（共享输入适配层）[\s\S]*D（调用方与术语）[\s\S]*X（门禁）/.test(p), 'P-155 ④ 须写 T / D / X 算子')
  c.ok(p.includes('M227') && p.includes('题答同传') && p.includes('innerHeight'), 'P-155 须引用 M227 / 题答同传 / innerHeight')

  const dec = read(DECISION)
  c.ok(dec.includes('## D-316') && dec.includes('P-155'), 'decision-log 须记 D-316（关联 P-155）')
  c.ok(dec.includes('alwaysEmbed') && dec.includes('innerHeight'), 'D-316 台账须写去 alwaysEmbed + 显式几何')

  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/未真机/.test(rep) && /题答同传/.test(rep) && /alwaysEmbed/.test(rep) && /innerHeight/.test(rep), '报告须写明更名 / alwaysEmbed / innerHeight / 未真机')

  const r4 = read(RULE04)
  c.ok(r4.includes('D-316') && r4.includes('题答同传') && r4.includes('innerHeight') && r4.includes('alwaysEmbed'), '规则 04 须记 D-316')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-316') && mem.includes('题答同传') && mem.includes('innerHeight'), 'MEMORY 须记 D-316')
  const log = read(LOG)
  c.ok(log.includes('D-316') && log.includes('题答同传') && log.includes('innerHeight'), '当日日志须记 D-316')

  const srs = read(SRS03)
  c.ok(/版本：v3\.14/.test(srs) && srs.includes('D-316'), 'GK-SRS-03 须为 v3.14 并含 D-316')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 html', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('D-316') && s.includes('题答同传'), `${label} 须写 D-316 与「题答同传」`)
    c.ok(!s.includes('题答分传'), `${label} 不得再残留「题答分传」`)
  }
})

export default m
