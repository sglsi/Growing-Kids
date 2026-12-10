// 模块 171：D-239 数学符号三学段覆盖与插入安全
//
// 背景（思傅 2026-12-10：「核对高中、初中、小学所能涉及的数学符号，
//   按照当前通用分类标准，补充完善项目中的数学符号」）：
//   旧表 55 个常用符号里，小学一年级就要用的 < > 竟然没有；高中必修一
//   集合符号（⊂⊆⊃⊇∁∀∃）、数集（ℕℤℚℝℂ）、逻辑连接词（∧∨¬⇐）全缺。
//   本模块锁三件事：① 四固定页签不被动；② 三学段刚需符号齐全；
//   ③ 新增符号不与 readableToLatex 的特殊前缀/分数切分冲突。
//
// 🔴 不宣称任何学习效果；只锁「符号存在、可安全插入」这一数据契约。
//    Unicode 字形在 iOS/Android 系统字体里的显示仍需真机验收，本模块不覆盖。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M171', 'D-239 数学符号三学段覆盖与插入安全')
const ROOT = path.resolve(process.cwd(), '..')
const FILE = 'src/components/math-symbol-bar.tsx'
const raw = fs.readFileSync(path.join(ROOT, FILE), 'utf8')

/** 去注释，避免把注释里提到的符号当成实现 */
const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const TABS = ['常用符号', '希腊字母', '公式模板', '常用序号']

/** 取某个页签的源码区间（到下一个页签开始处） */
function groupOf(name) {
  const at = src.indexOf(`label: '${name}'`)
  if (at < 0) return ''
  const starts = TABS.map((t) => src.indexOf(`label: '${t}'`)).filter((p) => p >= 0).sort((a, b) => a - b)
  const next = starts.find((p) => p > at)
  return src.slice(at, next === undefined ? src.length : next)
}

/** 取显式 chip 对象（希腊字母页是 map 展开，不在此列） */
function chipsOf(name) {
  const out = []
  const re = /\{\s*label:\s*'([^']*)'\s*,\s*insert:\s*'([^']*)'\s*\}/g
  let mm
  const group = groupOf(name)
  while ((mm = re.exec(group))) out.push({ label: mm[1], insert: mm[2] })
  return out
}

const common = chipsOf('常用符号')
const templates = chipsOf('公式模板')
const commonLabels = new Set(common.map((c) => c.label))

/** 三学段刚需（按数学符号通用功能分类；label 口径，因为减号 insert 是 ASCII） */
const REQUIRED = {
  '小学·关系与运算': ['<', '>', '=', '+', '−', '×', '÷', '√', '½', '⅓', '¼', '⅔', '¾', '∶', '°', '%'],
  '初中·不等式与几何证明': ['≤', '≥', '≠', '≈', '±', '∓', '⊥', '∥', '∠', '△', '≌', '∽', '∵', '∴', '∣'],
  '高中·集合数集逻辑概率': ['∈', '∉', '⊂', '⊆', '⊃', '⊇', '∪', '∩', '∅', '∁', '∀', '∃',
    'ℕ', 'ℤ', 'ℚ', 'ℝ', 'ℂ', '⇒', '⇐', '⇔', '∧', '∨', '¬', '∏', '∞'],
}

/** 2026-12-10 新增，须确认不与 readableToLatex 的特殊模式冲突 */
const ADDED = ['<', '>', '∣', '∓', '∶', '⅔', '¾', '∏', '⊂', '⊆', '⊃', '⊇', '∁', '∀', '∃',
  'ℕ', 'ℤ', 'ℚ', 'ℝ', 'ℂ', '⇐', '↔', '∧', '∨', '¬', '□']

m.test('四个固定页签仍在，顺序未被改动（D-171/D-172）', async (c) => {
  const positions = TABS.map((t) => src.indexOf(`label: '${t}'`))
  c.ok(positions.every((p) => p >= 0), `页签缺失：${TABS.filter((_, i) => positions[i] < 0).join('/')}`)
  c.ok(positions.every((p, i) => i === 0 || p > positions[i - 1]), `页签顺序被改动：${positions.join(',')}`)
})

for (const [stage, labels] of Object.entries(REQUIRED)) {
  m.test(`${stage}：${labels.length} 个刚需符号齐全`, async (c) => {
    const missing = labels.filter((s) => !commonLabels.has(s))
    c.ok(missing.length === 0, `缺失：${missing.join(' ')}`)
  })
}

m.test('常用符号页 label / insert 均无重复且非空', async (c) => {
  for (const key of ['label', 'insert']) {
    const vals = common.map((x) => x[key])
    c.ok(vals.every((v) => typeof v === 'string' && v.length > 0), `${key} 有空值`)
    const dup = vals.filter((v, i) => vals.indexOf(v) !== i)
    c.ok(dup.length === 0, `${key} 重复：${[...new Set(dup)].join(' ')}`)
  }
  c.ok(common.length >= 80, `常用符号页仅 ${common.length} 个，疑似被误删`)
})

