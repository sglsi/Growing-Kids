// 模块 176：D-262「统一编辑」更名 + PDF 删除页改缩略图选择（D-301 起并入页面管理，C1 同步）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-15：
//   ① 资料库 PDF「逐页处理」易被误解为逐页单独编辑 ⇒ 统一改名「统一编辑」；
//   ② 编辑 PDF 的「删除页」原要「先保存一次追加」才知道页数、只能看纯文字页码 ⇒
//      改为点「删除页」加载前几张页面缩略图，点缩略图勾选要删的页，可「加载后续页面」。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 更名：前后端用户可见文案一律「统一编辑」，不再出现「逐页处理」
//   B 后端缩略图端点：source+doc_id 走 user_id 隔离、只读不改原 PDF、page 1 基、单次 ≤10
//   C 前端删除页：点按钮加载缩略图、点缩略图切换待删、加载后续页、保存后重拉
//   D 台账 D-262 在场

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M176', 'D-262 统一编辑更名 + PDF 删除页缩略图选择')

const ROOT = path.resolve(process.cwd(), '..')
const FE_SHEET = 'src/components/batch-process-sheet.tsx'
const FE_LIB = 'src/pages/library/index.tsx'
const FE_EDITOR = 'src/pages/doc-editor/index.tsx'
const FE_SORT = 'src/components/page-sort-manager.tsx'
const FE_API = 'src/services/api.ts'
const JTYPES = 'server/src/jobs/jobs.types.ts'
const SVC_BATCH = 'server/src/library/library-batch-process.service.ts'
const CTRL = 'server/src/library/library.controller.ts'
const SVC_EDIT = 'server/src/library/library-file-edit.service.ts'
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

m.test('A1 更名：D-263 起旧称「逐页处理/统一编辑」不再出现，改为「批量编辑」', (c) => {
  const sheet = stripComments(read(FE_SHEET))
  const lib = stripComments(read(FE_LIB))
  const jt = stripComments(read(JTYPES))
  const batch = stripComments(read(SVC_BATCH))
  const ed = stripComments(read(FE_EDITOR))
  for (const [name, src] of [['弹层', sheet], ['资料库', lib], ['任务文案', jt], ['批处理服务', batch], ['编辑页', ed]]) {
    c.ok(!/逐页处理/.test(src), `${name}不得再出现「逐页处理」`)
    c.ok(!/统一编辑/.test(src), `${name}不得再出现「统一编辑」（D-263 更名为批量编辑）`)
  }
  c.ok(/批量编辑<\/Text>/.test(ed), '编辑页须有「批量编辑」区块标题')
  c.ok(/正在批量编辑 PDF/.test(jt), 'jobRunStage 中文案须为「正在批量编辑 PDF」')
})

m.test('B1 后端缩略图端点：隔离读取 + 只读渲染 + 1 基页码 + 单次 ≤10', (c) => {
  const ctl = stripComments(read(CTRL))
  const svc = stripComments(read(SVC_EDIT))
  c.ok(/@Post\('pdf-page-thumbs'\)/.test(ctl), '缺少 POST /api/library/pdf-page-thumbs 端点')
  c.ok(/fileEditService\.pdfPageThumbs\(userId, body\)/.test(ctl), '端点必须调用 pdfPageThumbs')
  c.ok(/async pdfPageThumbs\(/.test(svc), 'LibraryFileEditService 缺少 pdfPageThumbs')
  const i = svc.indexOf('async pdfPageThumbs(')
  const fn = svc.slice(i, i + 9000)
  c.ok(/loadEditOwner\(this\.ownerDeps, userId, source, body\.doc_id\)/.test(fn),
    '必须经共用 loadEditOwner 走 user_id 隔离读原文件（D-312 收口 doc-edit-owner）')
  c.ok(/extractDocContent\(\{[\s\S]*renderAll: true/.test(fn), '必须用 pdf_tool 的 renderAll 渲染页面')
  c.ok(/renderDir: tmpDir/.test(fn) && /imageFormat: 'jpeg'/.test(fn), '渲染图应落盘临时目录 + JPEG 缩略图')
  c.ok(/Math\.min\(Math\.max\([\s\S]*10\)/.test(fn), '单次缩略图页数必须钳制到 ≤10')
  c.ok(/page: p\.index \+ 1/.test(fn), '返回页码必须统一成 1 基（D-086 口径）')
  c.ok(/return \{ page_count: rendered\.data\.page_count, pages \}/.test(fn), '需返回总页数 page_count 供「加载后续页面」判断')
  c.ok(!/writeBack|updateFile|uploadBuffer\(result/.test(fn), '缩略图接口必须只读，不得写回原 PDF')
  c.ok(/cleanupTempDir\(tmpDir\)/.test(fn), 'finally 必须清理临时目录')
})

m.test('C1 前端页面缩略图（D-301 起并入页面管理）：循环拉全页 + 网格缩略图 + 只读接口', (c) => {
  const api = stripComments(read(FE_API))
  const ed = stripComments(read(FE_EDITOR))
  const sort = stripComments(read(FE_SORT))
  c.ok(/fetchPdfPageThumbs/.test(api) && /\/api\/library\/pdf-page-thumbs/.test(api), 'api.ts 缺少 fetchPdfPageThumbs')
  c.ok(/fetchPdfPageThumbs/.test(ed), 'doc-editor 未调用 fetchPdfPageThumbs')
  c.ok(/const PDF_THUMB_BATCH = 6/.test(ed), '单次缩略图张数常量须为 6（3 列 × 2 行）')
  c.ok(/const loadAllPdfPages = async/.test(ed), '缺少页面缩略图加载函数 loadAllPdfPages')
  c.ok(/start_page: start, max_pages: PDF_THUMB_BATCH/.test(ed), '加载需带 start_page + max_pages')
  c.ok(/if \(acc\.length >= total\) break/.test(ed) && /const last = acc\.reduce/.test(ed),
    '页面管理须按批循环拉全（单次接口上限 10 页）')
  c.ok(/PageSortManager/.test(ed) && /className="page-sort-cell"/.test(sort), '页面管理须复用缩略图网格（page-sort-cell）')
  c.ok(/onClick=\{\(\) => void openPageManager\(\)\}/.test(ed), '须由「管理页面」打开页面管理（不再点「删除页」才加载）')
  c.ok(!/先保存一次追加/.test(ed), '旧提示「先保存一次追加…」必须删除')
  c.ok(!/点页码切换勾选/.test(ed), '旧纯文字页码勾选文案必须删除')
})

m.test('D1 台账 D-262 在场', (c) => {
  const dec = read(DECISION)
  c.ok(/^## D-262（2026-12-15）/m.test(dec), '决策台账缺 D-262（2026-12-15）')
})

export default m
