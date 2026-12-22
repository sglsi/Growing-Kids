// 模块 208：D-295 自动分题分段框逐段可调（跨栏 / 跨页题每段独立拖动与改大小）（P-136）
//
// ── 触发（思傅 2026-12-21 真机实测）──────────────────────────────────────────
//   一幅 6 题（21~26）的卷子自动分成 3 题：21/22/23 并成一题（分段跨栏）、24/25 并成一题（分段跨栏）、26 单题。
//   用户选中跨栏题想调整选框时，发现分段框不允许调整大小（D-293 手势层仅单段题启用）；要求：
//   「最好是能够让分段选框均能调节其大小」。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 看板：每段独立手势层（拖动 / 四角改大小）、拖拽状态带段下标、抬手提交带段下标、实时框按段匹配、文案
//   A2 recognize：handleAutoAdjustBox(gi, box, segIndex) 只替换被拖段、其余段保留、兼容 box 同步、
//      冲突按分段键拒绝、清旧分段键缓存、按新分段重划隐藏文字、同组全部成员写回、不重跑识别
//   B1 纯函数真跑：改一段后分段键变化 / 只写回一个成员会拆组（须全成员写回）/ 写回后仍同组且其余段原样 /
//      文字按新分段重划 / 跨页组第二段可独立改且兼容 box 仍取首段
//   B2 旧门禁同步：M195/M196/M206/M207 已按分段逐段调框口径修订
//   C1 文档闭环：P-136 六栏 / 台账 D-295 / 报告 / 规则 04 / MEMORY / 手册 v3.3 / 说明书

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M208', 'D-295 自动分题分段框逐段可调（跨栏/跨页每段拖动与改大小）（P-136）')

const ROOT = path.resolve(process.cwd(), '..')
const GROUPS = 'src/lib/question-box-groups.ts'
const RECOG = 'src/pages/recognize/index.tsx'
const BOARD = 'src/components/auto-split-board.tsx'
const PROPOSAL = 'docs/design/method/proposals/P-136-自动分题分段框逐段调整-D295.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-295-自动分题分段框逐段调整-20261221.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => {
    const i = l.indexOf('//')
    return i >= 0 ? l.slice(0, i) : l
  })
  .join('\n')
const code = (f) => stripComments(read(f))

