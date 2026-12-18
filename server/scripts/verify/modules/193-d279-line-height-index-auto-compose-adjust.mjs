// 模块 193：D-279 —— 协议类页面行高修复 / 资料库索引后台默认完成 / 多图合成预览「调整」入口（P-120）
//
// ── 背景（思傅 2026-12-18）────────────────────────────────────────────────────
//  ① 隐私保护提示窗口、用户协议、隐私政策「文字有重叠」：`leading-[21px]` 等像素行高被
//     weapp-tailwindcss 转成 `21px → 21rpx`（= 10.5px），而 text-sm 是 28rpx（14px）——
//     行高小于字号 ⇒ 每一行上下重叠。改用无单位比例行高 `leading-normal`（1.5，随字号缩放）。
//  ② 资料库上传后不再提示「建立索引」，索引在后台默认完成（生产 LIBRARY_OCR_INDEX_ENABLED=1）：
//     页面移除卡片提示行与手动按钮；后端入库时 `void this.indexText(...)` 自动抽正文，
//     图片/扫描件 `void this.enqueueOcr(...)` 自动排夜间队列（生产已启用）。
//  ③ 多图合成预览原本只有 放大/左转/右转/裁剪；新增「调整」入口打开完整 ImageEditor
//     （自动调正 / 智能高清四档效果与强度 / 四角透视 / 左右转 / 裁剪），确认写回 composeItems。
//
// ── 锁什么 ───────────────────────────────────────────────────────────────────
//  A1 全 src 不再有 `leading-[Npx]`（会被转 rpx 成半行高）；三处协议页改用 leading-normal
//  B1 资料库无手动建索引入口/提示/状态；搜索无结果说明后台自动识别
//  B2 后端入库自动抽正文 + 条件自动入 OCR 队列；保留手动接口（运维/兼容）
//  B3 帮助内容 / 手册 / 说明书（md+html）口径同步：不再教用户点建索引
//  C1 合成预览工具条有「调整」，与裁剪共用 ImageEditor 实例按 editorMode 切换
//  C2 取消/确认复位模式；写回 composeItems 参与合成；不落库
//  D1 台账：P-120 / D-279 / 规则 04 / MEMORY / SRS-03 v1.9

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M193', 'D-279 行高修复 / 索引后台自动完成 / 合成预览调整入口')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const code = (f) => read(f)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n')

const LIB = 'src/pages/library/index.tsx'
const CONSENT = 'src/components/policy-consent.tsx'
const PRIVACY = 'src/pages/privacy/index.tsx'
const AGREEMENT = 'src/pages/agreement/index.tsx'

m.test('A1 协议类页面行高：像素行高清零，改用比例行高', (c) => {
  for (const f of [CONSENT, PRIVACY, AGREEMENT]) {
    const s = read(f)
    c.ok(!/leading-\[\d+px\]/.test(s), `${f} 仍含 leading-[Npx]（转 rpx 后只有原值一半，文字重叠）`)
    c.ok(/leading-normal/.test(s), `${f} 须改用 leading-normal（无单位 1.5）`)
  }
  // 全仓扫描 .tsx：防别的页面再写像素行高
  const hits = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx$/.test(e.name)) {
        const s = fs.readFileSync(p, 'utf8')
        if (/leading-\[\d+px\]/.test(s)) hits.push(path.relative(ROOT, p))
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  c.eq(hits.length, 0, `全仓不得再有 leading-[Npx]：${hits.join(', ')}`)
})

m.test('B1 资料库卡片无手动建索引提示/按钮', (c) => {
  const lib = code(LIB)
  c.ok(!/建立索引|建立中|还没有文字索引/.test(lib), '卡片提示/按钮文案须全部移除')
  c.ok(!/handleBuildIndex|canBuildIndex|describeIndexOutcome|indexingId/.test(lib), '手动建索引逻辑须移除')
  c.ok(!/library-index-entry/.test(lib), '页面不再引用建索引判定层')
  c.ok(/SEARCH_NO_RESULT_HINT/.test(lib) && /后台自动识别/.test(lib), '搜索无结果须说明图片/扫描件正文后台自动识别')
})

