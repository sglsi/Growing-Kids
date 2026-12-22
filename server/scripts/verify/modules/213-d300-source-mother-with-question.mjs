// 模块 213：D-300 自动分题母卷随分题保存（不进资料库、一张母卷多题链接、详情页核对原卷）（P-141）
//
// ── 触发（思傅 2026-12-22 实测）──────────────────────────────────────────────
//   「刚发现在分题中的母卷都存储到资料库中的，本意不是这样操作，本意是母卷存储到分题的这些题目中，
//     即母卷与分题是强关联的，主要是方便用户在后期对题目进行核对（裁剪不合适或文字核对中存在失误）；
//     因为母卷被拆分为多题，只需存储一张母卷，其余题目能够链接到该母卷即可」
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 recognize：auto 保存分支不再 createLibrarySource / 不写 source_doc_id；
//      按页收 key 映射 sourceKeysByPage，每题按 segments 页序去重写 source_image_key(s)；
//      保存题图顺序不变、仍走 createTimelineBatch
//   A2 后端：QuestionContent 增 source_image_keys / TimelineItemWithUrl 增 source_image_urls；
//      buildPayload 过滤去重写 source_image_keys；withUrls 取 source_image_keys（回退 source_image_key）
//      逐个签名；source_doc_id 只保留读取；0048 迁移只删被题目引用的 paper_source（不释放引用/不删文件）
//   A3 详情页 + 前端类型：题目区「母卷（原卷）」卡片（在题图之前）+「看原卷（N 页）」+ previewImage；
//      api.ts / types/index.ts 字段同步
//   B1 旧门禁同步：M200 / M203
//   C1 文档闭环：P-141 六栏 / 台账 D-300 / 报告 / 规则 04 / MEMORY / 日志 / 手册 v3.8 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M213', 'D-300 自动分题母卷随分题保存不进资料库（P-141）')

const ROOT = path.resolve(process.cwd(), '..')
const RECOG = 'src/pages/recognize/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const API = 'src/services/api.ts'
const TYPES_FE = 'src/types/index.ts'
const SVC = 'server/src/timeline/timeline.service.ts'
const TYPES_BE = 'server/src/timeline/timeline.types.ts'
const MIG = 'migrations/0048_source_mother_with_question_d300.sql'
const PROPOSAL = 'docs/design/method/proposals/P-141-自动分题母卷随分题保存不进资料库-D300.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-300-自动分题母卷随分题保存-20261222.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-22.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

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

