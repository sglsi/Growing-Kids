// 模块 143：入口采样分轨（P0-1）+ 倍率收敛 x2 + 「原图」不放大 + multi_modes 关闸
//
// ── P0-1 入口 100dpi ────────────────────────────────────────────────────────
// 差距报告说「入口只有 100dpi」。核实时发现真实链路有**三道闸**，只改一道会被下一道吃掉：
//   ① `chooseMedia` 不传 `sizeType` ⇒ 微信默认给压缩图；
//   ② `ImageEditor` 预压 1280（识别/打印一律）；
//   ③ `uploadImage` 上传上限 1600。
// 而且报告漏了 ②。生产日志实测（近 14 天）：`原图 1600→1280`、`828x1061 → 1656x2122`，
// 没有一条 3000+ 级输入 ⇒ 「入口 100dpi」是这三道叠加的结果，不是单点。
//
// 本模块锁住的是**分轨结论**，不是「越大越好」：
//   · 识别轨（recognize）保持 1280 —— 一致性校验锚点 ≤1280，再大的源零收益只增耗时；
//   · 打印轨（detail / library / doc-editor）取原图 + 2400 —— 1600 约 136dpi，A4 需 216dpi。
//
// ── 倍率 x2 唯一 ────────────────────────────────────────────────────────────
// x3/x4 取消：对 OCR 零收益、对打印不解决问题（插值不增信息）、成本 2.2~4 倍。
// 旧包仍可能发 3/4 ⇒ 服务端**静默降为 2**（不 400），避免旧用户当场失败。
//
// ── 「原图」不放大 ──────────────────────────────────────────────────────────
// 思傅原话：「既然是原图，为什么要进行超分」。旧代码 `hdPreset` 白名单漏 'original'
// ⇒ 传 undefined ⇒ 服务端 auto 判 mono ⇒ 把用户明确要的「原图」静默做成 bw/enhance。
// 现在 UI 置灰 + runEnhance 守卫，双保险。
//
// ── multi_modes 关闸 ────────────────────────────────────────────────────────
// 误传 true 会一次 ingest 5 张图进库、且跳过超分（高清扩展拿到 5 张 1600px 预览）。
// 现在非调试环境 400，需 GK_ALLOW_DEBUG_MULTI_MODES=1 才放行。
//
// D 组跑的是**真实函数**（单编 image-compat.ts），不是正则猜源码。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M143', '入口采样分轨（P0-1）+ x2 唯一 + 原图不放大 + multi_modes 关闸')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-pure-143')
const COMPAT = 'server/src/image/image-compat.ts'
const SERVICE = 'server/src/image/image.service.ts'
const TYPES = 'server/src/image/image.types.ts'
const CONTROLLER = 'server/src/image/image.controller.ts'
const EDITOR = 'src/components/image-editor.tsx'
const API = 'src/services/api.ts'
const PIPELINE = 'server/src/storage/image-pipeline.ts'
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 从源码里抽一个 `const NAME = 数字` 的值 */
const numOf = (src, name) => {
  const mm = new RegExp(`${name}\\s*=\\s*(\\d+)`).exec(src)
  return mm ? Number(mm[1]) : NaN
}

let C = null

m.test('单编 image-compat.ts（D 组跑真实函数，不是字符串匹配）', async (c) => {
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, COMPAT),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
      '--esModuleInterop',
    ],
    { stdio: 'pipe' },
  )
  // 零依赖单文件 ⇒ rootDir 就是文件所在目录；兼容 rootDir 被推到 src/ 的情形
  const candidates = [
    path.join(TMP, 'image-compat.js'),
    path.join(TMP, 'image', 'image-compat.js'),
  ]
  const hit = candidates.find((p) => fs.existsSync(p))
  c.ok(!!hit, `编译产物应存在，实际查找：${candidates.join(' | ')}`)
  C = await import('file://' + hit)
  c.ok(typeof C.guardMultiModes === 'function', 'guardMultiModes 必须导出（可单测的纯函数）')
  c.ok(typeof C.normalizeSrScale === 'function', 'normalizeSrScale 必须导出')
})

/* ============================ A 组：P0-1 入口采样分轨 ============================ */

m.test('A1 上传上限已放宽到 2400（第三道闸）', (c) => {
  const api = read(API)
  const v = numOf(api, 'UPLOAD_MAX_SIDE')
  c.eq(v, 2400, 'UPLOAD_MAX_SIDE 应为 2400；仍是 1600 则打印轨被这道闸当场吃回去')
})

