// 模块 138：一致性校验的成本与故障面——两次 OCR 串行 + 校验用图不落存储（P-074 R4/R5/R7）
//
// 背景：
//   R4（串行）——`recognizeLocalByUrls` 自己的注释就写着「3.x 推理在侧车内已串行化
//     （_INFER_LOCK），并行发请求只会在服务端排队，让后发的请求先在客户端超时」，
//     而 `verifyOcrConsistency` 偏偏用 `Promise.all` 并行两个调用，等于绕开那条例外说明。
//     生产实测排队 8298ms；更糟的是侧车抛 std::exception 时两个请求同刻撞上，
//     失败计数一次 +2（日志 `推理失败 1/2` `2/2` 相邻两行）⇒ 直接触发自愈重启。
//   R5 → R7（不落存储）——校验用图只给本次比对看，前端永远拿不到它们的 key。旧实现走
//     `ingest()`：每校验一次就落一条 ref_count=1 的正式资产，无人 release ⇒ GC（判据
//     ref_count=0）永不命中 ⇒ 永久泄漏，且**引用计数被单边污染**（同图校验 N 次就虚高 N）。
//     R5 先改 `ingestTemp`，但落存储必经 `preprocessImage` → WebP q80 ⇒ 两张校验图各被
//     有损重压一次，实测把「零增强」的 BICUBIC 压到 0.750（误杀）、把 JPEG q45 抬到
//     0.840（漏放），窗口从 +0.075 变成 -0.091。R7 因此改为**不落存储、base64 无损直传**。
//
// 本模块锁 R4 与「不落存储」这条；无损通道的语义与标定回归在 M139。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M138', '一致性校验：两次 OCR 串行 + 校验用图不落存储（P-074 R4/R5/R7）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const SERVICE = 'server/src/image/image.service.ts'
const INGEST = 'server/src/storage/ingest.service.ts'
const BLOB = 'server/src/storage/blob.service.ts'
const STORAGE = 'server/src/storage/storage.service.ts'

