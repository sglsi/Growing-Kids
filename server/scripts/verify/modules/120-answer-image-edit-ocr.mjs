// 模块 120：解答图（答题卡）编辑与识别（D-165）
//
// 思傅 2026-11-27：存入答案中的图片也要能像题面图一样「编辑 / 识别」。
// 🔴 两条红线：
//   ① 编辑结果原位替换 content.answer_images[index]，绝不误改 question_images；
//   ② 识别文字写进「答案与解题过程」编辑框（aDraftRef），不是题干，
//      且两条写链都走各自的 caret 庇护所（多轮调试过的光标补丁一行不动）。
//
// 只做源码契约断言：真机点按、上传替换、OCR 结果由动态实证另行覆盖。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M120', '解答图编辑与识别（D-165）')
const ROOT = path.resolve(process.cwd(), '..')
const src = fs.readFileSync(path.join(ROOT, 'src/pages/detail/index.tsx'), 'utf8')
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n')
const code = strip(src)

/** 取函数体（到下一个顶层 const 声明前） */
const fnBody = (head) => {
  const a = code.indexOf(head)
  if (a < 0) return ''
  const b = code.indexOf('\n  const ', a + head.length)
  return code.slice(a, b > a ? b : a + 4000)
}

m.test('A1 解答区每张图都有「编辑 / 识别」入口，且显式传 answer', (c) => {
  const block = src.slice(src.indexOf('>解答图（答题卡）<'), src.indexOf('答案区（思傅 2026-10-21'))
  c.ok(block.length > 0, '能定位解答图渲染块')
  c.ok(/onClick=\{\(\) => handleEditImage\(u, 'answer'\)\}/.test(block),
    '编辑须显式传 answer 目标，不靠图片内容猜归属')
  c.ok(/onClick=\{\(\) => void handleOcrImage\(u, 'answer'\)\}/.test(block),
    '识别须显式传 answer 目标')
  c.ok(/「编辑」裁剪\/旋转\/黑白\/高清 ·「识别」提取文字/.test(block),
    '提示语要说清新增的两个操作')
  // 题面图原调用保持默认 question（不破坏原功能）
  c.ok(/handleEditImage\(u\)/.test(code) && /handleOcrImage\(u\)/.test(code),
    '题面图按钮仍走默认 question 目标')
})

m.test('A2 编辑确认按 editorTarget 分流，answer 只替换答案图', (c) => {
  const body = fnBody('const handleEditorConfirm = async (result: string | CropUploaded) => {')
  c.ok(body.length > 0, '须有 handleEditorConfirm（string | CropUploaded）')
  c.ok(/editorTarget === 'answer'/.test(body), '须按 editorTarget 显式分流')
  // D-310：按 URL 反查下标 + 原位替换收口到 src/lib/replace-image.ts（规则纯函数），分流域名不变
  c.ok(/replaceImageKeyByUrl\(item\.answer_image_urls, item\.content\?\.answer_images, editorImg, up\.key\)/.test(body),
    'answer 分支须按 answer_image_urls / answer_images 反查下标替换')
  c.ok(/replaceImageKeyByUrl\(item\.question_image_urls, item\.content\?\.question_images, editorImg, up\.key\)/.test(body),
    'question 分支按 question_image_urls / question_images 替换（原功能不回退）')
  c.ok(/updateQuestion\(item\.id, \{ answer_images: nextKeys \}\)/.test(body),
    '只写 answer_images，不碰 question_images')
  c.ok(/updateQuestion\(item\.id, \{ question_images: nextKeys \}\)/.test(body),
    'question 分支照旧写 question_images')
  c.ok(/item\.kind === 'image'[\s\S]{0,160}timelineImagePatch\(up\)/.test(body),
    '图片条目原位换图须同时换 file_key 与 thumb_key')
  c.ok(/setEditorTarget\(target\)/.test(code) && /handleEditImage = \(url: string/.test(code),
    '点编辑时须记住来源区')
})

m.test('A3 识别结果写进答案框，不动题干；光标走答案庇护所', (c) => {
  const body = fnBody('const applyOcrText = (text: string, mode:')
  c.ok(/ocrTarget === 'answer'/.test(body), '须按 ocrTarget 分流写入目标')
  c.ok(/aDraftRef\.current = next/.test(body) && /setAnswerDraft\(next\)/.test(body),
    '答案分支写 aDraftRef + setAnswerDraft')
  c.ok(/setATextOpen\(true\)/.test(body), '写入后展开答案框，避免「识别成功却看不到字」')
  c.ok(/aCaret\.request\(next\.length, next\)/.test(body),
    '整段写入后一次性定位答案光标末尾，不逐字干预原生光标')
  c.ok(!/qDraftRef\.current = next[\s\S]{0,120}aDraftRef/.test(body),
    '答案分支不得顺手写题干（D4 防串写）')
  c.ok(/qCaret\.request\(next\.length, next\)/.test(body), '题干分支原有光标定位保留')
  c.ok(/setOcrTarget\(target\)/.test(fnBody('const handleOcrImage = async (url: string')),
    '点识别时须记住来源区')
})

m.test('A4 OCR 面板文案随目标切换，用户看得出写到哪', (c) => {
  const body = fnBody('const renderOcrSheet = () =>')
  c.ok(/ocrTarget === 'answer' \? '识别文字（解答图）' : '识别文字（本题）'/.test(src),
    '面板标题区分答案图/题面图')
  c.ok(/saveLabel=\{ocrTarget === 'answer' \? '追加到答案' : '追加到题干'\}/.test(src),
    '按钮文案明示写入目标')
  c.ok(/replaceLabel=\{ocrTarget === 'answer' \? '替换答案' : '替换'\}/.test(src),
    '替换按钮同样明示目标')
  c.ok(/onPasteToEntry=\{\(t\) => applyOcrText\(t, 'append'\)\}/.test(body),
    '两条写链仍共用同一个 OCR 面板')
})

export default m
