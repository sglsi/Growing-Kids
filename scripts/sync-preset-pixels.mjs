#!/usr/bin/env node
// 预设像素引擎同步：真源 server/src/shared/preset-pixels.ts → 前端副本 src/lib/preset-pixels.ts
//
// 为什么用生成副本而不是前端直接 import 真源：
//   Taro 的编译范围限定在 src 内，跨目录引用 TS 有打包风险；改为「生成 + 门禁」，
//   既保证两端零漂移，又不改变前端打包行为。
//
// 用法：
//   node scripts/sync-preset-pixels.mjs          写入副本
//   node scripts/sync-preset-pixels.mjs --check  只校验（CI / 上传前门禁用），不一致则 exit 1
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'server/src/shared/preset-pixels.ts')
const DST = path.join(ROOT, 'src/lib/preset-pixels.ts')

const BANNER = `// ⚠️ 此文件由 scripts/sync-preset-pixels.mjs 从 server/src/shared/preset-pixels.ts 生成，请勿手改。
// 修改请改真源后执行 pnpm preset:sync；一致性由 pnpm preset:check 校验（上传门禁会跑）。
`

function build() {
  const src = fs.readFileSync(SRC, 'utf8')
  // 真源首行是分隔线注释，副本用 BANNER 替换首部说明，保留正文
  const body = src.replace(/^\/\/ =+\n(?:^\/\/.*\n)*?\/\/ =+\n\n?/m, '')
  return BANNER + body
}

const next = build()
const check = process.argv.includes('--check')

if (check) {
  const cur = fs.existsSync(DST) ? fs.readFileSync(DST, 'utf8') : ''
  if (cur !== next) {
    console.error('✗ src/lib/preset-pixels.ts 与真源不一致')
    console.error('  修复：pnpm preset:sync')
    process.exit(1)
  }
  console.log('✓ preset-pixels 双端一致')
} else {
  fs.mkdirSync(path.dirname(DST), { recursive: true })
  fs.writeFileSync(DST, next)
  console.log(`✓ 已生成 ${path.relative(ROOT, DST)}（${next.split('\n').length} 行）`)
}
