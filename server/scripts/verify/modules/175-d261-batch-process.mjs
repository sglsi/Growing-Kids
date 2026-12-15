// 模块 175：D-261 / P-106 资料库批量图片处理（多选图片合成 / PDF 逐页处理，默认增亮）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-15：单张处理只能一张张点；要能「资料库多选图片 → 一份 PDF」，
//   也要能「一份 PDF 逐页统一处理（默认增亮）」。拍板 1B / 2B / 3A / 4A：
//     1B 新 PDF 入库并替换原图或原文件；2B 默认增亮可改档；3A 上限 20；4A 接受文字层丢失。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 后端硬约束：上限 20、默认 brighten、四档白名单、同源像素引擎（⛔ 另写算法）
//   B 先处理后写（fail-closed）：页数检查/渲染/处理全部成功后才删原图或替换原文件
//   C PDF 渲染能力：pdf_tool.py 新增 --render-all/--render-dir（默认路径不变）
//   D 替换 PDF 后清空旧文字层与 OCR 层（否则旧索引仍可搜，4A 语义被破坏）
//   E 异步任务注册：library-process 在 jobs 两侧都登记（TTL/文案/闸门）
//   F 前端入口：默认增亮、四档标签、替换警告、两个入口、页序约定
//   G 台账与提案在场

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M175', 'D-261 资料库批量图片处理（多选图片 / PDF 逐页，默认增亮）')

const ROOT = path.resolve(process.cwd(), '..')
const SVC = 'server/src/library/library-batch-process.service.ts'
const LIB = 'server/src/library/library.service.ts'
const PY = 'ocr-engine/pdf_tool.py'
const TOOL = 'server/src/ocr/pdf-tool.ts'
const JTYPES = 'server/src/jobs/jobs.types.ts'
const JSVC = 'server/src/jobs/jobs.service.ts'
const JCTRL = 'server/src/jobs/jobs.controller.ts'
const JMOD = 'server/src/jobs/jobs.module.ts'
const LMOD = 'server/src/library/library.module.ts'
const FE_JOBS = 'src/services/jobs.ts'
const FE_SHEET = 'src/components/batch-process-sheet.tsx'
const FE_EDITOR = 'src/pages/doc-editor/index.tsx'
const FE_LIB = 'src/pages/library/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-106-资料库批量图片处理-多图与PDF逐页套预设-D261.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

m.test('A1 上限 20 / 默认增亮 / 四档白名单（思傅 3A / 2B）', (c) => {
  const s = stripComments(read(SVC))
  c.ok(/export const MAX_PROCESS_PAGES = 20/.test(s), '🔴 上限必须是 20（3A），且与前端 MAX_PROCESS_PAGES 一致')
  c.ok(/export const DEFAULT_PROCESS_PRESET: ProcessPreset = 'brighten'/.test(s),
    '🔴 默认档必须是增亮（2B）')
  c.ok(/PROCESS_PRESETS: ReadonlyArray<ProcessPreset> = \['brighten', 'enhance', 'gray', 'bw'\]/.test(s),
    '四档白名单必须恰好是 brighten / enhance / gray / bw（⛔ 放行 original）')
  c.ok(/if \(ids\.length > MAX_PROCESS_PAGES\)/.test(s), '图片数必须受 20 上限约束')
  c.ok(/if \(totalPages > MAX_PROCESS_PAGES\)/.test(s), 'PDF 页数必须受 20 上限约束')
})

