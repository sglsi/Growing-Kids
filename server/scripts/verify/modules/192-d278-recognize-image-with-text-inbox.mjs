// 模块 192：D-278 整卷识别「图片随文字存入收件箱」（P-119）
//
// ── 背景（思傅 2026-12-18 平板新用户实测）────────────────────────────────────
//   拍照 → 裁剪 → 灰度 → 「识别文字」→ 核对 → 「存入收件箱」后，图片没有随文字入库：
//   ① 后端 `/api/ocr/recognize-exam` 只回文字，`question_image_keys` 恒空；
//   ② 前端 `handleSave` 写 `content.question_images = d.question_image_keys || []` ⇒ 空数组；
//   ③ 详情页「＋ 从题面图裁图」(D-266) 只读 `question_image_urls` ⇒ 报「本题没有题面图」，
//      没法从原图裁插图。
//   修复：
//   A. `recognizePaper` 把本次上传的来源图 key 补进每道题的 `question_image_keys`
//      （纯函数 `attachSourceImageKeys`，已有 key 不动；上传不带 purpose ⇒ 持久化 blob）；
//   B. `handleRecognizePaper` 给 paper 草稿显式 `figure_mode: 'none'`（整页原图只作裁图源，
//      不自动当「整题原图」印进汇总/导出；裁出内嵌切图后 D-270 按 inline 出卷）；
//   C. 「另存 Word」同 key 全卷只嵌首次（`collectDocxImages`）；合并题图片 key 去重
//      （`dedupeImageKeys`）。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 纯函数可单编直跑、零依赖/零网络
//   A2 attachSourceImageKeys 行为：缺 key 补来源图、已有 key 不动、空 key 原样返回
//   A3 collectDocxImages 行为：题面图在前答案图在后、同 key 全卷只嵌一次、空值过滤
//   A4 dedupeImageKeys 行为：保序去重 + 滤空
//   A5 接线：api recognizePaper / 识别页 drafts+figure_mode / 另存 Word / 合并题 / 详情页裁图入口
//   B1 边界：只存图路径不变；doc 模式不动；上传非 temp；不新增网络请求
//   B2 台账：P-119 提案、D-278 决策、规则 04、DD-14 同步

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Module } from '../lib/harness.mjs'

const require = createRequire(import.meta.url)
const m = new Module('M192', 'D-278 整卷识别图片随文字存入收件箱')

const ROOT = path.resolve(process.cwd(), '..')
const LIB = 'src/lib/recognize-image-keys.ts'
const API = 'src/services/api.ts'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-119-整卷识别图片随文字存入收件箱-D278.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const REPORT = 'docs/reports/整卷识别图片随文字入库-D278-20261218.md'
const DD14 = 'docs/design/GK-DD-14-错题提取流程详细设计.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => {
    const i = l.indexOf('//')
    return i >= 0 ? l.slice(0, i) : l
  })
  .join('\n')
const code = (f) => stripComments(read(f))

async function loadLib(tag) {
  const ts = require(path.join(ROOT, 'server/node_modules/typescript'))
  const js = ts.transpileModule(read(LIB), {
    compilerOptions: { module: 99, target: 4, isolatedModules: true },
  }).outputText
  const out = path.join(ROOT, '.tmp', `verify-${tag}.mjs`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, js)
  return import(pathToFileURL(out).href + '?t=' + Date.now())
}

m.test('A1 纯函数模块：零依赖零网络，三个导出齐全', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, LIB)), `缺少 ${LIB}`)
  const s = code(LIB)
  c.ok(!/^\s*import\s/m.test(s), '纯函数模块不得有任何 import（Node 单编直跑契约）')
  c.ok(!/Taro\.|request\(|fetch\(|getStorage|setStorage/.test(s), '纯函数模块不得触网/读写存储')
  for (const fn of ['attachSourceImageKeys', 'collectDocxImages', 'dedupeImageKeys']) {
    c.ok(new RegExp(`export function ${fn}[<(]`).test(s), `缺纯函数 ${fn}`)
  }
})

