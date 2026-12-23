// 模块 214：D-301 编辑内容页 PDF 页面管理（合并添加页/删除页，复用多图合成操作，排在批量编辑上方）（P-142）
//
// ── 触发（思傅 2026-12-22）──────────────────────────────────────────────────
//   「资料库中的文件『编辑内容』功能，当前只能在文档末尾增加内容，可将添加页面与删除页面两项功能合并，
//     直接调用多图合成中的操作功能，即能够对页面进行缩略图显示，支持页面的查看、顺序调整、添加、删除等操作；
//     并将该功能放置于图片优化功能上面」
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 纯函数真跑：doc-pages（原始序判定 / arrange 入参映射 / 改动摘要 / 移动 / 同列表比较）
//   A2 后端 arrange：edit-pdf 纯函数真跑（重排+中间插新图页 / 重复页 / 越界 / 空列表拒绝）；
//      library-file-edit.service op 白名单与校验（pages 非空/≤200/新图 ≤20/key 白名单/解码失败）不写回；
//      controller 接收 pages；api.ts 类型同步
//   A3 前端：页面管理组件（网格 / 长按拖拽 / 查看 / 待恢复区 / 添加 / 确定取消）与 doc-editor 接线
//      （loadAllPdfPages 循环拉全 / pickPageImages / arrangeDirty 清过期批量预览 / savePdf 先 arrange）；
//      卡片顺序 页面管理 → 批量编辑，原两块已移除
//   B1 旧门禁同步：M176 / M177 / M194
//   C1 文档闭环：P-142 六栏 / 台账 D-301 / 报告 / 规则 04 / MEMORY / 日志 / 手册 v3.9 / 说明书 md+html / help-content

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M214', 'D-301 编辑内容页 PDF 页面管理合并（P-142）')

const ROOT = path.resolve(process.cwd(), '..')
const DOC_PAGES = 'src/lib/doc-pages.ts'
const MANAGER = 'src/components/page-sort-manager.tsx'
const EDITOR = 'src/pages/doc-editor/index.tsx'
const API = 'src/services/api.ts'
const EDIT_PDF = 'server/src/pdf/edit-pdf.ts'
const EDIT_SVC = 'server/src/library/library-file-edit.service.ts'
const CONTROLLER = 'server/src/library/library.controller.ts'
const HELP = 'src/constants/help-content.ts'
const PROPOSAL = 'docs/design/method/proposals/P-142-编辑内容页PDF页面管理合并添加删除页-D301.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-301-编辑内容页PDF页面管理合并-20261222.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-22.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => {
    const i = l.indexOf('//')
    return i >= 0 ? l.slice(0, i) : l
  })
  .join('\n')
const code = (f) => stripComments(read(f))

const tmpDir = path.join(ROOT, 'server/scripts/verify/.tmp')
const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
function transpile(absFile, outName, rewrites = []) {
  fs.mkdirSync(tmpDir, { recursive: true })
  let js = ts
    .transpileModule(fs.readFileSync(absFile, 'utf8'), {
      compilerOptions: { module: 99, target: 4, isolatedModules: true },
    })
    .outputText
  for (const [a, b] of rewrites) js = js.split(a).join(b)
  const out = path.join(tmpDir, outName)
  fs.writeFileSync(out, js)
  return pathToFileURL(out).href + '?t=' + Date.now()
}

