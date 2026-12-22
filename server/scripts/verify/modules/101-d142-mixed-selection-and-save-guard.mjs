// 模块 101：D-142 复习本勾选丢失、整页图片不可汇总、保存后离开误报
//
// 生产取证（2026-11-23 10:26~10:32，iOS 号 ef0db026）：
//   连续 3 条新增条目都是 kind='image'（「以图片形式保存」），kind='question' 只有昨天的 1 条。
//   复习本「选中后去汇总」旧代码按 items + kind==='question' 再筛：
//     · 勾 1 题 + 2 图 ⇒ 汇总页只剩 1 条；
//     · 勾 3 图 ⇒ 0 条 ⇒ toast「请先勾选要导出的题目」。
//   旧「以图片形式保存」只清 paperImage/drafts，boardPages/board 仍在 ⇒
//   draftCount>0，离开确认报「本次录入还没存入收件箱」（题其实已入库）。
//
// 本模块只锁「勾什么带什么 / 图片与题目都能合成 / 成功即清工作台」，
// 不宣称命中率、覆盖率等任何指标。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M101', 'D-142 混合勾选与保存后离开守卫')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

/** 零依赖纯函数真编译加载（与 M69 loadTs 同款，不走 Taro/React） */
async function loadDocumentTitle() {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read('src/utils/document-title.ts'), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', 'verify-m101-document-title.mjs')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href)
}

m.test('C1 复习本勾选不再被 kind 二次过滤', (c) => {
  const s = read('src/pages/subject/index.tsx')
  const fn = slice(s, 'const handleGoSummaryWithSelection = () => {', '// ---------- 导出资料的交互')
  c.ok(fn.length > 0, '入口函数须存在')
  c.ok(/const ids = Array\.from\(sel\.selected\)/.test(fn), '🔴 勾选了几条就带几条，不能再按当前列表二次筛')
  c.ok(!/it\.kind === 'question'/.test(fn), '⛔ 按 kind 筛问题目 的过滤不得残留（整页图会被静默丢弃）')
  c.ok(/请先勾选要导出的题目或图片/.test(fn), '空选提示要说清题目和图片都能选')
  c.ok(/cacheSet\('summary:pendingIds', ids\)/.test(fn), 'ids 仍走本地缓存传递，避免长 URL 截断')
})

