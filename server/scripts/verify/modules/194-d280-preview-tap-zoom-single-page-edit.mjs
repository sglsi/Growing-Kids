// 模块 194：D-280 —— 预览效果支持点开图片放大查看 + 对单页文档做图片操作（旋转/裁剪/调整）并写回最终 PDF（P-121）
//
// ── 触发（思傅 2026-12-18）─────────────────────────────────────────────────────
//   「预览效果支持点开图片放大操作，并支持对其中的单页文档进行图片的各种操作功能」
//   指定两处都要：① 资料库多选图片「处理并合成 PDF」弹层的合成预览（前 5 页）；
//                ② 编辑 PDF 页「批量编辑 → 预览效果」（前 5 页）。
//
// ── 方案要点 ─────────────────────────────────────────────────────────────────
//   A 后端：`page_keys` 覆盖单页（0 基页序 → 已上传成品页 key，purpose=temp）——
//     · `parsePageOverrides` 纯函数校验（index 在页数内、不重复、key 走对象白名单）
//     · `library-process`（images）与 `edit-pdf`（op=preset）都支持；覆盖页不再套 preset，其余页照旧
//     · 覆盖页是「预览渲染出的整页成品」，`fullBleed` 铺满 A4（避免二次缩边/双白边）
//     · 预览渲染尺度提到成品同尺度（PDF_RENDER_SCALE）——手动调整页可直接进成品 PDF
//   B 前端：共享 `PagePreviewViewer`（放大/左转90°/右转90°/裁剪/调整=完整 ImageEditor），
//     BatchProcessSheet 与 doc-editor 预览缩略图可点开、记录 editedPath、提交时上传并带 page_keys
//   C 边界：不改像素算法/预设参数/判定层；未调整的页逐字节不变
//
// ── 锁什么 ────────────────────────────────────────────────────────────────────
//   A1 page-overrides 纯函数：零依赖、合法/非法行为
//   A2 layoutOneImagePage：普通页留边距、fullBleed 铺满 A4
//   A3 后端接线：批处理 / PDF 编辑 / 预览尺度 / 任务参数类型
//   B1 查看器：五个工具齐全、ImageEditor 按 cropOnly 切换、放大只读
//   B2 两处接入：缩略图可点、editedPath 回写、上传 purpose=temp、page_keys 透传（编辑页含删页位移）
//   C1 台账：P-121 / D-280 / 规则 04 / MEMORY / SRS-03 / 说明书

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M194', 'D-280 预览点开放大与单页调整写回最终 PDF')

const ROOT = path.resolve(process.cwd(), '..')
const SRV = 'server/src/library/library-batch-process.service.ts'
const EDIT_SVC = 'server/src/library/library-file-edit.service.ts'
const CTRL = 'server/src/library/library.controller.ts'
const JTYPES = 'server/src/jobs/jobs.types.ts'
const OVERRIDES = 'server/src/library/page-overrides.ts'
const ONE_PAGE = 'server/src/pdf/one-image-per-page.ts'
const NORMALIZE = 'server/src/pdf/image-normalize.ts'
const VIEWER = 'src/components/page-preview-viewer.tsx'
const SHEET = 'src/components/batch-process-sheet.tsx'
const EDITOR = 'src/pages/doc-editor/index.tsx'
const LIB = 'src/pages/library/index.tsx'
const API = 'src/services/api.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-121-预览效果点开放大与单页图片调整写回-D280.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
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

