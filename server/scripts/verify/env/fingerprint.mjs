#!/usr/bin/env node
/**
 * 目录指纹（逐文件 sha256 + 按相对路径排序后取总指纹）。
 *
 * 与 `build-dist.mjs` 内部算法**必须逐字节一致**，否则远端复核会假报差异。
 * 单文件、零依赖、node 可跑 —— 测试机（Node 20）直接 `node fingerprint.mjs <dir>` 即可，
 * 不必把整套 verify 脚本传上去。
 *
 * 输出（给 shell 侧 grep 用，也方便人读）：
 *   TREE=<64 hex>
 *   FILES=<n>
 *   BYTES=<n>
 */
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

const root = process.argv[2]
if (!root) {
  console.error('用法：node fingerprint.mjs <dist目录>')
  process.exit(2)
}
if (!fs.existsSync(root)) {
  console.error(`目录不存在：${root}`)
  process.exit(2)
}

const rows = []
let bytes = 0
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else {
      const buf = fs.readFileSync(p)
      bytes += buf.length
      const h = crypto.createHash('sha256').update(buf).digest('hex')
      rows.push(`${h}  ./${path.relative(root, p).replace(/\\/g, '/')}`)
    }
  }
}
walk(root)
rows.sort((a, b) => a.slice(66).localeCompare(b.slice(66)))
const tree = crypto.createHash('sha256').update(rows.join('\n')).digest('hex')

console.log(`TREE=${tree}`)
console.log(`FILES=${rows.length}`)
console.log(`BYTES=${bytes}`)
