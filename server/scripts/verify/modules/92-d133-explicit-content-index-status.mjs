// 模块 92：D-133 资料「明示状态」——图片/扫描件内容没进检索，如实告诉用户
//
// 背景（思傅 2026-11-22）：用户在资料库里传了图片/扫描件，按内容搜不到时会以为是坏了。
// 生产事实：检索只有 name/path ilike + text_content ilike 两条路；library_docs 157 份中
// 图片 105 份 text_content 命中 0，非图片也只有 18 份有正文。本轮只做「说清楚」，
// 不改索引、不写 OCR、不动判定层。
// 锁三条契约：
//   C1 类型：LibraryDoc 暴露 text_status（后端 select('*') 已有，不必改后端）；
//   C2 资料库页：每条资料按 mime/text_status 明示「暂不能按内容搜索」，搜索无结果另有专门空态；
//   C3 详情页搜题无结果：补一句同样的边界说明，且不覆盖已有结果卡/事先声明。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M92', 'D-133 资料库内容索引明示状态')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 类型：LibraryDoc 带 text_status，不改后端查询', (c) => {
  const t = read('src/types/index.ts')
  c.ok(/interface LibraryDoc[\s\S]{0,1600}text_status\?: string \| null/.test(t),
    'LibraryDoc 须暴露 text_status，前端才能区分 ok / 未建索引')
  const svc = read('server/src/library/library.service.ts')
  c.ok(/select\('\*, subjects:subject_id\(id, name, color\)'\)/.test(svc),
    '既有 select(*) 已含 text_status，不得为了提示改后端查询口径')
})

m.test('C2 资料库页：逐条明示索引状态 + 搜索无结果专门空态', (c) => {
  const s = read('src/pages/library/index.tsx')
  c.ok(/function contentIndexHint\(d: LibraryDoc\)/.test(s), '须有按 mime/text_status 判定提示的纯函数')
  c.ok(/if \(st === 'ok'\) return null/.test(s), '正文已可检索的资料不许挂提示（避免误导）')
  c.ok(/isImageDoc\(d\.mime_type\).*图片内容没有文字，暂不能按内容搜索/.test(s),
    '图片须明示「内容没有文字，暂不能按内容搜索」')
  c.ok(/st === 'none' \|\| st === 'skipped' \|\| st === 'too_big'/.test(s),
    '无文字层/跳过/过大的资料也须明示，不能笼统说「没有资料」')
  c.ok(!/正在处理|处理中|即将完成/.test(s.match(/function contentIndexHint[\s\S]{0,600}\n}/)?.[0] || ''),
    '不得承诺「处理中」——当前没有后台补索引任务，承诺了就是骗人')
  c.ok(/const indexHint = contentIndexHint\(d\)/.test(s) && /\{indexHint \? \([\s\S]{0,160}\{indexHint\}<\/Text>/.test(s),
    '每条资料须把提示渲染出来，不能只算不显示')
  c.ok(/const SEARCH_NO_RESULT_HINT =[\s\S]{0,220}图片、扫描件的内容没有文字，暂时无法按内容匹配/.test(s),
    '搜索无结果的说明须点名图片/扫描件与「按内容匹配」边界')
  c.ok(/: keyword \? \([\s\S]{0,160}title="没有匹配的资料"[\s\S]{0,160}hint=\{SEARCH_NO_RESULT_HINT\}/.test(s),
    '有关键词且空结果时须走专门空态，不落到「资料库还是空的」')
  c.ok(/title="资料库还是空的"/.test(s), '真空态文案仍保留（有关键词与真空态必须分开）')
  c.ok(!/activityIndicator|loading={true}/.test(s.slice(s.indexOf('title="没有匹配的资料"') - 200, s.indexOf('title="资料库还是空的"'))),
    '无结果空态不得伪装成加载中')
})

m.test('C3 详情页搜题无结果：补边界说明，不吞已有结果/声明', (c) => {
  const a = read('src/components/answer-editor.tsx')
  const block = a.match(/\{!hasRefs \? \([\s\S]{0,560}检索只按名称和已抽取的文字匹配[\s\S]{0,200}\) : null\}/)?.[0] || ''
  c.ok(block.length > 0, '无参考例题时须补一段「检索边界」说明')
  c.ok(/图片、扫描件的内容没有文字，暂时无法按内容匹配/.test(block), '文案须说清图片/扫描件内容不参与匹配')
  const iNote = a.indexOf('{candidate.note ? ('), iHint = a.indexOf('检索只按名称和已抽取的文字匹配'), iDisclaimer = a.indexOf('事先声明</Text>')
  c.ok(iNote >= 0 && iNote < iHint && iHint < iDisclaimer,
    '顺序须为：如实告知 → 检索边界 → 事先声明/结果，不能先给结果再解释')
  c.ok(/KB_SEARCH_ENABLED && \(/.test(a), '资料库搜题入口按 B 保留，不受本轮影响')
})

export default m