/** 把纯 TS 模块转到 server 下便于解析 server/node_modules 依赖 */
async function loadTs(rel, tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(rel), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const dir = path.join(ROOT, 'server/scripts/verify/.tmp')
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `verify-${tag}.mjs`)
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 page-overrides 纯函数：零依赖；page_keys 合法/非法判定', async (c) => {
  c.ok(fs.existsSync(path.join(ROOT, OVERRIDES)), `缺少 ${OVERRIDES}`)
  const s = code(OVERRIDES)
  c.ok(!/^\s*import\s/m.test(s), 'page-overrides 必须零依赖（Node 单编直跑契约）')
  c.ok(/export const OVERRIDE_KEY_RE = \/\^\(\?:tmp\|blobs\|raw\)/.test(s), '对象 key 白名单须只收 tmp/blobs/raw')

  const mod = await loadTs(OVERRIDES, 'm194-overrides')
  const { parsePageOverrides } = mod
  c.ok(typeof parsePageOverrides === 'function', '缺少 parsePageOverrides')

  // 未传 = 没有手动调整页（合法）
  for (const empty of [undefined, null, []]) {
    const r = parsePageOverrides(empty, 5)
    c.ok(r.ok === true && r.keys.size === 0, '未传/空数组须返回空表（全部按预设处理）')
  }
  const ok = parsePageOverrides([
    { index: 0, key: 'tmp/ab/hash.jpg' },
    { index: 4, key: 'blobs/cd/ef/page.png' },
  ], 5)
  c.ok(ok.ok === true && ok.keys.size === 2 && ok.keys.get(0) === 'tmp/ab/hash.jpg' && ok.keys.get(4) === 'blobs/cd/ef/page.png',
    '合法 page_keys 须按 0 基页序映射到 key')

  const bad = [
    ['不是数组', 'x', 5],
    ['页码越界（负）', [{ index: -1, key: 'tmp/a/b.jpg' }], 5],
    ['页码越界（=页数）', [{ index: 5, key: 'tmp/a/b.jpg' }], 5],
    ['页码非整数', [{ index: 1.5, key: 'tmp/a/b.jpg' }], 5],
    ['重复页', [{ index: 1, key: 'tmp/a/b.jpg' }, { index: 1, key: 'tmp/a/c.jpg' }], 5],
    ['key 空', [{ index: 1, key: '' }], 5],
    ['key 非对象白名单（http）', [{ index: 1, key: 'https://x/y.jpg' }], 5],
    ['key 路径穿越', [{ index: 1, key: 'tmp/a/../../etc/passwd' }], 5],
    ['非对象项', ['tmp/a/b.jpg'], 5],
  ]
  for (const [name, raw, n] of bad) {
    const r = parsePageOverrides(raw, n)
    c.ok(r.ok === false && typeof r.error === 'string' && r.error.length > 0, `非法输入须整体拒绝：${name}`)
  }
  const tooMany = Array.from({ length: 21 }, (_, i) => ({ index: i, key: `tmp/a/${i}.jpg` }))
  c.ok(parsePageOverrides(tooMany, 20, 20).ok === false, '超过上限（20）须拒绝')
  c.ok(/index/.test(parsePageOverrides('x', 5).error) || /数组/.test(parsePageOverrides('x', 5).error),
    '错误信息须可读')
})

m.test('A2 layoutOneImagePage：普通图页边距内、fullBleed 铺满 A4', async (c) => {
  const mod = await loadTs(ONE_PAGE, 'm194-layout')
  const { layoutOneImagePage, A4_PT, PAGE_MARGIN } = mod
  c.ok(typeof layoutOneImagePage === 'function', '缺少 layoutOneImagePage')
  const near = (a, b) => Math.abs(a - b) < 0.05

  const n = layoutOneImagePage(100, 100, false)
  c.ok(near(n.w, 100 * Math.min((A4_PT.width - PAGE_MARGIN * 2) / 100, (A4_PT.height - PAGE_MARGIN * 2) / 100)),
    '普通图须等比放进页边距内（D-063 口径不变）')
  c.ok(n.w < A4_PT.width && n.h < A4_PT.height, '普通图不得铺满整页')

  const f = layoutOneImagePage(100, 100, true)
  c.ok(near(f.w, 595.28) && near(f.h, 595.28), 'fullBleed 须按整张 A4 宽高等比铺满')

  // 预览渲染页是 A4 比例（1488×2105）：整页成品等比 contain 到整张 A4（短边触边，不拉伸、不二次缩边）
  const page = layoutOneImagePage(1488, 2105, true)
  c.ok(page.w <= A4_PT.width + 0.01 && page.h <= A4_PT.height + 0.01, '整页成品不得超出 A4')
  c.ok(Math.abs(Math.max(page.w / A4_PT.width, page.h / A4_PT.height) - 1) < 0.01,
    'A4 比例整页成品须铺满整张 A4（至少一边触边，避免二次缩边）')
  c.ok(page.w > A4_PT.width - 1 && page.h > A4_PT.height - 1, '整页成品两侧都接近 A4 尺寸（1pt 内）')
  const normalPage = layoutOneImagePage(1488, 2105, false)
  c.ok(normalPage.w < A4_PT.width - 60, '普通图仍留 34pt 页边距')

  const src = code(ONE_PAGE)
  c.ok(/layoutOneImagePage\(iw, ih, s\.fullBleed === true\)/.test(src), 'buildOneImagePerPagePdf 须按 fullBleed 落位')
  const norm = code(NORMALIZE)
  c.ok(/fullBleed\?: boolean/.test(norm), 'NormalizedImage 须带可选 fullBleed 标记')
})

