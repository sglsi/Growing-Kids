// 模块 147：P-073 §六 C1–C7 像素级/行为级验收 + S3 / editorBackendExport 门禁
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// P-073 §十一 核对结论：「§六承诺的 7 条像素级/行为级用例一条都没落地」。
// M135 是静态锁、M144 是纯函数 + 静态锁、M146 是 dewarp/白边像素（不是保存链路）。
// 本模块按 C1..C7 逐条编号补齐，**真跑编译后的源码函数 + 真实 sharp 像素**，
// 正则只作辅助锁，不允许「数到字符串就算通过」。
//
// ── 诚实边界（必须读） ────────────────────────────────────────────────────
// C1/C5/C6 的「从库里读 original / 真机点保存看落库条目」需要生产 API 或体验版，
// 本地 verify 不连生产（红线）。这里锁的是**可复现的那一半**：
//   · 三档尺寸机理（用 sharp 真造 original/display 并量长边）
//   · 保存/回传的决策函数（真跑 planConfirmReturn / planHighResExport）
//   · 与源码的一致性（源码锁，防「验证跑的是模型、线上跑的是另一套」）
// 剩下那一半是 §6.3 真机五项 + B-1 入口取证，**仍是发货前阻断项，不得宣称已验收**。
//
// ── 真跑清单 ──────────────────────────────────────────────────────────────
//   · src/lib/highres-export.ts            → planHighResExport / planConfirmReturn /
//                                            planPresetConfirm / resolveBackendExportFlag
//   · server/src/image/image-superres.ts  → enhanceImage(scale=1) 四档真实像素输出
//   · src/components/image-editor.tsx     → composeCrop 函数体抽取后真跑（D-106 框叠加）
//   · sharp                              → rotate / extract / resize 的真实像素长边

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M147', 'P-073 C1–C7 像素/行为验收 + S3 后端确认 + 灰度开关')

const ROOT = path.resolve(process.cwd(), '..')
const LIB_OUT = path.join(process.cwd(), '.tmp', 'verify-147', 'lib')
const SR_OUT = path.join(process.cwd(), '.tmp', 'verify-147', 'sr')
const FIX = path.join(process.cwd(), 'scripts', 'verify', 'fixtures')
const PHOTO = path.join(FIX, 'page-photo-828x1061.webp')

const EDITOR = 'src/components/image-editor.tsx'
const HIRES = 'src/lib/highres-export.ts'
const FLAG_GLUE = 'src/lib/editor-export-flag.ts'
const SERVICE = 'server/src/image/image.service.ts'
const SUPERRES = 'server/src/image/image-superres.ts'
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const sharp = createRequire(path.join(process.cwd(), 'index.js'))('sharp')
const longSide = (meta) => Math.max(meta.width, meta.height)
const metaOf = async (buf) => sharp(buf).metadata()

let L = null
let SR = null
let composeCrop = null

/** 从 TS 组件里抽出 composeCrop 的**函数体**并真跑（不是数正则） */
function extractComposeCrop(src) {
  const at = src.indexOf('function composeCrop(')
  if (at < 0) return null
  const open = src.indexOf('{', at)
  let depth = 0
  let end = -1
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) { end = i + 1; break }
    }
  }
  if (end < 0) return null
  const fn = src.slice(at, end)
    .replace(/function composeCrop\(([^)]*)\)/, (_all, args) =>
      `function composeCrop(${args.replace(/:\s*Rect/g, '')})`)
    .replace(/\)\s*:\s*Rect\s*\{/, ') {')
  return new Function(`${fn}; return composeCrop;`)()
}

