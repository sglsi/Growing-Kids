// 模块 98：D-139 两件真机故障的回归锁
//
// ① iOS「勾 3 题生成练习卷，但我的文档找不到」——**不是没生成**。
//    生产 documents 表里确实有新行（复习资料-2026/11/23.pdf），
//    但前端 subject 页用 `docsLoaded` 当「已拉过就永不重拉」的闸门，
//    而它一旦置 true 全仓没有任何复位点 ⇒ 「先看过我的文档 → 回科目勾题 →
//    汇总页导出 → 返回 → 再点我的文档」这条最自然的路径一次请求都不发，
//    界面停在导出前的内存列表。
//
// ② iOS「记忆页图片上传仍不可用」——生产日志实锤 `413 File too large`。
//    compressForUpload 旧实现**只按扩展名**判断是不是图片，而 iOS chooseMedia
//    临时路径常无扩展名（wxfile://tmp_xxx）⇒ 压缩被整段跳过 ⇒ iPhone 原图
//    二三十 MB 直传 ⇒ 撞后端 multer 20MB 上限，且只透出英文给用户看。
//
// 本模块锁住：进文档视图必刷新、压缩不再看扩展名、本地体积守卫与 413 中文归因、
// 记忆页选时拦截 + 完整失败原因。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M98', 'D-139 文档列表刷新与上传体积上限')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

m.test('C1 切到「我的文档」必须每次刷新，docsLoaded 不得当永不重拉的闸门', (c) => {
  const s = read('src/pages/subject/index.tsx')
  const fn = slice(s, 'const switchView = (v:', 'useDidShow(')
  c.ok(fn.length > 0, 'switchView 须存在')
  c.ok(/void loadDocs\(\{ silent: docsLoaded \}\)/.test(fn), '切到 docs 须无条件发起 loadDocs（已加载过则静默刷新）')
  c.ok(!/if \(!docsLoaded\)\s*void loadDocs\(\)/.test(fn), '🔴 不得再出现 `if (!docsLoaded)` 的一次性闸门')

  const eff = slice(s, "// P-036 D2：文件夹/学科筛选变化时重新拉", 'const resetAndLoad')
  c.ok(/if \(view === 'docs'\) void loadDocs\(\{ silent: true \}\)/.test(eff), '筛选变化时视图在 docs 即重拉')
  c.ok(!/view === 'docs' && docsLoaded/.test(eff), '筛选重拉不得再依赖 docsLoaded')
})

m.test('C2 列表加载失败要复位并说人话（本页没有下拉刷新）', (c) => {
  const s = read('src/pages/subject/index.tsx')
  const fn = slice(s, 'const loadDocs = async', '// ---------- P-036 D2：我的文档文件夹')
  c.ok(fn.includes('setDocsLoaded(false)'), '失败须复位 docsLoaded，下次进本视图走非静默加载')
  c.ok(!fn.includes('请下拉重试'), '⛔ 本页无 enablePullDownRefresh，文案不得承诺下拉')
  c.ok(/资料列表没加载成功/.test(fn), '须给可理解的失败提示')
})

m.test('C3 图片压缩不再以扩展名为前置条件（iOS 临时路径常无扩展名）', (c) => {
  const s = read('src/services/api.ts')
  const fn = slice(s, 'async function compressForUpload', 'export interface UploadFileResult')
  c.ok(fn.length > 0, 'compressForUpload 须存在')
  c.ok(!/if \(!\/\\\.\(jpe\?g\|png\|webp\|bmp\|heic\|heif\)\$\/i\.test\(filePath\)\) return filePath/.test(fn),
    '🔴 不得再用扩展名白名单直接 return 原图（这正是 iOS 413 的根因）')
  // D-229：`getImageInfo` 读不出 WebP ⇒ 测尺寸改走唯一测量模块（仍在模块内首选 getImageInfo）
  c.ok(fn.includes('tryMeasureImageSize') && /if \(!w \|\| !h\) return filePath/.test(fn),
    '须用能解码 WebP 的测量模块读出宽高来判定是不是图片（读不出才原样返回）')
  c.ok(fn.includes('UPLOAD_SOFT_BYTES'), '体积超软阈值也要压，不能只看长边')
  c.ok(fn.includes('for (const quality of [UPLOAD_COMPRESS_QUALITY, 60])'), '压不动时须降质量再试一轮')
})

