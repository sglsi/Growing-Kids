// 模块 185：D-271 最近题目分页「46/47 加载更多失败」+ 汇总手动勾选导出「没有可打印项」
//
// ── 触发（思傅 2026-12-17 真机续报）──────────────────────────────────────────
//   ①「题目列表划动到最下后，显示『加载更多失败，请重试』，最下面有一行显示为
//      『上拉或点这里加载更多（46/47）』，应该是最后一个未成功加载」
//   ②「勾选复习本中的题目，进行导出操作时，当前显示『勾选的内容没有可打印项』，不能导出」
//
// ── 根因（生产实证）─────────────────────────────────────────────────────────
//   ① 生产日志：`GET /api/timeline?scope=recent&grade=9&page=4&page_size=20` 500
//      "Requested range not satisfiable"（PostgREST 416）。
//      生产大量题目的 created_at 完全相同（批量导入同一毫秒）；TimelineService.list 只按
//      `created_at desc` 排序、无 tie-break ⇒ 每页独立查询时并列行顺序可变，相邻页出现重复行
//      被前端按 id 去重 ⇒ 第 3 页只新增 6 条（累计 46），total 仍 47 ⇒ 底部继续显示
//      (46/47)、上拉请求 page=4 越界 ⇒ 416 → 前端 toast「加载更多失败，请重试」死循环。
//   ② 汇总手动模式（summary/index.tsx）：
//      a) 挂载首帧 effect 先按条件预览一次（manualIds=null），useDidShow 再把 pendingIds
//         塞入触发第二次预览；两次 preview 并发且无序号守卫，迟到的条件空结果覆盖手动结果
//         ⇒ questions=[] ⇒ handleExport 命中 `!questions.length` 报「勾选的内容没有可打印项」；
//      b) 手动分支仍先发 fetchTimeline(scope=recent, subjectId=activeSubject, pageSize=100)，
//         一次请求失败/慢会把整段预览 catch 成空；缺项补详情用 Promise.all 全并发无重试；
//      c) 预览 loading 期间导出按钮仍可点，questions 尚为空也会报同一句误导文案。
//
// ── 修复（D-271）────────────────────────────────────────────────────────────
//   A 后端 timeline.service.ts：
//     - recent/review 两种排序都追加 `.order('id', { ascending: false })` 稳定 tie-break；
//     - range 返回 416/PGRST103（Requested range not satisfiable）不再 throw 500，
//       回查真实总数并返回 `{ rows: [], total }`，客户端可正常收尾。
//   B 首页 index.tsx loadMoreInbox：新增 inboxRef 取最新已渲染列表；本页无新增（空页/全重复）
//     时把 inboxTotal 收敛为已加载条数（切「已经到底啦」），不再反复请求越界页。
//   C 汇总 summary/index.tsx：
//     - manualIds 初始 state 同步读取 pendingIds + 挂载即清缓存（不再先跑条件预览）；
//     - preview 加 previewSeqRef 序号守卫（过期响应不写 questions/loading）；
//     - 手动分支不再发 fetchTimeline：用 recent 缓存铺底 + 缺项按 id 补详情（并发 6、失败重试 1 次、
//       保持勾选顺序），部分失败提示「有 N 条暂未加载」；
//     - handleExport 在 loading 时提示「题目还在加载，请稍候」，导出按钮 loading 期间禁用。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 后端：两分支排序均有 id desc tie-break
//   A2 后端：416/PGRST103 兜底 count 回查，不抛 500
//   B1 首页：loadMoreInbox 空页/全重复收敛 total，保留序号守卫与去重
//   C1 汇总：manualIds 同步初始化 + seq 守卫 + 手动分支无 fetchTimeline + 限并发重试
//   C2 汇总：loading 期间禁止/提示导出，不再误报「勾选的内容没有可打印项」
//   D1 台账 D-271 + 提案 P-112 + 报告在场（含未真机口径）

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M185', 'D-271 最近题目分页越界与并列排序 + 汇总手动勾选导出修复')

const ROOT = path.resolve(process.cwd(), '..')
const TL = 'server/src/timeline/timeline.service.ts'
const INDEX = 'src/pages/index/index.tsx'
const HOOK = 'src/lib/use-inbox-list.ts'
const SUMMARY = 'src/pages/summary/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-112-最近题目分页越界与汇总手动勾选导出修复-D271.md'
const REPORT = 'docs/reports/最近题目分页越界与汇总手动勾选导出修复-D271-20261217.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

function fnBody(src, name) {
  const i = src.indexOf(`const ${name} = `)
  if (i < 0) return ''
  const rest = src.slice(i)
  // 截到下一个顶层「const xxx = 」或文件尾（简单截 6500 字符，足够覆盖当前函数）
  return rest.slice(0, 6500)
}

