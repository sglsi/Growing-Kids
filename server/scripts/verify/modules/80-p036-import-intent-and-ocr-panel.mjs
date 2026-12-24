// 模块 80：P-036 D3/D4 实施锁（导入入口统一 + OCR 补文面板收敛，2026-11-20）
//
// D3：首页/复习本的「导入」先问意图再落地——①录入题目（识别页 → 收件箱）②存为资料（资料库 → library_docs）。
//     此前两处都叫「导入」、落点不同，用户点之前无法判断文件会进哪张表。
// D4：详情页复用识别页的 wrongq-ocr-panel（勾选段落 / 追加 / 替换），退场自建"整段纯文本弹层"；
//     面板只加一个可选 onReplaceToEntry，识别页行为不变；写入目标恒为本题题干（防串写）。
//
// 本模块锁住：
//   A1 意图工具：两个意图、两条落点；资料库是 tabBar 页只能 switchTab；
//   A2 首页与复习本都走这套意图（旧「导入文档」直跳退场）；
//   A3 资料库消费一次性标记自动展开导入（不重复弹）；
//   A4 详情页复用 WrongqOcrPanel，自建 ocrResult 文本状态已退场；
//   A5 面板参数化（onReplaceToEntry 可选）且三处拼接共用 pickedText；
//   A6 防串写：applyOcrText 只写题干 qDraftRef，不碰答案 aDraftRef；
//   A7 回归护栏：识别页用法不变、上传契约未动、不承诺效果。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M80', 'P-036 D3/D4 导入意图与 OCR 面板收敛（D-110）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

const UTIL = 'src/utils/import-intent.ts'
const HOME = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const LIBRARY = 'src/pages/library/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const PANEL = 'src/components/wrongq-ocr-panel.tsx'

m.test('A1 意图工具：两个意图两条落点，资料库只能 switchTab', async (c) => {
  c.ok(exists(UTIL), '须有统一意图工具 src/utils/import-intent.ts')
  const u = read(UTIL)
  c.ok(/export type ImportIntent = 'question' \| 'resource'/.test(u), '意图须为 question/resource 两种')
  c.ok(/export async function askImportIntent/.test(u) && /export function routeImportIntent/.test(u),
    '须导出 askImportIntent 与 routeImportIntent')
  c.ok(/Taro\.setStorageSync\('recog_mode', 'doc'\)/.test(u) && /\/pages\/recognize\/index/.test(u),
    '录入题目须跳识别页文档模式（识别后进收件箱）')
  c.ok(/lib_import_pending/.test(u) && /Taro\.switchTab\(\{ url: '\/pages\/library\/index' \}\)/.test(u),
    '存为资料须 switchTab 到资料库（tabBar 页 navigateTo 会被拒）')
  c.ok(!/Taro\.navigateTo\(\{ url: '\/pages\/library\/index' \}\)/.test(u), '不得用 navigateTo 打开 tabBar 页')
  c.ok(/'.*录入题目.*'/.test(u) && /'.*存为资料.*'/.test(u), '两个选项文案须写明"会落到哪里"')
})

m.test('A2 首页不放导入入口（D-127）+ 复习本走统一意图', async (c) => {
  const home = read(HOME)
  /**
   * D-127（思傅 2026-11-21 拍板）：首页「题答同传 / 导入 / 资料库」三个次操作键删除。
   * 理由：两个「导入」落点不同（收件箱 vs library_docs）造成入口歧义；「资料库」已是底部 tab；
   * 「题答同传」与识别页内同名 tab 重复。
   * ⇒ 原断言「首页须走统一意图」随之失效，改为**反向锁**：这些入口不许回流，
   *    同时守住「主操作仍一步直达」这条不能被误删的东西。
   */
  c.ok(!/askImportIntent/.test(home) && !/routeImportIntent/.test(home), '首页不得再挂导入入口（入口歧义，D-127）')
  c.ok(!/const handleImportIntent/.test(home), '首页 handleImportIntent 须已退场')
  c.ok(!/goDocImport/.test(home), '旧的 goDocImport 直跳须退场（否则又变成"不问意图"）')
  c.ok(!/onClick=\{goSplit\}/.test(home), '首页不得再放「题答同传」键（识别页内已有同名 tab）')
  c.ok(!/>导入<\/Text>/.test(home), '首页不得再出现「导入」按钮')
  c.ok(!/>资料库<\/Text>/.test(home), '首页不得再出现「资料库」键（底部 tab「资料」即它）')
  // 主操作「拍照 / 相册识别」保留直接入口：最高频动作不加一步
  c.ok(/goRecognize/.test(home), '拍照识别主操作须保留直接入口（不能也被塞进意图选择）')

  const subject = read(SUBJECT)
  c.ok(/askImportIntent/.test(subject) && /routeImportIntent/.test(subject), '复习本空态须走统一意图')
  c.ok(/const handleEmptyImport/.test(subject), '复习本须有 handleEmptyImport')
})

