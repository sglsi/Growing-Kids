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

// ── 2026-12-20 D-291 同步：低对比专用色阶 applyLowContrastDocTone / LOW_DOC_* 已随统一引擎退场；
//   本模块 A1/A2/B1 改锁统一锚点（纸面峰左肩白场 + p1 黑场）与四档同管线；
//   C1/C2/C3/D1（整图母卷不算题 + 历史夹具 + 台账）不变。
//
const m = new Module('M200', 'D-286/D-287 低对比自适应文档色阶 + 整图母卷不算题（D-291 统一引擎口径）')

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

m.test('A1 真源：D-291 统一锚点常量 + 2048 LUT（旧 LOW_DOC 低对比专用曲线已退场）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_PAPER_LO = 0\.75\b/.test(s) && /export const PRESET_PAPER_HI = 1\.08\b/.test(s),
    'D-291：纸面峰搜索区间 [0.75,1.08]（每图自适应锚点取代低对比专用色阶）')
  c.ok(/export const PRESET_SHOULDER_FRAC = 0\.06\b/.test(s),
    '白场=纸面峰左肩密度降到峰值的 6% 处（取代旧「众数−9 / p75」）')
  c.ok(/export const PRESET_INK_PCT = 0\.01\b/.test(s) && /export const PRESET_MIN_SPAN = 0\.08\b/.test(s),
    '黑场=反射率 p1；最小跨度 0.08 兜底（防全图同色除零）')
  c.ok(/export const PRESET_LUT_SIZE = 2048\b/.test(s), '色阶 LUT 2048 项（D-233 同口径）')
  c.ok(!/LOW_DOC_ILLUM_STRENGTH|LOW_DOC_WHITE_MARGIN|LOW_DOC_LO_PCT|LOW_DOC_HI_PCT|applyLowContrastDocTone/.test(s),
    '⛔ D-291：旧 LOW_DOC_* 低对比专用常量/函数必须已删除（按图分类另开曲线是「修一张坏另一张」根因）')
  const i2 = s.indexOf('export function applyPresetPixels')
  const fn = s.slice(i2)
  c.ok((fn.match(/Math\.pow\(/g) || []).length === 1 && /255 \* Math\.pow\(t, gamma\)/.test(fn),
    '色阶 LUT 建表只允许一次 Math.pow（2049 项），⛔ 逐像素 Math.pow')
  c.ok(/const LUTN = PRESET_LUT_SIZE/.test(fn) && /if \(k >= LUTN\) \{\s*out = lut\[LUTN\]/.test(fn),
    'LUT 末桶边界必须直取 lut[LUTN]（防越界 NaN）')
})

m.test('A2 分发：四档同一条管线（仅 PRESET_GAMMA / enhance 末尾锐化不同），无 lowF 早退', (c) => {
  const s = stripComments(read(TRUTH))
  const fn = s.slice(s.indexOf('export function applyPresetPixels'))
  const branches = fn.match(/preset === '[a-z]+'/g) || []
  c.eq(branches.join(','), "preset === 'original',preset === 'enhance'",
    '🔴 D-291：applyPresetPixels 内只允许 original 守卫与 enhance 末尾锐化；⛔ 无 gray/brighten/bw/lowF 早退')
  c.ok(!/lowContrastFactor|lowF|lowMix|applyLowContrastDocTone|applyReflectanceBrighten|applyDocumentBwPixels|normalizeIllumination/.test(fn),
    '⛔ 四档不得各走一条旧链；全部走同一反射率 → 自适应锚点 → LUT')
  c.ok(/PRESET_PAPER_LO = 0\.75\b/.test(s) && /PRESET_SHOULDER_FRAC = 0\.06\b/.test(s),
    '锚点四档统一（无按档肩部倍率/专属曲线）')
  const ei = s.indexOf("if (preset === 'enhance')")
  const tail = ei >= 0 ? s.slice(ei) : ''
  c.ok(/sharpen3x3\(d, w, h, sharpen\)/.test(tail) && /PRESET_SHARPEN_MAX/.test(s),
    'enhance 只在统一色阶之后锐化（D-231 上限 0.45），其余三档不锐化')
})

