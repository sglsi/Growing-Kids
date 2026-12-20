// 模块 201：D-288 录入页功能切换沿用当前图 + 自动分题排到题答分传前（P-129）
//
// ── 触发（思傅 2026-12-20）──────────────────────────────────────────────────
//   ① 把「自动分题」放到「题答分传」前；
//   ② 用户默认在「快速录入」拍照，进入「裁剪与调整」才发现想用「自动分题」，
//      旧流程要退出编辑器 → 重选功能 → 重新拍照/重选图。要求把 快速录入/自动分题/题答分传
//      三个功能放进「裁剪与调整」页直接切换（当前图跟着走，不用重拍）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 模式 Tab 顺序：快速录入 → 自动分题 → 题答分传 → 导入文档；切换走 handleModeTabChange
//   A2 ImageEditor `flowMode` 可选契约：仅传参时出现三档切换条；busy/aiBusy 不切；交 currentSrc
//   A3 recognize 接线：只 slot∈{paper,auto} 的整图编辑器传 flowMode；切换按「带走」清来源并立即进目标流程
//   A4 顶部 Tab 借用：仅目标无图时借当前图（不覆盖已有内容、来源保留）
//   B1 纯函数真跑：planEditorFlowSwitch / planModeTabCarry 真值表（含边界）
//   C1 台账：P-129 / D-288 / 报告 / 规则 04 / MEMORY / GK-SRS-03 v2.8

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M201', 'D-288 录入页功能切换沿用当前图 + 自动分题排到题答分传前（P-129）')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-201')
const HANDOFF = 'src/lib/recognize-mode-handoff.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const EDITOR = 'src/components/image-editor.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-129-录入页功能切换跟随当前图与模式顺序-D288.md'
const REPORT = 'docs/reports/D-288-录入页功能切换与模式顺序-20261220.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')
const code = (f) => stripComments(read(f))