m.test('A1 后端：recent/review 分页排序都补 id desc 稳定 tie-break', (c) => {
  const s = read(TL)
  const runIdx = s.indexOf('const runList = async')
  c.ok(runIdx > 0, '缺少 runList 分页查询')
  const fn = s.slice(runIdx, runIdx + 4200)
  const orderId = fn.match(/\.order\('id',\s*\{\s*ascending:\s*false\s*\}\)/g) || []
  c.ok(orderId.length >= 2, `recent 与 review 两个排序分支都必须加 .order('id', { ascending: false })（当前 ${orderId.length} 处）`)
  c.ok(/\.order\('next_review_at',\s*\{\s*ascending:\s*true\s*\}\)[\s\S]{0,200}\.order\('added_to_review_at',\s*\{\s*ascending:\s*false\s*\}\)[\s\S]{0,160}\.order\('id',\s*\{\s*ascending:\s*false\s*\}\)/.test(fn),
    'review 默认排序：next_review_at asc → added_to_review_at desc → id desc')
  c.ok(/const orderField = scope === 'review' \? 'added_to_review_at' : 'created_at'[\s\S]{0,160}\.order\(orderField,\s*\{\s*ascending:\s*false\s*\}\)[\s\S]{0,160}\.order\('id',\s*\{\s*ascending:\s*false\s*\}\)/.test(fn),
    'recent / review(added) 排序：时间列 desc → id desc')
})

m.test('A2 后端：range 越界 416/PGRST103 返回空页 + 真实总数，不再抛 500', (c) => {
  const s = read(TL)
  c.ok(/PGRST103/.test(s) && /\/range not satisfiable\/i\.test\(msg\)/.test(s),
    '必须识别 PostgREST 的 PGRST103 与 "Requested range not satisfiable"')
  c.ok(/code === 'PGRST103' \|\| \/range not satisfiable\/i\.test\(msg\)/.test(s),
    '416 判定必须同时覆盖 error.code 与 error.message')
  c.ok(/select\('id',\s*\{\s*count:\s*'exact',\s*head:\s*true\s*\}\)/.test(s),
    '越界兜底必须用 count-only 查询回查真实总数')
  c.ok(/return \{ rows: \[\], total: realCount \|\| 0 \}/.test(s),
    '越界页必须返回空列表 + 真实总数（而不是 throw 500）')
  c.ok(/throw new Error\(msg\)/.test(s), '非 416 错误仍要正常抛出，不能吞错')
})