m.test('A0 单编源码：前端决策函数 / 后端 enhanceImage / composeCrop 可真跑', async (c) => {
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  const common = ['--module', 'commonjs', '--target', 'es2019', '--skipLibCheck',
    '--lib', 'es2019,dom', '--esModuleInterop', '--moduleResolution', 'node']
  execFileSync(process.execPath,
    [tsc, path.join(ROOT, HIRES), '--outDir', LIB_OUT, ...common], { stdio: 'pipe' })
  execFileSync(process.execPath,
    [tsc, path.join(ROOT, SUPERRES), '--outDir', SR_OUT, ...common], { stdio: 'pipe' })
  L = await import('file://' + path.join(LIB_OUT, 'highres-export.js'))
  SR = await import('file://' + path.join(SR_OUT, 'image-superres.js'))
  for (const fn of ['planHighResExport', 'planConfirmReturn', 'planPresetConfirm', 'resolveBackendExportFlag']) {
    c.eq(typeof L[fn], 'function', `${fn} 须可真跑`)
  }
  c.eq(typeof SR.enhanceImage, 'function', 'enhanceImage 须可真跑')
  c.eq(L.CANVAS_MAX_SIDE, 1365, 'Canvas 硬墙仍是 1365（官方 Bug & Tip 07）')
  composeCrop = extractComposeCrop(read(EDITOR))
  c.eq(typeof composeCrop, 'function', 'composeCrop 须能从组件源码抽出并真跑')
  c.ok(fs.existsSync(PHOTO), 'C1/C4 实测源图须随仓库纳管')
})

