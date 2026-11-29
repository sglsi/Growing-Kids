// 模块 130：图片编辑器布局精修（P-069 / D-177）
//
// 思傅 2026-11-28 三问「上 2 下 4 好看吗 / 浅底和白底协调吗 / 以什么为标准」后的整改。
// 本模块锁住静态契约，真机观感仍由思傅验收：
//   ① 顶栏左右对称，浅底圆上的未激活图标一律墨色（白图标压浅底 ≈1.2:1 不可读）；
//   ② AI 与几何操作并为一组、3 列对齐，不再「2 个分散 + 4 个居中」两行相反；
//   ③ 底栏走纸底令牌，编辑器内硬编码令牌值改成 Tailwind 类名，门禁有 V7 兜底。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M130', '图片编辑器布局精修：对称、对比度与令牌（P-069）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const EDITOR = 'src/components/image-editor.tsx'
const CHECK = 'scripts/ui-check.mjs'

m.test('A1 顶栏对称 + 未激活图标不再白压浅底', (c) => {
  const s = read(EDITOR)
  const ui = s.slice(s.indexOf('  return ('))
  // D-184：右上角改为「回退 + 重置」两个并排入口（回退可多步、重置回原图），
  // 重置图标改用 RotateCcw（语义更贴切）。断言只锁「图文并现、不得退化成纯图标」。
  c.ok(/<RotateCcw size=\{18\} color=\{INK\} \/>\s*[\s\S]{0,120}>重置<\/Text>/.test(ui), '右上角重置必须图文并现，不得退化成纯图标')
  c.ok(/<Undo2 size=\{18\} color=\{INK\} \/>\s*[\s\S]{0,120}>回退<\/Text>/.test(ui), '回退同样图文并现')
  c.ok(!/w-8 flex items-center justify-end/.test(ui), '旧的无文字纯图标重置不得回退')
  c.ok(!/BRAND_FOREGROUND\s*:\s*'#ffffff'/.test(ui), 'bg-muted 浅底圆上的未激活图标不得是白色（对比度约 1.2:1）')
  c.ok(/color=\{framing \? BRAND_FOREGROUND : INK\}/.test(ui), '裁剪按钮未激活态走墨色')
  c.ok(/color=\{cornerMode === 'quad' \? BRAND_FOREGROUND : INK\}/.test(ui), '四角拉框未激活态走墨色')
  c.ok(/color=\{eraseMode \? BRAND_FOREGROUND : INK\}/.test(ui), '框选补擦未激活态走墨色')
  c.ok(/color=\{compareMode \? BRAND_FOREGROUND : INK\}/.test(ui), '对比按钮未激活态走墨色')
  c.ok(/text-white text-sm text-opacity-80">图片加载失败/.test(ui), '墨底舞台上的失败提示仍用白字，不能一起改掉')
})

m.test('A2 6 个操作并为一组 3 列网格，不再两行相反对齐', (c) => {
  const s = read(EDITOR)
  const ui = s.slice(s.indexOf('  return ('))
  c.ok(/<View className="flex flex-row flex-wrap mb-2">/.test(ui), 'AI 与几何操作必须在同一个容器里')
  c.ok(!/justify-around mb-4/.test(ui), '旧 AI 行「两端分散」不得回退')
  c.ok(!/gap-8 mb-5/.test(ui), '旧功能行「居中抱团」不得回退')
  const cells = (ui.match(/className="w-1\/3 flex flex-col items-center mb-3"/g) || []).length
  c.ok(cells >= 6, `3 列网格单元至少 6 个（实际 ${cells}），左转/右转也要进组`)
  c.ok(/<RotateCcw size=\{20\} color=\{INK\} \/>/.test(ui), '左转必须和其余按钮同款圆底+墨色图标')
  c.ok(/<RotateCw size=\{20\} color=\{INK\} \/>/.test(ui), '右转同款')
  c.ok(/<Database size=\{20\} color=\{INK\} \/>/.test(ui), '保存图片同样进组，不裸图标')
  c.ok(/w-10 h-10 rounded-full/.test(ui), '次级按钮 40px，符合 SRS-02 §9.3')
  c.ok(/D-177：AI 与几何操作并为一组/.test(ui), '改动须有决策锚点')
})

m.test('A3 底栏纸底 + 令牌类名 + V7 门禁兜底', (c) => {
  const s = read(EDITOR)
  const ui = s.slice(s.indexOf('  return ('))
  const at = ui.lastIndexOf('主按钮独立钉在最底部')
  const bar = ui.slice(at, at + 420)
  c.ok(/border-t border-border bg-background/.test(bar), '钉底主按钮栏走 bg-background 纸底')
  c.ok(!/backgroundColor: '#FFFFFF'/.test(bar), '底栏不得再硬编码纯白')
  c.ok(!/borderColor: active \? BRAND : '#E4DED1'/.test(ui), '效果缩略图描边改走 border-brand / border-border 类名')
  c.ok(/active \? 'border-2 border-brand' : 'border border-border'/.test(ui), '缩略图选中态用令牌类名')
  c.ok(/rounded-t-2xl p-4 bg-card/.test(ui), '高清抽屉背景走 bg-card 类名')
  const check = read(CHECK)
  c.ok(/V7 编辑器浅底白图标/.test(check), 'UI 门禁须有 V7 规则防止白图标回归')
  c.ok(/BRAND_FOREGROUND\\s\*:\\s\*'#ffffff'/.test(check), 'V7 规则须真的匹配未激活白图标写法')
})
export default m
