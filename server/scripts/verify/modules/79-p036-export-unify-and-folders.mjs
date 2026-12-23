// 模块 79：P-036 D1/D2 实施锁（统一导出 + 成品文件夹/科目，2026-11-20）
//
// D1：复习本「合成 PDF/Word」退场 → 统一到汇总导出；汇总页四选项（PDF/Word × 含/不含答案）；
//     后端 /api/document/export 支持 format=pdf，委托 PdfService.combine（同一份选题）。
// D2：documents 加 subject_id/subject_scope/folder_id；新建独立 document_folders 表与服务；
//     "综合"用虚拟值（scope=mixed，subject_id=NULL），不建 subjects 行；与 library 不共享。
//
// 本模块锁住：
//   A1 复习本合成入口退场，ids 走缓存传给汇总页；
//   A2 汇总页四选项 + format 参数透传；
//   A3 后端 format=pdf 委托 PdfService，选题与 DOCX 同源；
//   A4 迁移建独立 document_folders + documents 三列 + 三态 CHECK；
//   A5 归档按 source_ids 反查归属，mixed 虚拟、不建 subjects 行；
//   A6 文件夹服务/控制器独立前缀、user_id 隔离、软删提升；
//   A7 回归护栏：判定层未动、library_folders 未动、不宣称效果。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M79', 'P-036 D1/D2 统一导出与成品文件夹（D-109）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

const SUBJECT = 'src/pages/subject/index.tsx'
const SUMMARY = 'src/pages/summary/index.tsx'
const API = 'src/services/api.ts'
const DOC_CTRL = 'server/src/document/document.controller.ts'
const DOC_SVC = 'server/src/document/document.service.ts'
const DOC_TYPES = 'server/src/documents/documents.types.ts'
const DOC_SVC2 = 'server/src/documents/documents.service.ts'
const FOLDER_SVC = 'server/src/documents/document-folder.service.ts'
const FOLDER_CTRL = 'server/src/documents/document-folder.controller.ts'
const MIGRATION = 'migrations/0037_document_folders_and_subject.sql'
const MATCH = 'server/src/shared/question-match.ts'

