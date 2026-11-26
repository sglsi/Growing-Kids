// 模块 88：D-122 / P-042 资料文件内容编辑（PDF 加删页 + Word 保真改写）
//
// 绑定思傅 2026-11-21 两轮拍板：① PDF+Word OOXML 保真 ② 应用内剪贴板
// ③ 追加末尾+可拖拽调序 ④ 覆盖原文件 ⑤ 段落+图片分栏 ⑥ 整段复制+光标处粘贴
// ⑦ 导出产物 documents 也纳入。锁住写回链路的 user_id 隔离、fail-closed、
//    OOXML 最小改动（保真）、以及判定层/排程未动。
//   运行时行为（页数增减、XML 节点变化）由离线实证脚本 ide/临时测试覆盖；
//   本模块锁"契约串存在且未被简化掉"，与 M51/M86 同风格。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M88', 'D-122 资料文件内容编辑')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 PDF 编辑纯函数：load→追加/删页→save，删空拒绝', async (c) => {
  const s = read('server/src/pdf/edit-pdf.ts')
  c.ok(/PDFDocument\.load\(original\)/.test(s), '必须 load 既有 PDF（保真原页），不是 create 新档')
  c.ok(/pdf\.removePage\(idx\)/.test(s), '删除页须 removePage')
  c.ok(/pdf\.addPage\(\[A4_PT\.width, A4_PT\.height\]\)/.test(s), '追加图须画成 A4 新页')
  c.ok(/beforePages - unique\.length < 1/.test(s), '至少保留 1 页（删空拒绝）')
  c.ok(/MAX_EDIT_PAGES = 200/.test(s), '须有页数上限')
})

m.test('C2 Word OOXML 保真：jszip 最小改动，不整份重建', async (c) => {
  const s = read('server/src/document/ooxml-docx-edit.ts')
  c.ok(/import JSZip from 'jszip'/.test(s), '须用 jszip 解/打包 docx')
  c.ok(/word\/document\.xml/.test(s) && /word\/_rels\/document\.xml\.rels/.test(s), '须处理正文 XML 与关系表')
  c.ok(/replaceParagraphText/.test(s), '改字须只替换 w:t 节点（保留样式）')
  c.ok(/removeDrawingByRId/.test(s) && /removeRelById/.test(s), '删图须同步删 drawing 节点 + rel')
  c.ok(/ensureContentType/.test(s), '加图须同步 Content_Types')
  c.ok(/parseDocxStructure/.test(s), '须有只读结构解析供前端渲染')
  c.ok(!/new Document\(/.test(s), '不得用 docx 库整份重建（会丢样式，违背保真拍板）')
})

m.test('C3 写回链路：user_id 隔离 + 行数校验 + fail-closed', async (c) => {
  const lib = read('server/src/library/library.service.ts')
  const doc = read('server/src/documents/documents.service.ts')
  c.ok(/async getForEdit\(userId/.test(lib) && /async getForEdit\(userId/.test(doc), 'library 与 documents 都要有编辑专用读（隔离）')
  c.ok(/async updateFile\(\s*userId/.test(lib) && /async updateFile\(\s*userId/.test(doc), '两表都要有内容写回（替换 file_key）')
  const up = lib.slice(lib.indexOf('async updateFile('))
  c.ok(/\.eq\('user_id', userId\)/.test(up.slice(0, 900)), '写回必须 user_id 隔离')
  c.ok(/\.select\('id'\)[\s\S]{0,120}maybeSingle\(\)/.test(up.slice(0, 900)), '写回必须行数校验')
  const fe = read('server/src/library/library-file-edit.service.ts')
  c.ok(/fail-closed/.test(fe), 'fail-closed 契约须留档')
  c.ok(/OBJECT_KEY_RE\.test\(key\)/.test(fe), '图片 key 须白名单校验')
})

m.test('C4 端点与前端：PDF/docx 端点、剪贴板、两个入口', async (c) => {
  const ctl = read('server/src/library/library.controller.ts')
  for (const ep of ['edit-pdf', 'docx-structure', 'edit-docx']) {
    c.ok(ctl.includes(`'${ep}'`), `缺少后端端点 ${ep}`)
  }
  const api = read('src/services/api.ts')
  for (const fn of ['editPdfFile', 'fetchDocxStructure', 'editDocxFile']) {
    c.ok(api.includes(fn), `缺少前端 API ${fn}`)
  }
  const clip = read('src/lib/doc-clipboard.ts')
  c.ok(/kind: 'text'/.test(clip) && /kind: 'image'/.test(clip), '应用内剪贴板须支持文字与图片')
  c.ok(!/getClipboardData/.test(read('src/pages/doc-editor/index.tsx')), '不得调用微信读不到的系统剪贴板')
  const editor = read('src/pages/doc-editor/index.tsx')
  c.ok(/useCaret/.test(editor), '文字编辑须用光标庇护所（光标处粘贴）')
  c.ok(/Taro\.navigateTo/.test(read('src/pages/library/index.tsx')) && /Taro\.navigateTo/.test(read('src/pages/subject/index.tsx')), '资料库与导出产物都要有编辑入口')
})

m.test('C5 边界：判定层/排程/导出口径未动', async (c) => {
  c.ok(/LEAN_INTERVALS = \[7, 28\]/.test(read('server/src/timeline/review.ts')), '排程间隔常量未动')
  c.ok(/in_review_book/.test(read('server/src/document/document.service.ts')), '汇总导出口径未动')
  c.ok(fs.existsSync(path.join(ROOT, 'server/src/shared/question-match.ts')), '判定层文件仍在')
  c.ok(/jszip/.test(read('server/package.json')), '新增 jszip 依赖须进 server/package.json')
})

export default m