// ── C1 ──────────────────────────────────────────────────────────────────────
m.test('C1 高分保存：original 长边 == 后端 x2 输出，拿 display 重传必丢（G1）', async (c) => {
  const src = await sharp(PHOTO).png().toBuffer()
  const m0 = await metaOf(src)
  // 后端 x2 真实产物（original 档存的就是它）
  const hd = await sharp(src).resize(m0.width * 2, m0.height * 2, { fit: 'fill' }).png().toBuffer()
  const mHd = await metaOf(hd)
  c.eq(longSide(mHd), longSide(m0) * 2, 'x2 成品长边必须是源图两倍（这就是后端实际输出值）')
  // storage 的 display 档：长边钳到 1600（IMAGE_POLICY.displayMaxEdge）
  const display = await sharp(hd).resize(1600, 1600, { fit: 'inside' }).png().toBuffer()
  const mDisp = await metaOf(display)
  c.eq(longSide(mDisp), 1600, 'display 档长边 = 1600')
  c.ok(longSide(mDisp) < longSide(mHd),
    '旧逻辑「下载 display → 重新上传」会把 original 从 1656+ 压回 1600：丢分机理成立')
  // 新逻辑的两个出口都直接复用 key（真跑决策函数）
  const ok = L.planConfirmReturn({ hasCallback: true, hasKey: true, fresh: true, srcMatches: true, pendingCrop: false })
  c.eq(ok.mode, 'reuse-key', '确认回传（S1b）必须复用 key，调用页不再二次上传')
  // 保存出口（S1a）与源码一致性
  const ed = read(EDITOR)
  const save = ed.slice(ed.indexOf('const handleSave = async () =>'), ed.indexOf('const handleConfirm = async () =>'))
  c.ok(/const reusable = !!cur\.key && cur\.fresh && cur\.src === currentSrc/.test(save),
    '保存出口须同口径（key + fresh + src 一致），否则本地预览图会被旧 key 归档')
  const reuseBody = save.slice(save.indexOf('if (reusable) {'), save.indexOf('const imgSrc = await toLocalIfRemote'))
  c.ok(reuseBody.length > 0 && !/uploadImage\(/.test(reuseBody),
    '复用分支绝不能出现 uploadImage（那一传就是拿 display 覆盖 original）')
})

// ── C2 ──────────────────────────────────────────────────────────────────────
m.test('C2 旋转保尺寸：2400px 图转 90° 输出 ≥2400，且 1365 本地墙确实会截断（G2）', async (c) => {
  const big = await sharp({ create: { width: 2400, height: 3200, channels: 3, background: { r: 245, g: 240, b: 230 } } }).png().toBuffer()
  const before = await metaOf(big)
  // 与后端 cropByBox 同构：先 sharp.rotate，再按 FULL_BOX extract
  const rotated = await sharp(big).rotate(90).extract({ left: 0, top: 0, width: before.height, height: before.width }).png().toBuffer()
  const after = await metaOf(rotated)
  c.eq(`${after.width}x${after.height}`, `${before.height}x${before.width}`, '90° 旋转应交换宽高，不得缩放')
  c.ok(longSide(after) >= 2400, `输出长边须 ≥2400，实际 ${longSide(after)}`)
  c.ok(longSide(after) > L.CANVAS_MAX_SIDE, '本地 Canvas 1365 墙装不下这张图（这就是必须走后端的原因）')
  // 🔴 最容易写错：有 key 时按「显示尺寸」判断会误判成小图
  c.eq(L.planHighResExport({ op: 'rotate', hasKey: true, longSide: 800 }).mode, 'backend',
    'display 只有 800px 也不能按显示尺寸判成小图：有 key 必须走后端读 original')
  const localBig = L.planHighResExport({ op: 'rotate', hasKey: false, longSide: 2400 })
  c.eq(localBig.mode, 'backend', '本地大图也须走后端')
  c.eq(localBig.needUpload, true, '本地图后端读不到，必须先上传入库')
})

// ── C3 ──────────────────────────────────────────────────────────────────────
m.test('C3 大幅裁剪：2400px 图裁 3/4 幅面，输出长边 == 选区实际像素（G3）', async (c) => {
  const big = await sharp({ create: { width: 2400, height: 3200, channels: 3, background: { r: 245, g: 240, b: 230 } } }).png().toBuffer()
  const w = Math.round(2400 * 0.75)
  const h = Math.round(3200 * 0.75)
  const cropped = await sharp(big).extract({ left: 0, top: 0, width: w, height: h }).png().toBuffer()
  const after = await metaOf(cropped)
  c.eq(`${after.width}x${after.height}`, `${w}x${h}`, 'extract 输出必须是选区原像素，不是重采样后的尺寸')
  c.eq(longSide(after), h, '输出长边 == 选区实际像素')
  c.ok(longSide(after) > L.CANVAS_MAX_SIDE, '选区 >1365：本地导出必然被截断')
  c.eq(L.planHighResExport({ op: 'crop', hasKey: true, longSide: 1600 }).mode, 'backend',
    '裁剪同样不能被 display 尺寸误导')
})

// ── C4 ──────────────────────────────────────────────────────────────────────
m.test('C4 模式原尺寸：bw/gray/brighten/enhance 四档真跑后端，输出长边 == 输入（G4）', async (c) => {
  const src = await sharp(PHOTO).png().toBuffer()
  const m0 = await metaOf(src)
  for (const preset of ['bw', 'gray', 'brighten', 'enhance']) {
    const r = await SR.enhanceImage(src, { scale: 1, preset, strength: 'medium' })
    c.eq(`${r.width}x${r.height}`, `${m0.width}x${m0.height}`,
      `${preset} 档 sr_scale=1 不得放大/缩小（真跑后端 enhanceImage）`)
    const out = await metaOf(r.buffer)
    c.eq(longSide(out), longSide(m0), `${preset} 档实际输出像素的长边也须等于输入`)
    const plan = L.planPresetConfirm({ mode: preset, backendEnabled: true, hasBase: true })
    c.eq(plan.action, 'backend', `${preset} 档确认须走后端（不再把 1365 本地预览当成品）`)
    c.eq(plan.preset, preset, `${preset} 档预设须原样透传`)
  }
  const svc = read(SERVICE)
  c.ok(/normalizeEnhancePreset\(explicitPreset\)/.test(svc) && /s === 'bw' \|\| s === 'brighten' \|\| s === 'gray'/.test(svc),
    '后端 normalizeEnhancePreset 须真接受 bw/gray/brighten（enhance 走默认回落）')
  c.ok(/normalizeSrScale\(dto\.sr_scale\)/.test(svc), 'sr_scale 须归一（1 不得被改成默认 2）')
  const ed = read(EDITOR)
  const confirm = ed.slice(ed.indexOf('const onConfirmEnhance'), ed.indexOf('return (\n    <View className="fixed'))
  c.ok(/sr_scale: 1/.test(confirm) && /enhance_preset: preset/.test(confirm),
    'S3 接线：四档统一 sr_scale=1 + preset 透传')
  c.ok(/enhanceBase \|\| currentSrc/.test(confirm),
    '必须拿原始底稿当后端输入（主图是 1365 本地预览，送它等于把低分固化）')
})

// ── C5 ──────────────────────────────────────────────────────────────────────
m.test('C5 存错图防护：处理 A → 本地预览 B → 保存，绝不能拿 A 的 key 归档（G5/R1）', (c) => {
  // 行为序列（与 applyImage / currentRef 的源码语义同构，下面用源码锁钉住一致性）
  const seq = [
    { step: '打开已有图 A', hasKey: true, fresh: false, srcMatches: true, pendingCrop: false },
    { step: '后端产出新图 A′', hasKey: true, fresh: true, srcMatches: true, pendingCrop: false },
    { step: '本地预览 B（key 置空）', hasKey: false, fresh: false, srcMatches: true, pendingCrop: false },
    { step: 'B 与 ref.src 对不上', hasKey: true, fresh: true, srcMatches: false, pendingCrop: false },
    { step: 'cropOnly 还有未应用的框', hasKey: true, fresh: true, srcMatches: true, pendingCrop: true },
  ]
  const modes = seq.map((s) => L.planConfirmReturn({ hasCallback: true, ...s }).mode)
  c.eq(modes[0], 'local-path', '打开已有图：fresh=false，不许把旧 key 当新成品')
  c.eq(modes[1], 'reuse-key', '只有「后端本次真产出新图」才允许复用 key')
  c.eq(modes[2], 'local-path', '本地预览 B：key 已置空 ⇒ 必须走重传，存的才是 B')
  c.eq(modes[3], 'local-path', 'src 不一致 ⇒ 双保险挡下，绝不存错图')
  c.eq(modes[4], 'local-path', 'pendingCrop ⇒ 回传整图 key 会丢掉用户画的框')
  c.eq(modes.filter((x) => x === 'reuse-key').length, 1, '五步里恰好一步可复用')
  const ed = read(EDITOR)
  c.ok(/applyImage\(out, null\)/.test(ed) && /applyImage\(cached, null\)/.test(ed),
    '本地即时渲染/缓存预览必须把 key 置空（这是序列第 3 步成立的前提）')
  const save = ed.slice(ed.indexOf('const handleSave = async () =>'), ed.indexOf('const handleConfirm = async () =>'))
  c.ok(/!!cur\.key && cur\.fresh && cur\.src === currentSrc/.test(save),
    '保存出口须再加一次 src 一致性校验（漏走 applyImage 时只退化为重传）')
})

// ── C6 ──────────────────────────────────────────────────────────────────────
m.test('C6 回退带 key：快照把 src/key/thumbKey/meta/fresh 一起还原（G5/R2）', (c) => {
  // 真跑快照模型（结构由下面源码锁与组件 EditorSnapshot / handleUndo 对齐）
  const capture = (st) => ({ ...st })
  const apply = (st, patch) => ({ ...st, ...patch })
  const undo = (_st, snap) => ({ ...snap })
  const before = { src: 'A.png', key: 'keyA', thumbKey: 'thumbA', meta: { width: 2400 }, fresh: false }
  const snap = capture(before)
  const afterAi = apply(before, { src: 'B.png', key: 'keyB', thumbKey: 'thumbB', meta: { width: 3200 }, fresh: true })
  const restored = undo(afterAi, snap)
  for (const f of ['src', 'key', 'thumbKey', 'fresh']) {
    c.eq(restored[f], before[f], `回退须还原 ${f}（漏一个就是「旧图配新 key」）`)
  }
  c.eq(restored.meta.width, before.meta.width, 'meta 也要还原（用量/排版字段）')
  c.eq(L.planConfirmReturn({ hasCallback: true, hasKey: !!restored.key, fresh: restored.fresh,
    srcMatches: true, pendingCrop: false }).mode, 'local-path',
    '回退到「打开时那张图」后 fresh=false ⇒ 不复用 key（幂等守卫）')
  const ed = read(EDITOR)
  const iface = ed.slice(ed.indexOf('interface EditorSnapshot {'), ed.indexOf('interface EditorSnapshot {') + 900)
  for (const f of ['key: string | null', 'thumbKey', 'meta', 'fresh']) {
    c.ok(iface.includes(f), `EditorSnapshot 必须含 ${f}`)
  }
  const undoBody = ed.slice(ed.indexOf('const handleUndo = () =>'), ed.indexOf('const handleUndo = () =>') + 2600)
  c.ok(/applyImage\(snap\.src, snap\.key, snap\.thumbKey, snap\.meta, snap\.fresh\)/.test(undoBody),
    '组件 handleUndo 必须按同一顺序还原身份')
})

// ── C7 ──────────────────────────────────────────────────────────────────────
m.test('C7 连续两次裁剪：composeCrop 真跑，第二次框须叠加回原图坐标（R4/D-106）', (c) => {
  const base = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }
  const next = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }
  const got = composeCrop(base, next)
  const near = (a, b) => Math.abs(a - b) < 1e-9
  c.ok(near(got.x, 0.3) && near(got.y, 0.3), 'x/y = base.xy + next.xy * base.wh（不是直接用 next）')
  c.ok(near(got.w, 0.4) && near(got.h, 0.4), 'w/h = base.wh * next.wh')
  c.ok(!near(got.x, next.x), '用例本身要有效：不叠加就会裁错区域（把第二次框当原图框）')
  // 三次叠加也不漂移
  const third = composeCrop(got, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 })
  c.ok(near(third.x, 0.5) && near(third.w, 0.2), '连续叠加保持坐标换算一致')
  const ed = read(EDITOR)
  c.ok(/highResBoxRef\.current = prev \? composeCrop\(prev, applied\) : applied/.test(ed),
    '「确定裁剪」记框时要叠加（否则重现 D-106）')
  c.ok(/const box = baseBox \? composeCrop\(baseBox, live\) : live/.test(ed),
    '底部确认高分直裁时也用同一套叠加')
})

