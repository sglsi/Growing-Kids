// 模块 144：P0-3 / P-073 S2 —— 旋转与裁剪绕开 Canvas 1365 硬墙
//
// ── 要解决的问题 ────────────────────────────────────────────────────────────
// 微信 Canvas 2D 单边最大 **1365**（官方 Bug & Tip 07：最大 1365×1365，安卓设大了
// 会 crash / `set width out of range`）。旧实现把「旋转」「确定裁剪」都交给本地
// Canvas 导出（`exportEdited` → `drawAndExport`），`fitWhole = min(1, 1365/长边)`
// 必然把长边钳到 1365 —— 一张 2400px 的图转 90° 出来只剩 1365px。
//
// 这不是参数保守，是**渲染器硬限，调参无解**，只能绕开：后端
// `POST /api/image/crop-box` 用 sharp 在同一张图上 `rotate` + `extract` + PNG 直出
// + ingest（存 original + display），不受 1365 限制。
//
// ── 但也不是一律走后端 ──────────────────────────────────────────────────────
// 本地临时图 ≤1365 时本地 Canvas 更快且无质量损失；走后端反而要多一次上传。
// 所以分三支（`planHighResExport`，A 组跑真实函数）：
//   有 key                    → backend（源是 original）
//   无 key 且 ≤1365           → local
//   无 key 且 > 1365          → backend + 先上传
//
// ── 最容易写错的一条 ────────────────────────────────────────────────────────
// **有 key 时必须走后端，不能用前端看到的尺寸判断。** 前端 `naturalW/H` 是
// `currentSrc`（display 档，≤1600）的尺寸，而库里 original 往往大得多
// （后端输出 2400/3200，或 P0-1 放宽后的原图）。拿显示尺寸判断会把
// 「display 800px / original 2400px」误判成小图 ⇒ 高分当场丢掉。A1 专门锁这条。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M144', 'P0-3：旋转/裁剪绕开 Canvas 1365（后端 crop-box）+ 失败回退本地')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-pure-144')
const LIB = 'src/lib/highres-export.ts'
const EDITOR = 'src/components/image-editor.tsx'
const SERVICE = 'server/src/image/image.service.ts'
const QUALITY = 'server/src/image/image-quality.ts'
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 从源码里抽一个 `const NAME = 数字` 的值 */
const numOf = (src, name) => {
  const mm = new RegExp(`${name}\\s*=\\s*(\\d+)`).exec(src)
  return mm ? Number(mm[1]) : NaN
}

let L = null

m.test('A0 单编 highres-export.ts（A 组跑真实函数，不是字符串匹配）', async (c) => {
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, LIB),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
      '--esModuleInterop',
    ],
    { stdio: 'pipe' },
  )
  const candidates = [
    path.join(TMP, 'highres-export.js'),
    path.join(TMP, 'lib', 'highres-export.js'),
  ]
  const found = candidates.find((p) => fs.existsSync(p))
  c.ok(!!found, `编译产物应存在（尝试过 ${candidates.map((p) => path.basename(path.dirname(p)) + '/' + path.basename(p)).join(', ')}）`)
  L = await import('file://' + found)
  c.eq(typeof L.planHighResExport, 'function', '应导出 planHighResExport')
  c.eq(L.CANVAS_MAX_SIDE, 1365, 'Canvas 上限真源须是 1365（官方 Bug & Tip 07）')
})

m.test('A1 🔴 有 key 一律走后端，绝不用前端显示尺寸判小图', (c) => {
  // 这是本改动最容易写错的一条：display 800px / original 2400px 的图，
  // 若按 800 判 local，原图高分就被 Canvas 截到 800（更糟：连 1365 都用不上）。
  const p1 = L.planHighResExport({ op: 'rotate', hasKey: true, longSide: 800 })
  c.eq(p1.mode, 'backend', '有 key + 显示尺寸 800 ⇒ 仍须走 backend（源是 original）')
  c.eq(p1.needUpload, false, '有 key 不需要再上传')
  const p2 = L.planHighResExport({ op: 'crop', hasKey: true, longSide: 100 })
  c.eq(p2.mode, 'backend', '裁剪同样：有 key 走 backend')
  const p3 = L.planHighResExport({ op: 'rotate', hasKey: true, longSide: 0 })
  c.eq(p3.mode, 'backend', '有 key 且尺寸未知也走 backend（源在库里，不依赖前端尺寸）')
})

m.test('A2 无 key 且 ≤1365 ⇒ 本地（更快且无质量损失）', (c) => {
  const p = L.planHighResExport({ op: 'rotate', hasKey: false, longSide: 1280 })
  c.eq(p.mode, 'local', '1280 ≤ 1365，本地 Canvas 不会截断')
  c.eq(p.needUpload, false, '本地路径不上传')
})