m.test('A1 纯函数真跑：doc-pages 原始序判定 / arrange 入参 / 改动摘要 / 移动 / 列表比较', async (c) => {
  const mod = await import(transpile(path.join(ROOT, DOC_PAGES), 'm214-doc-pages.mjs'))
  const p1 = { id: 'p-1', kind: 'page', page: 1, path: 'u1' }
  const p2 = { id: 'p-2', kind: 'page', page: 2, path: 'u2' }
  const p3 = { id: 'p-3', kind: 'page', page: 3, path: 'u3' }
  const img = { id: 'img-1', kind: 'image', path: 'local.jpg', key: 'tmp/ab/c.jpg' }
  c.eq(mod.MAX_DOC_MANAGE_PAGES, 200, '页面管理上限须与后端 MAX_EDIT_PAGES 一致（200）')
  c.eq(mod.MAX_DOC_ADDED_IMAGES, 20, '一次最多添加 20 张图片（与后端一致）')
  c.ok(mod.isOriginalPageOrder([p1, p2, p3], 3), '原始 1..N 顺序判定为未改动')
  c.ok(!mod.isOriginalPageOrder([p2, p1, p3], 3), '调序后不得判为原始序')
  c.ok(!mod.isOriginalPageOrder([p1, p2], 3), '删页后不得判为原始序')
  c.ok(!mod.isOriginalPageOrder([p1, p2, img, p3], 3), '插入新图后不得判为原始序')
  c.ok(!mod.isOriginalPageOrder([], 0), 'total 无效时保守判为已改动')
  c.eq(JSON.stringify(mod.buildArrangePages([p3, img, p1])), JSON.stringify([{ page: 2 }, { key: 'tmp/ab/c.jpg' }, { page: 0 }]),
    'arrange 入参：原页转 0 基 page、新图转 key，顺序不变')
  let threw = false
  try { mod.buildArrangePages([{ id: 'x', kind: 'image', path: 'x' }]) } catch { threw = true }
  c.ok(threw, '新图缺 key 须抛错（不能静默丢页）')
  const sumDel = mod.summarizePageChanges([p1, p3], 3)
  c.eq(sumDel.deleted, 1, '删 1 页摘要')
  c.eq(sumDel.added, 0, '未加图 added=0')
  c.eq(sumDel.changed, true, '删页 changed=true')
  const sumAdd = mod.summarizePageChanges([p1, img, p2, p3], 3)
  c.eq(sumAdd.added, 1, '加 1 页摘要')
  c.eq(sumAdd.deleted, 0, '未删页 deleted=0')
  c.eq(sumAdd.changed, true, '加页 changed=true')
  const sumRe = mod.summarizePageChanges([p2, p1, p3], 3)
  c.eq(sumRe.reordered, true, '调序摘要 reordered=true')
  c.eq(sumRe.changed, true, '调序 changed=true')
  const sumOrig = mod.summarizePageChanges([p1, p2, p3], 3)
  c.eq(sumOrig.changed, false, '原始序 changed=false')
  c.eq(JSON.stringify(mod.movePageItem([p1, p2, p3], 0, 2).map((x) => x.id)), JSON.stringify(['p-2', 'p-3', 'p-1']),
    'movePageItem 拖动 0→2 顺序正确')
  c.ok(mod.samePageList([p1, p2], [p1, p2]) && !mod.samePageList([p1, p2], [p2, p1]), 'samePageList 判定顺序与成员')
})