m.test('公式模板含排列数/连乘/极限/取整（高中概率与数列）', async (c) => {
  const labels = new Set(templates.map((t) => t.label))
  for (const t of ['组合数', '排列数', '求和', '连乘', '极限', '取整']) {
    c.ok(labels.has(t), `模板缺失：${t}`)
  }
})

m.test('新增符号不触发 readableToLatex 的特殊切分（/ 与 √→← 前缀）', async (c) => {
  for (const s of ADDED) {
    c.ok(commonLabels.has(s), `新增符号未落表：${s}`)
    c.ok(s !== '/', '`/` 会被当分数切分')
    c.ok(!/^[√→←]/.test(s), `${s} 会被当根号/向量前缀吞参数`)
  }
})

// ── D-240（2026-12-10）：公式模板只显示一行 + 分数/绝对值/幂插错 ──
const CURSOR = '\\u0001' // 源码字面（TS 里写 '\u0001'）

/** 还原源码里的 \u0001 转义为真实控制字符，再按共享解析规则算纯文本 */
function parseSnippet(source) {
  const s = source.replace(/\\u0001/g, '\u0001')
  const marker = s.indexOf('\u0001')
  const plain = s.split('\u0001').join('')
  return { plain, caretOffset: marker >= 0 ? marker : plain.length }
}

m.test('D-240：公式模板页走多行网格（四页统一，⛔ 不得退回横滑单行）', async (c) => {
  const group = groupOf('公式模板')
  c.ok(/wrap:\s*true/.test(group), '公式模板页缺 wrap:true，会退回横滑单行（17 个模板只露一行）')
})

m.test('D-240：模板光标标记统一用 U+0001，⛔ 不许再用 `|`', async (c) => {
  for (const t of templates) {
    if (t.label === '绝对值') continue // 绝对值本身合法含 |
    c.ok(!t.insert.includes('|'), `模板「${t.label}」仍用 \`|\` 当光标标记`)
    c.ok(t.insert.includes(CURSOR), `模板「${t.label}」没有 U+0001 标记`)
  }
  // 两处插入逻辑必须共用同一解析函数（⛔ 不许再各写 replace）
  const insertHook = fs.readFileSync(path.join(ROOT, 'src/lib/use-symbol-insert.ts'), 'utf8')
  const editor = fs.readFileSync(path.join(ROOT, 'src/components/answer-editor.tsx'), 'utf8')
  c.ok(/replace\('\|',\s*''\)/.test(insertHook) === false, 'use-symbol-insert.ts 仍有 replace(|)')
  c.ok(/replace\('\|',\s*''\)/.test(editor) === false, 'answer-editor.tsx 仍有 replace(|)')
  c.ok(/parseSymbolSnippet/.test(editor), 'answer-editor.tsx 未复用 parseSymbolSnippet')
})

m.test('D-240：「我常用」页按 label 取最新 insert，不照抄历史 `|` 模板', async (c) => {
  const group = groupOf('公式模板')
  const bar = fs.readFileSync(path.join(ROOT, FILE), 'utf8')
  c.ok(/latestInsert/.test(bar), '缺 latestInsert 映射：老用户「我常用」会插入旧 `|` 模板')
  c.ok(/latestInsert\.get\(r\.label\)/.test(bar), '「我常用」chips 未用最新 insert 覆盖历史值')
  c.ok(group.length > 0, '公式模板页为空')
})

m.test('D-240：分数/绝对值/幂/下标模板插入结果正确（原 bug 回归）', async (c) => {
  const byLabel = Object.fromEntries(templates.map((t) => [t.label, t]))
  // 旧 bug：单字符替换只删第一个 ⇒ 分数插入 `()/(|)`、绝对值插入 `(|)`、幂插入 `^()`
  const plainOf = (label) => parseSnippet(byLabel[label].insert).plain
  c.ok(plainOf('分数') === '()/()', `分数模板插入结果错：实得 ${plainOf('分数')}（期望 ()/()）`)
  c.ok(plainOf('绝对值') === '||', `绝对值模板插入结果错：实得 ${plainOf('绝对值')}（期望 ||）`)
  c.ok(plainOf('幂') === 'x^()', `幂模板必须有底数 x：实得 ${plainOf('幂')}（期望 x^()）`)
  c.ok(plainOf('下标') === 'x_()', `下标模板必须有底数 x：实得 ${plainOf('下标')}（期望 x_()）`)
  c.ok(plainOf('平均数') === '(上划线)', `平均数模板插入结果错：实得 ${plainOf('平均数')}`)
  // 光标落点在标记处（不是固定末尾）
  c.ok(parseSnippet(byLabel['分数'].insert).caretOffset === 1, '分数光标应落在分子括号内')
  c.ok(parseSnippet(byLabel['绝对值'].insert).caretOffset === 1, '绝对值光标应落在两条竖线中间')
  c.ok(parseSnippet(byLabel['幂'].insert).caretOffset === 3, '幂光标应落在指数括号内')
})

export default m
