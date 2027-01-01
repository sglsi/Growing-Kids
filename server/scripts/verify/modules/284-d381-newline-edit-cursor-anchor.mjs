// 模块 284：D-381 换行编辑光标锚点源码锁（根因修复，禁止打补丁式 +1/-1）
//
// ── 取证（2027-01-01，思傅 C3y-实验 第 6 步回执 + gk-trace-01-01-212738.txt）──
// 行 35 结尾回车再删除后，原生 ta.onInput detail.cursor = 1816（行 35 结尾），
// 但 useCaret.track 用 diffCursor 覆盖成 1817（跨过 \n =「【行 36】」开头），
// 点「Ω 数学符号」时 dock.open pos=1817，面板自绘光标与插符号都落到下一行开头。
//
// ── 根因修复 ───────────────────────────────────────────────────────────────
// caret-decision.ts 新增纯函数 resolveNewlineEditCursor：仅当本次编辑片段含换行、
// 且原生 cursor 有效时采信原生真位；普通中间输入仍维持 diffCursor 优先（历史红线）。
// useCaret.track 只换结算函数，⛔ 不在 useSymbolDock.openSymbols / DockPanelEditor 里
// 加 +1/-1 特判（那是掩盖根因的补丁）。
//
// ── 影响面 ─────────────────────────────────────────────────────────────────
// use-caret 是详情页/记忆页/实验页共用的唯一光标簿记，本修为全站基础层修复。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { Module } from '../lib/harness.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const m = new Module('M284', 'D-381 换行编辑光标锚点源码锁（仅换行采信原生 cursor，禁补丁式偏移）')

const DECISION = 'src/utils/caret-decision.ts'
const CARET = 'src/utils/use-caret.ts'
const DOCK = 'src/lib/use-symbol-dock.ts'
const M12 = 'server/scripts/verify/modules/12-pure-functions.mjs'
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

m.test('A 纯函数只在换行编辑且原生 cursor 有效时采信原生值', (c) => {
  const s = read(DECISION)
  c.ok(/export function resolveNewlineEditCursor\(/.test(s), 'caret-decision.ts 导出 resolveNewlineEditCursor')
  c.ok(s.includes("edited.includes('\\n')") && s.includes("edited.includes('\\r')"), '判定编辑片段含换行（含 \\r）才采信原生 cursor')
  c.ok(s.includes('nativeCursor < 0') && s.includes('c <= next.length'), '原生 cursor 必须非负且不越界，否则退回 diffCursor')
  c.ok(s.includes('⛔ 不得扩大到普通中间输入'), '注释写明不推翻「中间输入 detail.cursor 不可信」的历史结论')
})

m.test('B useCaret.track 经结算函数落 live，普通输入仍以 diffCursor 为准', (c) => {
  const s = read(CARET)
  c.ok(s.includes("import { diffCursor, resolveNewlineEditCursor } from './caret-decision'"), '同时引入 diffCursor 与结算纯函数')
  c.ok(/if \(diffed !== null\) live\.current = resolveNewlineEditCursor\(prev, value, cursor, diffed\)/.test(s),
    'track 用结算函数处理 diffCursor 结果，不无条件把 cursor 写进 live')
  c.ok(/else if \(typeof cursor === 'number' && cursor >= 0\) live\.current = cursor/.test(s),
    '无文本差值时（纯光标移动）才直接用原生 cursor')
  // 防「在 track 末尾追加无条件 live.current = cursor」把中间输入不可信红线推翻
  const body = s.slice(s.indexOf('const track = useCallback('), s.indexOf('const releaseCursor = useCallback('))
  const withoutGuarded = body.replace(/(?:else )?if \(typeof cursor === 'number' && cursor >= 0\) live\.current = cursor/g, '')
  c.ok(!/if \(typeof cursor === 'number'\) live\.current = cursor/.test(body) &&
    !withoutGuarded.includes('live.current = cursor'),
    '⛔ track 除两个 cursor>=0 守卫分支外，不得写裸 live.current = cursor')
})

m.test('C 禁补丁：openSymbols / 面板不得加 +1/-1 光标偏移', (c) => {
  const dock = read(DOCK)
  const startLine = dock.split('\n').find((l) => l.includes('const start = clampDockPos(')) || ''
  c.eq(startLine, '    const start = clampDockPos(caretRef.current.position(cur.length), cur.length)',
    'openSymbols 的 start 必须精确等于 caret.position() 单一取锚点（不得 ±1 补丁）')
  // 防止把「删换行」硬编码成某几个 magic number 偏移
  const magic = /start\s*[-+]\s*1\b|posRef\.current\s*=\s*(?:start|cursor)\s*[-+]\s*1\b|caretRef\.current\.position\([^)]*\)\s*[-+]\s*1\b/
  c.ok(!magic.test(dock), '⛔ use-symbol-dock 不得用 +1/-1 补丁绕过光标簿记')
})

m.test('D M12 纯函数断言覆盖换行编辑与不扩大边界', (c) => {
  const s = read(M12)
  c.ok(s.includes('resolveNewlineEditCursor') && s.includes("resolve('XY\\nZ', 'XYZ', 1, 2)"), '覆盖删换行采信原生 cursor')
  c.ok(s.includes("resolve('XYZ', 'XY\\nZ', 2, 3)"), '覆盖插换行采信原生 cursor')
  c.ok(s.includes('非换行中间插入仍以文本差值为准'), '覆盖非换行输入不采信 detail.cursor 的历史红线')
})

export default m
