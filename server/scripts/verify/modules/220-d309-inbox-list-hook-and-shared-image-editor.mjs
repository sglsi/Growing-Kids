// 模块 220：D-309 列表页公共逻辑收口（useInboxList + useTimelineImageEditor）（P-148）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   按《模块化差距排查分析报告-20261223》整改顺序第 2 项「列表页公共逻辑」实施：
//   把首页「最近题目」与复习本两份列表页的加载/分页与图片编辑器状态收敛为共享 hook。
//   按 §0 基准侧核对 / §4.4 迁移纪律：先回灌（复习本补 D-271）再抽并，A/C 类差异逐项保留。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 共享列表 hook：useInboxList（seq 守卫 / 在途计数 / pages 并行去重 / SWR 第一页 /
//      loadError 条件 / loadMore 并发闸门 + 去重 + 空页收敛 total + refs 同步）
//   A2 两页接入与差异：首页保留 scope=recent / grade / pages / cacheKey / preloaded / 概览 isLatest；
//      复习本保留 scope=review / kw / tag / due / reviewCtxKey / activeSinceRef / 滚动归位 / loadMoreReview
//   A3 共享编辑器 hook：useTimelineImageEditor（string | CropUploaded / 仅本地路径 uploadImage /
//      成对替换 / enhance|auto 另存母卷 / 缺图与无图提示 / onOpen 与 reload 注入）
//   A4 复习本回灌：无裸 append；loadMoreReview 沿 activeSinceRef 且走共享 loadMore
//   B1 旧门禁同步：M182 / M185 / M145 / M85 / M200 / M203 / M48 已同步 D-309
//   C1 文档闭环：P-148 / 台账 D-309 / 报告 / 规则 04 / MEMORY / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M220', 'D-309 列表页公共逻辑收口（useInboxList + useTimelineImageEditor，P-148）')

const ROOT = path.resolve(process.cwd(), '..')
const LIST_HOOK = 'src/lib/use-inbox-list.ts'
const EDITOR_HOOK = 'src/lib/use-timeline-image-editor.ts'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
const fnBody = (s, name) => {
  const i = s.indexOf(`const ${name}`)
  if (i < 0) return ''
  const rest = s.slice(i)
  const end = rest.indexOf('\n  }\n')
  return end > 0 ? rest.slice(0, end + 4) : rest.slice(0, 4000)
}

