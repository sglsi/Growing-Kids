// 模块 169：D-235 摆正失败不许静默（UVDoc 重试 + 降级告知）（2026-12-08）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅手机识别一张**纸面弯曲 + 带透视**的试卷，「中间一部分内容未被识别」；
//   手动「自动调正」后识别率明显变高。问「是不是每次识别前都该先调正」。
//   实测（docs/reports/OCR前置摆正-弯曲图实测与建议-20261208.md，同一张图）：
//     完全不摆正 / 轻量几何（auto 四角 + deskew + 透视，跳 UVDoc）：**119 字符 / 4 锚点**
//     UVDoc（rectify 默认 true）：**378 字符 / 10 锚点**，输出尺寸 900×617 → 972×689
//   ⇒ 识别链路**本来就在摆正**，不需要再加一道；真问题是 **UVDoc 失败时静默回落 deskew**：
//     `rectifyBySidecar` 任何失败返回 null → image-dewarp `catch → console.warn`，
//     界面无任何提示 ⇒ 用户看到的就是「识别突然少了中段」。
//
// ── 本次改动（P0）────────────────────────────────────────────────────────────
//   ① `rectifyBySidecarDetailed`：失败分类（disabled/not-ready/timeout/http/http-4xx/empty/error）
//      + 自动重试一次（只对可自愈的快速失败）+ 尝试次数与耗时回传；
//   ② `StraightenOutput.rectifyFailed/rectifyErrorCode/rectifyReason/rectifyAttempts`
//      → `LayoutContext` → `/api/image/ocr-page` 的 `rectify_failed` + `notice`；
//   ③ 降级结果**不进缓存**（否则「重新识别」永远拿到同一份缺页结果 = 修复没生效）；
//   ④ 前端收到 notice 弹窗说清「没摆平 / 可能缺行 / 可以怎么做」。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 诊断入口与失败分类在场（⛔ 别退回「失败一律 null」）
//   A2 超时类失败 ⛔ 不许重试（微信 55s 硬顶，90s×2 必然拖死链路）
//   A3 摆正链路必须走 detailed 版且把失败透传出去（⛔ 不许再用吞异常的旧入口）
//   A4 ocr-page 必须下发 notice/rectify_failed，且降级结果不进缓存；用户文案 ⛔ 不露内部细节
//   A5 前端必须把 notice 弹给用户（⛔ 不许只 console）
//   A6 决策台账 D-235 在场

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M169', 'D-235 摆正失败不许静默（UVDoc 重试 + notice）')

const ROOT = path.resolve(process.cwd(), '..')
const RECTIFY = 'server/src/image/image-rectify.ts'
const DEWARP = 'server/src/image/image-dewarp.ts'
const LAYOUT = 'server/src/image/wrongq-layout.ts'
const SERVICE = 'server/src/image/image.service.ts'
const API = 'src/services/api.ts'
const PAGE = 'src/pages/recognize/index.tsx'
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