async function loadTs(rel, name) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts
    .transpileModule(read(rel), { compilerOptions: { module: 99, target: 4, isolatedModules: true } })
    .outputText.replace(/from\s+['"]\.\/([\w-]+)['"]/g, "from './$1.mjs'")
    .replace(/import\s+['"]\.\/([\w-]+)['"]/g, "import './$1.mjs'")
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `m208-${name}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 看板：分段题每段独立手势层（拖动/四角）+ 拖拽/提交带段下标 + 文案', (c) => {
  const b = code(BOARD)
  const shared = code('src/components/box-gesture.tsx')
  c.ok(/onAdjustBox\?: \(gi: number, box: BoxRect, segIndex\?: number\) => void/.test(b),
    'onAdjustBox 签名须带分段下标 segIndex?（D-295）')
  // D-305：拖动状态机收进共享 useBoxDrag，目标带段下标 si
  c.ok(/const boxDrag = useBoxDrag<\{ gi: number; si: number \}>\(\{[\s\S]{0,260}onCommit: \(target, box\) => onAdjustBox\?\.\(target\.gi, box, target\.si\)/.test(b),
    '拖拽目标须带段下标 si（useBoxDrag<{ gi; si }>，抬手提交 onAdjustBox(target.gi, box, target.si)）')
  c.ok(/const \[drag, setDrag\] = useState<\{ target: T; box: BoxRect \} \| null>\(null\)/.test(shared)
    && /setDrag\(\{ target: d\.target, box: nb \}\)/.test(shared), '共享 useBoxDrag 实时态须记录目标（含段下标）与框')
  c.ok(/const onDragStart = \(gi: number, si: number, mode: BoxDragMode, e: any\) => \{/.test(b),
    'onDragStart 须接收段下标 si')
  c.ok(/const segs = g\.segments && g\.segments\.length \? g\.segments : \[\{ box: g\.box, page_index: pageNo \}\]/.test(b)
    && /const seg = segs\[si\]/.test(b) && /boxDrag\.startDrag\(\{ gi, si \}, seg\.box, mode, e\)/.test(b),
    '起手基准框须取被拖的那一段（单段题回退 g.box），并带上 { gi, si } 目标')
  c.ok(/cfgRef\.current\.onCommit\(d\.target, final\)/.test(shared), '抬手提交须带目标（含段下标）')

  // 渲染：按组内真实段下标匹配实时框（跨页组只画本页段；不改真实下标）
  c.ok(/\.map\(\(s, idx\) => \(\{ s, idx \}\)\)/.test(b) && /\.filter\(\(\{ s \}\) => s\.page_index === pageNo\)/.test(b),
    '渲染须保留分段在组内真实下标再筛本页')
  c.ok(/const liveBox = drag && drag\.target\.gi === gi && drag\.target\.si === segIdx \? drag\.box : seg\.box/.test(b),
    '分段框实时框须按 target.gi + target.si 匹配（只动被拖段）')
  c.ok(/key=\{`box-\$\{gi\}-\$\{segIdx\}`\}/.test(b), '分段框 key 须含真实段下标')

  // 手势层：每段一个（不再按段数禁用），由共享 BoxDragLayer 渲染
  c.ok(/const targets = entries\.length \? entries : \[\{ box: active\.box, page_index: pageNo, idx: 0 \}\]/.test(b),
    '选中组须逐个本页段生成手势目标（空则回退整组 box）')
  c.ok(/targets\.map\(\(\{ box: segBox, idx: segIdx \}\) => \{/.test(b), '手势层须按段循环渲染（D-295）')
  c.ok(/<BoxDragLayer[\s\S]{0,160}key=\{`handle-layer-\$\{activeGroup\}-\$\{segIdx\}`\}[\s\S]{0,320}onDragStart=\{\(mode: BoxDragMode, e: any\) => onDragStart\(activeGroup, segIdx, mode, e\)\}/.test(b),
    '每段手势层须带段下标（共享 BoxDragLayer，拖动 move / 手柄按模式）')
  c.ok(/const liveBox = drag && drag\.target\.gi === activeGroup && drag\.target\.si === segIdx \? drag\.box : segBox/.test(b),
    '手势层实时位置须只跟本段')
  c.ok(/key=\{`handle-layer-\$\{activeGroup\}-\$\{segIdx\}`\}/.test(b), '每段手势层须有独立 key')
  c.ok(!/\(active\.segments\?\.length \?\? 1\) <= 1/.test(b), '不再按段数禁用多段题的手势层')
  c.ok((b.match(/catchMove/g) || []).length === 2 && /catchMove/.test(shared),
    'D-305：看板内 catchMove 2 处（图形框 + 手绘层），题目手势层与手柄在共享 BoxDragLayer 内 catchMove')

  // 文案
  c.ok(/每段都能单独拖动、拖四角或四条边改大小/.test(b) && !/暂不支持整体拖动/.test(b),
    '看板提示须写明每段都能单独拖动/拖四角或四条边改大小（去掉旧「暂不支持整体拖动」；D-296 补四条边）')
  c.ok(/跨栏 \/ 跨页题每段单独调，按阅读序拼接/.test(b), '操作提示须说明分段逐段调、按阅读序拼接')
})

m.test('A2 recognize：handleAutoAdjustBox 按段写回 + 兼容 box + 冲突拒绝 + 清旧缓存 + 重划文字', (c) => {
  const r = code(RECOG)
  const start = r.indexOf('const handleAutoAdjustBox = (gi: number, box: BoxRect, segIndex = 0) => {')
  const end = r.indexOf('const handleAutoAddBox = (raw: BoxRect) => {', start)
  c.ok(start > 0 && end > start, '须有带 segIndex 的 handleAutoAdjustBox（位于 handleAutoAddBox 之前）')
  const body = r.slice(start, end)
  c.ok(/const oldSegs = group\.segments/.test(body)
    && /const segAt = Number\.isInteger\(segIndex\) && segIndex >= 0 && segIndex < oldSegs\.length \? segIndex : 0/.test(body)
    && /const targetSeg = oldSegs\[segAt\]/.test(body) && /if \(!targetSeg\) return/.test(body),
    '须取旧分段并把段下标夹紧到有效范围（缺省 0，防越界）')
  c.ok(/const dim = autoPages\[segPage\]\?\.page \|\| \(segPage === autoActivePage \? autoPage : undefined\)/.test(body),
    '须按被拖段所在页尺寸校验框（多页兼容）')
  c.ok(/i === segAt \? \{ box: next, page_index: sg\.page_index \} : \{ box: \{ \.\.\.sg\.box \}, page_index: sg\.page_index \}/.test(body),
    '只替换被拖的那一段，其余段原样保留且段序不变')
  c.ok(/const oldKey = segmentsCropKey\(oldSegs\)/.test(body) && /const newKey = segmentsCropKey\(nextSegs\)/.test(body)
    && /const clash = groups\.some\(\(g, i\) => i !== gi && segmentsCropKey\(g\.segments\) === newKey\)/.test(body)
    && /完全重合/.test(body),
    '与别组分段完全重合须按分段键拒绝（不静默并组）')
  c.ok(/autoCropCacheRef\.current\.delete\(oldKey\)/.test(body), '须清掉被替换前的分段键缓存')
  c.ok(/const samePage = nextSegs\.every\(\(sg\) => sg\.page_index === nextSegs\[0\]\.page_index\)/.test(body)
    && /const compat: BoxRect = \{ \.\.\.nextSegs\[0\]\.box \}/.test(body)
    && /if \(sg\.box\.x0 < compat\.x0\) compat\.x0 = sg\.box\.x0/.test(body),
    '兼容 box 须同页多段取并集、跨页取首段（与 buildDraftBoxGroups 同口径）')
  c.ok(/box: \{ \.\.\.compat \}/.test(body) && /box_segments: nextSegs\.length > 1 \? flat : undefined/.test(body),
    '须写回兼容 box 与多段 box_segments（单段恢复旧形状）')
  c.ok(/const flat = nextSegs\.map\(\(sg\) => \(\{/.test(body) && /page_index: sg\.page_index,/.test(body),
    'box_segments 平铺段须带各自页下标')
  c.ok(/const reassigned = ocrTextForSegments\(autoRegions, nextSegs\)/.test(body)
    && /nextDraft\.question_content = i === group\.root \? reassigned : ''/.test(body),
    '调段后须按新分段框重划隐藏文字（文字收进代表题）')
  c.ok(/const idxSet = new Set\(group\.members\)/.test(body) && /setDrafts\(\(prev\) => prev\.map/.test(body),
    '须把新分段写回同组全部成员（同坐标才能保持同组）')
  c.ok(/setAutoGroupIdx\(gi\)/.test(body) && !/recognizeAutoSplit|runAutoSplit/.test(body),
    '须保持选中该组且不重跑识别')
  c.ok(/onAdjustBox=\{handleAutoAdjustBox\}/.test(r), 'handleAutoAdjustBox 仍传给 AutoSplitBoard')
  c.ok(!/本题跨栏\/跨页已分段框选，请用「调整题图」精修/.test(r), '不再拒收多段题调框')
  c.ok(/const { crop } = await cropAutoGroupOnce\(g\)/.test(r) && /const crop = \{ key: res\.key, url: res\.url \}/.test(r),
    '裁图仍按组当前 segments（改段后按新键重裁）')
})

m.test('B1 纯函数真跑：改一段 → 键变化 / 全成员写回仍同组 / 其余段原样 / 文字重划 / 跨页第二段', async (c) => {
  const mod = await loadTs(GROUPS, 'groups')
  const B = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 })
  const segA = [
    { box: B(35, 925, 523, 1104), page_index: 0 },
    { box: B(570, 25, 1032, 214), page_index: 0 },
  ]
  const flat = (segs) => segs.map((s) => ({ ...s.box, page_index: s.page_index }))
  const union = (segs) => {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
    for (const s of segs) {
      x0 = Math.min(x0, s.box.x0); y0 = Math.min(y0, s.box.y0)
      x1 = Math.max(x1, s.box.x1); y1 = Math.max(y1, s.box.y1)
    }
    return { x0, y0, x1, y1 }
  }
  const drafts = [
    { box: union(segA), box_segments: flat(segA), page_index: 0 },
    { box: union(segA), box_segments: flat(segA), page_index: 0 },
    { box: B(1065, 25, 1556, 204), page_index: 0 },
  ]
  const g0 = mod.buildDraftBoxGroups(drafts)
  c.ok(g0.length === 2 && g0[0].members.join(',') === '0,1' && g0[0].segments.length === 2,
    '初始：同分段序列两成员归 1 组（2 段）、另一题独立 1 组')
  const oldKey = mod.segmentsCropKey(g0[0].segments)

  // 只拖第 1 段（底部段上移并缩窄），第 2 段不动
  const nextSegs = segA.map((s, i) => (
    i === 0 ? { box: B(35, 900, 520, 1100), page_index: s.page_index } : { box: { ...s.box }, page_index: s.page_index }
  ))
  const newKey = mod.segmentsCropKey(nextSegs)
  c.ok(newKey !== oldKey, '改一段后分段键须变化（触发重裁图/重划）')

  // 只写回成员 0 不同步成员 1 ⇒ 组会拆（证明必须写回同组全部成员）
  const half = drafts.map((d, i) => (i === 0 ? { box: union(nextSegs), box_segments: flat(nextSegs), page_index: 0 } : d))
  c.ok(mod.buildDraftBoxGroups(half).length === 3, '只写回一个成员会拆成 3 组（所以须写回组内全部成员）')

  // 写回同组全部成员 ⇒ 仍 1 组、段序不变、仅被拖段变化
  const full = drafts.map((d, i) => (i < 2 ? { box: union(nextSegs), box_segments: flat(nextSegs), page_index: 0 } : d))
  const g1 = mod.buildDraftBoxGroups(full)
  c.ok(g1.length === 2 && g1[0].members.join(',') === '0,1' && g1[0].segments.length === 2,
    '两成员同步写回后仍归 1 组、仍是 2 段')
  c.ok(g1[0].segments[0].box.y0 === 900 && g1[0].segments[0].box.x1 === 520
    && g1[0].segments[1].box.y0 === 25 && g1[0].segments[1].box.x0 === 570,
    '仅被拖段变化，其余段原样保留且段序不变')
  c.ok(JSON.stringify(g1[0].box) === JSON.stringify(union(nextSegs)), '兼容 box 须为同页多段并集')
  c.ok(JSON.stringify(mod.buildDraftBoxGroups(full, 0)[0].segments) === JSON.stringify(g1[0].segments),
    '当前页仍能取到改后的分段（看板重绘一致）')

  // 文字重划：按新分段逐段取行、按段序拼接；缩到无字区该段不出字、其余段照常
  const regions = [
    { text: '23 题左栏行', box: B(60, 940, 400, 970), page_index: 0 },
    { text: '23 题右栏行', box: B(600, 40, 900, 70), page_index: 0 },
  ]
  c.eq(mod.ocrTextForSegments(regions, nextSegs), '23 题左栏行\n23 题右栏行', '新分段按段序取字')
  const shrunk = nextSegs.map((s, i) => (i === 0 ? { box: B(100, 1000, 300, 1070), page_index: 0 } : s))
  c.eq(mod.ocrTextForSegments(regions, shrunk), '23 题右栏行', '某段缩到无字区后该段不出字，其余段照常')

  // 跨页组：可单独改第 2 页段；兼容 box 仍取首段；归组仍按首段页
  const crossSegs = [
    { box: B(10, 20, 100, 80), page_index: 0 },
    { box: B(40, 50, 320, 120), page_index: 1 },
  ]
  const crossDraft = [{ box: B(10, 20, 100, 80), box_segments: flat(crossSegs), page_index: 0 }]
  const gCross = mod.buildDraftBoxGroups(crossDraft)
  c.ok(gCross.length === 1 && gCross[0].segments.length === 2
    && gCross[0].segments[1].box.x1 === 320 && gCross[0].segments[1].page_index === 1,
    '跨页组改第 2 页段后两段独立保留')
  c.ok(JSON.stringify(gCross[0].box) === JSON.stringify({ x0: 10, y0: 20, x1: 100, y1: 80 }),
    '跨页组兼容 box 仍取首段（不拼两页坐标）')
  c.ok(mod.buildDraftBoxGroups(crossDraft, 0).length === 1 && mod.buildDraftBoxGroups(crossDraft, 1).length === 0,
    '跨页组仍按首段页归属（第 2 页段不单独成组）')
  // 分段键对段序/页敏感（只换顺序即不同键）
  c.ok(mod.segmentsCropKey([crossSegs[1], crossSegs[0]]) !== mod.segmentsCropKey(crossSegs),
    '分段键对段序敏感（阅读序不可换）')
})

m.test('B2 旧门禁同步：M195/M196/M206/M207 已按分段逐段调框口径修订', (c) => {
  const m195 = read('server/scripts/verify/modules/195-d281-auto-split-question-boxes.mjs')
  const m196 = read('server/scripts/verify/modules/196-d282-auto-box-adjust-and-temp-crop.mjs')
  const m206 = read('server/scripts/verify/modules/206-d293-cross-column-segment-boxes.mjs')
  const m207 = read('server/scripts/verify/modules/207-d294-manual-add-box-and-text-reassign.mjs')
  c.ok(m195.includes('onAdjustBox\\?: \\(gi: number, box: BoxRect, segIndex\\?: number\\) => void'),
    'M195 须断言新的 onAdjustBox 签名（带 segIndex）')
  c.ok(m196.includes('useBoxDrag<\\{ gi: number; si: number \\}>')
    && m196.includes('onAdjustBox\\?\\.\\(target\\.gi, box, target\\.si\\)')
    && m196.includes('drag\\.target\\.si === segIdx'),
    'M196 须断言带段下标的拖动/提交（D-305：共享 useBoxDrag，onAdjustBox(target.gi, box, target.si)，按 target.si 匹配实时框）')
  c.ok(m196.includes('const handleAutoAdjustBox = (gi: number, box: BoxRect, segIndex = 0) => {')
    && m196.includes('ocrTextForSegments\\(autoRegions, nextSegs\\)')
    && !m196.includes('g\\.box\\.x0 === next\\.x0'),
    'M196 须按新签名定位 handleAutoAdjustBox 并去掉旧单框重合断言')
  c.ok(m206.includes('targets\\.map\\(\\(\\{ box: segBox, idx: segIdx \\}\\) =>')
    && m206.includes('oldSegs\\.map\\(\\(sg, i\\) =>')
    && !m206.includes('仅单段题启用'),
    'M206 须改为断言分段逐段手势层与按段写回')
  c.ok(m207.includes('handleAutoAdjustBox = (gi: number, box: BoxRect, segIndex = 0) => {')
    && m207.includes('ocrTextForSegments\\(autoRegions, nextSegs\\)')
    && m207.includes('D-295 起不再按段数禁用'),
    'M207 须按新签名/新分段框口径修订')
})

m.test('C1 文档闭环：P-136 六栏 / 台账 D-295 / 报告 / 规则 04 / MEMORY / 手册 v3.3 / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p) && /关联决策：\s*D-295/.test(p), 'P-136 须标已实施并关联 D-295')
  for (const h of ['① 判据', '② 归因', '③ 证据', '④ 算子', '⑤ falsifier', '⑥ 验收断言']) {
    c.ok(p.includes(h), `P-136 缺少六栏「${h}」`)
  }
  c.ok(read(DECISION).includes('## D-295'), 'decision-log.md 须有 D-295 条目')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/segIndex/.test(rep) && /未真机/.test(rep), '报告须记录 segIndex 与未真机边界')
  const r4 = read(RULE04)
  c.ok(r4.includes('D-295') && /逐段/.test(r4), '规则 04 须记录 D-295 分段逐段可调')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-295'), 'MEMORY.md 须记录 D-295')
  const srs = read(SRS03)
  c.ok(/v3\.3/.test(srs) && /D-295/.test(srs) && /每段/.test(srs), 'GK-SRS-03 须升版 v3.3 并写分段每段可调')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/每段/.test(s) && !/暂不支持整体拖动/.test(s), `${label} 须改为分段每段可拖可调大小（去掉「暂不支持整体拖动」）`)
  }
})

export default m
