// 模块 243：D-334 检索关键词形近字归一（「一次函数」能找到 OCR 存成「—次函数」的题）
//
// ── 触发（思傅 2026-12-26）────────────────────────────────────────────────────
//   「为什么我在搜『一次函数』这个关键词的时候搜不到对应存储的题目，而且我是看着下面的
//     题干内容输入的关键词，请全面核对当前项目的检索功能」
//
// ── 生产实证（只读取证）─────────────────────────────────────────────────────
//   · 题目 4f7cc397-95f2-4a0a-938e-569f0b580ed8（用户 cc6d7b10…，数学，9 年级）：
//     content.question 与 content.ocr_text 里存的是「—次函数」（U+2014 破折号），
//     不是汉字「一次函数」；前者排第 9 位、后者第 17 位。
//   · 用生产 API 实测：keyword=一次函数 → total=0；keyword=—次函数 → total=1（标题 2026-12-21 第9题）。
//   · 根因：复习本检索只做字面 ilike 子串匹配，OCR 形近字（—≠一）不命中；
//     且关键词里的 PostgREST 语法字符（, 括号）未处理。
//
// ── 修复口径（D-334）─────────────────────────────────────────────────────────
//   ① 新增纯函数 server/src/shared/search-keyword.ts：
//      - sanitizeSearchKeyword：去首尾空白/压空白；, 半全角括号 → 通配 %（不截断 or 列表）；
//        引号/反斜杠/*/_ 剔除。
//      - expandSearchKeywordVariants：形近字分组展开（一/—/－/-/–/−/―/─、十/+、0/O/〇、
//        1/l/I、x/×），单字替换优先、双字组合仅在上限内，空格可去空白变体。
//      - buildKeywordOrFilter：字段 × 变体拼 PostgREST or 串，子句总数封顶 60；
//        空关键词返回 undefined（绝不生成 %%，否则等于查全表）。
//   ② timeline.service：检索字段从 5 个补全到 10 个（+solution/wrong_answer/
//      raw_ocr_text/error_analysis/stem），改用 buildKeywordOrFilter。
//   ③ library.service / memory.service 同一套归一化（资料库搜正文同样会被 OCR 错字挡住）。
//   ④ 不改库数据、不改判定层、不改迁移；DB 仍 30 表 / 48 迁移。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M243', 'D-334 检索关键词形近字归一 + 语法安全化')

const ROOT = path.resolve(process.cwd(), '..')
const HELPER = 'server/src/shared/search-keyword.ts'
const TL_SVC = 'server/src/timeline/timeline.service.ts'
const LIB_SVC = 'server/src/library/library.service.ts'
const MEM_SVC = 'server/src/memory/memory.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-26.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

