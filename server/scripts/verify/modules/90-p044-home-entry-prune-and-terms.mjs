// 模块 90：D-127 / P-044 首页入口收敛 + 术语统一（L1 呈现层 + 两处后端提示）
//
// 绑定思傅 2026-11-21 15:3x 拍板：
//   ① 首页删掉「题答分传 / 导入 / 资料库」三个次操作键（两个"导入"落点不同 → 入口歧义；
//      「资料库」已是底部 tab；「题答分传」与识别页同名 tab 重复）；
//   ② 系统里没有独立的「错题提取」功能，它只是识别页的 split 模式 ⇒ 术语统一为「题答分传」；
//   ③ 识别页 paper 模式改叫「快速录入」（产品主路径是拍一张就存，不强制识别）。
//
// 锁的是**契约与去向**，不锁像素：
//   C1 首页：三个入口确实退场、主操作仍在、不出现"点了没反应"的死链；
//   C2 术语：识别页两段标签逐字正确；用户可见面不再出现旧术语（注释不算，别过度执法）；
//   C3 后端：配额超限的两条**用户可见**提示同步改名（会弹给用户的东西不能两套叫法）；
//   C4 边界：判定层/排程/入库口径未被这轮 UI 改动波及。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M90', 'D-127 首页入口收敛与术语统一')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const HOME = 'src/pages/index/index.tsx'
const RECOG = 'src/pages/recognize/index.tsx'

m.test('C1 首页三个次操作键退场，主操作仍在', async (c) => {
  const home = read(HOME)
  c.ok(!/onClick=\{goSplit\}/.test(home), '「题答分传」键须退场（识别页内已有同名 tab）')
  c.ok(!/onClick=\{handleImportIntent\}/.test(home), '「导入」键须退场（与资料库导入落点不同、易歧义）')
  c.ok(!/onClick=\{goLibrary\}/.test(home), '「资料库」键须退场（底部 tab「资料」即它）')
  c.ok(!/>题答分传<\/Text>/.test(home) && !/>导入<\/Text>/.test(home) && !/>资料库<\/Text>/.test(home),
    '三个键的文案不得残留（防只删 onClick 不删壳）')
  // 主操作不能被顺手删掉：这是唯一一步直达的高频入口
  c.ok(/onClick=\{goRecognize\}/.test(home), '主操作「拍照 / 相册识别」须保留')
  // 删了入口就不能留死引用（图标/工具函数未使用会被 eslint 拦，这里再兜一层语义）
  c.ok(!/askImportIntent/.test(home), '首页不得再 import 导入意图工具（入口已删）')
})

m.test('C2 术语统一：快速录入 / 题答分传', async (c) => {
  const recog = read(RECOG)
  c.ok(/\{ value: 'paper', label: '快速录入' \}/.test(recog), 'paper 段标签须为「快速录入」')
  c.ok(/\{ value: 'split', label: '题答分传' \}/.test(recog), 'split 段标签须为「题答分传」')
  c.ok(!/label: '拍照识别'/.test(recog), '不得再有「拍照识别」标签')
  c.ok(!/label: '错题提取'/.test(recog), '不得再有「错题提取」标签（系统里没有这个独立功能）')

  // 用户可见面（JSX 文本 / 字符串字面量）不许再用旧术语；注释里保留历史说明是允许的
  const files = [
    'src/pages/index/index.tsx',
    'src/pages/recognize/index.tsx',
    'src/pages/library/index.tsx',
    'src/pages/detail/index.tsx',
    'src/pages/subject/index.tsx',
    'src/services/api.ts',
    'src/components/wrongq-ocr-panel.tsx',
  ]
  const offenders = []
  for (const f of files) {
    const s = read(f)
    // 只看「引号里」和「>文字<」两种用户可见形态，跳过注释行
    for (const line of s.split('\n')) {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue
      if (/'[^']*(拍照识别|错题提取)[^']*'/.test(line) || /"[^"]*(拍照识别|错题提取)[^"]*"/.test(line) ||
          />[^<]*(拍照识别|错题提取)[^<]*</.test(line)) {
        offenders.push(`${f}: ${t.slice(0, 90)}`)
      }
    }
  }
  c.ok(offenders.length === 0, `用户可见文案不得再用旧术语，命中 ${offenders.length} 处：${offenders.slice(0, 3).join(' | ')}`)
})

m.test('C3 后端配额提示同步改名（会弹给用户的消息）', async (c) => {
  const q = read('server/src/image/extract-wrong-quota.ts')
  c.ok(/单次题答分传最多切/.test(q), '切块上限提示须改叫「题答分传」')
  c.ok(/题答分传超出存储配额/.test(q), '配额超限提示须改叫「题答分传」')
  c.ok(!/`单次错题提取最多切/.test(q) && !/`错题提取超出存储配额/.test(q), '旧文案不得残留（否则同一条链路两套叫法）')
})

m.test('C4 边界：判定层/排程/入库口径未被 UI 改动波及', async (c) => {
  c.ok(fs.existsSync(path.join(ROOT, 'server/src/shared/question-match.ts')), '判定层文件仍在')
  c.ok(/LEAN_INTERVALS = \[7, 28\]/.test(read('server/src/timeline/review.ts')), '排程间隔常量未被动过')
  const svc = read('server/src/timeline/timeline.service.ts')
  c.ok(!/题答分传|快速录入/.test(svc), '入库服务不得出现 UI 层叫法（术语只在显示层）')
})

export default m
