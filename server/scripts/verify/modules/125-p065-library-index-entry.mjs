// 模块 125：P-065 / D-172 资料「建立索引」入口 + 符号常用阈值下调
//
// 背景（思傅 2026-11-28）：
//   「上传 pdf 后提示内容还没有文字索引，暂不能按内容搜索，但没有发现进行文字索引的功能按键，请增加」
//   「插 1 个、2 个符号时也支持多出我常用」
//
// 本模块锁三件事：
//   A. 后端单条索引接口的状态机：什么时候同步抽文字层、什么时候只排队、什么时候什么都不做；
//   B. 前端入口只在真能推进时出现，且每种结果说的话不一样（不许把「排队」说成「正在识别」）；
//   C. 符号「我常用」阈值＝1（1 个、2 个都要出现），0 个不出现。
//
// 🔴 不宣称任何检索效果；只锁「有出口」「不撒谎」「不白烧配额」三条。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M125', 'P-065 资料建立索引入口 / 符号阈值下调')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const code = (f) => read(f)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n')

async function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(rel), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-m125-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href)
}

// ────────────────────────────────────────────────────────────
// A. 后端：单条索引接口
// ────────────────────────────────────────────────────────────

m.test('A1 有单条入口，且不与批量补抽互相顶替', (c) => {
  const ctrl = code('server/src/library/library.controller.ts')
  c.ok(/@Post\(':id\/index-text'\)/.test(ctrl), '须有单条索引路由（用户按的那一下要带 docId）')
  c.ok(/await this\.libraryService\.reindexOne\(userId, id\)/.test(ctrl), '路由须调 reindexOne')

  const svc = code('server/src/library/library.service.ts')
  c.ok(/@Post\('index-text'\)/.test(ctrl) && /reindexText\(userId, \{/.test(ctrl),
    '批量补抽（运维补历史存量）必须保留，不能被单条入口改掉')
  c.ok(/async reindexOne\(userId: string, docId: string\)/.test(svc), 'service 须有 reindexOne')
  // 越权与误删：三个条件缺一不可
  c.ok(/\.eq\('user_id', userId\)\s*\.eq\('id', docId\)\s*\.is\('deleted_at', null\)/.test(svc),
    '🔴 查这条资料必须同时限定 user_id、id、未删除（无 RLS，漏一个就越权）')
  c.ok(/throw new NotFoundException\('资料不存在或已删除'\)/.test(svc), '查不到要给 404，不能静默成功')
})

m.test('A2 状态机：文字层同步抽，扫描件/图片只排队，已索引不重跑', (c) => {
  const svc = code('server/src/library/library.service.ts')

  c.ok(/if \(doc\.ocr_status === 'indexed'\) \{\s*return \{ status: 'already'/.test(svc),
    '已索引（含 reviewed）须直接返回 already：重跑会覆盖可信文本、白烧识别配额')
  c.ok(/if \(isImage\) \{[\s\S]{0,160}enqueueOcrIfEnabled/.test(svc),
    '图片没有文字层可抽，须直接入队（不能先去跑 indexText 白等）')
  c.ok(/if \(!TEXT_EXTS\.has\(ext\)\) \{\s*return \{ status: 'skipped'/.test(svc),
    '不支持的格式要如实回 skipped')
  c.ok(/const st = await this\.indexText\(userId, docId, doc\.file_key, doc\.name/.test(svc),
    '有文字层的类型须真的去抽（而不是只入队）')
  c.ok(/if \(st === 'ok'\) return \{ status: 'ok'/.test(svc), '抽到正文即 ok（当场能搜）')
  c.ok(/if \(st === 'none'\) \{[\s\S]{0,120}isPdf \? await this\.enqueueOcrIfEnabled/.test(svc),
    '确认无文字层的 PDF 才转 OCR（其它类型转了也白跑）')
  c.ok(/return \{ status: 'pending', ocr_queued: false/.test(svc),
    '抽取环境失败（pending）不能假装已排队：重试有意义，但排队等一夜也不会有结果')

  // 队列关掉时不许说「已排队」
  c.ok(/private async enqueueOcrIfEnabled[\s\S]{0,120}if \(!OCR_INDEX_ENABLED\) return false/.test(svc),
    '🔴 队列开关关闭时须返回 false，由调用方改说「没有可抽的文字」，不能给假承诺')
  c.ok(/queued \? 'queued' : 'none'/.test(svc), '入队失败必须落成 none，不是 queued')

  // 窗口文案来自 env，不在前端写死
  c.ok(/LIBRARY_OCR_WINDOW_START/.test(svc) && /LIBRARY_OCR_WINDOW_END/.test(svc),
    'OCR 窗口须读与 worker 同一组 env（否则用户看到的「今晚几点」是假的）')
  c.ok(/padStart\(2, '0'\)/.test(svc), '窗口小时须补零（6 点不能显示成 6:00 与 22:00 混排）')
})

// ────────────────────────────────────────────────────────────
// B. 纯函数：入口判定与文案
// ────────────────────────────────────────────────────────────

m.test('B1 入口判定：只对真能推进的资料给按钮', async (c) => {
  const { canBuildIndex } = await loadTs('src/utils/library-index-entry.ts', 'entry')

  c.eq(canBuildIndex({ name: '导数练习.pdf' }), true, 'PDF（无 mime）也要能建')
  c.eq(canBuildIndex({ name: '导数练习.PDF', mime_type: 'application/pdf' }), true, '大写扩展名同样识别')
  c.eq(canBuildIndex({ name: '讲义.docx' }), true, 'Word 能建')
  c.eq(canBuildIndex({ name: '笔记.txt' }), true, 'TXT 能建')
  c.eq(canBuildIndex({ name: '截图', mime_type: 'image/png' }), true, '图片能建（走 OCR 队列）')
  c.eq(canBuildIndex({ name: '截图', mime_type: 'IMAGE/JPEG' }), true, 'mime 大小写不敏感')

  c.eq(canBuildIndex({ name: '成绩单.xlsx' }), false, '表格不支持按内容搜，给按钮只会回 skipped（等于骗人）')
  c.eq(canBuildIndex({ name: '无扩展名' }), false, '判不出类型就不给，不猜')
  c.eq(canBuildIndex({ name: 'a.pdf', text_status: 'ok' }), false, '已有正文再点也不会变，不给')
  c.eq(canBuildIndex({ name: 'a.pdf', text_status: 'OK' }), false, '状态大小写要归一化（后端可能回大写）')
  c.eq(canBuildIndex({ name: 'a.jpg', ocr_status: 'indexed', ocr_source: 'reviewed' }), false,
    '用户校对过的可信层，不能给「重新机器识别」的按钮')
  c.eq(canBuildIndex({ name: 'a.jpg', ocr_status: 'indexed', ocr_source: 'machine' }), false,
    '机器索引也算已能搜，给按钮等于让人白点')
  c.eq(canBuildIndex({ name: 'a.jpg', ocr_status: 'failed' }), true, '识别失败要给重试出口')
  c.eq(canBuildIndex({ name: 'a.pdf', text_status: 'too_big' }), false,
    '已判「文件过大」的不能给按钮：重试还是同一堵墙')
  c.eq(canBuildIndex({ name: 'a.doc', mime_type: 'application/msword', text_status: 'skipped' }), false,
    '已判「格式不支持」的不能给按钮')
  c.eq(canBuildIndex({ name: 'a.pdf', text_status: 'pending' }), true, 'pending（历史存量/环境失败）正是要给的场景')
})

m.test('B2 每种结果说不一样的话，且不承诺「正在识别」', async (c) => {
  const { describeIndexOutcome } = await loadTs('src/utils/library-index-entry.ts', 'entry')

  const ok = describeIndexOutcome('ok', '22:00–06:00')
  c.ok(/已建立文字索引/.test(ok.toast), '抽成功要说「现在能搜了」')
  c.eq(ok.detail, null, '成功不必弹层打断')

  const queued = describeIndexOutcome('queued', '22:00–06:00')
  c.ok(/22:00–06:00/.test(queued.detail || ''), '排队必须说清具体窗口（用后端给的时间）')
  c.ok(/不用守着|明天/.test(queued.detail || ''), '要明确告诉用户不用守着刷新')
  c.ok(!/正在识别|识别中/.test(queued.toast + (queued.detail || '')),
    '🔴 不许说成「正在识别」：它其实在等夜间窗口，用户会盯半小时')

  const none = describeIndexOutcome('none', '22:00–06:00')
  c.ok(/队列未开启|只能按文件名/.test(none.detail || ''), '队列关掉时要说清「暂时只能按文件名搜」')

  const pending = describeIndexOutcome('pending', '22:00–06:00')
  c.ok(/稍后再试/.test(pending.toast), '环境失败给「稍后再试」，不给具体时间')

  c.eq(describeIndexOutcome('already', 'x').detail, null, 'already 一句 Toast 够')
  c.eq(describeIndexOutcome('too_big', 'x').detail, null, '超大文件一句 Toast 够')
  c.eq(describeIndexOutcome('skipped', 'x').detail, null, '不支持格式一句 Toast 够')

  // 全量文案过禁用词（M16 口径）
  const all = ['ok', 'queued', 'already', 'too_big', 'skipped', 'none', 'pending']
    .map((s) => explainText(describeIndexOutcome(s, '22:00–06:00')))
    .join(' ')
  c.ok(!/提分|掌握度|识别率|准确率|100%/.test(all), '⛔ 文案不得出现效果/准确率宣称')

  function explainText(v) { return v.toast + (v.detail || '') }
})

// ────────────────────────────────────────────────────────────
// C. 前端接线
// ────────────────────────────────────────────────────────────

m.test('C1 列表提示旁就有按钮，点它不会顺手打开文件', (c) => {
  const lib = code('src/pages/library/index.tsx')
  c.ok(/import \{ canBuildIndex, describeIndexOutcome \} from '@\/utils\/library-index-entry'/.test(lib),
    '判定与文案须来自纯函数层（散在 JSX 里没法测）')
  c.ok(/canBuildIndex\(d\) \? \(/.test(lib), '按钮只在能推进时渲染')
  c.ok(/建立索引/.test(lib), '按钮文案须直白：建立索引')
  c.ok(/建立中…/.test(lib), '进行中要给可见反馈，防重复点')
  c.ok(/const \[indexingId, setIndexingId\] = useState<string \| null>\(null\)/.test(lib),
    '须有单条进行中状态')

  const fn = lib.slice(lib.indexOf('const handleBuildIndex'), lib.indexOf('const handleBuildIndex') + 1800)
  c.ok(/ev\?\.stopPropagation\?\.\(\)/.test(fn),
    '🔴 卡片点击是「打开资料」，按钮必须掐掉冒泡，否则点索引会顺带打开文件')
  c.ok(/if \(indexingId\) return/.test(fn), '并发点同一条要挡住（抽取是重活）')
  c.ok(/await reindexLibraryDoc\(d\.id\)/.test(fn), '须调单条接口，不是批量补抽')
  c.ok(/describeIndexOutcome\(r\.status, r\.window\)/.test(fn), '文案须按状态分派')
  c.ok(/void load\(\{ silent: true \}\)/.test(fn), '状态变了要静默刷新（提示才会跟着改）')
  c.ok(/setIndexingId\(null\)/.test(fn), '失败/成功后都要解除进行中')

  const api = code('src/services/api.ts')
  c.ok(/url: `\/api\/library\/\$\{encodeURIComponent\(id\)\}\/index-text`/.test(api), '接口路径须与后端一致')
  c.ok(/export function reindexLibraryDoc\(id: string\)/.test(api), '须有独立封装')
  c.ok(/method: 'POST'/.test(api.slice(api.indexOf('export function reindexLibraryDoc'), api.indexOf('export function reindexLibraryDoc') + 500)),
    '须 POST（会改数据，不能 GET）')
})

m.test('C2 提示文案从「暂不能」改成「点这里就能」，失败要如实说', (c) => {
  const lib = code('src/pages/library/index.tsx')
  c.ok(/图片没有文字层，建立索引后可识别出文字供搜索/.test(lib), '图片提示要指向建立索引')
  c.ok(/扫描件没有文字层，建立索引后可识别出文字供搜索/.test(lib), '扫描件提示要指向建立索引')
  c.ok(/内容还没有文字索引，建立索引后可按内容搜/.test(lib), '兜底提示要说清下一步')
  c.ok(/这种格式不支持按内容搜索/.test(lib), '不支持的格式要直说，别让人去点')
  c.ok(/上次识别没有认出文字，可以再试一次/.test(lib), '识别失败要说「试过了」，不能继续显示「还没有索引」')
  c.ok(/ocr_status === 'failed'/.test(lib), '须有 failed 分支')

  // 后端：失败必须回写 doc 状态，否则前端永远显示 pending（「还没轮到」其实是「已放弃」）
  const svc = code('server/src/library/library-ocr-index.service.ts')
  c.ok(/if \(status === 'failed'\) \{[\s\S]{0,220}ocr_status: 'failed'/.test(svc),
    '🔴 worker 彻底失败时须把 doc 的 ocr_status 标 failed')
  c.ok(/\.or\('ocr_source\.is\.null,ocr_source\.neq\.reviewed'\)/.test(svc),
    '标记 failed 时不能盖掉用户校对过的 reviewed')
  c.ok(/点「建立索引」/.test(lib), '搜索无结果时的边界说明也要指路')
  // 旧口径不得残留：只说「暂不能」而不给出口，正是这次要修的问题
  const hintBlock = lib.slice(lib.indexOf('function contentIndexHint'), lib.indexOf('function contentIndexHint') + 900)
  c.ok(!/暂不能按内容搜索/.test(hintBlock), '⛔ 「暂不能按内容搜索」旧文案必须清掉（用户会以为没救）')
})

// ────────────────────────────────────────────────────────────
// D. 符号阈值：1 个、2 个都要出现
// ────────────────────────────────────────────────────────────

m.test('D1 「我常用」阈值＝1：插 1 个就出现，0 个不出现', async (c) => {
  const { rankSymbolUsage, bumpSymbolUsage, SYMBOL_FAV_MIN } =
    await loadTs('src/utils/symbol-usage.ts', 'symbol')

  c.eq(SYMBOL_FAV_MIN, 1, '阈值必须是 1（思傅 2026-11-28 明确要求）')
  c.eq(rankSymbolUsage([]).length, 0, '没插过不出现（页签与旧版完全一致）')

  const one = bumpSymbolUsage([], '≤', '≤', 100)
  c.eq(rankSymbolUsage(one).length, 1, '插 1 个就出现「我常用」')
  c.eq(rankSymbolUsage(one)[0].insert, '≤', '且就是刚插的那个')

  const two = bumpSymbolUsage(one, '∠', '∠', 200)
  c.eq(rankSymbolUsage(two).length, 2, '插 2 个当然也出现')
  c.eq(rankSymbolUsage(two)[0].insert, '∠', '排序仍按次数与最近使用（不因阈值下调改变）')

  const bar = code('src/components/math-symbol-bar.tsx')
  c.ok(/const fav = rankSymbolUsage\(usage\)/.test(bar), '符号栏须用同一函数取「我常用」')
  c.ok(/const \[pageKey, setPageKey\] = useState\('常用符号'\)/.test(bar),
    '默认仍停在「常用符号」：阈值降到 1 后如果默认跳到「我常用」，找别的符号反而多一步')
  c.ok(!/PAGES\[page\]/.test(bar), '⛔ 仍不许按下标取页（动态页签会跳页）')
})

// ────────────────────────────────────────────────────────────
// E. 文档口径
// ────────────────────────────────────────────────────────────

m.test('E1 手册写清「建立索引」怎么用、什么时候能好', (c) => {
  const manual = read('docs/design/GK-SRS-03-用户使用手册.md')
  c.ok(/建立索引/.test(manual), 'SRS-03 须有「建立索引」的使用说明')
  c.ok(/22:00/.test(manual) && /6:00/.test(manual), '须写明扫描件的处理时段')
  c.ok(/不用守着|第二天/.test(manual), '须说明不用守着刷新')
  c.ok(/不会展示|不外传/.test(manual), '须说明索引文本只用于自己搜、不展示')

  const srs02 = read('docs/design/GK-SRS-02-交互与视觉设计规范.md')
  c.ok(/≥1 个符号/.test(srs02), 'SRS-02 阈值口径须同步为 ≥1')
  c.ok(!/≥3 个不同符号/.test(srs02.replace(/\| v1\.3[\s\S]*$/m, '')),
    '正文不得残留 ≥3 的旧口径（变更记录里保留历史说明不算）')
})

export default m