m.test('A2 后端 arrange：纯函数真跑 + 服务/控制器/API 静态契约', async (c) => {
  const { PDFDocument } = require(path.join(ROOT, 'server/node_modules/pdf-lib'))
  transpile(path.join(ROOT, 'server/src/pdf/one-image-per-page.ts'), 'm214-one-image-per-page.mjs')
  const ep = await import(transpile(path.join(ROOT, EDIT_PDF), 'm214-edit-pdf.mjs', [
    ["from './one-image-per-page'", "from './m214-one-image-per-page.mjs'"],
  ]))
  c.ok(typeof ep.arrangePdfPages === 'function', 'edit-pdf.ts 须导出 arrangePdfPages')
  c.eq(ep.MAX_EDIT_PAGES, 200, 'MAX_EDIT_PAGES 保持 200')
  const src = await PDFDocument.create()
  src.addPage([100, 100]); src.addPage([200, 200]); src.addPage([300, 300])
  const orig = Buffer.from(await src.save())
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const res = await ep.arrangePdfPages(orig, [
    { page: 2 },
    { image: { buffer: png, isPng: true, width: 1, height: 1 } },
    { page: 0 },
  ])
  const out = await PDFDocument.load(res.bytes)
  c.eq(res.beforePages, 3, 'arrange beforePages 为原页数')
  c.eq(res.afterPages, 3, 'arrange 重排+插新图后页数 = 3')
  c.eq(out.getPageCount(), 3, '成品 PDF 页数正确')
  c.eq(out.getPages().map((p) => Math.round(p.getWidth())).join(','), '300,595,100',
    '成品页序：原第 3 页（300）→ 新图 A4（595）→ 原第 1 页（100）')
  const mustThrow = async (items, label) => {
    let err = null
    try { await ep.arrangePdfPages(orig, items) } catch (e) { err = e }
    c.ok(!!err, label)
  }
  await mustThrow([{ page: 0 }, { page: 0 }], '原页重复须拒绝')
  await mustThrow([{ page: 5 }], '原页越界须拒绝')
  await mustThrow([{ page: 0 }, { page: -1 }], '原页负数须拒绝')
  await mustThrow([], '空页面列表须拒绝（至少保留 1 页）')
  await mustThrow([{ image: { buffer: Buffer.from('bad'), isPng: true, width: 1, height: 1 } }], '无效图片须解码失败拒绝')

  const epSrc = read(EDIT_PDF)
  c.ok(/export async function arrangePdfPages\(/.test(epSrc) && /PDFDocument\.create\(\)/.test(epSrc)
    && /out\.copyPages\(src, \[p\]\)/.test(epSrc) && /if \(seen\.has\(p\)\) throw new Error/.test(epSrc),
    'arrangePdfPages 须新 PDFDocument 逐项 copyPages + 重复页拒绝')
  c.ok(/drawImagePage\(out, it\.image\)/.test(epSrc) && /if \(afterPages < 1\)/.test(epSrc),
    'arrangePdfPages 须按序画 A4 图页并保底 ≥1 页')
  const svc = read(EDIT_SVC)
  c.ok(/import \{[^}]*arrangePdfPages[^}]*MAX_EDIT_PAGES[^}]*\} from '\.\.\/pdf\/edit-pdf'/.test(svc)
    || /arrangePdfPages[\s\S]{0,80}from '\.\.\/pdf\/edit-pdf'/.test(svc),
    'library-file-edit.service 须引入 arrangePdfPages 与 MAX_EDIT_PAGES')
  c.ok(/op !== 'append' && op !== 'remove' && op !== 'preset' && op !== 'arrange'/.test(svc),
    'editPdf op 白名单须加入 arrange')
  c.ok(/if \(op === 'arrange'\) \{/.test(svc) && /if \(!rawPages\.length\) throw new BadRequestException\('请至少保留 1 页'\)/.test(svc),
    'editPdf 须有 arrange 分支并拒绝空页面')
  c.ok(/if \(rawPages\.length > MAX_EDIT_PAGES\)/.test(svc) && /if \(addedImages > 20\)/.test(svc),
    'arrange 须校验总页数 ≤200、新图 ≤20')
  c.ok(/if \(!OBJECT_KEY_RE\.test\(raw\.key\)\)/.test(svc) && /if \(!norm\) throw new BadRequestException/.test(svc),
    'arrange 须校验图片 key 白名单与解码失败拒绝')
  c.ok(/result = await arrangePdfPages\(original, items\)/.test(svc),
    'arrange 须调用 arrangePdfPages 生成新 PDF')
  const svcArrangeBlock = svc.slice(svc.indexOf("if (op === 'arrange') {"), svc.indexOf("} else if (op === 'preset')"))
  c.ok(!/writeBack|uploadBuffer/.test(svcArrangeBlock),
    'arrange 校验/生成阶段不得提前写回（全部成功后才走统一写回）')
  const ctl = read(CONTROLLER)
  c.ok(/pages\?: Array<\{ page\?: number; key\?: string \}>/.test(ctl), 'controller edit-pdf 须接受 pages 入参')
  const api = read(API)
  c.ok(/op: 'append' \| 'remove' \| 'preset' \| 'arrange'/.test(api)
    && /pages\?: Array<\{ page\?: number; key\?: string \}>/.test(api),
    'api.ts editPdfFile 须支持 arrange 与 pages 类型')
})