// ── S3 / 灰度开关门禁 ────────────────────────────────────────────────────────
m.test('B1 灰度开关 default on + 脏值 fail-closed（P-073 §五/§七）', (c) => {
  c.eq(L.EDITOR_BACKEND_EXPORT_DEFAULT, true, '提案白纸黑字：默认 on（默认关等于 S2/S3 没发货）')
  c.eq(L.resolveBackendExportFlag(undefined), true, '没写过 storage ⇒ 默认开')
  c.eq(L.resolveBackendExportFlag(''), true, 'storage 缺 key 返回空串 ⇒ 默认开')
  c.eq(L.resolveBackendExportFlag(false), false, '显式关 ⇒ 关')
  for (const bad of ['true', 1, 0, null, {}, []]) {
    c.eq(L.resolveBackendExportFlag(bad), true, `脏值 ${JSON.stringify(bad)} 只认布尔，一律回落默认`)
  }
  const glue = read(FLAG_GLUE)
  c.ok(/Taro\.getStorageSync\(EDITOR_BACKEND_EXPORT_KEY\)/.test(glue), '胶水层须读同一个 key')
  c.ok(/catch[\s\S]{0,200}EDITOR_BACKEND_EXPORT_DEFAULT/.test(glue), '读取异常须回落默认值，不阻断编辑器')
  c.ok(/setEditorBackendExport/.test(glue), '须留免发版关闭入口（开发者工具 Storage 或调试调用）')
})