m.test('C4 本地体积守卫 + 413 中文归因，错误体不能变成 SyntaxError', (c) => {
  const s = read('src/services/api.ts')
  const fn = slice(s, 'export async function uploadFile(', 'export async function uploadImage')
  c.ok(fn.length > 0, 'uploadFile 须存在')
  c.ok(/if \(finalSize > UPLOAD_HARD_LIMIT\)/.test(fn), '上传前须量体积并拦住超限文件')
  c.ok(/文件太大（\$\{mb\}MB，上限 20MB）/.test(fn), '本地拦截须给中文原因与体积')
  c.ok(fn.includes('res.statusCode === 413'), '须识别 413')
  c.ok(fn.includes('文件太大（超出 20MB 上限）'), '413 须转成中文，不得原样透出 File too large')
  c.ok(/catch \{\s*body = undefined\s*\}/.test(fn), 'JSON.parse 须容错：413/502 可能返回纯文本或 HTML')
  c.ok(/const quotaCode =[\s\S]{0,200}QUOTA_BYTES/.test(fn), '配额 413 仍要能与体积 413 区分')
})

m.test('C5 记忆页选时就拦超限，失败原因要完整可读', (c) => {
  const s = read('src/pages/memory/edit.tsx')
  c.ok(/const MEDIA_MAX_BYTES = 19 \* 1024 \* 1024/.test(s), '须有与后端 20MB 对齐的上限常量')
  // D-310：选图统一走 pickImages（src/lib/image-pick.ts，files 为归一后结果），超限跳过逻辑不变
  const pickImg = slice(s, 'const ok = picked.files.filter', 'const arr = ok.map')
  c.ok(pickImg.includes('已跳过'), '超限图片须提示已跳过，不能静默丢弃')
  const pickVideo = slice(s, 'const f = res.tempFiles[0]', 'setMedia((prev) => [...prev, {')
  c.ok(/Number\(f\.size\) > MEDIA_MAX_BYTES/.test(pickVideo), '视频选完即拦，别等保存才 413')
  c.ok(/请选 20MB 以内/.test(pickVideo), '视频超限须说清上限')

  // D-145：部分保存的收尾文案在 payload 之后，切片扩到 catch
  const save = slice(s, 'const failed = uploaded.filter', '} catch (e) {')
  c.ok(save.includes('Taro.showModal'), '失败须用弹窗展示完整原因（toast 12 字会把原因截断）')
  // D-145：改成「部分保存」后，文案要说明失败项留在页面上、补传不会重复建条
  c.ok(/不会重复创建记录/.test(save) || /已上传成功的不会重复上传/.test(save),
    '须告诉用户已成功的部分不会重传 / 不会重复建条')
  c.ok(!/firstErr\.slice\(0, 12\)/.test(save), '⛔ 不得再把原因截成 12 字')
})

m.test('C6 归档标题跟着用途走，别让「练习卷」变成「复习资料-日期」（D-166 口径）', (c) => {
  const summary = read('src/pages/summary/index.tsx')
  // D-166：标题统一为 buildDocumentTitle（科目 · N题 · 日期）；D-142：手工模式走 combineToPdf(..., title)
  // ⇒ 标题提到公共变量，两种导出路径都必须把它显式传下去（不得依赖后端默认名）
  c.ok(/import \{ buildDocumentTitle \} from '@\/utils\/document-title'/.test(summary)
    && /const title = buildDocumentTitle\(questions, subjects, activeSubject\)/.test(summary)
    && /combineToPdf\(manualIds, format, withAnswers, title\)/.test(summary)
    && /exportDocument\(\{[\s\S]{0,400}\btitle,\s*\n\s*\}\)/.test(summary),
  '汇总页两条导出路径都须显式传 title（buildDocumentTitle：科目 · N题 · 日期）')

  const ctrl = read('server/src/document/document.controller.ts')
  c.ok(/this\.pdfService\.combine\(userId, ids, 'pdf', withAnswers, body\.title\)/.test(ctrl),
    'PDF 分支须把原始 body.title 传给 combine（带默认值的 title 会覆盖成「题目汇总」）')

  const svc = read('server/src/pdf/pdf.service.ts')
  c.ok(/async combine\([\s\S]{0,400}title\?: string,/.test(svc), 'combine 须接受可选标题')
  const pdf = slice(svc, 'async combineIntoPdf', 'async combineIntoDocx')
  c.ok(/titleOverride && titleOverride\.trim\(\)/.test(pdf), '显式标题须优先于默认名')
  c.ok(/复习资料（含答案）-\$\{day\}\.pdf/.test(pdf), '不传标题时仍要保留旧默认名（向后兼容）')
})

export default m
