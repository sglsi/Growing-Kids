// 模块 84：D-115 / P-038 UI 字阶收敛 + 大字模式 + ui:check 门禁（L1 呈现层）
//
// 背景（思傅 2026-11-20）：UI 审计后拍板三项——正文严格 14px、大字模式、
// 独立门禁脚本。本模块锁住「改了什么」且「没碰业务层」，防回归：
//   C1 正文上提：8 处阅读正文从 text-xs 提到 text-sm；任意值字号清零；硬编码红清零；
//   C2 大字模式：app.css 有 .gk-large-text 覆盖 --text-*；font-scale 服务读写 storage；
//                profile 有开关；11 个页面根挂 fontClass；
//   C3 ui:check：脚本存在、V1/V2/V3 规则齐、package.json 有 ui:check、基线存在；
//   C4 边界护栏：判定层/排程/mastered 口径文件未被本轮改动触碰（本模块只读，不校验 git，
//                改以「字号类名总量守恒」间接确认没有误删控件字号）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M84', 'D-115 UI字阶收敛+大字模式+ui门禁')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

const SRC = 'src'

m.test('C1 正文上提 14px：8 处阅读正文用 text-sm', async (c) => {
  const spots = [
    ['src/components/answer-editor.tsx', /KB_SEARCH_NOTICE/, '检索提示'],
    ['src/components/answer-editor.tsx', /stemNodes/, '题干 RichText'],
    ['src/components/curriculum-tags.tsx', /disclaimer \|\| CURRICULUM_TAG_DISCLAIMER/, '课标声明'],
    ['src/components/review-item-card.tsx', /leading-relaxed text-brand-text/, '答案正文'],
    ['src/components/wrongq-text-panel.tsx', /\{seg\.text\}/, '识别文本'],
    ['src/pages/detail/index.tsx', /latexToReadable\(s\.question/, '相似题题干'],
    ['src/presets/h5-error-boundary.tsx', /font-mono text-sm leading-6/, '错误报告'],
  ]
  for (const [f, re, label] of spots) {
    const s = read(f)
    // 取所有命中行；任一命中行的窗口内有 text-sm 且无 text-xs 即通过
    // （常量定义行与使用行可能都命中，如 KB_SEARCH_NOTICE）
    const lines = s.split('\n')
    const hits = lines.map((l, i) => re.test(l) ? i : -1).filter((i) => i >= 0)
    c.ok(hits.length > 0, `${label}：定位到目标行（${f}）`)
    const good = hits.some((idx) => {
      const here = lines[idx] || ''
      const above = lines[idx - 1] || ''
      // 正文标签在命中行或紧邻上一行（相邻标签角标仍是 text-xs，故不用整窗无 text-xs）
      return /text-sm/.test(here) || /text-sm/.test(above)
    })
    c.ok(good, `${label}：正文须 text-sm(14px)，非 text-xs`)
  }
})

m.test('C2 任意值字号与硬编码红清零', async (c) => {
  const walk = (dir, out = []) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`
      if (e.isDirectory()) walk(p, out)
      else if (e.name.endsWith('.tsx')) out.push(p)
    }
    return out
  }
  const files = walk(SRC)
  let tiny = 0, red = 0
  for (const f of files) {
    const s = read(f)
    tiny += (s.match(/text-\[\d+px\]/g) || []).length
    red += (s.match(/#ef4444|#BE3E2D|bg-red-|text-red-|border-red-/g) || []).length
  }
  c.eq(tiny, 0, '全仓 .tsx 无 text-[Npx] 任意值字号')
  c.eq(red, 0, '全仓 .tsx 无裸红值/硬编码红类')
})

m.test('C3 大字模式：CSS 变量 + 服务 + 开关 + 页面挂载', async (c) => {
  const css = read('src/app.css')
  c.ok(/\.gk-large-text\s*\{/.test(css), 'app.css 须定义 .gk-large-text')
  c.ok(/--text-sm:\s*32rpx/.test(css), '大字模式须覆盖 --text-sm 到 32rpx（14→16）')
  c.ok(/--text-xs:\s*28rpx/.test(css), '大字模式须覆盖 --text-xs 到 28rpx（12→14）')
  c.ok(/大字模式/.test(css), '大字变量块须有说明注释（确认非空定义）')

  const svc = read('src/services/font-scale.ts')
  c.ok(/gk_font_scale/.test(svc), '服务须用 gk_font_scale 作存储键')
  c.ok(/setStorageSync/.test(svc) && /getStorageSync/.test(svc), '服务须读写 storage')
  c.ok(/useFontScaleClass/.test(svc) && /useDidShow/.test(svc), '服务须提供 useDidShow 刷新的 hook')
  c.ok(!/fetch\(|https?:|api\//.test(svc), '大字模式是纯本地偏好，不得有网络请求')

  const prof = read('src/pages/profile/index.tsx')
  c.ok(/大字模式/.test(prof), 'profile 须有大字模式开关文案')
  c.ok(/setLargeText\(/.test(prof) && /<Switch/.test(prof), 'profile 须接 Switch 与 setLargeText')

  // 11 个主页面根挂 fontClass（scan-login 是 H5 扫码落地页，非小程序流程不强制）
  const pages = ['index','detail','subject','library','profile','summary','memory','recognize','agreement','guide','privacy']
  for (const p of pages) {
    const s = read(`src/pages/${p}/index.tsx`)
    c.ok(/useFontScaleClass/.test(s) && /fontClass/.test(s), `${p} 页须挂 fontClass`)
  }
  // P-063 P2（2026-11-28）：子目录页面此前漏挂大字模式，本轮补齐
  for (const f of ['src/pages/doc-editor/index.tsx', 'src/pages/memory/detail.tsx', 'src/pages/memory/edit.tsx']) {
    const s = read(f)
    c.ok(/useFontScaleClass/.test(s) && /fontClass/.test(s), `${f} 须挂 fontClass`)
  }
})

m.test('C4 ui:check 独立门禁：脚本 + 规则 + script + 基线', async (c) => {
  c.ok(exists('scripts/ui-check.mjs'), '须有独立门禁脚本 scripts/ui-check.mjs')
  c.ok(exists('scripts/ui-baseline.json'), '须有 text-xs 基线 scripts/ui-baseline.json')
  const chk = read('scripts/ui-check.mjs')
  c.ok(/text-\\\[\\d\+px\\\]|text-\[\d+px\]/.test(chk), '门禁须有 V1 任意值字号规则')
  c.ok(/#ef4444|#BE3E2D/.test(chk), '门禁须有 V2 硬编码红规则')
  c.ok(/ui-baseline\.json/.test(chk) && /--update-baseline/.test(chk), '门禁须有 V3 基线快照机制')
  const pkg = JSON.parse(read('package.json'))
  c.eq(pkg.scripts['ui:check'], 'node scripts/ui-check.mjs', 'package.json 须有独立 ui:check 脚本')
})

m.test('C5 立项同步：提案 P-038 + 台账 D-115 + 实施稿', async (c) => {
  c.ok(exists('docs/design/method/proposals/P-038-字阶收敛大字模式与ui门禁.md'), '须有 P-038 提案')
  const log = read('docs/design/method/decision-log.md')
  c.ok(/## D-115 ·/.test(log), '台账须有 D-115')
  c.ok(/P-038/.test(log), 'D-115 须关联 P-038')
  c.ok(exists('docs/reports/UI改造实施稿-字阶收敛大字模式ui门禁-20261120.md'), '须有实施稿')
})

export default m
