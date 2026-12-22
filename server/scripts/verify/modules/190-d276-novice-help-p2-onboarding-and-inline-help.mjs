// 模块 190：D-276 新手帮助 P2 —— L0 首用三步条 + 空态内联帮助 + 重来入口 + 记忆/文档编辑/我的入口（P-117）
//
// ── 背景 ────────────────────────────────────────────────────────────────────
//   GK-SRS-25 P2（§4.1 目标 3、§7.1 路径 A、§7.3 路径 C、§8.4 状态机、§8.3 触发矩阵）：
//   首用者首页顶部 3 步细条（本机状态机、可关、≥5 题退场、隐私同意前/年级提示未处理时不显示）；
//   空态/失败态就地给内联帮助文字链；「我的 → 学习手册」底部「重新显示新手上路」；
//   记忆页、文档编辑页（及我的页）新增页内「? 帮助」。纯前端、纯静态：零网络、零上报。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 纯状态机：onboarding.ts 零 Taro/零网络，键/常量/纯函数齐全
//   A2 状态机行为：1/3→2/3→3/3→导出确认→退场；关闭 7 天；≥5 题退场；重置 force 再显示；脏数据归一
//   A3 首页细条：单行 bg-muted、✕ 可关、隐私同同意回调后显示、年级提示未处理时让位、不拦路
//   A4 内联帮助：EmptyState/EmptyCard 支持 helpLabel+helpTopic；8 处空态/失败态均有文字链
//   A5 新入口：记忆（搜索行右）/ 文档编辑（标题行右）/ 我的（身份行右），均嵌入已有行、不独占行
//   A6 进度打点与落点：详情记 edit、汇总/详情导出记 export、首页记 input；「去我的文档」一次性标记
//   B1 重来入口：学习手册底部「重新显示新手上路」→ 重置 + 回首页
//   B2 台账：GK-SRS-25 状态更新；P-117 / D-276 在场；规则 04 记录

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M190', 'D-276 新手帮助 P2（首用三步条 + 空态内联帮助）')

const ROOT = path.resolve(process.cwd(), '..')
const ONBOARD = 'src/lib/onboarding.ts'
const STORE = 'src/lib/onboarding-store.ts'
const ENTRY = 'src/components/help-entry.tsx'
const EMPTY_STATE = 'src/components/ui/feedback/empty-state.tsx'
const FILTER_HEADER = 'src/components/filter-header.tsx'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const SUMMARY = 'src/pages/summary/index.tsx'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const LIBRARY = 'src/pages/library/index.tsx'
const MEMORY = 'src/pages/memory/index.tsx'
const DOC_EDITOR = 'src/pages/doc-editor/index.tsx'
const PROFILE = 'src/pages/profile/index.tsx'
const GUIDE = 'src/pages/guide/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const CONSENT = 'src/components/policy-consent.tsx'
const SRS25 = 'docs/design/GK-SRS-25-新手操作帮助与引导流程设计.md'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-117-新手帮助P2-首用三步条与空态内联帮助-D276.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'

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

