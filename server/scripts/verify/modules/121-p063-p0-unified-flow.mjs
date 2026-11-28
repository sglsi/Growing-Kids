// 模块 121：P-063 P0 — 流程口径、手册回写、三区固化与删除契约
//
// 思傅 2026-11-28 确认 P-063 六题全按推荐，先落 P0：
//   ① 术语统一（资料库 / 我的文档 / 练习卷·答疑解惑两种用途）
//   ② SRS-03 手册回写（联网搜题 / AI 解题已下线，Tab 实际四项）
//   ③ 详情页三区顺序固化（D-162 + M119 已有实现，本模块锁「文档与实现一致」）
//   ④ 删除二次确认与不可逆文案统一（单条、批量都走 confirmDelete 唯一出口）
//
// ⛔ 不重造回收站（D-156）、不写 [图N]（D-155）、不恢复已下线的 AI 入口。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M121', 'P-063 P0 流程口径与删除契约')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const code = (f) => read(f)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n')

const DETAIL = 'src/pages/detail/index.tsx'
const CONFIG = 'src/app.config.ts'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const SUMMARY = 'src/pages/summary/index.tsx'
const MANUAL = 'docs/design/GK-SRS-03-用户使用手册.md'
const SELECTION = 'src/lib/use-selection.ts'

m.test('A1 面客术语统一：资料库 / 我的文档 / 导出用途', (c) => {
  const cfg = code(CONFIG)
  c.ok(/text: '资料库'/.test(cfg), '底部 Tab 面客名统一为「资料库」')
  c.ok(!/text: '(?:资料|文档)'/.test(cfg), '不再出现「资料」「文档」两个口径')

  const rec = code(RECOGNIZE)
  c.ok(!/保存后可联网搜题|无则留空后联网搜题/.test(rec), '识别页不得再指向已下线的联网搜题')
  c.ok(/资料库搜题/.test(read(RECOGNIZE)), '识别页改指实际存在的资料库检索')

  const sum = code(SUMMARY)
  c.ok(/在复习本「我的文档」可再次打开/.test(sum), '生成后明确告知去哪找成品')
  c.ok(/科目 · N题 · 日期/.test(sum), '生成前提示 D-166 归档命名规则')
})

m.test('A2 手册按实现回写：无 AI/联网搜题，Tab 实际四项', (c) => {
  const doc = read(MANUAL)
  const active = doc.split('## 变更记录')[0]
  c.ok(!/^\| (?:联网搜题|知识库|AI 解题) \|/m.test(active), '功能表不再列出已下线的三个入口')
  c.ok(!/详情页三个按钮/.test(active), '不再描述「三个按钮」的旧流程')
  c.ok(/## 6\. 查找参考答案（资料库搜题）/.test(doc), '§6 改为资料库搜题')
  c.ok(/本版本没有 AI 解题入口/.test(doc), '明示当前版本没有 AI 解题，避免按旧手册找入口')
  c.ok(!/\| 文档 \|/.test(doc) && !/底部五个 Tab/.test(doc), 'Tab 表改为实际四项，删掉不存在的「文档」Tab')
  c.ok(/资料库＝\*\*你存进来的资料\*\*/.test(doc), '说清资料库与我的文档的分工')
  c.ok(/科目 · N题 · 日期/.test(doc), '手册写明归档命名规则')
  c.ok(/v1\.1 \| 2026-11-28/.test(doc), '留下回写变更记录')
})

m.test('A3 三区顺序：手册描述与详情页实现一致（D-162/M119 固化）', (c) => {
  const doc = read(MANUAL)
  const sec5 = doc.slice(doc.indexOf('## 5. 查看与编辑题目'), doc.indexOf('## 6.'))
  const dq = sec5.indexOf('题目区')
  const da = sec5.indexOf('解答区')
  const ds = sec5.indexOf('相似 / 变式题')
  c.ok(dq > 0 && da > dq && ds > da, '手册顺序＝题目区 → 解答区 → 相似/变式题')

  const src = read(DETAIL)
  const b = src.indexOf("if (item && item.kind === 'image')")
  const q = src.indexOf('>题目区<', b)
  const a = src.indexOf('>解答图（答题卡）<', q)
  const aText = src.indexOf('>答案与解题过程<', a)
  const similar = src.indexOf('相似 / 变式题', aText)
  c.ok(q > b && a > q && aText > a && similar > aText, '实现顺序仍为 D-162 三区，本轮未回退')
  c.ok(fs.existsSync(path.join(ROOT, 'server/scripts/verify/modules/119-detail-section-order.mjs')),
    'M119 顺序门禁仍在，不重复造断言')
})

m.test('A4 删除不可逆文案收敛到唯一出口', (c) => {
  const sel = code(SELECTION)
  c.ok(/DELETE_IRREVERSIBLE_HINT = '删除后无法恢复，占用的空间会释放。'/.test(sel),
    '不可逆文案全站唯一出口')
  c.ok(/确定删除\$\{count > 1 \? `选中的 \$\{count\} \$\{noun\}` : `这 1 \$\{noun\}`\}吗？/.test(sel),
    '单条与批量都说清数量')
  c.ok(/labels\.slice\(0, 5\)/.test(sel) && /等共 \$\{labels\.length\} \$\{noun\}/.test(sel),
    '批量清单最多列 5 条，超出显示总数')
  c.ok(/reversible \? '' : `\\n\$\{DELETE_IRREVERSIBLE_HINT\}`/.test(sel),
    '只有非破坏性删除（文件夹移动）才省略不可逆提示')
  c.ok(!/deleted_at/.test(sel), '不重造回收站 / 软删除恢复入口（D-156）')

  for (const f of [
    'src/pages/index/index.tsx',
    'src/pages/subject/index.tsx',
    'src/pages/library/index.tsx',
    DETAIL,
    'src/pages/memory/index.tsx',
    'src/pages/memory/detail.tsx',
  ]) {
    const s = code(f)
    c.ok(!/title: '确认删除'|title: '删除记忆'|title: '批量删除'|title: '删除媒体'/.test(s),
      `${f} 不再自建删除确认弹窗`)
  }
})

m.test('A5 批量确认带清单、文件夹移动保留例外说明', (c) => {
  const idx = code('src/pages/index/index.tsx')
  const subj = code('src/pages/subject/index.tsx')
  const lib = code('src/pages/library/index.tsx')
  c.ok(/confirmDelete\(sel\.count, '条', \{[\s\S]{0,240}?labels:/.test(idx), '首页批量删题带清单')
  c.ok(/confirmDelete\(sel\.count, '条', \{[\s\S]{0,240}?labels:/.test(subj), '复习本批量删题带清单')
  c.ok(/confirmDelete\(selDocs\.count, '份资料', \{[\s\S]{0,200}?labels:/.test(subj), '批量删成品带清单')
  c.ok(/confirmDelete\(sel\.count, '份资料', \{[\s\S]{0,200}?labels:/.test(lib), '批量删资料带清单')
  c.ok(/reversible: true/.test(subj) && /里面的成品会移到上一级/.test(subj),
    '删文件夹不删内容，保留非破坏性说明、不误导为不可恢复')
})

export default m
