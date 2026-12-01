// 模块 151：D-201 图片编辑「自动调正后文字变模糊」——阶段文案串档 / 缩略图当底图 / 1280 预压
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 2026-12-01 22:59 思傅真机：「自动调正 / 手动四角之后文字变模糊」，并且两个操作都显示
// 「高清扩展」的过程 ⇒ 怀疑是超分把字弄糊的。取证结论（生产日志 + 代码）：
//
//   ① 那次自动调正的**输入就是 400×330**（日志 `自动调正(几何纠偏) 完成：400x330 → 438x369`）。
//      400×330 正好是题库第一张（690×569）的**缩略图**尺寸；22:58:29 那次上传的字节数
//      （19,286B）与 `blobs/4b/4bf94812…/thumb.webp` 完全一致 ⇒ 编辑器拿到的是 thumb URL。
//   ② 后端 `auto` **不做任何放大**（straighten = 朝向 + 四角 + UVDoc + deskew + 透视残留，
//      全是几何变换），输出尺寸 ≈ 输入尺寸。所以「糊」= 源本来就小，不是超分导致。
//   ③ 「高清扩展」只是**任务阶段文案串档**：`image-enhance` 一个 type 同时承载
//      auto / enhance，旧实现取 type 级文案，于是点「自动调正」也写着「高清扩展较慢」。
//   ④ 链路里还有一档降采样：`handleAi` 对**所有**动作都先 `compressImage` 到 1280 / q80，
//      几何类动作本来只重采样、不放大，先压到 1280 等于把原图细节永久丢掉。
//
// 本模块锁住三件事不再回退：
//   A 阶段文案按 action 细分（auto 不许再出现「高清扩展」）
//   B 缩略图 URL 必须升到同目录展示档（真跑纯函数）
//   C 几何类动作不许吃编辑器 1280 预压
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// 这里锁的是**代码契约 + 纯函数真跑**。⛔ 不得据 M151 通过宣称「真机已不糊」：
//   入口分辨率（识别轨 `chooseMedia` 默认压缩档 ≈ 1000px）是另一层，改它要动
//   OCR 耗时与存储，属未立项决策。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M151', 'D-201 图片编辑源保真：阶段文案分档 / 缩略图升级 / 几何不吃预压')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-151')

const FE_EDITOR = 'src/components/image-editor.tsx'
const FE_VARIANT = 'src/lib/media-variant.ts'
const BE_JOBS_TYPES = 'server/src/jobs/jobs.types.ts'
const BE_JOBS_SERVICE = 'server/src/jobs/jobs.service.ts'
const BE_IMAGE_SERVICE = 'server/src/image/image.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/图片编辑模糊根因-源分辨率与阶段文案-20261201.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 剥掉整行注释，避免负向断言被「⛔ 不要写成 xxx」这类说明文字自己判红 */
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

/** 现场转译 TS → CJS 真跑纯函数（不依赖 dist 是否 build 过） */
function loadTs(rel, fileName) {
  const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
  const js = ts.transpileModule(read(rel), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, fileName)
  fs.writeFileSync(file, js)
  return createRequire(path.join(ROOT, 'package.json'))(file)
}

m.test('A 阶段文案：自动调正不得再显示「高清扩展」', (c) => {
  const J = loadTs(BE_JOBS_TYPES, 'jobs-types.cjs')
  c.eq(typeof J.jobRunStage, 'function', 'jobs.types 须导出 jobRunStage(type, params)')

  const auto = J.jobRunStage('image-enhance', { action: 'auto' })
  c.ok(!/高清扩展/.test(auto), `auto 的阶段文案不得出现「高清扩展」（实际：${auto}）`)
  c.ok(/摆正/.test(auto), `auto 的阶段文案须说清在做什么（实际：${auto}）`)

  const enhance = J.jobRunStage('image-enhance', { action: 'enhance' })
  c.ok(/高清扩展/.test(enhance), `enhance 仍应保留「高清扩展」的说法（实际：${enhance}）`)

  // 其它任务类型不受影响（文案仍取 JOB_STAGE）
  c.eq(J.jobRunStage('ocr-page', null), J.JOB_STAGE['ocr-page'].run, '其它 type 须仍走 JOB_STAGE')
  // 缺 params 时不能抛（老客户端 / 内部调用可能不传）
  c.ok(typeof J.jobRunStage('image-enhance', undefined) === 'string', '缺 params 时须返回字符串而不是抛错')

  const svc = read(BE_JOBS_SERVICE)
  c.ok(/jobRunStage\(type, params\)/.test(svc), 'runJob 写 stage 时必须走 jobRunStage(type, params)')
  c.ok(
    !/stage: JOB_STAGE\[type\]\.run/.test(stripComments(svc)),
    'runJob 不得再直接用 JOB_STAGE[type].run（那正是串档的写法）',
  )
})

