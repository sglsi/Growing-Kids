// 模块 203：D-290 快速录入存储恢复普通题目（母卷只归整卷/自动分题）（P-131）
//
// ── 触发（思傅 2026-12-20）──────────────────────────────────────────────────
//   「当前快速录入的题目存储流程被破坏，不论是用原图存储，还是对原图进行优化处理后
//    存储，均显示『已存为母卷』，而在最近题目列表却没有正确显示录入的图片，自动分题
//    功能中要求会存入母卷，并且不显示母卷，是因为有分题的存在和显示」
//
// ── 根因 ────────────────────────────────────────────────────────────────────
//   D-286 把「整图存母卷」一刀切到所有整图保存路径，包括快速录入的「以图片形式保存」
//   （原图直存与编辑优化后回填再存共用 handleSaveImageDirect）：uploadImage 带
//   archiveTo:'source' ⇒ 后端只建 library_docs(paper_source) 母卷、不建 timeline(kind=image)
//   ⇒ 最近题目列表没有录入的图片，toast 还误报「已存为母卷（资料库）」。
//   自动分题（mode==='auto'）按框保存本来就会拆出题目显示，母卷只作来源引用，应保留。
//
// ── 锁什么 ──────────────────────────────────────────────────────────────────
//   A1 快速录入直存恢复普通题目（purpose=save 无 archiveTo / saveQuestionAsImage / toast / 失效兜底）
//   A2 原图与优化处理后共用同一保存入口（编辑确认回填 paperImage；页面按钮绑定 handleSaveImageDirect）
//   B1 自动分题按框保存仍走母卷（createLibrarySource + 每题 source_doc_id/source_image_key），母卷不算题
//   B2 编辑器/首页/复习本「另存母卷」保留（D-286 原意，不是快速录入）
//   C1 后端默认归档仍建 timeline(kind=image)，archive_to=source 仍只建母卷不建 timeline
//   D1 台账：P-131 / D-290 / 报告 / 规则 04 / 手册版本

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M203', 'D-290 快速录入存储恢复普通题目（母卷只归整卷/自动分题）（P-131）')

const ROOT = path.resolve(process.cwd(), '..')
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const EDITOR = 'src/components/image-editor.tsx'
const UPLOAD = 'server/src/upload/upload.controller.ts'
const API = 'src/services/api.ts'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-131-快速录入恢复普通题目-母卷只归整卷与自动分题-D290.md'
const REPORT = 'docs/reports/D-290-快速录入存储恢复普通题目-20261220.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MANUAL = 'docs/design/GK-SRS-03-用户使用手册.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')
const code = (f) => stripComments(read(f))