m.test('A3 前端页面管理组件与编辑页接线：缩略图/查看/调序/添加/删除 + 排在批量编辑上方', (c) => {
  const mgr = code(MANAGER)
  c.ok(/className="page-sort-cell"/.test(mgr) && /width: '30\.66%', marginRight: idx % 3 === 2 \? 0 : '4%'/.test(mgr),
    '页面管理须 3 列缩略图网格（与多图合成同口径）')
  // D-311：量格 / 触摸判定 / 起拖落位抽到共享 useGridDragSort（与资料库多图合成共用）
  const sortHook = code('src/lib/use-grid-drag-sort.ts')
  c.ok(/const measureCells = \(\) => \{[\s\S]{0,180}selectAll\(cfgRef\.current\.selector\)/.test(sortHook)
    && /selector: '\.page-sort-cell'/.test(mgr),
    '须量格子矩形（D-311：共享 useGridDragSort 按 selector=.page-sort-cell 量格）')
  c.ok(/onLongPress=\{\(\) => beginDrag\(idx\)\}/.test(mgr) && /scrollY=\{!dragging\}/.test(mgr)
    && /const updateDragTarget = \(e: unknown\) =>/.test(sortHook)
    && /onMove: \(from, to\) => setPages\(\(prev\) => movePageItem\(prev, from, to\)\)/.test(mgr),
    '须支持长按拖动调序并拖拽期间锁滚动（D-311：onMove 走 movePageItem）')
  c.ok(/Taro\.previewImage\(\{ current: target\.path, urls \}\)/.test(mgr), '点缩略图须可全屏查看（previewImage）')
  c.ok(/已选第 \{dragFrom \+ 1\} 页/.test(mgr) && /↑ 上移/.test(mgr) && /↓ 下移/.test(mgr),
    '选中态须提供 ↑ 上移 / ↓ 下移 兜底')
  c.ok(/removePage\(it\.id\)/.test(mgr) && /restorePage\(it\.id\)/.test(mgr)
    && /已移除 \{removed\.length\} 页/.test(mgr) && /width: 56, height: 56/.test(mgr),
    '✕ 须移入待恢复区并可点回原位（56×56 热区）')
  c.ok(/const handleAdd = async \(\) => \{/.test(mgr) && /await onAddImages\(room\)/.test(mgr) && /＋ 添加/.test(mgr),
    '须有「＋ 添加」按钮并调用父层选图上传')
  c.ok(/pointerEvents: 'none'/.test(mgr) && /zIndex: 150/.test(mgr), '拖拽跟手浮层须纯视觉不挡手势')
  c.ok(/确定（\{pages\.length\} 页）/.test(mgr) && /onCancel/.test(mgr) && /onConfirm\(pages, removed\)/.test(mgr),
    '底部须有确定（N 页）/取消，并由父层落盘')
  c.ok(/textarea|<Textarea/.test(mgr) === false && /setPages\(\(prev\) => \[\.\.\.prev, \.\.\.picked\]/.test(mgr),
    '添加的新页须接到列表末尾（可再拖动调序）')

  const ed = code(EDITOR)
  c.ok(/import PageSortManager from '@\/components\/page-sort-manager'/.test(ed)
    && /<PageSortManager[\s\S]{0,220}onAddImages=\{pickPageImages\}/.test(ed),
    '编辑页须接入页面管理全屏层')
  c.ok(/const loadAllPdfPages = async \(\): Promise<boolean> => \{/.test(ed)
    && /const r = await fetchPdfPageThumbs\(\{[\s\S]{0,120}start_page: start, max_pages: PDF_THUMB_BATCH/.test(ed)
    && /if \(acc\.length >= total\) break/.test(ed),
    '须按批循环 fetchPdfPageThumbs 拉全页面缩略图')
  c.ok(/if \(total > MAX_DOC_MANAGE_PAGES\)/.test(ed), '页数超过 200 上限须报错')
  c.ok(/const pickPageImages = async \(maxCount: number\): Promise<ManagedPage\[\]>/.test(ed)
    && /sizeType: \['original'\]/.test(ed) && /purpose: 'temp'/.test(ed) && /kind: 'image'/.test(ed),
    '添加图片须走原图 + purpose:temp 上传并返回 image 页面项')
  c.ok(/const handlePageManagerConfirm = \(nextPages: ManagedPage\[\], nextRemoved: RemovedManagedPage\[\]\) => \{/.test(ed)
    && /if \(changed && \(batchPreset !== null \|\| batchHistory\.length > 0 \|\| currentBatch\)\)/.test(ed)
    && /flash\('页面已调整，批量编辑需重新预览'\)/.test(ed),
    '页面变动须清掉过期批量预览快照')
  c.ok(/const arrangeDirty = pagesReady && !isOriginalPageOrder\(pageItems, pageTotal\)/.test(ed)
    && /if \(arrangeDirty\) \{[\s\S]{0,120}flash\('页面已调整：请先保存页面改动，再预览批量编辑'\)/.test(ed),
    '页面有未保存调整时须禁用批量预览并提示先保存')
  c.ok(/const pages = buildArrangePages\(pageItems\)/.test(ed)
    && /editPdfFile\(\{ source, doc_id: docId, op: 'arrange', pages \}\)/.test(ed),
    '保存须先走 edit-pdf op=arrange 写回最终页序')
  c.ok(/if \(arrangeChanged && batchPreset\)/.test(ed) && /op: 'preset', preset: batchPreset/.test(ed),
    '页面调整与批量编辑不得混存；preset 仍走 edit-pdf op=preset')
  c.ok(/const openPageManager = async \(\) => \{[\s\S]{0,160}if \(pagesReady\) \{ setManagerOpen\(true\); return \}/.test(ed),
    '页面管理已加载时重开不再重复请求')
  // 卡片顺序与旧块移除
  const iPage = ed.indexOf('页面管理</Text>')
  const iBatch = ed.indexOf('批量编辑</Text>')
  c.ok(iPage > 0 && iBatch > iPage, '编辑页顺序必须是：页面管理（第一块，位于图片优化/批量编辑之上）')
  c.ok(!/添加图片到末尾<\/Text>/.test(ed) && !/>删除页<\/Text>/.test(ed),
    '旧「添加图片到末尾」「删除页」两块必须已合并移除')
  c.ok(!/const loadPdfThumbs = async/.test(ed) && !/toggleRemovePage/.test(ed) && !/removedPages/.test(ed),
    '旧删除页状态/函数须清理（不再保留两套页操作）')
  c.ok(/const chooseImages = async \(\) => \{/.test(ed) && /chooseImages\(\)/.test(ed),
    'Word 选图入口保留且不再带 pdf 目标')
})

m.test('B1 旧门禁同步：M176 / M177 / M194', (c) => {
  const readMod = (id) => read(`server/scripts/verify/modules/${id}`)
  const m176 = readMod('176-d262-pdf-page-thumbs.mjs')
  c.ok(m176.includes('D-301') && m176.includes('loadAllPdfPages') && m176.includes('page-sort-cell') && !m176.includes('缺少 loadPdfThumbs'),
    'M176 C1 须按 D-301 修订（页面管理循环拉全缩略图）')
  const m177 = readMod('177-d263-batch-edit-redesign.mjs')
  c.ok(m177.includes('D-301') && m177.includes("op: 'arrange'") && m177.includes('页面管理 → 批量编辑'),
    'M177 C1 须按 D-301 修订（顺序与 arrange）')
  const m194 = readMod('194-d280-preview-tap-zoom-single-page-edit.mjs')
  c.ok(m194.includes('D-301') && m194.includes('arrangeChanged') && m194.includes('buildArrangePages'),
    'M194 B2 须按 D-301 修订（移除旧 removedPages 断言，改为页面变动清批量预览）')
})

m.test('C1 文档闭环：P-142 六栏 / 台账 D-301 / 报告 / 规则 04 / MEMORY / 日志 / 手册 v3.9 / 说明书 / help-content', (c) => {
  const p = read(PROPOSAL)
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-142 须含六栏「${h}」`)
  }
  c.ok(/T（数据\/类型）[\s\S]*D（依赖）[\s\S]*X（执行）/.test(p), 'P-142 ④ 须写 T/D/X 算子')
  c.ok(p.includes('M214'), 'P-142 须引用 M214')
  c.ok(read(DECISION).includes('## D-301') && read(DECISION).includes('P-142'), 'decision-log 须记 D-301（P-142）')
  const rep = read(REPORT)
  c.ok(rep.includes('D-301') && rep.includes('arrangePdfPages') && rep.includes('page-sort-manager') && rep.includes("op='arrange'"),
    '报告须写明 D-301 实现要点')
  const rule = read(RULE04)
  c.ok(rule.includes('D-301') && rule.includes('arrangePdfPages') && rule.includes('page-sort-manager'),
    '规则 04 须记 D-301 与 arrangePdfPages / page-sort-manager')
  c.ok(read(MEMORY).includes('D-301'), 'MEMORY 须记 D-301')
  c.ok(read(LOG).includes('D-301'), '当日日志须记 D-301')
  const help = read(HELP)
  c.ok(help.includes('页面管理') && help.includes('长按拖动调页序') && !help.includes('可批量编辑、加图到末尾、删页'),
    '学习手册 library 任务须改为页面管理口径')
  const srs = read(SRS03)
  c.ok(/v3\.9/.test(srs) && srs.includes('D-301') && srs.includes('页面管理') && srs.includes('待恢复区'),
    'GK-SRS-03 须升版 v3.9 并写明页面管理 / 待恢复区')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('8.8 编辑内容：PDF（页面管理 / 批量编辑）') && s.includes('管理页面') && s.includes('待恢复区')
      && s.includes('D-301') && s.includes('长按'), `${label} 须写 D-301 页面管理（缩略图/调序/待恢复区）`)
    c.ok(!s.includes('添加图片到末尾</strong>') && !s.includes('点「<strong>删除页</strong>」加载页面缩略图'),
      `${label} 不得再保留旧「添加图片到末尾 / 删除页」操作文案`)
  }
})

export default m