m.test('A2 attachSourceImageKeys：缺题面图补来源图，已有 key 不动，空 key 不伪造', async (c) => {
  const { attachSourceImageKeys } = await loadLib('m192-attach')
  const K = 'blobs/ab/abc123/display.webp'
  const src = [
    { question_content: '题1', question_image_keys: [] },
    { question_content: '题2' },
    { question_content: '题3', question_image_keys: ['own/key'] },
  ]
  const out = attachSourceImageKeys(src, K)
  c.eq(out.length, 3, '题数不变')
  c.eq(out[0].question_image_keys.join(','), K, '空数组须补来源图 key')
  c.eq(out[1].question_image_keys.join(','), K, '缺字段须补来源图 key')
  c.eq(out[2].question_image_keys.join(','), 'own/key', '已有题面图 key 不得被覆盖（题答同传/切块流）')
  c.eq(out[0].question_content, '题1', '其它字段原样保留')
  c.eq(src[0].question_image_keys.length, 0, '不得就地修改入参')

  const empty = attachSourceImageKeys(src, '   ')
  c.eq(empty, src, '空 key 时原样返回（不得写入空字符串污染 question_images）')
})

m.test('A3 collectDocxImages：题面在前答案在后，同 key 全卷只嵌首次', async (c) => {
  const { collectDocxImages } = await loadLib('m192-docx')
  const page = 'blobs/aa/page/display.webp'
  // 整卷识别：一道题一张整页原图 ⇒ 多题共用同一 key，只嵌第一次
  const paper = collectDocxImages([
    { question_image_keys: [page] },
    { question_image_keys: [page] },
    { question_image_keys: [page] },
  ])
  c.eq(paper.map((a) => a.join(',')).join('|'), `${page}||`, '同一整页原图不得在 Word 里重复印 N 遍')

  // split 每题各自裁图：all keys 都保留
  const split = collectDocxImages([
    { question_image_keys: ['q1'] },
    { question_image_keys: ['q2', 'q2b'], answer_image_keys: ['a2'] },
  ])
  c.eq(split.map((a) => a.join(',')).join('|'), `q1|q2,q2b,a2`, 'split 各自 key 必须全部保留且题面在前、答案在后')

  // 空值 / 空白过滤，不产生空 key
  const dirty = collectDocxImages([{ question_image_keys: ['', '  ', 'k1'], answer_image_keys: [undefined, 'k1', 'k2'] }])
  c.eq(dirty[0].join(','), 'k1,k2', '空串/空白/重复 key 须过滤')
})

m.test('A4 dedupeImageKeys：保序去重 + 滤空', async (c) => {
  const { dedupeImageKeys } = await loadLib('m192-dedupe')
  const out = dedupeImageKeys(['k2', 'k1', 'k2', '', undefined, null, ' k1 '])
  c.eq(out.join(','), 'k2,k1', '合并题图片 key 须保序去重并滤空')
})

