// 模块 182：D-268 最近题目分页 + 复习本科目筛选/搜索后失联
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-17 真机反馈两处：
//   ①「最近题目中只显示前 20 道题目，后续的题目没有打开方式」——
//     首页只发 pageSize=20 一页请求，没有页码/加载更多入口（后端本就支持 page）。
//   ②「复习本按科目显示，多次切换或搜索未搜到后，英语/语文/数学科目不能正常显示，
//     必须点『今天→自动』后才能恢复」——
//     根因 A：'auto' 时间窗锚点 latestTimestamp 是全局单一状态；切科目/换关键词后
//       resetAndLoad 仍拿上一个列表（如物理）的最新时间去算 since 当硬过滤 ⇒ 其它科目
//       整段筛空；空结果又不回写锚点 ⇒ 永久卡空，点「今天」清锚点再点「自动」才恢复。
//     根因 B：load 没有请求序号守卫（首页已有），连点科目/搜索并发时旧响应会覆盖新列表。
//     根因 C：翻页/刷新各调用点各自用 latestTimestamp 重算 since，与第 1 页实际用的 since
//       可能不一致（第 1 页不带 since、第 2 页带窗口 ⇒ 分页缺页/重复）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 首页：每页 20 + loadMoreInbox 按 page 请求 + 去重追加 + 序号守卫
//   A2 首页：上拉 onScrollToLower + 底部可点「加载更多 / 已经到底啦」入口
//   A3 首页：回到页面/写操作刷新带 pages（保住已翻页数）；换筛选/年级回第 1 页
//   B1 复习本：load 序号守卫（过期响应不得写 items/total/page/错误态/加载态）
//   B2 复习本：'auto' 锚点带筛选上下文指纹，跨科目/关键词/标签/到期不复用 ⇒ 返回 undefined
//   B3 复习本：resetAndLoad 仅在显式点时间段且上下文未变时算 auto 窗口；否则不带 since
//   B4 复习本：同筛选刷新/翻页/重试统一沿用 activeSinceRef（与第 1 页实际 since 一致）
//   B5 复习本：空结果清掉锚点时间（不再永久卡空）
//   C1 台账 D-268 + 提案 P-109 + 报告在场（含未真机口径）

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M182', 'D-268 最近题目分页 + 复习本科目筛选/搜索后空列表')

const ROOT = path.resolve(process.cwd(), '..')
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const HOOK = 'src/lib/use-inbox-list.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-109-最近题目分页与复习本筛选锚点隔离-D268.md'
const REPORT = 'docs/reports/最近题目分页与复习本筛选修复-D268-20261217.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

/** 截取一个具名 const 函数体（到约定的下一个顶层 const 为止，最多 cap 字符） */
function fnBody(src, name, cap = 6000) {
  const i = src.indexOf(`const ${name} = `)
  if (i < 0) return ''
  const rest = src.slice(i + name.length + 8)
  const next = rest.search(/\n  const [a-zA-Z_]+ = /)
  const end = next > 0 ? next : cap
  return rest.slice(0, Math.min(end, cap))
}

