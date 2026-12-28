// 模块 123：P-063 P2 视觉精修契约（字阶收敛 / 留白与卡片层级 / 动效克制 / 字号放大适配）
//
// 背景（思傅 2026-11-28 确认 ⑤A「沿用令牌、仅补秩序感与留白」后实施 P2）：
//   P2 只做 L0 样式与令牌，不新增交互、不改已锁契约（D-155/D-160/D-164/D-165/D-166）。
//   本模块把四件事锁死，防后续迭代悄悄退回：
//     ① 字号放大适配：app.config 里每个小程序页都必须挂 fontClass（此前 doc-editor /
//        memory/detail / memory/edit 三页漏挂，开大字模式对它们完全无效）；
//        大字模式下标题三档必须有行高覆盖，否则字号放大后多行标题挤在一起。
//     ② 字阶收敛：内联 fontSize <12px 属既有徽标例外，只准减少——由 ui-check V4 预算锁。
//     ③ 卡片层级：圆角走四档令牌（卡片 2xl > 控件块 xl > 芯片 lg > 徽标 full），
//        业务层不得出现 rounded-[…] 任意值（ui-check V5）。
//     ④ 动效克制：业务层禁 duration-300+ / transition-all / animate-bounce|ping（ui-check V6）；
//        骨架 pulse 与光标 blink 是状态反馈，保留。
//
// 🔴 本模块只读静态契约 + 真跑 ui:check，不改任何产品代码。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M123', 'P-063 P2 视觉精修：大字覆盖 / 行高 / 字阶下限 / 卡片圆角 / 动效克制')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

/** app.config 里注册的小程序页面 → 源码路径 */
function registeredPages() {
  const cfg = read('src/app.config.ts')
  const head = cfg.slice(0, cfg.indexOf('tabBar'))
  const out = []
  for (const mm of head.matchAll(/'pages\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)'/g)) {
    const p = `src/pages/${mm[1]}.tsx`
    if (exists(p) && !out.includes(p)) out.push(p)
  }
  return out
}

// H5 扫码登录落地页：不在小程序内运行，大字模式（小程序本地偏好）不适用
const H5_ONLY = new Set(['src/pages/scan-login/index.tsx'])

m.test('A1 字号放大适配：全部小程序页都挂 fontClass（自动枚举，防再漏）', async (c) => {
  const pages = registeredPages()
  c.ok(pages.length >= 14, `须枚举到 ≥14 个页面（实际 ${pages.length}）`)
  const missing = []
  for (const f of pages) {
    if (H5_ONLY.has(f)) continue
    const s = read(f)
    if (!/useFontScaleClass/.test(s) || !/fontClass/.test(s)) missing.push(f)
  }
  c.eq(missing.length, 0, `以下页面未挂大字模式：${missing.join(', ') || '无'}`)
  // 三页漏挂是 P2 的起因，单独点名防回退
  for (const f of ['src/pages/doc-editor/index.tsx', 'src/pages/memory/detail.tsx', 'src/pages/memory/edit.tsx']) {
    const s = read(f)
    c.ok(/useFontScaleClass/.test(s) && /fontClass/.test(s), `${f} 须挂 fontClass（P2 补齐项）`)
  }
})

m.test('A2 大字模式：标题三档也补行高，放大后不挤行', async (c) => {
  const css = read('src/app.css')
  const block = css.slice(css.indexOf('.gk-large-text'))
  c.ok(/--text-lg--line-height:\s*[\d.]+/.test(block), '大字模式须覆盖 --text-lg--line-height')
  c.ok(/--text-xl--line-height:\s*[\d.]+/.test(block), '大字模式须覆盖 --text-xl--line-height')
  c.ok(/--text-2xl--line-height:\s*[\d.]+/.test(block), '大字模式须覆盖 --text-2xl--line-height')
  c.ok(/--text-sm--line-height:\s*[\d.]+/.test(block), '正文行高覆盖须仍在（原契约不回退）')
})

m.test('A3 卡片层级令牌化：Card 默认对齐列表卡片档，业务层无任意值圆角', async (c) => {
  const card = read('src/components/ui/card.tsx')
  c.ok(/rounded-2xl border bg-card/.test(card), 'Card 默认圆角须对齐卡片档 rounded-2xl')
  c.ok(/卡片 rounded-2xl/.test(card) || /圆角三级/.test(card), 'Card 须注释圆角四档映射，便于后续沿用')

  // 资料库：芯片与降级提示块间距回到 8pt 栅格（4/8/12/16/24）
  const lib = read('src/pages/library/index.tsx')
  c.ok(!/'6px 10px'/.test(lib), '文件夹芯片间距不得再用 6px 10px（非 8pt 栅格）')
  c.ok(!/'10px 12px'/.test(lib), '降级提示块间距不得再用 10px 12px（非 8pt 栅格）')
})

m.test('A4 ui:check 新增三条视觉护栏，且当前真跑零违规', async (c) => {
  const chk = read('scripts/ui-check.mjs')
  c.ok(/V4 内联字号下限/.test(chk), '门禁须有 V4 内联字号下限规则')
  c.ok(/V5 任意值圆角/.test(chk), '门禁须有 V5 任意值圆角规则')
  c.ok(/V6 长动效|V6 长动效\/全属性过渡/.test(chk), '门禁须有 V6 动效克制规则')
  c.ok(/--update-budget/.test(chk), 'V4 须有预算刷新开关（只准减少的落地方式）')
  c.ok(exists('scripts/ui-budget.json'), '须有内联字号预算 scripts/ui-budget.json')

  let code = 0
  let out = ''
  try {
    out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'ui-check.mjs')], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e) {
    code = e.status || 1
    out = `${e.stdout || ''}${e.stderr || ''}`
  }
  c.eq(code, 0, `ui:check 须退出 0（实际 ${code}）：${out.split('\n').filter((l) => l.includes('✗')).join(' | ')}`)
  c.ok(/违规 0 项/.test(out), 'ui:check 须报「违规 0 项」')
})

m.test('A5 不动已锁契约：编辑器/切图/删除语义未被本轮触碰', async (c) => {
  const detail = read('src/pages/detail/index.tsx')
  c.ok(/SymbolDockLayer/.test(detail) && /qSymbolDock/.test(detail), '题干编辑器符号能力须仍在（D-164 不回退；D-351 升级为底部交替停靠 SymbolDockLayer）')
  c.ok(/questionRichHtml\('', /.test(detail), '配图区只渲染图、不重复 OCR 文字（D-164）')
  // D-155 的边界是「程序不得自动往题干写 [图N]」，不是「永远不许出现」：
  // 用户点「插入图」由 attachInlineFigure 显式加锚点（D-075），那是用户主动行为，必须保留。
  c.ok(/attachInlineFigure/.test(detail), '用户主动插入切图的 [图N] 入口须仍在（D-075）')
  const qif = read('src/lib/question-inline-figure.ts')
  c.ok(!/updateQuestion|fetch\(|writeFile/.test(qif), '展示层函数不得回写题库/发请求（D-155 只存图不改文字）')
  c.ok(/绝不回写题干/.test(qif), '展示层追加无锚点切图处须保留「不回写题干」说明')
  const sel = read('src/lib/use-selection.ts')
  c.ok(/删除后无法恢复/.test(sel), '删除不可逆文案唯一出口须仍在（D-168）')
})

export default m
