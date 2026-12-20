// 模块 200：D-286 低对比自适应文档色阶 + 整图存母卷不算题（P-127）
//
// ── 触发（思傅 2026-12-19）──────────────────────────────────────────────────
//   同一张 828×1171 低对比样张先「增强并锐化」再自动分题，PP-StructureV3 丢整行
//   「6.若关于x的方程…」⇒ 5/6 题并成一题（7→6 项）；增亮/黑白也把浅墨洗淡。
//   另报「整图被存成一道题」，要求按方案 A：整图存为母卷/来源图（资料库），不算题，
//   拆出的题只引用母卷。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 真源常量与公式：LOW_DOC_*、applyLowContrastDocTone（LUT 2048、p1/p75 定标）
//   A2 分发：lowF>0 且非 gray 走新色阶（早退、不锐化）；gray 不动；高对比原链不变
//   B1 真跑：色阶映射（端点/中间调 γ 序/滑杆联动/兜底跨度）、低对比分发等价、高对比不变
//   C1 整图母卷后端：上传 archive_to=source → createSource（paper_source/tag 母卷，不建 timeline）；
//      POST /api/library/source；题目 content.source_doc_id/source_image_key 落库
//   C2 整图母卷前端：快速录入/自动分题/编辑器/首页/学科页改存母卷并引用；⛔ 不再建普通整图题
//   C3 夹具与实测数字一致（单张样本，仅方向）
//   D1 台账：P-127 / D-286 / 报告 / 规则 04（含未真机标注）

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M200', 'D-286/D-287 低对比自适应文档色阶（众数白场）+ 整图母卷不算题（Option A）')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-200')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT = 'src/lib/preset-pixels.ts'
const UPLOAD = 'server/src/upload/upload.controller.ts'
const LIBSVC = 'server/src/library/library.service.ts'
const LIBCTL = 'server/src/library/library.controller.ts'
const LIBTYPES = 'server/src/library/library.types.ts'
const TLSVC = 'server/src/timeline/timeline.service.ts'
const API = 'src/services/api.ts'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const EDITOR = 'src/components/image-editor.tsx'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-127-低对比自适应文档色阶与整图母卷不计数-D286.md'
const REPORT = 'docs/reports/D-286-低对比像素预设与整图母卷-20261219.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const FIXTURE = 'server/scripts/verify/fixtures/d286-low-contrast-tone.json'
const SYNC = 'scripts/sync-preset-pixels.mjs'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

function loadTs(rel, fileName) {
  const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
  const src = read(rel)
  const js = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, fileName)
  fs.writeFileSync(file, js)
  return createRequire(path.join(ROOT, 'package.json'))(file)
}

const samePixels = (a, b) => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** 构造灰度图：按 [值, 像素数] 列表铺满（RGBA 全不透明） */
function makeLevels(w, h, levels) {
  const n = w * h
  const d = new Uint8ClampedArray(n * 4)
  let k = 0
  for (const [v, cnt] of levels) {
    for (let c = 0; c < cnt && k < n; c++, k++) {
      d[4 * k] = v; d[4 * k + 1] = v; d[4 * k + 2] = v; d[4 * k + 3] = 255
    }
  }
  return d
}
const grayAt = (d, i) => d[4 * i]

