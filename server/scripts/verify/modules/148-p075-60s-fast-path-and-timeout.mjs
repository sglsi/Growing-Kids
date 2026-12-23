// 模块 148：P-075 / D-198 微信 60s 硬顶 —— 前端快速通道 + 55s 超时止血
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// D-197 §七（上传开发版 2026.11.30.3 前静态复核）查实：
//   processImage → Network.request 未传 timeout → network.ts 原样透传 Taro.request
//   ⇒ 微信 wx.request 默认/最大 60s 先掐断；withTimeout(...,180000) 是纯 JS 定时器
//     （假保险丝）；注释「默认 90s」/ 实参 180000 / 文案「（90s）」三口径矛盾。
// S3 之后四个基础档每次点「确定」都走这条链 ⇒ 风险从低频变高频。
//
// 本模块锁住 P-075 三条决策：
//   D1 S3 四档（sr_scale=1）显式 verify_ocr:false 走快速通道；
//   D2 x2 高清扩展的 OCR 守门一字不动；
//   D3 Network.request 显式 55s + withTimeout 同值 + 超时按 D-131 说人话。
//
// ── 诚实边界（必须读） ────────────────────────────────────────────────────
// 这里是**本地可复现半边**：真函数 + 源码锁 + 后端契约字面量。
// 真机 p50/p95、是否仍触发 55s 超时弹窗、成品与预览是否一致，**本模块一概不测**，
// 也不连生产。⛔ 不得据 M148 通过宣称「60s 风险已解决」「已保真」。
// 当前已上传的 2026.11.30.3 不含本提案代码，拿它测等于测旧包。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M148', 'P-075 60s 硬顶：快速通道三条件硬闸 + 55s 止血 + D-131 超时文案')

const ROOT = path.resolve(process.cwd(), '..')
const LIB_OUT = path.join(process.cwd(), '.tmp', 'verify-148', 'lib')

const POLICY = 'src/lib/image-request-policy.ts'
const API = 'src/services/api.ts'
const EDITOR = 'src/components/image-editor.tsx'
const NETWORK = 'src/network.ts'
const TYPES = 'server/src/image/image.types.ts'
const SERVICE = 'server/src/image/image.service.ts'
const CONTROLLER = 'server/src/image/image.controller.ts'
const DIST = 'server/dist/image/image.service.js'
const JOB_TYPES = 'server/src/jobs/jobs.types.ts'
const JOB_CONTROLLER = 'server/src/jobs/jobs.controller.ts'
const FLAG_GLUE = 'src/lib/editor-export-flag.ts'
const HIRES = 'src/lib/highres-export.ts'
const PROPOSAL = 'docs/design/method/proposals/P-075-图片处理60s硬顶-前端快速通道与超时止血.md'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
let P = null

m.test('A0 单编源码：image-request-policy.ts 零依赖纯函数可真跑', async (c) => {
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  const common = ['--module', 'commonjs', '--target', 'es2019', '--skipLibCheck',
    '--lib', 'es2019,dom', '--esModuleInterop', '--moduleResolution', 'node']
  execFileSync(process.execPath,
    [tsc, path.join(ROOT, POLICY), '--outDir', LIB_OUT, ...common], { stdio: 'pipe' })
  P = await import('file://' + path.join(LIB_OUT, 'image-request-policy.js'))
  for (const fn of ['resolveImageRequestTimeout', 'resolveVerifyOcrFlag', 'isImageTimeoutError']) {
    c.eq(typeof P[fn], 'function', `${fn} 须可真跑（不是只数正则）`)
  }
  c.eq(P.WX_REQUEST_HARD_TIMEOUT_MS, 60_000, '微信硬顶仍是 60s（平台事实）')
  c.eq(P.IMAGE_REQUEST_TIMEOUT_MS, 55_000, '显式超时是 55s，留 5s 收尾')
  c.eq(P.WX_REQUEST_HARD_TIMEOUT_MS - P.IMAGE_REQUEST_TIMEOUT_MS, 5_000, '余量恰好 5s')
})

// ── A 组：真跑纯函数 ────────────────────────────────────────────────────────

m.test('A1 resolveImageRequestTimeout：非法回落 55s / 任何大值 clamp 到 55s', (c) => {
  for (const raw of [undefined, 0, -1, NaN, Infinity, -Infinity, '90000', null, {}]) {
    c.eq(P.resolveImageRequestTimeout(raw), 55_000, `非法入参 ${String(raw)} 须回落 55s`)
  }
  for (const raw of [55_000, 60_000, 90_000, 180_000, 1_000_000]) {
    c.eq(P.resolveImageRequestTimeout(raw), 55_000, `入参 ${raw} 不得越过 55s 封顶`)
  }
  c.eq(P.resolveImageRequestTimeout(30_000), 30_000, '调用方主动缩短不受限')
  c.eq(P.resolveImageRequestTimeout(1.9), 1, '小数向下取整且保持 >0')
  c.eq(P.resolveImageRequestTimeout(0.5), 1, 'floor 后为 0 的入参必须钳到 1（绝不返回 0）')
})