m.test('A1 快速录入直存恢复普通题目：purpose=save 无 archiveTo + 补学科 + 已保存到最近题目', (c) => {
  const rec = code(RECOGNIZE)
  const s = rec.indexOf('const handleSaveImageDirect = async () => {')
  const e = rec.indexOf('const subjectIndex =', s)
  c.ok(s > 0 && e > s, '必须存在 handleSaveImageDirect 函数')
  const direct = s > 0 && e > s ? rec.slice(s, e) : ''
  c.ok(/uploadImage\(paperImage, \{ purpose: 'save' \}\)/.test(direct),
    '快速录入「以图片形式保存」须 purpose=save（建 timeline kind=image 普通题）')
  c.ok(!/archiveTo/.test(direct), '⛔ 快速录入直存不得带 archiveTo（否则只建母卷不进最近题目）')
  c.ok(/const subs = await ensureSubjects\(\)/.test(direct) &&
    /const sid = defaultSubject \|\| subs\[1\]\?\.id \|\| subs\[0\]\?\.id/.test(direct),
    '直存前须取默认学科（旧逻辑恢复）')
  c.ok(/saveQuestionAsImage\(sid, up\.key, up\.url, up\.timeline_id\)/.test(direct),
    '直存后须用 saveQuestionAsImage 补学科归属（不重复建条目）')
  c.ok(/if \(!up \|\| \(!up\.timeline_id && !up\.key\)\) throw new Error\('保存未生效，请重试'\)/.test(direct),
    '上传返回须校验 timeline_id/key，防止静默保存空')
  c.ok(/已保存到最近题目/.test(direct) && !/已存为母卷/.test(direct),
    'toast 须为「已保存到最近题目」，不得再显示「已存为母卷」')
  c.ok(/nudgeLoginIfAnonymous\(\)/.test(direct) && /clearWorkspaceAfterSave\(\)/.test(direct),
    '直存成功仍须引导登录 + 清工作台（D-125/D-142）')
  c.ok(/setTimeout\(\(\) => Taro\.navigateBack\(\), 800\)/.test(direct), '直存成功后返回上一页')
  c.ok(!/createLibrarySource|createTimeline\(/.test(direct), '直存路径不得再调 createLibrarySource/createTimeline')
})

m.test('A2 原图与优化处理后共用同一保存入口（编辑确认回填 paperImage，按钮绑 handleSaveImageDirect）', (c) => {
  const rec = code(RECOGNIZE)
  const conf = rec.slice(
    rec.indexOf('const handleEditorConfirm = (path: string) => {'),
    rec.indexOf('const handleRecognizePaper = async () => {'),
  )
  c.ok(/if \(slot === 'paper'\) setPaperImage\(path\)/.test(conf),
    '快速录入编辑器确认后须把处理结果回填到 paperImage（不落库）')
  const paperStart = rec.indexOf("{mode === 'paper' ? (")
  const paperUi = rec.slice(paperStart, rec.indexOf(") : mode === 'split' ? (", paperStart))
  c.ok(/onClick=\{\(\) => handleSaveImageDirect\(\)\}/.test(paperUi) && /以图片形式保存/.test(paperUi),
    '快速录入主按钮「以图片形式保存」须绑 handleSaveImageDirect（原图与优化后同一入口）')
  c.ok(/openEditorWithAction\('paper', 'auto'\)/.test(paperUi) && /openEditorWithAction\('paper', 'enhance'\)/.test(paperUi),
    '快速录入「自动调正 / 智能高清」仍打开编辑器，处理结果回填后走同一保存入口')
  const fIdx = rec.indexOf('flowMode={editor && editor.slot ===')
  const mainEditor = fIdx > 0 ? rec.slice(fIdx, fIdx + 1800) : ''
  c.ok(fIdx > 0 && /enableSaveToInbox=\{false\}/.test(mainEditor) && /confirmText="用这张图"/.test(mainEditor),
    '快速录入编辑器不提供独立保存按钮（避免绕开「以图片形式保存」）')
})

m.test('B1 自动分题按框保存母卷随题（D-300 修订：不再建资料库条目，只存一张原图多题链接）', (c) => {
  const rec = code(RECOGNIZE)
  const autoStart = rec.indexOf("if (mode === 'auto') {")
  const autoEnd = rec.indexOf('const picked = drafts.filter', autoStart)
  c.ok(autoStart > 0 && autoEnd > autoStart, '必须存在 mode===\'auto\' 按框保存分支')
  const auto = autoStart > 0 && autoEnd > autoStart ? rec.slice(autoStart, autoEnd) : ''
  c.ok(/const sourceKeysByPage = new Map<number, string>\(\)/.test(auto),
    'D-300：自动分题须按来源页记母卷原图 key（同一页只记一个 key，多题复用）')
  c.ok(!/createLibrarySource\(/.test(auto) && !/source_doc_id/.test(auto),
    'D-300：自动分题不得再 createLibrarySource / 写 source_doc_id（资料库不出现母卷）')
  c.ok(/source_image_key: srcKeys\[0\], source_image_keys: srcKeys/.test(auto),
    'D-300：每题 payload 须带 source_image_key / source_image_keys（母卷与分题强关联）')
  c.ok(/createTimelineBatch\(payloads\)/.test(auto) && /已存入收件箱/.test(auto),
    '自动分题仍把拆出的题目批量存入收件箱（列表显示的是分题而非母卷）')
  c.ok(!/uploadImage\(paperImage, \{ purpose: 'save', archiveTo: 'source' \}\)/.test(rec),
    '识别页不得再有快速录入整图直存母卷的写法')
})

m.test('B2 编辑器/首页/复习本「另存母卷」保留（D-286 原意，不属于快速录入）', (c) => {
  const ed = code(EDITOR)
  const edSave = ed.slice(ed.indexOf('const handleSave = async () =>'), ed.indexOf('const handleConfirm = async () =>'))
  c.ok(/createLibrarySource\(/.test(edSave) && /archiveTo: 'source'/.test(edSave),
    '图片编辑器独立保存仍存母卷（D-286，保留）')
  const editorHook = code('src/lib/use-timeline-image-editor.ts')
  c.ok(/archiveTo: 'source'/.test(editorHook) && /createLibrarySource\(/.test(editorHook) && /已另存为母卷/.test(editorHook),
    '共享编辑器 hook「高清/调正另存」仍另存母卷且原图保留（D-286，保留；D-309 收口首页/复习本共用实现）')
  for (const [name, f] of [['首页', INDEX], ['复习本', SUBJECT]]) {
    const s = code(f)
    c.ok(/from '@\/lib\/use-timeline-image-editor'/.test(s), `${name} 须接入共享编辑器 hook（另存母卷规则在 hook 内）`)
  }
})

m.test('C1 后端默认归档仍建 timeline(kind=image)；archive_to=source 仍只建母卷不建 timeline', (c) => {
  const up = code(UPLOAD)
  c.ok(/const imageToSource = archiveTo === 'source'/.test(up), 'upload.controller 须有 archive_to=source 开关')
  const defIdx = up.indexOf('} else if (isImage) {')
  const defBlk = defIdx > 0 ? up.slice(defIdx, defIdx + 700) : ''
  c.ok(/timelineService\.create\(userId, \{[\s\S]{0,240}kind: 'image'/.test(defBlk) && /timelineId = item\.id/.test(defBlk),
    '默认 purpose=save 图片仍建 timeline(kind=image) 并回传 timelineId（快速录入靠它进最近题目）')
  const srcIdx = up.indexOf('if (isImage && imageToSource)')
  const srcBlk = srcIdx > 0 ? up.slice(srcIdx, up.indexOf('} else if (isImage && imageToLibrary)')) : ''
  c.ok(srcIdx > 0 && /libraryService\.createSource\(/.test(srcBlk) && !/timelineService\.create/.test(srcBlk),
    'archive_to=source 仍只建母卷、不建 timeline 普通题')
  const api = code(API)
  c.ok(/if \(opts\.archiveTo\) qs\.push\(`archive_to=\$\{opts\.archiveTo\}`\)/.test(api),
    'api.ts 仅在传 archiveTo 时才带 archive_to（默认不带）')
})

m.test('D1 台账：P-131 / D-290 / 报告 / 规则 04 / 手册版本同步', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  if (fs.existsSync(path.join(ROOT, PROPOSAL))) {
    const p = read(PROPOSAL)
    c.ok(/状态：\s*已实施/.test(p), 'P-131 状态须为已实施')
    c.ok(/关联决策：\s*D-290/.test(p), 'P-131 须关联 D-290')
  }
  c.ok(read(DECISION).includes('## D-290'), 'decision-log.md 须有 D-290 条目')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const r04 = read(RULE04)
  c.ok(r04.includes('D-290'), '规则 04 须记录 D-290')
  c.ok(/快速录入/.test(r04) && /母卷/.test(r04), '规则 04 须写明「快速录入存普通题、母卷只归整卷/自动分题」')
  const man = read(MANUAL)
  c.ok(/D-290/.test(man), '用户使用手册版本记录须回写 D-290')
})

export default m