m.test('A1 真源常量与公式：白场=众数−9 + 低对比归一化 0.78 + 三档 γ + 2048 LUT（⛔ 逐像素 Math.pow）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const LOW_DOC_LO_PCT = 0\.01\b/.test(s), 'D-286/D-287：黑场锚点 lo=p1（0.01）')
  c.ok(/export const LOW_DOC_WHITE_MARGIN = 9\b/.test(s), '🔴 D-287：白场=纸面众数−9（取代 D-286 的 p75 白场）')
  c.ok(/export const LOW_DOC_MODE_RADIUS = 25\b/.test(s), 'D-287：众数搜索半径 p50±25')
  c.ok(/export const LOW_DOC_MIN_SPAN = 16\b/.test(s), 'D-286：最小跨度 16（防全图同色除零）')
  c.ok(/export const LOW_DOC_ILLUM_STRENGTH = 0\.78\b/.test(s), '🔴 D-287：低对比支路归一化强度 0.78（D-255 上界）')
  c.ok(!/LOW_DOC_HI_PCT/.test(s), '⛔ D-287：不得保留 p75 白场常量（纸面会留 75% 灰带）')
  c.ok(/export const LOW_DOC_BRIGHTEN_GAMMA_BASE = 0\.75\b/.test(s) &&
    /export const LOW_DOC_BRIGHTEN_GAMMA_SLOPE = 1\.0\b/.test(s), 'D-287：增亮 γ=0.75+1.0s（s=0.5 ⇒ 1.25）')
  c.ok(/export const LOW_DOC_ENHANCE_GAMMA_BASE = 1\.1\b/.test(s) &&
    /export const LOW_DOC_ENHANCE_GAMMA_SLOPE = 1\.0\b/.test(s), '增强 γ=1.1+1.0s（s=0.5 ⇒ 1.6）')
  c.ok(/export const LOW_DOC_BW_GAMMA_BASE = 1\.4\b/.test(s) &&
    /export const LOW_DOC_BW_GAMMA_SLOPE = 1\.4\b/.test(s), '黑白 γ=1.4+1.4s（s=0.5 ⇒ 2.1）')
  const i = s.indexOf('export function applyLowContrastDocTone')
  const j = s.indexOf('export function applyReflectanceBrighten', i)
  c.ok(i > 0 && j > i, 'applyLowContrastDocTone 必须位于 applyReflectanceBrighten 之前（M167/M179 切片约定）')
  const fn = i > 0 && j > i ? s.slice(i, j) : ''
  c.ok(/new Float32Array\(GAMMA_LUT_SIZE \+ 1\)/.test(fn) && /gammaLutApply\(lut, t \* 255\)/.test(fn),
    '色阶必须走 2048 项 LUT + gammaLutApply（D-233 同口径）')
  c.ok(!/Math\.pow\(\s*g\[i\]/.test(fn), '⛔ 不许逐像素 Math.pow')
  c.ok(/const lo = at\(LOW_DOC_LO_PCT\)/.test(fn) &&
    /const p50 = at\(0\.5\)/.test(fn) &&
    /for \(let v = m0; v <= m1; v\+\+\)/.test(fn) &&
    /let white = mode - LOW_DOC_WHITE_MARGIN/.test(fn),
    'D-287：必须按本图直方图 p1 定黑场 + p50±25 找纸面众数并减余量定白场')
  c.ok(/if \(white - lo < LOW_DOC_MIN_SPAN\) white = lo \+ LOW_DOC_MIN_SPAN/.test(fn) &&
    /const span = white - lo > 0 \? white - lo : 1/.test(fn),
    '最小跨度兜底与 span 守卫须在场')
  c.ok(/let t = \(g\[i\] - lo\) \/ span/.test(fn) && /if \(t < 0\) t = 0/.test(fn) && /else if \(t > 1\) t = 1/.test(fn),
    't = clamp((g-lo)/span, 0, 1)')
})