function loadHandoff() {
  const req = createRequire(path.join(ROOT, 'package.json'))
  const ts = req('typescript')
  const js = ts.transpileModule(read(HANDOFF), {
    compilerOptions: { target: 'ES2020', module: 'CommonJS' },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, `recognize-mode-handoff-${Date.now()}.cjs`)
  fs.writeFileSync(file, js)
  return req(file)
}

m.test('A1 模式 Tab 顺序：快速录入 → 自动分题 → 题答分传 → 导入文档，切换走带图判定', (c) => {
  const r = code(RECOG)
  const iPaper = r.indexOf("{ value: 'paper', label: '快速录入' }")
  const iAuto = r.indexOf("{ value: 'auto', label: '自动分题' }")
  const iSplit = r.indexOf("{ value: 'split', label: '题答分传' }")
  const iDoc = r.indexOf("{ value: 'doc', label: '导入文档' }")
  c.ok(iPaper > 0 && iAuto > iPaper && iSplit > iAuto && iDoc > iSplit,
    '模式 Tab 顺序须为 快速录入 → 自动分题 → 题答分传 → 导入文档（自动分题在题答分传前）')
  c.ok(/type Mode = 'paper' \| 'split' \| 'doc' \| 'auto'/.test(r), 'Mode 类型保持不变（M195 口径）')
  c.ok(/<SegmentedTabs<Mode>\s*value=\{mode\}\s*onValueChange=\{handleModeTabChange\}/.test(r),
    '顶部模式切换须走 handleModeTabChange（带图判定）')
  c.ok(/const handleModeTabChange = \(v: Mode\) => \{[\s\S]{0,200}planModeTabCarry\(/.test(r),
    'handleModeTabChange 须经 planModeTabCarry 判定')
})

m.test('A2 ImageEditor flowMode：仅传参时出现三档切换条，处理中不切换，交当前成品', (c) => {
  const e = code(EDITOR)
  c.ok(/flowMode\?: \{\s*value: 'paper' \| 'auto' \| 'split'\s*onChange: \(next: 'paper' \| 'auto' \| 'split', currentPath: string\) => void\s*\}/.test(e),
    'ImageEditorProps 须有可选 flowMode 契约（三档 value + onChange(next, currentPath)）')
  c.ok(/import SegmentedTabs from '@\/components\/segmented-tabs'/.test(e), '须复用 SegmentedTabs')
  c.ok(/\{flowMode \? \([\s\S]{0,900}<SegmentedTabs<'paper' \| 'auto' \| 'split'>[\s\S]{0,600}\{ value: 'paper', label: '快速录入' \}[\s\S]{0,120}\{ value: 'auto', label: '自动分题' \}[\s\S]{0,120}\{ value: 'split', label: '题答分传' \}/.test(e),
    'flowMode 存在时才渲染 快速录入/自动分题/题答分传 三档 SegmentedTabs')
  c.ok(/切换功能会沿用当前这张图，不用重新拍照/.test(read(EDITOR)), '须有「沿用当前图不用重拍」提示')
  c.ok(/const handleFlowSwitch = \(next: 'paper' \| 'auto' \| 'split'\) => \{[\s\S]{0,220}if \(!flowMode \|\| next === flowMode\.value\) return[\s\S]{0,300}if \(busy \|\| aiBusy\)[\s\S]{0,260}flowMode\.onChange\(next, currentSrc\)/.test(e),
    'handleFlowSwitch：同功能忽略 → busy/aiBusy 提示稍候 → onChange(next, currentSrc)')
})

m.test('A3 recognize 接线：仅 paper/auto 整图编辑器传 flowMode；切换按「带走」立即进入目标流程', (c) => {
  const r = code(RECOG)
  c.ok(/import \{ planEditorFlowSwitch, planModeTabCarry, type FlowMode, type EditorFlowSlot \} from '@\/lib\/recognize-mode-handoff'/.test(r),
    '须引入纯决策模块 recognize-mode-handoff')
  c.ok(/flowMode=\{editor && \(editor\.slot === 'paper' \|\| editor\.slot === 'auto'\)\s*\?\s*\{ value: editor\.slot, onChange: \(next, path\) => \{ void handleFlowModeChange\(next, path\) \} \}\s*:\s*undefined\}/.test(r),
    '只有 slot 为 paper/auto 的整图编辑器传 flowMode（裁剪入题/精修等其它编辑器不传）')
  c.eq((r.match(/flowMode=\{/g) || []).length, 1, 'flowMode 只在整图编辑器接线一处')

  const fn = r.slice(r.indexOf('const handleFlowModeChange = async'), r.indexOf('const handleModeTabChange'))
  c.ok(/planEditorFlowSwitch\(cur as EditorFlowSlot, next\)/.test(fn), '切换判定走 planEditorFlowSwitch')
  c.ok(/if \(plan\.clearPaper\)[\s\S]{0,160}setPaperImage\(''\)/.test(fn), '来源为快速录入时带走：清 paperImage')
  c.ok(/if \(plan\.clearAuto\)[\s\S]{0,260}setAutoPages\(\[\]\)[\s\S]{0,260}autoCropCacheRef\.current\.clear\(\)/.test(fn),
    '来源为自动分题时带走：清 autoPages 与裁图缓存')
  c.ok(/setDrafts\(\[\]\)[\s\S]{0,100}setSeqInput\(''\)[\s\S]{0,100}setUnmatched\(\[\]\)[\s\S]{0,60}setMode\(next\)/.test(fn),
    '带走时清未保存识别结果并 setMode(next)')
  c.ok(/if \(next === 'paper'\) \{[\s\S]{0,160}setPaperImage\(path\)/.test(fn), '切快速录入：setPaperImage(path) 回到拍照存题卡片')
  c.ok(/if \(next === 'auto'\) \{[\s\S]{0,220}setAutoPages\(\[\{ src: path, sourceKey: '', sourceUrl: '' \}\]\)[\s\S]{0,160}void runAutoSplit\(path\)/.test(fn),
    '切自动分题：沿用当前图并直接 runAutoSplit(path)')
  c.ok(/await addBoardPageFromPath\(path, '已切到题答分传，沿用当前图片'\)/.test(fn), '切题答分传：上传当前图作来源页')

  const add = r.slice(r.indexOf('const addBoardPageFromPath = async'), r.indexOf('const handleFlowModeChange = async'))
  c.ok(/MAX_BOARD_PAGES - boardPages\.length/.test(add), '来源页上限沿用 MAX_BOARD_PAGES')
  c.ok(/const up = await uploadImage\(path\)/.test(add), '须上传当前图（uploadImage）')
  c.ok(/BoardPage = \{ id: \+\+boardIdRef\.current, url: up\.url, w: 0, h: 0, segments: \[\], ocr: 'idle' \}/.test(add),
    '来源页以 idle 加入（不自动 OCR，与 addBoardPages 同口径）')
  c.ok(/setBoardPages\(\(prev\) => \[\.\.\.prev, added\]\)[\s\S]{0,100}setActivePage\(firstNew\)/.test(add), '加入后设为当前页')
  c.ok(/hideLoadingSafe\(\)[\s\S]{0,100}if \(toastText\) Taro\.showToast/.test(add), '先关 loading 再 toast（D-086：不抢关）')
})

m.test('A4 顶部 Tab 带图（借用）：仅目标无图时借当前图，不覆盖已有内容、来源保留', (c) => {
  const r = code(RECOG)
  const fn = r.slice(r.indexOf('const handleModeTabChange = (v: Mode)'), r.indexOf('const addBoardPagesFromPdf'))
  c.ok(/const carry = planModeTabCarry\(\{[\s\S]{0,220}mode,[\s\S]{0,100}next: v,[\s\S]{0,100}paperImage,[\s\S]{0,100}autoPages: autoPages\.length,[\s\S]{0,100}boardPages: boardPages\.length,[\s\S]{0,100}autoImage,/.test(fn),
    'Tab 借用判定须传 当前/目标模式与各功能是否有图')
  c.ok(/if \(v === mode\) return[\s\S]{0,140}const carry = planModeTabCarry[\s\S]{0,400}setMode\(v\)[\s\S]{0,80}if \(!carry\) return/.test(fn),
    '先算 carry、setMode(v)，无借用直接返回')
  c.ok(/if \(carry\.kind === 'auto-from-paper'\)[\s\S]{0,420}setAutoPages\(\[\{ src: paperImage, sourceKey: '', sourceUrl: '' \}\]\)[\s\S]{0,100}void runAutoSplit\(paperImage\)/.test(fn),
    '快速录入→自动分题：借 paperImage 直接分题')
  c.ok(/if \(carry\.kind === 'paper-from-auto'\) \{[\s\S]{0,100}setPaperImage\(autoImage\)/.test(fn), '自动分题→快速录入：借当前页图')
  c.ok(/const src = carry\.source === 'paper' \? paperImage : autoImage[\s\S]{0,100}void addBoardPageFromPath\(src, '已切到题答分传，沿用当前图片'\)/.test(fn),
    '切题答分传：借当前图上传为来源页')
  c.ok(!/setPaperImage\(''\)/.test(fn) && !/setAutoPages\(\[\]\)/.test(fn), 'Tab 借用是「借用」不是「带走」：来源功能内容保留')
})

m.test('B1 纯函数真跑：编辑器切换（带走）与 Tab 借用判定真值表', (c) => {
  const h = loadHandoff()
  c.ok(typeof h.planEditorFlowSwitch === 'function' && typeof h.planModeTabCarry === 'function',
    '纯函数计划模块须导出 planEditorFlowSwitch / planModeTabCarry')
  c.ok(h.planEditorFlowSwitch('paper', 'paper') === null, '点当前功能（paper）不切换')
  c.ok(h.planEditorFlowSwitch('auto', 'auto') === null, '点当前功能（auto）不切换')
  c.eq(JSON.stringify(h.planEditorFlowSwitch('paper', 'auto')), JSON.stringify({ clearPaper: true, clearAuto: false }),
    '快速录入→自动分题：清来源 paper')
  c.eq(JSON.stringify(h.planEditorFlowSwitch('paper', 'split')), JSON.stringify({ clearPaper: true, clearAuto: false }),
    '快速录入→题答分传：清来源 paper')
  c.eq(JSON.stringify(h.planEditorFlowSwitch('auto', 'paper')), JSON.stringify({ clearPaper: false, clearAuto: true }),
    '自动分题→快速录入：清来源 auto')
  c.eq(JSON.stringify(h.planEditorFlowSwitch('auto', 'split')), JSON.stringify({ clearPaper: false, clearAuto: true }),
    '自动分题→题答分传：清来源 auto')

  const base = { mode: 'paper', next: 'auto', paperImage: 'p.jpg', autoPages: 0, boardPages: 0, autoImage: '' }
  c.eq(h.planModeTabCarry(base)?.kind, 'auto-from-paper', '快速录入有图→自动分题没图：借用并直接分题')
  c.eq(h.planModeTabCarry({ ...base, autoPages: 1 }), null, '目标自动分题已有内容：不借用（不覆盖）')
  c.eq(h.planModeTabCarry({ ...base, paperImage: '' }), null, '快速录入没图：不借用')
  c.eq(h.planModeTabCarry({ ...base, mode: 'split', boardPages: 1 }), null, '同模式/题答分传切出：不借用')
  c.eq(h.planModeTabCarry({ mode: 'paper', next: 'split', paperImage: 'p.jpg', autoPages: 0, boardPages: 0, autoImage: '' })?.kind,
    'split-from-paper', '快速录入→题答分传没来源页：借用')
  c.eq(h.planModeTabCarry({ mode: 'paper', next: 'split', paperImage: 'p.jpg', autoPages: 0, boardPages: 2, autoImage: '' }), null,
    '题答分传已有来源页：不借用（不覆盖）')
  c.eq(h.planModeTabCarry({ mode: 'auto', next: 'paper', paperImage: '', autoPages: 1, boardPages: 0, autoImage: 'a.jpg' })?.kind,
    'paper-from-auto', '自动分题→快速录入没图：借用当前页图')
  c.eq(h.planModeTabCarry({ mode: 'auto', next: 'paper', paperImage: 'p.jpg', autoPages: 1, boardPages: 0, autoImage: 'a.jpg' }), null,
    '快速录入已有图：不借用（不覆盖）')
  c.eq(h.planModeTabCarry({ mode: 'auto', next: 'split', paperImage: '', autoPages: 1, boardPages: 0, autoImage: 'a.jpg' })?.kind,
    'split-from-auto', '自动分题→题答分传：借用当前页图')
  c.eq(h.planModeTabCarry({ mode: 'split', next: 'auto', paperImage: 'p.jpg', autoPages: 0, boardPages: 1, autoImage: '' }), null,
    '题答分传（云端来源页）→其它：不借用')
  c.eq(h.planModeTabCarry({ mode: 'doc', next: 'paper', paperImage: 'p.jpg', autoPages: 0, boardPages: 0, autoImage: '' }), null,
    '导入文档切出：不借用')
})

m.test('C1 台账与文档：P-129 / D-288 / 报告 / 规则 04 / MEMORY / 手册 v2.8', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '缺少提案 P-129')
  if (fs.existsSync(path.join(ROOT, PROPOSAL))) {
    const p = read(PROPOSAL)
    c.ok(/提案号：\s*P-129/.test(p), 'P-129 须含提案号')
    c.ok(/状态：\s*已实施/.test(p), 'P-129 状态须为已实施')
    c.ok(/关联决策：\s*D-288/.test(p), 'P-129 须关联 D-288')
  }
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), '缺少 D-288 报告')
  if (fs.existsSync(path.join(ROOT, REPORT))) {
    const rep = read(REPORT)
    c.ok(/flowMode/.test(rep) && /planModeTabCarry/.test(rep) && /未真机/.test(rep), 'D-288 报告须含 flowMode/planModeTabCarry/未真机标注')
  }
  const dec = read(DECISION)
  c.ok(/^## D-288/m.test(dec), 'decision-log 须有 D-288 条目')
  const i = dec.indexOf('## D-288')
  const sec = i >= 0 ? dec.slice(i, i + 6000) : ''
  c.ok(/flowMode/.test(sec) && /planModeTabCarry/.test(sec) && /未真机/.test(sec), 'D-288 决策须记录切换机制与未真机标注')
  c.ok(read(RULE04).includes('D-288'), '规则 04 须记录 D-288')
  c.ok(read(MEMORY).includes('D-288'), 'MEMORY.md 须记录 D-288')
  const srs = read(SRS03)
  c.ok(/v2\.8/.test(srs) && /D-288/.test(srs), 'GK-SRS-03 须升版至 v2.8 并记录 D-288')
  c.ok(/裁剪与调整/.test(srs) && /自动分题/.test(srs), '手册须说明裁剪与调整内切换功能')
})

export default m