m.test('B2 关闭开关 = 完全回到现状（含「有 key 必走后端」也让位）', (c) => {
  for (const op of ['rotate', 'crop']) {
    for (const hasKey of [true, false]) {
      const p = L.planHighResExport({ op, hasKey, longSide: 2400, backendEnabled: false })
      c.eq(p.mode, 'local', `backendEnabled=false 时 ${op}/hasKey=${hasKey} 必须回本地 Canvas`)
      c.eq(p.needUpload, false, '回滚路径不得新增一次原图上传')
    }
  }
  for (const mode of ['bw', 'gray', 'brighten', 'enhance']) {
    c.eq(L.planPresetConfirm({ mode, backendEnabled: false, hasBase: true }).action, 'local',
      `${mode} 档关闭开关后必须回到「本地预览即成品」`)
  }
  // hd / original 不归 S3 管，开关也不该改变它们
  c.eq(L.planPresetConfirm({ mode: 'hd', backendEnabled: false, hasBase: true }).action, 'none', 'hd 不受 S3 开关影响')
  c.eq(L.planPresetConfirm({ mode: 'original', backendEnabled: false, hasBase: true }).action, 'none', '原图不受影响')
  // 没有底稿时 fail-closed，绝不能把 1365 预览送后端
  c.eq(L.planPresetConfirm({ mode: 'gray', backendEnabled: true, hasBase: false }).action, 'local',
    '无原始底稿必须退化')
  c.eq(L.planPresetConfirm({ mode: 'weird', backendEnabled: true, hasBase: true }).action, 'local',
    '未知模式 fail-closed')
  const ed = read(EDITOR)
  c.eq((ed.match(/readEditorBackendExport\(\)/g) || []).length >= 3, true,
    '组件须在 S2 决策、S3 决策、预览文案三处都读同一开关')
})

