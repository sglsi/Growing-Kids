// 模块 223：D-312 服务端文件夹服务与编辑归属收口（FolderServiceCore + doc-edit-owner）（P-151）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   按《模块化差距排查分析报告-20261223》整改顺序第 5 项「服务端文件夹服务」实施：
//   library/document 两套文件夹服务 78% 逐字同、两编辑服务 loadOwner/writeBack 逐字同。
//   按 §零 P0-3 / §4.3 P0-3：以 library-folder 为基准，两套表仍独立，只共用实现。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 folder-service.core 契约：每链 user_id 隔离 / UGC tag 由入口注入 / 防成环 MAX_DEPTH=32 /
//      同级重名 / 去 NUL ≤60 / root→null / D-156 先提升后物理删除 + select('id') / 不删 docsTable /
//      docNotFound 文案
//   A2 两薄入口差异保留：表名 / 关联表 / tag / 日志前缀 / 名词 / 不存在文案；保留拍板注释；
//      控制器路由 / module providers / library.assertFolder 不动；薄入口无 from / 无本地 normalize
//   A3 doc-edit-owner 与两编辑服务：getForEdit 按 source 分表 / updateFile 分表写回；
//      两服务无本地 OBJECT_KEY_RE/loadOwner/writeBack/Source；file-edit 保留 D-263 分支与只读缩略图
//   B1 旧门禁与隔离扫描：M52/M79/M116/M128/M176 含 D-312 并指向共享模块；
//      check-isolation 支持 this.cfg 注入表仍校验 user_id
//   C1 文档闭环：P-151 / 台账 D-312 / 报告 / 规则 02 / MEMORY / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M223', 'D-312 服务端文件夹服务与编辑归属收口（FolderServiceCore + doc-edit-owner，P-151）')

const ROOT = path.resolve(process.cwd(), '..')
const CORE = 'server/src/shared/folder-service.core.ts'
const LF = 'server/src/library/library-folder.service.ts'
const DF = 'server/src/documents/document-folder.service.ts'
const OWNER = 'server/src/library/doc-edit-owner.ts'
const DOCX = 'server/src/library/library-docx-edit.service.ts'
const FILE = 'server/src/library/library-file-edit.service.ts'
const ISOL = 'server/scripts/check-isolation.mjs'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const exists = (f) => fs.existsSync(path.join(ROOT, f))
const stripComments = (s) => s.replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '').replace(/^[ \t]*\/\/[^\n]*$/gm, '')