m.test('A1 诊断入口：失败必须分类，⛔ 不许「失败一律 null」', (c) => {
  const s = stripComments(read(RECTIFY))
  c.ok(/export async function rectifyBySidecarDetailed\(/.test(s),
    '🔴 D-235：必须有可诊断入口 —— 旧 `rectifyBySidecar` 把失败原因全丢掉，就是静默降级的源头')
  c.ok(/export type RectifyFailureCode[\s\S]{0,600}'disabled'[\s\S]{0,200}'not-ready'[\s\S]{0,200}'timeout'[\s\S]{0,200}'http'/.test(s),
    '失败分类至少要有 disabled / not-ready / timeout / http / empty（重试与告知靠它区分）')
  c.ok(/attempts:\s*number/.test(s) && /elapsedMs:\s*number/.test(s), 'RectifyOutcome 必须回传尝试次数与耗时')
  c.ok(/OCR_RECTIFY === '0'[\s\S]{0,200}code: 'disabled'/.test(s),
    '⛔ OCR_RECTIFY=0（用户/运维主动关闭）**不是故障**，必须自成一类，不许当降级弹提示')
})

m.test('A2 🔴 超时类失败 ⛔ 不许重试（55s 硬顶下重试必然拖死链路）', (c) => {
  const s = stripComments(read(RECTIFY))
  const line = s.split('\n').find((l) => l.includes('const RETRYABLE')) ?? ''
  c.ok(/new Set/.test(line), '必须有 RETRYABLE 白名单集合')
  c.ok(!/'timeout'/.test(line),
    '🔴 超时**不在**可重试集合里：单次上限 90s，重试一次 180s，微信 request 硬顶 55s ' +
      '（D-198）⇒ 必然把整条链路拖死。只许重试「很快就失败」的自愈类错误')
  c.ok(/RECTIFY_RETRY_BUDGET_MS/.test(s) && /retrySkipped\s*[=:]\s*'budget'/.test(s),
    '必须留重试预算闸（默认 25s），并用 retrySkipped 记录为何没重试')
})

m.test('A3 摆正链路必须走 detailed 版并把失败透传出去', (c) => {
  const dw = stripComments(read(DEWARP))
  c.ok(/rectifyBySidecarDetailed\(/.test(dw), 'image-dewarp 必须调诊断入口')
  c.ok(!/await rectifyBySidecar\(/.test(dw),
    '⛔ 不许再在摆正链路里用吞异常的旧入口（那是 D-235 的原始病灶）')
  c.ok(/rectifyFailed = true/.test(dw) && /rectifyFailed\?: boolean/.test(dw),
    '失败必须置 rectifyFailed 并写进 StraightenOutput（否则上层无从得知）')
  c.ok(/const withRect = \(out: StraightenOutput\)/.test(dw),
    '用 withRect 统一并字段 —— 直铺 6 处 return 迟早漏一处（漏的那处就是下一次静默降级）')
  const lay = stripComments(read(LAYOUT))
  c.ok(/rectifyFailed: st\.rectifyFailed === true/.test(lay), 'LayoutContext 必须透传 rectifyFailed')
  c.ok(/rectifyFailed\?: boolean/.test(lay), 'LayoutContext 需要有该字段')
})

m.test('A4 ocr-page 必须下发 notice，且降级结果不进缓存', (c) => {
  const svc = stripComments(read(SERVICE))
  c.ok(/rectify_failed: true/.test(svc), 'ocr-page 结果必须带 rectify_failed')
  c.ok(/notice: rectifyNotice/.test(svc), '必须带 notice（沿用「有降级就必须告知」的既有约定）')
  c.ok(/if \(ref && out\.rectify_failed !== true\) await this\.ocrCache\.set\(ref, out\)/.test(svc),
    '🔴 降级结果⛔ 不许进缓存：一旦写进去，用户点「重新识别」仍拿同一份缺页结果 ⇒ 修复等于没做')
  // 用户文案不得泄露内部细节（D-131）
  const i = svc.indexOf('title: \'页面未能自动摆正\'')
  c.ok(i > 0, 'notice 标题必须是「页面未能自动摆正」这类用户能懂的话')
  const seg = svc.slice(i, i + 400)
  c.ok(!/侧车|UVDoc|HTTP|deskew|字符数|阈值/.test(seg),
    '⛔ 用户文案不许出现侧车/UVDoc/HTTP/字符数/阈值（D-131）：只说没摆平、可能缺行、怎么办')
  c.ok(/(缺行|漏掉|可能少)/.test(seg), '必须说清后果：结果可能缺行/漏内容')
  c.ok(/(自动调正|重拍|编辑)/.test(seg), '必须给出下一步（自动调正/重拍）')
})

m.test('A5 前端必须把 notice 弹给用户', (c) => {
  const api = stripComments(read(API))
  c.ok(/rectify_failed: data\?\.rectify_failed === true/.test(api), 'api.ts 必须透传 rectify_failed')
  c.ok(/notice: data\?\.notice/.test(api), 'api.ts 必须透传 notice')
  c.ok(/export interface OcrPageNotice \{/.test(api), 'notice 需要显式类型（ocr-page 返回体没有 debug）')
  const page = stripComments(read(PAGE))
  c.ok(/if \(r\.notice\?\.title\)/.test(page) && /showModal\(\{[\s\S]{0,200}title: r\.notice\.title/.test(page),
    '⛔ 收到 notice 必须弹窗（只 console 等于没告知：用户看不到）')
})

m.test('A7 行为：OCR_RECTIFY=0 ⇒ disabled（不是故障，attempts=0，旧入口仍返回 null）', async (c) => {
  // 单编 image-rectify.ts（与 M146 A0 同法），跑**真实函数**而不是正则——
  // 「主动关闭被判成降级」会让每个用户都看到"没摆正"告警，这条契约必须被执行验证。
  const TMP = path.join(ROOT, 'server', '.tmp', 'm169')
  fs.mkdirSync(TMP, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, RECTIFY),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
      '--esModuleInterop',
      '--moduleResolution', 'node',
    ],
    { stdio: 'pipe' },
  )
  const RECT = await import('file://' + path.join(TMP, 'image', 'image-rectify.js'))
  c.eq(typeof RECT.rectifyBySidecarDetailed, 'function', '编译产物里应有 rectifyBySidecarDetailed')

  const prev = process.env.OCR_RECTIFY
  process.env.OCR_RECTIFY = '0'
  try {
    const o = await RECT.rectifyBySidecarDetailed(Buffer.alloc(8))
    c.eq(o.ok, false, 'OCR_RECTIFY=0 必须 ok=false')
    c.eq(o.code, 'disabled', '必须归类 disabled —— 主动关闭 ≠ 降级，不许弹提示')
    c.eq(o.attempts, 0, '关闭时不该有任何尝试（也不许重试）')
    const legacy = await RECT.rectifyBySidecar(Buffer.alloc(8))
    c.eq(legacy, null, '兼容入口保持旧语义：失败一律 null（M146 A4 依赖）')
  } finally {
    if (prev === undefined) delete process.env.OCR_RECTIFY
    else process.env.OCR_RECTIFY = prev
  }
})

m.test('A8 编辑器「自动调正」也要说：摆不平不许照样回「完成」', (c) => {
  const svc = stripComments(read(SERVICE))
  const at = svc.lastIndexOf("method: 'geometric-dewarp'")
  const seg = svc.slice(at, at + 2200)
  c.ok(/rectifyFailed: true/.test(seg), '成功分支的 debug 必须带 rectifyFailed（否则排查只能靠猜）')
  c.ok(/notice/.test(seg) && /未能摆平/.test(seg),
    '🔴 UVDoc 失败在编辑器链路会照样返回"完成"⇒ 用户看到"点了没反应"。必须带 notice 说明')
  c.ok(/四角拉框/.test(seg), '文案要给出下一步（四角拉框 / 换图重试）')
})

m.test('A6 决策台账 D-235 在场且记录实测对比', (c) => {
  const log = read(DECISION)
  c.ok(/## D-235/.test(log), '`docs/design/method/decision-log.md` 缺 D-235')
  const i = log.indexOf('## D-235')
  const seg = log.slice(i, i + 6000)
  c.ok(/119/.test(seg) && /378/.test(seg),
    'D-235 必须写清实测：轻量几何 119 字符 vs UVDoc 378 字符（不然后人会以为 deskew 够用）')
  c.ok(/(重试|retry)/.test(seg), '必须记录「快速失败重试一次、超时不重试」的取舍')
})

export default m