m.test('A1 recognize：自动分题保存不再建资料库母卷，改写 source_image_key(s) 随题链接', (c) => {
  const r = read(RECOG)
  const rc = code(RECOG)
  c.ok(!/^import[^\n]*createLibrarySource/m.test(r), 'D-300：recognize 须移除 createLibrarySource import')
  const start = rc.indexOf("if (mode === 'auto') {")
  const end = rc.indexOf('const picked = drafts.filter', start)
  c.ok(start > 0 && end > start, '须存在自动分题按框保存分支（mode===\'auto\'）')
  const auto = rc.slice(start, end)
  c.ok(!/createLibrarySource\s*\(/.test(auto) && !/source_doc_id/.test(auto),
    'D-300：自动分题保存不得再 createLibrarySource / 不得写 source_doc_id')
  c.ok(/const cropKeys: string\[\] = \[\]/.test(auto)
    && /const sourceKeysByPage = new Map<number, string>\(\)/.test(auto),
    '须用 sourceKeysByPage 按页收集来源母卷 key')
  c.ok(/if \(srcKey && !sourceKeysByPage\.has\(pageNo\)\) sourceKeysByPage\.set\(pageNo, srcKey\)/.test(auto),
    '同一来源页只记一个 key（多题共用同一张原图，不再每页建资料库条目）')
  c.ok(/const srcKeys: string\[\] = \[\]\s*\n\s*for \(const s of g\.segments\) \{\s*\n\s*const k = sourceKeysByPage\.get\(s\.page_index\)\s*\n\s*if \(k && !srcKeys\.includes\(k\)\) srcKeys\.push\(k\)\s*\n\s*\}/.test(auto),
    '每题须按 segments 页序去重取本题全部来源页 key（跨页题链接多页）')
  c.ok(/if \(!srcKeys\.length\) \{[\s\S]{0,220}const k = sourceKeysByPage\.get\(pageNo\)[\s\S]{0,60}if \(k\) srcKeys\.push\(k\)/.test(auto),
    'segments 缺 page_index 时须回退首段 / 草稿页号取来源 key')
  c.ok(/source_image_key: srcKeys\[0\], source_image_keys: srcKeys/.test(auto),
    'payload 须写 source_image_key: srcKeys[0] 与 source_image_keys: srcKeys')
  c.ok(/question: ''/.test(auto) && /ocr_text: ocrText/.test(auto) && /figure_mode: 'whole' as const/.test(auto)
    && /question_images: \[cropKeys\[gi\], \.\.\.figureKeys\]/.test(auto),
    '其余保存口径不变（题面空串、隐藏 OCR、整题图模式、题图+图形顺序）')
  c.ok(/await createTimelineBatch\(payloads\)/.test(auto) && /已存入收件箱 \$\{payloads\.length\} 题/.test(auto),
    '保存仍走 createTimelineBatch 一次批量入库并提示题数')
  c.ok(/母卷不再存成资料库条目/.test(r), '保留 D-300 注释说明（母卷随题而非资料库）')
})

m.test('A2 后端与迁移：source_image_keys 落库 + withUrls 签 source_image_urls + 0048 只清被题目引用的 paper_source', (c) => {
  const ty = read(TYPES_BE)
  c.ok(/source_image_key\?: string \| null/.test(ty) && /source_image_keys\?: string\[\]/.test(ty),
    'QuestionContent 须有 source_image_key / source_image_keys')
  c.ok(/source_image_urls\?: string\[\]/.test(ty), 'TimelineItemWithUrl 须有 source_image_urls?: string[]')
  c.ok(/source_doc_id 仅保留读取旧数据|source_doc_id\?: string \| null/.test(ty),
    'source_doc_id 仅保留旧数据读取')
  const svc = read(SVC)
  c.ok(/Array\.isArray\(c\.source_image_keys\)/.test(svc)
    && /const keys = Array\.from\(new Set\(c\.source_image_keys\.filter\(\(k\): k is string => typeof k === 'string' && !!k\)\)\)/.test(svc)
    && /return keys\.length \? \{ source_image_keys: keys \} : \{\}/.test(svc),
    'buildPayload 须过滤/去重后写 source_image_keys')
  c.ok(/const rawSrcKeys = Array\.isArray\(it\.content\?\.source_image_keys\) && it\.content\.source_image_keys\.length\s*\n\s*\? it\.content\.source_image_keys\s*\n\s*: \(it\.content\?\.source_image_key \? \[it\.content\.source_image_key\] : \[\]\)/.test(svc),
    'withUrls 须优先取 source_image_keys，空时回退 [source_image_key]')
  c.ok(/const srcKeys = Array\.from\(new Set\(rawSrcKeys\.filter\(\(k\): k is string => typeof k === 'string' && !!k\)\)\)/.test(svc)
    && /if \(srcKeys\.length\) \{\s*\n\s*enriched\.source_image_urls = await Promise\.all\(srcKeys\.map\(\(k\) => this\.storageService\.getPublicUrl\(k\)\)\)/.test(svc),
    'withUrls 须逐个签名成 source_image_urls')
  const mig = read(MIG)
  c.ok(/delete from library_docs l\s*\nwhere l\.source = 'paper_source'\s*\n\s*and exists \([\s\S]{0,220}from timeline_items t[\s\S]{0,180}t\.user_id = l\.user_id[\s\S]{0,80}t\.deleted_at is null[\s\S]{0,80}t\.kind = 'question'[\s\S]{0,80}t\.content->>'source_doc_id' = l\.id/.test(mig),
    '0048 须只删 source=paper_source 且被未删题目 content.source_doc_id 引用的资料库行（同 user_id）')
  c.ok(!/releaseMany|release\s*\(|delete\s+from\s+(storage|objects)|update\s+.*ref_count/i.test(mig),
    '0048 不得释放 blob 引用计数 / 不得删对象存储文件')
  c.ok(/幂等/.test(mig) && /不释放/.test(mig) && /不删对象存储文件/.test(mig) && /未被任何题目引用/.test(mig),
    '0048 注释须写明不释放引用 / 不删文件 / 不动独立另存母卷 / 幂等')
})

m.test('A3 详情页母卷卡片 + 前端类型 与 0048 顺序', (c) => {
  const d = code(DETAIL)
  const cardAt = d.indexOf('item?.source_image_urls?.length')
  const imgAt = d.indexOf('item?.question_image_urls?.length')
  c.ok(cardAt > 0 && imgAt > cardAt, '母卷卡片须位于题目区题图之前')
  c.ok(/母卷（原卷）/.test(d) && /裁剪不贴合或文字有误时，可对照原卷核对/.test(d),
    '卡片文案须为「母卷（原卷）」与核对说明')
  c.ok(/const urls = item\.source_image_urls \|\| \[\][\s\S]{0,120}Taro\.previewImage\(\{ current: urls\[0\], urls \}\)/.test(d),
    '点「看原卷」须 Taro.previewImage 预览全部来源页')
  c.ok(/看原卷\{item\.source_image_urls\.length > 1 \? `（\$\{item\.source_image_urls\.length\} 页）` : ''\}/.test(d),
    '多页来源须显示「看原卷（N 页）」')
  const api = read(API)
  c.ok(/source_image_key\?: string/.test(api) && /source_image_keys\?: string\[\]/.test(api),
    'api.ts TimelineContentPayload 须含 source_image_key / source_image_keys')
  const tf = read(TYPES_FE)
  c.ok(/source_image_key\?: string \| null/.test(tf) && /source_image_keys\?: string\[\]/.test(tf)
    && /source_doc_id\?: string \| null/.test(tf) && /source_image_urls\?: string\[\]/.test(tf),
    'types/index.ts QuestionContent / TimelineItem 字段须同步')
  const migFiles = fs.readdirSync(path.join(ROOT, 'migrations'))
  c.ok(migFiles.includes('0048_source_mother_with_question_d300.sql'), '迁移编号须为 0048')
})

m.test('B1 旧门禁同步：M200 / M203', (c) => {
  const readMod = (id) => read(`server/scripts/verify/modules/${id}`)
  const m200 = readMod('200-d286-low-contrast-doc-tone-and-whole-image-source.mjs')
  c.ok(m200.includes('D-300') && m200.includes('source_image_key: srcKeys\\[0\\]'), 
    'M200 须同步 D-300（不再 createLibrarySource，断言 source_image_key(s)）')
  const m203 = readMod('203-d290-quick-input-save-regular-question.mjs')
  c.ok(m203.includes('D-300') && m203.includes('sourceKeysByPage = new Map<number, string>') && m203.includes('source_image_keys: srcKeys'),
    'M203 B1 须同步 D-300（母卷随题保存断言）')
})

m.test('C1 文档闭环：P-141 六栏 / 台账 D-300 / 报告 / 规则 04 / MEMORY / 日志 / 手册 v3.8 / 说明书', (c) => {
  const p = read(PROPOSAL)
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-141 须含六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-141 ④ 须写 T/D/X 算子')
  c.ok(p.includes('M213'), 'P-141 须引用 M213')
  const dec = read(DECISION)
  c.ok(dec.includes('## D-300') && dec.includes('P-141'), 'decision-log 须记 D-300（P-141）')
  const rep = read(REPORT)
  c.ok(rep.includes('D-300') && rep.includes('source_image_keys') && rep.includes('source_image_urls'),
    '报告须写明 D-300 母卷随题实现要点')
  const rule = read(RULE04)
  c.ok(rule.includes('D-300') && rule.includes('source_image_urls') && rule.includes('0048'),
    '规则 04 须记 D-300 / source_image_urls / 0048')
  c.ok(read(MEMORY).includes('D-300'), 'MEMORY 须记 D-300')
  c.ok(read(LOG).includes('D-300'), '当日日志须记 D-300')
  const srs = read(SRS03)
  c.ok(/v3\.8/.test(srs) && srs.includes('D-300') && srs.includes('母卷（原卷）') && srs.includes('看原卷'),
    'GK-SRS-03 须升版 v3.8 并写明母卷（原卷）/ 看原卷')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('母卷（原卷）') && s.includes('看原卷') && s.includes('D-300') && s.includes('不进资料库'),
      `${label} 须写 D-300 母卷（原卷）/ 看原卷 / 自动分题母卷不进资料库`)
  }
})

export default m