m.test('A2 编辑器预压分两档，且打印档不高于上传上限（否则预压白做）', (c) => {
  const ed = read(EDITOR)
  const def = numOf(ed, 'DEFAULT_MAX_SIDE')
  const pr = numOf(ed, 'PRINT_MAX_SIDE')
  c.eq(def, 1280, '识别轨（默认档）必须保持 1280 —— 校验锚点 ≤1280，放大无收益只增耗时')
  c.eq(pr, 2400, '打印轨预压上限应为 2400')
  const up = numOf(read(API), 'UPLOAD_MAX_SIDE')
  c.ok(pr <= up, `打印档预压(${pr}) 不得高于上传上限(${up})，否则会被下一道再压一次（画质二次损失）`)
  c.ok(/export const PRINT_MAX_SIDE/.test(ed), 'PRINT_MAX_SIDE 必须导出，供页面显式传 maxSide')
  c.ok(/maxSide\?:\s*number/.test(ed), 'ImageEditor 必须有 maxSide 入参（否则分轨无从表达）')
  c.ok(/maxSide\s*=\s*DEFAULT_MAX_SIDE/.test(ed), 'maxSide 缺省必须回落 1280（识别轨不传也要安全）')
})

m.test('A3 预压真的用了 maxSide，而不是继续写死常量', (c) => {
  const ed = read(EDITOR)
  const body = ed.slice(ed.indexOf('const compressImage = async'), ed.indexOf('const downloadWithTimeout'))
  c.ok(/maxSide/.test(body), 'compressImage 内必须读取 maxSide')
  c.ok(!/longSide\s*<=\s*MAX_SIDE\b/.test(body), 'compressImage 不得再引用旧的写死 MAX_SIDE（改名后应已消失）')
  c.ok(/longSide\s*<=\s*cap/.test(body), '必须按 cap（分轨后的上限）判定是否要压')
})

m.test('A4 打印轨三个入口都向微信要原图；识别轨要原图后归一到 1600（P-079）', (c) => {
  const tracks = {
    'src/pages/detail/index.tsx': true,
    'src/pages/library/index.tsx': true,
    'src/pages/doc-editor/index.tsx': true,
  }
  for (const f of Object.keys(tracks)) {
    const src = read(f)
    c.ok(/sizeType:\s*\[\s*'original'\s*\]/.test(src), `${f} 的 chooseMedia 必须带 sizeType:['original']`)
  }
  // 🔴 P-079 / D-202（思傅 2026-12-02 拍板方案 B）：本条契约**已反转**。
  // 旧写法「识别轨不得加 sizeType」的理由是「源更大零收益且拖慢上传与识别」，
  // 但 D-201 证明了反面：默认压缩档给的是 ≈828 长边，几何纠偏只重采样不放大
  // ⇒ 摆正后仍是 828 宽，屏上必然发虚。现在识别轨也要原图，但**必须在入口一次性
  // 归一到 1600**（`ENTRY_MAX_SIDE`，与服务端 display 档同值），否则白拿原图只增体积。
  // 归一细节（只缩不放 / 失败回退 / 三道闸对齐）由 M152 锁，这里只锚入口契约。
  const rec = read('src/pages/recognize/index.tsx')
  c.ok(/sizeType:\s*\[\s*'original'\s*\]/.test(rec),
    'recognize（识别轨）必须显式带 sizeType:[\'original\']——否则微信给默认压缩档（≈828），摆正后必糊')
  // D-310：归一下沉到共享选图模块（lib/image-pick）；识别页只声明 normalize:'entry1600'
  const picker = read('src/lib/image-pick.ts')
  c.ok(/normalizeEntryImage\(/.test(picker) && /ENTRY_MAX_SIDE/.test(picker),
    '共享选图模块须保留入口 1600 归一（normalizeEntryImage / ENTRY_MAX_SIDE）')
  c.ok(/normalize:\s*'entry1600'/.test(rec),
    'recognize 必须在入口声明 normalize:entry1600（取原图后一次性压到 1600，P-079）')
})

m.test('A5 打印轨的编辑器都显式传了 maxSide', (c) => {
  for (const f of ['src/pages/detail/index.tsx', 'src/pages/library/index.tsx', 'src/pages/index/index.tsx']) {
    const src = read(f)
    c.ok(/PRINT_MAX_SIDE/.test(src), `${f} 必须 import 并使用 PRINT_MAX_SIDE`)
    c.ok(/maxSide=\{PRINT_MAX_SIDE\}/.test(src), `${f} 的 <ImageEditor> 必须显式传 maxSide`)
  }
  const det = read('src/pages/detail/index.tsx')
  const n = (det.match(/maxSide=\{PRINT_MAX_SIDE\}/g) || []).length
  c.eq(n, 4, `detail 有 4 处 <ImageEditor>（题面/解答 + 题干内嵌图两套分支），实际传了 ${n} 处`)
})

m.test('A6 后端 original 必须保留原始字节（不许偷偷转码压小）', (c) => {
  const p = read(PIPELINE)
  c.ok(/original:\s*asVariant\(input,/.test(p),
    'original 必须直接用 input 原始字节；若改成压缩后的 buffer，前端放宽上限就全部白费')
  c.ok(/displayMaxEdge:\s*1600/.test(p), 'display 仍须 1600（展示档不受 P0-1 影响，避免流量翻倍）')
})

m.test('A7 运行时：2400px 源过预处理后 original 仍是原尺寸，display 才压到 1600', async (c) => {
  // 这条是 P0-1 的**真凭证**：只改前端上限，如果预处理把 original 也压到 1600，
  // 打印轨拿到的还是 1600 —— 本用例直接跑 preprocessImage 证明它没被压。
  const { createRequire } = await import('node:module')
  const sharp = createRequire(path.join(process.cwd(), 'index.js'))('sharp')
  const PIPE_TMP = path.join(TMP, 'pipe')
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, PIPELINE),
      '--outDir', PIPE_TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
      '--esModuleInterop',
    ],
    { stdio: 'pipe' },
  )
  const found = [
    path.join(PIPE_TMP, 'image-pipeline.js'),
    path.join(PIPE_TMP, 'storage', 'image-pipeline.js'),
  ].find((p) => fs.existsSync(p))
  c.ok(!!found, '编译产物应存在')
  const P = await import('file://' + found)

  // 伪噪声图：压低可压缩性，避免落进「小图不优化」的跳过分支
  const W = 2400, H = 3200
  const raw = Buffer.alloc(W * H * 3)
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 37) % 256
  const src = await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()

  const r = await P.preprocessImage(src, 'image/jpeg')
  const origLong = Math.max(r.original.width, r.original.height)
  const dispLong = Math.max(r.display.width, r.display.height)
  c.eq(origLong, 3200, `original 长边须保持 3200（2400×3200 的源），实际 ${origLong}`)
  c.ok(r.original.buffer.equals(src), 'original 必须是**逐字节相同**的原始输入（不转码、不重压）')
  c.eq(dispLong, 1600, `display 仍须压到 1600（展示档不变），实际 ${dispLong}`)
  c.ok(r.mime === 'image/jpeg', 'original 的 mime 须保留原图类型')
})

