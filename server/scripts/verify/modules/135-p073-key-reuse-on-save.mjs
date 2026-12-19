// 模块 135：保存复用库内对象 key（P-073 / S1a）
//
// 背景（承接 20261129 的差距分析与其评审）：
//   后端处理（自动调正 / 智能高清 / 去手写）产出的图**本来就已经入库**，返回里带 `key`，
//   其 `original` 档就是这个结果的真实分辨率（x4 时为 3312px）。但前端只把 `url` 下载成
//   本地临时文件、把 `key` 丢掉；用户点「保存」时走 `uploadImage(purpose=save)`——
//   把**本地 display 档（1600px 上限）**重新上传，新对象的 original 就是 1600。
//   ⇒ 用户为 x3/x4 等了数倍的时间，落库后却和 x2 一样清晰，且多付一次下载+上传。
//
// 本模块锁的是：**key 与预览图必须原子地一起变**，且保存时按 key 归档、不再重传。
// 铁律：组件内裸调 setCurrentSrc 一律违规——漏一处的后果是「旧 key 配新图 ⇒ 存错图」。
//
// 说明：这是静态契约（源码级）。真实像素/条目字段的端到端证据由 `.tmp/p073-*.mjs`
// 在生产同口径 API 上跑（见报告与工作日志）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M135', '保存复用库内 key + 本地加工置空 key（P-073 S1a）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const EDITOR = 'src/components/image-editor.tsx'
const SERVICE = 'server/src/image/image.service.ts'
const TYPES = 'server/src/image/image.types.ts'
const API = 'src/services/api.ts'