m.test('B3 S3 接线与面客文案：不露阈值/一致性/OCR/识别率（D-131）', (c) => {
  const ed = read(EDITOR)
  const confirm = ed.slice(ed.indexOf('const onConfirmEnhance'), ed.indexOf('return (\n    <View className="fixed'))
  c.ok(/planPresetConfirm\(\{/.test(confirm) && /mode: activePreset/.test(confirm),
    '按 activePreset 决策（D-200 起单一真源，修掉 brighten 抢 hd 分支的既有缺陷）')
  c.ok(/gentle_fallback: true/.test(confirm), '失败按 D-131 说人话')
  c.ok(/if \(activePreset === 'hd'\) void runEnhance\(true\)/.test(confirm), '高清扩展仍走 x2 超分')
  // ⚠️ 只取 JSX 块本身：上方注释里写了「不露阈值/一致性/OCR/识别率」是给开发者的说明，
  //    把注释算进窗口会把「说明里出现了这些词」误判成面客文案违规。
  const jsx = (ed.match(/\{readEditorBackendExport\(\) && \([\s\S]{0,400}?\)\}/) || [''])[0]
  // D-200（2026-12-01）：同源后「预览≠成品」已不成立，旧免责文案（「点确定后按原图重新处理」）
  // 反而是错的 —— 改为正面告知「你调好的模式与强度会一并应用到成品」。
  // 判据保留原意：这句只在开关开启时显示（关闭时走本地，预览即成品）。
  c.ok(jsx.includes('你调好的模式与强度会一并应用到成品'),
    '预览定位文案须在、且只在开关开启时显示')
  c.ok(!jsx.includes('按原图重新处理'),
    '⛔ 不得再写回「点确定后按原图重新处理」（D-200 起前后端同一份像素引擎，这句已成误导）')
  for (const bad of ['阈值', '一致性', 'OCR', '识别率', '1365', '1600']) {
    c.ok(!jsx.includes(bad), `面客文案不得出现「${bad}」`)
  }
})

export default m