/* ============================ B 组：倍率只留 x2 ============================ */

m.test('B1 normalizeSrScale：缺省 = 1（不放大），只有显式 2 或旧包 3/4 才放大', (c) => {
  c.eq(C.normalizeSrScale(1), 1, '1 = 不放大，必须原样保留（D-150 增亮确认路径依赖它）')
  c.eq(C.normalizeSrScale(2), 2, '2 = 高清扩展固定倍率')
  c.eq(C.normalizeSrScale(3), 2, 'x3 已取消，旧包发 3 必须静默降为 2（不能 400）')
  c.eq(C.normalizeSrScale(4), 2, 'x4 已取消，旧包发 4 必须静默降为 2')
  // D-204/P-080（2026-12-02）口径反转：旧断言是「缺省=2」，等于漏传参数就静默 x2。
  c.eq(C.normalizeSrScale(undefined), 1, '缺省必须为 1 —— 漏传参数不得静默放大（耗时×2.2、体积×4）')
  c.eq(C.normalizeSrScale(null), 1, 'null 等同缺省 ⇒ 1，不放大')
  c.eq(C.normalizeSrScale(0), 1, '非法值 0 不得透传（会让超分逻辑除零/跳过），也不得变成 2')
  c.eq(C.normalizeSrScale('3'), 2, '字符串 "3" 按数字解析 ⇒ 走旧包兼容降为 2')
  c.eq(C.normalizeSrScale('2'), 2, '字符串 "2" 按数字解析（部分外部客户端会把数字塞进字符串）')
  c.eq(C.normalizeSrScale('abc'), 1, '无法解析的字符串一律 1（不放大）')
})