m.test('A1 folder-service.core 契约：隔离 / UGC / 防成环 / 提升后物理删除 / 文案与规范化', (c) => {
  c.ok(exists(CORE), 'server/src/shared/folder-service.core.ts 缺失')
  const raw = read(CORE)
  const s = stripComments(raw)
  c.ok(/export interface FolderRow\b/.test(s) && /export interface FolderServiceConfig\b/.test(s),
    '须导出 FolderRow 与 FolderServiceConfig')
  c.ok(/export class FolderServiceCore<T extends FolderRow>/.test(s), '须导出泛型 FolderServiceCore<T>')
  for (const key of ['table: string', 'docsTable: string', 'ugcCreateTag: string', 'ugcRenameTag: string', 'logPrefix: string', 'docsNoun: string', 'docNotFound: string']) {
    c.ok(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(s), `FolderServiceConfig 缺少 ${key}`)
  }
  for (const method of ['async list(', 'private async owned(', 'async create(', 'async rename(', 'async move(', 'async remove(', 'async moveDoc(', 'async assertFolder(']) {
    c.ok(s.includes(method), `FolderServiceCore 缺少 ${method}`)
  }
  // 隔离：每条 from 链都必须带 .eq('user_id', userId)（check-isolation 亦按注入表继续校验）
  const froms = (s.match(/\.from\(/g) || []).length
  const eqUser = (s.match(/\.eq\('user_id', userId\)/g) || []).length
  // 唯一例外：create 的 insert 链（隔离靠 payload.user_id，check-isolation 同口径豁免）
  const inserts = (s.match(/\.from\(this\.cfg\.table\)\s*\.insert\(/g) || []).length
  c.ok(inserts === 1 && eqUser >= froms - inserts, `除 insert 外每条查询链都要 .eq('user_id', userId)（from=${froms}, insert=${inserts}, eq=${eqUser}）`)
  c.ok((s.match(/\.from\(this\.cfg\.(?:table|docsTable)\)/g) || []).length === froms,
    '所有 .from 须走 this.cfg.table / this.cfg.docsTable（表名由薄入口注入，不写死单表）')
  // UGC 守卫：tag 由入口注入
  c.ok(/await this\.ugc\.assertAllowed\(userId, \[name\], \{ scene: 1, tag: this\.cfg\.ugcCreateTag \}\)/.test(s),
    '新建须过 UgcTextGuard 且 tag 取 cfg.ugcCreateTag')
  c.ok(/await this\.ugc\.assertAllowed\(userId, \[name\], \{ scene: 1, tag: this\.cfg\.ugcRenameTag \}\)/.test(s),
    '改名须过 UgcTextGuard 且 tag 取 cfg.ugcRenameTag')
  // 命名规范化与 id 归一
  c.ok(s.includes('/\\u0000/g') && /name\.length > 60/.test(s) && s.includes('文件夹名称不能为空') && s.includes('文件夹名称最多 60 个字符'),
    '文件夹名须去 U+0000、trim、非空 ≤60')
  c.ok(s.includes("v && v !== 'root' ? v : null"), "'root'/空串须归一为 NULL")
  // 防成环
  c.ok(/const MAX_DEPTH = 32/.test(s) && s.includes('不能把文件夹放到它自己的子目录下')
    && s.includes('不能把文件夹放到自己下面') && s.includes('目录层级异常，请检查后重试'),
    '移动须做循环引用检查（MAX_DEPTH=32 + 自引用/子目录/层级异常）')
  c.ok((s.match(/同级已有同名文件夹/g) || []).length >= 2, '新建与改名都要拒同级重名')
  // D-156：先提升子文件夹与资料，再物理删除；只删 folders 表自身一行
  const removeFn = s.slice(s.indexOf('async remove('), s.indexOf('async moveDoc('))
  const iChild = removeFn.indexOf('.update({ parent_id: parentId })')
  const iDoc = removeFn.indexOf('.update({ folder_id: parentId })')
  const iDelete = removeFn.search(/\.from\(this\.cfg\.table\)\s*\.delete\(\)/)
  c.ok(iChild > 0 && iDoc > 0 && iDelete > 0, '删除须先提升子文件夹与资料，再物理删除文件夹行')
  c.ok(iChild < iDelete && iDoc < iDelete, '提升必须发生在物理删除之前（parent_id/folder_id 是 on delete set null）')
  c.ok(removeFn.includes(".select('id')") && raw.includes('promoted_docs') && raw.includes('promoted_folders'),
    '删除须 select(id) 拿回删除行并返回提升数量')
  c.ok(!/\.from\(this\.cfg\.docsTable\)[\s\S]{0,240}\.delete\(\)/.test(removeFn), '⛔ 资料永不随删文件夹被删（只删 folders 表自身一行）')
  c.ok(s.includes(".is('deleted_at', null)"), '查询须过滤 deleted_at is null')
  c.ok(/folder_id[\s\S]{0,40}folderRaw|normalizeId\(folderRaw\)/.test(s) && s.includes('throw new NotFoundException(this.cfg.docNotFound)'),
    'moveDoc 目标资料不存在须用 cfg.docNotFound 文案')
  c.ok(/new Logger\(this\.constructor\.name\)/.test(s), 'logger 须按子类名（保留原日志上下文）')
})

m.test('A2 两薄入口差异保留：表名/关联表/tag/日志前缀/名词/文案 + 拍板注释 + 路由不变', (c) => {
  c.ok(exists(LF) && exists(DF), '两薄入口文件缺失')
  const lf = read(LF)
  const df = read(DF)
  c.ok(/export class LibraryFolderService extends FolderServiceCore<LibraryFolder>/.test(lf),
    'LibraryFolderService 须继承 FolderServiceCore<LibraryFolder>')
  c.ok(/export class DocumentFolderService extends FolderServiceCore<DocumentFolder>/.test(df),
    'DocumentFolderService 须继承 FolderServiceCore<DocumentFolder>')
  for (const [label, s, table, docs, create, rename, prefix, noun, notFound] of [
    ['资料库', lf, 'library_folders', 'library_docs', 'library_folder.create', 'library_folder.rename', 'folders', '资料', '资料不存在'],
    ['成品', df, 'document_folders', 'documents', 'document_folder.create', 'document_folder.rename', 'document-folders', '成品', '成品不存在'],
  ]) {
    c.ok(new RegExp(`const TABLE = '${table}'`).test(s) && new RegExp(`const DOCS = '${docs}'`).test(s),
      `${label}薄入口须注入正确表名（${table}/${docs}）`)
    c.ok(s.includes('table: TABLE') && s.includes('docsTable: DOCS'), `${label}薄入口须把表名传给 core`)
    c.ok(s.includes(`ugcCreateTag: '${create}'`) && s.includes(`ugcRenameTag: '${rename}'`),
      `${label}薄入口须注入正确 UGC tag`)
    c.ok(s.includes(`logPrefix: '${prefix}'`) && s.includes(`docsNoun: '${noun}'`) && s.includes(`docNotFound: '${notFound}'`),
      `${label}薄入口须注入日志前缀 / 名词 / 不存在文案`)
    c.ok(!/\.from\(/.test(stripComments(s)) && !/const MAX_DEPTH/.test(s), `${label}薄入口不得残留查询或层级上限实现`)
  }
  c.ok(lf.includes('不共享') && lf.includes('不交叉引用') && lf.includes('D-156'), '资料库薄入口须保留两套独立与 D-156 说明')
  c.ok(df.includes('不共享') && df.includes('不交叉引用'), '成品薄入口须保留「两套资料系统不共享」拍板注释')
  // 控制器 / 路由 / 模块 / 调用方不动
  c.ok(read('server/src/library/library-folder.controller.ts').includes("@Controller('library/folders')"), '资料库文件夹路由不变')
  const dctl = read('server/src/documents/document-folder.controller.ts')
  c.ok(dctl.includes("@Controller('document-folders')") && dctl.includes("@Patch('docs/:docId')"), '成品文件夹路由与 moveDoc 端点不变')
  const lmod = read('server/src/library/library.module.ts')
  const dmod = read('server/src/documents/documents.module.ts')
  c.ok(lmod.includes('LibraryFolderService') && lmod.includes('LibraryFolderController'), 'LibraryModule 仍注册资料库文件夹')
  c.ok(dmod.includes('DocumentFolderService') && dmod.includes('DocumentFolderController'), 'DocumentsModule 仍注册成品文件夹')
  c.ok(read('server/src/library/library.service.ts').includes('this.folders.assertFolder'), '资料库写入前仍走 assertFolder 归属校验')
})

m.test('A3 doc-edit-owner 契约与两编辑服务接入：分表读写 / 无本地重复 / 业务分支保留', (c) => {
  c.ok(exists(OWNER), 'server/src/library/doc-edit-owner.ts 缺失')
  const o = stripComments(read(OWNER))
  c.ok(o.includes('export const OBJECT_KEY_RE') && o.includes('tmp|blobs|raw') && o.includes('[A-Za-z0-9._/-]+'),
    '须导出 OBJECT_KEY_RE（对象 key 白名单与 D-063 一致）')
  c.ok(/export type EditSource = 'library' \| 'document'/.test(o), '须导出 EditSource')
  c.ok(/export async function loadEditOwner\(/.test(o) && /export async function writeBackEditOwner\(/.test(o),
    '须导出 loadEditOwner / writeBackEditOwner')
  c.ok(/export interface EditOwnerDeps/.test(o) && /library: Pick<LibraryService, 'getForEdit' \| 'updateFile'>/.test(o)
    && /documents: Pick<DocumentsService, 'getForEdit' \| 'updateFile'>/.test(o),
    'EditOwnerDeps 须只依赖两 service 的 getForEdit/updateFile')
  c.ok(/if \(source === 'document'\) \{\s*const d = await deps\.documents\.getForEdit\(userId, id\)\s*return \{ fileKey: d\.file_key, name: d\.title, mime: d\.mime_type \}/.test(o),
    'document 分支须 getForEdit(userId, id) 且取 title')
  c.ok(/const d = await deps\.library\.getForEdit\(userId, id\)\s*return \{ fileKey: d\.file_key, name: d\.name, mime: d\.mime_type \}/.test(o),
    'library 分支须 getForEdit(userId, id) 且取 name')
  c.ok(/deps\.documents\.updateFile\(userId, id, \{ file_key: fileKey, size_bytes: size \}\)/.test(o)
    && /deps\.library\.updateFile\(userId, id, \{ file_key: fileKey, size_bytes: size \}\)/.test(o),
    '写回须按 source 分表调 updateFile（user_id 隔离 + size_bytes）')
  c.ok(!/getSupabaseClient|\.from\(/.test(o), 'doc-edit-owner 不得自己查库（隔离留在两 service 的 getForEdit/updateFile）')

  const docx = read(DOCX)
  const file = read(FILE)
  for (const [label, s] of [['docx', docx], ['file', file]]) {
    const code = stripComments(s)
    c.ok(s.includes("from './doc-edit-owner'"), `${label} 编辑服务须引用 doc-edit-owner`)
    c.ok(/private get ownerDeps\(\) \{\s*return \{ library: this\.library, documents: this\.documents \}/.test(code),
      `${label} 编辑服务须提供 ownerDeps getter`)
    c.ok(/loadEditOwner\(this\.ownerDeps, userId, source, /.test(code), `${label} 编辑服务须调 loadEditOwner(this.ownerDeps, …)`)
    c.ok(/writeBackEditOwner\(this\.ownerDeps, userId, source, /.test(code), `${label} 编辑服务须调 writeBackEditOwner(this.ownerDeps, …)`)
    c.ok(!/const OBJECT_KEY_RE =/.test(s) && !/private async loadOwner/.test(s) && !/private async writeBack/.test(s)
      && !/type Source = 'library' \| 'document'/.test(s),
      `${label} 编辑服务不得再保留本地 OBJECT_KEY_RE / loadOwner / writeBack / Source`)
  }
  c.ok(!/this\.loadOwner\(/.test(docx) && !/this\.loadOwner\(/.test(file) && !/this\.writeBack\(/.test(docx) && !/this\.writeBack\(/.test(file),
    '两服务不得残留 this.loadOwner / this.writeBack 调用')
  // 业务分支保留
  c.ok(docx.includes('extractDocxImageBytes(buf, 100)') && docx.includes('editDocx(buf, resolved)') && /OBJECT_KEY_RE\.test\(key\)/.test(docx),
    'docx 编辑须保留抽图 / 改写 / key 白名单校验')
  c.ok(file.includes("op !== 'append' && op !== 'remove' && op !== 'preset' && op !== 'arrange'"), 'file 编辑须保留 op 白名单')
  c.ok(/op === 'preset' && source === 'library'/.test(file) && /replaceProcessedFile\(userId, body\.doc_id/.test(file)
    && /enqueueOcrIfEnabled\(userId, body\.doc_id\)/.test(file),
    'D-263：资料库批量编辑后清旧文字/OCR 层并重入队须保留')
  c.ok(/if \(!OBJECT_KEY_RE\.test\(raw\.key\)\)/.test(file) && /OBJECT_KEY_RE\.test\(key\)/.test(file),
    'file 编辑须保留 arrange / append 的 key 白名单校验')
  const thumb = file.slice(file.indexOf('async pdfPageThumbs('), file.indexOf('async pdfPageThumbs(') + 9000)
  c.ok(!/writeBack|updateFile|uploadBuffer\(result/.test(thumb), '缩略图接口必须只读（不得写回原 PDF）')
})

m.test('B1 旧门禁与隔离扫描同步：M52/M79/M116/M128/M176 + check-isolation 注入表', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  for (const [f, label, needle] of [
    ['52-library-folders-and-preview.mjs', 'M52', 'folder-service.core'],
    ['79-p036-export-unify-and-folders.mjs', 'M79', 'folder-service.core'],
    ['116-hard-delete-and-prebackup-purge.mjs', 'M116', 'folder-service.core'],
    ['128-p067-word-source-and-caret.mjs', 'M128', 'doc-edit-owner'],
    ['176-d262-pdf-page-thumbs.mjs', 'M176', 'doc-edit-owner'],
  ]) {
    const s = mod(f)
    c.ok(s.includes('D-312') && s.includes(needle), `${label} 须同步 D-312 并指向 ${needle}`)
  }
  const isol = read(ISOL)
  c.ok(isol.includes('D-312') && isol.includes('this\\.(?:cfg|opts)') && isol.includes('注入表'),
    'check-isolation 须识别 .from(this.cfg.*) 注入表并继续按 user_id 校验')
  c.ok(isol.includes('(注入表:'), '注入表须返回占位表名（不加入白名单跳过）')
  c.ok(isol.includes('TABLE_ALLOWLIST') && !/folder/i.test(isol.slice(isol.indexOf('TABLE_ALLOWLIST'), isol.indexOf('FILE_ALLOWLIST'))),
    '⛔ 不得把文件夹表加入白名单来跳过隔离检查')
})

m.test('C1 文档闭环：P-151 / 台账 D-312 / 报告 / 规则 02 / MEMORY / 当日日志', (c) => {
  const proposal = read('docs/design/method/proposals/P-151-服务端文件夹服务与编辑归属收口-D312.md')
  c.ok(proposal.includes('P-151') && proposal.includes('D-312') && proposal.includes('falsifier'),
    '提案 P-151 须含编号/决策号/falsifier')
  c.ok(proposal.includes('L1') && proposal.includes('L2') && proposal.includes('L3'), '提案须含 L1/L2/L3 判据')
  c.ok(proposal.includes('FolderServiceCore') && proposal.includes('doc-edit-owner'), '提案须写明两个共享模块')
  const dec = read('docs/design/method/decision-log.md')
  c.ok(dec.includes('## D-312') && dec.includes('P-151'), '决策台账须登记 D-312（引用 P-151）')
  const report = read('docs/reports/D-312-服务端文件夹服务与编辑归属收口-20261223.md')
  c.ok(report.includes('基准侧核对') && report.includes('M223') && report.includes('未部署生产'),
    '报告须写明基准侧核对、门禁 M223 与未部署生产')
  c.ok(report.includes('FolderServiceCore') && report.includes('doc-edit-owner'), '报告须写明共享模块与薄入口')
  const rule = read('.workbuddy/memory/rules/02-数据红线.md')
  c.ok(rule.includes('D-312') && rule.includes('FolderServiceCore') && rule.includes('doc-edit-owner'),
    '规则 02 须登记 D-312')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(mem.includes('D-312') && mem.includes('FolderServiceCore'), 'MEMORY 须登记 D-312')
  const log = read('.workbuddy/memory/2026-12-23.md')
  c.ok(log.includes('D-312') && log.includes('M223'), '当日日志须记录 D-312 与 M223')
})

export default m
