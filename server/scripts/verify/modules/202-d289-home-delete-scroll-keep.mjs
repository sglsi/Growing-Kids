// 模块 202：D-289 首页「最近题目」删除后保持滚动位置 + 受控 scrollTop 位同步（P-130）
//
// ── 触发（思傅 2026-12-20）──────────────────────────────────────────────────
//   「当前对首页的最近题目进行删除后，会直接回到最近题目的顶端，而不是删除时所在的
//    位置，这个之前进行过修复，请再次全面核查，彻底找出真正原因，避免后续再犯」
//
// ── 根因（模拟器逐帧实测）──────────────────────────────────────────────────
//   ① 真根因：受控 scrollTop state 长期停在 0（用户滚动只写 scrollRef，不回写 state）；
//      Taro `scroll-top="{{i.p32}}"` 在页面移除子节点（关闭操作面板/确认删除）时把 0
//      重新下发给原生 scroll-view ⇒ 删除流程还没到快照，位置已被打回 0（实测 150→0）。
//   ② 受控 ScrollView children 变化同样打回 0（D-081 同源）；旧补偿延时 60ms 读 scrollRef
//      已是 0 ⇒ target = max(0, 0 - px) = 0 ⇒ 永远回顶端。
//   ③ 旧公式对被删项一律扣高度（可见项/下方项也扣）+ 间距写死 8px（实际 space-y-3 = 12px）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 首页接线：快照→arm→load 顺序、闭环校验、onScroll 同步 state、取消让位、旧补丁清除、无调试日志
//   A2 复习本页同根因同步（防复发）
//   B1 planDeleteScroll 真值表（可见/下方/上方/首项/多项/半遮挡/自定义间距/缺 rect/钳 0/锚点）
//   B2 targetFromAnchor / decideScrollFix 真值表
//   C1 台账：P-130 / D-289 / 报告 / 规则 04 / MEMORY

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M202', 'D-289 首页删除保持滚动位置 + 受控 scrollTop 同步（P-130）')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-202')
const PURE = 'src/lib/list-scroll-fix.ts'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-130-首页删除滚动保持与受控滚动位同步-D289.md'
const REPORT = 'docs/reports/D-289-首页删除滚动保持-20261220.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'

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

