// 模块 177：D-263 批量编辑改版（多图合成后页内预览/批量编辑/回退；统一编辑并入编辑内容改名批量编辑）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-15：
//   ① 多图合成后不退出弹层，先显示合成后的前 5 页；下方可批量编辑（增强并锐化/增亮/灰度/黑白），
//      完成编辑后可预览效果，不满意可回退；
//   ② 「统一编辑」并入卡片「编辑内容」页，更名「批量编辑」；进入编辑页依次是
//      「批量编辑、添加图片到末尾、删除页」三个功能。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 后端只读预览：/api/library/batch-preview（前 5 页、user_id 隔离、不落库/不删原图）
//     与 pdf-page-thumbs 的 preset 预览、edit-pdf 的 preset 写回（≤20 页、清 OCR 层）
//   B 弹层：合成预览快照栈 + 批量编辑四档 + 预览效果/回退 + 完成并替换原图
//   C 编辑页：批量编辑（第一）→ 添加图片到末尾（第二）→ 删除页（第三）；预设预览/回退/保存提交
//     D-301 修订：添加/删除页合并为「页面管理」（op=arrange）并排在批量编辑之前
//   D 资料库：PDF 不再有独立「统一编辑」菜单项（并入「编辑内容」）
//   E 台账 D-263 在场

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M177', 'D-263 批量编辑改版与合成页内预览')

const ROOT = path.resolve(process.cwd(), '..')
const CTRL = 'server/src/library/library.controller.ts'
const SVC_BATCH = 'server/src/library/library-batch-process.service.ts'
const SVC_EDIT = 'server/src/library/library-file-edit.service.ts'
const FE_API = 'src/services/api.ts'
const FE_SHEET = 'src/components/batch-process-sheet.tsx'
const FE_EDITOR = 'src/pages/doc-editor/index.tsx'
const FE_LIB = 'src/pages/library/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