m.test('A3 无 key 且 >1365 ⇒ backend + 先上传', (c) => {
  const p = L.planHighResExport({ op: 'crop', hasKey: false, longSide: 2400 })
  c.eq(p.mode, 'backend', '2400 > 1365，本地会被截断')
  c.eq(p.needUpload, true, '本地文件后端读不到，必须先上传入库')
  c.ok(/2400|截断|上传/.test(p.reason), `reason 应说明原因，实际：${p.reason}`)
})

m.test('A4 边界：=1365 本地，=1366 后端', (c) => {
  c.eq(L.planHighResExport({ op: 'rotate', hasKey: false, longSide: 1365 }).mode, 'local',
    '恰好等于上限仍可本地（≤ 而非 <）')
  c.eq(L.planHighResExport({ op: 'rotate', hasKey: false, longSide: 1366 }).mode, 'backend',
    '1366 已越过上限，必须走后端')
})

m.test('A5 canvasMaxSide 非法值一律回落 1365（不许把墙改大）', (c) => {
  for (const bad of [0, -1, NaN, null, undefined, 'abc']) {
    const p = L.planHighResExport({ op: 'rotate', hasKey: false, longSide: 2000, canvasMaxSide: bad })
    c.eq(p.mode, 'backend', `canvasMaxSide=${String(bad)} ⇒ 仍按 1365 判，2000 走后端`)
  }
  const p2 = L.planHighResExport({ op: 'rotate', hasKey: false, longSide: 1000, canvasMaxSide: 0 })
  c.eq(p2.mode, 'local', '非法上限回落 1365 后，1000 仍是本地')
})

m.test('A6 longSide 未知（0/NaN/负数）⇒ 本地，不额外增加一次上传', (c) => {
  for (const bad of [0, NaN, -5]) {
    const p = L.planHighResExport({ op: 'crop', hasKey: false, longSide: bad })
    c.eq(p.mode, 'local', `longSide=${String(bad)} ⇒ 保守走本地（尺寸未知不冒险上传）`)
    c.eq(p.needUpload, false, '未知尺寸不得触发上传')
  }
})

m.test('A7 op 不影响分支条件（rotate / crop 同规则）', (c) => {
  const cases = [
    { hasKey: true, longSide: 500 },
    { hasKey: false, longSide: 900 },
    { hasKey: false, longSide: 3000 },
  ]
  for (const k of cases) {
    const r = L.planHighResExport({ op: 'rotate', ...k })
    const q = L.planHighResExport({ op: 'crop', ...k })
    c.eq(r.mode, q.mode, `hasKey=${k.hasKey} longSide=${k.longSide}：两种操作必须同规则`)
    c.eq(r.needUpload, q.needUpload, `hasKey=${k.hasKey} longSide=${k.longSide}：上传判定一致`)
  }
})

m.test('B1 旋转接上后端：handleRotate 调 runHighResExport(rotate)，失败可退回本地', (c) => {
  const ed = read(EDITOR)
  // S1b 起组件同时引入 planConfirmReturn，import 里允许有其它具名导入
  c.ok(/import\s*\{[^}]*\bplanHighResExport\b[^}]*\}\s*from\s*'@\/lib\/highres-export'/.test(ed),
    '必须引用决策函数（不许在组件里另写一套判断）')
  const i = ed.indexOf('const handleRotate = async')
  c.ok(i > 0, '应存在 handleRotate')
  const seg = ed.slice(i, i + 2200)
  c.ok(/runHighResExport\(\s*'rotate'/.test(seg), '旋转必须交给 runHighResExport')
  c.ok(/exportEdited\(nextRot,\s*true\)/.test(seg),
    '后端失败时必须仍能退回本地 exportEdited（不能旋转按钮直接失效）')
})

m.test('B2 裁剪接上后端：handleConfirmCrop 调 runHighResExport(crop, rotation, 框)', (c) => {
  const ed = read(EDITOR)
  const i = ed.indexOf('const handleConfirmCrop = async')
  c.ok(i > 0, '应存在 handleConfirmCrop')
  const seg = ed.slice(i, i + 3000)
  c.ok(/runHighResExport\(\s*'crop',\s*rotation,\s*applied\)/.test(seg),
    '裁剪须带当前 rotation 与本次应用的框（否则已烘焙的视角会丢/裁错区域）')
  c.ok(/exportEdited\(\)/.test(seg), '后端失败时仍须能本地导出')
})