m.test('B2 服务端使用该函数，且不再留 [1,2,3,4] 白名单', (c) => {
  const svc = read(SERVICE)
  c.ok(/normalizeSrScale\(dto\.sr_scale\)/.test(svc), 'service 必须调用 normalizeSrScale（规则单一真源）')
  c.ok(!/\[\s*1\s*,\s*2\s*,\s*3\s*,\s*4\s*\]/.test(svc), '不得残留 1/2/3/4 白名单')
  const t = read(TYPES)
  c.ok(/sr_scale\?:\s*1\s*\|\s*2\b/.test(t), 'DTO 类型应收窄为 1 | 2')
})

m.test('B3 前端已无任何倍率选择入口', (c) => {
  const ed = read(EDITOR)
  c.ok(!/SR_SCALES/.test(ed), '不得残留 SR_SCALES 选项表')
  c.ok(!/setSrScale/.test(ed), '不得残留 setSrScale（倍率已固定，不再是 state）')
  c.ok(!/srScale\s*===\s*s\.value/.test(ed), '不得残留倍率单选渲染')
  c.ok(!/放大倍率/.test(ed), 'UI 不得再出现「放大倍率」分组标题')
  c.ok(/const SR_SCALE: SRScale = 2/.test(ed), '固定倍率常量应为 2')
  c.ok(/sr_scale:\s*SR_SCALE/.test(ed), '高清扩展请求必须传 SR_SCALE（而不是某个 state）')
  c.ok(!/value:\s*3|'x3'|'x4'/.test(ed), '不得残留 x3/x4 选项或值')
  const api = read(API)
  c.ok(/sr_scale\?:\s*1\s*\|\s*2\b/.test(api), 'api.ts 的 sr_scale 类型应同步收窄为 1 | 2')
})

/* ============================ C 组：「原图」不放大 ============================ */

m.test('C1 选「原图」时高清扩展置灰并给出原因', (c) => {
  const ed = read(EDITOR)
  c.ok(/hdBlocked/.test(ed), '必须有 hdBlocked 判定（原图 ⇒ 高清扩展不可选）')
  c.ok(/activePreset === 'original'\s*&&\s*m\.value === 'hd'|m\.value === 'hd'\s*&&\s*activePreset === 'original'/.test(ed),
    'hdBlocked 的判据必须是「当前原图 + 目标 hd」')
  c.ok(/不放大，请先选一个增强模式/.test(ed), '置灰被点时必须解释原因，不能静默无反应')
})

m.test('C2 runEnhance 有守卫：原图绝不进超分路径', (c) => {
  const ed = read(EDITOR)
  const body = ed.slice(ed.indexOf('const runEnhance'), ed.indexOf('const cancelEnhancePanel'))
  // D-200（2026-12-01）：合并 activeMode 后，hd 的底层档来自 hdBasePreset。
  // 守卫从「拦 activePreset==='original'」改为「拦 hdBasePreset 不在放宽白名单里」——
  // 语义不变：原图绝不进超分路径，且将来放宽类型也不会静默退化。
  c.ok(
    /if \(!\(HD_BASE_PRESETS as readonly string\[\]\)\.includes\(hdBasePreset\)\)/.test(body),
    'runEnhance 必须先拦「非增强档」（原图不放大）',
  )
  const at = body.indexOf('includes(hdBasePreset)')
  c.ok(at > 0 && /return/.test(body.slice(at, at + 260)), '拦下后必须 return（不能继续往下发超分请求）')
  c.ok(/HD_BASE_PRESETS = \['enhance', 'brighten', 'gray', 'bw'\] as const/.test(ed),
    '白名单只能含四个增强档，不得把 original 放进去')
})