m.test('A3 后端接线：任务/编辑接口接受 page_keys，覆盖页不再套 preset，预览与成品同尺度', (c) => {
  const svc = code(SRV)
  c.ok(/import \{ parsePageOverrides \} from '\.\/page-overrides'/.test(svc), '批处理服务须使用 page-overrides 纯函数')
  c.ok(/export const PDF_RENDER_SCALE = Number\(process\.env\.LIBRARY_PROCESS_PDF_SCALE \?\? 2\.5\)/.test(svc),
    'PDF_RENDER_SCALE 须导出（与预览同尺度复用）')
  c.ok(/requirePageOverrides\(rawPageKeys, docs\.length\)/.test(svc), 'processImages 须校验 page_keys（0 基页序）')
  c.ok(/const overrideKey = overrides\.get\(i\)/.test(svc) && /images\.push\(await readOverrideImage\(this\.storage, overrideKey, `第\$\{i \+ 1\}页`\)\)/.test(svc),
    '覆盖页须直接取成品图（不再套 preset）')
  const pi = svc.indexOf('private async processImages(')
  const po = svc.slice(pi)
  c.ok(po.indexOf('if (overrideKey)') > 0 && po.indexOf('if (overrideKey)') < po.indexOf('processOneImage(buf, preset, doc.name)'),
    '覆盖分支须在预设处理之前（覆盖页跳过 preset）')
  c.ok(/raw\?\.page_keys/.test(svc), 'process() 须把 page_keys 传入 processImages')
  c.ok(/export async function readOverrideImage\([\s\S]{0,400}fullBleed: true/.test(svc),
    '覆盖页读取后须标记 fullBleed（铺满 A4）')
  c.ok(/imageQuality: 92,\n\s*\/\/ D-280：预览页与成品页同尺度（PDF_RENDER_SCALE）/.test(svc) || /imageQuality: 92[\s\S]{0,160}scale: PDF_RENDER_SCALE/.test(svc),
    '合成预览渲染须改到成品同尺度（否则手动调整页打印发虚）')
  c.ok(/const override = overrides\?\.get\(p\.index\)/.test(svc) && /images\.push\(\{ \.\.\.override, fullBleed: true \}\)/.test(svc),
    'buildPresetPdfFromSource 须支持单页覆盖并铺满 A4')
  c.ok(/await processRenderedPage\(rawPage, preset, `第\$\{p\.index \+ 1\}页`\)/.test(svc),
    '未覆盖的页仍须走 processRenderedPage + preset（逐字节不变）')

  const jtRaw = read(JTYPES)
  c.ok(/page_keys\?: Array<\{ index: number; key: string \}>/.test(code(JTYPES)), 'LibraryProcessJobParams 须新增 page_keys')
  const jtSeg = jtRaw.slice(jtRaw.indexOf('export interface LibraryProcessJobParams'), jtRaw.indexOf('export interface LibraryProcessJobParams') + 1600)
  c.ok(/D-280/.test(jtSeg) && /page_keys/.test(jtSeg), '任务参数类型须注明 D-280（page_keys 覆盖页口径）')

  const ctl = code(CTRL)
  c.ok(/page_keys\?: Array<\{ index: number; key: string \}>/.test(ctl), 'edit-pdf 控制器 Body 类型须接受 page_keys')

  const ed = code(EDIT_SVC)
  c.ok(/parsePageOverrides\(body\.page_keys, totalPages, MAX_PROCESS_PAGES\)/.test(ed), 'editPdf preset 须校验 page_keys')
  c.ok(/buildPresetPdfFromSource\(original, preset, totalPages, overrides\)/.test(ed), '手动调整页须传入 buildPresetPdfFromSource')
  c.ok(/if \(!parsed\.ok\) throw new BadRequestException\(parsed\.error\)/.test(ed), '非法 page_keys 须 400 拒绝（fail-closed）')
  c.ok(/imageQuality: preset \? 92 : 82/.test(ed) && /scale: preset \? PDF_RENDER_SCALE : 1\.4/.test(ed),
    '批量编辑预览（带 preset）须与成品同尺度；删除页缩略图（不带 preset）保持 1.4')
})

m.test('B1 共享查看器 PagePreviewViewer：五个工具 + 原生放大只读 + ImageEditor 全功能', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, VIEWER)), `缺少 ${VIEWER}`)
  const v = code(VIEWER)
  for (const label of ['放大', '左转90°', '右转90°', '裁剪', '调整']) {
    c.ok(new RegExp(`label="${label}"`).test(v), `工具条缺「${label}」`)
  }
  c.ok(/Taro\.previewImage\(\{ urls, current: cur\.src \}\)/.test(v), '「放大」须走原生 previewImage（双指缩放，只查看）')
  c.ok(/rotateImageFile\(local, dir, ROTATE_CANVAS_ID/.test(v), '左右转须复用 rotateImageFile 烘焙（远程预览图先下载）')
  c.ok(/cropOnly=\{editorMode === 'crop'\}/.test(v), '裁剪= cropOnly，调整=完整 ImageEditor（自动调正/智能高清等）')
  c.ok(/confirmText="用这张图"/.test(v) && /enableSaveToInbox=\{false\}/.test(v), '确认只回传本地成品路径、不落库')
  c.ok(/onEdited\(cur\.page, out\)/.test(v), '旋转结果须回传 onEdited(page, path)')
  c.ok(/会写入最终 PDF/.test(v), '提示须明示改动写入最终 PDF')
  c.ok(/zIndex: 300/.test(v), '查看层 z 300（高于弹层 z 200；打开 ImageEditor 前隐藏查看层）')
  c.ok(/if \(!visible\) setEditorMode\(null\)/.test(v), '关闭查看器须复位编辑模式')
})

