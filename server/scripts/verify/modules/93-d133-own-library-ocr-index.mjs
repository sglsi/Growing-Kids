// 模块 93：D-133 / P-046 自有资料隐藏 OCR 检索层（Q1①/Q2/Q3①/Q4①/Q5①）
//
// 锁五条边界，防回退：
//   C1 数据：0039 只加列/加队列表；ocr_text 不进备份口径说明、不覆盖 text_content、不碰 netdisk_files；
//   C2 政策：r12 已披露「为自有上传图片/扫描件生成隐藏 OCR 文本」，代码与镜像文档同版；
//   C3 检索：ocr_text 只在 library.service 的资料库搜索 or() 里，受 env 开关保护；
//           不进 answer-search / question-match，CACHE_VERSION 保持 v17（结果结构未变）；
//   C4 离线：独立侧车 :9302、低峰窗口、并发 1、页预算、60s、失败 2 次即停；公共库零调用；
//   C5 回写：识别功能保留 library_docs.id，校对后 markLibraryOcrReviewed 写 reviewed，前端不渲染 ocr_text。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M93', 'D-133 自有资料隐藏 OCR 检索层')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))

m.test('C1 数据：0039 只加派生列/队列表，不碰原文件与公共库', (c) => {
  c.ok(exists('migrations/0039_library_ocr_search_index.sql'), '须有 0039 迁移')
  const sql = read('migrations/0039_library_ocr_search_index.sql')
  c.ok(/alter table library_docs[\s\S]{0,400}add column if not exists ocr_text/.test(sql), '须加 ocr_text 列')
  c.ok(/ocr_source varchar\(16\)/.test(sql) && /ocr_status varchar\(16\)/.test(sql), '须区分机器/校对来源与状态')
  c.ok(/create table if not exists library_ocr_jobs/.test(sql), '须有独立低峰队列表')
  const sqlBody = sql.replace(/--[^\n]*/g, '')
  c.ok(!/netdisk_files/.test(sqlBody), '公共库 netdisk_files 一行不许碰（注释不算）')
  c.ok(!/update library_docs[\s\S]{0,200}text_content/.test(sql), '不许覆盖既有文字层 text_content')
  c.ok(!/delete from|drop column|truncate/i.test(sql), '迁移只加不改，禁删列删行')
})

m.test('C2 政策：r12 已披露并同步镜像文档', (c) => {
  const code = read('src/constants/privacy-policy.ts')
  const doc = read('docs/legal/隐私政策.md')
  c.ok(/PRIVACY_POLICY_VERSION = '2026-11-22-r12'/.test(code), '隐私政策须升 r12（新增处理活动）')
  c.ok(/2026-11-22-r12/.test(doc) && /PRIVACY_POLICY_VERSION = '2026-11-22-r12'/.test(doc), '镜像文档须同版')
  c.ok(/自有资料内容检索/.test(code) && /自有资料内容检索/.test(doc), '须披露自有资料隐藏 OCR 文本层用途')
  c.ok(/默认不展示、不参与题目判定/.test(code) && /默认不展示、不参与题目判定/.test(doc), '须写明机器文本不展示不判定')
  c.ok(/运营者提供的公共资料库不做这一步/.test(code) && /运营者提供的公共资料库不做这一步/.test(doc), '须写明公共库不补索引')
})

m.test('C3 检索：ocr_text 只进资料库搜索，不进判定层，缓存版本不动', (c) => {
  const lib = read('server/src/library/library.service.ts')
  c.ok(/LIBRARY_OCR_INDEX_ENABLED/.test(lib), '未迁移环境须有关闭开关，避免资料库整页 500')
  c.ok(/buildKeywordOrFilter\(fields, query\.keyword\)/.test(lib), 'ocr_text 须能参与按内容搜索（D-334 起走 search-keyword 统一构造）')
  c.ok(/OCR_INDEX_ENABLED[\s\S]{0,120}\['name', 'text_content', 'ocr_text'\]/.test(lib) &&
    /: \['name', 'text_content'\]/.test(lib),
    '原有 name/text_content 双通道须保留，ocr_text 受开关约束（D-334 修订断言）')
  const as = read('server/src/answer-search/answer-search.service.ts')
  c.ok(/const CACHE_VERSION = 'v17'/.test(as), 'B 段不改答案检索结果结构 ⇒ CACHE_VERSION 保持 v17')
  c.ok(!/ocr_text/.test(as), '机器 OCR 文本不得进答案检索（这是检索自有资料，不是搜答案）')
  const qm = read('server/src/shared/question-match.ts')
  c.ok(!/ocr_text/.test(qm), '判定层不得出现 ocr_text')
  c.ok(/不进 answer-search \/ question-match/.test(lib), '服务端注释须写清隐藏层不进判定链')
})

