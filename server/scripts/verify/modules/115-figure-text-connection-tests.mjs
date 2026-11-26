// 模块 115：图文混排「公式不栅格化 + 文字与公式/图形衔接」可执行测试
//
// 对应测试方案：docs/test/图文混排D155-测试方案与记录-20261126.md
// 分组：A 公式不栅格化 / B 文字与公式衔接 / C [图N] 锚点 / D 四档互斥
//       E 数据流完整性 / F 端到端渲染（G 组门禁由外部脚本跑）
//
// 方法：零依赖 TS 用 tsc 单编后 Node 真实执行；DOCX 用编译产物实证；
//       接线用剥注释后的源码断言。所有预期值均先实测再写死，不靠猜。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M115', '图文混排：公式不栅格化与文字衔接测试')
const ROOT = path.resolve(process.cwd(), '..')          // server/ → 仓库根
const SERVER = process.cwd()
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const TMP = path.join(ROOT, '.tmp', 'verify-figure-text')

function codeJs(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n')
}

let compiled = false
function compileAll() {
  if (compiled) return
  fs.mkdirSync(TMP, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      'server/src/pdf/latex.ts',
      'server/src/shared/figure-inline-layout.ts',
      'server/src/shared/inline-figure-runs.ts',
      'server/src/shared/question-figure-mode.ts',
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
  compiled = true
}

async function load(rel) {
  compileAll()
  const p = path.join(TMP, rel).replace(/\\/g, '/')
  return import(`file://${p}?t=${Date.now()}`)
}

/**
 * 从 docx Paragraph 里取纯文本。
 * Paragraph.root 是 w:p 的子节点数组；文本在 w:r → w:t → root[] 的字符串项。
 * （不要写 p.root.children — docx v9 里 root 本身就是数组，children 是 undefined。）
 */
function paraTexts(paras) {
  return paras.map((p) => {
    const parts = []
    for (const run of p.root || []) {
      if (run.rootKey !== 'w:r') continue
      for (const n of run.root || []) {
        if (n.rootKey !== 'w:t' || !Array.isArray(n.root)) continue
        const t = n.root.find((x) => typeof x === 'string')
        if (t) parts.push(t)
      }
    }
    return parts.join('')
  })
}

async function docxService(c) {
  const dist = path.join(ROOT, 'server', 'dist', 'document', 'document.service.js')
  c.ok(fs.existsSync(dist), '缺少 server/dist/document/document.service.js，请先 npm --prefix server run build')
  const ns = await import(`file://${dist.replace(/\\/g, '/')}?t=${Date.now()}`)
  const Ctor = ns.DocumentService || ns.default?.DocumentService
  c.ok(typeof Ctor === 'function', '编译产物未导出 DocumentService')
  return new Ctor({})
}

// ---------------- A 组：公式不栅格化 ----------------

m.test('A1 公式块类型判别：formula 类全认、图形类全否', async (c) => {
  const F = await load('shared/figure-inline-layout.js')
  for (const t of ['formula', 'inline_formula', 'equation', 'FORMULA', 'InLine_Formula']) {
    c.ok(F.isFormulaBlockType(t) === true, `${t} 应判为公式块`)
  }
  for (const t of ['image', 'chart', 'figure', 'FIGURE']) {
    c.ok(F.isFormulaBlockType(t) === false, `${t} 不应判为公式块`)
  }
})

m.test('A2 图形块类型判别：只认 image/chart/figure', async (c) => {
  const F = await load('shared/figure-inline-layout.js')
  for (const t of ['image', 'chart', 'figure', 'FIGURE']) {
    c.ok(F.isFigureBlockType(t) === true, `${t} 应判为图形块`)
  }
  for (const t of ['formula', 'inline_formula', 'equation']) {
    c.ok(F.isFigureBlockType(t) === false, `${t} 不得进入裁图列表`)
  }
})

m.test('A3 只有公式块时：不裁图、题干逐字不变', async (c) => {
  const F = await load('shared/figure-inline-layout.js')
  const raw = '第一行题干\n第二行题干'
  const plan = F.planFigureInline({
    rawText: raw,
    textRegions: [
      { text: '第一行题干', box: [0, 0, 100, 20] },
      { text: '第二行题干', box: [0, 30, 100, 50] },
    ],
    layoutBlocks: [
      { type: 'formula', box: [110, 0, 170, 20], text: 'x^2' },
      { type: 'equation', box: [110, 30, 170, 50], text: 'y=1' },
    ],
    cropW: 200,
    cropH: 80,
  })
  c.eq(plan.figureMode, 'none', '纯公式块应为 none 档')
  c.eq(plan.reason, 'none')
  c.eq(plan.figures.length, 0, '公式块不得产出任何裁图')
  c.eq(plan.questionText, raw, '题干不得被改写')
})

m.test('A4 公式与图形共存：只裁真图形，公式文字行不被占用', async (c) => {
  const F = await load('shared/figure-inline-layout.js')
  const raw = '第一行题干\n第二行题干'
  const plan = F.planFigureInline({
    rawText: raw,
    textRegions: [
      { text: '第一行题干', box: [0, 0, 100, 20] },
      { text: '第二行题干', box: [0, 30, 100, 50] },
    ],
    layoutBlocks: [
      { type: 'formula', box: [110, 0, 170, 20], text: 'x^2' },
      { type: 'figure', box: [110, 35, 180, 75], text: '' },
    ],
    cropW: 200,
    cropH: 80,
  })
  c.eq(plan.figureMode, 'inline')
  c.eq(plan.figures.length, 1, '只能裁出 1 张真图形')
  c.eq(plan.figures[0].kind, 'figure', '内嵌图 kind 恒为 figure，不得标公式')
  c.ok(plan.figures[0].box[1] >= 30, '裁图框不得落在公式块行')
  const lines = plan.questionText.split('\n')
  c.eq(lines[0], '第一行题干', '公式所在文字行不得被改写')
  c.ok(lines[1].endsWith('[图1]'), `[图1] 应在图形并排行尾，实际=${plan.questionText}`)
})

m.test('A5 裁图 IO 只在调用方，规划模块保持零 IO', async (c) => {
  const s = codeJs(read('src/shared/figure-inline-layout.ts'))
  c.ok(!/\bsharp\b/.test(s), '规划模块不应 import/调用 sharp')
  c.ok(!/\.extract\s*\(/.test(s), '规划模块不应直接裁图')
  const img = codeJs(read('src/image/image.service.ts'))
  c.ok(img.includes('f.box[0]') && img.includes('f.width'), 'image.service 应按 plan.figures 的框裁图')
  c.ok(!/kind:\s*'formula'/.test(img), '不得把公式写成内嵌图记录')
})

// ---------------- B 组：文字与公式衔接 ----------------

m.test('B1 行内公式 $...$ 转可读符号', async (c) => {
  const L = await load('pdf/latex.js')
  c.eq(L.latexToReadable(String.raw`$\frac{1}{2}$`), '1/2')
})

m.test('B2 行间公式先可读化再产生换行', async (c) => {
  const L = await load('pdf/latex.js')
  c.eq(L.latexToReadable(String.raw`$$\sqrt{3}$$`), '\n√3\n')
})

m.test('B3 纯文字逐字不动', async (c) => {
  const L = await load('pdf/latex.js')
  c.eq(L.latexToReadable('纯文字不被动'), '纯文字不被动')
})

m.test('B4 [图N] 与行内公式混排：标记保留、源码消失', async (c) => {
  const L = await load('pdf/latex.js')
  const out = L.latexToReadable(String.raw`已知 [图1] 中 $\frac{1}{2}$`)
  c.ok(out.includes('[图1]'), `[图1] 被可读化吞掉，实际=${out}`)
  c.ok(!out.includes('\\frac'), `仍含 LaTeX 源码，实际=${out}`)
  c.ok(out.includes('1/2'), `公式未转可读，实际=${out}`)
})

m.test('B5 [图N] 与裸 LaTeX 混排：标记保留、上下标可读', async (c) => {
  const L = await load('pdf/latex.js')
  const out = L.latexToReadable(String.raw`已知 [图1] 中 \frac{1}{2} 与 x^2`)
  c.ok(out.includes('[图1]'), `[图1] 被可读化吞掉，实际=${out}`)
  c.ok(out.includes('1/2') && out.includes('x²'), `可读化结果异常，实际=${out}`)
})

m.test('B5b 普通编号下划线不误转（防修复回归）', async (c) => {
  const L = await load('pdf/latex.js')
  const out = L.latexToReadable('第1_2题 与 编号3_4')
  c.eq(out, '第1_2题 与 编号3_4', '数字基元下划线是普通文本，不得转成下标')
})

m.test('B6 DOCX 端到端：段落文本无 LaTeX 源码', async (c) => {
  const svc = await docxService(c)
  const paras = svc.textParagraphs(String.raw`已知 $\frac{1}{2}$ 与 $x^2$，且 $$\sqrt{3}$$`)
  const texts = paraTexts(paras)
  c.ok(texts.length > 0, '未生成任何段落')
  const all = texts.join(' ')
  c.ok(!all.includes('\\frac') && !all.includes('\\sqrt'), `Word 段落仍含源码：${all}`)
  c.ok(all.includes('1/2') && all.includes('x²') && all.includes('√3'), `可读符号缺失：${all}`)
})

m.test('B7 PDF 接线：可读化在切行之前', async (c) => {
  const p = codeJs(read('src/pdf/pdf.service.ts'))
  const i = p.indexOf('const readable = (s: string) => latexToReadable(s)')
  const j = p.indexOf(".split('\\n')", i)
  c.ok(i > 0, 'PDF 未导入/调用 latexToReadable')
  c.ok(j > i, 'PDF 先切行再可读化，跨行公式会被拦腰截断')
})

// ---------------- C 组：[图N] 锚点衔接 ----------------

m.test('C1 多槽位交错切段，顺序与 slot 正确', async (c) => {
  const R = await load('shared/inline-figure-runs.js')
  const runs = R.splitQuestionRuns('已知[图1]与[图2]求x', (s) => `ref-${s}`)
  c.eq(runs.length, 5, '应为 文字/图/文字/图/文字 五段')
  c.eq(runs[0].kind, 'text')
  c.eq(runs[1].kind, 'figure'); c.eq(runs[1].slot, 1); c.eq(runs[1].ref, 'ref-1')
  c.eq(runs[2].kind, 'text'); c.eq(runs[2].text, '与')
  c.eq(runs[3].kind, 'figure'); c.eq(runs[3].slot, 2); c.eq(runs[3].ref, 'ref-2')
  c.eq(runs[4].kind, 'text'); c.eq(runs[4].text, '求x')
})

m.test('C2 缺图 fail-closed：标记留文字，不猜图', async (c) => {
  const R = await load('shared/inline-figure-runs.js')
  const runs = R.splitQuestionRuns('已知[图1]与[图2]求x', () => undefined)
  c.eq(runs.length, 1)
  c.eq(runs[0].kind, 'text')
  c.eq(runs[0].text, '已知[图1]与[图2]求x', '无图必须原样留标记')
})

m.test('C3 [图10] 不被 [图1] 前缀吞', async (c) => {
  const R = await load('shared/inline-figure-runs.js')
  const runs = R.splitQuestionRuns('看[图10]', (s) => `ref-${s}`)
  c.eq(runs.length, 2)
  c.eq(runs[1].kind, 'figure')
  c.eq(runs[1].slot, 10)
  c.eq(runs[1].ref, 'ref-10')
})

m.test('C4 hasInlineFigure 只认全等标记', async (c) => {
  const R = await load('shared/inline-figure-runs.js')
  c.eq(R.hasInlineFigure('看[图1]'), true)
  c.eq(R.hasInlineFigure('看[图1x]'), false)
  c.eq(R.hasInlineFigure('纯文字'), false)
})

m.test('C5 图形插在 y 并排的最后一行行尾', async (c) => {
  const F = await load('shared/figure-inline-layout.js')
  const base = {
    rawText: '首行\n并排行\n末行',
    textRegions: [
      { text: '首行', box: [0, 0, 100, 20] },
      { text: '并排行', box: [0, 25, 100, 45] },
      { text: '末行', box: [0, 50, 100, 70] },
    ],
    cropW: 200,
    cropH: 80,
  }
  // 只与「并排行」y 重叠 ⇒ 标记必须落在该行行尾
  const one = F.planFigureInline({ ...base, layoutBlocks: [{ type: 'figure', box: [110, 26, 180, 44], text: '' }] })
  c.eq(one.figureMode, 'inline')
  const lines = one.questionText.split('\n')
  c.eq(lines[1], '并排行[图1]', `应插在并排行尾，实际=${one.questionText}`)
  c.eq(lines[2], '末行', '不得插到末行')
  // 与「并排行」「末行」都重叠 ⇒ 按规则取最后一行，不是第一行
  const two = F.planFigureInline({ ...base, layoutBlocks: [{ type: 'figure', box: [110, 30, 180, 60], text: '' }] })
  const lines2 = two.questionText.split('\n')
  c.eq(lines2[2], '末行[图1]', `多行重叠应取最后一行，实际=${two.questionText}`)
})

m.test('C6 定位不可靠降整题图，不硬凑', async (c) => {
  const F = await load('shared/figure-inline-layout.js')
  const base = {
    rawText: '一行题干',
    textRegions: [{ text: '一行题干', box: [0, 0, 100, 20] }],
    cropW: 200,
    cropH: 80,
  }
  const overlap = F.planFigureInline({
    ...base,
    layoutBlocks: [{ type: 'figure', box: [0, 0, 200, 70], text: '' }],
  })
  c.eq(overlap.figureMode, 'whole', '压住整行的块必须降 whole')
  const mismatch = F.planFigureInline({
    ...base,
    textRegions: [],
    layoutBlocks: [{ type: 'figure', box: [110, 10, 180, 60], text: '' }],
  })
  c.eq(mismatch.figureMode, 'whole', '行数不匹配必须降 whole')
})

m.test('C6 几何图形内字母标注（完全落在图形框内）不得误判为重叠', async (c) => {
  // D-155 补跑实证：△ABC 几何图的顶点字母 E、图题「第16题图」被 OCR 当成文字区域，
  // 但它们完全落在 image 框内，是图形组成而非被压住的题干——必须判 inline 可切。
  // 同时保留一条真正压住题干的行（四边不全在图形内），验证豁免没有放水。
  const F = await load('shared/figure-inline-layout.js')
  const plan = F.planFigureInline({
    rawText: '题干首行\n图内标注\n顶点E\n题末行',
    textRegions: [
      { text: '题干首行', box: [50, 10, 600, 40] },     // 图形外，题干
      { text: '图内标注', box: [90, 150, 120, 170] },   // 完全在图形框内 = 标注
      { text: '顶点E', box: [236, 286, 264, 318] },     // 底边比图形框(316)溢出 2px = OCR 抖动，仍属标注
      { text: '题末行', box: [50, 340, 300, 370] },     // 图形外，题干
    ],
    layoutBlocks: [{ type: 'image', box: [84, 129, 402, 316], text: '' }],
    cropW: 990,
    cropH: 377,
  })
  c.eq(plan.figureMode, 'inline', '图形内标注不应误降 whole')
  c.eq(plan.figures.length, 1, '应切出 1 张图')
})

m.test('C6b 真实几何题：图题标注底边溢出 10px（图宽 1004）仍应切图', async (c) => {
  // D-155 补跑 b900f33d 实证：容差必须按图宽比例（1.2%），固定 6px 会漏切、
  // 固定 12px 又会在小图上误放行真重叠。此用例锁死相对容差 + 真实坐标。
  const F = await load('shared/figure-inline-layout.js')
  const regions = [
    { text: '题干行', box: [74, 318, 364, 339] },   // 图形上方题干，距图形顶 27px
    { text: 'P', box: [229, 500, 248, 524] },        // 图内标注
    { text: '國', box: [463, 496, 500, 558] },       // 溢出 7px
    { text: 'E', box: [835, 492, 855, 513] },        // 图内标注
    { text: '图5', box: [232, 503, 307, 561] },      // 溢出 10px
    { text: '图3', box: [707, 524, 742, 551] },      // 图内标注
  ]
  const plan = F.planFigureInline({
    rawText: regions.map((r) => r.text).join('\n'),
    textRegions: regions,
    layoutBlocks: [{ type: 'image', box: [162, 366, 948, 551], text: '' }],
    cropW: 1004,
    cropH: 585,
  })
  c.eq(plan.figureMode, 'inline', '真实几何题的图题标注溢出不应误降 whole')
  c.eq(plan.figures.length, 1)
})

m.test('C7 图形压住框外题干行仍必须降 whole（豁免不放水）', async (c) => {
  // 题干行四边不全在图形框内且被大面积覆盖 ⇒ 真重叠，仍降 whole。
  const F = await load('shared/figure-inline-layout.js')
  const plan = F.planFigureInline({
    rawText: '被压住的题干',
    textRegions: [{ text: '被压住的题干', box: [10, 5, 190, 40] }],
    layoutBlocks: [{ type: 'figure', box: [0, 0, 120, 60], text: '' }],
    cropW: 200,
    cropH: 80,
  })
  c.eq(plan.figureMode, 'whole', '真重叠仍须降 whole')
  c.eq(plan.reason, 'whole-overlap')
})

// ---------------- D 组：四档互斥 ----------------

m.test('D1 inline/none 只进题干文字', async (c) => {
  const FM = await load('shared/question-figure-mode.js')
  for (const mode of ['inline', 'none']) {
    const d = FM.resolveFigureMode({ figure_mode: mode, question: '题干', question_images: ['k'] })
    c.eq(d.withStem, true, `${mode} 应带题干`)
    c.eq(d.withWhole, false, `${mode} 不得再放整题图`)
    c.eq(d.explicit, true)
  }
})

m.test('D2 whole/page 只进整题图', async (c) => {
  const FM = await load('shared/question-figure-mode.js')
  for (const mode of ['whole', 'page']) {
    const d = FM.resolveFigureMode({ figure_mode: mode, question: '题干', question_images: ['k'] })
    c.eq(d.withStem, false, `${mode} 不得再放题干（整题图已含文字）`)
    c.eq(d.withWhole, true, `${mode} 应放整题图`)
  }
})

m.test('D3 老数据推断优先级：inline → whole → none', async (c) => {
  const FM = await load('shared/question-figure-mode.js')
  const inline = FM.resolveFigureMode({ question: '看[图1]', question_inline_figures: [{ slot: 1 }] })
  c.eq(inline.mode, 'inline'); c.eq(inline.explicit, false)
  const whole = FM.resolveFigureMode({ question: '题干', question_images: ['k'] })
  c.eq(whole.mode, 'whole')
  const none = FM.resolveFigureMode({ question: '纯文字' })
  c.eq(none.mode, 'none')
})

m.test('D4 非法档位回落推断', async (c) => {
  const FM = await load('shared/question-figure-mode.js')
  const d = FM.resolveFigureMode({ figure_mode: 'bogus', question: '纯文字' })
  c.eq(d.mode, 'none')
  c.eq(d.explicit, false)
})

// ---------------- E 组：数据流完整性 ----------------

m.test('E1 raw_ocr_text 只在首次写入，update 浅合并保留', async (c) => {
  const t = codeJs(read('src/timeline/timeline.service.ts'))
  const lines = t.split(/\r?\n/).filter((l) => l.includes('raw_ocr_text'))
  c.eq(lines.length, 1, `raw_ocr_text 只能出现在 create payload 那一行，实际 ${lines.length} 行`)
  c.ok(t.includes('...(typeof c.raw_ocr_text ==='), '未用条件展开保护首次写入')
  c.ok(t.includes('{ ...curContent, ...dto.content }'), 'update 必须浅合并，否则会抹掉快照')
})

m.test('E2 前端识别结果与切段类型均透传新字段', async (c) => {
  const a = codeJs(read('../src/services/api.ts'))
  for (const tok of ['figure_mode?:', 'question_inline_figures?:', 'raw_ocr_text?:']) {
    c.ok(a.includes(tok), `api.ts 缺少字段声明 ${tok}`)
  }
  c.ok(a.includes('raw_ocr_text: raw.raw_ocr_text'), 'normalizeItem 未透传 raw_ocr_text')
})

m.test('E3 updateQuestion 把 figure_mode 写入 patch.content', async (c) => {
  const a = codeJs(read('../src/services/api.ts'))
  c.ok(a.includes("payload.figure_mode !== undefined"), '未检测 figure_mode 变更')
  c.ok(a.includes("figure_mode: payload.figure_mode"), '未写入 patch.content.figure_mode')
})

// ---------------- F 组：端到端渲染 ----------------

m.test('F1 DOCX 题干含公式＋图标记：可读且缺图留文字', async (c) => {
  const svc = await docxService(c)
  const paras = await svc.questionParagraphs(String.raw`已知 $\frac{1}{2}$ [图1] 求 x^2`, [])
  const texts = paraTexts(paras)
  c.ok(texts.length > 0, '未生成段落')
  const all = texts.join(' ')
  c.ok(all.includes('1/2') && all.includes('x²'), `公式未可读化：${all}`)
  c.ok(all.includes('[图1]'), `无图时标记须原样留文字：${all}`)
  c.ok(!all.includes('\\frac'), `仍含 LaTeX 源码：${all}`)
})

m.test('F2 PDF 两条档位分支接线正确', async (c) => {
  const p = codeJs(read('src/pdf/pdf.service.ts'))
  c.ok(p.includes('const decision = resolveFigureMode(it.content)'), 'PDF 未调用统一定档')
  c.ok(p.includes('if (decision.withStem && stem)'), 'PDF 缺文字分支')
  c.ok(p.includes('if (decision.withWhole)'), 'PDF 缺整题图分支')
  c.ok(p.includes('splitQuestionRuns(stem, (slot) => keyBySlot.get(slot))'), 'PDF 未接原位插图切段')
})

export default m