m.test('A5 接线：api 补 key / paper 草稿 figure_mode none / 另存 Word 去重 / 合并去重 / 详情页裁图', (c) => {
  const api = code(API)
  const rec = code(RECOGNIZE)
  const det = code(DETAIL)

  // api：recognizePaper 上传拿 key（不带 purpose ⇒ 持久化，非 temp），结果补来源图 key
  const rp = api.slice(api.indexOf('export async function recognizePaper('))
  c.ok(/const \{ key \} = await uploadFile\(filePath\)/.test(rp), 'recognizePaper 须从 uploadFile 取回 key')
  c.ok(/return attachSourceImageKeys\(items, key\)/.test(rp), 'recognizePaper 须把来源图 key 补进 items')
  c.ok(!/uploadFile\(filePath, \{ purpose: 'temp' \}\)/.test(rp), '来源图不得以 temp 上传（24h 后会被回收，已存题图裂掉）')

  // 识别页：paper 草稿保留 question_image_keys 并显式 none；保存仍写 question_images；doc 模式不动
  c.ok(/setDrafts\(result\.map\(\(r\) => \(\{ \.\.\.r, subject_id: sid, figure_mode: r\.figure_mode \?\? 'none' \}\)\)\)/.test(rec),
    'handleRecognizePaper 须给 paper 草稿显式 figure_mode none（整页原图不当整题图印）')
  c.ok(/question_images: d\.question_image_keys \|\| \[\]/.test(rec), 'handleSave 须继续把 question_image_keys 写进 question_images')
  const docBlock = rec.slice(rec.indexOf('const handleRecognizeDoc'))
  c.ok(/setDrafts\(result\.map\(\(r\) => \(\{ \.\.\.r, subject_id: sid \}\)\)\)/.test(docBlock), 'doc 模式草稿保持原样（无来源图 key 可挂）')

  // 另存 Word：走 collectDocxImages 去重
  c.ok(/const docxImages = collectDocxImages\(src\)/.test(rec), '另存 Word 须用 collectDocxImages 计算逐题 images')
  c.ok(/images: docxImages\[i\] \|\| \[\]/.test(rec), '另存 Word 的 items[].images 须取自 docxImages')
  // 合并题：图片 key 去重
  c.ok(/question_image_keys: dedupeImageKeys\(parts\.flatMap\(\(d\) => d\.question_image_keys \|\| \[\]\)\)/.test(rec),
    '合并题须对 question_image_keys 去重（同源整页图不能存两遍）')

  // 详情页：消费 question_image_urls，「从题面图裁图」入口依赖它
  c.ok(/item\?\.question_image_urls\?\.length \?/.test(det), '详情页须渲染题目原图区（读 question_image_urls）')
  const addFig = det.slice(det.indexOf('const handleAddFigureFromQuestionImage'))
  c.ok(/item\?\.question_image_urls \|\| \[\]/.test(addFig), '「从题面图裁图」须以 question_image_urls 为源')
  c.ok(/setFigEditorSrc\(urls\[0\]\)/.test(addFig), '单张题面图须直接进入裁图编辑器')
})

m.test('B1 边界：D-290 起快速录入只存图恢复为普通题目（母卷只归整卷/自动分题）；不新增网络请求', (c) => {
  const rec = code(RECOGNIZE)
  const direct = rec.slice(rec.indexOf('const handleSaveImageDirect'), rec.indexOf('const subjectIndex ='))
  c.ok(/uploadImage\(paperImage, \{ purpose: 'save' \}\)/.test(direct) && !/archiveTo/.test(direct),
    'D-290：「以图片形式保存」须 purpose=save 建 timeline(kind=image) 题条目（⛔ archiveTo=source 母卷）')
  c.ok(/saveQuestionAsImage\(sid, up\.key, up\.url, up\.timeline_id\)/.test(direct) &&
    /已保存到最近题目/.test(direct),
    'D-290：直存后须补学科建档并提示「已保存到最近题目」')
  c.ok(!/Taro\.request\(|wx\.request\(/.test(code(LIB)), '纯函数不得发请求')
})

m.test('B2 台账：P-119 / D-278 / 规则 04 / DD-14 同步', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/状态：\s*已实施/.test(p), 'P-119 提案状态须为已实施')
  c.ok(/关联决策：\s*D-278/.test(p), 'P-119 须关联 D-278')
  c.ok(read(DECISION).includes('## D-278'), 'decision-log.md 须有 D-278 条目')
  const r = read(RULE04)
  c.ok(r.includes('D-278'), '规则 04 须记录 D-278')
  c.ok(r.includes('recognize-image-keys'), '规则 04 须写明 recognize-image-keys 纯函数与 question_images 挂载约束')
  const dd = read(DD14)
  c.ok(dd.includes('D-278'), 'GK-DD-14 须同步 D-278（整卷识别题面图随文字入库）')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
})

export default m