function loadPure() {
  const req = createRequire(path.join(ROOT, 'package.json'))
  const ts = req('typescript')
  const js = ts.transpileModule(read(PURE), {
    compilerOptions: { target: 'ES2020', module: 'CommonJS' },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, `list-scroll-fix-${Date.now()}.cjs`)
  fs.writeFileSync(file, js)
  return req(file)
}

m.test('A1 首页接线：快照→arm→load、闭环校验、onScroll 同步 state、取消让位、旧补丁清除', (c) => {
  const r = code(INDEX)
  c.ok(/import \{\s*planDeleteScroll, targetFromAnchor, decideScrollFix,\s*type ScrollItemRect,\s*\} from '@\/lib\/list-scroll-fix'/.test(r),
    '须引入纯计算模块 list-scroll-fix（planDeleteScroll/targetFromAnchor/decideScrollFix/ScrollItemRect）')

  // 快照：删前量原生 scrollTop + 容器 top + 每项 rect
  const snap = r.slice(r.indexOf('const snapshotDeleteScroll ='), r.indexOf('const armDeleteScrollFix ='))
  c.ok(/q\.select\('#list-scroll'\)\.scrollOffset\(\)/.test(snap), '快照须查原生 scrollOffset')
  c.ok(/q\.select\('#list-scroll'\)\.boundingClientRect\(\)/.test(snap), '快照须查 scroll-view 容器 top')
  c.ok(/q\.select\(`#tl-item-\$\{it\.id\}`\)\.boundingClientRect\(\)/.test(snap), '快照须查列表每项 rect')
  c.ok(/planDeleteScroll\(\{ scrollTop: nativeTop, viewportTop, rects, deletingIds: ids \}\)/.test(snap),
    '快照结果须交 planDeleteScroll 计算')
  c.ok(/const nativeTop = typeof so\?\.scrollTop === 'number' && so\.scrollTop >= 0 \? so\.scrollTop : scrollRef\.current/.test(snap),
    '优先原生 scrollTop，取不到才回退 scrollRef')

  // arm：先快照再挂起 pending
  const arm = r.slice(r.indexOf('const armDeleteScrollFix = async'), r.indexOf('const fix = deleteScrollFixRef.current'))
  c.ok(/const plan = await snapshotDeleteScroll\(ids\)/.test(arm), 'arm 须先 await 快照')
  c.ok(/deleteScrollFixRef\.current = \{[\s\S]{0,120}pending: true,/.test(arm), 'arm 须写入 pending: true')
  c.ok(/target: plan \? plan\.target : Math\.max\(0, Math\.round\(scrollRef\.current\)\)/.test(arm),
    '取不到快照时退回保持当前 scrollRef')
  c.ok(/anchorId: plan\?\.anchorId \?\? null/.test(arm) && /anchorOffset: plan\?\.anchorOffset \?\? 0/.test(arm),
    'arm 须带上锚点 id/offset')

  // 两条删除路径：都在列表刷新前 arm
  const moreDel = r.slice(r.indexOf('const handleMoreDelete = async'), r.indexOf('const handleMoreDelete = async') + 1200)
  c.ok(/await batchDeleteTimeline\(\[item\.id\]\)/.test(moreDel), '单条删除须 await batchDeleteTimeline')
  c.ok(/await armDeleteScrollFix\(\[item\.id\]\)/.test(moreDel), '单条删除须在刷新前 armDeleteScrollFix')
  const iMoreApi = moreDel.indexOf('await batchDeleteTimeline')
  const iMoreArm = moreDel.indexOf('await armDeleteScrollFix')
  const iMoreLoad = moreDel.indexOf('load(subjectFilter')
  c.ok(iMoreApi > 0 && iMoreArm > iMoreApi && iMoreLoad > iMoreArm, '单条删除顺序：删除接口 → 快照 arm → load 刷新')

  const bulk = r.slice(r.indexOf('const handleDelete = async () => {'), r.indexOf('const handleAddToReview = async'))
  c.ok(/const ids = Array\.from\(sel\.selected\)/.test(bulk), '批量删除须取选中 ids')
  c.ok(/await batchDeleteTimeline\(ids\)/.test(bulk), '批量删除须 await batchDeleteTimeline')
  c.ok(/await armDeleteScrollFix\(ids\)/.test(bulk), '批量删除须在退出选择态/刷新前 armDeleteScrollFix')
  const iBulkArm = bulk.indexOf('await armDeleteScrollFix')
  const iBulkExit = bulk.indexOf('sel.exit()')
  const iBulkLoad = bulk.indexOf('load(subjectFilter')
  c.ok(iBulkArm > 0 && iBulkExit > iBulkArm && iBulkLoad > iBulkExit, '批量顺序：删除 → 快照 arm → sel.exit() → load')

  // 闭环写回
  const effStart = r.indexOf('const fix = deleteScrollFixRef.current')
  const eff = r.slice(effStart, r.indexOf('}, [inbox])', effStart))
  c.ok(/function writeAndVerify\(target: number\) \{[\s\S]{0,260}setScrollTop\(target <= 0 \? 1 : target - 1\)[\s\S]{0,260}setScrollTop\(target\)/.test(eff),
    '写回须双帧（目标 0 也先跳 1 再回 0），否则受控同值不触发滚动')
  c.ok(/targetFromAnchor\(actual, anchorTop - svTop, cur\.anchorOffset\)/.test(eff), '有锚点须按锚点视觉偏移回算目标')
  c.ok(/decideScrollFix\(actual, target, cur\.stable, cur\.tries\)/.test(eff), '每轮校验须走 decideScrollFix')
  c.ok(/decision === 'done'[\s\S]{0,220}pending = false/.test(eff), 'done 时清 pending 收工')
  c.ok(/decision === 'stay'[\s\S]{0,80}stable \+= 1/.test(eff), 'stay 时累加稳定轮数')
  c.ok(/tries \+= 1[\s\S]{0,80}writeAndVerify\(target\)/.test(eff), '偏离时累加 tries 并重写')
  c.ok(/const isStale = \(\) => \{[\s\S]{0,120}cur\.seq !== seq \|\| !cur\.pending/.test(eff), '闭环须有 seq/pending 守卫防过期覆写')

  // 真根因修复：onScroll 防抖同步受控 scrollTop state
  const scroll = r.slice(r.indexOf('onScroll={(e) => {'), r.indexOf("onScrollToLower={() => { void loadMoreInbox() }}"))
  c.ok(/scrollRef\.current = v/.test(scroll), 'onScroll 仍须持续写 scrollRef')
  c.ok(/scrollSyncTimerRef\.current = setTimeout\(\(\) => \{[\s\S]{0,360}setScrollTop\(\(prev\) => \(Math\.abs\(prev - cur\) < 0\.5 \? prev : cur\)\)/.test(scroll),
    'onScroll 须防抖把原生位置同步回受控 scrollTop state（真根因修复）')
  c.ok(/if \(deleteScrollFixRef\.current\.pending\) return/.test(scroll), '程序写回（pending）期间不得被滚动同步覆盖')
  c.ok(/const scrollSyncTimerRef = useRef<ReturnType<typeof setTimeout> \| null>\(null\)/.test(r), '须有同步防抖计时器 ref')
  c.ok(/if \(scrollSyncTimerRef\.current\) \{ clearTimeout\(scrollSyncTimerRef\.current\); scrollSyncTimerRef\.current = null \}/.test(r),
    '卸载须清同步防抖计时器')

  // 用户触摸 / 离开页面立即让步
  const touch = r.slice(r.indexOf('onTouchStart={() => {'), r.indexOf('onScroll={(e) => {'))
  c.ok(/if \(deleteScrollFixRef\.current\.pending\) deleteScrollFixRef\.current\.pending = false/.test(touch),
    'onTouchStart 须取消 pending（用户一碰就让步）')
  const hide = r.slice(r.indexOf('useDidHide('), r.indexOf('useDidHide(') + 900)
  c.ok(/deleteScrollFixRef\.current\.pending = false/.test(hide), 'useDidHide 须取消 pending')
  c.ok(/Date\.now\(\) - fix\.armedAt > 8000/.test(eff), '闭环须有过期保险（8 秒）')
  c.ok(/8000\)/.test(arm), 'arm 须挂 8 秒过期定时器')

  // 旧补丁彻底移除 + 无调试日志残留
  c.ok(!/measureDeletedHeight/.test(r), '旧 measureDeletedHeight 补丁须移除')
  c.ok(!/px:.*pending: true/.test(r), '旧 { px, pending } 补偿结构须移除')
  c.ok(!/console\.log\('\[D289/.test(read(INDEX)), '不得残留 D289 调试日志')
})

m.test('A2 复习本页同根因预防：受控 scrollTop 同样跟随用户滚动', (c) => {
  const s = code(SUBJECT)
  c.ok(/const scrollSyncTimerRef = useRef<ReturnType<typeof setTimeout> \| null>\(null\)/.test(s), '复习本页须有同步防抖 ref')
  const i = s.indexOf('onScroll={(e) => {')
  const blk = s.slice(i, i + 900)
  c.ok(/scrollRef\.current = v/.test(blk) && /setScrollTop\(\(prev\) => \(Math\.abs\(prev - cur\) < 0\.5 \? prev : cur\)\)/.test(blk),
    '复习本页 onScroll 须防抖同步 scrollTop state（与首页同根因）')
  c.ok(!/console\.log\('\[D289/.test(read(SUBJECT)), '复习本页不得残留 D289 调试日志')
})

m.test('B1 planDeleteScroll 真值表：只扣视口上沿之上的被删项（含间距/首项/半遮挡/钳 0/锚点）', (c) => {
  const h = loadPure()
  c.ok(typeof h.planDeleteScroll === 'function' && typeof h.targetFromAnchor === 'function' && typeof h.decideScrollFix === 'function',
    '纯函数模块须导出 planDeleteScroll / targetFromAnchor / decideScrollFix')
  c.eq(h.LIST_ITEM_GAP_PX, 12, '卡片间距须为 12px（space-y-3 = 0.75rem，非旧代码的 8）')

  // 列表：A/B/C/D 四张（间距 12）
  const rects = [
    { id: 'A', top: 100, height: 188.6 },
    { id: 'B', top: 300.6, height: 188.6 },
    { id: 'C', top: 501.2, height: 188.6 },
    { id: 'D', top: 701.8, height: 188.6 },
  ]

  // 删可见项：不扣高度，保持原 scrollTop，不锚定
  const p1 = h.planDeleteScroll({ scrollTop: 150, viewportTop: 0, rects, deletingIds: ['A'] })
  c.eq(p1.removedAbovePx, 0, '删可见项不扣高度')
  c.eq(p1.fallbackTarget, 150, '删可见项保持原 scrollTop')
  c.eq(p1.anchorId, null, '删可见项不锚定')

  // 删视口下方项：不扣、保持
  const p2 = h.planDeleteScroll({ scrollTop: 150, viewportTop: 0, rects, deletingIds: ['D'] })
  c.eq(p2.removedAbovePx, 0, '删下方项不扣高度')
  c.eq(p2.fallbackTarget, 150, '删下方项保持原 scrollTop')

  // 删上方项（非首项）：扣 height + gap = 200.6；锚定第一条幸存可见项 D
  const p3 = h.planDeleteScroll({
    scrollTop: 600, viewportTop: 0,
    rects: [
      { id: 'A', top: -500, height: 200 },
      { id: 'B', top: -288, height: 200 },
      { id: 'C', top: -76, height: 200 },
      { id: 'D', top: 136, height: 200 },
    ],
    deletingIds: ['C'],
  })
  c.eq(p3.removedAbovePx, 212, '删上方非首项须扣 height+gap(12)')
  c.eq(p3.fallbackTarget, 388, 'fallbackTarget = round(600-212)')
  c.eq(p3.anchorId, 'D', '锚点 = 删除前视口上沿起第一条幸存项')
  c.eq(p3.anchorOffset, 136, 'anchorOffset = 锚定项删除前视觉偏移')

  // 删列表首项（i===0 无上间距）：只扣 height
  const p4 = h.planDeleteScroll({
    scrollTop: 600, viewportTop: 0,
    rects: [
      { id: 'A', top: -500, height: 200 },
      { id: 'B', top: -288, height: 200 },
      { id: 'C', top: 112, height: 200 },
    ],
    deletingIds: ['A'],
  })
  c.eq(p4.removedAbovePx, 200, '首项无上间距：只扣高度')
  c.eq(p4.fallbackTarget, 400, '首项上方被删：fallback = 600-200')
  c.eq(p4.anchorId, 'C', '锚定视口上沿起第一条幸存项 C')
  c.eq(p4.anchorOffset, 112, 'anchorOffset = 112-0')

  // 批量多选：上方两条一起删
  const p5 = h.planDeleteScroll({
    scrollTop: 600, viewportTop: 0,
    rects: [
      { id: 'A', top: -500, height: 200 },
      { id: 'B', top: -288, height: 200 },
      { id: 'C', top: -76, height: 200 },
      { id: 'D', top: 136, height: 200 },
    ],
    deletingIds: ['A', 'B'],
  })
  c.eq(p5.removedAbovePx, 412, '批量删上方首项+次项 = 200 + (200+12)')
  c.eq(p5.fallbackTarget, 188, '批量删上方两项 fallback = 600-412')
  c.eq(p5.anchorId, 'D', '批量删后第一条幸存可见项 D 作锚点')
  c.eq(p5.anchorOffset, 136, 'anchorOffset = 136-0')

  // 半遮挡（卡片被视口上沿切了一半，top < viewportTop）：算「上方」扣整高
  const p6 = h.planDeleteScroll({
    scrollTop: 550, viewportTop: 0,
    rects: [
      { id: 'A', top: -24.1, height: 188.6 },
      { id: 'B', top: 176.5, height: 188.6 },
    ],
    deletingIds: ['A'],
  })
  c.eq(p6.removedAbovePx, 188.6, '半遮挡在视口上沿之上的被删项按上方扣高度（首项无上间距不扣 gap）')
  c.eq(p6.fallbackTarget, 361, '半遮挡删除 fallback = round(550-188.6)')
  c.eq(p6.anchorId, 'B', '半遮挡删除锚定 B')
  c.eq(p6.anchorOffset, 176.5, 'anchorOffset = 176.5-0')

  // 视口容器 top 非 0（滚动区不在屏幕顶端）
  const p7 = h.planDeleteScroll({
    scrollTop: 600, viewportTop: 100,
    rects: [
      { id: 'A', top: 50, height: 200 },
      { id: 'B', top: 262, height: 200 },
    ],
    deletingIds: ['A'],
  })
  c.eq(p7.removedAbovePx, 200, '视口 top=100 时 rect.top=50 属于上方')
  c.eq(p7.fallbackTarget, 400, '视口非 0 时 fallback 同步扣减')
  c.eq(p7.anchorId, 'B', '锚定 B')
  c.eq(p7.anchorOffset, 162, 'anchorOffset = 262-100')

  // 恰好贴视口上沿 (top === viewportTop) 不算上方 → 不扣
  const p8 = h.planDeleteScroll({
    scrollTop: 600, viewportTop: 0,
    rects: [
      { id: 'A', top: 0, height: 200 },
      { id: 'B', top: 212, height: 200 },
    ],
    deletingIds: ['A'],
  })
  c.eq(p8.removedAbovePx, 0, '紧贴视口上沿的卡片不算上方（top>=viewportTop）')
  c.eq(p8.fallbackTarget, 600, '保持原 scrollTop')
  c.eq(p8.anchorId, null, '不锚定')

  // 自定义间距
  const p9 = h.planDeleteScroll({
    scrollTop: 600, viewportTop: 0, gap: 8,
    rects: [
      { id: 'A', top: -400, height: 100 },
      { id: 'B', top: -292, height: 100 },
      { id: 'C', top: -184, height: 100 },
    ],
    deletingIds: ['B'],
  })
  c.eq(p9.removedAbovePx, 108, 'gap 参数生效（100+8）')
  c.eq(p9.fallbackTarget, 492, 'fallback 随 gap 变化')

  // 钳 0（scrollTop 小于上方被删总高）
  const p10 = h.planDeleteScroll({
    scrollTop: 100, viewportTop: 0,
    rects: [
      { id: 'A', top: -300, height: 300 },
      { id: 'B', top: 12, height: 200 },
    ],
    deletingIds: ['A'],
  })
  c.eq(p10.fallbackTarget, 0, '目标不得为负（钳 0）')

  // 缺 rect / 无效 rect 跳过；无 rect 不崩
  const p11 = h.planDeleteScroll({
    scrollTop: 300, viewportTop: 0,
    rects: [
      { id: 'A', top: -100, height: 200 },
      { id: 'B', top: Number.NaN, height: 200 },
      { id: 'C', top: 300, height: 0 },
    ],
    deletingIds: ['B'],
  })
  c.eq(p11.removedAbovePx, 0, '无效 rect（NaN top / height 0）跳过不计')
  c.eq(p11.fallbackTarget, 300, '无效项不影响 fallback')
  const p12 = h.planDeleteScroll({ scrollTop: 300, viewportTop: 0, rects: [], deletingIds: ['X'] })
  c.eq(p12.fallbackTarget, 300, '缺 rect 列表时退回保持 scrollTop')
  c.eq(p12.anchorId, null, '缺 rect 不锚定')
})

m.test('B2 targetFromAnchor / decideScrollFix 真值表', (c) => {
  const h = loadPure()

  // targetFromAnchor：按锚点当前偏移与删除前偏移的差回算目标
  c.eq(h.targetFromAnchor(861, 18.6, 18.6), 861, '锚点偏移未变：目标不变')
  c.eq(h.targetFromAnchor(861, 50, 18.6), 892, '锚点下移 31.4：目标 +31.4')
  c.eq(h.targetFromAnchor(861, 10, 18.6), 852, '锚点上移 8.6：目标 -8.6')
  c.eq(h.targetFromAnchor(0, 100, 20), 80, '锚点当前偏移 100、删除前 20：目标 80')
  c.eq(h.targetFromAnchor(10, 0, 100), 0, '回算结果不得为负（钳 0）')
  c.eq(h.targetFromAnchor(123.4, Number.NaN, 20), 123, 'anchor 当前值无效时退回 base')
  c.eq(h.targetFromAnchor(Number.NaN, 1, 2), 0, 'base 无效时钳 0')

  // decideScrollFix：容差/连续稳定/重写/收工
  c.eq(h.SCROLL_FIX_TOLERANCE_PX, 2, '容差 2px')
  c.eq(h.SCROLL_FIX_STABLE_ROUNDS, 2, '连续稳定 2 轮才收工')
  c.eq(h.SCROLL_FIX_MAX_TRIES, 6, '最多重写 6 次')
  c.eq(h.decideScrollFix(150, 150, 0, 0), 'stay', '在容差内第 1 轮 → stay（再校验一轮防重置晚到）')
  c.eq(h.decideScrollFix(150, 150, 1, 0), 'done', '在容差内第 2 轮 → done 收工')
  c.eq(h.decideScrollFix(150, 151.9, 0, 0), 'stay', '容差 2px 内算到位')
  c.eq(h.decideScrollFix(150, 152.5, 0, 0), 'write', '偏离超容差 → 重写')
  c.eq(h.decideScrollFix(0, 150, 0, 0), 'write', '被重置 0 → 重写目标 150')
  c.eq(h.decideScrollFix(0, 150, 0, 6), 'done', '重写次数用尽 → 收工（不跟用户抢）')
  c.eq(h.decideScrollFix(150, 150, 0, 6), 'done', '次数用尽但已在容差内 → done')
  c.eq(h.decideScrollFix(Number.NaN, 150, 0, 0), 'write', '原生 scrollTop 读不到按偏离处理')
  c.eq(h.decideScrollFix(Number.NaN, 150, 0, 6), 'done', '读不到且次数用尽 → done')
})

m.test('C1 台账与文档：P-130 / D-289 / 报告 / 规则 04 / MEMORY', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '缺少提案 P-130')
  if (fs.existsSync(path.join(ROOT, PROPOSAL))) {
    const p = read(PROPOSAL)
    c.ok(/提案号：\s*P-130/.test(p), 'P-130 须含提案号')
    c.ok(/状态：\s*已实施/.test(p), 'P-130 状态须为已实施')
    c.ok(/关联决策：\s*D-289/.test(p), 'P-130 须关联 D-289')
  }
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), '缺少 D-289 报告')
  if (fs.existsSync(path.join(ROOT, REPORT))) {
    const rep = read(REPORT)
    c.ok(/list-scroll-fix/.test(rep) && /planDeleteScroll/.test(rep) && /未真机/.test(rep) && /模拟器/.test(rep),
      'D-289 报告须含 list-scroll-fix/planDeleteScroll/模拟器实测/未真机标注')
  }
  const dec = read(DECISION)
  c.ok(/^## D-289/m.test(dec), 'decision-log 须有 D-289 条目')
  const i = dec.indexOf('## D-289')
  const sec = i >= 0 ? dec.slice(i, i + 6000) : ''
  c.ok(/planDeleteScroll/.test(sec) && /scrollTop/.test(sec) && /未真机/.test(sec),
    'D-289 决策须记录 planDeleteScroll/受控 scrollTop 根因/未真机标注')
  c.ok(read(RULE04).includes('D-289'), '规则 04 须记录 D-289')
  c.ok(read(MEMORY).includes('D-289'), 'MEMORY.md 须记录 D-289')
})

export default m