m.test('A2 resolveVerifyOcrFlag：36 组穷举只有 1 组放行（三条件硬闸）', (c) => {
  const actions = ['enhance', 'auto', 'erase_v2', 'crop']
  const scales = [undefined, 1, 2]
  const flags = [undefined, false, true]
  let pass = 0
  for (const action of actions) {
    for (const sr_scale of scales) {
      for (const verify_ocr of flags) {
        const want = action === 'enhance' && sr_scale === 1 && verify_ocr === false ? false : undefined
        const got = P.resolveVerifyOcrFlag({ action, sr_scale, verify_ocr })
        c.eq(got, want, `${action}/${sr_scale}/${String(verify_ocr)} 须为 ${String(want)}`)
        if (got === false) pass++
      }
    }
  }
  c.eq(pass, 1, '36 组里只有「enhance + sr_scale=1 + 显式 false」放行')
  // 脏值与典型误用一律 fail-closed
  for (const v of [0, 1, 'false', '', null]) {
    c.eq(P.resolveVerifyOcrFlag({ action: 'enhance', sr_scale: 1, verify_ocr: v }), undefined,
      `verify_ocr 脏值 ${String(v)} 不得放行`)
  }
  c.eq(P.resolveVerifyOcrFlag({ action: 'enhance', sr_scale: 2, verify_ocr: false }), undefined,
    'x2 高清扩展永不放行（守门不拆）')
  c.eq(P.resolveVerifyOcrFlag({ action: 'enhance', sr_scale: 1 }), undefined,
    '调用点未显式声明不得放行')
  c.eq(P.resolveVerifyOcrFlag({ action: 'erase_v2', sr_scale: 1, verify_ocr: false }), undefined,
    '非 enhance 动作不得放行')
})

m.test('A3 isImageTimeoutError：只认真常量，不模糊匹配「超时」二字', (c) => {
  c.eq(P.isImageTimeoutError(new Error(P.IMAGE_TIMEOUT_MESSAGE)), true, '同源文案须识别')
  c.eq(P.isImageTimeoutError(new Error('图片处理超时（90s）')), false, '旧错误文案不得误判')
  c.eq(P.isImageTimeoutError(new Error('request:fail timeout')), false, '底层 socket 错误不归到本分支')
  c.eq(P.isImageTimeoutError('超时'), false, '非 Error 不得误判')
  c.eq(P.isImageTimeoutError(undefined), false, 'undefined 不得误判')
})

// ── B 组：api.ts 源码锁 ─────────────────────────────────────────────────────

// D-313 / P-152：processImage 已改走 callApi 请求工厂；timeout: requestTimeout 仍须在调用里显式出现
m.test('B1 processImage：底层与 JS 层共用同一个 55s，且显式传给 Taro.request', (c) => {
  const api = read(API)
  const body = api.slice(api.indexOf('export async function processImage'),
    api.indexOf('// 图片直存') > 0 ? api.indexOf('// 图片直存') : api.length)
  c.ok(/const requestTimeout = resolveImageRequestTimeout\(opts\.timeout\)/.test(body),
    '超时必须由纯函数解析，不得再写死数值')
  c.ok(/timeout:\s*requestTimeout/.test(body),
    '🔴 Network.request 必须显式传 timeout（network.ts 原样透传，不会自动补）')
  c.ok(/requestTimeout,\s*IMAGE_TIMEOUT_MESSAGE,/.test(body),
    'withTimeout 与底层同值，且文案来自同一常量')
  c.ok(/from '@\/lib\/image-request-policy'/.test(api), 'api.ts 须引用策略文件')
})

m.test('B2 旧三口径清除：无裸 180000 / 无「90s」错文案 / 无 opts.timeout 兜底', (c) => {
  const api = read(API)
  c.ok(!/180000/.test(api), 'api.ts 不得再出现裸 180000（假保险丝）')
  c.ok(!/图片处理超时（90s）/.test(api), '错误文案不得再写「（90s）」')
  c.ok(!/默认 90s/.test(api), 'opts.timeout 注释不得再写「默认 90s」')
  c.ok(!/opts\.timeout\s*\|\|/.test(api), '不得再用 opts.timeout || 兜底绕过封顶')
  const policy = read(POLICY)
  c.ok(/纯 JS `setTimeout`，管不了底层 socket/.test(policy) || /管不了底层 socket/.test(api),
    '源码须留「JS 定时器管不了 socket」的事故说明，防后人改回去')
})

