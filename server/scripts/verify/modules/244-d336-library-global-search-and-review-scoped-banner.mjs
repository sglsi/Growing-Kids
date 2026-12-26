// 模块 244：D-336 资料库全局搜（跨子文件夹并显示路径）+ 复习本横幅/开始复习按当前筛选同步
//
// ── 触发（思傅 2026-12-26）────────────────────────────────────────────────────
//   「在资料库中进行搜题时，当前应该是只显示根文件夹目录下搜索到的文件，对于子文件夹下
//     搜索到的文件如何显示，因为当点入子文件夹后，搜索功能应切换到了进入子文件夹目录的
//     功能；选择今天/近2天/近3天后，同步应该将今天该复习X题及下部的『开始复习（X题）』
//     的信息也随之进行同步」
//   AskUserQuestion 思傅拍板：① 全局搜并显示路径；② 全部按筛选同步（接受改变间隔复习语义）。
//
// ── 口径（D-336）───────────────────────────────────────────────────────────────
//   ① 资料库：keyword 非空 ⇒ load() 不传 folder_id（fid=undefined），后端 applyCommon
//      不加目录条件，命中覆盖全部文件夹；命中卡片用 folderPathOf(folders, d.folder_id)
//      显示所属路径；enterFolder() 清空 keyword ⇒ 切回「浏览该目录」。
//   ② 复习本：scopedFilter=有时间段/学科/关键词/标签/只看今日到期筛选 ⇒ 横幅题数、
//      「开始复习（X 题）」与 startQueue 队列三者同源，均按当前筛选取题；
//      无筛选（默认「全部」）时仍用 sum.due_today 与 due:true，间隔复习语义不变。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M244', 'D-336 资料库全局搜与路径显示 + 复习本横幅/队列按筛选同步')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const LIB = 'src/pages/library/index.tsx'
const SUBJ = 'src/pages/subject/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-26.md'

m.test('A1 资料库全局搜：keyword 非空时不传 folder_id，浏览态仍按当前目录', (c) => {
  const s = read(LIB)
  c.ok(/const fid = kw \? undefined : folderQuery\(\)/.test(s),
    '搜索时须忽略当前文件夹（不传 folder_id），浏览态才按当前目录过滤')
  c.ok(/D-336/.test(s) && /全库跨子文件夹搜索/.test(s), '须注释说明全局搜口径')
  c.ok(s.includes('folderId: fid ||'), '缓存 key 仍带目录（D-068/M52 断言不破）')
  c.ok(s.includes('folderId: fid,'), 'fetchLibrary 仍透传 fid（搜索时 undefined）')
  c.ok(/const enterFolder = \(id: string \| null\) => \{[\s\S]{0,180}setKeyword\(''\)/.test(s),
    '点进子文件夹须清空搜索词，切回目录浏览')
})

m.test('A2 资料库命中卡片显示所属目录路径 + 计数/空态口径', (c) => {
  const s = read(LIB)
  c.ok(/const docFolderPath = \(folderId: string \| null \| undefined\): string => \{[\s\S]{0,200}folderPathOf\(folders, folderId\)/.test(s),
    '须用共享 folderPathOf 计算命中文件所属目录路径')
  c.ok(/path\.map\(\(f\) => f\.name\)\.join\(' › '\)/.test(s), '路径用 › 拼接层级')
  c.ok(/keyword \? \([\s\S]{0,120}docFolderPath\(d\.folder_id\)/.test(s), '搜索命中卡片须显示 📁 路径')
  c.ok(/全部文件夹中找到 \$\{total\} 份资料/.test(s), '搜索态计数行须说明「全部文件夹」')
  c.ok(/已在全部文件夹（含子文件夹）/.test(s), '搜索无结果提示须说明已含子文件夹')
})

m.test('A3 复习本横幅与开始复习按当前筛选同步', (c) => {
  const s = read(SUBJ)
  c.ok(/const scopedFilter = !!\(range !== 'all' \|\| activeSinceRef\.current \|\| activeSubject \|\| keyword \|\| activeTag \|\| dueOnly\)/.test(s),
    'scopedFilter 须覆盖时间段/学科/关键词/标签/到期五种筛选')
  c.ok(/const bannerDue = scopedFilter \? total : \(sum\?\.due_today \?\? 0\)/.test(s),
    '有筛选时横幅题数取当前筛选命中 total，无筛选时仍取 sum.due_today')
  c.ok(/scopedFilter \? `当前筛选 \$\{bannerDue\} 题` : `今天该复习 \$\{bannerDue\} 题`/.test(s),
    '横幅文案须随筛选态切换（当前筛选 / 今天该复习）')
  c.ok(/开始复习（\{Math\.min\(bannerDue, QUEUE_MAX\)\} 题）/.test(s),
    '「开始复习（X 题）」须用 bannerDue，与横幅同源')
  c.ok(/fetchTimeline\(scopedFilter[\s\S]{0,400}since: activeSinceRef\.current[\s\S]{0,200}due: dueOnly \|\| undefined[\s\S]{0,120}\{ scope: 'review', due: true, page: 1, pageSize: QUEUE_MAX \}\)/.test(s),
    'startQueue 有筛选时带当前筛选条件（含 since），无筛选时仍 due:true')
})

m.test('C1 台账 D-336 + 当日日志', (c) => {
  c.ok(/## D-336/.test(read(DECISION)), 'decision-log 须有 D-336 条目')
  c.ok(/D-336/.test(read(LOG)), '当日日志 2026-12-26.md 须记录 D-336')
})

export default m