async function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const src = read(rel)
  const js = ts.transpileModule(src, {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 纯函数：清理空白 / 语法字符安全化 / 空关键词不生成过滤', async (c) => {
  const h = await loadTs(HELPER, 'd334-search')
  c.eq(h.sanitizeSearchKeyword('  一次函数  '), '一次函数', '首尾空白必须去掉')
  c.eq(h.sanitizeSearchKeyword('一次\n函数'), '一次 函数', '换行折叠为空格')
  const withParen = h.sanitizeSearchKeyword('求f(x), 并计算 50%')
  c.ok(!/[,()，（）]/.test(withParen), '逗号/括号不得留在 or 表达式里（PostgREST 语法字符）')
  c.ok(!/[*_"\\]/.test(h.sanitizeSearchKeyword('a*b_c"d\\e')), '通配符 * / _ 与引号、反斜杠须剔除')
  c.eq(h.buildKeywordOrFilter(['title', 'content->>question'], '   '), undefined, '纯空白关键词返回 undefined')
  c.eq(h.buildKeywordOrFilter(['title'], ',,,'), undefined, '仅语法字符清理后为空也返回 undefined')
  c.eq(h.buildKeywordOrFilter([], '一次函数'), undefined, '无字段返回 undefined')
  // QA24-BUG-01：超长关键词按码点截断到 MAX_KEYWORD_LENGTH，杜绝 PostgREST or 串撑爆 500
  c.eq(h.MAX_KEYWORD_LENGTH, 200, '关键词长度上限须为 200')
  const huge = 'a'.repeat(5000)
  c.eq(Array.from(h.sanitizeSearchKeyword(huge)).length, 200, '5000 字关键词须截断到 200 码点')
  c.ok(h.buildKeywordOrFilter(['title'], huge).length <= 200 + 'title.ilike.%'.length + 2, 'or 串须受截断长度约束')
  const cjk = '一次函数'.repeat(100)
  c.eq(Array.from(h.sanitizeSearchKeyword(cjk)).length, 200, '中文超长关键词按码点截断，不劈开字符')
  const emoji = '😀'.repeat(300)
  c.eq(Array.from(h.sanitizeSearchKeyword(emoji)).length, 200, 'emoji 代理对按码点截断不产生孤立代理')
})

m.test('A2 形近字变体：一次函数 → 覆盖 —次函数 / －次函数 / -次函数 等 OCR 误识', async (c) => {
  const h = await loadTs(HELPER, 'd334-search')
  const variants = h.expandSearchKeywordVariants('一次函数')
  c.ok(variants[0] === '一次函数', '原词必须排第一')
  c.ok(variants.includes('—次函数'), '「一」被 OCR 识成破折号「—」必须能命中')
  c.ok(variants.includes('－次函数'), '全角减号「－」必须能命中')
  c.ok(variants.includes('-次函数'), '半角连字符「-」必须能命中')
  c.ok(variants.includes('–次函数'), '短破折号「–」必须能命中')
  c.ok(variants.every((v) => v.replace(/[一—－\-–−―─]/g, '一') === '一次函数'), '变体只能改形近字，不得篡改其它字')
  // 生产原题正文（截取）复演
  const storedQ = '23.如图，已知—次函数y=kx十b的图象与反比例函数y₂=m/x>0)的图象交于A(6-1)'
  c.ok(variants.some((v) => storedQ.includes(v)), '生产第 9 题正文（—次函数）必须被「一次函数」的某个变体命中')
  // 其它分组
  c.ok(h.expandSearchKeywordVariants('kx+b').includes('kx十b'), 'OCR 把 + 识成 十 也要能命中')
  c.ok(h.expandSearchKeywordVariants('x+1').some((v) => v.includes('×') || v.includes('十') || v.includes('l')), '多形近字应生成单字替换变体')
  c.ok(h.expandSearchKeywordVariants('', 8).length === 0, '空词无变体')
  c.ok(h.expandSearchKeywordVariants('一次函数', 3).length <= 3, '变体数受上限约束')
})

m.test('A3 or 过滤串：字段 × 变体、子句合法、总数封顶、覆盖隐藏 OCR', async (c) => {
  const h = await loadTs(HELPER, 'd334-search')
  const fields = ['title', 'content->>question', 'content->>ocr_text']
  const filter = h.buildKeywordOrFilter(fields, '一次函数')
  c.ok(typeof filter === 'string' && filter.length > 0, '非空关键词必须产出过滤串')
  c.ok(filter.includes('content->>question.ilike.%—次函数%'), '题干列须带破折号变体')
  c.ok(filter.includes('content->>ocr_text.ilike.%一次函数%'), '隐藏 OCR 列须被检索')
  const clauses = filter.split(',')
  c.ok(clauses.every((s) => /^[a-z_]+(?:->>[a-z_]+)?\.ilike\.%[^,]+%$/.test(s)), '每条子句必须是合法的 PostgREST ilike 子句')
  c.ok(clauses.length <= 60 && clauses.length % fields.length === 0, '子句总数 ≤ 60 且字段×变体成对')
  // 逗号/括号关键词不得破坏子句结构
  const tricky = h.buildKeywordOrFilter(['title', 'content->>question'], '求f(x), 并计算')
  c.ok(typeof tricky === 'string' && tricky.split(',').every((s) => s.includes('.ilike.%')), '逗号关键词仍须保持每条子句合法')
  // 多字段默认 60 子句上限：10 字段 × ≤6 变体
  const ten = [
    'title', 'content->>question', 'content->>answer', 'content->>solution', 'content->>wrong_answer',
    'content->>question_label', 'content->>ocr_text', 'content->>raw_ocr_text', 'content->>error_analysis', 'content->>stem',
  ]
  c.ok(h.buildKeywordOrFilter(ten, '一次函数').split(',').length <= 60, '10 字段场景子句数仍 ≤ 60')
  // 极端：200 字全是形近字（密集变体）× 10 字段，也须受总长度预算约束（QA24-BUG-01）
  const dense = '一次十0x'.repeat(30)
  const denseFilter = h.buildKeywordOrFilter(ten, dense)
  c.ok(denseFilter.length <= 6000, `密集形近字 10 字段 or 串 ${denseFilter.length} 须 ≤ 6000，防撑爆 PostgREST`)
})

m.test('B1 源接线：timeline / library / memory 三处共用归一化，字段补全', (c) => {
  const tl = read(TL_SVC)
  c.ok(/import \{ buildKeywordOrFilter \} from '\.\.\/shared\/search-keyword'/.test(tl), 'timeline 须引入统一归一化函数')
  c.ok(/const KEYWORD_SEARCH_FIELDS[\s\S]{0,600}'content->>ocr_text'/.test(tl), 'timeline 检索字段须保留隐藏 ocr_text')
  for (const f of ['content->>question', 'content->>answer', 'content->>solution', 'content->>wrong_answer', 'content->>raw_ocr_text']) {
    c.ok(tl.includes(`'${f}'`), `timeline 检索字段须覆盖 ${f}`)
  }
  c.ok(/buildKeywordOrFilter\(KEYWORD_SEARCH_FIELDS, query\.keyword\)/.test(tl), 'timeline 关键词分支必须走 buildKeywordOrFilter')
  c.ok(!/out\.or\(`title\.ilike\.\$\{kw\}/.test(tl), '不得退回裸字面 ilike（形近字不命中）')
  const lib = read(LIB_SVC)
  c.ok(/buildKeywordOrFilter\(fields, query\.keyword\)/.test(lib), 'library 关键词分支必须走统一归一化')
  c.ok(/OCR_INDEX_ENABLED[\s\S]{0,120}\['name', 'text_content', 'ocr_text'\]/.test(lib), 'library 须保留 name/text_content/ocr_text 三通道（受开关约束）')
  const mem = read(MEM_SVC)
  c.ok(/buildKeywordOrFilter\(\['title', 'content'\], keyword\)/.test(mem), 'memory 关键词分支必须走统一归一化')
})

m.test('C1 台账 D-334 / 当日日志', (c) => {
  c.ok(/## D-334/.test(read(DECISION)), 'decision-log 须有 D-334 条目')
  c.ok(fs.existsSync(path.join(ROOT, LOG)) && /D-334/.test(read(LOG)), '当日日志 2026-12-26.md 须记录 D-334')
})

export default m
