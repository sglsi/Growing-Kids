// 模块 62：一次裁剪=一道题 / 换页不覆盖 / 错题提取与已存题目可裁剪答案（D-082）
//
// 🔴 静态契约，真机手感（多页连裁是否还丢题、答案图是否随题入库）由思傅验收。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M62', '裁剪不覆盖 / 裁剪答案 / 已存题目答案裁剪（D-082）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const REC = 'src/pages/recognize/index.tsx'
const ANS = 'src/components/answer-editor.tsx'

m.test('A1 区域框选：手动加题 / 拖动调框 / 删除区域（D-303）', (c) => {
  const s = read(REC)
  c.ok(/const handleSplitAddQuestion = \(raw: BoxRect\) =>/.test(s), '须支持用户手动加题（看板手绘新题目框）')
  c.ok(/const handleSplitAdjustRegion = \(qid: number, kind: SplitRegionKind, index: number, raw: BoxRect\) =>/.test(s),
    '须支持拖动 / 拖四角 / 拖四条边调整区域框')
  c.ok(/adjustSplitRegion\(q, kind, index, raw, splitPageDims\(\), boardPageRegions\(boardPages\)\)/.test(s),
    '调整须走纯函数（按页夹紧 + 最小边限制）')
  c.ok(s.includes('<SplitRegionBoard'), '看板组件须接入识别页')
  c.ok(/const handleSplitDeleteRegion =/.test(s), '须支持删除所选区域')
})

m.test('A2 按题号提取：定位即标注进区域看板（D-303 → D-315），旧两步存入下线', (c) => {
  const s = read(REC)
  const start = s.indexOf('const handleLocateBySeq =')
  const end = s.indexOf('const handleFillFigures =', start)
  const fn = s.slice(start, end)
  c.ok(/storeSeqRowsToRegions\(rows, \{ pageId: page\.id, dim: \{ w: pw, h: ph \}, segments: segs \}\)/.test(fn),
    'D-315：定位成功即按题号写入区域看板，框直接标到图上（不再等用户再点「存入区域」）')
  c.ok(/setSeqRows\(rows\)/.test(fn), '候选行仍用本页新定位结果替换（未定位题给说明）')
  c.ok(/revealRecognitionResult\('#split-region-board'\)/.test(fn), 'D-315：标注后滚到区域看板让选框可见')
  c.ok(!/const handleSeqApply = \(\) => \{/.test(s), 'D-315：旧「存入区域」两步入口须已下线（定位即标注）')
  c.ok(!/（待存入）/.test(s), 'D-315：不得再把已定位的题写成「待存入」')
  c.ok(/upsertSplitRegionSeeds\(/.test(s), '写入区域走按题号合并纯函数（同题号更新，不重复建题）')
  c.ok(/storeSeqRowsToRegions\(nextRows, \{ pageId: task\.pageId/.test(s), 'D-315：补全图形后同步把新框写回区域看板')
})

m.test('A3 答案区域与题目图形随题保存', (c) => {
  const s = read(REC)
  c.ok(/const handleSplitAddRegion = \(qid: number, kind: 'stem' \| 'answer', raw: BoxRect\) =>/.test(s), '须支持补题目框 / 加答案框')
  c.ok(/const handleSplitAddFigure = async \(qid: number, raw: BoxRect\) =>/.test(s), '须支持增加题目图形')
  c.ok(/cropBoxHighRes\(\{ image_url: page\.url, box: rect, temp: true \}\)/.test(s), '图形裁图走高分直裁 temp')
  c.ok(/attachSplitFigure\(/.test(s), '图形追加到本题（上限 9）')
  c.ok(/answerSegments/.test(s) && /answer_images: answerKeys/.test(s), '答案区域单独裁图落 answer_images')
})

m.test('A4 已存题目：答案可从本地图片/文件/PDF/资料库裁剪', (c) => {
  const s = read(ANS)
  c.ok(/openCroppableSource = async/.test(s), '须有统一的「选源→裁剪」入口')
  c.ok(/fetchDocPages\([^)]*, 10(?:, [^)]*)?\)/.test(s), 'PDF 须出页图后才可裁剪')
  // D-085 起页码选择改为页缩略图面板：这里只锁「多页必须让用户选」这个能力，
  // 具体交互细节由 M64 断言。
  c.ok(/const session(: PdfSession)? = \{ docName: name \|\| 'PDF 资料'/.test(s), '多页 PDF 须开页缩略图面板')
  c.ok(/setPdfPages\(session\)/.test(s), '页图须交给缩略图面板（不再用文字页码）')
  c.ok(!/const askPage = \(offset: number\)/.test(s), '文字页码分批已废弃，别回来')
  c.ok(
    /Taro\.showLoading\(\{ title: '正在生成页图…'[\s\S]*finally \{[\s\S]*hideLoadingSafe\(\)/.test(s),
    '必须先关 mask loading 再开面板（loading 与浮层叠加会吞点击）',
  )
  c.ok(/if \(pages\.length === 1\) \{[\s\S]{0,240}openCrop\(pages\[0\]\.url\)/.test(s), '单页 PDF 直接进裁剪')
  c.ok(/setCropSrc\(f\.path\)/.test(s), '本地图片须直接进裁剪器')
  c.ok(/uploadFile\(f\.path, \{ purpose: 'temp' \}\)/.test(s), '本地 PDF 须先临时上传拿 URL 再出页图')
  c.ok(/handlePickLibraryForCrop/.test(s), '资料库「裁剪成答案图」这条路径须保留')
  c.ok(/handlePickLibraryUnified/.test(s), 'D-130：资料库入口合并为「选完再问整份/裁剪」的单一入口')
  c.ok(!/>裁剪资料库</.test(s), 'D-130：「裁剪资料库」独立按钮已下线（与「资料库」来源相同，合并后少一个按钮）')
  c.ok(/Word\/TXT 没有页图/.test(s), '无页图格式须明确告知，不静默跳过')
  c.ok(/cropTargetLabel=\{`答案将存入：\$\{label\}`\}/.test(s), '答案裁剪须常驻目标锚')
})

export default m