m.test('C2 汇总页手工模式预览题目＋整页图片，缺项按 id 补详情', (c) => {
  const s = read('src/pages/summary/index.tsx')
  const fn = slice(s, 'const preview = async () => {', 'useDidShow(')
  c.ok(!/if \(manualIds\) \{[\s\S]{0,300}kind === 'question'/.test(fn),
    '🔴 手工模式不得再按 kind 砍掉图片条目')
  c.ok(/if \(manualIds\)/.test(fn) && /const missing = manualIds\.filter/.test(fn),
    '第一页 recent 取不到的勾选项须补拉详情，避免 3 条只显示 1 条')
  c.ok(/fetchTimelineDetail\(id\)/.test(fn), '补详情须走真实详情接口，不能凭空造条目')
  c.ok(/manualIds\.map\(\(id\) => byId\.get\(id\)\)/.test(fn), '最终顺序仍按用户勾选顺序')
  const auto = slice(fn, '// 条件收题仍是题目语义', 'setQuestions(list)')
  c.ok(/kind === 'question'/.test(auto), '条件收题仍只按题目成卷（设计边界不变）')
})

m.test('C3 手工模式两种格式都走合成，归档名与条件收题一致', (c) => {
  const s = read('src/pages/summary/index.tsx')
  const fn = slice(s, 'const handleExport = async', 'const subjectName =')
  c.ok(/if \(manualIds\) \{[\s\S]{0,400}combineToPdf\(manualIds, format, withAnswers, title\)/.test(fn),
    '🔴 手工模式必须走 /api/pdf/combine（document/export 的 SQL 写死 question，会丢图片）')
  c.ok(/exportDocument\(\{/.test(fn), '条件收题模式仍走 document/export')
  c.ok(/const title = buildDocumentTitle\(questions, subjects, activeSubject\)/.test(fn),
    '归档名改为「科目 · N题 · 日期」纯函数（D-164 后新命名口径），两条路径共用')
  c.ok(/import \{ buildDocumentTitle \} from '@\/utils\/document-title'/.test(s),
    '标题规则须复用零依赖 helper，不许在页面内另写一份')
  c.ok(/\.file_key \|\| res\.key/.test(fn), '合成返回 key 而非 file_key，打开文件时两者都要兼容')
})

m.test('C3b 归档标题真编译：科目 · N题 · 日期（思傅 2026-11-27）', async (c) => {
  const { buildDocumentTitle } = await loadDocumentTitle()
  const subs = [{ id: 's1', name: '数学' }, { id: 's2', name: '英语' }]
  const now = new Date(2026, 10, 27) // 本地时间 2026-11-27
  c.eq(buildDocumentTitle([{ subject_id: 's1' }, { subject_id: 's1' }], subs, '', now),
    '数学 · 2题 · 2026-11-27', '单科按学科名 + 实际题数')
  c.eq(buildDocumentTitle([{ subject_id: 's1' }, { subject_id: 's2' }], subs, '', now),
    '多科 · 2题 · 2026-11-27', '手动勾选跨学科写「多科」，不胡乱选一科当代表')
  c.eq(buildDocumentTitle([{ subject_id: null }], subs, 's2', now),
    '英语 · 1题 · 2026-11-27', '无学科信息时回退当前筛选学科')
  c.eq(buildDocumentTitle([], subs, '', now),
    '未分类 · 0题 · 2026-11-27', '边界：空列表不炸，日期走本地时间不跨日')
})

m.test('C4 前后端链条支持 title 透传', (c) => {
  const api = read('src/services/api.ts')
  const fn = slice(api, 'export function combineToPdf(', '// ============================================================')
  c.ok(/title\?: string/.test(fn), '前端封装须能带 title')
  c.ok(/\.\.\.\(title \? \{ title \} : \{\}\)/.test(fn), '不传 title 时不改变旧调用行为')
  const ctl = read('server/src/pdf/pdf.controller.ts')
  const body = slice(ctl, 'async combine(', 'return { code: 200')
  c.ok(/include_answers\?: boolean; title\?: string/.test(body), '后端 DTO 须接收 title')
  c.ok(/body\.title/.test(body), '🔴 title 必须传到 service，否则归档名退回「复习资料-日期」')
  const svc = read('server/src/pdf/pdf.service.ts')
  const entry = slice(svc, 'async combine(', 'return format ===')
  c.ok(/title\?: string/.test(entry), 'service.combine 接收 title')
  c.ok(/this\.combineIntoPdf\(userId, ids, includeAnswers, title\)|this\.combineIntoDocx\(userId, ids, includeAnswers, title\)/.test(svc),
    'title 必须继续下传到两种格式的实现')
  c.ok(/titleOverride\?: string/.test(svc), '底层实现仍保留 titleOverride（D-139 既有能力）')
})

m.test('C5 保存成功后工作台整体清空，离开守卫不再误报', (c) => {
  const s = read('src/pages/recognize/index.tsx')
  const helper = slice(s, 'const clearWorkspaceAfterSave = () => {', '/** D-125：丢弃上次的草稿')
  for (const setter of ['setRestoredAt(0)', 'setPaperImage(\'\')', 'setDrafts([])', 'setBoardPages([])', 'setSplitQuestions([])', 'setPageText([])', 'clearDraft(RECOG_DRAFT_KEY)']) {
    c.ok(helper.includes(setter), `${setter} 必须一起清（漏一项 draftCount 就仍 >0）`)
  }
  c.ok(/const draftDirty = !!restoredAt \|\| draftCount > 0/.test(s), '守卫仍以实质内容为唯一判据')
  const after = s.slice(s.indexOf('const clearWorkspaceAfterSave'))
  const calls = after.match(/clearWorkspaceAfterSave\(\)/g) || []
  c.ok(calls.length >= 4, `三条保存路径＋丢弃草稿都要清工作台（当前 ${calls.length} 处）`)
  const direct = slice(after, 'const handleSaveImageDirect = async () => {', 'const subjectIndex =')
  c.ok(/clearWorkspaceAfterSave\(\)/.test(direct), '🔴 「以图片形式保存」成功也必须清工作台')
  c.ok(!/clearDraft\(RECOG_DRAFT_KEY\)[\s\S]{0,80}setPaperImage\(''\)/.test(direct), '不能再只清旧的两项')
})

m.test('C6 手工模式文案与空态说清账号/数据边界', (c) => {
  const s = read('src/pages/summary/index.tsx')
  c.ok(/手动选中：已带入复习本勾选的 \{manualIds\.length\} 条/.test(s), '横幅用「条」而不是「道题」（含图片）')
  c.ok(/题目和「以图片形式保存」的整页图都会合成/.test(s), '必须解释图片也在导出范围内')
  c.ok(/勾选的内容没有可打印项/.test(s), '空选不能再说成「没有题目」')
  c.ok(/请回复习本重新勾选后再生成/.test(s), '手工空态给出可执行的恢复路径')
})
export default m
