// 一次性深挖脚本（从 .tmp/straighten-test.mjs 搬入 verify/tools/）
//
// 日常回归跑 M146 A1（真跑**源码**函数、断言自动进门禁）；本脚本用于
// 「拿一张真机新图单独看一眼」或「在生产 dist 上复现」，不参与门禁。
//
// 用法（cwd = server/）：
//   node scripts/verify/tools/straighten-test.mjs [源图路径]
//   GK_IMAGE_DIST=/opt/gk/server/dist node scripts/verify/tools/straighten-test.mjs /tmp/x.png
// 缺省源图 = ../fixtures/doc-page-910x1287.png（D-183 实测那张 910×1287 页图）。
//
// ⚠️ 该 fixture 是端正的，straightenImage 走 orient-only（0° 不纠偏）；
//    它验证的是「不得缩/裁内容」，不证明能纠倾斜（那要真机 + OCR 侧车）。

import sharp from '../../../node_modules/sharp/lib/index.js'
import { pathToFileURL } from 'url'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = process.argv[2] || path.join(HERE, '..', 'fixtures', 'doc-page-910x1287.png')
const DIST = process.env.GK_IMAGE_DIST || path.join(HERE, '..', '..', '..', 'dist', 'image')
const { straightenImage } = await import(pathToFileURL(path.join(DIST, 'image-dewarp.js')).href)

const m = await sharp(SRC).metadata()
const srcArea = m.width * m.height
console.log(`源图 ${m.width}x${m.height}`)
const t0 = Date.now()
const r = await straightenImage(SRC, { auto: true, keepFullCanvas: true, rectify: false })
const ms = Date.now() - t0
if (!r?.buffer) { console.log('未产出（needManual）'); process.exit(0) }
const out = r.width * r.height
console.log(`输出 ${r.width}x${r.height}  路径=${r.method}  保留=${(out / srcArea * 100).toFixed(1)}%  耗时=${ms}ms`)
const bad = out < srcArea * 0.95
console.log(bad ? 'FAIL 输出丢内容' : 'PASS 自动调正未丢内容（含边框/贴边文字）')
process.exit(bad ? 1 : 0)