m.test('B2 后台默认完成：入库自动抽正文 + 自动入夜间队列；接口保留', (c) => {
  const svc = code('server/src/library/library.service.ts')
  c.ok(/void this\.indexText\(userId, doc\.id/.test(svc), '入库须自动抽正文（不阻塞上传）')
  c.ok(/if \(OCR_INDEX_ENABLED\) void this\.enqueueOcr\(userId, doc\.id\)/.test(svc), '图片/扫描件须自动入 OCR 队列')
  const ctrl = code('server/src/library/library.controller.ts')
  c.ok(/@Post\(':id\/index-text'\)/.test(ctrl), '手动重索引接口保留（运维/旧版兼容），页面不再调用')
})

m.test('B3 帮助 / 手册 / 说明书（md+html）口径同步', (c) => {
  const help = code('src/constants/help-content.ts')
  c.ok(!/给资料点「建立索引」|先点「建立索引」|点「建立索引」/.test(help), '帮助不得再教用户点建索引')
  c.ok(/索引会在后台自动完成|索引在后台自动完成/.test(help), '帮助须说明索引后台自动完成')
  const manual = read('docs/design/GK-SRS-03-用户使用手册.md')
  c.ok(/索引后台自动完成/.test(manual) && /22:00/.test(manual) && /6:00/.test(manual), '手册须说明后台自动与夜间识别窗口')
  c.ok(/v1\.9/.test(manual) && /D-279/.test(manual), '手册变更记录须回写 v1.9 / D-279')
  const userMd = read('docs/用户使用操作说明书.md')
  c.ok(!/建立索引/.test(userMd), '说明书 md 不得残留建索引按钮指引')
  c.ok(/后台自动完成/.test(userMd), '说明书须写明后台自动完成')
  const userHtml = read('docs/用户使用操作说明书.html')
  c.ok(!/建立索引/.test(userHtml), '说明书 html 须同步去掉建索引指引')
  c.ok(/后台自动完成/.test(userHtml), '说明书 html 须写明后台自动完成')
})

m.test('C1 合成预览新增「调整」：完整 ImagesEditor 与裁剪共用实例按模式切换', (c) => {
  const lib = code(LIB)
  c.ok(/Wand/.test(lib) && /label="调整"/.test(lib) && /openAdjustEditor/.test(lib), '预览工具条须有「调整」入口')
  c.ok(/const \[editorMode, setEditorMode\] = useState<'crop' \| 'adjust' \| null>\(null\)/.test(lib), '须有 crop/adjust 模式状态')
  c.ok(/cropOnly=\{editorMode === 'crop'\}/.test(lib), '裁剪走 cropOnly；调整为完整 ImageEditor（自动调正/智能高清等）')
  c.ok(/setEditorMode\('adjust'\)/.test(lib) && /setEditorMode\('crop'\)/.test(lib), '两个入口各自设置模式')
  c.ok(/放大仅查看；旋转 \/ 裁剪 \/ 调整会写入合成结果/.test(lib), '须明示调整与旋转/裁剪都会写回合成')
})

m.test('C2 取消/确认复位模式，结果写回合成且不落库', (c) => {
  const lib = code(LIB)
  c.ok(/onCancel=\{\(\) => \{ setEditorIndex\(null\); setEditorMode\(null\) \}\}/.test(lib), '取消须清 editorMode')
  c.ok(/setEditorMode\(null\)/.test(lib), '确认后须复位模式')
  c.ok(/handleCropConfirm/.test(lib) && /setComposeImage\(idx, path\)/.test(lib), '确认结果须写回 composeItems 并参与合成')
  c.ok(/enableSaveToInbox=\{false\}/.test(lib), '合成页编辑器只回传、不落库')
})

m.test('D1 台账：提案 / 决策 / 规则 / 记忆在场', (c) => {
  const proposal = 'docs/design/method/proposals/P-120-协议行高修复与资料库索引后台自动及合成预览调整入口-D279.md'
  c.ok(/P-120/.test(read(proposal)), '提案 P-120 须存在')
  const log = read('docs/design/method/decision-log.md')
  c.ok(/## D-279/.test(log), 'decision-log 须有 D-279')
  const rule = read('.workbuddy/memory/rules/04-接口与前端.md')
  c.ok(/### D-279/.test(rule), '规则 04 须有 D-279')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(/D-279/.test(mem), 'MEMORY.md 须有 D-279')
})

export default m
