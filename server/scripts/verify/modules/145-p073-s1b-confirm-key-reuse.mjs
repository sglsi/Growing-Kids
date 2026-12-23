// 模块 145：P-073 / S1b —— 确认回传出口复用库内 key（不再二次上传）
//
// ── 病根 ──────────────────────────────────────────────────────────────────
// S1a 修好了「保存图片」（handleSave 直接 createTimeline({file_key})），但
// handleConfirm 仍只 `onConfirm(本地路径)`。调用页拿到本地路径后自己 uploadImage，
// 传上去的是 display 档（≤1600）甚至 1365 的 Canvas 重绘 ⇒ 后端刚产出的高分
// original 当场被覆盖。P-073 风险登记 R8 专门点名这条。
//
// ── 修法 ──────────────────────────────────────────────────────────────────
// 组件按 planConfirmReturn() 五条串联否决决定是否回传 CropUploaded({key,url,...})；
// 调用页按已有的 `string | CropUploaded` 范式归一，key 路径直接改 file_key / 数组，
// 绝不再 uploadImage。
//
// ── 两类「刻意不接」的挂载点（不是漏改）─────────────────────────────────
// · library 页内合成裁剪：composeItems[i].path 必须是**可 uploadFile 的本地文件**
//   （`uploadFile(path, {purpose:'temp'})` 不接受远程 URL），换成 key 会断掉合成。
// · recognize 主编辑器：结果只是回填到内存 slot（paperImage/questionImage/
//   answerImage），不落库、也没有 key 的消费者。
// B5 锁住这两处，防止后来者「看到别处都接了」就顺手接上。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M145', 'S1b：确认回传复用 key（五条否决 + 调用页不再二次上传）')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-pure-145')
const LIB = 'src/lib/highres-export.ts'
const EDITOR = 'src/components/image-editor.tsx'
const API = 'src/services/api.ts'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const LIBRARY = 'src/pages/library/index.tsx'
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const base = {
  hasCallback: true,
  hasKey: true,
  fresh: true,
  srcMatches: true,
  pendingCrop: false,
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
  const found = [
    path.join(TMP, 'highres-export.js'),
    path.join(TMP, 'lib', 'highres-export.js'),
  ].find((p) => fs.existsSync(p))
  c.ok(!!found, '编译产物应存在')
  L = await import('file://' + found)
  c.eq(typeof L.planConfirmReturn, 'function', '应导出 planConfirmReturn')
})

m.test('A1 五条全满足 ⇒ 复用 key', (c) => {
  const p = L.planConfirmReturn(base)
  c.eq(p.mode, 'reuse-key', '后端本次新产出的成品且调用页接了 onConfirmUploaded ⇒ 回传 key')
  c.ok(/不再二次上传/.test(p.reason), `reason 应写明语义，实际：${p.reason}`)
})

m.test('A2 🔴 cropOnly 还有实时框 ⇒ 必须退回本地（框不能丢）', (c) => {
  const p = L.planConfirmReturn({ ...base, pendingCrop: true })
  c.eq(p.mode, 'local-path', '底部主按钮本身要按框裁一刀，回传整图 key 会丢掉用户画的框')
})

m.test('A3 串联否决：缺任一条都退回老路径', (c) => {
  const cases = [
    ['hasCallback', false, '调用页没提供 onConfirmUploaded'],
    ['hasKey', false, '本地图不在库'],
    ['fresh', false, '打开已有图 / 后端原样返回'],
    ['srcMatches', false, 'src 与 ref 不一致（旧 key 配新图）'],
  ]
  for (const [k, v, label] of cases) {
    const p = L.planConfirmReturn({ ...base, [k]: v })
    c.eq(p.mode, 'local-path', `${label} ⇒ 只能走老路径`)
  }
})

m.test('A4 32 组穷举：只有一组是 reuse-key，其余一律 local-path', (c) => {
  const keys = ['hasCallback', 'hasKey', 'fresh', 'srcMatches', 'pendingCrop']
  let reuse = 0
  for (let mask = 0; mask < 32; mask++) {
    // bit=1 表示该条件「满足」：前四条要 true，pendingCrop 要 false
    const input = {
      hasCallback: !!(mask & 1),
      hasKey: !!(mask & 2),
      fresh: !!(mask & 4),
      srcMatches: !!(mask & 8),
      pendingCrop: !!(mask & 16),
    }
    const p = L.planConfirmReturn(input)
    if (p.mode === 'reuse-key') {
      reuse++
      c.eq(mask, 15, `只有 mask=15（五条全过）才允许复用 key，实际 mask=${mask}`)
    } else {
      c.eq(p.mode, 'local-path', `mask=${mask} 应退回 local-path`)
    }
  }
  c.eq(reuse, 1, `32 组里恰好 1 组复用 key，实际 ${reuse} 组`)
})