m.test('A2 像素引擎必须同源（D-200 单一真源，⛔ 另写算法）', (c) => {
  const s = stripComments(read(SVC))
  c.ok(/import \{ applyPresetPixels, PRESET_SLIDER_DEFAULT \} from '\.\.\/shared\/preset-pixels'/.test(s),
    '🔴 必须 import shared/preset-pixels：前端预览、单图后端处理、批量处理同一份引擎')
  c.ok(/applyPresetPixels\(px, (?:info\.width \* info\.height, info\.width, info\.height|w \* h, w, h), preset, PROCESS_STRENGTH, PRESET_SLIDER_DEFAULT\)/.test(s),
    '调用必须与图片编辑器默认参数同口径（medium + PRESET_SLIDER_DEFAULT）')
  c.ok(/const PROCESS_STRENGTH = 'medium' as const/.test(s), '默认强度必须是 medium')
  c.ok(!/makeGammaLut|normalizeIllumination\(/.test(s),
    '⛔ 不许在批处理里重抄/重写像素算法')
})

m.test('B1 PDF 超页数必须在渲染之前拒绝', (c) => {
  const s = stripComments(read(SVC))
  const guard = s.indexOf('if (totalPages > MAX_PROCESS_PAGES)')
  const render = s.indexOf('extractDocContent({')
  c.ok(guard > 0 && render > 0 && guard < render,
    '🔴 页数检查必须在渲染之前：>20 页直接拒绝，不白烧 CPU、不写任何东西')
  c.ok(/totalPages < 1/.test(s), '空 PDF 必须拒绝')
})

m.test('B2 fail-closed：任一图/页失败整体失败（⛔ 跳图），写操作只在全部成功之后', (c) => {
  const s = stripComments(read(SVC))
  c.ok(/if \(docs\.length !== ids\.length\) throw new NotFoundException/.test(s),
    '🔴 缺条不补位：跳过坏图会让「替换原图」直接丢页')
  c.ok(/if \(!buf \|\| buf\.length === 0\) throw new Error/.test(s), '任一图片读取失败必须整体失败')
  c.ok(/if \(images\.length !== totalPages\)/.test(s), '渲染页数必须与 PDF 页数一致，否则整体失败')
  const createPos = s.indexOf('await this.library.create(userId, {')
  const removePos = s.indexOf('await this.library.removeMany(userId, ids)')
  c.ok(createPos > 0 && removePos > 0 && createPos < removePos,
    '🔴 必须先成功 create 新 PDF 才 removeMany 原图（否则失败时原图已丢）')
  const replacePos = s.indexOf('await this.library.replaceProcessedFile(')
  const buildPos = s.indexOf('await buildOneImagePerPagePdf(images)')
  c.ok(buildPos > 0 && replacePos > 0 && buildPos < replacePos,
    '必须等到新 PDF 构建成功才原位替换原文件')
})

m.test('B3 归属隔离：批处理服务不直接查库，读资料只走带 user_id 的 LibraryService 方法', (c) => {
  const s = stripComments(read(SVC))
  c.ok(!/getSupabaseClient|from\('library_docs'\)/.test(s),
    '🔴 批处理服务不得直接查库（无 RLS 必须 .eq(user_id)）：读一律走 LibraryService')
  c.ok(/this\.library\.getForEdit\(userId, docId\)/.test(s), 'PDF 模式必须按 user_id 取归属')
  c.ok(/this\.library\.getManyForProcess\(userId, ids\)/.test(s), '图片模式必须按 user_id 批量取归属')
  const lib = stripComments(read(LIB))
  const i = lib.indexOf('async getManyForProcess')
  const j = lib.indexOf('async replaceProcessedFile', i)
  const fn = lib.slice(i, j)
  c.ok(/\.eq\('user_id', userId\)/.test(fn) && /\.is\('deleted_at', null\)/.test(fn),
    'getManyForProcess 必须带 user_id 隔离 + deleted_at 过滤')
})

m.test('C1 PDF 整页渲染：pdf_tool.py 新参数 + Node 封装透传（默认路径不变）', (c) => {
  const py = read(PY)
  for (const flag of ['--render-all', '--render-dir', '--image-format', '--image-quality']) {
    c.ok(py.includes(flag), `pdf_tool.py 缺 ${flag}`)
  }
  c.ok(/entry\["image_path"\] = fp/.test(py), 'render_dir 模式必须只回 image_path（⛔ 多页 base64 走 stdout）')
  c.ok(/if render_all and render_dir:/.test(py), '渲染目录只在 render_all 时创建')
  c.ok(/def _save_rendered\(image, image_format, image_quality\):/.test(py), '渲染图保存需区分 jpeg/png（jpeg 先转 RGB）')
  const tool = stripComments(read(TOOL))
  c.ok(/renderAll\?: boolean/.test(tool) && /renderDir\?: string/.test(tool), 'pdf-tool.ts 必须新增 renderAll/renderDir 选项')
  c.ok(/args\.push\('--render-all'\)/.test(tool), 'pdf-tool.ts 必须把 --render-all 透传给脚本')
  c.ok(/image_path\?: string \| null/.test(tool), 'PdfToolPage 需带 image_path')
})

m.test('D1 原位替换 PDF 必须清空旧文字层与 OCR 层（4A 语义）', (c) => {
  const lib = stripComments(read(LIB))
  const i = lib.indexOf('async replaceProcessedFile')
  const j = lib.indexOf('async remove(', i)
  c.ok(i > 0 && j > i, 'LibraryService.replaceProcessedFile 缺失')
  const fn = lib.slice(i, j)
  c.ok(/text_status: 'none'/.test(fn), '纯图片 PDF 的 text_status 应直接记 none（前端显示扫描件提示）')
  c.ok(/text_content: null/.test(fn), '🔴 必须清空旧 text_content：否则按内容搜仍命中替换前的内容')
  c.ok(/ocr_text: null/.test(fn) && /ocr_source: null/.test(fn) && /ocr_status: 'pending'/.test(fn),
    '🔴 必须清空旧 OCR 层（ocr_text/ocr_source），否则前端误显示「内容由机器识别」且旧 OCR 文本仍可搜')
  const s = stripComments(read(SVC))
  c.ok(/await this\.library\.enqueueOcrIfEnabled\(userId, docId\)/.test(s),
    '替换后需重新入低峰 OCR 队列（4A：需要搜索时走 OCR 索引）')
})

m.test('E1 异步任务 library-process 服务端注册完整（TTL / 文案 / execute / controller / DI）', (c) => {
  const t = stripComments(read(JTYPES))
  c.ok(/'library-process'/.test(t.match(/export type JobType[^\n]+/)?.[0] || ''), 'JobType 未加入 library-process')
  c.ok(/'library-process': 300_000/.test(t), 'JOB_TTL_MS 未给 library-process 300s 兜底')
  c.ok(/'library-process': \{ queue:/.test(t), 'JOB_STAGE 缺 library-process')
  c.ok(/type === 'library-process'/.test(t) && /params\?\.kind === 'pdf'/.test(t),
    'jobRunStage 需按 kind 区分「逐页 PDF / 图片合成」文案（D-201 同款：文案串档比不显示更糟）')
  const svc = stripComments(read(JSVC))
  c.ok(/const JOB_TYPES[^\n]*'library-process'/.test(svc), 'jobs.service JOB_TYPES 未注册 library-process')
  c.ok(/this\.libraryBatchProcess\.process\(userId, params as unknown as LibraryProcessJobParams\)/.test(svc),
    'jobs.service execute 未调用 LibraryBatchProcessService')
  const ctrl = stripComments(read(JCTRL))
  c.ok(/TABLE_OF_TYPE = new Set<JobType>\(\[[^\]]*'library-process'/.test(ctrl), 'jobs.controller TABLE_OF_TYPE 未注册')
  const jmod = stripComments(read(JMOD))
  c.ok(/imports: \[[^\]]*LibraryModule[^\]]*\]/.test(jmod), 'JobsModule 必须导入 LibraryModule 才能注入批处理服务')
  const lmod = stripComments(read(LMOD))
  c.ok(/providers: \[[^\]]*LibraryBatchProcessService/.test(lmod) && /exports: \[[^\]]*LibraryBatchProcessService/.test(lmod),
    'LibraryModule 必须 provide + export LibraryBatchProcessService')
})

m.test('E2 前端 job 类型与轮询上限同步（比后端 TTL 宽 10s）', (c) => {
  const fj = stripComments(read(FE_JOBS))
  c.ok(/'library-process'/.test(fj.match(/export type JobType[^\n]+/)?.[0] || ''), '前端 JobType 未加入 library-process')
  c.ok(/'library-process': 310_000/.test(fj), 'POLL_MAX_MS 必须 310_000（后端 300s + 10s，让后端先判超时）')
})

m.test('F1 弹层：默认增亮 + 四档标签 + 替换警告 + 无假百分比', (c) => {
  const s = stripComments(read(FE_SHEET))
  const ed = stripComments(read(FE_EDITOR))
  c.ok(/export const DEFAULT_PROCESS_PRESET: ProcessPreset = 'brighten'/.test(s), '弹层默认档必须是增亮（2B）')
  for (const label of ['增亮', '增强并锐化', '灰度', '黑白']) {
    c.ok(s.includes(label), `弹层缺档位标签「${label}」`)
  }
  c.ok(/原图不再保留/.test(s), '图片合成必须明确警告「替换所选图片、原图不再保留」（1B）')
  c.ok(/原文字层不再保留/.test(ed), 'PDF 批量编辑必须明确警告「成品是图片页、原文字层不再保留」（4A）')
  c.ok(/useState<ProcessPreset>\(DEFAULT_PROCESS_PRESET\)/.test(s), '档位 state 初值必须取默认档常量')
  c.ok(!/%/.test(s.replace(/['"]100%['"]|(?:width|height): '[^']*%'/g, '')), '⛔ 不得显示假进度百分比')
})

m.test('F2 资料库入口：多选图片处理 + PDF 逐页处理 + 异步 job + 页序约定', (c) => {
  const s = stripComments(read(FE_LIB))
  c.ok(/import BatchProcessSheet, \{ type ProcessPreset \} from '@\/components\/batch-process-sheet'/.test(s),
    '资料库未引入 BatchProcessSheet')
  c.ok(/const MAX_PROCESS_PAGES = 20/.test(s), '前端上限常量必须 20，与后端一致')
  c.ok(/runJob<\{[^}]*\}>\(\s*'library-process'/.test(s), '确认处理必须走 runJob(\'library-process\')（异步，绕 60s 硬顶）')
  c.ok(/label="批量命名"/.test(s) && /label="移动到…"/.test(s) && /label="删除选中"/.test(s),
    '⛔ 原有底部三按钮文案不得改动（既有门禁 M58/M124 锁定）')
  c.ok(/处理选中的 \{docs\.filter/.test(s) && /并合成 PDF/.test(s), '多选图片时须有可见的「处理并合成 PDF」入口')
  c.ok(!/'统一编辑'|逐页处理/.test(s), 'D-263：PDF 统一编辑入口已并入「编辑内容」，菜单不得再出现独立「统一编辑」')
  c.ok(/'编辑内容'/.test(s), '卡片菜单须保留「编辑内容」（PDF 批量编辑在内）')
  c.ok(!/setProcessTarget\(\{ kind: 'pdf'/.test(s), 'D-263：PDF 不再从卡片菜单直接进入批量处理弹层（已并入编辑内容）')
  c.ok(/naturalCompare\(a\.name, b\.name\)/.test(s), '页序必须按名称自然序（次键创建时间）先排好再传 doc_ids')
  c.ok(/if \(picked\.some\(\(d\) => !isImageDoc\(d\.mime_type\)\)\)/.test(s),
    '多选里含非图片必须拦截并提示（PDF 走 ⋯ 菜单）')
  c.ok(/invalidateDomain\('lib'\)/.test(s), '任务成功后必须失效 lib 缓存再 load({silent:true})')
})

m.test('G1 台账 D-261 与提案 P-106（六栏）在场', (c) => {
  const dec = read(DECISION)
  c.ok(/^## D-261（2026-12-15）/m.test(dec), '决策台账缺 D-261（2026-12-15）')
  const prop = read(PROPOSAL)
  for (const mark of ['①', '②', '③', '④', '⑤', '⑥']) {
    c.ok(new RegExp(`^###\\s*${mark}`, 'm').test(prop), `提案缺六栏 ${mark}`)
  }
  c.ok(/关联决策：D-261/.test(prop) && /关联缺口：/.test(prop), '提案头缺关联决策/关联缺口')
})

export default m