m.test('C3 hdPreset 不得再留 undefined 分支（那正是静默 bw 化的来源）', (c) => {
  const ed = read(EDITOR)
  const seg = ed.slice(ed.indexOf('const hdPreset'), ed.indexOf('const hdPreset') + 400)
  // D-200：hd 不再从 activePreset 推导底层档（那正是它恒为 original 的原因），改取 hdBasePreset
  c.ok(/const hdPreset = hdBasePreset/.test(seg), 'hdPreset 应直接取 hdBasePreset（合并状态后的显式底层档）')
  c.ok(!/hdPreset[\s\S]{0,200}\?\s*\(?activePreset/.test(seg) && !/includes\(activePreset/.test(seg),
    '不得再用 includes(activePreset) 白名单（它会漏掉 original ⇒ undefined ⇒ 服务端 auto 判 mono）')
  c.ok(!/: undefined/.test(seg), 'hdPreset 不得再有 undefined 分支')
})

/* ============================ D 组：multi_modes 关闸 ============================ */

m.test('D1 guardMultiModes：默认拒绝，仅调试开关放行', (c) => {
  const denied = C.guardMultiModes({ multi_modes: true }, {})
  c.eq(denied.ok, false, '缺省环境必须拒绝 multi_modes=true（fail-closed）')
  c.ok(!!denied.reason && /5 张|跳过超分/.test(denied.reason), `拒绝原因须说清代价，实际=${denied.reason}`)
  c.ok(!!denied.hint && /GK_ALLOW_DEBUG_MULTI_MODES/.test(denied.hint), 'hint 须指明调试开关')

  c.eq(C.guardMultiModes({ multi_modes: true }, { GK_ALLOW_DEBUG_MULTI_MODES: '1' }).ok, true,
    '显式开关=1 时必须放行（本地排查要用）')
  c.eq(C.guardMultiModes({ multi_modes: true }, { GK_ALLOW_DEBUG_MULTI_MODES: 'true' }).ok, false,
    '只认字符串 "1"，避免 true/yes 等歧义值被误当放行')
  c.eq(C.guardMultiModes({ multi_modes: false }, {}).ok, true, 'false 是正常路径，必须放行')
  c.eq(C.guardMultiModes({}, {}).ok, true, '缺省字段必须放行（前端从不传）')
  c.eq(C.guardMultiModes(undefined, {}).ok, true, 'dto 为空也必须放行（不得因取属性崩掉）')
})

m.test('D2 controller 在 enhance 之前就拦，且返回 400', (c) => {
  const ct = read(CONTROLLER)
  c.ok(/guardMultiModes\(dto\)/.test(ct), 'controller 必须调用 guardMultiModes')
  c.ok(/multi_modes 已弃用，仅供调试/.test(ct), '拒绝文案须明确「已弃用」')
  const guardIdx = ct.indexOf('guardMultiModes(dto)')
  const enhanceIdx = ct.indexOf("dto.action === 'enhance'")
  c.ok(guardIdx > 0 && enhanceIdx > 0 && guardIdx < enhanceIdx,
    '守卫必须排在 enhance 分支之前（否则请求已经进了 service 才拦，白拦）')
  c.ok(/400/.test(ct.slice(guardIdx, guardIdx + 500)), '必须抛 400（不是 500，也不是静默忽略）')
})

m.test('D3 DTO 标注 deprecated，且能力代码仍在（不是删了跑不动）', (c) => {
  const t = read(TYPES)
  c.ok(/@deprecated/.test(t), 'multi_modes 必须标 @deprecated（IDE 里能直接看到）')
  c.ok(/multi_modes\?:\s*boolean/.test(t), '字段本身保留（旧包兼容，不做 400 之外的行为变化）')
  const svc = read(SERVICE)
  c.ok(/dto\.multi_modes === true/.test(svc), 'service 分支保留：显式开调试开关时仍可跑（本地排查依赖它）')
})

/* ============================ E 组：不变量 ============================ */

m.test('E1 判定口径未被本次改动触碰', (c) => {
  const q = read('server/src/image/image-quality.ts')
  c.ok(/Math\.min\(msRecall,\s*countKeep\)/.test(q), '主判据仍须 min(msRecall, countKeep)')
  c.ok(/0\.85/.test(q), '阈值仍须 0.85（P0-1/倍率收敛都不涉及判定层）')
})

m.test('E2 Canvas 1365 硬上限未被顺手放宽', (c) => {
  const ed = read(EDITOR)
  c.ok(/const MAX_CANVAS_SIDE = 1365/.test(ed),
    'MAX_CANVAS_SIDE 必须仍是 1365：这是微信 Canvas 2D 的**渲染器上限**（官方 Bug&Tip 07），' +
    '不是业务取舍；P0-1 放宽的是采样/上传，不能连带把画布上限改大（安卓会 crash）')
})

m.test('E3 增亮确认仍走 sr_scale=1（不放大）', (c) => {
  const ed = read(EDITOR)
  // P-073 S3 / D-197：四档统一由 planPresetConfirm 决策，组件里不再有
  // `enhance_preset: 'brighten'` 字面量。断言改锁「确认出口仍传 sr_scale=1」，
  // 并确认增亮档仍在预设映射里（不能被 S3 顺手删掉）。
  const seg = ed.slice(ed.indexOf('const onConfirmEnhance'), ed.indexOf('return (\n    <View className="fixed'))
  c.ok(/sr_scale:\s*1/.test(seg), 'D-150：增亮确认必须 sr_scale=1，保持原尺寸')
  c.ok(/enhance_preset: preset/.test(seg) && /brighten: '增亮'/.test(seg),
    'S3 后增亮档与其它三档共用后端出口，但仍归为 brighten 预设')
})

export default m