m.test('A1 复习本合成入口退场，勾选 ids 走缓存传给汇总页', async (c) => {
  const s = read(SUBJECT)
  c.ok(/handleGoSummaryWithSelection/.test(s), '须有「选中后去汇总」处理函数')
  c.ok(cacheHas(s, 'summary:pendingIds'), '须把勾选 ids 写入 summary:pendingIds 缓存')
  c.ok(/label="选中后去汇总"/.test(s), '按钮文案须为「选中后去汇总」')
  c.ok(!/combineToPdf\(/.test(s), '复习本不得再直调 combineToPdf')
  c.ok(!/label="合成PDF\/WORD"/.test(s), '旧「合成PDF/WORD」按钮须退场')
})

m.test('A2 汇总页四选项 + format 参数透传', async (c) => {
  const s = read(SUMMARY)
  c.ok(/cacheGet<string\[\]>\('summary:pendingIds'\)/.test(s), '汇总页须接住 pendingIds')
  c.ok(/cacheDel\('summary:pendingIds'\)/.test(s), 'pendingIds 须一次性消费')
  /**
   * P-039 R1（2026-11-20 思傅拍板）：4 颗并列按钮层级打架 ⇒ 改成「用途 × 格式」两段选择
   * + 1 个主 CTA。原断言数的是 `handleExport('pdf', true)` 这类**字面调用次数**，
   * 形状一变就假失败。改为锁**行为契约**（强度不降）：
   *   ① 两个维度各有独立 state 且绑定到各自 SegmentedTabs（不是一处 state 复用）；
   *   ② 选项齐全（练习卷/答疑解惑 × PDF/Word）；
   *   ③ 唯一调用点仍在，参数确实取自这两个 state，format 与答案开关都不丢。
   * 任何人把四颗按钮塞回来、或让某个维度失效，都会在这几条里掉下来。
   */
  c.ok((s.match(/<SegmentedTabs/g) || []).length >= 2, '须有「用途」「格式」两段选择')
  c.ok(/useState<'practice' \| 'answer'>/.test(s), '用途须有独立 state')
  c.ok(/useState<'pdf' \| 'docx'>/.test(s), '格式须有独立 state')
  c.ok(/value=\{exportPurpose\}/.test(s) && /value=\{exportFormat\}/.test(s), '两段选择须各自绑定 state')
  c.ok(
    /value: 'practice',\s*label: '练习卷'/.test(s) && /value: 'answer',\s*label: '答疑解惑'/.test(s),
    '用途须含练习卷/答疑解惑两项',
  )
  c.ok(
    /value: 'pdf',\s*label: 'PDF'/.test(s) && /value: 'docx',\s*label: 'Word'/.test(s),
    '格式须含 PDF/Word 两项',
  )
  c.ok(
    /handleExport\(exportFormat,\s*exportPurpose === 'answer'\)/.test(s),
    '主 CTA 须把 format 与用途同时传给 handleExport',
  )
  c.ok(/format,/.test(s) && /format: 'pdf' \| 'docx'/.test(s), 'handleExport 须透传 format')
  const api = read(API)
  c.ok(/format\?: 'pdf' \| 'docx'/.test(api), 'ExportParams 须有 format 字段')
})

m.test('A3 后端 format=pdf 委托 PdfService，选题与 DOCX 同源', async (c) => {
  const ctrl = read(DOC_CTRL)
  c.ok(/format === 'pdf'/.test(ctrl), 'controller 须有 PDF 分支')
  c.ok(/pdfService\.combine\(/.test(ctrl), 'PDF 分支须委托 PdfService.combine（零新 PDF 代码）')
  const svc = read(DOC_SVC)
  c.ok(/async resolveIdsByParams/.test(svc), '须有把条件解析为 ids 的 public 方法')
  c.ok(/await this\.queryRows\(userId, params\)/.test(svc), 'resolveIdsByParams 须与 exportDocx 共用 queryRows')
})

m.test('A4 迁移建独立 document_folders + documents 三列 + 三态 CHECK', async (c) => {
  c.ok(exists(MIGRATION), '须有 0037 迁移')
  const sql = read(MIGRATION)
  c.ok(/create table if not exists document_folders/.test(sql), '须新建 document_folders')
  c.ok(/add column if not exists subject_id/.test(sql), 'documents 须加 subject_id')
  c.ok(/add column if not exists folder_id/.test(sql), 'documents 须加 folder_id')
  c.ok(/add column if not exists subject_scope/.test(sql), 'documents 须加 subject_scope')
  c.ok(/documents_subject_scope_check/.test(sql) && /'single', 'mixed', 'none'/.test(sql), 'subject_scope 须三态 CHECK')
  // 只禁「对 library_folders 的 DDL/DML」；comment 字符串里写"不与 library_folders 共享"是允许的
  c.ok(!/(create|alter|drop|insert\s+into|update|delete\s+from)\s+library_folders/i.test(sql),
    '迁移不得对 library_folders 做任何 DDL/DML（两套独立）')
})

m.test('A5 归档按 source_ids 反查归属，mixed 虚拟、不建 subjects 行', async (c) => {
  const svc = read(DOC_SVC2)
  c.ok(/async resolveSubjectScopeByQuestionIds/.test(svc), '须有学科归属反查方法')
  c.ok(/subjectIds\.size > 1\).*subject_scope: 'mixed'/s.test(svc), '多科目须归 mixed')
  c.ok(/resolveSubjectScopeByQuestionIds\(userId, sourceIds\)/.test(read('server/src/pdf/pdf.service.ts')), 'pdf 归档须写归属')
  const types = read(DOC_TYPES)
  c.ok(/subject_scope\?: 'single' \| 'mixed' \| 'none'/.test(types), '类型须锁三态')
  const sql = read(MIGRATION)
  c.ok(!/insert into subjects/.test(sql), '不得建真实「综合」subjects 行')
})

m.test('A6 文件夹服务/控制器独立前缀、user_id 隔离、软删提升', async (c) => {
  const ctrl = read(FOLDER_CTRL)
  c.ok(/@Controller\('document-folders'\)/.test(ctrl), '须独立 /api/document-folders 前缀')
  c.ok(!/@Controller\('library\/folders'\)/.test(ctrl), '不得复用资料库文件夹前缀')
  const svc = read(FOLDER_SVC)
  const core = read('server/src/shared/folder-service.core.ts')
  c.ok(/const TABLE = 'document_folders'/.test(svc), '服务须指向 document_folders')
  c.ok(svc.includes('DocumentFolderService extends FolderServiceCore<DocumentFolder>') && svc.includes('table: TABLE') && svc.includes("docsTable: DOCS"),
    'D-312：薄入口须把 document_folders / documents 注入泛型核心（两套表仍独立）')
  c.ok(/\.eq\('user_id', userId\)/.test(core), '查询须带 user_id 隔离（D-312 起在 shared/folder-service.core.ts）')
  c.ok(/deleted_at/.test(core) && /promoted_docs/.test(core), '删除须提升成品，不删文件（core 保留 D-156 物理删除）')
})

m.test('A7 回归护栏：判定层/library 未动、不宣称效果', async (c) => {
  c.ok(exists(MATCH), '判定层文件须仍在')
  c.ok(/P0/.test(read(MATCH)) || /LONG_ANCHOR|longAnchor/.test(read(MATCH)), '判定层内容未被替换')
  const api = read(API)
  c.ok(/fetchDocumentFolders/.test(api) && /moveDocumentToFolder/.test(api), '成品文件夹 API 须存在')
  const summary = read(SUMMARY)
  c.ok(!/提高成绩|一定记住|科学最优|疗效|保证提升/.test(summary), '面客文案不得承诺效果')
})

/** 文本里是否出现某缓存 key（避免因引号写法变化而漏检） */
function cacheHas(s, key) {
  return s.includes(`'${key}'`) || s.includes(`"${key}"`)
}

export default m
