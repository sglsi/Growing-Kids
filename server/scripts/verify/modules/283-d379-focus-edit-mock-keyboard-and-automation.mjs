// 模块 283：D-379 专注编辑实验页「模拟键盘 + 自动化通道」源码锁
//
// ── 背景（2027-01-01，思傅批准「你来编写键盘直接进行测试」）──────────────────
// 模拟器没有安卓软键盘，v2a 实验页此前只能靠真机回执验证。D-379 在实验页内加：
//   1. 模拟键盘条（MOCK_KB_H = 261 = ALT-AL10 真机实测键盘高），走 kb.reportKeyboardHeight()
//      同一管线（不是另立几何），v2a 的 boxH / 面板高 / 工具栏几何整链路可驱动；
//   2. `globalThis.__feMock` 自动化通道（runTest/status/results/trace），仅供
//      scripts/auto-focus-edit-test.mjs（miniprogram-automator，思傅批准安装 devDependency）调用，
//      页面卸载即 delete；并补挂 __gkTrace（直达实验页时详情页诊断组件未加载）；
//   3. 键盘态固定工具栏（Ω 数学符号 / 完成）——v2a 原缺，补上。
//
// ── 红线 ───────────────────────────────────────────────────────────────────
//   - __feMock / MOCK_KB_H 只许出现在 src/pages/focus-edit/index.tsx（⛔ 详情页/记忆页）；
//   - 页面卸载必须 delete __feMock；模拟键盘条只在 mockOn && !dock.open 渲染；
//   - 自动化脚本只连实验页，不碰详情页/记忆页；不落库、不回填。
//
// ── 诚实边界 ───────────────────────────────────────────────────────────────
// 模拟器无法复现原生键盘（adjust-position / 原生框内滚动 / 真实点框甩顶 kb.scroll top:0）；
// 本模块与自测脚本验证的是 v2a 页面自身几何与 useSymbolDock 状态链，真机行为仍按 C3y-实验 回执。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { Module } from '../lib/harness.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const m = new Module('M283', 'D-379 实验页模拟键盘 + 自动化通道源码锁（只许在 focus-edit，卸载清理）')

const FE = 'src/pages/focus-edit/index.tsx'
const AUTO = 'scripts/auto-focus-edit-test.mjs'
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

m.test('A 模拟键盘块：高度/管线/自动化入口/清理齐全', (c) => {
  const s = read(FE)
  c.ok(s.includes('const MOCK_KB_H = 261'), '模拟键盘高度常量 261（ALT-AL10 真机实测）')
  c.ok(s.includes('kb.reportKeyboardHeight(MOCK_KB_H)'), '模拟键盘走 kb.reportKeyboardHeight() 同一管线')
  c.ok(s.includes('__feMock'), '暴露 globalThis.__feMock 自动化通道')
  c.ok(/delete g\.__feMock/.test(s), '卸载/重挂 effect 清理 __feMock（防泄漏到其它页面）')
  c.ok(/runTest/.test(s) && /status: \(\) =>/.test(s) && /results: \(\) =>/.test(s) && /trace: \(\) =>/.test(s),
    '__feMock 具备 runTest/status/results/trace 四个自动化必需入口')
  c.ok(s.includes("import { trace, traceCopyText } from '@/lib/input-trace'"), '实验页自挂 __gkTrace 的来源是 input-trace（同 dev-trace-panel 一款）')
})

m.test('B 自测脚本覆盖 D-376 两段式开面板两个分支 + 切回/几何复原', (c) => {
  const s = read(FE)
  c.ok(/S2 光标未知开面板/.test(s) && /兜底文末/.test(s), '覆盖「未知位→文末兜底」分支（依赖页面挂载初态 live=-1）')
  c.ok(/S3 点行20开面板→锚定点击处/.test(s), '覆盖「已知位→锚定点击处」分支')
  c.ok(/S5 切回键盘光标保留/.test(s) && /S6 收键盘几何复原/.test(s), '覆盖切回光标保留与收键盘几何复原')
  c.ok(/mockTapLine/.test(s) && /caret\.track\(pos\)/.test(s), '模拟点框 = caret.track 已知位 + onDockTap 触点归因')
})

m.test('C 边界：__feMock / MOCK_KB_H 不得扩散到其它页面', (c) => {
  const offenders = []
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name)
      if (fs.statSync(p).isDirectory()) walk(p)
      else if (/\.(ts|tsx)$/.test(name)) {
        const rel = path.relative(ROOT, p).replace(/\\/g, '/')
        if (rel === FE) continue
        const s = fs.readFileSync(p, 'utf8')
        if (s.includes('__feMock') || s.includes('MOCK_KB_H')) offenders.push(rel)
      }
    }
  }
  walk(path.join(ROOT, 'src/pages'))
  c.eq(offenders.length, 0, `⛔ __feMock / MOCK_KB_H 只许在 focus-edit（违例：${offenders.join(',') || '无'}）`)
})

m.test('D 键盘态固定工具栏（v2a 原缺，D-379 补上）', (c) => {
  const s = read(FE)
  c.ok(s.includes('{(mockOn || kbH > 0) && !dock.open && (') && !/false && \(mockOn \|\|/.test(s), '工具栏只在键盘态（模拟或真实）且非面板态渲染（防止条件被短路成恒不渲染）')
  c.ok(/Ω 数学符号/.test(s) && /dock\.finishKeyboard\(\)/.test(s), '工具栏有 Ω 数学符号（开面板）与 完成（finishKeyboard）')
  c.ok(/mockOn && !dock\.open/.test(s), '模拟键盘条只在 mockOn 且非面板态渲染（面板态由 SymbolDockLayer 顶替）')
})

m.test('E 自动化脚本存在且只连实验页', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, AUTO)), 'scripts/auto-focus-edit-test.mjs 存在')
  const s = read(AUTO)
  c.ok(s.includes('/pages/focus-edit/index') && s.includes('__feMock'), '直达 focus-edit 并经 __feMock 驱动')
  c.ok(!s.includes('/pages/detail') && !s.includes('/pages/memory'), '不碰详情页/记忆页')
})

export default m
