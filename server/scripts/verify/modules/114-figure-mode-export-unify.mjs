// 模块 114：复习资料图文混排定档与出卷口径统一（P0 / D-155）
//
// 为什么单独一个模块：PDF 旧逻辑「有整题图就丢掉用户改过的题干」，
// DOCX 旧逻辑「题干文字 + 整题图后置全放」——两条链口径相反，
// 前者让用户 OCR 校正白做，后者必然同段印两遍。P0 抽出零依赖定档模块，
// 两条链必须共用；本模块既真实执行定档函数做行为断言，也静态锁住接线。
//
// 🔴 红线：整题裁块含题干文字，inline/whole 必须互斥；
//    fail-closed——缺图不拿邻图顶，定位不确定宁可整题图。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M114', '复习资料图文混排定档与出卷口径统一')
const ROOT = path.resolve(process.cwd(), '..')          // server/ → 仓库根
const SERVER = process.cwd()
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const TMP = path.join(ROOT, '.tmp', 'verify-figure-mode')

function compileFigureMode() {
  fs.mkdirSync(TMP, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      'server/src/shared/question-figure-mode.ts',
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
  return path.join(TMP, 'question-figure-mode.js')
}

/** JS/TS 去注释（负向断言必须先剥，否则注释里的旧规则会把自己打成 FAIL） */
function codeJs(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n')
}

/** P3：latex.ts 同样是零依赖单文件，单编后真实执行可读化断言 */
function compileLatex() {
  fs.mkdirSync(TMP, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      'server/src/pdf/latex.ts',
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
  return path.join(TMP, 'latex.js')
}

let FM = null

m.test('定档模块零依赖可单编，且导出 resolveFigureMode', async (c) => {
  const s = read('src/shared/question-figure-mode.ts')
  c.ok(!/^\s*import\s/m.test(s), '定档模块不得有 import（破坏单编直跑契约）')
  const out = compileFigureMode()
  c.ok(fs.existsSync(out), 'tsc 未产出 question-figure-mode.js')
  FM = await import(`file://${out.replace(/\\/g, '/')}?t=${Date.now()}`)
  c.ok(typeof FM.resolveFigureMode === 'function', '缺少 resolveFigureMode 导出')
})

m.test('四档判定：inline/whole/none/page 的文字与整题图互斥', async (c) => {
  // D-270：四档互斥用「纯整题图、无内嵌切图」场景验证；有文字+内嵌切图一律 inline 见下条
  const d = (mode) => FM.resolveFigureMode({ figure_mode: mode, question: '已知条件如图', question_images: ['k'] })
  const a = d('inline')
  c.ok(a.mode === 'inline' && a.withStem && !a.withWhole && a.explicit, 'inline 档必须文字进卷、整题图不进卷')
  const b = d('whole')
  c.ok(b.mode === 'whole' && !b.withStem && b.withWhole && b.explicit, 'whole 档必须整题图进卷、文字不进卷')
  const n = d('none')
  c.ok(n.mode === 'none' && n.withStem && !n.withWhole, 'none 档必须只有文字')
  const p = d('page')
  c.ok(p.mode === 'page' && !p.withStem && p.withWhole, 'page 档呈现应同 whole')
  for (const x of [a, b, n, p]) {
    c.ok(!(x.withStem && x.withWhole), `档 ${x.mode} 同时放文字与整题图（必然重复）`)
  }
})

m.test('D-270：题干有文字+内嵌切图一律 inline（显式 whole/none/page 也不再用原始整题图）', async (c) => {
  const base = { question: '已知条件如图 [图1]', question_images: ['k'], question_inline_figures: [{ slot: 1, file_key: 'f' }] }
  for (const mode of ['inline', 'whole', 'none', 'page', undefined]) {
    const x = FM.resolveFigureMode({ ...base, ...(mode ? { figure_mode: mode } : {}) })
    c.ok(x.mode === 'inline' && x.withStem && !x.withWhole,
      `文字+内嵌切图（figure_mode=${String(mode)}）必须走 inline（文字+内嵌图，不用整题原图）`)
  }
  // 只有原始整题图、无内嵌切图 ⇒ 仍按原档位（whole 兜底），图不能丢
  c.ok(FM.resolveFigureMode({ figure_mode: 'whole', question: '题干', question_images: ['k'] }).mode === 'whole',
    '无内嵌切图的 whole 保持整题图')
  c.ok(FM.resolveFigureMode({ question: '如图', question_images: ['k'] }).mode === 'whole',
    '无内嵌切图的老数据保持 whole 推断')
})

m.test('老数据推断：有[图N]+inline图→inline；有整题图→whole；都没有→none', async (c) => {
  c.ok(FM.resolveFigureMode({}).mode === 'none', '空 content 应推断 none')
  c.ok(
    FM.resolveFigureMode({ question: '如图 [图1]', question_images: ['k'], question_inline_figures: [{ slot: 1, file_key: 'f' }] }).mode === 'inline',
    '有 [图N] 且有 inline 图源应优先推断 inline',
  )
  c.ok(FM.resolveFigureMode({ question: '题干', question_images: ['k'] }).mode === 'whole', '只有整题图应推断 whole')
  // D-270 改口径：题干有文字 + 有内嵌切图 ⇒ 默认 inline（历史回填的切图无 [图N] 锚点也要出图）
  const noMarker = FM.resolveFigureMode({ question: '题干', question_inline_figures: [{ slot: 1, file_key: 'f' }] })
  c.ok(noMarker.mode === 'inline' && noMarker.withStem && !noMarker.withWhole,
    'D-270：有文字+内嵌切图（无 [图N]）必须走 inline，不显示原始整题图')
  c.ok(!FM.resolveFigureMode({ question: '题干' }).explicit, '推断结果不得标成 explicit')
  // 非法显式值不崩，回退到推断（fail-closed）
  const bad = FM.resolveFigureMode({ figure_mode: 'DROP TABLE', question_images: ['k'] })
  c.ok(bad.mode === 'whole' && !bad.explicit, '非法 figure_mode 应回退推断且不标 explicit')
})

m.test('PDF 出卷链接入定档，且删掉「有整题图就丢文字」旧分支', async (c) => {
  const s = codeJs(read('src/pdf/pdf.service.ts'))
  c.ok(s.includes("import { resolveFigureMode } from '../shared/question-figure-mode'"), 'PDF 未导入定档模块')
  c.ok(s.includes('const decision = resolveFigureMode(it.content)'), 'PDF 未对题目定档')
  c.ok(s.includes('if (decision.withStem && stem)'), 'PDF 题干文字未受档位控制')
  c.ok(s.includes('if (decision.withWhole)'), 'PDF 整题图未受档位控制')
  const stemAt = s.indexOf('if (decision.withStem && stem)')
  const wholeAt = s.indexOf('if (decision.withWhole)')
  c.ok(stemAt > 0 && wholeAt > stemAt, 'PDF 定档分支顺序异常')
  c.ok(!/if\s*\(\s*qImages\.length\s*\)/.test(s), 'PDF 仍保留「有整题图就走整题图」的旧隐式分支')
  c.ok(s.includes('splitQuestionRuns(stem'), 'PDF 丢失 [图N] 原位插图路径')
})

m.test('DOCX 出卷链接入定档，且删掉「文字+整题图全放」旧分支', async (c) => {
  const s = codeJs(read('src/document/document.service.ts'))
  c.ok(s.includes("import { resolveFigureMode } from '../shared/question-figure-mode'"), 'DOCX 未导入定档模块')
  c.ok(s.includes('const decision = resolveFigureMode(c)'), 'DOCX 未对题目定档')
  c.ok(s.includes('if (decision.withStem)'), 'DOCX 题干文字未受档位控制')
  c.ok(s.includes('if (decision.withWhole)'), 'DOCX 整题图未受档位控制')
  const stemAt = s.indexOf('if (decision.withStem)')
  const wholeAt = s.indexOf('if (decision.withWhole)')
  c.ok(stemAt > 0 && wholeAt > stemAt, 'DOCX 定档分支顺序异常')
  const qPara = s.indexOf('children.push(...(await this.questionParagraphs')
  const iPara = s.indexOf('children.push(...(await this.imageParagraphs(questionImageKeys)))')
  c.ok(qPara > stemAt && qPara < wholeAt, '题干段落不在 withStem 分支内')
  c.ok(iPara > wholeAt, '题面图段落不在 withWhole 分支内')
  c.ok(s.includes('this.questionParagraphs(c.question'), 'DOCX 丢失 [图N] 原位插图路径')
})

m.test('元素级规划模块零依赖可单编，图形标签判别排除公式', async (c) => {
  const s = read('src/shared/figure-inline-layout.ts')
  c.ok(!/^\s*import\s/m.test(s), '规划模块不得有 import（破坏单编直跑契约）')
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      'server/src/shared/figure-inline-layout.ts',
      '--outDir', TMP,
      '--module', 'commonjs', '--target', 'es2019', '--skipLibCheck', '--lib', 'es2019,dom',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
  const out = path.join(TMP, 'figure-inline-layout.js')
  c.ok(fs.existsSync(out), 'tsc 未产出 figure-inline-layout.js')
  const FGL = await import(`file://${out.replace(/\\/g, '/')}?t=${Date.now()}`)
  c.ok(typeof FGL.planFigureInline === 'function', '缺少 planFigureInline 导出')
  for (const t of ['figure', 'image', 'chart', 'FIGURE']) c.ok(FGL.isFigureBlockType(t), `${t} 应判为图形块`)
  for (const t of ['formula', 'inline_formula', 'equation', 'text', 'table', '']) {
    c.ok(!FGL.isFigureBlockType(t), `${t} 不得当图形裁（公式/文字必须走文字链）`)
  }
  c.ok(FGL.isFormulaBlockType('formula') && FGL.isFormulaBlockType('inline_formula'), '公式标签判别缺失')
  globalThis.__FGL = FGL
})

m.test('图形块按行插回 [图N]，只裁图形本身；多图按阅读序编号', async (c) => {
  const FGL = globalThis.__FGL
  const regions = [
    { text: '第一行题干', box: [0, 0, 100, 20] },
    { text: '第二行题干', box: [0, 30, 100, 50] },
    { text: '第三行题干', box: [0, 60, 100, 80] },
  ]
  const p = FGL.planFigureInline({
    rawText: '第一行题干\n第二行题干\n第三行题干',
    textRegions: regions,
    layoutBlocks: [{ type: 'figure', box: [110, 55, 160, 95], text: '' }],
    cropW: 200, cropH: 120,
  })
  c.ok(p.figureMode === 'inline' && p.reason === 'inline', `单图应走 inline，实际 ${p.figureMode}/${p.reason}`)
  c.ok(p.figures.length === 1 && p.figures[0].slot === 1, '应裁且只裁 1 个图形块')
  c.ok(p.figures[0].width === 50 && p.figures[0].height === 40, '裁框应为图形自身尺寸（不含题干文字）')
  c.ok(p.questionText.split('\n')[2].endsWith('[图1]'), '图形应插在其上方最后一行文字之后')
  c.ok(!p.questionText.split('\n')[0].includes('[图'), '不得插到错误行')

  const two = FGL.planFigureInline({
    rawText: '第一行题干\n第二行题干\n第三行题干',
    textRegions: regions,
    layoutBlocks: [
      { type: 'chart', box: [110, 65, 160, 95], text: '' },
      // 与第一行左右并排（x 不重叠、y 重叠）：应插在第一行之后
      { type: 'figure', box: [110, 0, 160, 20], text: '' },
    ],
    cropW: 200, cropH: 120,
  })
  c.ok(two.figures.length === 2 && two.figures[0].box[1] === 0, '多图应按阅读序（先上后下）排列')
  c.ok(two.questionText.split('\n')[0].endsWith('[图1]') && two.questionText.split('\n')[2].endsWith('[图2]'), '多图 slot 与插入行应一一对应')
})

m.test('定位不可靠一律整题图：重叠/整块误判/行数不匹配/无图形', async (c) => {
  const FGL = globalThis.__FGL
  const base = {
    rawText: '第一行\n第二行',
    textRegions: [{ text: '第一行', box: [0, 0, 100, 20] }, { text: '第二行', box: [0, 30, 100, 50] }],
    cropW: 120, cropH: 70,
  }
  const overlap = FGL.planFigureInline({ ...base, layoutBlocks: [{ type: 'figure', box: [10, 0, 90, 45], text: '' }] })
  c.ok(overlap.figureMode === 'whole' && overlap.reason === 'whole-overlap' && overlap.figures.length === 0, '与文字重叠必须降 whole')
  const tooBig = FGL.planFigureInline({ ...base, layoutBlocks: [{ type: 'figure', box: [0, 0, 120, 70], text: '' }] })
  c.ok(tooBig.figureMode === 'whole' && tooBig.reason === 'whole-bad-size', '整块误判成图形必须降 whole')
  const mismatch = FGL.planFigureInline({ ...base, rawText: '只有一行', layoutBlocks: [{ type: 'figure', box: [105, 5, 118, 45], text: '' }] })
  c.ok(mismatch.figureMode === 'whole' && mismatch.reason === 'whole-no-region', '行数不匹配必须降 whole')
  const none = FGL.planFigureInline({ ...base, layoutBlocks: [{ type: 'formula', box: [10, 5, 60, 20], text: 'x^2' }] })
  c.ok(none.figureMode === 'none' && none.figures.length === 0 && none.questionText === base.rawText, '公式块不得触发裁图，题干不得被改写')
})

m.test('生成侧接线：recognizeBlockRegion 用 layout 规划，异常降 whole', async (c) => {
  const s = codeJs(read('src/image/image.service.ts'))
  c.ok(s.includes("import { planFigureInline,") && s.includes("from '../shared/figure-inline-layout'"), '识别链未导入规划模块')
  c.ok(s.includes('const plan = planFigureInline('), '识别链未调用规划模块')
  c.ok(s.includes('layoutBlocks: local?.layout ?? []'), 'local.layout 没被用起来（P1 核心缺口）')
  c.ok(s.includes('textRegions: local?.text_regions ?? []'), '未传文字区域，无法算插入行')
  c.ok(s.includes('questionText = plan.questionText'), 'inline 档未把 [图N] 写回题干')
  c.ok(s.includes("figureMode = 'whole'"), '裁图异常未降 whole')
  c.ok(s.includes('figure_mode: figureMode') && s.includes('question_inline_figures: inlineFigures'), '识别结果未带定档与内嵌图')
  c.ok(s.includes('question_image_keys: [cropKey]'), '整题裁块必须保留作 whole 兜底')
})

m.test('数据流：识别结果 → 前端 → 批量入库，定档与内嵌图不丢字段', async (c) => {
  const t = read('src/ocr/ocr.types.ts')
  c.ok(t.includes("figure_mode?: 'inline' | 'whole' | 'none'"), 'RecognizedItem 缺 figure_mode')
  c.ok(t.includes('question_inline_figures?: Array<'), 'RecognizedItem 缺 question_inline_figures')
  const api = read('../src/services/api.ts')
  c.ok(api.includes("figure_mode?: 'inline' | 'whole' | 'none'"), '前端 RecognizeResult 缺 figure_mode')
  c.ok(api.includes('figure_mode: raw.figure_mode'), 'normalizeItem 丢了 figure_mode')
  c.ok(api.includes('question_inline_figures: raw.question_inline_figures'), 'normalizeItem 丢了内嵌图')
  const rec = codeJs(read('../src/pages/recognize/index.tsx'))
  c.ok(rec.includes('figure_mode: d.figure_mode'), '保存题目未传 figure_mode')
  c.ok(rec.includes('question_inline_figures: d.question_inline_figures'), '保存题目未传内嵌图')
  c.ok(rec.includes('figure_mode: rc.item.figure_mode'), '改框重识未同步换档（题干换了图没换）')
  const svc = codeJs(read('src/timeline/timeline.service.ts'))
  c.ok(svc.includes('figure_mode: c.figure_mode'), '批量入库未落 figure_mode')
  c.ok(svc.includes('question_inline_figures: Array.isArray(c.question_inline_figures)'), '批量入库未落内嵌图')
})

m.test('P2 原始识别快照贯通：识别 → 前端 → 入库，且不被编辑覆盖', async (c) => {
  const recog = read('src/ocr/ocr.types.ts')
  c.ok(recog.includes('raw_ocr_text?: string'), 'RecognizedItem 缺 raw_ocr_text')
  const svc = codeJs(read('src/image/image.service.ts'))
  c.ok(svc.includes('raw_ocr_text: regionText'), '识别产物未带原始 OCR 快照（必须是未插 [图N] 的 regionText）')
  const t = read('src/timeline/timeline.types.ts')
  c.ok(t.includes('raw_ocr_text?: string'), 'QuestionContent 缺 raw_ocr_text')
  const tl = codeJs(read('src/timeline/timeline.service.ts'))
  c.ok(tl.includes('typeof c.raw_ocr_text === \'string\''), '入库未写 raw_ocr_text')
  c.ok(!tl.includes('raw_ocr_text: c.raw_ocr_text ?? null'), '快照不得用 null 覆盖（update 浅合并必须保留）')
  const api = read('../src/services/api.ts')
  c.ok(api.includes('raw_ocr_text: raw.raw_ocr_text'), 'normalizeItem 丢了 raw_ocr_text')
  const page = codeJs(read('../src/pages/recognize/index.tsx'))
  c.ok(page.includes('raw_ocr_text: d.raw_ocr_text'), '识别页保存未传 raw_ocr_text')
})

m.test('P2 人工兜底：重框复用高分直裁、整题原图可切、手删标记清孤儿', async (c) => {
  const d = codeJs(read('../src/pages/detail/index.tsx'))
  for (const token of [
    'reframeSlot', 'handleFigureUploaded', 'handleReframeInlineFigure',
    'highResCrop', 'onConfirmUploaded', '确认重框',
    'figureMode', '出卷用整题原图', '出卷用文字＋内嵌图',
    // D-160 起 handleSave 不再用 usedSlots 过滤切图（否则一保存就丢无锚点图），
    // 该变量已从代码移除、只在注释里留事故说明；本断言随之去掉 usedSlots。
    // 写链正确性改由 M118 A1/A4 锁死（figsToSave = inlineFigures、禁旧过滤变量）。
    '恢复识别原文',
  ]) {
    c.ok(d.includes(token), `详情页缺人工兜底要素 ${token}`)
  }
  c.ok(d.includes('question_inline_figures: figsToSave.map'), '手删 [图N] 后未同步清理图记录（会留孤儿）')
  c.ok(d.includes('...(figureMode ? { figure_mode: figureMode } : {})'), '定档切换未随保存落库')
  c.ok(d.includes('f.slot === slot ? { ...f, file_key: up.key, _url: up.url } : f'), '重框未原位替换图 key')
  const api = read('../src/services/api.ts')
  c.ok(api.includes("figure_mode?: 'inline' | 'whole' | 'none' | 'page'"), 'updateQuestion 不接受 figure_mode')
  c.ok(api.includes('...(payload.figure_mode !== undefined ? { figure_mode: payload.figure_mode } : {})'), 'figure_mode 未透传到 content')
})

m.test('P3 公式可读化真执行：源码不出卷、纯文字不被动、行间公式可拆行', async (c) => {
  const s = read('src/pdf/latex.ts')
  c.ok(!/^\s*import\s/m.test(s), 'LaTeX 模块应保持零依赖单编（前端/后端共用同一真相源）')
  const out = compileLatex()
  c.ok(fs.existsSync(out), 'tsc 未产出 latex.js')
  const L = await import(`file://${out.replace(/\\/g, '/')}?t=${Date.now()}`)
  c.ok(L.latexToReadable(String.raw`$\frac{1}{2}$`) === '1/2', '行内分数未转可读形式（Word 会打印源码）')
  c.ok(L.latexToReadable(String.raw`已知 $x^2+1=0$`) === '已知 x²+1=0', '上下标未转 unicode')
  c.ok(L.latexToReadable(String.raw`$\sqrt{3}$ 与 $\alpha$`) === '√3 与 α', '根号/希腊字母未转可读形式')
  c.ok(L.latexToReadable('纯文字不被动') === '纯文字不被动', '纯文字被误改')
  c.ok(L.latexToReadable(String.raw`$$\frac{a}{b}$$`).includes('\n'), '行间公式未展开成独立行，DOCX 必须拆段')
})

m.test('P3 两条出卷链同源：DOCX 与 PDF 都在切行/折行前调用 latexToReadable', async (c) => {
  const d = codeJs(read('src/document/document.service.ts'))
  const p = codeJs(read('src/pdf/pdf.service.ts'))
  c.ok(d.includes("import { latexToReadable } from '../pdf/latex'"), 'DOCX 未导入可读化模块')
  c.ok(p.includes("import { latexToReadable } from './latex'"), 'PDF 未导入可读化模块')
  const callAt = d.indexOf('const readable = latexToReadable(text')
  const splitAt = d.indexOf("readable.split('\\n')")
  c.ok(callAt > 0 && splitAt > callAt, 'DOCX 必须整体转换后再切行（先切行会截断跨行公式）')
  c.ok(d.includes('const lines = readable ? readable.split'), 'DOCX 空文本未保留段落')
  const pCall = p.indexOf('const readable = (s: string) => latexToReadable(s)')
  const pSplit = p.indexOf(".split('\\n')", pCall)
  c.ok(pCall > 0 && p.includes('readable(l)') && pSplit > pCall, 'PDF 可读化调用顺序异常')
})

m.test('P3 公式不栅格化：公式块只走文字链，纯公式块不再被空 raw_text 跳过', async (c) => {
  const FGL = globalThis.__FGL
  const mixed = FGL.planFigureInline({
    rawText: '第一行题干\n公式 x^2\n第三行题干',
    textRegions: [
      { text: '第一行题干', box: [0, 0, 100, 20] },
      { text: '公式 x^2', box: [0, 30, 100, 50] },
      { text: '第三行题干', box: [0, 60, 100, 80] },
    ],
    layoutBlocks: [
      { type: 'formula', box: [110, 30, 160, 50], text: 'x^2' },
      { type: 'figure', box: [110, 60, 160, 95], text: '' },
    ],
    cropW: 200, cropH: 120,
  })
  c.ok(mixed.figures.length === 1 && mixed.figures[0].kind === 'figure', '公式块被当图形裁（公式必须走 LaTeX 文字链）')
  c.ok(mixed.figures[0].box[1] === 60, '裁的必须是图形块而不是公式块')
  c.ok(mixed.questionText.includes('公式 x^2') && mixed.questionText.includes('[图1]'), '公式文本丢失或图插错行')

  const s = codeJs(read('src/image/image.service.ts'))
  c.ok(s.includes('import { planFigureInline, isFormulaBlockType }'), '识别链未导入公式块判别')
  c.ok(s.includes('let regionText = local?.raw_text?.trim()'), 'raw_text 仍是不可变常量，纯公式块无法兜底')
  c.ok(s.includes('isFormulaBlockType(b?.type)'), '未从本块 layout 取公式文本')
  c.ok(s.includes('regionText = formulaText'), '公式文本未回填 regionText')
  c.ok(s.includes("kind: 'figure'"), '内嵌图记录不得把公式标成 figure')
  c.ok(!/kind:\s*'formula'/.test(s), '公式被当图片写入内嵌图记录')
})

export default m
