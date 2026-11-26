// 模块 95：D-136 识别成功后结果必须可见（L1 呈现层反馈链回归锁）
//
// 用户现象（思傅 2026-11-22）：点了识别、也识别成功了，但页面上只有一闪而过的
// toast，文字面板仍收起 / 结果卡片在长 ScrollView 底部 ⇒ 用户不知道识别已完成，
// 更谈不上勾选、修改。D-124 在详情页已用「回填即展开」解决同型问题；本模块把
// 同一条契约推广到识别页，并锁住不能被回退的边界：
//   C1 split：本题 / 整页 OCR 成功后自动展开并滚到结果；题号内部自动 OCR 例外；
//   C2 paper/doc：识别到结果后滚到结果卡片；
//   C3 原契约不丢：初始仍收起、可选标签、手动收起、详情页有字必展开；
//   C4 调试浮窗属微信真机调试会话（iOS 不可拖动），项目不得自绘伪控件去盖它。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M95', 'D-136 识别成功后文字结果可见')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

m.test('C1 split：识别成功即展开并滚到结果，题号内部 OCR 例外', (c) => {
  const s = read('src/pages/recognize/index.tsx')
  const entry = slice(s, 'const runEntryOcr = async', 'const appendSegmentsToEntry')
  const page = slice(s, 'const runPageOcr = async', 'const retryPageOcr')
  const seq = slice(s, 'const handleLocateBySeq = async', 'const handleSeqCropConfirm')
  c.ok(entry.includes('segments: r.page_text, ocr: \'done\''), '本题 OCR 成功仍须写 done 和段落')
  c.ok(entry.includes('setExpandedOcrEntries((m) => ({ ...m, [entryIdx]: true }))'), '本题识别成功必须自动展开文字面板')
  c.ok(/revealRecognitionResult\(`#ocr-entry-result-\$\{entryIdx\}`\)/.test(entry), '展开后须滚到本题结果，不能只靠 toast')
  c.ok(page.includes('setPageOcrExpanded(true)'), '整页识别成功必须自动展开整页文字面板')
  c.ok(page.includes('revealRecognitionResult(\'#page-ocr-result\')'), '展开后须滚到整页结果')
  c.ok(/r\.page_text\.length && !suppressOcrRevealRef\.current/.test(page), '题号定位内部 OCR 不得抢走用户视口')
  c.ok(seq.includes('suppressOcrRevealRef.current = true') && seq.includes('suppressOcrRevealRef.current = false'),
    '按题号提取调用内部 OCR 时必须置/清抑制标记（finally 里清）')
  c.ok(seq.includes("const r = await runPageOcr(page, 'fast')"), 'M53 A12 内部自动 OCR 调用形态不得改')
})

m.test('C2 paper/doc：识别到结果后把卡片滚进视口', (c) => {
  const s = read('src/pages/recognize/index.tsx')
  const paper = slice(s, 'const handleRecognizePaper = async', 'const handleLink = async')
  const doc = slice(s, 'const handleRecognizeDoc = async', 'const updateDraft =')
  c.ok(paper.includes('const result = await recognizePaper'), 'paper 识别入口须保留')
  c.ok(doc.includes('const result = await recognizeDocumentByUrl'), 'doc 识别入口须保留')
  c.ok(paper.includes("revealRecognitionResult('#recognition-results')"), 'paper 识别成功须滚到结果卡片')
  c.ok(doc.includes("revealRecognitionResult('#recognition-results')"), '文档识别成功须滚到结果卡片')
  // D-144：根 ScrollView 改多行（接了边缘手势监听），断言只看「有 id 且是 scrollY」这个不变量
  c.ok(/<ScrollView[\s\S]{0,400}?id="recognize-scroll"[\s\S]{0,400}?scrollY/.test(s), '滚动助手必须有可定位的 ScrollView id')
  c.ok(s.includes('id="recognition-results"') && s.includes('id="page-ocr-result"'), '结果锚点须存在')
  c.ok(/id=\{`ocr-entry-result-\$\{idx\}`\}/.test(s), '本题结果锚点须按序号存在')
  c.ok(/q\.select\('#recognize-scroll'\)\.scrollOffset\(\)/.test(s), '滚动量须用 SelectorQuery 量 ScrollView，不能量原生 input')
})

m.test('C3 不丢旧契约：初始收起、可选标签、手动折叠、详情页有字必展开', (c) => {
  const s = read('src/pages/recognize/index.tsx')
  c.ok(/const \[expandedOcrEntries, setExpandedOcrEntries\] = useState<Record<number, boolean>>\(\{\}\)/.test(s), '初始仍全部收起')
  c.ok(/const \[pageOcrExpanded, setPageOcrExpanded\] = useState\(false\)/.test(s), '整页面板初始仍收起')
  c.ok(s.includes('setExpandedOcrEntries((m) => ({ ...m, [idx]: !m[idx] }))'), '用户仍能手动展开/收起本题文字')
  c.ok(s.includes('setPageOcrExpanded((v) => !v)'), '用户仍能手动展开/收起整页文字')
  c.ok((s.match(/段，可选）/g) || []).length >= 2, '「可选」标签不得丢（文字是增强不是主路径）')
  c.ok(s.includes('已识别 · '), '成功后须有常驻的「已识别」状态，不再只靠 toast')
  c.ok(/expandedOcrEntries\[idx\] \? \(/.test(s) && /pageOcrExpanded \? \(/.test(s), '条件渲染不得删（未识别时仍不占屏）')
  const detail = read('src/pages/detail/index.tsx')
  c.ok(detail.includes('const ocrOpen = ocrSegments.length > 0 || !!ocrError'), '详情页识别成功弹出面板的范式不动')
  c.ok(/qTextOpen === null \? qContent\.trim\(\)\.length > 0/.test(detail), '详情页有字必展开不动')
})

m.test('C4 调试浮窗边界：不把微信会话浮层误当业务 UI 改造', (c) => {
  const s = read('src/pages/recognize/index.tsx')
  const app = read('src/app.tsx')
  const debug = read('src/presets/dev-debug.ts')
  c.ok(!s.includes('已连接') && !app.includes('已连接'), '业务页不得自绘「已连接」调试浮层')
  c.ok(debug.includes("envVersion !== 'release'"), 'setEnableDebug 仍只在非 release 生效')
  c.ok(debug.includes("platform === 'devtools'"), '开发者工具模拟器仍跳过 setEnableDebug')
  c.ok(debug.includes('Taro.setEnableDebug({ enableDebug: true })'), '真机调试模式开关保持原样，不用它假装修浮层')
})

export default m
