// 模块 86：D-119 / P-040 录入界面图优先重排（L1 呈现层，不改学习行为）
//
// 绑定思傅 2026-11-21 四项拍板：① A 存图为主按钮 ② 分模式差异化 ③ A 文字/解答默认收起
// ④ 其它页一并做。锁住"图优先"的显示层级不被回退，且不碰判定层/排程/mastered。
//   C1 paper 主视觉：拍照区放大+相机图标；存图实心在前、识别文字 outline 在后；
//   C2 split 差异化：题号框保留 BRAND 绿边；题目/解答图放大；OCR 面板默认收起；
//   C3 其它页：detail 题面图/解答图全宽 + 题干与文字答案默认收起（D-124 补齐）、
//              review-item-card 图放大+解答图文字角标、
//              library 缩略图放大、subject 开始复习为主按钮；
//   C4 边界：判定层/排程/mastered 口径文件未因本轮改动（只读断言：关键串仍在，未被 UI 改动吞掉）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M86', 'D-119 录入界面图优先重排')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 paper：拍照主视觉 + 存图为主/识别为次', async (c) => {
  const s = read('src/pages/recognize/index.tsx')
  const a = s.indexOf("{mode === 'paper' ? ("); const paper = s.slice(a, s.indexOf("{mode === 'split' ? (", a + 1))
  c.ok(/Camera size=\{40\}/.test(paper) && /h-56/.test(paper), '拍照区须放大并带相机图标（主视觉）')
  const iSave = paper.indexOf('以图片形式保存')
  const iOcr = paper.indexOf("variant=\"outline\"", iSave > 0 ? iSave : 0)
  c.ok(iSave > 0 && iSave < iOcr, '存图按钮须在识别文字之前')
  c.ok(/以图片形式保存[\s\S]{0,300}variant="outline"/.test(paper) === false
    || /<Button className="flex-1 h-11 rounded-xl" onClick=\{\(\) => handleSaveImageDirect\(\)\}>[\s\S]{0,120}以图片形式保存[\s\S]{0,250}variant="outline"/.test(paper),
    '存图须为实心主按钮、识别文字为 outline 次要')
})

m.test('C2 split：区域看板图优先（图像区 + 分层框 + 隐藏文字）', async (c) => {
  const s = read('src/pages/recognize/index.tsx')
  const b = read('src/components/split-region-board.tsx')
  c.ok(s.includes('<SplitRegionBoard'), 'split 页须渲染区域看板')
  // D-311：看板壳（展示盒几何 / 页签条 / chip）抽到 split-board-shell
  const shell = read('src/components/split-board-shell.tsx')
  c.ok(/style=\{\{ width: dispW, height: dispH, position: 'relative' \}\}/.test(shell)
    && /<BoardStage id="split-region-stage"/.test(b),
    '看板图像区占满卡片宽度（图优先；D-311 展示盒走共享 BoardStage）')
  c.ok(/borderStyle: \(kind === 'answer' \|\| kind === 'figure'\) \? 'dashed' : 'solid'/.test(b),
    '题目框实线 / 答案与图形虚线（不靠颜色单通道）')
  c.ok(/backgroundColor: it\.active \? BRAND : '#fff'/.test(shell) && /<BoardTabs/.test(b),
    '题号条选中态品牌色（题号核心保留；D-311 页签条走共享 BoardTabs）')
  c.ok(!/Textarea/.test(b), '看板不展示文字输入框（文字隐藏随题保存）')
})

m.test('C3 其它页显示重点', async (c) => {
  const detail = read('src/pages/detail/index.tsx')
  // D-124（思傅 2026-11-21 14:05 真机反馈）：D-119 只把题面图从 96 放大到 144，顺序没动——
  // 一个空的 minHeight 128 题干框仍占首屏，144px 缩略图缩在下面，图优先等于没做到。
  // 这里锁**契约**（全宽主视觉 + 文字默认收起且"有字必展开"），不再锁某一代像素值。
  c.ok(/题目原图/.test(detail) && /题目原图[\s\S]{0,800}mode="widthFix"/.test(detail), 'detail 题面图须为全宽主视觉（widthFix）')
  c.ok(/解答图（答题卡）/.test(detail), 'detail 解答图须有明确标题，与图片形态的答案对上')
  c.ok(/解答图（答题卡）[\s\S]{0,700}mode="widthFix"/.test(detail), 'detail 解答图同样须全宽')
  c.ok(/const \[qTextOpen/.test(detail) && /const \[aTextOpen/.test(detail), '题干/答案文字须有收起 state')
  // D-164（2026-11-27 思傅更正）：恢复原来的题干显示/编辑/符号栏（光标多轮调试已完备），
  //   「有字必展开」照旧；「两套题干」改由配图区只渲染图来根治，文字只在 Textarea 出现一遍。
  c.ok(
    /qTextOpen === null \? qContent\.trim\(\)\.length > 0 : qTextOpen/.test(detail),
    '题干有字必展开（D-164 恢复原编辑器），不再因有切图而隐藏',
  )
  c.ok(/questionRichHtml\('', inlineFigures\.map/.test(detail),
    '配图区只渲染图，不重复渲染 OCR 题干文字')
  c.ok(
    /aTextOpen === null \? answerDraft\.trim\(\)\.length > 0/.test(detail),
    '答案默认收起，但有字必展开',
  )
  c.ok(/onCollapse=\{\(\) => setATextOpen\(false\)\}/.test(detail), '答案框须可从框内收起')
  c.ok(
    (detail.match(/setATextOpen\(true\)/g) || []).length >= 2,
    '采纳搜题结果后须自动展开（P-040 §2⑥ 那条"不能断反馈链"的落地处）',
  )
  c.ok((detail.match(/setQTextOpen\(true\)/g) || []).length >= 2, '识别/插图的文字回填后须自动展开题干')
  const card = read('src/components/review-item-card.tsx')
  c.ok(/w-20 h-20/.test(card), '列表卡图片须放大（64→80）')
  c.ok(/解答图<\/Text>/.test(card), '列表卡解答图须有文字角标')
  const lib = read('src/pages/library/index.tsx')
  c.ok(/w-16 h-16/.test(lib) && /P-040\/D-119/.test(lib), '资料库图片缩略图须放大（44→64）')
  const subj = read('src/pages/subject/index.tsx')
  c.ok(/h-11 rounded-xl mt-3[\s\S]{0,180}开始复习/.test(subj), '开始复习须提为主按钮')
})

m.test('C4 边界：判定层/排程未被 UI 改动吞掉', async (c) => {
  c.ok(/LEAN_INTERVALS = \[7, 28\]/.test(read('server/src/timeline/review.ts')), '排程间隔常量仍在')
  c.ok(/in_review_book/.test(read('server/src/document/document.service.ts')), '汇总导出口径仍在')
  c.ok(fs.existsSync(path.join(ROOT, 'server/src/shared/question-match.ts')), '判定层文件仍在')
})

export default m