m.test('B3 verify_ocr 接线：只在 enhance 分支、经三条件硬闸透传', (c) => {
  const api = read(API)
  const optBlock = api.slice(api.indexOf('export interface ProcessImageOpts'),
    api.indexOf('export function buildProcessImageBody'))
  c.ok(/verify_ocr\?: boolean/.test(optBlock), 'ProcessImageOpts 须接出 verify_ocr（后端契约早已存在）')
  /**
   * ⚠️ 2026-11-30 契约变更（P-076 / D-199）：请求体拼装抽成
   * `buildProcessImageBody()`，供同步端点与 jobs 通道**共用**（防两套拼装漂移），
   * 硬闸随之外移。断言改为在「构造器」内锁同一语义，并额外锁「同步端点确实用它」。
   */
  const ctor = api.slice(api.indexOf('export function buildProcessImageBody'),
    api.indexOf('export async function processImage('))
  c.ok(ctor.length > 200, '须能定位到 buildProcessImageBody 构造器')
  const enhanceBlock = ctor.slice(ctor.indexOf("if (action === 'enhance')"), ctor.indexOf("if (action === 'auto')"))
  c.ok(/resolveVerifyOcrFlag\(\{/.test(enhanceBlock), '硬闸必须在 enhance 分支内调用')
  c.ok(/extra\.verify_ocr = false/.test(enhanceBlock), '只有硬闸返回 false 才写进请求体')
  c.ok(/if \(skipOcr === false\)/.test(enhanceBlock), '判据必须严格等于 false（undefined 不写）')
  c.ok(!/verify_ocr/.test(ctor.slice(ctor.indexOf("if (action === 'auto')"))),
    '其它动作的请求体拼装不得出现 verify_ocr')
  c.ok(/data: buildProcessImageBody\(action, image_url, opts\)/.test(api),
    '同步端点必须复用该构造器（不许自己再拼一遍）')
})

// ── C 组：image-editor.tsx 源码锁 ───────────────────────────────────────────

m.test('C1 S3 四档快速通道：sr_scale=1 + verify_ocr:false + 原始底稿', (c) => {
  const ed = read(EDITOR)
  const seg = ed.slice(ed.indexOf('const runBackendPreset'), ed.indexOf("if (preset === 'bw')"))
  c.ok(seg.length > 100, '须能定位到 runBackendPreset 出口')
  c.ok(/sr_scale:\s*1/.test(seg), 'D-150：四档确认仍是不放大、原尺寸')
  c.ok(/verify_ocr:\s*false/.test(seg), 'P-075 D1：四档须显式声明快速通道')
  c.ok(/sourceOverride|enhanceBase \|\| currentSrc/.test(seg),
    '🔴 仍须把原始底稿作为 sourceOverride（不能拿 1365 预览当输入）')
  c.ok(/verify_ocr\?: boolean/.test(ed), 'handleAi opts 须接出 verify_ocr')
})

m.test('C2 x2 高清扩展不带 verify_ocr：OCR 守门一字不动', (c) => {
  const ed = read(EDITOR)
  const seg = ed.slice(ed.indexOf('const runEnhance'), ed.indexOf('const cancelEnhancePanel'))
  c.ok(seg.length > 100, '须能定位到 runEnhance')
  c.ok(!/verify_ocr/.test(seg), '⛔ runEnhance 路径不得出现 verify_ocr')
  c.ok(/sr_scale:\s*SR_SCALE/.test(seg), 'x2 超分路径仍在（守门适用对象没被删）')
  // 只数**代码行**：JSDoc 里解释契约时也会出现同样的字面量，不能算调用点。
  const code = ed.split(/\r?\n/).filter((ln) => !/^\s*(\/\/|\*|\/\*)/.test(ln)).join('\n')
  c.eq((code.match(/verify_ocr:\s*false/g) || []).length, 1,
    '全组件只有一个调用点声明关闭守门（逐点显式，不做全局开关）')
})

m.test('C3 超时弹窗：独立分支 + D-131 禁词 + 不复用「文字不易识别」', (c) => {
  const ed = read(EDITOR)
  const k0 = ed.indexOf('if (isImageTimeoutError(e))')
  c.ok(k0 > 0, 'catch 须有超时专用分支')
  const k1 = ed.indexOf('} else if (opts?.gentle_fallback)', k0)
  const seg = ed.slice(k0, k1 > 0 ? k1 : k0 + 1200)
  const modal = (seg.match(/await Taro\.showModal\(\{[\s\S]*?\n\s*\}\)/) || [''])[0]
  c.ok(modal.length > 20, '须能定位到超时弹窗参数块')
  c.ok(/title:\s*'处理时间有点长'/.test(modal), '标题不得暗示「你的照片有问题」')
  c.ok(/content:\s*IMAGE_TIMEOUT_MESSAGE/.test(modal), '文案须与 withTimeout 同源常量')
  for (const bad of ['阈值', '一致性', 'OCR', '识别率', 'HTTP', 'statusCode',
    '60s', '55s', '90s', '180', '文字不易识别', '服务返回错误']) {
    c.ok(!modal.includes(bad), `超时面客文案不得出现「${bad}」`)
  }
  const policy = read(POLICY)
  const msg = (policy.match(/export const IMAGE_TIMEOUT_MESSAGE = '([^']+)'/) || ['', ''])[1]
  c.ok(msg.length > 10, '须能取到面客文案常量')
  for (const bad of ['阈值', '一致性', 'OCR', '识别率', 'HTTP', 'statusCode', '60', '55', '90', '180']) {
    c.ok(!msg.includes(bad), `常量文案不得出现「${bad}」`)
  }
  c.ok(/isImageTimeoutError/.test(ed) && /from '@\/lib\/image-request-policy'/.test(ed),
    '组件须引用策略文件，不自己散写字符串比对')
})

// ── D 组：后端契约 / 不动清单 / 台账 ────────────────────────────────────────

m.test('D1 后端契约早已存在，编译产物含字面量 ⇒ 无需改后端 / 换 dist', (c) => {
  c.ok(/verify_ocr\?: boolean/.test(read(TYPES)), 'ProcessImageDto 契约须在')
  c.ok(/dto\.verify_ocr !== false &&/.test(read(SERVICE)), 'enhance 默认守门 + 显式 false 可跳过')
  c.ok(/imageService\.enhance\(/.test(read(CONTROLLER)), 'controller 须把 dto 原样传入（不过滤字段）')
  c.ok(/dto\.verify_ocr !== false &&/.test(read(DIST)),
    '🔴 server/dist 已含该字面量 ⇒ 前端透传即可生效，不必换 dist / 重启 gk-api')
})

m.test('D2 边界：P-075 未叠加灰度 / network 仍原样透传（image-enhance 由 P-076 另行接出）', (c) => {
  // ⚠️ 2026-11-30 契约变更：原断言是「⛔ 不得新增 image-enhance JobType（本提案不动后端）」，
  //    那是 P-075 的「不越界」边界。P-076 / D-199 已由思傅拍板新增该类型
  //    （x2 与 auto 改走 jobs 轮询，真正绕开 60s），新契约由 M149 承担。
  //    这里改为锁「P-075 自身的实质边界没被稀释」，不保留已失效的绝对表述。
  c.ok(/image-enhance/.test(read(JOB_TYPES)),
    'image-enhance 应由 P-076 引入；若消失说明被回滚，需同步 M149')
  c.ok(!/gk_flag_editor_backend_export|gk_flag_image_jobs/.test(read(JOB_TYPES)),
    '前端灰度 key 不得出现在后端任务类型文件里（灰度是设备级前端开关）')
  c.ok(/Taro\.request\(\{[\s\S]{0,300}?\.\.\.option/.test(read(NETWORK)),
    'network.ts 仍原样透传 ⇒ timeout 必须由调用方显式给')
  c.ok(!/verify_ocr/.test(read(FLAG_GLUE)) && !/verify_ocr/.test(read(HIRES)),
    'verify_ocr 不得叠加进 editorBackendExport 灰度语义')
  c.ok(/gk_flag_editor_backend_export/.test(read(HIRES)), '免发版回滚入口仍在')
})

m.test('D3 提案与台账：P-075 / D-198 已立号且含三条决策', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), 'P-075 提案须落盘')
  const p = read(PROPOSAL)
  c.ok(/提案号：P-075/.test(p) && /关联决策：D-198/.test(p), '提案元数据须合规（method:check H1）')
  for (const six of ['① 判据', '② 归因', '③ 证据', '④ 算子', '⑤ falsifier', '⑥ 验收断言']) {
    c.ok(p.includes(`### ${six}`), `六栏之 ${six} 须齐备`)
  }
  c.ok(/### ⑤ falsifier/.test(p) && /回退/.test(p), '须写明判断错了怎么回退')
  const d = read(DECISION).slice(read(DECISION).indexOf('## D-198 '))
  c.ok(d.length > 200, 'D-198 台账须落盘')
  c.ok(/覆盖性修订/.test(d), 'D-198 须明确覆盖 D-197「别关 verify_ocr」的绝对表述')
  c.ok(/未实测|未实测/.test(d) || /不得宣称/.test(d), '台账须保留诚实边界')
})

export default m
