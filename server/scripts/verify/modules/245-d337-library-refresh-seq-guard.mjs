// 模块 245：D-337 资料库 load 请求序号守卫（导入后偶发不刷新）
//
// ── 触发（思傅 2026-12-26）────────────────────────────────────────────────────
//   「iOS系统下资料库导入文件后不能正常刷新最新的列表」；
//   AskUserQuestion 确认：偶发「有『已归档』提示但列表不自动更新」，两次复测正常。
//
// ── 根因 ───────────────────────────────────────────────────────────────────────
//   资料库 load() 原无请求序号守卫。iOS 上 chooseMessageFile 返回触发 useDidShow 的
//   `probe→getSettings→load` 链，与 doUpload 成功后的 `load({silent:true})` 并发；
//   更早发出、但晚于上传落库返回的旧 fetchLibrary 覆盖新列表并写回旧 SWR 缓存 ⇒
//   「提示已归档，但列表不刷新，重进才出现」。
//
// ── 口径（D-337）───────────────────────────────────────────────────────────────
//   load() 开头 `const seq = ++loadSeqRef.current`；fetchLibrary 成功/失败回写前
//   一律 `if (seq !== loadSeqRef.current) return`；finally 仅最新序号撤 loading。
//   与首页/复习本 useInboxList 的 seq 守卫同口径。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M245', 'D-337 资料库 load 请求序号守卫（导入后不刷新竞态）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const LIB = 'src/pages/library/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const LOG = '.workbuddy/memory/2026-12-26.md'

m.test('A1 资料库 load 序号守卫：递增 + 过期响应不写列表/缓存 + 仅最新撤 loading', (c) => {
  const s = read(LIB)
  c.ok(/const loadSeqRef = useRef\(0\)/.test(s), '须有 loadSeqRef')
  c.ok(/const seq = \+\+loadSeqRef\.current/.test(s), '每次 load 须递增序号')
  const guardCount = (s.match(/if \(seq !== loadSeqRef\.current\) return/g) || []).length
  c.ok(guardCount >= 2, `成功与失败分支均须丢弃过期响应（实测 ${guardCount} 处）`)
  c.ok(/if \(seq === loadSeqRef\.current\) \{\s*setLoading\(false\)\s*setLoadingMore\(false\)/.test(s),
    'finally 仅最新序号撤骨架屏')
  c.ok(/D-337/.test(s), '须注释说明 D-337 口径')
})

m.test('C1 台账 D-337 + 当日日志', (c) => {
  c.ok(/## D-337/.test(read(DECISION)), 'decision-log 须有 D-337 条目')
  c.ok(/D-337/.test(read(LOG)), '当日日志 2026-12-26.md 须记录 D-337')
})

export default m