m.test('A1 共享列表 hook：useInboxList 接管 seq/SWR/pages 去重/loadMore 收敛/loadError', (c) => {
  const raw = read(LIST_HOOK)
  const s = stripComments(raw)
  c.ok(s.includes('export function useInboxList<T extends { id: string }>'), 'useInboxList 须导出且约束 T extends { id: string }')
  c.ok(s.includes('export interface InboxListReplaceOptions<T>') && s.includes('export interface InboxList<T>'),
    '须导出 replace 选项与返回类型')
  for (const k of ['replace', 'loadMore', 'currentSeq', 'isLatest', 'itemsRef', 'pageRef', 'setLoadError', 'loadError']) {
    c.ok(new RegExp(`\\b${k}\\b`).test(s), `返回类型/实现缺少 ${k}`)
  }
  // seq 守卫：replace/loadMore 过期响应一律丢弃
  c.ok(/const seq = \+\+seqRef\.current/.test(s), 'replace 开始须 ++seqRef.current')
  c.ok((s.match(/seq !== seqRef\.current/g) || []).length >= 3, 'seq 守卫须覆盖 replace 成功/失败与 onSettled')
  c.ok(/if \(seq !== seqRef\.current\) return/.test(s), '过期请求须直接丢弃（不写列表/错误态）')
  // 在途计数解除骨架屏
  c.ok(/pendingRef\.current \+= 1/.test(s) && /pendingRef\.current = Math\.max\(0, pendingRef\.current - 1\)/.test(s),
    '在途计数须在 finally 递减')
  c.ok(/if \(pendingRef\.current === 0\) setLoading\(false\)/.test(s), '骨架屏由最后一个在途请求解除')
  // SWR 第一页读写（多页不写缓存）
  c.ok(/const cached = o\.cacheKey && !o\.fresh && pages === 1 \? cacheGet<Paged<T>>\(o\.cacheKey\) : null/.test(s),
    'SWR 缓存仅在 cacheKey 非空、非 fresh、pages===1 时读取')
  c.ok(/if \(o\.cacheKey && pages === 1\) cacheSet\(o\.cacheKey, res\)/.test(s), '多页合并结果不得写 SWR 缓存')
  c.ok(/o\.onCacheHit\?\.\(cached\)/.test(s), '缓存命中须回调 onCacheHit')
  // pages 并行取回 + 按 id 去重合并
  c.ok(/Promise\.all\(Array\.from\(\{ length: pages \}, \(_, i\) => o\.fetchPage\(i \+ 1\)\)\)/.test(s),
    'pages>1 须并行按页取回')
  c.ok(/const seen = new Set<string>\(\)/.test(s) && /if \(seen\.has\(it\.id\)\) continue/.test(s),
    '多页合并须按 id 去重')
  c.ok(/o\.onLoaded\?\.\(res, \{ pages \}\)/.test(s) && /o\.onSettled\?\.\(\)/.test(s),
    '须回调 onLoaded / onSettled 供页面写副作用')
  // loadError 只在无缓存且无旧列表时置位
  c.ok(/const \[loadError, setLoadError\] = useState\(false\)/.test(s), 'loadError 状态须由 hook 持有')
  c.ok(/if \(!hadCache\) \{[\s\S]{0,160}itemsRef\.current\.length === 0\) setLoadError\(true\)/.test(s),
    '仅无缓存且无列表时才升级为显式错误态')
  c.ok(/else if \(o\.errorToast\) Taro\.showToast/.test(s), '有旧列表时失败只 toast')
  // loadMore：并发闸门 / 最新列表 / 去重 / 空页收敛 total / 序号守卫 / 页号推进
  const lm = fnBody(s, 'loadMore')
  c.ok(!!lm, '缺少 loadMore 实现')
  if (lm) {
    c.ok(/if \(loadingMoreRef\.current\) return/.test(lm), 'loadMore 须有并发闸门')
    c.ok(/const prev = itemsRef\.current/.test(lm), 'loadMore 须读 itemsRef 最新列表')
    c.ok(/if \(prev\.length >= totalRef\.current\) return/.test(lm), '已加载满 total 不得再请求')
    c.ok(/const nextPage = pageRef\.current \+ 1/.test(lm), '页号须从 pageRef 递增')
    c.ok(/if \(seq !== seqRef\.current\) return/.test(lm), 'loadMore 须带序号守卫')
    c.ok(/const seen = new Set\(prev\.map\(\(x\) => x\.id\)\)/.test(lm) && /const fresh = res\.list\.filter\(\(x\) => !seen\.has\(x\.id\)\)/.test(lm),
      'loadMore 须按 id 去重追加')
    c.ok(/if \(!fresh\.length\) \{[\s\S]{0,260}totalRef\.current = prev\.length[\s\S]{0,80}setTotalState\(prev\.length\)[\s\S]{0,40}return/.test(lm),
      '空页/全重复须收敛 total=prev.length 且不推进页号（D-271）')
    c.ok(/pageRef\.current = nextPage/.test(lm) && /setTotalState\(res\.total\)/.test(lm), '正常追加须推进页号并更新 total')
    c.ok(/加载更多失败，请重试/.test(lm), '默认失败 toast 文案保留')
  }
  // refs 同步（防闭包过期）
  c.ok(/itemsRef\.current = merged/.test(s) && /totalRef\.current = res\.total/.test(s) && /pageRef\.current = pages/.test(s),
    'replace 成功须同步 itemsRef/totalRef/pageRef')
})

m.test('A2 两页接入与差异保留：首页 scope=recent/grade/pages/概览守卫；复习本 scope=review/锚点/since', (c) => {
  const idx = stripComments(read(INDEX))
  const subj = stripComments(read(SUBJECT))
  for (const [name, s] of [['首页', idx], ['复习本', subj]]) {
    c.ok(/from '@\/lib\/use-inbox-list'/.test(s), `${name}须引入共享 useInboxList`)
    c.ok(s.includes('const inboxList = useInboxList<TimelineItem>()'), `${name}须实例化 useInboxList<TimelineItem>()`)
    c.ok(/await inboxList\.replace\(\{/.test(s), `${name}须委托 inboxList.replace 加载`)
    c.ok(!/loadSeqRef|pendingLoadsRef|loadingMoreRef/.test(s), `${name}不得残留手写分页/序号状态`)
    c.ok(!/const \[loading, setLoading\] = useState/.test(s), `${name}loading 状态须由 hook 提供`)
  }

  // 首页策略
  c.ok(/const INBOX_PAGE_SIZE = 20/.test(idx), '首页 INBOX_PAGE_SIZE=20 须保留')
  c.ok(/scope: 'recent'/.test(idx), '首页须保留 scope=recent')
  c.ok(/grade: grade \?\? undefined/.test(idx), '首页须保留年级筛选参数')
  c.ok(/cacheKey: pages === 1 \? listKey : null/.test(idx), '首页多页刷新不写 SWR 缓存（D-268）')
  c.ok(/preloaded: Boolean\(cachedOv \|\| cachedSubs\)/.test(idx), '首页须保留 preloaded（缓存概览/学科时撤骨架）')
  c.ok(/inboxList\.currentSeq\(\)/.test(idx) && /inboxList\.isLatest\(seqAtCall\)/.test(idx),
    '首页概览迟到响应须用 currentSeq/isLatest 守卫')
  c.ok(/const inboxRef = inboxList\.itemsRef/.test(idx) && /const inboxPageRef = inboxList\.pageRef/.test(idx),
    '首页须复用 hook 的 itemsRef 与 pageRef（删除快照 / 保 pages）')
  const lm = fnBody(idx, 'loadMoreInbox')
  c.ok(!!lm && /inboxList\.loadMore\(\(page\) => fetchTimeline\(\{/.test(lm), '首页 loadMoreInbox 须委托 inboxList.loadMore')
  if (lm) {
    c.ok(/scope: 'recent'/.test(lm) && /subjectId: subjectFilter \|\| undefined/.test(lm)
      && /grade: gradeFilter \?\? undefined/.test(lm) && /pageSize: INBOX_PAGE_SIZE/.test(lm),
    '首页 loadMoreInbox 须注入 scope/filters/pageSize=INBOX_PAGE_SIZE')
  }

  // 复习本策略
  c.ok(/scope: 'review'/.test(subj), '复习本须保留 scope=review')
  c.ok(/keyword: kw \|\| undefined/.test(subj) && /tag: tag \|\| undefined/.test(subj) && /due: due \|\| undefined/.test(subj),
    '复习本须保留关键词/标签/到期筛选')
  c.ok(/const reviewCtxKey =/.test(subj) && /autoAnchorRef\.current = \{ key: reviewCtxKey\(subjectId, kw, tag, due\), ts \}/.test(subj),
    '复习本锚点须带筛选上下文（D-268）')
  c.ok(/onCacheHit: \(\) => \{ activeSinceRef\.current = since \}/.test(subj), '复习本缓存命中须回填 activeSinceRef')
  c.ok(/onLoaded: \(res\) => \{[\s\S]{0,320}activeSinceRef\.current = since/.test(subj), '复习本加载成功须记录实际 since')
  c.ok(/onSettled: \(\) => \{[\s\S]{0,360}scrollToItemById\(rid\)/.test(subj), '复习本须保留详情返回滚动归位（D-341 闭环 · 60ms 后启动）')
  c.ok(/const loadMoreReview = async \(\) => \{/.test(subj), '复习本须有 loadMoreReview')
  const lmr = fnBody(subj, 'loadMoreReview')
  c.ok(!!lmr && /inboxList\.loadMore\(\(page\) => fetchTimeline\(\{/.test(lmr), 'loadMoreReview 须委托 inboxList.loadMore')
  if (lmr) {
    c.ok(/scope: 'review'/.test(lmr) && /since: activeSinceRef\.current/.test(lmr),
      'loadMoreReview 须沿用 activeSinceRef.current（不得第 2 页重算 since）')
  }
  c.ok(/void loadMoreReview\(\)/.test(subj), '复习本上拉触底须调用 loadMoreReview')
})

m.test('A3 共享编辑器 hook：两页共用 useTimelineImageEditor，归一与替换规则收口', (c) => {
  const raw = read(EDITOR_HOOK)
  const s = stripComments(raw)
  c.ok(/export function useTimelineImageEditor\(/.test(s), 'useTimelineImageEditor 须导出')
  c.ok(/export interface TimelineImageEditorOptions/.test(s) && /export interface TimelineImageEditor/.test(s),
    '须导出 Options / 返回值类型')
  for (const k of ['openEditor', 'cancelEditor', 'handleEditorConfirm', 'handleMoreEdit']) {
    c.ok(new RegExp(`\\b${k}\\b`).test(s), `缺少 ${k}`)
  }
  c.ok(/handleEditorConfirm: \(result: string \| CropUploaded\) => Promise<void>/.test(s),
    'handleEditorConfirm 入参须保留 string | CropUploaded 双形态')
  // D-310：归一规则下沉到 @/lib/replace-image（CropUploaded 复用 / 仅本地路径 uploadImage）
  const repl = stripComments(read('src/lib/replace-image.ts'))
  c.ok(/export async function resolveCropResult\([\s\S]{0,160}string \| CropUploaded/.test(repl), 'replace-image 须导出 resolveCropResult')
  c.ok(/typeof result === 'string'[\s\S]{0,160}await uploadImage\(result, \{ purpose, \.\.\.\(uploadOpts \|\| \{\}\) \}\)/.test(repl),
    'resolveCropResult 仅本地路径才 uploadImage；CropUploaded 直接复用 key')
  c.ok(/from '@\/lib\/replace-image'/.test(s), '共享编辑器 hook 须复用 replace-image')
  c.ok(/resolveCropResult\(result, 'attach'\)/.test(s)
    && /resolveCropResult\(result, 'save', \{ archiveTo: 'source' \}\)/.test(s)
    && /replaceImageKeyAt\(/.test(s),
    '题目题面图 / 另存母卷两分支须走归一器与外置替换函数')
  c.ok(/if \(target === 'questionImage'\)[\s\S]{0,300}updateQuestion\(item\.id, \{ question_images: nextKeys \}\)/.test(s),
    '题面图分支须 updateQuestion 原位替换')
  c.ok(/editorAction === 'enhance' \|\| editorAction === 'auto'/.test(s), '须保留 enhance|auto 另存分支')
  c.ok(/resolveCropResult\(result, 'save', \{ archiveTo: 'source' \}\)/.test(s) && /createLibrarySource\(/.test(s),
    'enhance|auto 须另存母卷（archiveTo: source + createLibrarySource，D-286）')
  c.ok(/replaceTimelineImage\(\{ id: item\.id, subject_id: item\.subject_id \}, result\)/.test(s)
    && /replaceTimelineImageByKey\(\{ id: item\.id, subject_id: item\.subject_id \}, result\)/.test(s),
    '普通分支须按形态分别 replaceTimelineImage / replaceTimelineImageByKey')
  c.ok(/图片地址缺失，请下拉刷新后重试/.test(s) && /该条目没有图片可编辑/.test(s),
    '缺图/无图 toast 文案须保留')
  c.ok(/opts\.onOpen\?\.\(\)/.test(s) && /await opts\.reload\(\)/.test(s),
    '须调用页面注入的 onOpen 与 reload')
  c.ok(/closeMore\(\)/.test(s), 'handleMoreEdit 须关闭更多操作弹层')

  const idx = stripComments(read(INDEX))
  const subj = stripComments(read(SUBJECT))
  for (const [name, s2] of [['首页', idx], ['复习本', subj]]) {
    c.ok(/from '@\/lib\/use-timeline-image-editor'/.test(s2), `${name}须引入共享 useTimelineImageEditor`)
    c.ok(/useTimelineImageEditor\(\{/.test(s2), `${name}须调用 useTimelineImageEditor`)
    c.ok(!/const handleEditorConfirm\s*=/.test(s2), `${name}不得再内联 handleEditorConfirm`)
    c.ok(!/\buploadImage\(/.test(s2), `${name}不得再内联 uploadImage（归 hook 统一）`)
  }
  c.ok(/onOpen: closeMore/.test(idx), '首页打开编辑器须关闭更多操作弹层（保留原行为）')
  c.ok(/reload: \(\) => load\(subjectFilter, \{ silent: true, pages: inboxPageRef\.current \}\)/.test(idx),
    '首页保存后刷新须保住已翻页数（silent + pages）')
  c.ok(/reload: \(\) => load\(\{ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef\.current, silent: true \}\)/.test(subj),
    '复习本保存后刷新须沿用 activeSinceRef.current 的 since')
})

m.test('A4 复习本回灌 D-271：无裸 append；翻页走共享 loadMore（去重 + 空页收敛 + 并发闸门）', (c) => {
  const subj = read(SUBJECT)
  const s = stripComments(subj)
  c.ok(!/\.\.\.res\.list/.test(s), '复习本不得再出现裸 [...prev, ...res.list] 追加')
  c.ok(!/\bappend: true\b/.test(s), '复习本不得残留旧 append 分支')
  c.ok(/const loadMoreReview = async \(\) => \{[\s\S]{0,420}inboxList\.loadMore\(/.test(s),
    '复习本翻页须走共享 loadMore（D-309 / D-271 同一实现）')
  const hook = stripComments(read(LIST_HOOK))
  c.ok(/if \(!fresh\.length\) \{[\s\S]{0,260}setTotalState\(prev\.length\)/.test(hook)
    && /if \(loadingMoreRef\.current\) return/.test(hook),
    '共享 loadMore 须同时含空页收敛与并发闸门（复习本因此继承）')
})

m.test('B1 旧门禁同步：M182/M185/M145/M85/M200/M203/M48 已指向共享 hook（D-309）', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  const m182 = mod('182-d268-inbox-paging-review-filter.mjs')
  c.ok(m182.includes('D-309') && m182.includes('src/lib/use-inbox-list.ts'), 'M182 须同步 D-309（use-inbox-list.ts）')
  const m185 = mod('185-d271-pagination-tiebreak-and-manual-export.mjs')
  c.ok(m185.includes('D-309') && m185.includes('src/lib/use-inbox-list.ts'), 'M185 B1 须同步 D-309（共享 loadMore）')
  const m85 = mod('85-p039-list-load-error-state.mjs')
  c.ok(m85.includes('D-309') && m85.includes('src/lib/use-inbox-list.ts'), 'M85 C2/C3 须同步 D-309（loadError 归 hook）')
  for (const [f, label] of [
    ['145-p073-s1b-confirm-key-reuse.mjs', 'M145 B4'],
    ['200-d286-low-contrast-doc-tone-and-whole-image-source.mjs', 'M200 C2'],
    ['203-d290-quick-input-save-regular-question.mjs', 'M203 B2'],
    ['48-core-mvp.mjs', 'M48 B5'],
  ]) {
    const s = mod(f)
    c.ok(s.includes('D-309') && s.includes('src/lib/use-timeline-image-editor.ts'), `${label} 须同步 D-309（use-timeline-image-editor.ts）`)
  }
})

m.test('C1 文档闭环：P-148 / 台账 D-309 / 报告 / 规则 04 / MEMORY / 当日日志', (c) => {
  const proposal = read('docs/design/method/proposals/P-148-列表页公共逻辑收口-useInboxList与useTimelineImageEditor-D309.md')
  c.ok(proposal.includes('P-148') && proposal.includes('D-309') && proposal.includes('falsifier'), '提案 P-148 须含编号/决策号/falsifier')
  c.ok(proposal.includes('L1') && proposal.includes('L2') && proposal.includes('L3'), '提案须含 L1/L2/L3 判据')
  const dec = read('docs/design/method/decision-log.md')
  c.ok(dec.includes('## D-309') && dec.includes('P-148'), '决策台账须登记 D-309（引用 P-148）')
  const report = read('docs/reports/D-309-列表页公共逻辑收口-20261223.md')
  c.ok(report.includes('基准侧核对') && report.includes('M220'), '报告须写明基准侧核对与门禁')
  const rule = read('.workbuddy/memory/rules/04-接口与前端.md')
  c.ok(rule.includes('D-309') && rule.includes('useInboxList') && rule.includes('useTimelineImageEditor'), '规则 04 须登记 D-309')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(mem.includes('D-309'), 'MEMORY 须登记 D-309')
  const log = read('.workbuddy/memory/2026-12-23.md')
  c.ok(log.includes('D-309') && log.includes('M220'), '当日日志须记录 D-309 与 M220')
})

export default m