m.test('A3 资料库消费一次性标记并自动展开导入', async (c) => {
  const lib = read(LIBRARY)
  c.ok(/Taro\.getStorageSync\('lib_import_pending'\)/.test(lib), '资料库须读取一次性标记')
  c.ok(/Taro\.removeStorageSync\('lib_import_pending'\)/.test(lib), '标记须消费即删（避免下次进入又弹）')
  c.ok(/importOpenerRef\.current\?\.\(\)/.test(lib), '须通过 ref 调用导入选择（tab 页只挂载一次，闭包要最新）')
  c.ok(/importOpenerRef\.current = handleUpload/.test(lib), 'ref 须指向 handleUpload')
  // 旧文案与实现不符：识别页导入只上传拿 URL（purpose=temp），不写 library_docs
  c.ok(!/或在识别页导入文档，会自动归档到这里/.test(lib), '不得再写"识别页导入会自动归档到这里"（与实现不符）')
})

m.test('A4 详情页复用 OCR 面板，自建整段文本弹层退场', async (c) => {
  const d = read(DETAIL)
  c.ok(/import WrongqOcrPanel from '@\/components\/wrongq-ocr-panel'/.test(d), '详情页须引入统一 OCR 面板')
  c.ok(!/setOcrResult|const \[ocrResult/.test(d), '自建 ocrResult 文本状态须退场')
  c.ok(/const \[ocrSegments, setOcrSegments\] = useState<PageTextSegment\[\]>/.test(d),
    '识别结果须以段落列表承载（与识别页同一数据结构）')
  c.ok(/const renderOcrSheet = \(\)/.test(d), '面板渲染须抽成一份共用函数')
  const uses = (d.match(/\{renderOcrSheet\(\)\}/g) || []).length
  c.ok(uses >= 2, `图片条目分支与题目分支都要挂同一份面板（实得 ${uses} 处）`)
  c.ok(/onPasteToEntry=\{\(t\) => applyOcrText\(t, 'append'\)\}/.test(d), '追加须走 applyOcrText')
  c.ok(/onReplaceToEntry=\{\(t\) => applyOcrText\(t, 'replace'\)\}/.test(d), '替换须走 applyOcrText')
})

m.test('A5 面板参数化：替换动作可选、三处拼接共用 pickedText', async (c) => {
  const p = read(PANEL)
  c.ok(/onReplaceToEntry\?: \(text: string\) => void/.test(p), '面板须支持可选 onReplaceToEntry')
  c.ok(/replaceLabel\?: string/.test(p), '面板须支持自定义替换文案')
  c.ok(/const pickedText = \(\) =>/.test(p), '拼接逻辑须抽成 pickedText 一份')
  const joins = (p.match(/\.join\('\\n'\)/g) || []).length
  c.ok(joins <= 1, `阅读序拼接只应有一处（实得 ${joins} 处，多写会漂移）`)
  c.ok(/n > 0 && onReplaceToEntry/.test(p), '替换动作须仅在调用方传入时渲染（识别页零变化）')
})

m.test('A6 防串写：识别文字写入目标按 ocrTarget 分流，题干/答案互不串写', async (c) => {
  const d = read(DETAIL)
  c.ok(/const applyOcrText = \(text: string, mode: 'append' \| 'replace'\)/.test(d), '须有 applyOcrText')
  const body = d.slice(d.indexOf('const applyOcrText'), d.indexOf('const renderOcrSheet'))
  c.ok(/if \(ocrTarget === 'answer'\) \{[\s\S]{0,320}aDraftRef\.current = next[\s\S]{0,520}return/.test(body),
    '答案目标分支只写答案草稿并提前返回')
  const stemPart = body.slice(body.indexOf('const cur = qDraftRef.current'))
  c.ok(/qDraftRef\.current = next/.test(stemPart), '题干分支写入题干草稿')
  c.ok(!/aDraftRef|setAnswerDraft/.test(stemPart), '题干分支不得触碰答案草稿（防串写）')
  c.ok(/setOcrSegments\(\[\]\)/.test(body) && /setOcrError\(''\)/.test(body), '写入后须清空面板状态')
})

m.test('A7 回归护栏：识别页不再挂文字勾选面板（D-303），上传契约未动、不承诺效果', async (c) => {
  const r = read(RECOGNIZE)
  c.ok(!/<WrongqOcrPanel/.test(r), '识别页不再渲染 WrongqOcrPanel（D-303：按框存图、文字隐藏随题保存）')
  c.ok(!/onReplaceToEntry/.test(r), '识别页不得传替换动作')
  c.ok(/const up = await uploadFile\(docFile\)/.test(r), '识别页文档导入仍只上传拿 URL（不改后端契约）')
  const lib = read(LIBRARY)
  c.ok(/purpose: 'save', archiveTo: 'library'/.test(lib), '资料库导入仍走 purpose=save + archive_to=library')
  const home = read(HOME)
  c.ok(!/提高成绩|一定记住|科学最优|疗效|保证提升/.test(home), '面客文案不得承诺效果')
})
export default m
