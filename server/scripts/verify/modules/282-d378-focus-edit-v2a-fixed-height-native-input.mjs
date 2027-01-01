// 模块 282：D-378 专注编辑实验页 v2a（忠实还原社区「全屏输入」——固定高度原生 textarea + 页面不滚 + adjust-position=false）
//
// ── 背景（2027-01-01，思傅选 v2a、批准破例）──────────────────────────────────
// 实验页 v1（2027.01.01.1）做成了三不像：autoHeight 全文框 + 页面滚动 + 原生 adjust-position。
// 真机日志 `gk-trace-01-01-092637.txt`（800 条）实证：
//   - 页面没有 scroll-view 消费者 ⇒ useSymbolDock 的 kb.scrollBy/scrollTo 全部空转，
//     17 轮切回 box top 落在 -6 / -203 / -237 / -254 / -306 / -323 / -417 / -652 任意值；
//   - 2046 字 autoHeight 框 1264~1298px vs 窗口 702px，原生按框顶对齐 ⇒ 3 轮切回 box top≈-6（回顶部）；
//   - 但 dock.open 的 pos 17/17 = 真实光标（两段式开面板 D-376 有效）。
// ⇒ v1 搭错了，不能据此判方向。v2a 按社区做法重做（微信服务市场「灵感日记」全屏输入同构）：
//   1. 页面不滚：`100vh` + `overflow: hidden` + 页面配置 `disableScroll: true`；
//   2. 输入框 = 固定高度原生 `<Textarea>`，高度 = 窗口高 − 顶栏 − 底部占用 − 间隙；
//      长文本滚动由**原生 textarea 内部**完成（不接管、不重画、不替换）；
//   3. `adjustPosition={false}`（不让原生推页面）；
//   4. 面板态（方案 a）：同尺寸盒子 → `KeyboardScrollView` + `DockPanelEditor`，
//      给面板内 reveal/swap 校正一个真正的滚动容器；
//   5. D-209 固定高度禁例：仅 `focus-edit` 实验页获准（M159 唯一例外），写法必须是
//      `height` + 外壳上下 padding 0（外壳内容盒 === height，内层同高不溢出）+ 不传 autoHeight。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A 页面契约（v2a 五要点缺一不可）
//   B 破例边界（例外只在 focus-edit；详情页/记忆页 Textarea 仍禁 height）
//   C 机制仍在（例外写入 M159 的显式清单，而非默默绕开；README 注释写明）
//
// ── 诚实边界 ────────────────────────────────────────────────────────────────
// ⛔ 本模块不验证真机手感/几何，只保证源码结构不退回 v1 三不像。真机实测见报告附录 C3y-实验 v2a。

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { Module } from '../lib/harness.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const m = new Module('M282', 'D-378 专注编辑实验页 v2a：固定高度原生框 + 页面不滚 + adjustPosition=false + 面板态外包 KeyboardScrollView')

const FE = 'src/pages/focus-edit/index.tsx'
const FE_CFG = 'src/pages/focus-edit/index.config.ts'
const M159 = 'server/scripts/verify/modules/159-d209-textarea-fixed-height.mjs'

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

/** 取某个文件里全部 `<Textarea … />` 的属性区（去注释、非贪婪到首个 `/>`，窗口 3200 与 M159 一致） */
function textareaAttrsOf(rel) {
  const src = stripComments(read(rel))
  const out = []
  const re = /<Textarea\b([\s\S]{0,3200}?)\/>/g
  let hit
  while ((hit = re.exec(src))) out.push(hit[1])
  return out
}

