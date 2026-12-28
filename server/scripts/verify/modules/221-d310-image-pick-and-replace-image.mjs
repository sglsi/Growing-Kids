// 模块 221：D-310 选图入口与替换图片规则收口（image-pick + replace-image）（P-149）
//
// ── 触发（思傅 2026-12-23）───────────────────────────────────────────────────
//   按《模块化差距排查分析报告-20261223》整改顺序第 3 项「选图与替换图片」实施：
//   6 个入口各自手写「闸门 → choose → 过滤 → 取证 → 上传」，编辑器/裁剪结果归一分三套。
//   按 §零基准侧核对 / §4.3 差异保留清单：只统一「流程壳」，分辨率档 sizeType 由调用方
//   显式传入（⛔ 默认值）；替换只抽三条真机规则，业务副作用留页面/hook。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 picker 契约：双闸门串行 / sizeType 必传无默认 / api image|media / accept 过滤 /
//      normalize entry1600 写 path / logImageEntry 标注 / catch reportChooseFail 返 null
//   A2 各入口传参差异：recognize original+entry1600、board/detail/library合成/doc-editor original、
//      library单图/answer-editor/memory compressed、memory 20MB 过滤与视频直通
//   A3 replace-image 三条规则：resolveCropResult 仅 string 才 uploadImage / CropUploaded 复用 /
//      replaceImageKeyAt / replaceImageKeyByUrl / timelineImagePatch 成对换 thumb_key
//   A4 调用页接入：hook/detail/recognize/answer-editor 用共享函数、无本地 asUpload 与
//      resolveCropResult；src 内除 picker 外无 Taro.chooseMedia/chooseImage
//   B1 旧门禁同步：M220/M145/M143/M152/M51/M55/M98/M120/M197/M18/M118/M52/M53/M92
//   C1 文档闭环：P-149 / 台账 D-310 / 报告 / 规则 04 / MEMORY / 当日日志

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M221', 'D-310 选图入口与替换图片规则收口（image-pick + replace-image，P-149）')

const ROOT = path.resolve(process.cwd(), '..')
const PICK = 'src/lib/image-pick.ts'
const REPL = 'src/lib/replace-image.ts'
const HOOK = 'src/lib/use-timeline-image-editor.ts'
const DETAIL = 'src/pages/detail/index.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const LIB = 'src/pages/library/index.tsx'
const DOCED = 'src/pages/doc-editor/index.tsx'
const ANSWER = 'src/components/answer-editor.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
// 只去「整行注释」：避免 'image/*' 这类字符串里的 /* 被当成块注释开头吞掉正文
const stripComments = (s) => s.replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '').replace(/^[ \t]*\/\/[^\n]*$/gm, '')
const exists = (f) => fs.existsSync(path.join(ROOT, f))
const pickBlock = (s, idx) => s.slice(idx, idx + 560)

