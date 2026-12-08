// 模块 163：D-229 图片尺寸测量单一实现（WebP 必须可解）（2026-12-07）
//
// ── 触发 ────────────────────────────────────────────────────────────────────
//   思傅 2026-12-07 报障三条连成一串（**发生在电脑端微信开发者工具**；2026-12-08 澄清
//   手机端 iOS/安卓都正常）：
//     ① 图片编辑器里选一个模式、点「确定」后**一直转圈**（显示「增强并锐化处理中…」），
//        开发者工具里同时有错误；
//     ② 结果只能**以原图保存**；
//     ③ 保存后再进编辑器 → 「图片加载失败，请退出重试」，退出重试依旧。
//
// ── 定因（只在**开发者工具逻辑层**取证，`platform: devtools`）────────────────
//   🔴 范围：工具 ≠ 真机。真机的 `getImageInfo` 能读 WebP（手机端一直正常），
//      本模块要保证的是「工具里能验」+「真机零影响」（第一跳仍是 getImageInfo，成功即原路返回）。
//   同一张合法 WebP（RIFF/WEBP、245KB、922×1280）：
//     · `wx.downloadFile`  → 200 成功，tempFilePath 正常
//     · `wx.getImageInfo`  → **`getImageInfo:fail invalid`**
//     · 同尺寸 PNG 走同一个 `getImageInfo` → 成功（1×1 探针亦成功）
//     · Canvas2D 的 `canvas.createImage()` → 成功解出 **922×1280**
//   本项目的库内图 / 后端成品 / display·thumb 派生物**全是 WebP**
//   ⇒ 所有「先 getImageInfo 再决定怎么办」的地方都会把正常 WebP 判成坏图：
//     · `handleAi` 结果校验抛「处理结果不是有效图片」⇒ 回退原图（现象②）
//     · `openImage` 抛错 ⇒ `previewError` ⇒ 「图片加载失败，请退出重试」（现象③）
//     · 失败弹窗被 `showLoading({mask:true})` 遮住 ⇒ 用户只看到转圈（现象①）
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A 唯一实现存在，且**带回退**（离屏画布解码 WebP）+ 有超时兜底
//   B ⛔ 业务代码不许再裸调 `Taro.getImageInfo` / `wx.getImageInfo`（只能经本模块）
//   C 失败出口：弹窗前必须先 `hideLoadingSafe()`；「取不回结果」不得说成「文字不易识别」
//   D 文档：D-229 必须存在于决策日志
//
// ── 诚实边界 ────────────────────────────────────────────────────────────────
// ⛔ 本模块只保证「代码路径正确」；未在真机上复现过该故障（真机正常），
//    ⛔ 不许把本模块说成「修好了线上 bug」——它是补齐验收环境的解码能力 + 去掉单一 API 硬依赖。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M163', 'D-229 图片尺寸测量单一实现（WebP 可解）')

const ROOT = path.resolve(process.cwd(), '..')
const MEASURE = 'src/lib/image-measure.ts'
const EDITOR = 'src/components/image-editor.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const SRC = 'src'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 粗略去注释：只用于「⛔ 不许出现」类断言，避免历史说明里的词造成误判 */
const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

/** 递归收集 src 下的 ts/tsx 源文件 */
function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(p)
  }
  return out
}

/* ==================== A 组：唯一实现存在且带回退 ==================== */

m.test('A1 `src/lib/image-measure.ts` 必须存在（唯一实现）', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, MEASURE)),
    '🔴 D-229：`src/lib/image-measure.ts` 缺失 —— 所有读图片尺寸的调用点都必须经它，' +
    '否则 WebP 又会被 `getImageInfo` 判成坏图（编辑器「图片加载失败」的根因）')
})

m.test('A2 必须带回退：`getImageInfo` 优先 + 离屏画布解码 WebP', (c) => {
  const s = read(MEASURE)
  c.ok(/Taro\.getImageInfo\(\{ src \}\)/.test(s),
    '首选仍是 `getImageInfo`（快、无副作用）：它是 PNG/JPG 的最短路径')
  c.ok(/createOffscreenCanvas/.test(s),
    '🔴 必须有离屏画布回退：`getImageInfo` 读不出 WebP，实测只有 Canvas2D 的 `createImage()` 能解出宽高')
  c.ok(/createImage\(\)/.test(s),
    '🔴 回退必须用 `canvas.createImage()`（与本地预览同一个解码器），⛔ 别用 getImageInfo 重试')
})