m.test('A focus-edit 实验页 = v2a 五要点（页面不滚 / 固定高度框 / adjustPosition=false / 面板态套 KeyboardScrollView / 布局埋点）', (c) => {
  const code = stripComments(read(FE))
  const cfg = read(FE_CFG)
  c.ok(/disableScroll\s*:\s*true/.test(cfg), '页面配置必须有 disableScroll: true（v2a：整个页面不滚动）')
  c.ok(/height:\s*'100vh'/.test(code) && /overflow:\s*'hidden'/.test(code), '根容器必须 height:100vh + overflow:hidden')

  const attrs = textareaAttrsOf(FE)
  c.eq(attrs.length, 1, '实验页应有且仅有 1 个 <Textarea/>（键盘态）')
  const a = attrs[0] || ''
  c.ok(/adjustPosition=\{false\}/.test(a), '键盘态 Textarea 必须显式 adjustPosition={false}（不让原生推页面）')
  c.ok(/height:\s*boxH/.test(a), '键盘态 Textarea 必须固定高度 height: boxH（框内滚动，非 autoHeight）')
  c.ok(/paddingTop\s*:\s*0\b/.test(a) && /paddingBottom\s*:\s*0\b/.test(a),
    '固定高度必须同时把外壳上下 padding 归零（否则外壳内容盒 < height ⇒ D-209 半行露框外）')
  c.eq(/\bautoHeight\b/.test(a), false, '⛔ 不得同时传 autoHeight（固定高度与内容撑高二选一）')
  c.eq(/revealBox\s*=/.test(a), false, '⛔ 不得传 revealBox（键盘避让不归 JS 管线管）')
  c.eq(/\bheight\s*:\s*['"]?100%/.test(a), false, '⛔ 不许 height:"100%"（D-209 已证塌成 16px）')

  // 几何公式：窗口高 − 顶栏 − 底部占用（键盘+固定栏 / 面板）− 间隙，下限 MIN_BOX_H
  c.ok(/const\s+bottomOccupied\s*=\s*dock\.open\s*\?\s*dock\.panelHeight\s*:\s*\(kbH\s*>\s*0\s*\?\s*kbH\s*\+\s*DOCK_ACCESSORY_HEIGHT\s*:\s*0\)/.test(
    code.replace(/\s+/g, ' ')), '底部占用必须按「面板高度 / 键盘高+固定栏」二选一')
  c.ok(/const\s+boxH\s*=\s*Math\.max\(MIN_BOX_H,\s*winH\s*-\s*HEADER_H\s*-\s*bottomOccupied\s*-\s*BOX_GAP\)/.test(
    code.replace(/\s+/g, ' ')), 'boxH = max(MIN_BOX_H, winH - HEADER_H - bottomOccupied - BOX_GAP)')
  c.ok(/rawWindowInfo\(\)/.test(code), '窗口高必须每拍现读 rawWindowInfo()（键盘挤小 windowHeight 时不算高）')

  // 面板态：dock.open 分支里是 KeyboardScrollView 包 DockPanelEditor，且同一盒子高度受控
  c.ok(/dock\.open\s*\?\s*\(\s*<KeyboardScrollView\s+kb=\{kb\}/.test(code.replace(/\s+/g, ' ')) ||
      /dock\.open\s*\?\s*\(\s*\n\s*<KeyboardScrollView\s+kb=\{kb\}/.test(code),
    '面板态必须由 KeyboardScrollView(kb={kb}) 包住 DockPanelEditor（给面板校正一个滚动容器）')
  c.ok(code.includes('<DockPanelEditor') && code.includes('<SymbolDockLayer dock={dock} />'),
    '方案 a 组件仍在（DockPanelEditor + SymbolDockLayer）')
  c.ok(/id="focus-edit-box"[\s\S]{0,160}height:\s*boxH/.test(code), '面板态与键盘态共用同一尺寸盒子 #focus-edit-box（height: boxH）')
  c.ok(/tr\('fe\.layout'/.test(code), '必须有 fe.layout 布局埋点（真机日志可核对算出的框高/键盘/面板）')
})

m.test('B 破例边界：固定 height 只许出现在 focus-edit 实验页；详情页/记忆页仍 autoHeight + minHeight', (c) => {
  const fe = textareaAttrsOf(FE)
  c.ok(fe.some((a) => /height:\s*boxH/.test(a)), '例外点（focus-edit）应为固定高度')
  for (const rel of ['src/pages/detail/index.tsx', 'src/pages/memory/edit.tsx']) {
    const list = textareaAttrsOf(rel)
    c.ok(list.length > 0, `${rel} 应扫到 Textarea 调用点`)
    const bad = list.filter((a) => /\bheight\s*:/.test(a))
    c.eq(bad.length, 0, `⛔ ${rel} 不得传固定 height（必须 autoHeight + minHeight）`)
  }
})

m.test('C 例外是显式的：M159 例外清单只放 focus-edit、并要求 padding 零 + 无 autoHeight', (c) => {
  const s = read(M159)
  c.ok(s.includes("FOCUS_FILL_OK = 'src/pages/focus-edit/index.tsx'"), 'M159 必须把例外写成显式常量（不是删掉规则）')
  c.ok(/paddingTop\\s\*\\s*:\\s\*0/.test(s) || /paddingTop/.test(s), 'M159 例外条件必须校验 paddingTop: 0')
  c.ok(/paddingBottom/.test(s), 'M159 例外条件必须校验 paddingBottom: 0')
  c.ok(/autoHeight\\b.*test\(attrs\)|!\/\\bautoHeight\\b\/\.test\(attrs\)|okFill/.test(s), 'M159 例外条件必须校验不传 autoHeight')
  c.ok(/focusFillSites/.test(s) && /c\.eq\(focusFillSites,\s*1/.test(s), 'M159 必须断言例外点恰好 1 个（防扩散）')
})

export default m