m.test('A5 入参为空/半缺不许抛异常（守卫必须 fail-closed）', (c) => {
  for (const bad of [null, undefined, {}, { hasKey: true }, { fresh: true, srcMatches: true }]) {
    c.eq(L.planConfirmReturn(bad).mode, 'local-path', `入参 ${JSON.stringify(bad)} 应安全退化`)
  }
})

m.test('B1 组件真的调用 planConfirmReturn 并回传 key（不是只留注释）', (c) => {
  const s = read(EDITOR)
  c.ok(/import\s*\{[^}]*\bplanConfirmReturn\b[^}]*\}\s*from\s*'@\/lib\/highres-export'/.test(s),
    '须从零依赖纯函数模块引入 planConfirmReturn（S3 后 import 列表扩为 3 个，按成员匹配）')
  c.ok(/const plan = planConfirmReturn\(\{/.test(s), 'handleConfirm 须调用该决策函数')
  c.ok(/plan\.mode === 'reuse-key'/.test(s), '须按 mode 分支')
  c.ok(/onConfirmUploaded\(\{[\s\S]{0,400}key: cur\.key/.test(s), '复用分支须回传库内 key')
  c.ok(/thumb_key: cur\.thumbKey \|\| undefined/.test(s), '缩略图 key 一并回传（列表卡片用）')
  c.ok(/storageFileUrl\(cur\.key\)/.test(s), '本地临时预览图须由 key 拼回可展示 URL')
  // 老路径必须原样保留：没 key 的图仍要能返回
  c.ok(/onConfirm\(out\)/.test(s), '老路径 onConfirm(本地路径) 不得被删（失败要能退化）')
})

m.test('B2 组件把「带框未应用」算了进去，且 S1b 分支排在 P-032 之后', (c) => {
  const s = read(EDITOR)
  c.ok(/const pendingCrop = cropOnly && cornerMode === 'rect'/.test(s), '须显式算 pendingCrop')
  const p032 = s.indexOf('const baseBox = highResBoxRef.current')
  const s1b = s.indexOf('const plan = planConfirmReturn({')
  const local = s.indexOf('const out = cropOnly && cornerMode')
  c.ok(p032 > 0 && s1b > p032 && local > s1b,
    '顺序必须是：P-032 高分直裁 → S1b key 复用 → 本地 Canvas 兜底')
})

m.test('B3 四个调用页都补了 onConfirmUploaded', (c) => {
  const expected = [
    [INDEX, 1, '首页'],
    [SUBJECT, 1, '复习本'],
    [DETAIL, 3, '详情页（题面图 ×2 + 内嵌图 ×1）'],
    [RECOGNIZE, 2, '识别页（自动分题题图精修 + 来源页替换，D-303 起题答分传不再走页内裁剪编辑器）'],
  ]
  for (const [f, min, label] of expected) {
    const s = read(f)
    const n = (s.match(/onConfirmUploaded=/g) || []).length
    c.ok(n >= min, `${label} 应有至少 ${min} 处 onConfirmUploaded，实际 ${n} 处`)
  }
})

m.test('B4 🔴 调用页收到 CropUploaded 时不得再 uploadImage（防二次上传）', (c) => {
  // D-310：三条规则（CropUploaded 复用 / 仅本地路径 uploadImage / 成对换 key）收口到 lib/replace-image
  const rules = read('src/lib/replace-image.ts')
  const guard = /typeof result === 'string'[\s\S]{0,120}await uploadImage\(result/
  c.ok(/string \| CropUploaded/.test(rules) && guard.test(rules),
    '共享替换模块：只有本地路径那一支才允许 uploadImage(result)')
  c.ok(/thumb_key: result\.thumb_key/.test(rules) && /function resolveCropResult/.test(rules),
    'CropUploaded 须原样复用 key（⛔ 二次上传）')
  // 详情页/识别页保留各自内联变体（P1-2：状态副作用不同），但归一都走共享模块
  for (const [f, label] of [[DETAIL, '详情页'], [RECOGNIZE, '识别页']]) {
    const s = read(f)
    c.ok(/string \| CropUploaded/.test(s), `${label} 确认回调须接受 string | CropUploaded`)
    c.ok(/from '@\/lib\/replace-image'/.test(s) && /resolveCropResult\(result/.test(s),
      `${label} 归一须走共享 resolveCropResult`)
    c.ok(!/await uploadImage\(result\b/.test(s), `${label} 不得再内联 uploadImage(result)`)
  }
  // D-309/D-310：首页/复习本共用 useTimelineImageEditor，归一与替换规则收口到共享 hook + replace-image
  const hook = read('src/lib/use-timeline-image-editor.ts')
  c.ok(/string \| CropUploaded/.test(hook) && /from '@\/lib\/replace-image'/.test(hook),
    '共享编辑器 hook 须复用 replace-image')
  c.ok(/resolveCropResult\(result, 'attach'\)/.test(hook)
    && /resolveCropResult\(result, 'save', \{ archiveTo: 'source' \}\)/.test(hook),
    '两个上传分支都要走归一器（attach / save+archiveTo:source）')
  c.ok(/replaceTimelineImageByKey\(/.test(hook), '共享编辑器 hook 原位替换须有 key 版本')
  for (const [f, label] of [[INDEX, '首页'], [SUBJECT, '复习本']]) {
    const s = read(f)
    c.ok(/from '@\/lib\/use-timeline-image-editor'/.test(s), `${label} 须改用共享 useTimelineImageEditor`)
    c.ok(/useTimelineImageEditor\(\{/.test(s) && /handleEditorConfirm/.test(s),
      `${label} 须使用共享 hook 返回的 handleEditorConfirm`)
    c.ok(!/await uploadImage\(|replaceTimelineImageByKey\(/.test(s),
      `${label} 不得再保留内联上传/替换分支（防止两份分叉）`)
  }
})

m.test('B5 api.ts：key 替换与老路径共用同一段写库逻辑', (c) => {
  const s = read(API)
  c.ok(/export async function replaceTimelineImageByKey\(/.test(s), '须导出 replaceTimelineImageByKey')
  c.ok(/return replaceTimelineImageByKey\(oldItem, up\)/.test(s),
    'replaceTimelineImage 须委托给 key 版本（避免将来只改一边）')
  c.ok(/await updateTimeline\(oldItem\.id, \{ file_key: up\.key, thumb_key: up\.thumb_key \|\| null \}\)/.test(s),
    'thumb_key 同步换新，不留旧缩略图')
})

m.test('B6 两处「刻意不接」的挂载点必须保持本地路径语义', (c) => {
  const lib = read(LIBRARY)
  c.ok(!/onConfirmUploaded=/.test(lib), '合成页不得接 key（composeItems.path 要交给 uploadFile）')
  c.ok(/uploadFile\(composeItems\[i\]\.path, \{ purpose: 'temp' \}\)/.test(lib),
    '合成入口读的是本地文件路径，换成远程 URL 会断链')
  const rec = read(RECOGNIZE)
  c.ok(/const handleEditorConfirm = \(path: string\)/.test(rec),
    '主编辑器仍是纯内存 slot 回填（不落库），不要接 key 后改坏')
})

m.test('B7 B-1 入口尺寸取证：四条链路都打点，且日志不得阻断选图', (c) => {
  const helper = read('src/lib/image-entry-log.ts')
  c.ok(/\[B-1\]\[入口尺寸\]/.test(helper), '日志须带 [B-1][入口尺寸] 前缀，便于真机 grep')
  c.ok(/track=\$\{track\}/.test(helper) && /sizeType=\$\{sizeType\}/.test(helper),
    '须记录用途分轨与实际 sizeType（验证 original 是否真生效）')
  c.ok(/catch \{/.test(helper), '取证失败不得抛错、不得阻断选图')
  c.ok(/console\.log\(/.test(helper) && !/showToast|showModal/.test(helper),
    '只写 debug，不面客')
  // 🔴 P-079 / D-202 + D-310：取证下沉到共享选图模块（lib/image-pick）；
  // 各入口通过显式配置声明分轨 / 取证件名 / 口径（⛔ 把某页口径做成默认值）。
  const picker = read('src/lib/image-pick.ts')
  c.ok(/logImageEntry\(/.test(picker) && /original→\$\{ENTRY_MAX_SIDE\}/.test(picker),
    '共享选图模块须打 B-1 尺寸取证，并为归一轨标 original→ENTRY_MAX_SIDE')
  const sites = [
    [RECOGNIZE, 'recognize', /logTag: `slot=\$\{slot\}`/],
    [DETAIL, 'print', /logTag: 'detail\/内嵌图'/],
    [LIBRARY, 'print', /logTag: 'library\/合成选图'/],
    ['src/pages/doc-editor/index.tsx', 'print', /logTag: 'doc-editor\/(docx|page-manager)'/],
  ]
  for (const [f, track, tagRe] of sites) {
    const s = read(f)
    c.ok(/pickImages\(\{/.test(s), `${f} 须走共享 pickImages（闸门/选图/取证统一）`)
    c.ok(s.includes(`track: '${track}'`), `${f} 须标 ${track} 轨`)
    c.ok(tagRe.test(s), `${f} 须带取证件名（logTag）`)
    c.ok(/sizeType: \['original'\]/.test(s), `${f} 须显式 sizeType:['original']`)
  }
  c.ok(/normalize: 'entry1600'/.test(read(RECOGNIZE)), 'recognize 须声明入口 1600 归一（取证标 original→1600）')
})

export default m