m.test('B2 两处接入：缩略图可点、单页结果记录、提交上传 temp 覆盖页、未改页不变', (c) => {
  const sheet = code(SHEET)
  c.ok(/import PagePreviewViewer from '@\/components\/page-preview-viewer'/.test(sheet), '批量处理弹层须接入 PagePreviewViewer')
  c.ok(/onClick=\{\(\) => openViewer\(t\.page\)\}/.test(sheet), '合成预览缩略图须可点开')
  c.ok(/handlePageEdited/.test(sheet) && /editedPath: localPath/.test(sheet), '单页编辑结果须写回快照该页')
  c.ok(/t\.editedPath \|\| t\.url/.test(sheet) && /已调整/.test(sheet), '已调整页须回显成品图并标注「已调整」')
  c.ok(/uploadFile\(p\.editedPath as string, \{ purpose: 'temp' \}\)/.test(sheet), '提交前须把调整页上传为 temp 对象')
  c.ok(/pageKeys\.push\(\{ index: p\.page - 1, key: up\.key \}\)/.test(sheet), '覆盖页须按 0 基页序映射')
  c.ok(/onConfirm\(pendingPreset, pageKeys\)/.test(sheet), '弹层须把 page_keys 交给任务提交')
  c.ok(/未调整的页|未改的页仍按批量效果/.test(sheet), '须说明未调整页仍按批量效果')

  const lib = code(LIB)
  c.ok(/const runBatchProcess = async \(preset: ProcessPreset, pageKeys\?: Array<\{ index: number; key: string \}>\)/.test(lib),
    '资料库 runBatchProcess 须接收 pageKeys')
  c.ok(/page_keys: pageKeys/.test(lib), 'library-process 任务参数须带 page_keys')

  const ed = code(EDITOR)
  c.ok(/import PagePreviewViewer from '@\/components\/page-preview-viewer'/.test(ed), '编辑页须接入 PagePreviewViewer')
  c.ok(/onClick=\{\(\) => openBatchViewer\(t\.page\)\}/.test(ed), '批量编辑预览缩略图须可点开')
  c.ok(/handleBatchPageEdited/.test(ed) && /editedPath: localPath/.test(ed), '编辑页单页结果须写回预览快照')
  c.ok(/uploadFile\(p\.editedPath as string, \{ purpose: 'temp' \}\)/.test(ed), '编辑页保存前须把调整页上传为 temp')
  c.ok(/if \(arrangeChanged && batchPreset\)/.test(ed),
    'D-301：页面调整与批量编辑不得同时保存——先保存页面改动再重新预览')
  c.ok(/if \(changed && \(batchPreset !== null \|\| batchHistory\.length > 0 \|\| currentBatch\)\)/.test(ed),
    'D-301：页面管理变动须清掉基于旧页序的批量预览快照')
  c.ok(/const pages = buildArrangePages\(pageItems\)/.test(ed) && /op: 'arrange', pages/.test(ed),
    'D-301：页面管理保存须走 edit-pdf op=arrange（不再用旧 append/remove 组合）')
  c.ok(/page_keys: pageKeys/.test(ed), 'editPdfFile op=preset 须透传 page_keys')
  c.ok(/t\.editedPath \|\| t\.url/.test(ed) && /已调整/.test(ed), '编辑页已调整页须回显成品图并标注')

  const api = code(API)
  c.ok(/page_keys\?: Array<\{ index: number; key: string \}>/.test(api), 'api.ts editPdfFile 类型须带 page_keys')
  c.ok(!/\/api\/storage\/manual-edit/.test(api), '不得另造新接口（复用 edit-pdf / jobs）')
})