// D-309：B1 改查共享 use-inbox-list.ts 的 loadMore（itemsRef 最新列表 / id 去重 / 空页收敛 setTotalState(prev.length) / 序号守卫 / 页号推进），首页仅断言委托调用。
m.test('B1 首页：loadMoreInbox 本页无新增时收敛 inboxTotal，不再停在 (n/n+1)', (c) => {
  const s = stripComments(read(INDEX))
  c.ok(/const inboxRef = inboxList\.itemsRef/.test(s), '必须取共享 hook 的 itemsRef 记录最新已渲染列表')
  const fn = fnBody(s, 'loadMoreInbox')
  c.ok(!!fn && /inboxList\.loadMore\(\(page\) => fetchTimeline\(/.test(fn), '首页 loadMoreInbox 须委托 inboxList.loadMore 并注入 scope/filters')
  const hook = stripComments(read(HOOK))
  c.ok(/const itemsRef = useRef<T\[\]>\(\[\]\)/.test(hook), '共享 hook 必须有 itemsRef 记录最新已渲染列表')
  const hm = fnBody(hook, 'loadMore')
  c.ok(!!hm, '共享 hook 缺少 loadMore')
  if (!hm) return
  c.ok(/const prev = itemsRef\.current/.test(hm), '追加前必须取最新已加载列表')
  c.ok(/const seen = new Set\(prev\.map\(\(x\) => x\.id\)\)/.test(hm) && /const fresh = res\.list\.filter\(\(x\) => !seen\.has\(x\.id\)\)/.test(hm),
    '必须按 id 去重后得到本页新增（M182 同口径）')
  c.ok(/if \(!fresh\.length\) \{[\s\S]{0,260}setTotalState\(prev\.length\)[\s\S]{0,80}return/.test(hm),
    '🔴 D-271：空页/全部重复时把 total 收敛到已加载条数（底部切「已经到底啦」，不再反复请求越界页）')
  c.ok(/if \(seq !== seqRef\.current\) return/.test(hm), '序号守卫保留')
  c.ok(/pageRef\.current = nextPage/.test(hm) && /setTotalState\(res\.total\)/.test(hm),
    '正常新增页仍要更新 total 与页号')
})

m.test('C1 汇总：manualIds 同步初始化 + preview 序号守卫 + 手动分支不再发列表请求', (c) => {
  const raw = read(SUMMARY)
  const s = stripComments(raw)
  c.ok(/useState<string\[\] \| null>\(\(\) => \{[\s\S]{0,220}cacheGet<string\[\]>\('summary:pendingIds'\)/.test(s),
    '🔴 D-271：manualIds 初始 state 必须同步读取 pendingIds（首帧就进入手动模式，避免先跑条件预览）')
  c.ok(/const previewSeqRef = useRef\(0\)/.test(s), '必须有 previewSeqRef 序号守卫')
  c.ok(/const seq = \+\+previewSeqRef\.current/.test(s), 'preview 开始必须取序号')
  c.ok((s.match(/seq !== previewSeqRef\.current/g) || []).length >= 3,
    '过期响应不得写 questions/loading（多处 await 后都要比对序号）')
  c.ok(/if \(seq === previewSeqRef\.current\) setLoading\(false\)/.test(s),
    'finally 只在最新请求上解除 loading')
  const i = raw.indexOf('if (manualIds) {')
  const j = raw.indexOf('// 数据源为 timeline', i)
  c.ok(i > 0 && j > i, '找不到手动分支范围')
  if (i > 0 && j > i) {
    const manual = raw.slice(i, j)
    c.ok(!/fetchTimeline\(/.test(manual), '🔴 D-271：手动分支不得再调用 fetchTimeline（列表请求失败/慢会拖空勾选预览）')
    c.ok(/const missing = manualIds\.filter/.test(manual), '缺项仍按 id 补详情')
    c.ok(/fetchTimelineDetail\(id\)/.test(manual) && /manualIds\.map\(\(id\) => byId\.get\(id\)\)/.test(manual),
      '详情补齐与勾选顺序保持（M101 同口径）')
    c.ok(/Math\.min\(6, missing\.length\)/.test(manual), '补详情必须限并发 6（避免真机连接排队超时）')
    c.ok(/attempt < 2/.test(manual) && /for \(let attempt = 0; attempt < 2; attempt\+\+\)/.test(manual),
      '单条补详情失败要重试 1 次')
    c.ok(/if \(list\.length < manualIds\.length\)/.test(manual), '部分未加载要提示条数')
  }
  c.ok(/useEffect\(\(\) => \{ cacheDel\('summary:pendingIds'\) \}, \[\]\)/.test(s),
    '挂载后清掉 pendingIds，防直接打开汇总页误用旧勾选')
  c.ok(/manualIds\.join\(','\) !== pending\.join\(','\)/.test(s),
    'useDidShow 读到同一批 ids 不应重复 set 触发第二轮预览')
})

m.test('C2 汇总：loading 期间导出按钮禁用/给出明确提示，不再误报「没有可打印项」', (c) => {
  const s = stripComments(read(SUMMARY))
  const fn = fnBody(s, 'handleExport')
  c.ok(/if \(loading\) \{[\s\S]{0,160}题目还在加载，请稍候/.test(fn),
    '🔴 handleExport 必须先判 loading，提示「题目还在加载，请稍候」')
  const loadIdx = fn.indexOf('if (loading)')
  const emptyIdx = fn.indexOf('勾选的内容没有可打印项')
  c.ok(loadIdx > 0 && emptyIdx > loadIdx, 'loading 判断必须在「勾选的内容没有可打印项」之前')
  c.ok(/disabled=\{exporting \|\| loading\}/.test(s), '导出按钮 loading 期间必须禁用')
  c.ok(/loading \? '题目加载中…'/.test(s), '按钮文案 loading 时给出可见状态')
})

m.test('D1 台账 D-271 + 提案 P-112 + 报告在场（含未真机口径）', (c) => {
  const d = read(DECISION)
  const sec = d.slice(d.indexOf('## D-271'))
  c.ok(d.indexOf('## D-271') > 0, 'decision-log.md 缺 D-271 条目')
  c.ok(/46\/47/.test(sec) && /Requested range not satisfiable/.test(sec),
    'D-271 必须记录真机现象与 416 根因')
  c.ok(/id.*tie-break|id desc|\.order\('id'/.test(sec), 'D-271 必须记录稳定排序修复')
  c.ok(/M185/.test(sec), 'D-271 必须登记门禁 M185')
  c.ok(/未真机|未验收/.test(sec), 'D-271 必须写清真机验收状态')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
})

export default m