m.test('A1 首页：每页 20、loadMoreInbox 按 page 取下一页并去重追加（带序号守卫）', (c) => {
  const s = stripComments(read(INDEX))
  c.ok(/const INBOX_PAGE_SIZE = 20\b/.test(s), '🔴 D-268：最近题目每页固定 20（与首屏缓存 key 的 pageSize 对齐）')
  const fn = fnBody(s, 'loadMoreInbox')
  c.ok(!!fn, '缺少 loadMoreInbox（上拉/点按钮的下一页加载）')
  if (!fn) return
  c.ok(/inboxList\.loadMore\(\(page\) => fetchTimeline\(/.test(fn) && /page,/.test(fn) && /pageSize: INBOX_PAGE_SIZE/.test(fn),
    '🔴 D-309：loadMoreInbox 须把 page 交给 fetchTimeline（否则永远重复取第 1 页）')
  c.ok(/subjectId: subjectFilter \|\| undefined/.test(fn) && /grade: gradeFilter \?\? undefined/.test(fn),
    '加载下一页必须沿用当前学科/年级筛选（否则筛选后下一页串数据）')
  c.ok(/scope: 'recent'/.test(fn), '最近题目 scope 必须是 recent')
  const hook = stripComments(read(HOOK))
  c.ok(/const nextPage = pageRef\.current \+ 1/.test(hook) && /fetchPage\(nextPage\)/.test(hook),
    '共享 hook 必须按当前页号 +1 请求下一页')
  c.ok(/if \(seq !== seqRef\.current\) return/.test(hook), '🔴 加载更多必须带序号守卫：切筛选/重载后迟到的旧页要丢弃')
  c.ok(/const seen = new Set\(prev\.map\(\(x\) => x\.id\)\)/.test(hook) && /!seen\.has\(x\.id\)/.test(hook),
    '追加必须按 id 去重（翻页期间有新题插入时相邻页会重叠）')
  c.ok(/pageRef\.current = pages|pageRef\.current = nextPage/.test(hook), '成功后要推进页号 ref')
  c.ok(/const prev = itemsRef\.current/.test(hook), '追加必须读最新已渲染列表（闭包里的 inbox 可能落后）')
})

m.test('A2 首页：上拉触底 + 底部可点加载更多（不再只有前 20 条无入口）', (c) => {
  const s = stripComments(read(INDEX))
  c.ok(/onScrollToLower=\{\(\) => \{ void loadMoreInbox\(\) \}\}/.test(s),
    '🔴 首页 ScrollView 必须绑定 onScrollToLower → loadMoreInbox（原来没有绑定）')
  c.ok(/inbox\.length < inboxTotal && !loadingMore\) void loadMoreInbox\(\)/.test(s),
    '底部「加载更多」区域必须可直接点击（列表不满一屏时上拉手势触发不到）')
  c.ok(/上拉或点这里加载更多（\$\{inbox\.length\}\/\$\{inboxTotal\}）/.test(s),
    '必须显示已加载/总数，让用户知道还有后续题目')
  c.ok(/已经到底啦/.test(s), '加载完给「已经到底啦」终止态')
  c.ok(/loadingMore \? '正在加载…'/.test(s) || /loadingMore\s*\n?\s*\? '加载中…'/.test(s),
    '加载中要有可见反馈')
})

m.test('A3 首页：回到页面/写操作刷新带 pages 保住已翻页数；换筛选/年级回第 1 页', (c) => {
  const s = stripComments(read(INDEX))
  c.ok(/opts: \{ silent\?: boolean; fresh\?: boolean; grade\?: number \| null; pages\?: number \}/.test(s),
    'load 选项必须支持 pages（= 需要保留的页数）')
  const loadFn = fnBody(s, 'load', 5000)
  c.ok(/const pages = Math\.max\(1, Math\.min\(opts\.pages \?\? 1, 50\)\)/.test(loadFn),
    'load 内必须解析 pages 并限制上限')
  c.ok(/pages,/.test(loadFn) && /cacheKey: pages === 1 \? listKey : null/.test(loadFn),
    'load 须把 pages 与第一页缓存 key 策略交给共享 hook')
  const hook = stripComments(read(HOOK))
  c.ok(/Promise\.all\(Array\.from\(\{ length: pages \}, \(_, i\) => o\.fetchPage\(i \+ 1\)\)\)/.test(hook),
    'pages>1 时要按页并行取回并合并（否则回页面退回 20 条、锚点题不在列表里）')
  c.ok(/if \(o\.cacheKey && pages === 1\) cacheSet\(o\.cacheKey, res\)/.test(hook),
    '多页合并结果不能写进只存第一页的 SWR 缓存（键不含页码，会污染首屏）')
  c.ok(/load\(subjectFilter, \{ silent: true, fresh: true, pages: inboxPageRef\.current \}\)/.test(s),
    '🔴 useDidShow 刷新必须带 pages: inboxPageRef.current，否则翻到第 2 页点进详情再返回就丢页')
  c.ok((s.match(/load\(subjectFilter, \{ silent: true, pages: inboxPageRef\.current \}\)/g) || []).length >= 5,
    '写操作后的刷新同样要保留已加载页数')
  c.ok(/const filterSubject = \(sid: string\) => \{[\s\S]{0,200}inboxPageRef\.current = 1/.test(s),
    '换学科筛选必须把页号复位为 1')
  c.ok(/setGradeFilter\(next\)[\s\S]{0,120}inboxPageRef\.current = 1/.test(s),
    '换年级筛选必须把页号复位为 1')
})

m.test('B1 复习本：load 必须有序号守卫（过期响应不得覆盖新结果/加载态）', (c) => {
  const s = stripComments(read(SUBJECT))
  c.ok(/const inboxList = useInboxList<TimelineItem>\(\)/.test(s), '复习本须接入共享 useInboxList')
  const fn = fnBody(s, 'load', 5000)
  c.ok(!!fn && /await inboxList\.replace\(\{/.test(fn), '复习本 load 须委托 inboxList.replace（不再自写 seq/加载态）')
  const hook = stripComments(read(HOOK))
  c.ok(/const seq = \+\+seqRef\.current/.test(hook), '共享 hook 开始处必须取序号')
  c.ok(/const pagesRes = pages === 1[\s\S]{0,220}if \(seq !== seqRef\.current\) return/.test(hook),
    '🔴 D-268：请求返回后必须立即比对序号，过期响应直接丢弃（否则连点科目会显示上一个科目的题）')
  c.ok((hook.match(/if \(seq !== seqRef\.current\) return/g) || []).length >= 3,
    '成功/失败与加载更多的过期响应都必须先比对序号')
  c.ok(/finally \{[\s\S]{0,260}if \(seq === seqRef\.current\) o\.onSettled\?\.\(\)/.test(hook),
    'finally 的加载态/滚动锚恢复只能由最新请求执行')
})

m.test('B2 复习本：auto 锚点带筛选上下文，跨科目/关键词/标签/到期一律不复用', (c) => {
  const s = stripComments(read(SUBJECT))
  c.ok(!/latestTimestamp|setLatestTimestamp/.test(s),
    '🔴 D-268：全局单一 latestTimestamp 已删除（它就是跨科目筛空其它科目的根因）')
  c.ok(/const autoAnchorRef = useRef<\{ key: string; ts\?: string \}>\(\{ key: '', ts: undefined \}\)/.test(s),
    '必须有带 key 的 autoAnchorRef')
  c.ok(/const reviewCtxKey = \(subjectId: string, kw: string, tag: string, due: boolean\) =>/.test(s),
    '必须有筛选上下文指纹函数 reviewCtxKey')
  c.ok(/\$\{subjectId\}\|\$\{kw \|\| ''\}\|\$\{tag \|\| ''\}\|\$\{due \? 1 : 0\}/.test(s),
    '指纹必须覆盖 subjectId/keyword/tag/due 四个维度')
  const fn = fnBody(s, 'sinceFor', 900)
  c.ok(!!fn, '缺少 sinceFor 统一 since 计算入口')
  if (!fn) return
  c.ok(/if \(r !== 'auto'\) return getSinceFromRange\(r\)/.test(fn),
    '固定档位直接按档位算 since')
  c.ok(/if \(anchor\.key !== reviewCtxKey\(subjectId, kw, tag, due\)\) return undefined/.test(fn),
    '🔴 auto 锚点不属于当前筛选上下文时必须返回 undefined（全量），不能拿别的科目的锚点筛新列表')
  c.ok(/getSinceFromRange\('auto', anchor\.ts\)/.test(fn), '同上下文才按锚点取 1/3/7/30 天窗口')
})

m.test('B3 复习本：resetAndLoad 仅显式点时间段且上下文未变时算 auto 窗口', (c) => {
  const s = stripComments(read(SUBJECT))
  const fn = fnBody(s, 'resetAndLoad', 3200)
  c.ok(!!fn, '找不到 resetAndLoad')
  if (!fn) return
  c.ok(/const ctxChanged = patch\.subjectId !== undefined \|\| patch\.keyword !== undefined \|\| patch\.tag !== undefined \|\| patch\.due !== undefined/.test(fn),
    '必须显式判定四个筛选维度是否变化')
  c.ok(/nextRange === 'auto'\s*\n?\s*\? \(patch\.range !== undefined && !ctxChanged\s*\n?\s*\? sinceFor\('auto', next\.subjectId, next\.keyword, next\.tag, nextDue\)\s*\n?\s*: undefined\)\s*\n?\s*: getSinceFromRange\(nextRange\)/.test(fn),
    '🔴 切科目/关键词/标签/到期时 auto 不得带 since；只有显式点时间段且上下文未变才按 sinceFor 算窗口')
})

m.test('B4 复习本：同筛选刷新/翻页/重试统一沿用 activeSinceRef；空结果清锚点', (c) => {
  const s = stripComments(read(SUBJECT))
  const fn = fnBody(s, 'load', 5000)
  c.ok(/onCacheHit: \(\) => \{ activeSinceRef\.current = since \}/.test(fn),
    '缓存命中时须把实际使用的 since 记入 activeSinceRef')
  c.ok(/onLoaded: \(res\) => \{[\s\S]{0,160}activeSinceRef\.current = since/.test(fn),
    '第 1 页加载成功后必须把实际使用的 since 记入 activeSinceRef')
  c.ok(/const ts = res\.list\[0\] \? \(res\.list\[0\]\.added_to_review_at \|\| res\.list\[0\]\.created_at\) \|\| undefined : undefined/.test(fn),
    '🔴 空结果必须把锚点时间清成 undefined（旧实现空结果不更新锚点 ⇒ 永久卡空）')
  c.ok(/autoAnchorRef\.current = \{ key: reviewCtxKey\(subjectId, kw, tag, due\), ts \}/.test(fn),
    '锚点必须连同筛选上下文一起写回')
  c.ok(/const loadMoreReview = async[\s\S]{0,520}since: activeSinceRef\.current/.test(s) && /void loadMoreReview\(\)/.test(s),
    '🔴 上拉翻页必须沿用当前列表的 activeSinceRef（不能按当前锚点重算，否则与第 1 页过滤条件不一致）')
  const sameFilter = s.match(/since: activeSinceRef\.current, silent: true \}\)/g) || []
  c.ok(sameFilter.length >= 7, `同筛选写操作后的刷新应统一沿用 activeSinceRef（当前匹配 ${sameFilter.length} 处）`)
  c.ok(/due: dueOnly, since: activeSinceRef\.current|since: activeSinceRef\.current, due: dueOnly/.test(s),
    '恢复/退出队列等刷新也要带 activeSinceRef')
  c.ok(!/getSinceFromRange\(range,/.test(s), '不得再有按全局 range + 旧锚点临时重算 since 的调用点')
})

m.test('C1 台账 D-268 + 提案 P-109 + 报告在场（含根因与未真机口径）', (c) => {
  const d = read(DECISION)
  const i = d.indexOf('## D-268')
  c.ok(i > 0, '`docs/design/method/decision-log.md` 缺 D-268 条目')
  const sec = i > 0 ? d.slice(i, i + 3200) : ''
  c.ok(/latestTimestamp/.test(sec) && /auto|自动/.test(sec),
    'D-268 必须写明根因：全局 latestTimestamp 被跨科目复用算 auto 窗口')
  c.ok(/M182/.test(sec), 'D-268 必须登记门禁 M182')
  c.ok(/未真机|真机复验|未验收/.test(sec), 'D-268 必须写清真机验收状态')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
})

export default m
