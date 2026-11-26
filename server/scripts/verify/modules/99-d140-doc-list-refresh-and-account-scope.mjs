// 模块 99：D-140「我的文档看不到刚生成的成品」的兜底与账号隔离
//
// 背景（2026-11-23 iOS 真机复测，两条独立事实）：
//  ① 用户用**两个不同微信号**分别测安卓与 iOS。安卓那份「复习资料-2026/11/18」
//     属于 cc6d7b10，iOS 那个号是 ef0db026（08:09 才登录成功、迁移计数全 0）。
//     生产 `GET /api/documents` 实测：ef0db026 total=1（只有自己那份练习卷），
//     cc6d7b10 total=7 ⇒ **空列表是正确结果**，产品按 user_id 隔离数据。
//     用户把它读成「不刷新」，说明界面缺一句「只显示当前微信账号的成品」。
//  ② 真 bug 是 D-139 的 `docsLoaded` 一次性闸门（已修）。本模块锁住修好之后仍然
//     存在的三个「看起来没刷新」的缝：
//     · 重复点已选中的「我的文档」——旧实现在 switchView 里直接 return，一次请求都不发；
//     · 没有手动刷新出口——本页主体是固定高 ScrollView，下拉手势不触发 onPullDownRefresh；
//     · 并发刷新时先发后到的旧响应覆盖新结果。
//
// 判定口径：只锁「每次进文档视图都会真的发请求 + 有可点的刷新 + 并发不串」，
// 不宣称任何命中率/用户量指标。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M99', 'D-140 我的文档刷新兜底与账号隔离')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

m.test('C1 重复点已选中的「我的文档」= 刷新，不得静默早退', (c) => {
  const s = read('src/pages/subject/index.tsx')
  const fn = slice(s, 'const switchView = (v:', 'useDidShow(')
  c.ok(fn.length > 0, 'switchView 须存在')
  c.ok(/if \(v === view\) \{/.test(fn), '同值点击须有独立分支，不能直接 return')
  const sameBranch = slice(fn, 'if (v === view) {', 'sel.exit()')
  c.ok(/v === 'docs'/.test(sameBranch), '同值分支只在 docs 视图生效（科目视图重复点无副作用）')
  c.ok(/void loadDocs\(\{ silent: true \}\)/.test(sameBranch), '🔴 重复点 docs 必须真的发一次取列表请求')
  c.ok(/void loadDocFolders\(\)/.test(sameBranch), '重复点 docs 也要刷新文件夹（新文件夹/改名同样要可见）')
})

m.test('C2 文档视图必须有用户可点的刷新出口，并显示「更新中」', (c) => {
  const s = read('src/pages/subject/index.tsx')
  const header = slice(s, '共 {filteredDocs.length} 份资料', '<View className="mt-2">')
  c.ok(header.length > 0, '文档视图头部须存在')
  c.ok(/docsRefreshing \? ' · 更新中…' : ''/.test(header), '刷新中要给可见反馈，否则慢请求=点了没反应')
  c.ok(/onClick=\{\(\) => \{ void loadDocFolders\(\); void loadDocs\(\{ silent: true \}\) \}\}/.test(header),
    '🔴 须有手动刷新入口（本页无下拉刷新，退页重进是唯一的旧出路）')
  c.ok(/RefreshCw/.test(s), '刷新入口须带图标（与页面其它顶部动作一致）')

  // 页面确实没有下拉刷新，文案与入口都不能承诺下拉
  const cfg = read('src/pages/subject/index.config.ts')
  c.ok(!/enablePullDownRefresh\s*:\s*true/.test(cfg), '⛔ 本页不启用下拉刷新；文案不得承诺下拉')
})

m.test('C3 并发刷新只让最新一发写回（旧响应不得覆盖新结果）', (c) => {
  const s = read('src/pages/subject/index.tsx')
  c.ok(/const docsSeqRef = useRef\(0\)/.test(s), '须有请求序号 ref')
  const fn = slice(s, 'const loadDocs = async', '// ---------- P-036 D2：我的文档文件夹')
  c.ok(/const seq = \+\+docsSeqRef\.current/.test(fn), '每次请求取新序号')
  c.ok(/const latest = \(\) => seq === docsSeqRef\.current/.test(fn), '须有 latest() 判定')
  c.ok(/if \(!latest\(\)\) return/.test(fn), '🔴 过期响应必须早退，不得 setDocs')
  c.ok(/finally \{\s*if \(latest\(\)\) \{/.test(fn), 'finally 里也只有最新一发能复位 loading/refreshing')
})

m.test('C4 空态必须说清「只显示当前微信账号的成品」', (c) => {
  const s = read('src/pages/subject/index.tsx')
  c.ok(/只放当前微信账号导出的成品/.test(s), '🔴 跨账号误读是这次误报的直接来源，必须在空态说清')
  c.ok(/换微信号登录看到的是另一个账号的资料/.test(s), '须明示换号看到的是另一份数据')
  const empty = slice(s, "docFilter === 'all' ? '还没有导出过资料'", '/>')
  c.ok(empty.includes('汇总生成'), '空态仍要给出生成入口')
})

m.test('C6 在文件夹里看列表时要说明「新成品先落根目录」', (c) => {
  const s = read('src/pages/subject/index.tsx')
  c.ok(/新生成的成品先落在「根目录」/.test(s), '🔴 归档不写 folder_id ⇒ 非根目录视图必然看不到刚生成的成品')
  c.ok(/activeFolder !== 'root' && \(/.test(s), '提示只在非根目录视图出现，不占根目录首屏')

  // 后端归档不写 folder_id：佐证上面那句提示是事实陈述，不是兜底话术
  const svc = read('server/src/documents/documents.service.ts')
  c.ok(/folder_id: input\.folder_id \|\| null/.test(svc), '归档默认 folder_id=null（= 根目录）')
  const ctrl = read('server/src/document/document.controller.ts')
  c.ok(!/folder_id/.test(ctrl), '导出入口不得接收文件夹参数（成品一律先落根目录）')
})

m.test('C5 后端列表即查即新：无服务端缓存、按创建时间倒序、根目录= folder_id is null', (c) => {
  const svc = read('server/src/documents/documents.service.ts')
  const list = slice(svc, 'async list(userId', 'async getForEdit')
  c.ok(list.length > 0, 'list 须存在')
  c.ok(!/cacheGet|memoryCache|LRU/i.test(list), '⛔ 列表不得有服务端缓存（导出后立刻查必须能看到新行）')
  c.ok(/\.eq\('user_id', userId\)/.test(list), '🔴 无 RLS，必须恒带 user_id 过滤')
  c.ok(/\.is\('deleted_at', null\)/.test(list), '软删行不得出现在列表')
  c.ok(/order\('created_at', \{ ascending: false \}\)/.test(list), '最新成品须排在最前（否则用户要往下翻才看见）')
  c.ok(/fid === 'root'[\s\S]{0,80}\.is\('folder_id', null\)/.test(list), "folder_id='root' 须映射成 is null")
})

export default m
