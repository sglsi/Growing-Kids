// 模块 259：核心纯函数真跑单编（GK-QA-24 §3.5.3 / M259）
//
// 与静态源码断言不同：本模块用 tsc 单编零 import 纯函数后**真实执行**，做参数化真值表扫描，
// 专门防「已修过的纯逻辑回潮」（D-269/D-270/D-272/D-274/D-278/D-283）。
// 覆盖：resolveFigureMode、recognize-image-keys、folder-tree、question-block-layout、latexToReadable 两端一致。
// 零外部依赖、不连库、不连后端，CI 与 E1 均可直接跑。

import { createRequire } from 'node:module'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Module } from '../lib/harness.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../../../..')
const req = createRequire(path.join(ROOT, 'server/package.json'))
const fs = req('node:fs')

function compilePure(rel, outName) {
  const out = path.join(ROOT, '.tmp', 'verify-pure', 'm259', outName)
  fs.mkdirSync(out, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      rel, '--outDir', out, '--module', 'commonjs', '--target', 'es2019',
      '--skipLibCheck', '--moduleResolution', 'node',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
  const js = path.join(out, rel.replace(/^.*\//, '').replace(/\.ts$/, '.js'))
  return req(js)
}

const m = new Module('M259', '核心纯函数真跑单编')

m.test('resolveFigureMode：8 组档位真值表（D-269 空题干兜底 / D-270 有字有切图一律 inline）', (c) => {
  const { resolveFigureMode } = compilePure('server/src/shared/question-figure-mode.ts', 'figure')
  // 有文字 + 有内嵌切图 ⇒ 一律 inline（覆盖 stored whole/none/page，D-270）
  for (const fm of ['whole', 'none', 'page', 'inline', undefined, 'bogus']) {
    const d = resolveFigureMode({ question: '已知 x 求 y', figure_mode: fm, question_inline_figures: [{ slot: 1 }], question_images: ['k'] })
    c.eq(d.mode, 'inline', `有字+有切图 figure_mode=${fm} 应 inline`)
    c.ok(d.withStem && !d.withWhole, `inline 应只出题干文字，fm=${fm}`)
  }
  // 有文字 + 无切图 + 整题图 ⇒ whole（不强行 inline）
  const w = resolveFigureMode({ question: '纯整图题', figure_mode: 'whole', question_images: ['k'] })
  c.eq(w.mode, 'whole', '有字无切图+整题图仍 whole')
  // 显式 none + 空题干 + 有整题图 ⇒ 兜底 whole（D-269，防题消失）
  const r = resolveFigureMode({ question: '   ', figure_mode: 'none', question_images: ['k'] })
  c.eq(r.mode, 'whole', 'D-269 空题干+整题图兜底 whole')
  // 常规 none + 有题干 ⇒ 纯文字
  const n = resolveFigureMode({ question: '文字题', figure_mode: 'none' })
  c.eq(n.mode, 'none', '常规 none 只出文字')
  c.ok(n.withStem && !n.withWhole, 'none 应 withStem=true')
  // null/undefined 不抛异常
  for (const v of [null, undefined, {}]) {
    const d = resolveFigureMode(v)
    c.eq(d.mode, 'none', `空输入 ${JSON.stringify(v)} 应 none`)
  }
})

m.test('recognize-image-keys：D-278 来源图回填 / D-283 多页下标 / 去重与不可变性', (c) => {
  const { attachSourceImageKeys, collectDocxImages, dedupeImageKeys } = compilePure('src/lib/recognize-image-keys.ts', 'imgkeys')
  const items = Object.freeze([
    Object.freeze({ question: 'Q1', page_index: 0 }),
    Object.freeze({ question: 'Q2', question_image_keys: ['own'], page_index: 1 }),
    Object.freeze({ question: 'Q3', page_index: 2 }),
  ])
  const filled = attachSourceImageKeys(items, 'SRC')
  c.eq(filled[0].question_image_keys[0], 'SRC', '缺 key 的题补来源图')
  c.eq(filled[1].question_image_keys[0], 'own', '已有 key 不覆盖')
  c.eq(filled[2].question_image_keys[0], 'SRC', '第 3 题补来源图')
  c.eq(items[0].question_image_keys, undefined, '入参不得被修改')
  const multi = attachSourceImageKeys(items, ['p0', 'p1', 'p2'])
  c.eq(multi[0].question_image_keys[0], 'p0', '多页按 page_index 挂图')
  c.eq(multi[1].question_image_keys[0], 'own', '多页时已有 key 仍不覆盖')
  c.eq(multi[2].question_image_keys[0], 'p2', '第 3 页挂 p2')
  const docx = collectDocxImages([
    { question_image_keys: ['a', 'b'], answer_image_keys: ['c', 'a'] },
    { question_image_keys: ['b', 'd'], answer_image_keys: ['', null, 'e'] },
  ])
  c.eq(docx[0].join(','), 'a,b,c', '题在前答在后、去重保序')
  c.eq(docx[1].join(','), 'd,e', '跨题同一 key 只嵌首次出现')
  c.eq(dedupeImageKeys(['x', '', 'y', 'x', null, undefined, ' z ']).join(','), 'x,y,z', '去重去空保序')
})

m.test('folder-tree：多级路径 / 子树排除 / 成环脏数据不死循环', (c) => {
  const { folderPathOf, subtreeIds, childFolders, folderTreeRows } = compilePure('src/lib/folder-tree.ts', 'tree')
  const fs = [
    { id: 'r', name: '根', parent_id: null },
    { id: 'a', name: 'A', parent_id: 'r' },
    { id: 'b', name: 'B', parent_id: 'a' },
    { id: 'c', name: 'C', parent_id: 'r' },
    { id: 'orphan', name: '孤立', parent_id: 'missing' },
  ]
  c.eq(folderPathOf(fs, 'b').map((x) => x.id).join('>'), 'r>a>b', '面包屑路径')
  c.eq(folderPathOf(fs, null).length, 0, 'null 返回空路径')
  const sub = subtreeIds(fs, 'a')
  c.ok(sub.has('a') && sub.has('b') && !sub.has('c') && !sub.has('r'), 'subtreeIds 含自身及后代、不含兄弟与父')
  c.eq(childFolders(fs, 'r').map((x) => x.id).join(','), 'a,c', '直属子文件夹')
  const rows = folderTreeRows(fs, 'a')
  c.ok(!rows.some((x) => x.folder.id === 'a' || x.folder.id === 'b'), '排除子树后不含 A/B')
  c.ok(rows.some((x) => x.folder.id === 'orphan' && x.depth === 0), '孤立文件夹挂根级不丢')
  // 成环脏数据（a↔b 互指）必须在有限步内停，不死循环
  const cyclic = [
    { id: 'a', name: 'A', parent_id: 'b' },
    { id: 'b', name: 'B', parent_id: 'a' },
  ]
  c.ok(folderPathOf(cyclic, 'a').length <= 32, '成环路径必须有限长')
  c.ok(subtreeIds(cyclic, 'a').has('b'), '成环子树收敛')
})

m.test('question-block-layout：答案图不并排、题干图不放大、行高边界回退', (c) => {
  const { canJoinFigureRow, planImageRow, MIN_IMAGE_ROW_HEIGHT_PT, MIN_IMAGE_ROW_HEIGHT_RATIO } =
    compilePure('server/src/pdf/question-block-layout.ts', 'layout')
  c.eq(MIN_IMAGE_ROW_HEIGHT_PT, 72, '最小行高 72pt 锚点')
  c.eq(MIN_IMAGE_ROW_HEIGHT_RATIO, 0.5, '最小行高比 0.5 锚点')
  c.ok(!canJoinFigureRow(null, { groupKey: 'q1', role: 'answer', figure: true }), '答案图一律不并排')
  c.ok(!canJoinFigureRow('q1', { groupKey: 'q1', role: 'question', figure: false }), '整题裁图不并排')
  c.ok(!canJoinFigureRow('q1', { groupKey: 'q2', role: 'question', figure: true }), '跨题不并排')
  c.ok(canJoinFigureRow(null, { groupKey: 'q1', role: 'question', figure: true }), '同题首图可开新组')
  const imgs = [
    { key: 'a', width: 200, height: 200 },
    { key: 'b', width: 200, height: 200 },
  ]
  const plan = planImageRow(imgs, 500, 500, 10, 72)
  c.ok(!!plan, '两张 200×200 在 500 宽内应可并排')
  c.ok(plan.cells.every((x) => x.height <= 200 && x.width <= 200), '并排不得放大单图')
  c.eq(plan.cells.length, 2, '并排 2 格')
  c.ok(planImageRow([imgs[0]], 500, 500) === null, '单图不成行')
  // 极低行高（<72pt）回退竖排
  c.ok(planImageRow(imgs, 500, 500, 10, 201) === null, '计算行高 200 < minRowHeight 201 应回退')
  // 0 宽/0 高异常输入不得 500 / 死循环
  c.ok(planImageRow([{ key: 'z', width: 0, height: 100 }, imgs[1]], 500, 500) === null, '0 宽输入应安全返回 null')
})

m.test('latexToReadable：前后端同名函数输出一致、不抛异常、无 U+FFFD', (c) => {
  const srv = compilePure('server/src/pdf/latex.ts', 'srv-latex')
  const web = compilePure('src/utils/latex.ts', 'web-latex')
  const samples = [
    '', '纯文字', 'a \\le b', 'x \\ge 3', '\\frac{a}{b}', '\\sqrt{13}',
    '\\alpha+\\beta=\\gamma', '$$\\frac{-3\\pm\\sqrt{5}}{2}$$', '未闭合 $x+1',
    '中文标点，。！？ $a^2+b^2=c^2$', 'a'.repeat(10000),
  ]
  for (const s of samples) {
    let a, b
    try {
      a = srv.latexToReadable(s)
      b = web.latexToReadable(s)
    } catch (e) {
      c.ok(false, `latexToReadable 抛异常：${e.message}（输入 ${s.slice(0, 40)}）`)
      continue
    }
    c.eq(a, b, `前后端 latexToReadable 不一致：${s.slice(0, 40)}`)
    c.ok(!a.includes('\uFFFD'), `输出含 U+FFFD 替换符：${s.slice(0, 40)}`)
  }
})

export default m
