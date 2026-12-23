// 模块 224：D-313 错题几何工具下沉与 api.ts 请求工厂（P-152）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   按《模块化差距排查分析报告-20261223》整改顺序第 6 项实施：
//   ① P1-5 wrongq-segment / wrongq-structure 各自复制 rb() / colOfX()（逐字相同，
//      10 行滑窗 13 组重复）→ 下沉 server/src/image/wrongq-geometry.ts；
//   ② P1-6 src/services/api.ts 78 个请求调用各自手写
//      unwrap(Network.request({ url, method, data, header: authHeaders() }))
//      + invalidateAfter(...) 模板 → 统一请求工厂 callApi<T>(options, opts)，
//      只统一「构造 + unwrap + invalidate」，不改每个接口的 method/url/data/timeout、
//      错误口径与缓存域，不设默认超时、不重试；上传/下载不入工厂。
//
// ── 基准侧核对（报告 §零 / §4.3）────────────────────────────────────────────
//   P1-5：两份 rb/colOfX 逐字相同，无优劣差，行为零变更。
//   P1-6：逐函数保留 method/url/data/timeout/header、错误文案、是否 invalidate
//   （报告 §4.3 P1-6：请求工厂只统一构造 + unwrap + invalidate；不改超时/重试默认值）。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 错题几何共享：geometry 导出 BoxRect/rb/colOfX；两文件只 import 不再本地定义；
//      rb 行为（轴对齐包围盒/空值按 0）与 colOfX 行为（命中/越界最近栏/等距取前者）真跑
//   A2 请求工厂契约：api.ts 仅工厂内出现 1 处 Network.request；工厂统一 header: authHeaders()、
//      data/timeout 显式才带、# unwrap / unwrapResponse 分流、invalidate 成功后才清缓存；
//      77 个业务请求全走 callApi（11 个识别轨 recognize、37 个写操作带失效域）
//   A3 逐接口保留：5 种 method 仍各自显式；processImage 55s 双保险、ocrPage 快路径 55s、
//      PDF 缩略图/合成预览 55s、warmupOcr 55s+失败不缓存、fetchDocxImagePages 参数、
//      fetchStorageUsage/fetchImageCapabilities 降级、doc-pages +1 基准、上传下载未入工厂
//   B1 旧门禁同步：M128 / M173 / M148 含 D-313 且断言指向 callApi / 工厂鉴权头
//   C1 文档闭环：P-152 / 台账 D-313 / 报告 / 规则 04 / MEMORY / 当日日志

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M224', 'D-313 错题几何工具下沉与 api.ts 请求工厂（P-152）')

const ROOT = path.resolve(process.cwd(), '..')
const GEOM = 'server/src/image/wrongq-geometry.ts'
const SEG = 'server/src/image/wrongq-segment.ts'
const STR = 'server/src/image/wrongq-structure.ts'
const API = 'src/services/api.ts'
const IMG_DIR = 'server/src/image'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const exists = (f) => fs.existsSync(path.join(ROOT, f))
// 只去整行/整块注释（避免把字符串里的 /* 当块注释开头吞掉正文，如 '/api/storage/files/*'）
const stripComments = (s) => s.replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '').replace(/^[ \t]*\/\/[^\n]*$/gm, '')