m.test('B 自动调正本体不含超分：输出尺寸 ≈ 输入尺寸', (c) => {
  const svc = stripComments(read(BE_IMAGE_SERVICE))
  const start = svc.indexOf('async straighten(')
  c.ok(start > 0, 'image.service 须有 straighten()')
  const body = svc.slice(start, start + 6000)
  const end = body.indexOf('\n  async ', 10)
  const fn = end > 0 ? body.slice(0, end) : body
  for (const bad of ['superRes', 'renderPresetShared', 'enhance(', 'sr_scale']) {
    c.ok(!fn.includes(bad), `straighten 内不得出现 ${bad}：自动调正只做几何变换，不放大`)
  }
  c.ok(/straightenImage\(/.test(fn), 'straighten 须调用 straightenImage（几何纠偏）')
})

m.test('C 缩略图升级：thumb → display 真跑', (c) => {
  const V = loadTs(FE_VARIANT, 'media-variant.cjs')
  c.eq(typeof V.upgradeThumbUrl, 'function', 'media-variant 须导出 upgradeThumbUrl')

  const base = 'https://deep-root.cn/api/storage/files/blobs/4b/4bf94812c6044d72e18e53346c385646be293008f8a6dc7b4dca5b7b82101316'
  c.eq(V.upgradeThumbUrl(`${base}/thumb.webp`), `${base}/display.webp`, 'thumb.webp 须换成 display.webp')
  c.eq(V.upgradeThumbUrl(`${base}/thumb.jpg`), `${base}/display.jpg`, '扩展名须原样保留')
  c.eq(V.upgradeThumbUrl(`${base}/thumb.webp?v=2`), `${base}/display.webp?v=2`, 'query 须保留')
  c.eq(V.upgradeThumbUrl(`${base}/display.webp`), `${base}/display.webp`, 'display 不得被改动')
  c.eq(V.upgradeThumbUrl(`${base}/original.webp`), `${base}/original.webp`, 'original 不得被改动')
  c.eq(V.upgradeThumbUrl(''), '', '空串安全')
  // 本地临时文件不能动（路径里不会出现 /thumb.webp 段；这条防的是正则过度匹配）
  c.eq(V.upgradeThumbUrl('wxfile://tmp_thumb.webp'), 'wxfile://tmp_thumb.webp', '本地临时文件不得被改写')
  c.eq(V.isThumbUrl(`${base}/thumb.webp`), true, 'isThumbUrl 识别 thumb')
  c.eq(V.isThumbUrl(`${base}/display.webp`), false, 'isThumbUrl 不误判 display')
})

m.test('D 编辑器开图必须过 upgradeThumbUrl（首帧与异步加载两条路径）', (c) => {
  const src = stripComments(read(FE_EDITOR))
  c.ok(/from '@\/lib\/media-variant'/.test(src), 'image-editor 须从 @/lib/media-variant 引入')
  c.ok(!/function upgradeThumbUrl/.test(src), '不得在 image-editor 里再写一份（两套实现必然漂移）')

  // ① openImage（远程下载 + 读尺寸）
  const openIdx = src.indexOf('const openImage = async')
  c.ok(openIdx > 0, '须有 openImage()')
  const openBody = src.slice(openIdx, openIdx + 700)
  c.ok(/upgradeThumbUrl\(target\)/.test(openBody), 'openImage 须对 target 做缩略图升级')
  // 升级后的 URL 才是库内身份；只有「展示档下载失败退回原始 URL」时才认回原身份
  c.ok(
    /keyFromStorageUrl\(usedFallback \? target : best\)/.test(openBody),
    '升级后的 URL 才是库内身份（否则 key 指向 thumb）',
  )

  // ② 打开/换图的 effect（决定首帧 currentSrc）。锚点取代码本身，别用注释行——
  //    stripComments 已把注释剥掉，用注释当锚点会永远判红。
  const effIdx = src.indexOf('if (!visible || !src) return')
  c.ok(effIdx > 0, '须有「打开/换图」effect（if (!visible || !src) return）')
  const effBody = src.slice(effIdx, effIdx + 900)
  c.ok(/upgradeThumbUrl\(src\)/.test(effBody), 'effect 首帧 applyImage 前须做缩略图升级')
})

m.test('E 几何类动作不吃 1280 预压（enhance 保持原样）', (c) => {
  const src = stripComments(read(FE_EDITOR))
  c.ok(/const geometryAction = action === 'auto'/.test(src), '须有 geometryAction 判据（action==="auto"）')
  c.ok(
    /opts\?\.skip_editor_compress \|\| geometryAction \? rawSource : await compressImage\(rawSource\)/.test(src),
    'sourceForProcess 须对几何动作跳过 compressImage',
  )
  // 反证：不存在「无条件压缩」的旧写法
  c.ok(
    !/opts\?\.skip_editor_compress \? rawSource : await compressImage\(rawSource\)/.test(src),
    '不得回到「只有 skip_editor_compress 才跳过」的旧写法',
  )
  // DEFAULT_MAX_SIDE 仍是 1280（识别轨取舍未变，别顺手改大）
  c.ok(/const DEFAULT_MAX_SIDE = 1280/.test(src), '编辑器默认预压上限仍为 1280')
})

m.test('F 处理中退出编辑器：停止轮询、不回填旧图', (c) => {
  const src = stripComments(read(FE_EDITOR))
  // 「退出」按钮：先作废代次再交给父层关闭
  const exitIdx = src.indexOf('const handleForceExit = ')
  c.ok(exitIdx > 0, '须有 handleForceExit()')
  const exitBody = src.slice(exitIdx, exitIdx + 1200)
  c.ok(/aiSeqRef\.current \+= 1/.test(exitBody), '退出时必须自增 aiSeqRef（否则轮询不受影响）')

  // 父层直接置 visible=false 的路径：须有独立清理 effect
  c.ok(
    /useEffect\(\(\) => \{\s*if \(visible\) return\s*aiSeqRef\.current \+= 1/.test(src.replace(/\n\s*/g, '\n')),
    '须有「visible=false 即作废代次」的清理 effect（替代路径不能漏）',
  )
  // 主动放弃不得回填旧图（D-183 同类事故）
  c.ok(/isJobAborted\(rawErr\)/.test(src), 'catch 里须识别 JobAbortedError')
  const abortIdx = src.indexOf('if (viaJob && isJobAborted(rawErr))')
  c.ok(abortIdx > 0, '须有 viaJob + isJobAborted 的「主动放弃」分支')
  const abortBody = src.slice(abortIdx, abortIdx + 420)
  c.ok(!/applyImage\(/.test(abortBody), '主动放弃分支里不得 applyImage（那就是「回填旧图」）')
})

m.test('G 文档：台账 D-201 与取证报告都在', (c) => {
  const log = read(DECISION)
  c.ok(/## D-201/.test(log), 'decision-log 须有 D-201')
  c.ok(/400×330|400x330/.test(log), 'D-201 须写明取证实测（输入 400×330）')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), '取证报告须存在')
  const rep = read(REPORT)
  for (const kw of ['400×330', '缩略图', '高清扩展', '预压']) {
    c.ok(rep.includes(kw), `报告须写清「${kw}」`)
  }
})

export default m