/** 取 `verifyOcrConsistency` 的函数体（花括号配平） */
function verifyBody(src) {
  const at = src.indexOf('private async verifyOcrConsistency(')
  if (at < 0) return ''
  const open = src.indexOf('{', src.indexOf('> {', at) >= 0 ? src.indexOf('> {', at) : at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  return src.slice(at)
}

m.test('A1 两次 OCR 必须串行：不得再并行打单锁侧车', (c) => {
  const body = verifyBody(read(SERVICE))
  c.ok(body.length > 0, '需要 verifyOcrConsistency')
  c.ok(
    !/Promise\.all\(\s*\[\s*this\.ocrService\.recognize/.test(body),
    '⛔ 不得用 Promise.all 并行两次识别：侧车有全局推理锁（_INFER_LOCK），' +
      '并行只会在服务端排队（实测 8298ms），且一次故障让失败计数 +2 直接触发自愈重启',
  )
  c.ok(/const runOcrSerial = async \(\)/.test(body), '须显式用具名串行执行体，让「一次一张」在代码上可见')
  const serial = body.slice(body.indexOf('const runOcrSerial'))
  c.ok(
    /await this\.ocrService\.recognizeConsistencyItems\(\[srcN\.buf\]\)[\s\S]{0,160}await this\.ocrService\.recognizeConsistencyItems\(\[procN\.buf\]\)/.test(
      serial,
    ),
    '两次识别须是先后 await（同一执行流），不是并发发起',
  )
})

m.test('A2 顺序必须是「先原图、后处理图」：原图失败即短路，不空打第二次', (c) => {
  const body = verifyBody(read(SERVICE))
  const serial = body.slice(body.indexOf('const runOcrSerial'))
  const a = serial.indexOf('recognizeConsistencyItems([srcN.buf])')
  const b = serial.indexOf('recognizeConsistencyItems([procN.buf])')
  c.ok(a > 0 && b > a, '顺序须为 原图 → 处理图：原图这一步抛错时后面的请求根本不会发出（天然短路）')
  c.ok(
    /const a = await this\.ocrService\.recognizeConsistencyItems/.test(serial) &&
      /const b = await this\.ocrService\.recognizeConsistencyItems/.test(serial),
    '两步须各自 await（不是把两个 Promise 先造出来再等）',
  )
})

m.test('A3 总预算没变：仍是一个计时器 + 一次 race，阈值仍是 45000', (c) => {
  const body = verifyBody(read(SERVICE))
  c.ok(
    (body.match(/timer = setTimeout\(/g) || []).length === 1,
    '整个校验只允许一个超时计时器（串行不等于把预算翻倍）',
  )
  c.ok(/Promise\.race\(\[runOcrSerial\(\), timeout\]\)/.test(body), 'race 的选手须是「串行执行体 vs 一个超时」')
  c.ok(
    /process\.env\.IMG_OCR_TIMEOUT_MS \|\| 45000/.test(body),
    'IMG_OCR_TIMEOUT_MS 默认仍须 45000：串行后两次调用共享同一预算，⛔ 不许借此把它改大',
  )
})

m.test('A4 校验用图必须「不落存储」：连 tmp/ 都不建', (c) => {
  const body = verifyBody(read(SERVICE))
  c.ok(body.length > 0, '需要 verifyOcrConsistency')
  c.ok(
    !/this\.ingestService\.ingest\(/.test(body),
    '⛔ 不得走 ingest()：每校验一次落一条 ref_count=1 的正式资产，无人 release ⇒ 永久泄漏，' +
      '且同图校验 N 次就把 ref_count 虚高 N（历史「791 vs 活引用 197」同源）',
  )
  c.ok(
    !/this\.ingestService\.ingestTemp\(/.test(body),
    '⛔ 也不得走 ingestTemp()：落存储必经 preprocessImage → WebP q80，两张校验图各被有损重压一次，' +
      '实测窗口从 +0.075 掉到 -0.091（BICUBIC 0.750 误杀 / JPEG45 0.840 漏放）',
  )
  c.ok(!/getPublicUrl\(/.test(body), '⛔ 不需要公网 URL：图像以 base64 直传侧车，不依赖存储可达性')
  c.ok(!/srcRefUrl|procUrl/.test(body), '旧实现遗留的 URL 中转变量须已移除（否则说明链路又回到落存储）')
})

m.test('A5 临时上传通道的语义仍成立（upload.controller 的 purpose=temp 路径在用）', (c) => {
  const ing = read(INGEST)
  const at = ing.indexOf('async ingestTemp(')
  c.ok(at > 0, '需要 ingestTemp（上传接口的 temp 用途仍依赖它）')
  const body = ing.slice(at, ing.indexOf('\n  }', at) + 4)
  c.ok(
    !/this\.blobs\.acquire\(/.test(body),
    '⛔ ingestTemp 内不得 acquire：占引用但无人 release，正是「ref_count 恒为 1 ⇒ GC 扫不到」的成因',
  )
  c.ok(/registerTemp\(/.test(body), '须登记为 temp（ref_count=0）交给既有孤儿 GC，而不是新造定时任务')
  c.ok(/this\.storage\.uploadTemp\(/.test(body), '须用临时上传通道（tmp/ 前缀），便于运维单独配生命周期')

  const blob = read(BLOB)
  c.ok(/ref_count: 0, \/\/ 关键/.test(blob), 'registerTemp 必须写 ref_count=0：这是「到期可回收」的唯一依据')
  c.ok(
    /async registerTemp\([\s\S]{0,400}?if \(existing\) return existing/.test(blob),
    '⛔ 撞到已存在对象（可能是正式资产）必须直接复用、不改字段 —— 否则会把已保存的图降格成 temp，24h 后删掉 → 图片裂',
  )
})

m.test('A6 临时通道只存一档 display：不给中间图留 original 高清', (c) => {
  const ing = read(INGEST)
  const at = ing.indexOf('async ingestTemp(')
  const body = ing.slice(at, ing.indexOf('\n  }', at) + 4)
  c.ok(
    /const display = isImage \? pre\.display : pre\.original/.test(body),
    '只取 display 一档：中间态没有列表展示需求，更不该留 original 高清',
  )
  c.ok(!/pre\.thumb/.test(body), '不生成 thumb：中间图没人展示，多存一档就是白占空间')
  const st = read(STORAGE)
  c.ok(
    /const key = `tmp\/\$\{h\.slice\(0, 2\)\}\/\$\{hash\}\.\$\{ext\}`/.test(st),
    'tmp/ 前缀 + 内容寻址（同内容重复上传不重复占空间）',
  )
})

export default m