m.test('A1 错题几何共享：geometry 契约 + 行为真跑 + 两文件无本地副本', (c) => {
  c.ok(exists(GEOM), 'server/src/image/wrongq-geometry.ts 缺失')
  const g = stripComments(read(GEOM))
  c.ok(/export interface BoxRect\b/.test(g), '须导出 BoxRect')
  c.ok(/export function rb\(r: LocalOcrTextRegion\): BoxRect/.test(g), '须导出 rb(r)')
  c.ok(/export function colOfX\(cx: number, cols: Array<\[number, number\]>\): number/.test(g), '须导出 colOfX(cx, cols)')
  for (const [file, label] of [[SEG, 'wrongq-segment'], [STR, 'wrongq-structure']]) {
    const raw = read(file)
    const s = stripComments(raw)
    c.ok(/import \{ rb, colOfX \} from '\.\/wrongq-geometry'/.test(s), `${label} 须从 ./wrongq-geometry 引入 rb/colOfX`)
    c.ok(!/function rb\(/.test(s), `${label} 不得再保留本地 rb()`)
    c.ok(!/function colOfX\(/.test(s), `${label} 不得再保留本地 colOfX()`)
    c.ok(/\brb\(/.test(s) && /\bcolOfX\(/.test(s), `${label} 仍须调用 rb/colOfX`)
  }
  // 其余 wrongq-*.ts 不得再有第二份副本
  const files = fs.readdirSync(path.join(ROOT, IMG_DIR)).filter((f) => /^wrongq.*\.ts$/.test(f))
  const defs = files.map((f) => {
    const s = stripComments(read(`${IMG_DIR}/${f}`))
    return { f, rb: (s.match(/function rb\(/g) || []).length, col: (s.match(/function colOfX\(/g) || []).length }
  }).filter((x) => x.rb || x.col)
  c.eq(defs.length, 1, 'rb/colOfX 只允许在 wrongq-geometry.ts 定义一份')
  c.eq(defs[0].f, 'wrongq-geometry.ts', '唯一定义文件应为 wrongq-geometry.ts')

  // 行为真跑（transpile geometry：仅 import type，编译后无外部依赖）
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(GEOM), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText
  const mod = { exports: {} }
  new Function('exports', 'require', 'module', js)(mod.exports, require, mod)
  const { rb, colOfX } = mod.exports
  c.ok(typeof rb === 'function' && typeof colOfX === 'function', 'geometry 须导出 rb/colOfX 函数')

  const r1 = rb({ box: [10, 20, 5, 40] })
  c.ok(r1.x0 === 5 && r1.y0 === 20 && r1.x1 === 10 && r1.y1 === 40, 'rb 须取 x/y 各自 min/max（轴对齐包围盒）')
  const r2 = rb({ box: null })
  c.ok(r2.x0 === 0 && r2.y0 === 0 && r2.x1 === 0 && r2.y1 === 0, 'box 缺失按 [0,0,0,0]')
  const r3 = rb({ box: [undefined, 0, 100, 50] })
  c.ok(r3.x0 === 0 && r3.x1 === 100 && r3.y0 === 0 && r3.y1 === 50, 'box 分量 null/undefined 按 0')

  c.eq(colOfX(50, [[0, 100], [100, 200]]), 0, '命中第一栏')
  c.eq(colOfX(100, [[0, 100], [100, 200]]), 1, '边界属右栏（左闭右开）')
  c.eq(colOfX(-10, [[0, 100], [100, 200]]), 0, '越左界取最近栏（第一栏）')
  c.eq(colOfX(210, [[0, 100], [100, 200]]), 1, '越右界取最近栏（最后一栏）')
  c.eq(colOfX(160, [[0, 100], [200, 300]]), 1, '栏间空隙取最近中心侧（右侧更近）')
  c.eq(colOfX(150, [[0, 100], [200, 300]]), 0, '栏间等距严格 < 保留先出现栏')
})

m.test('A2 请求工厂契约：唯一 Network.request + 鉴权头/按需 data·timeout/unwrap 分流/成功后失效', (c) => {
  const raw = read(API)
  const s = stripComments(raw)
  const fi = s.indexOf('function callApi<T>(')
  c.ok(fi > -1, 'api.ts 须定义泛型请求工厂 callApi<T>')
  const factory = s.slice(fi, s.indexOf('function withTimeout', fi))
  c.ok(/Network\.request\(\{/.test(factory), '工厂内构造 Network.request')
  c.ok(/method,\s*url,\s*header: authHeaders\(\)/.test(factory), '工厂统一注入 header: authHeaders()')
  c.ok(/\.\.\.\(data !== undefined \? \{ data \} : \{\}\)/.test(factory), 'data 仅在显式传入时下发（不补默认值）')
  c.ok(/\.\.\.\(timeout !== undefined \? \{ timeout \} : \{\}\)/.test(factory), 'timeout 仅在显式传入时下发（不设默认超时）')
  c.ok(/opts\.unwrap === 'recognize' \? unwrapResponse<T>\(raw\) : unwrap<T>\(raw\)/.test(factory),
    '默认 unwrap；识别轨 unwrapResponse（413/错误口径分开）')
  c.ok(/opts\.invalidate\?\.length \? invalidateAfter\(p, \.\.\.opts\.invalidate\) : p/.test(factory),
    '仅显式给失效域且请求成功后才失效缓存')
  c.ok(!/55000|requestTimeout|retry|重试/i.test(factory), '工厂不得写死超时/重试默认值（超时由各接口显式传）')

  // 全文件结构：只有工厂一处 Network.request；对外调用全走 callApi
  c.eq((s.match(/Network\.request\(/g) || []).length, 1, 'api.ts 只允许工厂内出现 1 处 Network.request')
  c.eq((s.match(/callApi</g) || []).length, 78, '77 个业务请求 + 1 处工厂定义：全部走 callApi（迁移不得遗漏）')
  c.eq((s.match(/unwrap: 'recognize'/g) || []).length, 11, '11 个识别/图像接口须显式 { unwrap: \'recognize\' }')
  c.eq((s.match(/invalidate: \[/g) || []).length, 37, '37 个写接口须保留原缓存失效域')
  c.ok(!/(?:unwrap|unwrapResponse)<[^>]*>\(Network\.request/.test(s), '不得残留 wrap(Network.request(...)) 旧模板')
  // 直接调用 unwrap/unwrapResponse 只应出现在工厂（定义 + 工厂内调用）
  c.eq((s.match(/function callApi<T>\(/g) || []).length, 1, 'callApi 只定义一次')
})

m.test('A3 逐接口保留：method/url/data/timeout/错误口径/降级/上传下载边界', (c) => {
  const s = stripComments(read(API))
  const block = (name, len = 900) => {
    const i = s.indexOf(`export function ${name}`)
    const j = s.indexOf(`export async function ${name}`)
    const k = Math.max(i, j)
    c.ok(k > -1, `找不到 ${name}`)
    return s.slice(k, k + len)
  }
  // 五种 method 仍各自显式
  for (const verb of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    c.ok(new RegExp(`method: '${verb}'`).test(s), `缺少 method: '${verb}' 的显式声明`)
  }
  // 代表接口签名与缓存域保留
  c.ok(s.includes('export function fetchTimeline(q: TimelineQuery = {})'), 'fetchTimeline 签名不变')
  c.ok(/callApi<TimelineItem>\(\{ url: '\/api\/timeline', method: 'POST', data: payload \}, \{ invalidate: \['tl'\] \}\)/.test(s),
    'createTimeline 仍 POST /api/timeline 且失效 tl')
  c.ok(/callApi<Subject>\(\{ url: '\/api\/subjects', method: 'POST', data: payload \}, \{ invalidate: \['subj', 'tl'\] \}\)/.test(s),
    'createSubject 仍失效 subj + tl')
  c.ok(/callApi<LibraryDoc>\(\{ url: '\/api\/library', method: 'POST'/.test(s), 'createLibraryDoc 仍 POST /api/library 并保留 LibraryDoc 返回')
  c.ok(/invalidate: \['lib', 'doc'\]/.test(s), 'PDF/Word 编辑仍失效 lib + doc')
  c.ok(/invalidate: \['doc'\]/.test(s), '导出/我的文档仍失效 doc')
  c.ok(/callApi<Paged<TimelineItem>>\(\{ url: '\/api\/timeline', method: 'GET', data \}\)/.test(s), 'GET 查询不失效缓存（列表只读）')

  // 特殊超时与错误口径逐项保留
  const proc = block('processImage', 1400)
  c.ok(/const requestTimeout = resolveImageRequestTimeout\(opts\.timeout\)/.test(proc), 'processImage 超时仍由纯函数解析')
  c.ok(/data: buildProcessImageBody\(action, image_url, opts\)/.test(proc), 'processImage 仍用共享构造器')
  c.ok(/timeout: requestTimeout/.test(proc), 'processImage 仍显式传底层 timeout')
  c.ok(/\{ unwrap: 'recognize' \}/.test(proc), 'processImage 保留 unwrapResponse 口径')
  c.ok(/requestTimeout,\s*IMAGE_TIMEOUT_MESSAGE,/.test(proc), 'processImage withTimeout 仍同值 + 同文案')
  const ocr = block('ocrPage', 2600)
  c.ok(/'ocr-page', params,/.test(ocr), 'ocrPage 精准模式仍走 runJob 异步任务')
  c.ok(/timeout: 55000/.test(ocr) && /\{ unwrap: 'recognize' \}/.test(ocr), 'ocrPage 快速模式仍 55s + unwrapResponse')
  c.ok(/timeout: 55000/.test(block('fetchPdfPageThumbs', 700)), 'PDF 缩略图仍 55s')
  c.ok(/timeout: 55000/.test(block('fetchBatchImagesPreview', 700)), '批量预览仍 55s')
  const warm = block('warmupOcr', 1400)
  c.ok(/timeout: 55000/.test(warm) && /\.catch\(/.test(warm) && /ocrWarmPromise = null/.test(warm),
    'warmupOcr 仍 55s + 失败不缓存')
  const docxImg = block('fetchDocxImagePages', 500)
  c.ok(/data: \{ source: 'library', doc_id: docId, max_pages: maxPages, offset \}/.test(docxImg),
    'fetchDocxImagePages 只传 source/doc_id/分页参数')
  // 降级/基准不丢
  c.ok(/export async function fetchStorageUsage[\s\S]{0,300}catch \{[\s\S]{0,80}return null/.test(s), '存储用量失败仍降级 null')
  c.ok(/export async function fetchImageCapabilities[\s\S]{0,1200}supported: false, networkError: isNetworkFail/.test(s),
    '能力自检失败仍返回 supported:false/networkError')
  c.ok(/index: Number\(p\.index\) \+ 1/.test(block('fetchDocPages', 2200)), 'doc-pages 页码 +1 基准仍保留')
  c.ok(/if \(res\.statusCode === 413\) throw new ApiError\('图片过大/.test(s), 'unwrapResponse 413 专属文案仍在')
  // 上传/下载不入工厂
  c.ok(/export async function uploadFile\(/.test(s) && /export async function uploadImage\(/.test(s), 'uploadFile/uploadImage 仍在')
  c.ok(s.includes('Network.uploadFile(') && s.includes('Network.downloadFile('), '上传/下载仍走 Network.uploadFile/downloadFile')
  c.ok(/needAuth[\s\S]{0,200}header: authHeaders\(\)/.test(s), 'uploadImage 下载仍按目标判定鉴权头（D-310）')
  // 导出函数不得减少（当前 95 个导出函数；新接口追加时同步复核本断言）
  c.ok((s.match(/export (?:async )?function /g) || []).length >= 95, '导出接口数量不得回退')
})

m.test('B1 旧门禁同步：M128 / M173 / M148 断言指向 callApi 与工厂鉴权头', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  const m128 = mod('128-p067-word-source-and-caret.mjs')
  c.ok(m128.includes('D-313') && m128.includes('callApi') && m128.includes('authHeaders'),
    'M128 须同步 D-313：fetchDocxImagePages 走 callApi + 工厂统一鉴权头')
  const m173 = mod('173-p105-ocr-diagnose-auth.mjs')
  c.ok(m173.includes('D-313') && m173.includes('callApi') && m173.includes('authHeaders'),
    'M173 须同步 D-313：diagnoseOcr 走 callApi + 工厂统一鉴权头')
  const m148 = mod('148-p075-60s-fast-path-and-timeout.mjs')
  c.ok(m148.includes('D-313'), 'M148 须标注 D-313（processImage 的 timeout: requestTimeout 断言仍在新调用形态下验证）')
  const m149 = mod('149-p076-image-jobs-fast-path.mjs')
  c.ok(m149.includes("'library-process'") && m149.includes('恰好 6 类'),
    'M149 白名单断言须同步 D-261 library-process（既有门禁漂移顺带修复）')
})

m.test('C1 文档闭环：P-152 / 台账 D-313 / 报告 / 规则 04 / MEMORY / 当日日志', (c) => {
  const prop = read('docs/design/method/proposals/P-152-错题几何工具下沉与api请求工厂-D313.md')
  c.ok(prop.includes('P-152') && prop.includes('D-313') && prop.includes('falsifier'), '提案 P-152 须含编号/决策号/falsifier')
  c.ok(prop.includes('L1') && prop.includes('L2') && prop.includes('L3'), '提案须含 L1/L2/L3 判据')
  c.ok(prop.includes('wrongq-geometry') && prop.includes('callApi'), '提案须写明两个改动对象')
  const dec = read('docs/design/method/decision-log.md')
  c.ok(dec.includes('## D-313') && dec.includes('P-152'), '决策台账须登记 D-313（引 P-152）')
  const rep = read('docs/reports/D-313-错题几何工具下沉与api请求工厂-20261223.md')
  c.ok(rep.includes('基准侧核对') && rep.includes('M224') && rep.includes('未部署生产'), '报告须含基准侧核对/M224/未部署生产')
  c.ok(rep.includes('wrongq-geometry') && rep.includes('callApi'), '报告须写明几何共享与请求工厂')
  const r4 = read('.workbuddy/memory/rules/04-接口与前端.md')
  c.ok(r4.includes('D-313') && r4.includes('callApi') && r4.includes('wrongq-geometry'),
    '规则 04 须登记 D-313 几何共享与请求工厂')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(mem.includes('D-313') && mem.includes('callApi'), 'MEMORY 须登记 D-313')
  const log = read('.workbuddy/memory/2026-12-23.md')
  c.ok(log.includes('D-313') && log.includes('M224'), '当日日志须记录 D-313 与 M224')
})

export default m
