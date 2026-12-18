// 模块 122：P-063 P1 — 三层引导落地
//
// 思傅 2026-11-28 确认六题全按推荐，P1 = 空态主行动 + 情境提示 + 帮助中心。
// 决策映射：②A+C（空态卡片 + 情境提示）；④C（我的页入口 + 页内问号）。
//
// 🔴 边界：复用既有 guide 页与 EmptyState/EmptyCard，不新建页面、不造第二套组件；
//    帮助内容纯静态、零网络、零写；不宣称学习效果（M16 禁用词）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M122', 'P-063 P1 三层引导契约')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const code = (f) => read(f)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n')

const CONTENT = 'src/constants/help-content.ts'
const ENTRY = 'src/components/help-entry.tsx'
const GUIDE = 'src/pages/guide/index.tsx'
const PROFILE = 'src/pages/profile/index.tsx'

m.test('A1 帮助中心按任务组织、可搜索、问号直达', (c) => {
  const content = read(CONTENT)
  // P-114（D-273）：主题由 5 个扩为 11 个（delete 并入 edit/organize/library 的卡点与 FAQ）
  for (const topic of ['start', 'input', 'split', 'import-doc', 'edit', 'organize', 'review', 'export', 'library', 'memory', 'account']) {
    c.ok(content.includes(`topic: '${topic}'`), `任务分类 ${topic} 须存在`)
  }
  c.ok((content.match(/steps: \[/g) || []).length >= 11, '每类任务都要有可照做的步骤')
  c.ok(/export function searchHelpTasks/.test(content), '帮助内容源须导出纯函数 searchHelpTasks')
  c.ok(!/提分|掌握度|智能水平|ZPD|打卡/.test(content), '帮助文案不得含禁用宣称词（M16）')

  const guide = code(GUIDE)
  c.ok(/HELP_TASKS\.filter/.test(guide), '直达折叠须从任务清单筛出当前主题')
  c.ok(/onInput=\{\(e\) => setKeyword/.test(guide), '搜索框须真接输入事件')
  c.ok(/router\.params\?\.topic/.test(guide), '须接收页内问号带来的 topic')
  c.ok(/searchHelpTasks\(keyword\)/.test(guide), '搜索须走 searchHelpTasks 纯函数（不再只 includes）')
  c.ok(/HELP_TOPIC_IDS as string\[\]\)\.includes\(rawTopic\)/.test(guide), 'topic 须校验合法性后再定位')
  c.ok(/<Text className="block text-xl font-semibold text-foreground">学习手册<\/Text>/.test(guide),
    '保留既有「学习手册」标题（M48 D2 门禁），副标题说明帮助中心能力')
  c.ok(read(PROFILE).includes("url: '/pages/guide/index'"), '「我的」页固定入口仍在')
})

m.test('A2 页内问号覆盖录入/编辑/组卷三类情境', (c) => {
  const entry = code(ENTRY)
  c.ok(/Taro\.navigateTo/.test(entry) && /pages\/guide\/index/.test(entry), '问号须直达帮助中心')
  c.ok(/\?topic=\$\{topic\}/.test(entry), '问号须带情境参数')

  // P-114（D-273）：按页面主任务校正 —— library 资料库 / subject 复习 / export 汇总 / input 录入 / edit 详情
  const pages = [
    ['src/pages/index/index.tsx', 'input'],
    ['src/pages/library/index.tsx', 'library'],
    ['src/pages/detail/index.tsx', 'edit'],
    ['src/pages/subject/index.tsx', 'review'],
    ['src/pages/summary/index.tsx', 'export'],
  ]
  for (const [f, topic] of pages) {
    const s = code(f)
    c.ok(s.includes('import { HelpEntry }'), `${f} 须引入页内问号`)
    c.ok(s.includes(`<HelpEntry topic="${topic}"`), `${f} 须带正确的情境 topic=${topic}`)
  }
  const rec = code('src/pages/recognize/index.tsx')
  c.ok(/import \{[^}]*\bHelpEntry\b[^}]*\} from '@\/components\/help-entry'/.test(rec), 'src/pages/recognize/index.tsx 须引入页内问号')
  c.ok(/<HelpEntry topic=\{mode === 'split' \? 'split' : mode === 'doc' \? 'import-doc' : 'input'\} compact \/>/.test(rec),
    '录入页须随模式动态：split → split / doc → import-doc / 其余 → input')
})

m.test('A3 情境提示：识别失败给两条路，不露技术细节', (c) => {
  const rec = code('src/pages/recognize/index.tsx')
  c.ok(/const OCR_FAIL_HINT = '文字不易识别，已保留原图；可只存图，或重拍/.test(rec),
    '识别失败须说清「已保留原图 + 只存图/重拍」两条路')
  c.ok(/const OCR_FAIL_TOAST = '文字不易识别，可只存图或重拍'/.test(rec), 'Toast 同样平实')
  c.ok(!/title: e instanceof Error \? e\.message : '识别失败/.test(rec), '不得直接展示底层错误信息')
  c.ok(/const msg = OCR_FAIL_HINT/.test(rec), '面板错误统一走平实文案')

  const detail = code('src/pages/detail/index.tsx')
  c.ok((detail.match(/文字不易识别，已保留原图；可手动输入，或把图片裁清晰后再试/g) || []).length >= 2,
    '详情页识别失败两分支（空结果/异常）统一文案')
  c.ok(!/setOcrError\(e instanceof Error \? e\.message/.test(detail), '详情页不露底层错误')

  // 导出命名与删除后果已由 P0/M121 覆盖，这里只确认未回退
  const sum = code('src/pages/summary/index.tsx')
  c.ok(/科目 · N题 · 日期/.test(sum), '导出命名提示仍在')
  c.ok(/DELETE_IRREVERSIBLE_HINT/.test(read('src/lib/use-selection.ts')), '删除后果提示仍在')
})

m.test('A4 空态给一个主行动，加载失败不伪装成空态', (c) => {
  const idx = code('src/pages/index/index.tsx')
  c.ok(/actionLabel="去快速录入"/.test(idx) && /loadError \? \(/.test(idx), '首页：主行动 + 失败态分离')
  const subj = code('src/pages/subject/index.tsx')
  c.ok(/actionLabel="导入 \/ 录入题目"/.test(subj) && /loadError \? \(/.test(subj), '复习本：主行动 + 失败态分离')
  const lib = code('src/pages/library/index.tsx')
  c.ok(/actionLabel="导入文件"/.test(lib), '资料库：主行动是导入文件')
  const mem = code('src/pages/memory/index.tsx')
  c.ok(/记录第一段/.test(mem) && /清除筛选/.test(mem), '记忆：真空给主行动，筛空给清除筛选')
  const sum = code('src/pages/summary/index.tsx')
  c.ok(/actionLabel="去录入题目"/.test(sum), '汇总空态补主行动（原实现只有一句话）')
})

export default m