m.test('B1 真跑：锚点压白/墨深/单调/滑杆联动/强度统一/退化图安全', (c) => {
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  c.eq(typeof P.applyPresetPixels, 'function', 'applyPresetPixels 须导出')
  const mk = () => {
    const w = 64, h = 64, n = w * h
    const d = new Uint8ClampedArray(n * 4)
    const tag = new Uint8Array(n)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        let v = 230, tg = 0
        if (y >= 8 && y < 16 && x >= 8 && x < 56) { v = 100; tg = 1 }
        else if (y >= 24 && y < 32 && x >= 8 && x < 28) { v = 160; tg = 2 }
        else if (y >= 24 && y < 32 && x >= 30 && x < 52) { v = 200; tg = 3 }
        d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = v
        d[4 * i + 3] = 255
        tag[i] = tg
      }
    }
    return { w, h, n, d, tag }
  }
  const meanOf = (d, tag, t) => {
    let sum = 0, cnt = 0
    for (let i = 0; i < tag.length; i++) if (tag[i] === t) { sum += d[4 * i]; cnt++ }
    return cnt ? sum / cnt : 0
  }
  const run = (preset, slider, strength = 'medium') => {
    const im = mk()
    const d = new Uint8ClampedArray(im.d)
    const anc = P.applyPresetPixels(d, im.n, im.w, im.h, preset, strength, slider)
    return { d, tag: im.tag, anc }
  }
  for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
    const r = run(preset, 0.5)
    c.ok(r.anc && r.anc.white > r.anc.inkLevel && r.anc.white <= 1.01 && r.anc.white >= 0.75,
      `${preset}：自适应锚点须满足 0.75 ≤ white ≤ 1.01 且 white > ink（实测 white=${r.anc?.white.toFixed(3)} ink=${r.anc?.inkLevel.toFixed(3)}）`)
    c.eq(meanOf(r.d, r.tag, 0), 255, `${preset}：纸面主峰（230）须全部压纯白（消掉灰云）`)
    c.eq(meanOf(r.d, r.tag, 1), 0, `${preset}：深墨（100）须压到 0`)
    c.ok(meanOf(r.d, r.tag, 2) < meanOf(r.d, r.tag, 3) && meanOf(r.d, r.tag, 3) < 255,
      `${preset}：中间调须单调且低于纸面（160 < 200 < 纸面）`)
  }
  // 中间调（取块内部避开锐化边缘）：γ 越小越亮 ⇒ 灰度(1.025) > 增亮(1.425) > 增强(1.675) > 黑白(1.900)
  const interiorMid = (preset) => {
    const r = run(preset, 0.5)
    let sum = 0, cnt = 0
    for (let y = 26; y <= 29; y++) {
      for (let x = 11; x <= 25; x++) {
        const i = y * 64 + x
        if (r.tag[i] === 2) { sum += r.d[4 * i]; cnt++ }
      }
    }
    return cnt ? sum / cnt : 0
  }
  const gOrder = ['brighten', 'enhance', 'gray', 'bw'].map((p) => run(p, 0.5).anc.gamma)
  c.ok(gOrder[2] < gOrder[0] && gOrder[0] < gOrder[1] && gOrder[1] < gOrder[3],
    `gamma 表序（灰度 ${gOrder[2].toFixed(3)} < 增亮 ${gOrder[0].toFixed(3)} < 增强 ${gOrder[1].toFixed(3)} < 黑白 ${gOrder[3].toFixed(3)}）`)
  const mid = (p) => interiorMid(p)
  c.ok(mid('gray') > mid('brighten') && mid('brighten') > mid('enhance') && mid('enhance') > mid('bw'),
    `gamma 越小中间调越亮（实测 灰度 ${mid('gray').toFixed(0)} > 增亮 ${mid('brighten').toFixed(0)} > 增强 ${mid('enhance').toFixed(0)} > 黑白 ${mid('bw').toFixed(0)}）`)
  // 滑杆联动：s=0 更亮、s=1 更暗
  for (const preset of ['brighten', 'enhance', 'gray', 'bw']) {
    const v0 = meanOf(run(preset, 0).d, mk().tag, 2)
    const v5 = meanOf(run(preset, 0.5).d, mk().tag, 2)
    const v1 = meanOf(run(preset, 1).d, mk().tag, 2)
    c.ok(v0 > v5 && v5 > v1, `${preset} 滑杆须单调（s0 ${v0.toFixed(0)} > s.5 ${v5.toFixed(0)} > s1 ${v1.toFixed(0)}）`)
  }
  // 强度档四档统一 ±0.05 gamma：weak 更亮 > medium > strong 更暗
  const vm = (st) => meanOf(run('gray', 0.5, st).d, mk().tag, 2)
  c.ok(vm('weak') > vm('medium') && vm('medium') > vm('strong'),
    `强度档须四档统一（weak ${vm('weak').toFixed(0)} > medium ${vm('medium').toFixed(0)} > strong ${vm('strong').toFixed(0)}）`)
  // 全图同色不产生 NaN/越界
  const flat = new Uint8ClampedArray(40 * 40 * 4)
  for (let i = 0; i < 40 * 40; i++) { flat[4 * i] = flat[4 * i + 1] = flat[4 * i + 2] = 180; flat[4 * i + 3] = 255 }
  P.applyPresetPixels(flat, 1600, 40, 40, 'enhance', 'medium', 0.5)
  let okFlat = true
  for (let i = 0; i < 1600; i++) {
    const v = flat[4 * i]
    if (!Number.isFinite(v) || v < 0 || v > 255) okFlat = false
  }
  c.ok(okFlat, '全图同色时最小跨度兜底，不得产生 NaN/越界')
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
  // D-300 修订（思傅 2026-12-22）：分题母卷不再登记成资料库条目——母卷随题保存，
  // 同一张母卷只存一张原图，拆出的每道题写 source_image_key / source_image_keys 链接它。
  c.ok(!/createLibrarySource\(/.test(save) && !/source_doc_id/.test(save),
    'D-300：自动分题按框保存不得再建资料库母卷 / 不再写 source_doc_id')
  c.ok(/const sourceKeysByPage = new Map<number, string>\(\)/.test(save) &&
    /source_image_key: srcKeys\[0\], source_image_keys: srcKeys/.test(save),
    'D-300：自动分题每题写 source_image_key / source_image_keys（多题共用同一母卷 key）')
  const editor = stripComments(read(EDITOR))
  const edSave = editor.slice(editor.indexOf('const handleSave = async () =>'), editor.indexOf('const handleConfirm = async () =>'))
  c.ok(/createLibrarySource\(/.test(edSave) && !/createTimeline\(payload\)/.test(edSave) &&
    /uploadImage\(imgSrc, \{ purpose: 'save', archiveTo: 'source' \}\)/.test(edSave),
    '编辑器保存须改存母卷（createLibrarySource / archiveTo=source），⛔ 不再 createTimeline(kind=image)')
  const editorHook = stripComments(read('src/lib/use-timeline-image-editor.ts'))
  c.ok(/archiveTo: 'source'/.test(editorHook) && /createLibrarySource\(/.test(editorHook),
    '共享编辑器 hook「高清/调正另存」须改存母卷（D-309 收口首页/学科页共用实现）')
  for (const [name, f] of [['首页', INDEX], ['学科页', SUBJECT]]) {
    const s = stripComments(read(f))
    c.ok(/from '@\/lib\/use-timeline-image-editor'/.test(s), `${name} 须接入共享编辑器 hook（另存母卷规则在 hook 内）`)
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