m.test('C1 台账与文档：P-121 / D-280 / 规则 04 / MEMORY / 手册 / 说明书', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p), 'P-121 提案须标已实施')
  c.ok(/关联决策：\s*D-280/.test(p), 'P-121 须关联 D-280')
  c.ok(read(DECISION).includes('## D-280'), 'decision-log.md 须有 D-280 条目')
  const r = read(RULE04)
  c.ok(r.includes('D-280'), '规则 04 须记录 D-280')
  c.ok(r.includes('page_keys'), '规则 04 须写明 page_keys 覆盖口子径')
  c.ok(read(MEMORY).includes('D-280'), 'MEMORY.md 须记录 D-280')

  const srs = read(SRS03)
  c.ok(/v2\.0/.test(srs) && /D-280/.test(srs), 'GK-SRS-03 须升版并记录 D-280')
  c.ok(/点缩略图/.test(srs) || /点开预览图/.test(srs), '手册须说明预览缩略图可点开查看/调整')
  for (const [f, label] of [[MANUAL_MD, '说明书 md'], [MANUAL_HTML, '说明书 html']]) {
    const s = read(f)
    c.ok(/点缩略图/.test(s) || /点开预览图/.test(s), `${label} 须写入预览缩略图可点开查看/调整`)
    c.ok(/写入最终 PDF|写入成品/.test(s), `${label} 须说明单页调整会写入最终 PDF`)
  }
})

export default m
