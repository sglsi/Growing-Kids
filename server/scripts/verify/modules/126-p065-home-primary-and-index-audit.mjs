// 模块 126：D-173 首页主导入口放大 + 索引状态「没按钮＝已建好」口径
//
// 背景（思傅 2026-11-28）：
//   「其他之前加入的资料是否已经建立索引，因为右侧都没有索引功能按钮…
//     扩展首页的拍照/相册识别的宽度…和下部的本周新增/收件箱一样的高度」
//
// 本模块锁两件事：
//   A. 首页第一动作真的被放大（品牌色块本身 ≈ 统计卡高度，不是只把外层 Card 撑高）；
//      同时锁住 D-127「三个次操作键已删」不被回潮。
//   B. 「右侧没有索引按钮」的正确语义＝已经能按内容搜（文字层 ok 或 OCR indexed），
//      不是「缺索引但没入口」——M125 已锁 canBuildIndex，这里锁手册口径，
//      防止以后有人把按钮改成「所有资料都显示」反而制造假动作。
//
// 🔴 不宣称任何检索效果；只锁布局尺寸关系与状态语义。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M126', '首页主导入口放大 / 索引状态核实口径')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** 去掉块注释与整行 // ——本项目注释里会复盘历史方案，直接文本匹配会假命中 */
const code = (f) => read(f)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n')

// ────────────────────────────────────────────────────────────
// A. 首页主操作区：高度对齐统计卡
// ────────────────────────────────────────────────────────────

m.test('A1 品牌色块本身与统计卡等高（不是只撑外层 Card）', (c) => {
  const home = code('src/pages/index/index.tsx')
  c.ok(/rounded-xl bg-brand px-3 py-4/.test(home),
    '主操作色块 py-4：16+48+16≈80px，与统计卡 p-4+text-2xl 的 ~82px 对齐（原 py-2 仅 ~52px）')
  c.ok(/w-12 h-12 rounded-full bg-background flex-shrink-0/.test(home),
    '图标 48px 且 shrink-0（窄屏不能被压成竖条，D-145）')
  c.ok(/text-base font-semibold text-brand-foreground/.test(home), '主标题升到 16px 且加粗')
  c.ok(/text-2xl flex-shrink-0/.test(home), '右侧箭头放大到 24px 且 shrink-0')
  c.ok(/flex-1 min-w-0/.test(home), '文字容器 min-w-0，避免 flex 压缩导致中文竖排')
})

m.test('A2 主操作仍在统计卡上方，且没有回潮出次入口', (c) => {
  const home = code('src/pages/index/index.tsx')
  const iMain = home.indexOf('bg-brand px-3 py-4')
  const iStats = home.indexOf('本周新增')
  c.ok(iMain > -1 && iStats > iMain && iStats - iMain < 2000,
    '主操作区紧邻统计卡上方（思傅：进一步扩大主导，不是移到别处）')
  const block = home.slice(iMain - 160, iMain + 800)
  c.ok(!/题答同传|goSplit|goImport|资料库/.test(block),
    'D-127 已删的三个次操作键不得回潮：主操作保持一步直达')
  c.ok(/onClick=\{goRecognize\}/.test(block), '主操作仍一步进识别页')
})

// ────────────────────────────────────────────────────────────
// B. 「没有按钮」的正确语义
// ────────────────────────────────────────────────────────────

m.test('B1 已能搜的资料不给按钮，手册要写明这件事', (c) => {
  const util = code('src/utils/library-index-entry.ts')
  c.ok(/if \(st === 'ok'\) return false/.test(util),
    'text_status=ok（文字层已抽）不给按钮，否则用户会以为还能做点什么')
  c.ok(/if \(d\.ocr_status === 'indexed'\) return false/.test(util),
    'ocr_status=indexed（已识别，含 reviewed/machine）不给按钮')
  const srs = read('docs/design/GK-SRS-03-用户使用手册.md')
  // D-279（思傅 2026-12-18）：取消手动建索引提示/按钮，索引改为后台默认完成。
  c.ok(/索引后台自动完成/.test(srs), '手册须写明索引后台自动完成，不再让用户找按钮')
  c.ok(/夜间低峰时段/.test(srs) && /22:00/.test(srs) && /6:00/.test(srs), '手册须说明图片/扫描件的夜间自动识别窗口')
  c.ok(!/点一下就行/.test(srs) && !/提示右边就有/.test(srs), '不得残留手动建索引按钮口径')
})

export default m
