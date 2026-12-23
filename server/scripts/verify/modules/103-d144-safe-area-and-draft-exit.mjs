// 模块 103：D-144 安全区（贴边按钮）与草稿恢复口径
//
// 思傅 2026-11-23 报障两件事：
//   ① iOS 识别文字弹窗的「全选」压在屏幕最左下角，被苹果圆角切掉半个字；
//      右下角「已选题目」同样贴边 —— 要求功能按钮/提示不要贴屏幕边缘。
//   ② 主动点左上角退出、或点提示里的「确定」之后，再次进入仍显示上次的处理内容 ——
//      要求只有非正常退出（崩溃/被杀/编辑中被误滑）才恢复。
//
// 本模块把这两条做成**静态门禁**：
//   - 贴底/贴边元素必须经过 lib/safe-area（安卓恒 0，不许出现平台分支）；
//   - 识别文字操作条必须有左右留白、可换行、可点区 ≥28px；
//   - 草稿清理必须挂在页面卸载上，且「误滑」有明确判定阈值。
// 不宣称任何识别效果指标。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M103', 'D-144 安全区贴边 / 草稿恢复口径')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))
const count = (s, needle) => s.split(needle).length - 1

m.test('C1 安全区工具：单一代码路径，无信息时归零（安卓不受影响）', (c) => {
  c.ok(exists('src/lib/safe-area.ts'), '须有统一安全区工具 src/lib/safe-area.ts')
  const lib = read('src/lib/safe-area.ts')
  c.ok(lib.includes('windowHeight') && lib.includes('safeArea'), '底部留白须由 windowHeight - safeArea.bottom 算出')
  c.ok(/h - \(typeof sa\.bottom === 'number' \? sa\.bottom : h\)/.test(lib),
    '🔴 不许把 safeArea.bottom 直接当 inset（那是"到屏幕上边的距离"）')
  c.ok(lib.includes('const MAX_INSET = 60') && lib.includes('const clamp'),
    '异常机型/基础库可能给出离谱数值，必须有上限兜底')
  c.ok(lib.includes('cache = ZERO'), '无 safeArea（安卓多数机型）必须归零 ⇒ 布局与改动前逐像素一致')
  c.ok(!/platform === 'ios'|getEnv\(/.test(lib), '⛔ 安全区不许分平台，两端走同一条路径')
})

m.test('C2 贴底元素台账：每处都接安全区，旧写法不得残留', (c) => {
  const detail = read('src/pages/detail/index.tsx')
  const detailSheet = detail.slice(detail.indexOf('const renderOcrSheet'), detail.indexOf('// ---------- P-034'))
  // D-314：详情页 OCR 面板迁到共享 BottomSheet 壳，底部安全区由壳（16 + safe.bottom）统一负责；
  // 原内联 paddingBottom 公式随之移除（语义不降级：全选/已选操作条不再落进 Home Indicator 区）。
  c.ok(/<BottomSheet[\s\S]{0,200}zIndex=\{200\}/.test(detailSheet)
    && detailSheet.includes('overlayColor="rgba(0,0,0,0.4)"'),
    '🔴 详情页「识别文字（本题）」弹层须走共享 BottomSheet（zIndex 200 压过底部悬浮条，纯黑遮罩保留）')
  c.ok(detailSheet.includes("height: '68vh'"), '面板高度口径不变（68vh）')
  c.ok(!detailSheet.includes('paddingBottom: getSafeAreaInsets().bottom'),
    '页面不再自己写安全区公式（D-314 收口到 BottomSheet 壳）')
  c.ok(count(detail, '`${bottomBarPadding()}px`') === 2, '详情页两条贴底按钮（image 分支 + 题目分支）都要接安全区')

  const recog = read('src/pages/recognize/index.tsx')
  c.ok(count(recog, '`${bottomBarPadding()}px`') === 2, '识别页两条贴底操作条（识别结果 / 粘贴栏）都要接安全区')

  const editor = read('src/components/image-editor.tsx')
  c.ok(editor.includes('paddingBottom: bottomBarPadding()'), '编辑器主按钮钉在最底部，必须留安全区')
  c.ok(editor.includes('88 + getSafeAreaInsets().bottom'), '操作区预留高度要跟着主按钮一起变，否则内容被挡住')

  c.ok(read('src/components/answer-sheet.tsx').includes('16 + getSafeAreaInsets().bottom'),
    '答案面板贴屏幕底边，最后一个输入框不能压进 Home Indicator 区')

  // D-308：首页/复习本的「分类/更多」抽屉改走共享 ActionSheet / SubjectPickerSheet，
  // 底部安全区统一由 BottomSheet 壳负责（不再要求页面内联写死公式；但不得退回手写壳）
  for (const [f, label] of [
    ['src/pages/index/index.tsx', '首页分类/更多抽屉'],
    ['src/pages/subject/index.tsx', '复习本更多/学科抽屉'],
  ]) {
    const s = read(f)
    c.ok(/from '@\/components\/action-sheet'/.test(s), `${label}：更多操作须走共享 ActionSheet`)
    c.ok(/from '@\/components\/subject-picker-sheet'/.test(s), `${label}：选择分类须走共享 SubjectPickerSheet`)
    c.ok(!s.includes('bg-background rounded-t-2xl p-4'), `${label}：⛔ 不得再手写底部抽屉壳（D-308 收口到 BottomSheet）`)
  }
  const bottomSheet = read('src/components/ui/bottom-sheet.tsx')
  c.ok(bottomSheet.includes('16 + getSafeAreaInsets().bottom'), '共享 BottomSheet 须统一让开 iOS 安全区')
  c.ok(bottomSheet.includes('overlayColor') && bottomSheet.includes("'rgba(40,36,30,0.45)'"),
    'D-314：BottomSheet 须支持 overlayColor（默认暖棕遮罩，纯黑遮罩由调用方显式传值保留差异）')
  c.ok(read('src/components/folder-picker-sheet.tsx').includes("from '@/components/ui/bottom-sheet'"),
    '共享目录选择抽屉须基于 BottomSheet（安全区由壳负责）')
  c.ok(read('src/components/action-sheet.tsx').includes("from '@/components/ui/bottom-sheet'"),
    'ActionSheet 须基于 BottomSheet')

  // 反证：贴底条不许再写回 `padding: '12px 16px'`（一次性四边值没法只加底部）
  for (const [f, label] of [['src/pages/recognize/index.tsx', '识别页'], ['src/pages/detail/index.tsx', '详情页']]) {
    const s = read(f)
    c.ok(!s.includes("padding: '12px 16px', backgroundColor: '#fff'"),
      `${label}贴底条不得退回「四边一次性 padding」写法（会吃掉安全区）`)
  }
})

m.test('C3 识别文字操作条：不贴边、可换行、可点区够大', (c) => {
  const s = read('src/components/wrongq-ocr-panel.tsx')
  // 操作条在文件尾部（片段列表之后），从注释锚点切到文件结束即可覆盖整块
  const bar = s.slice(s.indexOf('操作条：全选'))
  c.ok(bar.length > 200, '须能找到操作条区块（锚点失配时本用例必须红，不许静默通过）')
  c.ok(bar.includes('paddingLeft: 16, paddingRight: 16'), '🔴 操作条左右各留 16px（iOS 圆角屏上原来只露半个「全」字）')
  c.ok(bar.includes("flexWrap: 'wrap'"), '窄屏 + 「替换」同时出现时必须能换行，不许互相压')
  c.ok(count(bar, 'minHeight: 28') >= 4, '全选/清空/主操作可点区都要 ≥28px 高（原来只有一行 12px 文字）')
  c.ok(!bar.includes('items-center gap-2 px-2 py-2'), '⛔ 旧的贴边一行式布局不得残留')
  c.ok(!s.includes('className="block text-xs mr-2"'), '⛔ 旧的 mr-2 挤排写法不得残留')
})

m.test('C4 草稿只在非正常退出时恢复（主动退出/点确定 = 清）', (c) => {
  const app = read('src/pages/recognize/index.tsx')
  c.ok(app.includes("import { useEdgeSwipeGuard } from '@/lib/edge-swipe'"), '识别页须接入边缘手势判定')
  const clean = app.slice(app.indexOf('const edgeSwipe = useEdgeSwipeGuard()'), app.indexOf('const edgeSwipe = useEdgeSwipeGuard()') + 900)
  c.ok(clean.includes('return () => {'), '清理必须挂在页面卸载（组件 cleanup）上')
  c.ok(clean.includes('if (edgeSwipe.isAccidentalExit()) return'), '误滑退出要保留草稿（D-125 的原始场景不能丢）')
  c.ok(clean.indexOf('isAccidentalExit') < clean.indexOf('clearDraft(RECOG_DRAFT_KEY)'),
    '🔴 先判误滑、再清草稿 —— 顺序反了就等于「一律清掉」')
  c.ok(clean.includes('clearDraft(RECOG_DRAFT_KEY)'), '正常退出必须清本地草稿，否则下次进来又恢复出上次内容')

  const lib = read('src/lib/edge-swipe.ts')
  c.ok(lib.includes('const EDGE_PX = 24') && lib.includes('const DRAG_PX = 8') && lib.includes('const WINDOW_MS = 1500'),
    '判定阈值要写死并可读：贴边 24px 起手、右移 8px、卸载前 1.5s 内')
  c.ok(!/platform === 'ios'|getEnv\(/.test(lib), '⛔ 手势判定不分平台（安卓点返回同样应清草稿）')

  const workspace = app.slice(app.indexOf('const clearWorkspaceAfterSave'), app.indexOf('const clearWorkspaceAfterSave') + 700)
  c.ok(workspace.includes('clearDraft(RECOG_DRAFT_KEY)'), '保存成功后仍必须清草稿（否则已入库的题会被再恢复一次）')
  c.ok(app.includes('已恢复上次未完成的录入'), '非正常退出的恢复提示条保留（明说恢复了什么）')
})

m.test('C5 两端一致性：本轮改动不得引入平台分支', (c) => {
  const touched = [
    'src/lib/safe-area.ts',
    'src/lib/edge-swipe.ts',
    'src/components/wrongq-ocr-panel.tsx',
    'src/components/image-editor.tsx',
    'src/components/answer-sheet.tsx',
    'src/pages/recognize/index.tsx',
    'src/pages/detail/index.tsx',
  ]
  for (const f of touched) {
    const s = read(f)
    c.ok(!/platform === 'ios'|platform === 'android'/.test(s), `${f} 不许按平台分叉（思傅要求 iOS 修复不影响安卓）`)
  }
  // 安全区为 0 时，贴底条退回改动前的 12px —— 这是「安卓不变」的可验证口径
  const lib = read('src/lib/safe-area.ts')
  c.ok(/export function bottomBarPadding\(base = 12\)/.test(lib), '默认 12px 与改动前一致（安卓 inset=0 ⇒ 原样）')
  c.ok(lib.includes('base + getSafeAreaInsets().bottom'), '安全区是"加上去"，不是"替换掉"原有留白')
})

export default m
