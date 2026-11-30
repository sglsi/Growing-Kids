// 一次性深挖脚本（从 .tmp/dewarp-crop-test.mjs 搬入 verify/tools/）
//
// 日常回归跑 M146 A2（真跑源码 dewarpBuffer、断言自动进门禁）；本脚本用于
// 换一张真机图 / 换内缩比例，单独量「默认裁边 vs keepFullCanvas」差多少。
//
// 用法（cwd = server/）：
//   node scripts/verify/tools/dewarp-crop-test.mjs [源图路径] [内缩比例，默认 0.03]
//   GK_IMAGE_DIST=/opt/gk/server/dist node scripts/verify/tools/dewarp-crop-test.mjs /tmp/x.png 0.05
// 历史实测（910×1287 页图、内缩 3%）：默认 855×1210 / 88.3%，全画布 962×1339 / 110.0%。

import sharp from '../../../node_modules/sharp/lib/index.js'
import { pathToFileURL } from 'url'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = process.argv[2] || path.join(HERE, '..', 'fixtures', 'doc-page-910x1287.png')
const inset = Number(process.argv[3]) || 0.03
const DIST = process.env.GK_IMAGE_DIST || path.join(HERE, '..', '..', '..', 'dist', 'image')
const dw = await import(pathToFileURL(path.join(DIST, 'image-dewarp.js')).href)

const meta = await sharp(SRC).metadata()
const W = meta.width, H = meta.height
console.log(`源图 ${W}x${H} 面积=${(W * H / 1e6).toFixed(2)}M  内缩=${(inset * 100).toFixed(1)}%`)

const corners = [
  [W * inset, H * inset],
  [W * (1 - inset), H * inset],
  [W * (1 - inset), H * (1 - inset)],
  [W * inset, H * (1 - inset)],
]

const a = await dw.dewarpBuffer(SRC, corners, { keepFullCanvas: false })
const b = await dw.dewarpBuffer(SRC, corners, { keepFullCanvas: true })
const areaA = a.width * a.height, areaB = b.width * b.height
console.log(`默认(裁边)      ${a.width}x${a.height} 面积=${(areaA / 1e6).toFixed(2)}M  保留 ${(areaA / (W * H) * 100).toFixed(1)}%`)
console.log(`keepFullCanvas ${b.width}x${b.height} 面积=${(areaB / 1e6).toFixed(2)}M  保留 ${(areaB / (W * H) * 100).toFixed(1)}%`)

let bad = 0
if (areaB < W * H * 0.95) { console.log('FAIL keepFullCanvas 丢了内容'); bad++ }
if (areaA >= areaB) { console.log('FAIL 默认裁边竟不小于全画布（用例无效）'); bad++ }
console.log(bad ? `\n${bad} 项失败` : '\nPASS：keepFullCanvas 保住全部内容，默认裁边确实吃掉了内容')
process.exit(bad ? 1 : 0)
