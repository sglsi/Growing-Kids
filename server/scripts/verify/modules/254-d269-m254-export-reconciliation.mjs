// 模块 254：汇总 PDF/Word 导出结构与内容对账（D-269 / D-270 / D-272 / GK-QA-24 §3.2 M254）
//
// 证伪目标：
//   · 空 ids / 不存在 id / 他人 id → 不得 500、不得泄露他人内容
//   · 有题面图的题 → PDF 魔数 %PDF、Word 魔数 PK（zip），可下载、字节数 > 0
//   · 同题多图（D-272 题干图并排）与答案图混合 → 合成单元数对账、Word 媒体无断链 r:embed
//   · 合成结果归档进 documents（doc_id 可查），题数/图片数守恒
//
// 方法：E1 隔离库用 pg 造题 + 真实上传 PNG 拿 key，调 /api/pdf/combine 的 pdf/docx 两分支，
//       用 lib/zip.mjs 解包核对 document.xml 与 rels 的媒体引用完整性，finally 按 user_id 清干净。
// ⛔ 只在 E1 运行（qa24-lifecycle 防呆硬闸：非本机立即拒绝）。

import { Module } from '../lib/harness.mjs'
import { assertLocalOnly, adminPg } from '../lib/qa24-lifecycle.mjs'
import { listEntries, readEntry, docxText } from '../lib/zip.mjs'

const m = new Module('M254', '汇总导出结构与内容对账')

const TAG = 'qa254'
import { randomUUID } from 'node:crypto'
const uid = () => randomUUID()

async function uploadPng(c, token, seed) {
  // 用 sharp 造内容不同的小 PNG（避开 #121 同文件去重）
  const sharp = (await import('sharp')).default
  const buf = await sharp(Buffer.from(
    `<svg width="120" height="80"><rect width="100%" height="100%" fill="white"/>`
    + `<rect x="10" y="${10 + (seed % 5) * 10}" width="100" height="6" fill="black"/></svg>`,
  )).png().toBuffer()
  const form = new FormData()
  form.append('file', new Blob([buf], { type: 'image/png' }), `qa254-${seed}.png`)
  form.append('purpose', 'attach')
  const res = await c.api('POST', '/upload', { token, form, timeout: 60000 })
  if (res.status !== 200) throw new Error(`上传 PNG 失败 ${res.status}: ${res.text.slice(0, 200)}`)
  return res.json.data.key || res.json.data.file_key
}

async function insertQuestion(pg, id, userId, content) {
  await pg.query(
    "insert into timeline_items (id, user_id, kind, title, content) values ($1, $2, 'question', $3, $4::jsonb)",
    [id, userId, `${TAG}-${id.slice(-4)}`, JSON.stringify(content)],
  )
}

async function downloadCheck(c, token, url, magic) {
  const raw = await fetch(url, {
    headers: { 'X-Auth-Token': token },
    signal: AbortSignal.timeout(60000),
  })
  if (raw.status !== 200) throw new Error(`下载导出文件失败 HTTP ${raw.status}: ${url.slice(0, 100)}`)
  const buf = Buffer.from(await raw.arrayBuffer())
  if (buf.length < 100) throw new Error(`导出文件过小 ${buf.length}B`)
  const head = magic === 'pdf' ? '%PDF' : 'PK'
  if (buf.subarray(0, head.length).toString('latin1') !== head) {
    throw new Error(`导出文件魔数不符：期望 ${head}，实际 ${buf.subarray(0, 8).toString('hex')}`)
  }
  return buf
}

m.test('边界：空 ids / 全不存在 id / 无图纯文字题 → 4xx，绝不 500', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const empty = await c.api('POST', '/pdf/combine', { token: id.token, body: { ids: [], format: 'pdf' } })
  c.ok(empty.status >= 400 && empty.status < 500, `空 ids 应 4xx，实际 ${empty.status}`)

  const missing = await c.api('POST', '/pdf/combine', {
    token: id.token, body: { ids: ['00000000-0000-4000-8000-999999999999'], format: 'pdf' },
  })
  c.ok(missing.status >= 400 && missing.status < 500, `不存在 id 应 4xx，实际 ${missing.status}`)

  const pg = adminPg()
  await pg.connect()
  const qText = uid()
  const qEmpty = uid()
  try {
    // D-155/D-270：有题干文字（figure_mode=none）应走文字块进卷 ⇒ 200，且题干文字不丢
    await insertQuestion(pg, qText, id.userId, {
      question: 'QA254纯文字题干标记42', answer: '42', status: 'answered', figure_mode: 'none',
    })
    const r = await c.api('POST', '/pdf/combine', {
      token: id.token, body: { ids: [qText], format: 'docx', title: `${TAG}-text` }, timeout: 90000,
    })
    c.status(r, 200, `纯文字题应可合成 docx（文字块进卷），实际：${r.text.slice(0, 200)}`)
    const zipBuf = await downloadCheck(c, id.token, r.json.data.url, 'zip')
    const text = docxText(zipBuf)
    c.ok(text.includes('QA254纯文字题干标记42'), `纯文字题的题干未进卷（D-155/D-270 回归）；实际 docx 文本：${text.slice(0, 300)}`)

    // 既无题干文字又无任何图片 ⇒ 无可合成单元，应 4xx
    await insertQuestion(pg, qEmpty, id.userId, { question: '', status: 'answered', figure_mode: 'none' })
    const e = await c.api('POST', '/pdf/combine', { token: id.token, body: { ids: [qEmpty], format: 'pdf' } })
    c.ok(e.status >= 400 && e.status < 500, `空题应 4xx，实际 ${e.status}`)
  } finally {
    await pg.query('delete from timeline_items where id = any($1::text[])', [[qText, qEmpty]])
    await pg.query("delete from documents where title = $1", [`${TAG}-text`])
    await pg.end()
  }
})

