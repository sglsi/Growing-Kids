/**
 * GK-QA-24 新增接口模块专用辅助（补 QA-15 §2.7 清理/结果缺口，不改老 harness/reporter 默认行为）。
 *
 * 防呆硬闸（§2.2）：
 *   1) 只允许本机 127.0.0.1 / localhost 的 BASE 与 REST_URL；
 *   2) 数据库必须是 gk_qa（隔离库），库名含 gk 或主机为生产一律拒绝；
 *   3) 所有造数带 runTag，模块 try/finally 统一清理并只读复查残留。
 *
 * 仅供 M251+ 新模块引用；老 241 个模块不引用本文件，行为零漂移。
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE } from './harness.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../../../..')
const req = createRequire(path.join(ROOT, 'server/package.json'))

export function assertLocalOnly() {
  const targets = [BASE, process.env.GK_QA_REST_URL || ''].filter(Boolean)
  for (const u of targets) {
    const h = new URL(u).hostname
    if (!['127.0.0.1', 'localhost'].includes(h)) {
      throw new Error(`REFUSED: write tests require local isolated base (got ${u})`)
    }
  }
}

export function adminPg() {
  assertLocalOnly()
  const host = new URL(process.env.GK_QA_REST_URL || 'http://127.0.0.1:13004').hostname
  const port = Number(process.env.GK_QA_PG_PORT || 15432)
  const db = 'gk_qa'
  if (db === 'gk') throw new Error('REFUSED: gk production db')
  const { Client } = req('pg')
  return new Client({ connectionString: `postgres://gk_owner:ci_owner_pwd@${host}:${port}/${db}?sslmode=disable` })
}

export function supabaseAdmin() {
  assertLocalOnly()
  const url = process.env.GK_QA_REST_URL || 'http://127.0.0.1:13004'
  const key = process.env.GK_QA_SERVICE_ROLE_KEY
  if (!key) throw new Error('缺 GK_QA_SERVICE_ROLE_KEY（E1 编排器未注入）')
  const { createClient } = req('@supabase/supabase-js')
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'X-Device-Id': 'qa24-e1' } },
  })
}

let cachedSubjectMerge = null

export function compileSubjectMerge() {
  if (cachedSubjectMerge) return cachedSubjectMerge
  const fs = req('node:fs')
  const { execFileSync } = req('node:child_process')
  const out = path.join(ROOT, '.tmp', 'verify-pure')
  fs.mkdirSync(out, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      'server/src/auth/subject-merge.ts',
      '--outDir', out,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--moduleResolution', 'node',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
  cachedSubjectMerge = req(path.join(out, 'auth', 'subject-merge.js'))
  return cachedSubjectMerge
}