m.test('A2 分发：lowF>0 且非 gray 用 0.78 归一化 + 新色阶（不锐化）；gray/高对比仍 0.65 原链不变', (c) => {
  const s = stripComments(read(TRUTH))
  const bi = s.indexOf("if (preset === 'brighten')")
  const bj = s.indexOf("if (preset === 'gray')", bi)
  const brighten = bi > 0 && bj > bi ? s.slice(bi, bj) : ''
  c.ok(/if \(lowF > 0\) \{[\s\S]{0,160}normalizeIllumination\(d, w, h, LOW_DOC_ILLUM_STRENGTH, ILLUM_ADAPTIVE\)[\s\S]{0,160}applyLowContrastDocTone\(d, n, w, h, 'brighten', slider\)[\s\S]{0,40}return/.test(brighten),
    '低对比 brighten：先按 0.78 归一化 + 自适应文档色阶并早退')
  c.ok(/applyReflectanceBrighten\(d, n, w, h, slider, lowMix\)/.test(brighten),
    '常规 brighten 仍走 D-265 反射率链（lowF=0 ⇒ lowMix=0 不变）')
  const gi = s.indexOf("if (preset === 'gray')")
  const gEnd = s.indexOf('if (lowF > 0)', gi)
  const gray = gi > 0 && gEnd > gi ? s.slice(gi, gEnd) : ''
  c.ok(gray.length > 100 && /stretchPercentileGray\(g, n\)/.test(gray) && !/applyLowContrastDocTone|lowMix/.test(gray),
    'gray 档零改动（不引用新色阶/lowMix）')
  c.ok(/const illumStrength = preset !== 'gray' && lowF > 0 \? LOW_DOC_ILLUM_STRENGTH : 0\.65/.test(s) &&
    /normalizeIllumination\(d, w, h, illumStrength, illumAdaptive\)/.test(s),
    '🔴 D-287：illumStrength 仅 lowF>0 且非 gray 取 0.78；gray 与高对比链仍 0.65（D-234/258 未动）')
  c.ok(/const illumStrength = [^\n]*: 0\.65/.test(s), '高对比原链常量 0.65 必须仍在')
  const lowM = s.match(/if \(lowF > 0\) \{\s*applyLowContrastDocTone\(d, n, w, h, preset, slider\)\s*return\s*\}/)
  c.ok(!!lowM && lowM.index > gi, 'enhance/bw 低对比支路必须在 gray 分支之后、原链之前早退')
  const after = lowM ? s.slice(lowM.index + lowM[0].length) : ''
  c.ok(/if \(preset === 'enhance'\) \{/.test(after) && /sharpen3x3\(/.test(after),
    '低对比 enhance 已早退 ⇒ 不会走到 sharpen3x3（不锐化）')
})

m.test('B1 真跑：白场众数−9 压白（纸面峰值 255）/ γ 序 / 滑杆 / 兜底 + 0.78 分发等价 + 高对比不变', (c) => {
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  c.eq(typeof P.applyLowContrastDocTone, 'function', 'applyLowContrastDocTone 须导出')

  // 1600 像素：5% 深墨 100、10% 灰 150、10% 中间调 180、15% 肩部 220、60% 纸面 230
  // ⇒ lo=p1=100，p50=230，众数=230，白场 white=221（D-287）
  const w = 40, h = 40, n = w * h
  const img = makeLevels(w, h, [[100, 80], [150, 160], [180, 160], [220, 240], [230, 960]])
  const atVal = (d, v) => {
    for (let i = 0; i < n; i++) if (img[4 * i] === v) return d[4 * i]
    return -1
  }
  const run = (preset, slider) => {
    const d = new Uint8ClampedArray(img)
    P.applyLowContrastDocTone(d, n, w, h, preset, slider)
    return d
  }
  const dB = run('brighten', 0.5), dE = run('enhance', 0.5), dBw = run('bw', 0.5)
  for (const [name, d] of [['brighten', dB], ['enhance', dE], ['bw', dBw]]) {
    // 🔴 D-287 核心回归：纸面主峰（230 ≥ 白场 221）必须全部压纯白，不得留 200–249 灰云
    let whitePeak = true
    for (let i = 0; i < n; i++) if (img[4 * i] === 230 && d[4 * i] !== 255) whitePeak = false
    c.ok(whitePeak, `${name}：纸面主峰（230）必须 100% 映射到 255（白场=众数−9，消掉灰云）`)
    c.eq(atVal(d, 100), 0, `${name}：低于黑场的深墨须压到 0`)
    const shoulder = atVal(d, 220)
    c.ok(shoulder >= 240 && shoulder < 255, `${name}：白场下的肩部（220）应接近白（240–254，实测 ${shoulder}）`)
    c.ok(atVal(d, 150) < atVal(d, 180) && atVal(d, 180) < shoulder, `${name}：灰度映射须单调（150 < 180 < 220）`)
  }
  const vB = (d) => atVal(d, 180)
  c.ok(vB(dB) > vB(dE) && vB(dE) > vB(dBw), `γ 越大中间调越暗（增亮 ${vB(dB)} > 增强 ${vB(dE)} > 黑白 ${vB(dBw)}）`)
  c.ok(Math.abs(vB(dB) - 152) <= 4 && Math.abs(vB(dE) - 132) <= 4 && Math.abs(vB(dBw) - 107) <= 4,
    `s=0.5 理论中间调（180 输入）：增亮 152 / 增强 132 / 黑白 107（实测 ${vB(dB)}/${vB(dE)}/${vB(dBw)}）`)
  // 滑杆联动（增亮 γ=0.75+1.0s：s=0 更亮、s=1 更暗）
  const m0 = vB(run('brighten', 0)), m1 = vB(run('brighten', 1))
  c.ok(m0 > vB(dB) && vB(dB) > m1, `增亮滑杆联动：s=0 中间调 ${m0} > s=0.5 ${vB(dB)} > s=1 ${m1}`)
  // 全图同色不产生 NaN/越界（跨度兜底）
  const flat = makeLevels(w, h, [[180, n]])
  P.applyLowContrastDocTone(flat, n, w, h, 'enhance', 0.5)
  let okFlat = true
  for (let i = 0; i < n; i++) {
    const v = flat[4 * i]
    if (!Number.isFinite(v) || v < 0 || v > 255) okFlat = false
  }
  c.ok(okFlat, '全图同色时兜底跨度 16，不得产生 NaN/越界（原实现会除零）')

  // 分发等价：低对比三档等价于 normalizeIllumination(0.78) + applyLowContrastDocTone
  const low = makeLevels(32, 32, [[95, 256], [150, 256], [150, 256], [150, 256], [150, 256], [150, 256], [150, 256], [150, 256]])
  const lw = 32, lh = 32, ln = lw * lh
  const illum = { maxStrength: 0.78, darkRatio: 0.60, flatLimit: 0.40, gainMax: 2.6 }
  for (const preset of ['brighten', 'enhance', 'bw']) {
    const d = new Uint8ClampedArray(low)
    P.applyPresetPixels(d, ln, lw, lh, preset, 'medium', 0.5)
    const ref = new Uint8ClampedArray(low)
    P.normalizeIllumination(ref, lw, lh, 0.78, illum)
    P.applyLowContrastDocTone(ref, ln, lw, lh, preset, 0.5)
    c.ok(samePixels(d, ref), `低对比 ${preset} 须等价于 normalizeIllumination(0.78) + applyLowContrastDocTone（D-287）`)
  }
  // 高对比图：brighten f=0 仍等价反射率链 lowMix=0（逐字节）
  const high = makeLevels(32, 32, [[235, 768], [50, 256]])
  const hd = new Uint8ClampedArray(high)
  P.applyPresetPixels(hd, ln, lw, lh, 'brighten', 'medium', 0.5)
  const hr = new Uint8ClampedArray(high)
  P.applyReflectanceBrighten(hr, ln, lw, lh, 0.5, 0)
  c.ok(samePixels(hd, hr), '高对比图 brighten 仍走 D-265 反射率链且 lowMix=0 逐字节一致')
})

m.test('C1 后端：archive_to=source 只建母卷资料库条目（不算题），题目引用母卷字段落库', (c) => {
  const up = stripComments(read(UPLOAD))
  c.ok(/const imageToSource = archiveTo === 'source'/.test(up), 'upload.controller：archive_to=source 开关须在场')
  c.ok(/isImage && !imageToLibrary && !imageToSource \? 'timeline' : 'library'/.test(up),
    'archive_to=source 的图片不得落 timeline（去重/建条目目标都走 library）')
  const srcIdx = up.indexOf('if (isImage && imageToSource)')
  c.ok(srcIdx > 0 && /libraryService\.createSource\(/.test(up.slice(srcIdx, srcIdx + 700)),
    'archive_to=source 分支须调 libraryService.createSource 建母卷')
  const branch = srcIdx > 0 ? up.slice(srcIdx, up.indexOf("} else if (isImage && imageToLibrary)")) : ''
  c.ok(branch && !/timelineService\.create/.test(branch), '⛔ 母卷分支不得再建 timeline(kind=image) 普通条目')
  const lib = stripComments(read(LIBTYPES)) + '\n' + stripComments(read(LIBSVC))
  c.ok(/export const LIBRARY_SOURCE_PAPER = 'paper_source'/.test(lib) &&
    /export const LIBRARY_SOURCE_PAPER_TAG = '母卷'/.test(lib), '母卷来源/标签常量须在场')
  c.ok(/async createSource\(userId: string, dto: CreateLibrarySourceDto\)/.test(lib) &&
    /source: LIBRARY_SOURCE_PAPER/.test(lib) && /tags: \[LIBRARY_SOURCE_PAPER_TAG\]/.test(lib),
    'LibraryService.createSource 须写 source=paper_source + tag=母卷')
  c.ok(/@Post\('source'\)/.test(stripComments(read(LIBCTL))), 'POST /api/library/source 路由须在场')
  const tl = stripComments(read(TLSVC))
  c.ok(/source_doc_id/.test(tl) && /source_image_key/.test(tl), 'timeline buildPayload 须落 source_doc_id/source_image_key')
})

m.test('C2 前端：快速录入/自动分题/编辑器/首页/学科页改存母卷并引用，⛔ 不再建普通整图题', (c) => {
  const api = stripComments(read(API))
  c.ok(/export function createLibrarySource\(/.test(api) && /url: '\/api\/library\/source'/.test(api),
    'api.ts 须有 createLibrarySource（POST /api/library/source）')
  c.ok(/archiveTo\?: 'library' \| 'source'/.test(api) && /library_id: up\.library_id/.test(api),
    'UploadOpts.archiveTo 支持 source 且 uploadImage 回传 library_id')
  const rec = stripComments(read(RECOGNIZE))
  const direct = rec.slice(rec.indexOf('const handleSaveImageDirect'), rec.indexOf('const subjectIndex ='))
  // D-290（2026-12-20）修订：快速录入恢复为普通题目（只有整卷/自动分题才存母卷）
  c.ok(/uploadImage\(paperImage, \{ purpose: 'save' \}\)/.test(direct) && !/archiveTo/.test(direct),
    'D-290：快速录入「以图片形式保存」须入最近题目（purpose=save，⛔ archiveTo=source 存母卷）')
  c.ok(/saveQuestionAsImage\(sid, up\.key, up\.url, up\.timeline_id\)/.test(direct) &&
    /已保存到最近题目/.test(direct),
    'D-290：快速录入直存须补学科建档并提示「已保存到最近题目」')
  const save = rec.slice(rec.indexOf('const handleSave = async () =>'), rec.indexOf('const handleSaveImageDirect'))
  c.ok(/createLibrarySource\(\{[\s\S]{0,200}file_key: srcKey/.test(save) &&
    /source_doc_id: srcRef\.docId, source_image_key: srcRef\.key/.test(save),
    '自动分题按框保存：先登记来源页母卷，每题 payload 带 source_doc_id/source_image_key（D-290 保留）')
  const editor = stripComments(read(EDITOR))
  const edSave = editor.slice(editor.indexOf('const handleSave = async () =>'), editor.indexOf('const handleConfirm = async () =>'))
  c.ok(/createLibrarySource\(/.test(edSave) && !/createTimeline\(payload\)/.test(edSave) &&
    /uploadImage\(imgSrc, \{ purpose: 'save', archiveTo: 'source' \}\)/.test(edSave),
    '编辑器保存须改存母卷（createLibrarySource / archiveTo=source），⛔ 不再 createTimeline(kind=image)')
  for (const [name, f] of [['首页', INDEX], ['学科页', SUBJECT]]) {
    const s = stripComments(read(f))
    c.ok(/archiveTo: 'source'/.test(s) && /createLibrarySource\(/.test(s), `${name}「高清/调正另存」须改存母卷`)
    c.ok(!/saveQuestionAsImage\(item/.test(s), `${name} 不得再把另存整图建成普通题条目`)
  }
  c.ok(/source_doc_id\?: string/.test(stripComments(read(API))), 'TimelineContentPayload 须声明 source_doc_id/source_image_key')
})

m.test('C3 夹具与实测数字一致（单张样本，仅方向）', (c) => {
  const f = JSON.parse(read(FIXTURE))
  c.eq(f.original.items, 7, '原图 7 题')
  c.eq(f.legacy.enhance.items, 6, '旧 enhance 6 题（5/6 合并）')
  // D-286 缺陷证据：增亮顶题 OCR 崩坏 ⇒ 只 4 框、顶题无框；纸面 ≥250 仅 45%/36.1%
  c.eq(f.d286Defect.brighten.boxes, 4, 'D-286 增亮缺陷：仅 4 框')
  c.eq(f.d286Defect.brighten.topBox, false, 'D-286 增亮缺陷：顶题无框')
  c.ok(f.d286Defect.brightenWhite250Pct === 45 && f.d286Defect.enhanceWhite250Pct === 36.1,
    'D-286 纸面发脏实测：≥250 仅 45.0% / 36.1%')
  // D-287 修复：三档 7 项 5 框、顶题有框、纸面 ≥250 ~91.6–91.9% 且 200–249 仅 2.1–2.5%
  for (const p of ['brighten', 'enhance', 'bw']) {
    const m = f.d287[p]
    c.eq(m.items, 7, `D-287 ${p}：7 项`)
    c.eq(m.boxes, 5, `D-287 ${p}：5 框（已归并）`)
    c.eq(m.topBox, true, `D-287 ${p}：顶题有框`)
    c.ok(m.white250Pct >= 91.5 && m.gray200to249Pct <= 2.6, `D-287 ${p}：纸面干净（≥250 ≥91.5%，200–249 ≤2.6%，实测 ${m.white250Pct}/${m.gray200to249Pct}）`)
    c.ok(m.chars > 500, `D-287 ${p} 字符数须在 500 以上（实测 ${m.chars}）`)
    if (p === 'brighten') c.ok(m.chars > f.d286Defect.brighten.chars, 'D-287 增亮字符数须高于 D-286 缺陷版（顶题恢复）')
  }
  c.ok(f.d287.brighten.chars === 582 && f.d287.enhance.chars === 558 && f.d287.bw.chars === 554,
    '夹具数字须与报告一致（582/558/554）')
  c.eq(f.normalControl.items, 4, '高对比样张各档仍 4 题（零回归）')
})

m.test('D1 台账：P-127/P-128 / D-286/D-287 / 报告 / 规则 04（含未真机标注）', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '缺少提案 P-127')
  const P128 = 'docs/design/method/proposals/P-128-低对比纸面净化与增亮顶题修补-D287.md'
  const R287 = 'docs/reports/D-287-低对比纸面净化与增亮顶题-20261220.md'
  c.ok(fs.existsSync(path.join(ROOT, P128)), '缺少提案 P-128')
  const log = read(DECISION)
  const i = log.indexOf('## D-286')
  c.ok(i > 0, 'decision-log.md 缺 D-286 条目')
  const sec = i > 0 ? log.slice(i, i + 14000) : ''
  c.ok(/applyLowContrastDocTone/.test(sec) && /p75/.test(sec),
    'D-286 须记录自适应文档色阶与 p1/p75 定标（历史）')
  c.ok(/paper_source|母卷/.test(sec) && /source_doc_id/.test(sec),
    'D-286 须记录母卷方案（paper_source 与拆题引用）')
  c.ok(/558/.test(sec) && /未真机/.test(sec), 'D-286 须记录实测数字与未真机标注')
  c.ok(/M200/.test(sec), 'D-286 须记录门禁 M200')
  const j = log.indexOf('## D-287')
  c.ok(j > 0, 'decision-log.md 缺 D-287 条目')
  const sec287 = j > 0 ? log.slice(j, j + 12000) : ''
  c.ok(/LOW_DOC_WHITE_MARGIN|众数/.test(sec287) && /LOW_DOC_ILLUM_STRENGTH|0\.78/.test(sec287),
    'D-287 须记录众数白场与低对比 0.78 归一化')
  c.ok(/4 框|4框/.test(sec287) && /582/.test(sec287) && /45\.00%|45%/.test(sec287) && /未真机/.test(sec287),
    'D-287 须记录增亮 4 框缺陷、纸面灰带与修复实测（582 字 / ≥250 91.89%）及未真机标注')
  const rep = read(REPORT)
  c.ok(/applyLowContrastDocTone/.test(rep) && /母卷/.test(rep) && /未真机/.test(rep) && /558/.test(rep),
    'D-286 报告须含新色阶、母卷、实测数字与未真机标注')
  c.ok(/D-287/.test(rep), 'D-286 报告须注明已被 D-287 修订白场/参数')
  c.ok(fs.existsSync(path.join(ROOT, R287)), '缺少 D-287 报告')
  if (fs.existsSync(path.join(ROOT, R287))) {
    const r287 = read(R287)
    c.ok(/众数/.test(r287) && /582/.test(r287) && /91\.89|91\.9/.test(r287) && /未真机/.test(r287),
      'D-287 报告须含众数白场、增亮 582 字/5 框、纸面 ≥250 91.89% 与未真机标注')
  }
  c.ok(read(RULE04).includes('D-286') && read(RULE04).includes('D-287'), '规则 04 须记录 D-286 与 D-287')
  try {
    execFileSync(process.execPath, [path.join(ROOT, SYNC), '--check'], { stdio: 'pipe' })
  } catch (e) {
    c.ok(false, `preset-pixels 双端不一致：${String(e.stderr || e.message).slice(0, 160)}`)
  }
})

export default m