m.test('B3 detail 页「插图裁剪」老路径（highResCrop && cropOnly）未被改坏', (c) => {
  const ed = read(EDITOR)
  const i = ed.indexOf('const handleConfirmCrop = async')
  const seg = ed.slice(i, i + 3000)
  c.ok(/const followupPath = !!\(highResCrop && cropOnly\)/.test(seg),
    'P-032/D-106 的「只记框、底部确认再裁」分支必须保留')
  c.ok(/highResBoxRef\.current = prev \? composeCrop\(prev, applied\) : applied/.test(seg),
    '记框时要沿用 composeCrop 叠加（否则重现 D-106「第二次框被当原图框」）')
  // 底部确认的 crop-box 分支也得还在
  const j = ed.indexOf('const handleConfirm = async')
  const seg2 = ed.slice(j, j + 2500)
  c.ok(/highResCrop && cropOnly && cornerMode === 'rect' && onConfirmUploaded && baseBox !== null/.test(seg2),
    '底部确认的后端高分直裁分支须原样保留')
})

m.test('B4 先上传用 purpose=attach（不是 temp，否则 24h 被 GC 掉）', (c) => {
  const ed = read(EDITOR)
  const i = ed.indexOf('const runHighResExport = async')
  c.ok(i > 0, '应存在 runHighResExport')
  const seg = ed.slice(i, i + 2200)
  c.ok(/purpose:\s*'attach'/.test(seg),
    "上传必须是 attach：temp 是 ref_count=0、24h 被孤儿 GC 回收的中间态，而这个 key 接下来要被「保存」直接复用")
  c.ok(!/purpose:\s*'temp'/.test(seg), '不得用 temp')
})

m.test('B5 预览尺寸按 display 取，不用 original 尺寸（防裁剪框错位）', (c) => {
  const ed = read(EDITOR)
  const i = ed.indexOf('const runHighResExport = async')
  const seg = ed.slice(i, i + 2400)
  c.ok(/Taro\.getImageInfo\(\{\s*src:\s*res\.url\s*\}\)/.test(seg),
    'res.width/height 是 original 尺寸，而 res.url 是 display 档（1600）⇒ 必须按预览图取尺寸，' +
    '否则 2400×3200 的图会让裁剪框与显示图错位')
  c.ok(/resetBox\(shown\.width,\s*shown\.height\)/.test(seg), 'resetBox 须用预览图尺寸')
})

m.test('C1 后端 crop-box 仍从 original 取图（否则绕开 1365 也没意义）', (c) => {
  const svc = read(SERVICE)
  const i = svc.indexOf('async cropByBox')
  c.ok(i > 0, '应存在 cropByBox')
  const seg = svc.slice(i, i + 2600)
  c.ok(/this\.fetchImage\(dto\.image_url/.test(seg), 'crop-box 须走 fetchImage')
  c.ok(/readOriginalFor\(key\)/.test(svc), 'fetchImage 须优先读 original（D-091）')
  c.ok(/\.png\(\)/.test(seg), '须 PNG 直出（有损再编码会把「保真」打折）')
})

m.test('C2 后端 rotate 在 extract 之前（先转再裁，与本地语义一致）', (c) => {
  const svc = read(SERVICE)
  const i = svc.indexOf('async cropByBox')
  const seg = svc.slice(i, i + 2600)
  const iRot = seg.indexOf('sharp(srcBuffer).rotate(rot)')
  const iExtract = seg.indexOf('.extract(')
  c.ok(iRot > 0 && iExtract > 0, '应同时有 rotate 与 extract')
  c.ok(iRot < iExtract, 'rotate 必须早于 extract（先转整图再按框裁）')
})

m.test('C3 不变量：Canvas 1365 真源、阈值 0.85、倍率仍只 1/2', (c) => {
  const lib = read(LIB)
  c.eq(numOf(lib, 'CANVAS_MAX_SIDE'), 1365, 'lib 真源仍是 1365')
  const ed = read(EDITOR)
  c.eq(numOf(ed, 'MAX_CANVAS_SIDE'), 1365, '组件常量仍是 1365（P0-3 绕开它，不是改大它）')
  const q = read(QUALITY)
  c.ok(/0\.85/.test(q), 'P0-3 不涉及判定层，阈值仍 0.85')
  const svc = read(SERVICE)
  c.ok(!/\[1,\s*2,\s*3,\s*4\]\.includes\(dto\.sr_scale\)/.test(svc), '倍率仍只认 1/2（x3/x4 已取消）')
})

m.test('D1 两个入口都在（后端优先 + 本地兜底），不是二选一', (c) => {
  const ed = read(EDITOR)
  const iRot = ed.indexOf('const handleRotate = async')
  const iCrop = ed.indexOf('const handleConfirmCrop = async')
  const segRot = ed.slice(iRot, iRot + 2200)
  const segCrop = ed.slice(iCrop, iCrop + 3000)
  for (const [name, seg] of [['rotate', segRot], ['crop', segCrop]]) {
    c.ok(/runHighResExport/.test(seg), `${name}：须尝试后端`)
    c.ok(/exportEdited/.test(seg), `${name}：须保留本地兜底`)
    c.ok(/console\.warn/.test(seg), `${name}：后端失败须留日志（否则线上无从排查降级）`)
  }
})

export default m