/** 取某个函数体（从 `const xxx = ` 起，按花括号配平截到函数结束） */
function fnBody(src, needle, max = 9000) {
  const at = src.indexOf(needle)
  if (at < 0) return ''
  const open = src.indexOf('{', at)
  if (open < 0) return src.slice(at, at + max)
  let depth = 0
  for (let i = open; i < src.length && i < at + max; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  return src.slice(at, at + max)
}

m.test('A1 唯一写入口：组件内不得再裸调 setCurrentSrc', (c) => {
  const s = read(EDITOR)
  c.ok(/interface CurrentImage \{[\s\S]*?key: string \| null/.test(s), '需要 CurrentImage 承载「库内身份」')
  c.ok(/const applyImage = \(/.test(s), '需要唯一写入口 applyImage')
  // setCurrentSrc 只应出现在 applyImage 内部（1 次）——计数是最硬的一道锁
  const calls = (s.match(/setCurrentSrc\(/g) || []).length
  c.ok(calls === 1, `setCurrentSrc 全组件只能出现 1 次（applyImage 内），实际 ${calls} 次——多一处就是「旧 key 配新图」的缺口`)
  const body = fnBody(s, 'const applyImage = (')
  c.ok(/setCurrentSrc\(nextSrc\)/.test(body), 'applyImage 内部才允许写主图 state')
  c.ok(/currentRef\.current = \{/.test(body), 'applyImage 必须同步写 ref（state 异步，保存时校验要用 ref）')
  c.ok(/savedRef\.current = null/.test(body), '图一变就要作废「已保存」记账，否则改完再点保存会被当成重复而跳过')
})

m.test('A2 各路径的 key 赋值：后端结果带 key，本地加工置空', (c) => {
  const s = read(EDITOR)
  // ⚠️ 不用 fnBody 截 handleAi：它参数里有对象类型字面量，花括号配平会截断
  c.ok(/applyImage\(dl\.tempFilePath, data\.key \|\| null, data\.thumb_key \|\| null/.test(s), '后端处理结果必须带 data.key（它已在库，含 original 高分）')
  c.ok(/thumb_key/.test(s), '有缩略图 key 就带上，列表卡片省流量')
  // 本地 Canvas 加工 ⇒ 库里没有这张图 ⇒ key 必须置空
  const rot = fnBody(s, 'const handleRotate = async (')
  c.ok(/applyImage\(out, null\)/.test(rot), '旋转是本地 Canvas 产物 ⇒ key 置 null')
  const crop = fnBody(s, 'const handleConfirmCrop = async () =>')
  c.ok(/applyImage\(out, null\)/.test(crop), '确定裁剪是本地 Canvas 产物 ⇒ key 置 null')
  const pick = fnBody(s, 'const pickEnhanceModeLocal = async (')
  c.ok(/applyImage\(cached, null\)/.test(pick), '本地缓存的模式预览不能当成品归档 ⇒ key 置 null')
  c.ok(/applyImage\(out, null\)/.test(pick), '本地即时渲染同理')
  // 失败回退：只有「回退的就是原样那张图」才沿用 key
  c.ok(/lastGoodSrc === before\.src \? before\.key : null/.test(s), '失败回退时若中途被预压过（已不是库里那份）必须置空，宁可重传也不存错图')
})

m.test('A3 保存复用 key：不重传、不重复建条目、元数据写全（D-286 起存母卷不算题）', (c) => {
  const s = read(EDITOR)
  const save = fnBody(s, 'const handleSave = async () =>')
  c.ok(/const reusable = !!cur\.key && cur\.fresh && cur\.src === currentSrc/.test(save), '双保险 + 幂等守卫：key 非空、**本次新产出**、且 ref.src 与当前 state 一致')
  c.ok(/createLibrarySource\(/.test(save), 'D-286：复用路径改登记母卷（资料库条目），⛔ 不再 createTimeline(kind=image) 建普通题条目')
  c.ok(!/createTimeline\(payload\)/.test(save), 'D-286：编辑器的「保存」不得再建最近题目普通条目（否则多出一道整图题）')
  const reuseAt = save.indexOf('if (reusable) {')
  const reuseBody = save.slice(reuseAt, save.indexOf('const imgSrc = await toLocalIfRemote'))
  c.ok(reuseAt > 0 && !/uploadImage\(/.test(reuseBody), '复用分支里绝不能出现 uploadImage：那一传就是拿 display 档覆盖 original 高分')
  c.ok(/savedRef\.current && savedRef\.current\.src === currentSrc/.test(save), '同一张图连点保存不得建出两条（上传路径有后端 hash 去重，这条没有）')
  c.ok(/cur\.thumbKey \? \{ thumb_key: cur\.thumbKey \}/.test(save), '缩略图 key 必须带上')
  for (const f of ['width', 'height', 'size_bytes', 'file_hash', 'mime_type']) {
    c.ok(new RegExp(`${f}\\s*:`).test(reuseBody), `归档元数据 ${f} 必须写入（母卷资料库条目排版/用量统计要用）`)
  }
  c.ok(/toLocalIfRemote\(currentSrc\)[\s\S]{0,220}uploadImage\(imgSrc, \{ purpose: 'save', archiveTo: 'source' \}\)/.test(save), '无 key 时走上传并 archive_to=source 存母卷（D-286）')
})

m.test('A3b 幂等守卫：打开已有图 / 原样返回不得直接建条目', (c) => {
  const s = read(EDITOR)
  // 打开已有图（openImage / 开图 effect）不得标 fresh —— 它可能早已在「最近题目」里，
  // 老路径靠后端 findByHash 幂等返回原条目，复用 key 直接 createTimeline 会多出一条。
  const open = fnBody(s, 'const openImage = async (target: string) =>')
  c.ok(/applyImage\(local, originKey\)/.test(open), '打开图只带 key，不带 fresh（默认 false）')
  const openEff = s.slice(s.indexOf('// 打开/换图：复位所有状态并加载'), s.indexOf('}, [visible, src, cropKey])'))
  // D-201：开图前会先把 thumb URL 升到 display（变量名 openSrc），断言只锚「两参、无 fresh」，
  // 不锁变量名——否则一次无害的重命名就会把这条门禁判红（放宽的是写法，不是语义）。
  c.ok(
    /applyImage\((?:src|openSrc),\s*keyFromStorageUrl\((?:src|openSrc)\)\)/.test(openEff),
    '开图 effect 同样不得标 fresh',
  )
  // 后端「原样返回」（高清回退原图 / 未检出手写）必须按 passThrough 处理
  c.ok(/const passThrough =/.test(s), '需要 passThrough 判据')
  c.ok(/dbg\.ocrFallback === true/.test(s) && /dbg\.needManual === true/.test(s), 'ocrFallback / needManual 属原样返回')
  c.ok(/原样返回\|未检测到手写/.test(s), '去手写「未检测到手写」也是原样返回')
  c.ok(/resMeta, !passThrough\)/.test(s), 'fresh = !passThrough：只有真的产出新图才复用 key 建条目')
})

m.test('A4 回退栈带「库内身份」：回退后不会旧图配新 key', (c) => {
  const s = read(EDITOR)
  const iface = s.slice(s.indexOf('interface EditorSnapshot {'), s.indexOf('interface EditorSnapshot {') + 900)
  c.ok(/key: string \| null/.test(iface), 'EditorSnapshot 必须有 key')
  c.ok(/thumbKey: string \| null/.test(iface), 'EditorSnapshot 必须有 thumbKey')
  c.ok(/meta: ImageArchiveMeta \| null/.test(iface), 'EditorSnapshot 必须有 meta（回退后保存仍要写全用量字段）')
  const cap = fnBody(s, 'const captureSnapshot = (): EditorSnapshot =>')
  c.ok(/key: currentRef\.current\.key/.test(cap), 'capture 要读当前身份')
  const undo = fnBody(s, 'const handleUndo = () =>')
  c.ok(/applyImage\(snap\.src, snap\.key, snap\.thumbKey, snap\.meta, snap\.fresh\)/.test(undo), '回退要把身份（含 fresh）一起还原')
})

m.test('A5 后端回传归档元数据：key 之外还要给 thumb/宽高/字节/指纹', (c) => {
  const s = read(SERVICE)
  c.ok(/private ingestMeta\(ing: IngestResult\)/.test(s), '需要一个统一出口产出归档元数据，避免各分支字段口径漂移')
  const meta = fnBody(s, 'private ingestMeta(ing: IngestResult)')
  for (const f of ['thumb_key: ing.thumbKey', 'width: ing.width', 'height: ing.height', 'size_bytes: ing.sizeBytes', 'file_hash: ing.hash', 'mime_type: ing.mimeType']) {
    c.ok(meta.includes(f), `ingestMeta 必须含 ${f}`)
  }
  // 处理结果的所有返回分支都要带上（否则前端复用 key 建条目时字段为空）
  const spread = (s.match(/\.\.\.this\.ingestMeta\(ing\)/g) || []).length
  c.ok(spread >= 4, `至少 4 处处理结果要展开 ingestMeta（自动调正/高清/去手写/通用），实际 ${spread} 处`)
  const t = read(TYPES)
  for (const f of ['thumb_key?: string', 'width?: number', 'height?: number', 'size_bytes?: number', 'file_hash?: string', 'mime_type?: string']) {
    c.ok(t.includes(f), `ImageProcessResult 类型要声明 ${f}，否则前端只能 as any`)
  }
  const api = read(API)
  c.ok(/export interface ImageProcessResult \{[\s\S]{0,900}thumb_key\?: string/.test(api), '前端 ImageProcessResult 同步声明')
  c.ok(/export interface CreateTimelinePayload \{[\s\S]*?width\?: number[\s\S]*?height\?: number/.test(api), 'CreateTimelinePayload 要能带宽高（后端 DTO 本就支持）')
})

m.test('A6 前端解析 key 的口径必须与 storage 公网 URL 形态一致', (c) => {
  const s = read(EDITOR)
  const kb = fnBody(s, 'function keyFromStorageUrl(')
  c.ok(kb.length > 0, '需要 keyFromStorageUrl')
  c.ok(/\\\/api\\\/storage\\\/files\\\/\(\[\^\?#\]\+\)/.test(kb), '只认 /api/storage/files/<key>：签名直链等其它形态一律返回 null，宁可重传也不认错 key')
  c.ok(/decodeURIComponent/.test(kb), 'key 要解码')
  c.ok(/return null/.test(kb), '解析不出来必须返回 null（安全退化）')
  // 与后端 getPublicUrl 的拼接口径对照
  const storage = read('server/src/storage/storage.service.ts')
  c.ok(/\/api\/storage\/files\/\$\{key\}/.test(storage), '与 getPublicUrl 的形态一致（否则解析永远拿不到 key，改动等于空转）')
})

export default m