m.test('A1 多图合成预览端点：只读、前 5 页、user_id 隔离、不落库不删原图', (c) => {
  const ctl = stripComments(read(CTRL))
  c.ok(/@Post\('batch-preview'\)/.test(ctl), '缺少 POST /api/library/batch-preview 端点')
  c.ok(/private readonly batchProcessService: LibraryBatchProcessService/.test(ctl),
    'LibraryController 必须注入 LibraryBatchProcessService')
  c.ok(/this\.batchProcessService\.previewImages\(userId, body\?\.doc_ids, body\?\.preset\)/.test(ctl),
    'batch-preview 必须调用 previewImages(userId, doc_ids, preset)')

  const svc = stripComments(read(SVC_BATCH))
  c.ok(/export const MAX_PREVIEW_PAGES = 5/.test(svc), '预览上限必须是前 5 页（MAX_PREVIEW_PAGES = 5）')
  const i = svc.indexOf('async previewImages(')
  const j = svc.indexOf('private async makeThumb', i)
  c.ok(i > 0 && j > i, 'LibraryBatchProcessService 缺少 previewImages 方法')
  const fn = svc.slice(i, j)
  c.ok(/this\.library\.getManyForProcess\(userId, ids\)/.test(fn), '预览必须走带 user_id 的 getManyForProcess')
  c.ok(/if \(docs\.length !== ids\.length\) throw new NotFoundException/.test(fn), '缺条不补位：返回条数不符必须失败')
  c.ok(/const head = docs\.slice\(0, MAX_PREVIEW_PAGES\)/.test(fn), '只处理/渲染前 5 张图片')
  c.ok(/await processOneImage\(buf, preset/.test(fn), '预览必须复用同一像素引擎 processOneImage')
  c.ok(/await buildOneImagePerPagePdf\(previewImagesList\)/.test(fn), '预览必须复用一图一页合成')
  c.ok(/extractDocContent\(\{[\s\S]*renderAll: true/.test(fn) && /renderDir: tmpDir/.test(fn),
    '预览必须用 pdf_tool renderAll 落盘渲染前 5 页')
  c.ok(/page_count: docs\.length, pages/.test(fn), '返回 page_count 必须是合成后总页数（= 选中张数）')
  c.ok(/pages\.push\(\{[\s\S]{0,120}page: p\.index \+ 1/.test(fn), '返回页码必须为 1 基（D-086）')
  c.ok(!/library\.create\(|removeMany\(|updateFile\(|replaceProcessedFile\(/.test(fn),
    '🔴 预览必须只读：不得入库、删除原图或替换原文件')
  c.ok(/cleanupTempDir\(tmpDir\)/.test(fn), '预览必须清理临时目录')
})

m.test('A2 PDF 预设预览与保存写回：pdf-page-thumbs 带 preset + edit-pdf op=preset', (c) => {
  const fe = stripComments(read(SVC_EDIT))
  c.ok(/op !== 'append' && op !== 'remove' && op !== 'preset'/.test(fe), 'edit-pdf op 白名单必须加入 preset')
  c.ok(/if \(op === 'preset'\)/.test(fe), 'editPdf 缺少 preset 分支')
  c.ok(/if \(totalPages > MAX_PROCESS_PAGES\)/.test(fe), '批量编辑保存前必须校验 ≤20 页')
  c.ok(/await buildPresetPdfFromSource\(original, preset, totalPages\)/.test(fe),
    '批量编辑保存必须复用 buildPresetPdfFromSource（同一渲染+像素+合成管线）')
  c.ok(/op === 'preset' && source === 'library'/.test(fe) && /replaceProcessedFile\(userId, body\.doc_id/.test(fe) && /enqueueOcrIfEnabled\(userId, body\.doc_id\)/.test(fe),
    '🔴 资料库批量编辑保存后必须清旧文字层/OCR 层并重新入 OCR 队列（4A）')
  const i = fe.indexOf('async pdfPageThumbs(')
  c.ok(i > 0, '缺少 pdfPageThumbs')
  const fn = fe.slice(i, i + 9000)
  c.ok(/preset\?: string/.test(fn) && /body\.preset/.test(fn), 'pdfPageThumbs 必须支持可选 preset')
  c.ok(/await processRenderedPage\(buf, preset/.test(fn), '带 preset 时须对渲染页套同一像素引擎（D-264 只处理内容区）')
  c.ok(!/writeBack|updateFile/.test(fn), '带 preset 的预览仍必须只读（不写回原文件）')

  const batch = stripComments(read(SVC_BATCH))
  const hi = batch.indexOf('export async function buildPresetPdfFromSource(')
  c.ok(hi > 0, '缺少导出的 buildPresetPdfFromSource')
  const hfn = batch.slice(hi)
  c.ok(/await processRenderedPage\(rawPage, preset/.test(hfn) && /await buildOneImagePerPagePdf\(images\)/.test(hfn),
    'buildPresetPdfFromSource 必须复用 processRenderedPage（D-264 内容区）与 buildOneImagePerPagePdf')
  c.ok(/cleanupTempDir\(tmpDir\)/.test(hfn), 'buildPresetPdfFromSource 必须清理临时目录')
})

m.test('B1 弹层：合成不退出 → 前 5 页缩略图 → 批量编辑四档 → 预览效果/回退 → 完成替换', (c) => {
  const api = stripComments(read(FE_API))
  c.ok(/export function fetchBatchImagesPreview/.test(api) && /\/api\/library\/batch-preview/.test(api),
    'api.ts 缺少 fetchBatchImagesPreview')
  c.ok(/fetchPdfPageThumbs[\s\S]{0,600}preset\?: 'brighten' \| 'enhance' \| 'gray' \| 'bw'/.test(api),
    'fetchPdfPageThumbs 必须支持 preset（批量编辑预览）')

  const sheet = stripComments(read(FE_SHEET))
  c.ok(/fetchBatchImagesPreview\(\{ doc_ids: docIds, preset \}\)/.test(sheet),
    '弹层必须调用合成预览接口')
  c.ok(/const runPreview = async/.test(sheet), '缺少 runPreview 预览函数')
  c.ok(/'开始合成'/.test(sheet), '缺少「开始合成」按钮（合成后不退出弹层）')
  c.ok(/'合成预览与批量编辑'/.test(sheet), '合成后弹层标题须切换为合成预览与批量编辑')
  c.ok(/合成预览（前 \{current\.pages\.length\} 页）/.test(sheet) && /共 \{current\.pageCount\} 页/.test(sheet),
    '合成后必须显示前 5 页缩略图与总页数')
  c.ok(/PROCESS_PRESET_OPTIONS\.map/.test(sheet), '缩略图下方须有批量编辑四档选项')
  c.ok(/预览效果/.test(sheet) && /回退/.test(sheet) && /完成并替换原图/.test(sheet),
    '批量编辑下方须有「预览效果」「回退」「完成并替换原图」操作')
  c.ok(/const handleUndo = \(\) =>/.test(sheet) && /setHistory\(\(prev\) =>/.test(sheet),
    '回退必须走预览快照栈（history），不是假按钮')
  c.ok(/void runPreview\(pendingPreset, true\)/.test(sheet), '「预览效果」必须生成新预览快照')
  c.ok(/onConfirm\(pendingPreset\)/.test(sheet), '「完成并替换原图」必须带当前所选效果提交')
  c.ok(!/setProcessTarget\(null\)/.test(sheet), '弹层不得自己关闭/退出（合成后须留在页面内预览编辑）')
})

m.test('C1 编辑页（D-301 修订）：页面管理 → 批量编辑；预览/回退/保存', (c) => {
  const ed = stripComments(read(FE_EDITOR))
  c.ok(/import \{ PROCESS_PRESET_OPTIONS, type ProcessPreset \} from '@\/components\/batch-process-sheet'/.test(ed),
    '编辑页必须复用弹层同源的预设选项（四档）')
  c.ok(/const MAX_BATCH_PAGES = 20/.test(ed) && /const BATCH_PREVIEW_PAGES = 5/.test(ed),
    '编辑页批量编辑上限 20 页、预览前 5 页（与后端一致）')
  c.ok(/max_pages: BATCH_PREVIEW_PAGES, preset/.test(ed), '预览必须调用 pdf-page-thumbs 并带 preset')
  c.ok(/const handleBatchUndo = \(\) =>/.test(ed) && /预览效果/.test(ed) && /回退/.test(ed),
    '编辑页批量编辑须有「预览效果」「回退」')
  // D-280：保存时可附带手动调整页 page_keys（仍走 edit-pdf op=preset，不另开接口）
  c.ok(/editPdfFile\(\{[\s\S]{0,200}op: 'preset', preset: batchPreset[\s\S]{0,120}\}\)/.test(ed),
    '保存时必须调用 edit-pdf op=preset 提交批量编辑（D-280 起可带 page_keys）')
  // D-301：页面管理（重排/删页/加图）走 edit-pdf op=arrange；批量编辑仍预判 ≤20 页
  c.ok(/editPdfFile\(\{[\s\S]{0,160}op: 'arrange', pages[\s\S]{0,80}\}\)/.test(ed),
    '页面管理保存须调用 edit-pdf op=arrange')
  c.ok(/batchPreset && pdfPages > 0 && pdfPages > MAX_BATCH_PAGES/.test(ed) && /MAX_BATCH_PAGES/.test(ed),
    '保存前须预判页数 ≤20，避免批量编辑到保存时才失败')
  const iPage = ed.indexOf('页面管理</Text>')
  const iBatch = ed.indexOf('批量编辑</Text>')
  c.ok(iPage > 0 && iBatch > iPage,
    '🔴 编辑页顺序必须是：页面管理（合并原添加/删除页）→ 批量编辑（图片优化）')
  c.ok(!/添加图片到末尾<\/Text>/.test(ed) && !/>删除页<\/Text>/.test(ed),
    '原「添加图片到末尾」「删除页」两块必须并入页面管理（不再单独出现）')
})

m.test('D1 资料库：PDF 独立「统一编辑」入口已移除，编辑内容保留；弹层传 docIds', (c) => {
  const lib = stripComments(read(FE_LIB))
  c.ok(/'编辑内容'/.test(lib), '卡片「⋯」必须保留「编辑内容」')
  c.ok(!/'统一编辑'|逐页处理/.test(lib), '资料库不得再出现「统一编辑 / 逐页处理」入口')
  c.ok(/PDF 请点卡片「⋯」→「编辑内容」/.test(lib), '非图片拦截提示须指向「编辑内容」')
  c.ok(/<BatchProcessSheet[\s\S]{0,300}docIds=\{processTarget\.docIds\}/.test(lib),
    '资料库弹层必须传入按页序排好的 docIds')
})

m.test('E1 台账 D-263 在场', (c) => {
  const dec = read(DECISION)
  c.ok(/^## D-263（2026-12-15）/m.test(dec), '决策台账缺 D-263（2026-12-15）')
})

export default m