m.test('PDF/Word 对账：3 道含题面图题（含同题多图）→ 魔数正确、归档在 documents、图片数守恒', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const pg = adminPg()
  await pg.connect()
  const ids = [uid(), uid(), uid()]
  try {
    const k1 = await uploadPng(c, id.token, 1)
    const k2 = await uploadPng(c, id.token, 2)
    const k3 = await uploadPng(c, id.token, 3)
    // 第 1 题 1 张整题图；第 2 题 2 张题面图（D-272 并排）；第 3 题 1 张答案图 + 1 张题干图
    await insertQuestion(pg, ids[0], id.userId, {
      question: '第一题', figure_mode: 'whole', question_images: [k1], status: 'answered',
    })
    await insertQuestion(pg, ids[1], id.userId, {
      question: '第二题', figure_mode: 'whole', question_images: [k2, k3], status: 'answered',
    })
    await insertQuestion(pg, ids[2], id.userId, {
      question: '第三题', figure_mode: 'whole', question_images: [k1], answer_images: [k2], status: 'answered',
    })

    const pdf = await c.api('POST', '/pdf/combine', {
      token: id.token, body: { ids, format: 'pdf', title: `${TAG}-pdf` }, timeout: 90000,
    })
    c.status(pdf, 200, `PDF 合成失败：${pdf.text.slice(0, 250)}`)
    const pd = pdf.json?.data || {}
    c.ok(pd.url && pd.doc_id, `PDF 未返回 url/doc_id：${JSON.stringify(pd).slice(0, 200)}`)
    c.ok(pd.pages >= 1 && pd.images >= 4, `PDF 页数/图片数异常：pages=${pd.pages} images=${pd.images}`)
    const pdfBuf = await downloadCheck(c, id.token, pd.url, 'pdf')
    c.ok(pdfBuf.length > 1000, `PDF 字节数过小 ${pdfBuf.length}`)

    const docx = await c.api('POST', '/pdf/combine', {
      token: id.token, body: { ids, format: 'docx', title: `${TAG}-docx` }, timeout: 90000,
    })
    c.status(docx, 200, `Word 合成失败：${docx.text.slice(0, 250)}`)
    const dd = docx.json?.data || {}
    c.ok(dd.url && dd.doc_id, `Word 未返回 url/doc_id：${JSON.stringify(dd).slice(0, 200)}`)
    const zipBuf = await downloadCheck(c, id.token, dd.url, 'zip')
    const entryNames = new Set(listEntries(zipBuf).map((e) => e.name))
    c.ok(entryNames.has('word/document.xml'), 'docx 缺 word/document.xml')
    c.ok(entryNames.has('word/_rels/document.xml.rels'), 'docx 缺 rels')
    const xml = readEntry(zipBuf, 'word/document.xml').toString('utf8')
    const rels = readEntry(zipBuf, 'word/_rels/document.xml.rels').toString('utf8')
    // 断链检查：document.xml 里每个 r:embed 都必须在 rels 有映射，且映射目标在 zip 内存在
    const embeds = [...xml.matchAll(/r:embed="([^"]+)"/g)].map((x) => x[1])
    c.ok(embeds.length >= 4, `docx 图片引用过少：${embeds.length}`)
    const relMap = new Map([...rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((x) => [x[1], x[2]]))
    for (const rid of embeds) {
      const target = relMap.get(rid)
      c.ok(!!target, `docx 断链 r:embed=${rid} 在 rels 中无映射`)
      if (target) c.ok(entryNames.has(`word/${target}`), `docx 断链媒体文件缺失：word/${target}`)
    }
    const text = docxText(zipBuf)
    c.ok(text.includes('复习资料'), 'docx 缺标题')

    // 归档核对：两个 doc_id 都应在 documents 表且属于本人
    const docs = await pg.query('select id, type from documents where id = any($1::text[]) and user_id = $2', [[pd.doc_id, dd.doc_id], id.userId])
    c.eq(docs.rowCount, 2, '合成结果未全部归档进 documents')
  } finally {
    await pg.query('delete from timeline_items where id = any($1::text[])', [ids])
    await pg.query('delete from documents where title in ($1, $2)', [`${TAG}-pdf`, `${TAG}-docx`])
    await pg.end()
  }
})

m.test('越权：ids 混入他人题 id → 不泄露他人内容、不 500', async (c) => {
  assertLocalOnly()
  const id = await c.ident('main')
  const foe = await c.foe()
  const pg = adminPg()
  await pg.connect()
  const own = uid()
  const theirs = uid()
  try {
    const k = await uploadPng(c, id.token, 9)
    await insertQuestion(pg, own, id.userId, { question: '本人题', figure_mode: 'whole', question_images: [k] })
    await insertQuestion(pg, theirs, foe.userId, { question: 'SECRET_FOE_254', figure_mode: 'whole', question_images: [k] })
    const r = await c.api('POST', '/pdf/combine', {
      token: id.token, body: { ids: [own, theirs], format: 'docx', title: `${TAG}-foe` }, timeout: 90000,
    })
    c.ok(r.status < 500, `混入他人 id 触发 500：${r.text.slice(0, 200)}`)
    if (r.status === 200 && r.json?.data?.url) {
      const zipBuf = await downloadCheck(c, id.token, r.json.data.url, 'zip')
      const text = docxText(zipBuf)
      c.ok(!text.includes('SECRET_FOE_254'), '导出 docx 泄露了他人题目内容')
    }
  } finally {
    await pg.query('delete from timeline_items where id = any($1::text[])', [[own, theirs]])
    await pg.query("delete from documents where title = $1", [`${TAG}-foe`])
    await pg.end()
  }
})

export default m