m.test('C4 离线：独立侧车 + 低峰 + 并发1 + 预算 + 失败上限', (c) => {
  const w = read('server/src/library/library-ocr-index.service.ts')
  c.ok(/http:\/\/127\.0\.0\.1:9302/.test(w), '须用独立侧车 :9302，不挤占生产 :9301')
  c.ok(/inWindow\(\)/.test(w) && /WINDOW_START/.test(w) && /WINDOW_END/.test(w), '须有低峰时间窗')
  c.ok(/private processing = false/.test(w) && /if \(this\.processing/.test(w), '并发必须为 1')
  c.ok(/HOUR_BUDGET/.test(w) && /MAX_PAGES/.test(w), '须有每小时与单份页数预算')
  c.ok(/MAX_ATTEMPTS = 2/.test(w), '失败 2 次即停，不许无限重试')
  c.ok(/LIBRARY_OCR_TIMEOUT_MS \?\? 60_000/.test(w), '单次超时默认 60s')
  c.ok(/limb-ocr/.test(w) || /\[lib-ocr\]/.test(w), '须留可观测日志前缀')
  const wBody = w.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  c.ok(!/netdisk_files/.test(wBody), 'worker 不得读公共库（注释不算）')
  c.ok(/LIBRARY_OCR_TMP_DIR/.test(w) && /PrivateTmp/.test(w), 'gk-api 有 PrivateTmp ⇒ 临时图必须走侧车可见的共享目录')
  c.ok(/ocr_source\.is\.null,ocr_source\.neq\.reviewed/.test(w), '机器结果不得覆盖用户校对版本，且 NULL 存量行仍可写')
  const mod = read('server/src/library/library.module.ts')
  c.ok(/LibraryOcrIndexService/.test(mod), 'worker 须注册进模块')
})

m.test('C5 回写：校对文本才展示，机器 OCR 文本前端零渲染', (c) => {
  const types = read('src/types/index.ts')
  c.ok(/ocr_status\?: 'pending' \| 'indexed' \| 'failed' \| 'skipped'/.test(types), '前端类型须带 ocr_status')
  c.ok(!/(?<![A-Za-z0-9_])ocr_text\??:/.test(types), 'LibraryDoc 不得把 ocr_text 暴露到前端（raw_ocr_text 是合法快照字段）')
  const lib = read('src/pages/library/index.tsx')
  // D-279：资料库改为后台自动建索引，列表不再展示手动索引提示（原 contentIndexHint 文案已移除）
  c.ok(!/contentIndexHint/.test(lib), '列表不再展示手动索引提示（后台自动完成）')
  c.ok(/canBuildIndex/.test(read('src/utils/library-index-entry.ts')), '索引入口纯函数保留（旧版/运维兼容）')
  const api = read('src/services/api.ts')
  c.ok(/\/api\/library\/\$\{encodeURIComponent\(id\)\}\/ocr-reviewed/.test(api), '须有校对回写接口')
  const rec = read('src/pages/recognize/index.tsx')
  c.ok(/setRecognizedLibraryId\(d\.id \|\| ''\)/.test(rec), '从资料库选择时须保留来源 id（旧实现丢弃造成回写链断）')
  c.ok(/await markLibraryOcrReviewed\(recognizedLibraryId, reviewed\)/.test(rec), '保存成功后须回写用户校对文本')
  c.ok(/setRecognizedLibraryId\(''\)/.test(rec), '换文件/恢复草稿时须清来源 id，防写错资料')
  const ctl = read('server/src/library/library.controller.ts')
  c.ok(/@Post\(':id\/ocr-reviewed'\)/.test(ctl), '后端须有校对回写路由')
  const svc = read('server/src/library/library.service.ts')
  c.ok(/markOcrReviewed\(userId: string, docId: string/.test(svc) && /\.eq\('user_id', userId\)/.test(svc), '回写必须按 user_id 限定归属')
  c.ok(/delete \(enriched as unknown as Record<string, unknown>\)\.ocr_text/.test(svc), '统一出口 withUrls 必须剥掉 ocr_text（前端不渲染≠接口不返回）')
  // 前端仓库全局不得渲染 ocr_text（唯一合法出现是接口注释与类型说明）
  const srcFiles = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.git') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(tsx|ts)$/.test(e.name)) srcFiles.push(p)
    }
  }
  walk(path.join(ROOT, 'src'))
  const leaks = srcFiles.filter((f) => /(d|doc|item|data)\.ocr_text|\{ocr_text\}/.test(fs.readFileSync(f, 'utf8')))
  c.ok(leaks.length === 0, `前端不得渲染 ocr_text（命中：${leaks.map((f) => path.relative(ROOT, f)).join(', ')}）`)
})

export default m