m.test('A3 兜底必须有超时与复用（不许把上传链路挂住）', (c) => {
  const s = read(MEASURE)
  c.ok(/CANVAS_MEASURE_TIMEOUT_MS/.test(s),
    '🔴 离屏画布必须有有限等待：非图片（PDF/docx/视频）在个别基础库上既不 onload 也不 onerror')
  c.ok(/canvasUnavailable/.test(s),
    '画布创建失败要记住，⛔ 别在每次调用里重试创建')
  c.ok(/export async function tryMeasureImageSize/.test(s) && /export async function measureImageSize/.test(s),
    '必须同时提供「不抛错」与「抛错」两种语义：前者给「先问一句是不是图片」的调用点，' +
    '后者给「必须拿到尺寸才能继续」的调用点')
})

/* ==================== B 组：业务代码不许裸调 ==================== */

m.test('B1 ⛔ 业务代码不得再裸调 `Taro.getImageInfo` / `wx.getImageInfo`', (c) => {
  const files = walk(path.join(ROOT, SRC))
  const bad = []
  for (const f of files) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/')
    if (rel === MEASURE) continue // 本模块内部就是唯一允许的地方
    const code = stripComments(fs.readFileSync(f, 'utf8'))
    if (/Taro\.getImageInfo\s*\(|wx\.getImageInfo\s*\(/.test(code)) bad.push(rel)
  }
  c.ok(bad.length === 0,
    `🔴 D-229：以下文件仍裸调 getImageInfo（WebP 一律 fail invalid）：${bad.join(', ')}。` +
    '改走 `@/lib/image-measure` 的 `measureImageSize` / `tryMeasureImageSize`')
})

m.test('B2 编辑器开图与 AI 结果两条关键路径都已改走测量模块', (c) => {
  const s = read(EDITOR)
  c.ok(/from '@\/lib\/image-measure'/.test(s), '编辑器必须从测量模块导入')
  c.ok(/import \{ measureImageSize \}/.test(s), '编辑器用抛错型 `measureImageSize`（读不出即失败，不许静默）')
  const hits = (s.match(/measureImageSize\(/g) || []).length
  c.ok(hits >= 6,
    `编辑器里的取尺寸点应全部替换（当前 ${hits} 处）：开图 / AI 结果 / 旋转 / 裁剪 / 压缩 / 失败回退`)
})

/* ==================== C 组：失败出口的时序与归因 ==================== */

m.test('C1 弹任何错误窗之前必须先收 loading（否则用户只看到转圈）', (c) => {
  const s = read(EDITOR)
  // 只取 handleAi 的 catch 段：从 `} catch (rawErr) {` 到函数结尾标记
  const i = s.indexOf('} catch (rawErr) {')
  c.ok(i > 0, '找不到 handleAi 的 catch 段（结构变了就要同步本断言）')
  const tail = s.slice(i, i + 6000)
  const hideIdx = tail.indexOf('hideLoadingSafe()')
  const modalIdx = tail.search(/Taro\.showModal\(|showAiErrorDetail\(/)
  c.ok(hideIdx >= 0, '🔴 失败路径必须先 `hideLoadingSafe()`')
  c.ok(modalIdx >= 0, '失败路径应当有弹窗出口（不许只留 toast）')
  c.ok(hideIdx < modalIdx,
    '🔴 D-229：`hideLoadingSafe()` 必须出现在第一个弹窗之前 —— `showLoading({mask:true})` 的遮罩会盖住弹窗，' +
    '用户看到的就是「一直转圈圈」（思傅 2026-12-07 原话）')
})

m.test('C2 「取不回结果」不得说成「文字不易识别」', (c) => {
  const s = read(EDITOR)
  c.ok(/localPipelineError/.test(s),
    '🔴 D-229：下载/解码失败与「图片质量不佳」必须分开归因 —— ' +
    '把客户端故障说成「文字不易识别」会让用户去重拍，问题永远修不掉（P-074 R2）')
  c.ok(/这次没能完成处理/.test(s), '本地链路失败要用中性标题')
})

/* ==================== D 组：文档 ==================== */

m.test('D1 决策日志必须记录 D-229', (c) => {
  const s = read(DECISION)
  c.ok(/## D-229/.test(s), '`docs/design/method/decision-log.md` 缺 D-229')
  c.ok(/getImageInfo/.test(s) && /WebP|webp/.test(s),
    'D-229 必须写明证据（getImageInfo 读不出 WebP），否则下一个人会以为是「图片坏了」')
})

export default m