async function loadOnboarding(tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(ONBOARD), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 纯状态机：onboarding.ts 零 Taro / 零网络，键与纯函数齐全', (c) => {
  const s = code(ONBOARD)
  c.ok(!/from '@tarojs\/taro'|require\('@tarojs\/taro'\)/.test(s), '纯状态机不得依赖 Taro')
  c.ok(!/Taro\.|request\(|fetch\(|setStorage|getStorage/.test(s), '纯状态机不得触网/写存储')
  c.ok(/export const ONBOARDING_KEY = 'gk:onboarding:v1'/.test(s), '存储键必须是 gk:onboarding:v1')
  for (const fn of ['emptyOnboarding', 'normalizeOnboarding', 'withDone', 'withDismissed', 'withSeen', 'withReset', 'resolveOnboardBanner']) {
    c.ok(new RegExp(`export function ${fn}\\(`).test(s), `缺纯函数 ${fn}`)
  }
  c.ok(/ONBOARDING_DISMISS_DAYS = 7/.test(s), '关闭后 7 天内不再出现')
  c.ok(/ONBOARDING_QUIET_QUESTIONS = 5/.test(s), '题数 ≥5 自动退场')
  const st = code(STORE)
  c.ok(/Taro\.getStorageSync\(ONBOARDING_KEY\)/.test(st) && /Taro\.setStorageSync\(ONBOARDING_KEY/.test(st), '存储封装须读写本机同一键')
  c.ok(!/Taro\.request\(|wx\.request\(|\bfetch\(/.test(st), '存储封装不得有网络请求')
})

m.test('A2 状态机行为：三步推进 / 关闭 7 天 / ≥5 题退场 / 重置 / 脏数据归一', async (c) => {
  const o = await loadOnboarding('m190-onboard')
  const now = 1800000000000
  const base = o.emptyOnboarding()
  c.eq(base.v, 1, '初始 v=1')
  c.eq(o.normalizeOnboarding('garbage').done.length, 0, '脏数据须退回初始态')
  c.eq(o.normalizeOnboarding({ v: 2, done: ['input'] }).dismissed, false, '版本不符按初始态')

  const s1 = o.resolveOnboardBanner(base, { questionCount: 0, now })
  c.ok(s1 && s1.step === 1 && s1.phase === 'input' && s1.action === 'photo', '0 题 → 1/3 去拍照')
  const s2 = o.resolveOnboardBanner(base, { questionCount: 2, now })
  c.ok(s2 && s2.step === 2 && s2.phase === 'edit' && s2.action === 'open-latest', '有题未看详情 → 2/3 看最近题目')

  const markedInput = o.withDone(base, 'input', now)
  const s3 = o.resolveOnboardBanner(markedInput, { questionCount: 2, now })
  c.ok(s3 && s3.step === 2, '仅 input 完成仍先引导看题（2/3）')
  const markedEdit = o.withDone(markedInput, 'edit', now)
  const s4 = o.resolveOnboardBanner(markedEdit, { questionCount: 2, now })
  c.ok(s4 && s4.step === 3 && s4.phase === 'export' && s4.action === 'go-review', '看过详情未导出 → 3/3 去复习本')

  const markedExport = o.withDone(markedEdit, 'export', now)
  c.eq(markedExport.exportedAt, now, '导出须记 exportedAt')
  const s5 = o.resolveOnboardBanner(markedExport, { questionCount: 2, now: now + 1000 })
  c.ok(s5 && s5.phase === 'exported' && s5.action === 'go-docs', '导出后 1 天内显示「成品在我的文档」')
  c.eq(o.resolveOnboardBanner(markedExport, { questionCount: 2, now: now + 25 * 3600000 }), null, '导出确认态过期后退场')
  c.eq(o.resolveOnboardBanner(base, { questionCount: 5, now }), null, '≥5 题不再出现（熟手少打扰）')

  const dismissed = o.withDismissed(base, now)
  c.eq(o.resolveOnboardBanner(dismissed, { questionCount: 0, now: now + 86400000 }), null, '关闭后 7 天内不再出现')
  c.ok(!!o.resolveOnboardBanner(dismissed, { questionCount: 0, now: now + 8 * 86400000 }), '超过 7 天可再出现')

  const reset = o.withReset(now)
  c.eq(reset.done.length, 0, '重置须清进度')
  c.eq(reset.dismissed, false, '重置须解除关闭')
  c.ok(!!o.resolveOnboardBanner(reset, { questionCount: 8, now }), '重置后老用户（≥5 题）也能再看到')

  const twice = o.withDone(markedInput, 'input', now)
  c.ok(twice === markedInput, '同一步重复记完成须幂等（不重复写）')
  c.ok(o.withSeen(base, now).seenAt === now, 'seenAt 只记一次')
})

m.test('A3 首页细条：单行可关、隐私同意后显示、年级提示未处理时让位、不拦路', (c) => {
  const idx = code(INDEX)
  c.ok(/from '@\/lib\/onboarding'/.test(idx) && /from '@\/lib\/onboarding-store'/.test(idx), '首页须引入状态机与存储封装')
  c.ok(/hasAgreedPolicy\(\)/.test(idx), '隐私未同意前不显示细条')
  c.ok(/<PolicyConsent onAgreed=\{/.test(idx) && /setPolicyOk\(true\)/.test(idx), '同意隐私后须立即允许显示细条')
  c.ok(/gradeNoticePending = !userGrade && !gradeNoticeOff/.test(idx) && /!gradeNoticePending/.test(idx), '年级提示未处理时先让位')
  c.ok(/resolveOnboardBanner\(onboard, \{ questionCount: questionCountForOnboard \}\)/.test(idx), '走纯函数解析当前步骤')
  c.ok(/onboardBanner\.step\}\/3 · \$\{onboardBanner\.hint\}/.test(idx), '细条显示「N/3 · 一句话」')
  c.ok(/bg-muted/.test(idx) && /onClick=\{dismissOnboard\}/.test(idx) && />✕<\/Text>/.test(idx), '细条 bg-muted + 可关闭')
  c.ok(/onClick=\{runOnboardAction\}/.test(idx), '细条主行动可点')
  c.ok(/markOnboardingDone\('input'\)/.test(idx), '已有题时记录步骤 1')
  c.ok(/subject_docs_pending/.test(idx) && /Taro\.switchTab\(\{ url: '\/pages\/subject\/index' \}\)/.test(idx), '去我的文档走 switchTab + 一次性标记')
  c.ok(!/Taro\.request\(|wx\.request\(/.test(idx), '首用条不得触网')
  c.ok(/setOnboard\(dismissOnboarding\(\)\)/.test(idx), '关闭把状态写入本机')
})

m.test('A4 空态内联帮助：EmptyState/EmptyCard 支持文字链，8 处均有入口', (c) => {
  const es = code(EMPTY_STATE)
  c.ok(/helpLabel\?: string/.test(es) && /helpTopic\?: HelpTopic/.test(es), 'EmptyState 须支持 helpLabel/helpTopic')
  c.ok(/<InlineHelpLink topic=\{helpTopic\} label=\{helpLabel\}/.test(es), 'EmptyState 须渲染文字链')
  const fh = code(FILTER_HEADER)
  c.ok(/helpLabel\?: string; helpTopic\?: HelpTopic/.test(fh) && /helpLabel=\{helpLabel\} helpTopic=\{helpTopic\}/.test(fh),
    'EmptyCard 须透传 helpLabel/helpTopic')
  const entry = code(ENTRY)
  c.ok(/export function InlineHelpLink/.test(entry) && /onClick=\{\(\) => openHelp\(topic\)\}/.test(entry), 'InlineHelpLink 复用 openHelp')
  c.ok(/text-sm/.test(entry) && /color: BRAND_TEXT/.test(entry), '文字链为 14px 品牌色次级链接（D-302 上提，ui-check V3 新增文件不得含 text-xs）')

  const idx = code(INDEX)
  c.ok(/helpLabel="不知道怎么开始？看 3 步上手"/.test(idx) && /helpTopic="start"/.test(idx), '首页空态 → start')
  const subj = code(SUBJECT)
  c.ok(/helpLabel="复习是怎么安排的"/.test(subj) && /helpTopic="review"/.test(subj), '复习本无到期 → review')
  c.ok(/title="没有符合条件的题"/.test(subj) && /helpLabel="筛选怎么用"/.test(subj) && /helpTopic="organize"/.test(subj), '复习本筛空 → organize')
  const sum = code(SUMMARY)
  c.ok(/helpLabel="怎么选出能打印的题"/.test(sum) && /helpTopic="export"/.test(sum), '汇总空态 → export')
  const lib = code(LIBRARY)
  c.ok(/helpLabel="怎样按内容搜"/.test(lib) && /helpTopic="library"/.test(lib), '资料库搜不到 → library（D-279 改用「怎样按内容搜」）')
  const rec = code(RECOGNIZE)
  c.ok(/setPaperOcrFailed\(true\)/.test(rec) && /<InlineHelpLink topic="input" label="识别不准怎么办"/.test(rec), '识别失败/空结果 → input')
  c.ok(/setDocError\(/.test(rec) && /<InlineHelpLink topic="import-doc" label="支持哪些文件、怎么导入"/.test(rec), '导入文档失败 → import-doc')
  const mem = code(MEMORY)
  c.ok(/<InlineHelpLink topic="memory" label="记忆怎么用"/.test(mem), '记忆空态 → memory')
})

m.test('A5 新增入口：记忆 / 文档编辑 / 我的 均嵌入已有行、不单独占行', (c) => {
  const mem = code(MEMORY)
  c.ok(/import \{ HelpEntry, InlineHelpLink \} from '@\/components\/help-entry'/.test(mem), '记忆页须引入帮助入口')
  c.ok(/<HelpEntry topic="memory" compact \/>/.test(mem), '记忆页入口指向 memory 主题')
  c.ok(/搜索 \+ 页内「\? 帮助」/.test(read(MEMORY)) || /HelpEntry topic="memory"/.test(mem), '记忆页入口须说明位置')
  c.ok(/<View className="px-4 pt-3 flex flex-row items-center gap-2">[\s\S]{0,1400}<HelpEntry topic="memory" compact \/>/.test(mem), '记忆页帮助须与搜索框同行')

  const doc = code(DOC_EDITOR)
  c.ok(/import \{ HelpEntry \} from '@\/components\/help-entry'/.test(doc), '文档编辑页须引入帮助入口')
  c.ok(/编辑 PDF' : '编辑 Word'[\s\S]{0,200}<HelpEntry topic="library" compact \/>/.test(doc), '文档编辑页帮助须在标题行右侧')
  c.ok(!/style=\{\{ width: 40 \}\}/.test(doc), '原右侧占位应被帮助入口替换')

  const prof = code(PROFILE)
  c.ok(/import \{ HelpEntry \} from '@\/components\/help-entry'/.test(prof), '我的页须引入帮助入口')
  c.ok(/<HelpEntry topic="account" compact \/>/.test(prof), '我的页入口指向 account 主题')
  c.ok(/匿名使用中（本机数据保留 30 天）[\s\S]{0,200}<HelpEntry topic="account" compact \/>/.test(prof), '我的页帮助须并入身份行')

  for (const [f, s] of [[MEMORY, mem], [DOC_EDITOR, doc], [PROFILE, prof]]) {
    c.ok(!/justify-end[^"]*">\s*<HelpEntry/.test(s), `${f} 不得出现独占一行的帮助入口`)
  }
  c.ok(/按录入 \/ 编辑 \/ 复习 \/ 导出 \/ 资料库查找 · 可搜索/.test(prof), '学习手册入口副标题须与 11 主题同步')
})

m.test('A6 进度打点与落点：详情记 edit、导出记 export、复习本消费我的文档标记', (c) => {
  const d = code(DETAIL)
  c.ok(/markOnboardingDone\('edit'\)/.test(d) && /\[item\?\.id\]/.test(d), '打开题目详情记 edit')
  c.ok(/markOnboardingDone\('export'\)/.test(d), '详情导出成功记 export')
  const sum = code(SUMMARY)
  c.ok(/markOnboardingDone\('export'\)/.test(sum), '汇总导出成功记 export')
  const subj = code(SUBJECT)
  c.ok(/subject_docs_pending/.test(subj) && /switchView\('docs'\)/.test(subj), '复习本须消费「去我的文档」标记')
  c.ok(/useDidShow\(\(\) => \{[\s\S]{0,400}subject_docs_pending/.test(subj), '一次性标记须在 useDidShow 消费')
})

m.test('B1 重来入口：学习手册底部「重新显示新手上路」→ 重置本机状态并回首页', (c) => {
  const g = code(GUIDE)
  c.ok(/import \{ resetOnboarding \} from '@\/lib\/onboarding-store'/.test(g), '学习手册须引入重置')
  c.ok(/resetOnboarding\(\)/.test(g), '点击须调用重置')
  c.ok(/重新显示新手上路/.test(g), '入口文案须为「重新显示新手上路」')
  c.ok(/Taro\.switchTab\(\{ url: '\/pages\/index\/index' \}\)/.test(g), '重置后回首页（tab 页只能 switchTab）')
  c.ok(/restartOnboarding/.test(g), '须有独立处理函数')
})

m.test('B2 台账：GK-SRS-25 状态、P-117、D-276、规则 04 均在场', (c) => {
  const srs = read(SRS25)
  c.ok(/P2 已实施（D-276 \/ P-117）/.test(srs), 'GK-SRS-25 状态须更新为 P2 已实施')
  c.ok(/实施记录（P2 \/ D-276/.test(srs), 'GK-SRS-25 须补 P2 实施记录')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '提案 P-117 须存在')
  c.ok(/## D-276/.test(read(DECISION)), 'decision-log 须含 D-276')
  c.ok(/D-276/.test(read(RULE04)), '规则 04 须记录 D-276')
})

export default m