m.test('A1 picker 契约：双闸门串行 / sizeType 必传 / 归一写 path / 取证 / 失败收口', (c) => {
  c.ok(exists(PICK), 'src/lib/image-pick.ts 缺失')
  const raw = read(PICK)
  const s = stripComments(raw)
  c.ok(/export async function pickImages\(o: PickImagesOptions\): Promise<PickImagesResult \| null>/.test(s),
    'pickImages 须导出且签名 Promise<PickImagesResult | null>')
  for (const iface of ['PickedImageFile', 'PickedImage', 'PickImagesOptions', 'PickImagesResult']) {
    c.ok(new RegExp(`export interface ${iface}\\b`).test(s), `缺少导出类型 ${iface}`)
  }
  c.ok(/PickedImage[\s\S]{0,200}path: string/.test(s), 'PickedImage 须含最终入口路径 path')
  // 双闸门串行（GK-23-24：政策同意 → 平台授权）
  const iPol = s.indexOf('await guardPolicy(action)')
  const iPriv = s.indexOf('await guardPrivacy(action)')
  c.ok(iPol > 0 && iPriv > 0 && iPol < iPriv, '两道闸门须串行且 guardPolicy 在 guardPrivacy 之前')
  c.ok(/if \(!\(await guardPolicy\(action\)\)\) return null/.test(s) && /if \(!\(await guardPrivacy\(action\)\)\) return null/.test(s),
    '任一闸门未过须直接返回 null（不弹自己的失败文案）')
  // sizeType 必传、不做默认值（P0-4：分辨率策略不进共享层）
  c.ok(/sizeType: Array<'original' \| 'compressed'>/.test(s) && !/sizeType\?/.test(s),
    'PickImagesOptions.sizeType 须为必填（⛔ 可选/默认值）')
  c.ok(!/sizeType:\s*o\.sizeType\s*\?\?/.test(s) && !/sizeType\s*=\s*\['/.test(s),
    'picker 不得给 sizeType 注入默认档')
  c.ok((s.match(/sizeType: o\.sizeType/g) || []).length >= 2, 'chooseImage 与 chooseMedia 都须透传 o.sizeType')
  // api 分支
  c.ok(/if \(o\.api === 'image'\)[\s\S]{0,160}Taro\.chooseImage\(/.test(s), "api==='image' 须走 Taro.chooseImage")
  c.ok(/Taro\.chooseMedia\(\{[\s\S]{0,120}mediaType: \['image'\]/.test(s), '默认须走 Taro.chooseMedia 且 mediaType 限图片')
  c.ok(/sourceType = o\.sourceType \?\? \['camera', 'album'\]/.test(s), 'sourceType 默认 [camera, album]，可由调用方覆盖')
  // accept 过滤 + 去空路径
  c.ok(/const accepted = \(o\.accept \? raw\.filter\(o\.accept\) : raw\)\.filter\(\(f\) => !!f\.tempFilePath\)/.test(s),
    '须先 accept 过滤再剔除空 tempFilePath')
  c.ok(/if \(!accepted\.length\) return \{ files: \[\], rawCount \}/.test(s), '空结果返回 { files: [], rawCount }（不算失败）')
  // 入口归一：只有 entry1600 才调 normalizeEntryImage，并写 path
  c.ok(/if \(o\.normalize === 'entry1600'\)[\s\S]{0,320}normalizeEntryImage\(f\.tempFilePath, ENTRY_MAX_SIDE, tag\)[\s\S]{0,160}path: entry\.path/.test(s),
    'normalize=entry1600 须逐张 normalizeEntryImage 且写 path: entry.path')
  c.ok(/let files: PickedImage\[\] = accepted\.map\(\(f\) => \(\{ \.\.\.f, path: f\.tempFilePath \}\)\)/.test(s),
    '未归一入口 path 取 tempFilePath')
  // B-1 取证标注
  c.ok(/o\.normalize === 'entry1600' \? `original→\$\{ENTRY_MAX_SIDE\}` : o\.sizeType\.join\(','\)/.test(s),
    "取证标注须为 original→1600 或 sizeType.join(',')")
  c.ok(/logImageEntry\(o\.track \?\? 'print', o\.logTag, files, label\)/.test(s) && /if \(o\.log !== false\)/.test(s),
    '取证日志须可关（log: false）且默认打印')
  // catch 收口
  c.ok(/reportChooseFail\(e, action, o\.failHint\)[\s\S]{0,40}return null/.test(s),
    'catch 须 reportChooseFail(e, action, failHint) 并返回 null')
  c.ok(/const action = o\.action \?\? '选择图片'/.test(s), "action 默认 '选择图片'")
})

m.test('A2 各入口传参差异：原始档与压缩档分别保留，memory 过滤与视频直通不动', (c) => {
  const rec = stripComments(read(RECOG))
  const det = stripComments(read(DETAIL))
  const lib = stripComments(read(LIB))
  const doc = stripComments(read(DOCED))
  const ans = stripComments(read(ANSWER))
  const mem = stripComments(read(MEMORY))
  const pick = (s, tagRe) => {
    const i = s.search(tagRe)
    return i >= 0 ? pickBlock(s, s.lastIndexOf('pickImages(', i)) : ''
  }
  // 识别页 单张/多页/自动分题：original + entry1600
  const recMain = pick(rec, /logTag: `slot=\$\{slot\}`/)
  c.ok(recMain.length > 0, '识别页 chooseImage 须走 pickImages 且 logTag 为 slot=${slot}')
  if (recMain) {
    c.ok(/count: multi \? MAX_AUTO_PAGES : 1/.test(recMain), '识别页 count 须为 multi ? MAX_AUTO_PAGES : 1')
    c.ok(/sizeType: \['original'\]/.test(recMain), '识别页入口须显式 original')
    c.ok(/normalize: 'entry1600'/.test(recMain) && /normalizeTag: `recognize:\$\{slot\}`/.test(recMain),
      '识别页须 entry1600 且 normalizeTag=recognize:${slot}')
    c.ok(/track: 'recognize'/.test(recMain), "识别页 track 须 'recognize'")
  }
  c.ok(/setEditor\(\{ slot, src: entry\.path \}\)/.test(rec), '识别页单张须用归一后的 entry.path 打开编辑器')
  const recBoard = pick(rec, /logTag: 'recognize\/board'/)
  c.ok(recBoard.length > 0 && /sizeType: \['compressed'\]/.test(recBoard), '识别页看板加页须显式 compressed')
  // 详情页内嵌图：original + print
  const detPick = pick(det, /logTag: 'detail\/内嵌图'/)
  c.ok(detPick.length > 0 && /count: 1/.test(detPick) && /sizeType: \['original'\]/.test(detPick) && /track: 'print'/.test(detPick),
    '详情内嵌图选图须 count 1 / original / print')
  // 资料库：单图 api:image + compressed；合成 original + print
  const libSingle = pick(lib, /logTag: 'library\/single'/)
  c.ok(libSingle.length > 0 && /api: 'image'/.test(libSingle) && /sizeType: \['compressed'\]/.test(libSingle)
    && /failHint: '选择图片失败'/.test(libSingle),
    '资料库单图须 api:image / compressed / failHint')
  const libComb = pick(lib, /logTag: 'library\/合成选图'/)
  c.ok(libComb.length > 0 && /sizeType: \['original'\]/.test(libComb) && /track: 'print'/.test(libComb)
    && /failHint: '选择图片失败'/.test(libComb),
    '资料库多图合成须 original / print / failHint')
  // 文档编辑：两处 original + accept fileType image
  const docA = pick(doc, /logTag: 'doc-editor\/docx'/)
  const docB = pick(doc, /logTag: 'doc-editor\/page-manager'/)
  c.ok(docA.length > 0 && docB.length > 0, '文档编辑须两处走 pickImages（docx / page-manager）')
  for (const [label, blk] of [['docx', docA], ['page-manager', docB]]) {
    c.ok(blk.length > 0 && /sizeType: \['original'\]/.test(blk) && /accept: \(f\) => f\.fileType === 'image'/.test(blk)
      && /track: 'print'/.test(blk) && /failHint: '选图或上传失败'/.test(blk),
      `文档编辑 ${label} 须 original / accept(fileType image) / print / failHint`)
  }
  c.ok(!/guardPolicy\(/.test(doc) && !/guardPrivacy\(/.test(doc), '文档编辑页面不再直接调双闸门（已归 picker）')
  // 题答编辑器：compressed + other
  const ansPick = pick(ans, /logTag: 'answer-editor\/pick'/)
  c.ok(ansPick.length > 0 && /sizeType: \['compressed'\]/.test(ansPick) && /track: 'other'/.test(ansPick),
    '题答编辑器选图须 compressed / other（答案图不打印）')
  // 记忆页：compressed + other；20MB 过滤与 H5 分支、视频直通保留
  const memPick = pick(mem, /logTag: 'memory\/edit'/)
  c.ok(memPick.length > 0 && /sizeType: \['compressed'\]/.test(memPick) && /track: 'other'/.test(memPick),
    '记忆页图片须 compressed / other（memory 明确要压缩档）')
  c.ok(/const ok = picked\.files\.filter\(\(f\) => Number\(f\.size\) <= MEDIA_MAX_BYTES\)/.test(mem),
    '记忆页 20MB 超限过滤须留在页面')
  c.ok(/guardPolicy\('选择图片'\)/.test(mem) && /guardPrivacy\('选择图片'\)/.test(mem),
    '记忆页 H5 input 分支须保留双闸门')
  c.ok(/Taro\.chooseMedia\(\{[\s\S]{0,120}mediaType: \['video'\]/.test(mem),
    '记忆页视频不在 pickImages 范围，仍直用 chooseMedia({ mediaType: video })')
})

m.test('A3 replace-image 三条规则：仅本地路径上传 / CropUploaded 复用 / key 成对与纯函数', (c) => {
  c.ok(exists(REPL), 'src/lib/replace-image.ts 缺失')
  const s = stripComments(read(REPL))
  c.ok(/export interface ResolvedEditorImage/.test(s), '须导出 ResolvedEditorImage')
  c.ok(/export async function resolveCropResult\(\s*result: string \| CropUploaded,\s*purpose: 'attach' \| 'save' = 'attach',\s*uploadOpts\?: UploadOpts,\s*\): Promise<ResolvedEditorImage>/.test(s),
    'resolveCropResult 签名须保留 string | CropUploaded 与 purpose 默认 attach')
  c.ok(/if \(typeof result === 'string'\)[\s\S]{0,160}await uploadImage\(result, \{ purpose, \.\.\.\(uploadOpts \|\| \{\}\) \}\)/.test(s),
    '仅 typeof result === string 才 uploadImage')
  c.ok(/return \{ key: result\.key, url: result\.url, thumb_key: result\.thumb_key, thumb_url: result\.thumb_url \}/.test(s),
    'CropUploaded 须直接复用 key/url/thumb_*（⛔ 二次上传）')
  c.ok(/export function replaceImageKeyAt\(\s*keys: readonly string\[\] \| undefined,\s*index: number,\s*key: string,\s*\): string\[\]/.test(s)
    && /return \(keys \|\| \[\]\)\.map\(\(k, i\) => \(i === index \? key : k\)\)/.test(s),
    'replaceImageKeyAt 须原位替换且不改入参')
  c.ok(/export function replaceImageKeyByUrl\(/.test(s) && /const idx = list\.indexOf\(url\)/.test(s)
    && /if \(idx < 0 \|\| idx >= arr\.length\) return null/.test(s),
    'replaceImageKeyByUrl 找不到须返回 null（由调用页抛自己的文案）')
  c.ok(/export function timelineImagePatch\(up: \{ key: string; thumb_key\?: string \| null \}\)/.test(s)
    && /return \{ file_key: up\.key, thumb_key: up\.thumb_key \|\| null \}/.test(s),
    'timelineImagePatch 须成对返回 file_key 与 thumb_key（没给显式 null）')
  c.ok(/import \{ uploadImage, type CropUploaded, type UploadOpts \} from '@\/services\/api'/.test(read(REPL)),
    'replace-image 须复用 api 的 uploadImage 与 CropUploaded 类型')
})

m.test('A4 调用页接入共享归一并无残留手写选图', (c) => {
  const hook = stripComments(read(HOOK))
  const det = stripComments(read(DETAIL))
  const rec = stripComments(read(RECOG))
  const ans = stripComments(read(ANSWER))
  // hook
  c.ok(/from '@\/lib\/replace-image'/.test(hook) && !/const asUpload\s*=/.test(hook),
    '共享编辑器 hook 须删本地 asUpload 改用 replace-image')
  c.ok(/resolveCropResult\(result, 'attach'\)/.test(hook) && /replaceImageKeyAt\(/.test(hook)
    && /updateQuestion\(item\.id, \{ question_images: nextKeys \}\)/.test(hook),
    'hook 题面图分支须 resolveCropResult + replaceImageKeyAt + updateQuestion')
  c.ok(/resolveCropResult\(result, 'save', \{ archiveTo: 'source' \}\)/.test(hook) && /createLibrarySource\(/.test(hook),
    'hook enhance|auto 须 resolveCropResult save + createLibrarySource')
  // detail
  c.ok(/import \{ resolveCropResult, replaceImageKeyByUrl, timelineImagePatch \} from '@\/lib\/replace-image'/.test(det),
    '详情页须引入三条替换规则')
  c.ok(/resolveCropResult\(result, 'attach'\)/.test(det) && /timelineImagePatch\(up\)/.test(det),
    '详情页编辑器确认须用 resolveCropResult 与 timelineImagePatch')
  c.ok((det.match(/replaceImageKeyByUrl\(/g) || []).length >= 2, '详情页题面/解答两分支都须按 URL 反查下标替换')
  c.ok(/replaceImageKeyByUrl\(item\.answer_image_urls, item\.content\?\.answer_images, editorImg, up\.key\)/.test(det)
    && /replaceImageKeyByUrl\(item\.question_image_urls, item\.content\?\.question_images, editorImg, up\.key\)/.test(det),
    '两分支须按 URL 反查（URL 与 key 数组同序）并原位替换')
  c.ok(/未找到要替换的解答图/.test(det) && /未找到要替换的题面图/.test(det),
    '详情页 URL 反查失败文案须保留')
  c.ok(/handleFigureCropConfirm[\s\S]{0,900}await uploadImage\(tempPath, \{ purpose: 'attach' \}\)/.test(det),
    '详情 Canvas 本地裁剪回退仍直传（非编辑器结果路径）')
  // recognize
  c.ok(/from '@\/lib\/replace-image'/.test(rec) && /resolveCropResult\(result/.test(rec),
    '识别页须改用共享 resolveCropResult')
  c.ok(!/(const|function)\s+resolveCropResult/.test(rec), '识别页不得残留本地 resolveCropResult 定义')
  c.ok(/resolveCropResult\(result, 'attach'\)/.test(rec) && /resolveCropResult\(result\)/.test(rec),
    '识别页页图编辑与自动分题框编辑都须走共享归一')
  // answer-editor
  c.ok(/from '@\/lib\/replace-image'/.test(ans) && /resolveCropResult\(tempPath, 'attach'\)/.test(ans),
    '题答编辑器裁剪确认须走共享 resolveCropResult')
  c.ok(!/(const|function)\s+resolveCropResult/.test(ans) && !/const asUpload\s*=/.test(ans),
    '题答编辑器不得残留本地归一/上传分支')
  // 全 src 不得再有裸 chooseMedia / chooseImage（picker 之外）
  const walk = (dir) => {
    let out = []
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      const rel = `${dir}/${name}`
      const st = fs.statSync(path.join(ROOT, rel))
      if (st.isDirectory()) out = out.concat(walk(rel))
      else if (/\.(ts|tsx)$/.test(name)) out.push(rel)
    }
    return out
  }
  const offenders = walk('src')
    .filter((f) => f !== PICK && f !== MEMORY)
    .filter((f) => /Taro\.(chooseMedia|chooseImage)\s*\(/.test(stripComments(read(f))))
  c.ok(offenders.length === 0, `除 ${PICK} 外不得再有 Taro.chooseMedia/chooseImage 调用（实际：${offenders.join(', ')}）`)
  // 唯一例外：记忆页选视频（不属图片选图范围），且仅限 video
  const memRaw = stripComments(read(MEMORY))
  const memChoose = memRaw.match(/Taro\.chooseMedia\(\{[\s\S]{0,160}/g) || []
  c.ok(memChoose.length === 1 && /mediaType: \['video'\]/.test(memChoose[0]),
    '记忆页仅允许视频走 Taro.chooseMedia({ mediaType: [video] })')
  c.ok(!/Taro\.chooseImage\s*\(/.test(memRaw), '记忆页不得再有 Taro.chooseImage（图片已走 pickImages）')
})

m.test('B1 旧门禁同步：M220/M145/M143/M152/M51/M55/M98/M120/M197/M18/M118/M52/M53/M92', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  for (const [f, label] of [
    ['220-d309-inbox-list-hook-and-shared-image-editor.mjs', 'M220 A3'],
    ['145-p073-s1b-confirm-key-reuse.mjs', 'M145 B4'],
    ['143-p0-1-entry-sampling-x2-only.mjs', 'M143 A4'],
    ['152-p079-entry-resolution.mjs', 'M152 A'],
    ['51-library-image-combine.mjs', 'M51 A5'],
    ['55-inline-figure-detail.mjs', 'M55 A3'],
    ['98-d139-doc-refresh-upload-limit.mjs', 'M98 C5'],
    ['120-answer-image-edit-ocr.mjs', 'M120 A2'],
    ['197-d283-multi-page-vlm-box-refine-and-overlay-unify.mjs', 'M197 B5'],
  ]) {
    const s = mod(f)
    c.ok(s.includes('D-310') && (s.includes('image-pick.ts') || s.includes('replace-image.ts')),
      `${label} 须同步 D-310 并指向 image-pick / replace-image`)
  }
  c.ok(mod('18-frontend-gates.mjs').includes('D-310'), 'M18 修复（downloadFile header）须登记 D-310')
  c.ok(mod('118-save-keeps-unanchored-figures.mjs').includes('qSymbolDock') &&
    mod('118-save-keeps-unanchored-figures.mjs').includes('showConfirmBar'),
    'M118 A5 须检查两分支题干 qSymbolDock 符号能力接线（D-351）')
  const m52 = mod('52-library-folders-and-preview.mjs')
  c.ok(m52.includes('D-156') && m52.includes('folder-tree'), 'M52 A2/A7 须按 D-156 物理删除与 D-274 共享 lib 断言')
  c.ok(mod('53-recognize-seq-crop.mjs').includes('FramedInput'), 'M53 A13 须按 D-307 FramedInput 断言')
  c.ok(mod('92-d133-explicit-content-index-status.mjs').includes('D-279'), 'M92 C2 须按 D-279 后台默认索引导向断言')
})

m.test('C1 文档闭环：P-149 / 台账 D-310 / 报告 / 规则 04 / MEMORY / 当日日志', (c) => {
  const proposal = read('docs/design/method/proposals/P-149-选图入口与替换图片规则收口-D310.md')
  c.ok(proposal.includes('P-149') && proposal.includes('D-310') && proposal.includes('falsifier'), '提案 P-149 须含编号/决策号/falsifier')
  c.ok(proposal.includes('L1') && proposal.includes('L2') && proposal.includes('L3'), '提案须含 L1/L2/L3 判据')
  const dec = read('docs/design/method/decision-log.md')
  c.ok(dec.includes('## D-310') && dec.includes('P-149'), '决策台账须登记 D-310（引用 P-149）')
  const report = read('docs/reports/D-310-选图入口与替换图片规则收口-20261223.md')
  c.ok(report.includes('基准侧核对') && report.includes('M221'), '报告须写明基准侧核对与门禁')
  const rule = read('.workbuddy/memory/rules/04-接口与前端.md')
  c.ok(rule.includes('D-310') && rule.includes('pickImages') && rule.includes('resolveCropResult'), '规则 04 须登记 D-310')
  const mem = read('.workbuddy/memory/MEMORY.md')
  c.ok(mem.includes('D-310') && mem.includes('pickImages'), 'MEMORY 须登记 D-310')
  const log = read('.workbuddy/memory/2026-12-23.md')
  c.ok(log.includes('D-310') && log.includes('M221'), '当日日志须记录 D-310 与 M221')
})

export default m
