// 模块 117：图形切图的「槽位顺序 / 图注并入 / 漏检保图」
//
// 对应事故（思傅 2026-11-26 实拍反馈）：
//   「11.17 上传的数学题里三幅图，程序裁了两幅，图1、图2 存储位置颠倒了，
//     图下面的标注没有一起裁进去，第 3 幅未正确裁剪；还有好几题图片根本没裁出来。」
//
// 已用生产真实数据定位到三个独立成因，本模块逐条锁死：
//   A 并排图按 y 顶边排序 ⇒ 三幅整体倒序（实测 y0 = 529 / 519 / 506）
//   B 图注（label=figure_title）在图框下方、不在 bbox 内 ⇒ 裁出来没有「图1/图2」
//   C 图块漏检却被判 none ⇒ 出卷只出文字、整题图也不出 ⇒ 图凭空消失
//
// 方法：真实样本（生产原图 8a7d3032… 的 PP-StructureV3 原始 blocks/regions）
//       经 tsc 单编后 Node 真实执行；接线部分用剥注释源码断言。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M117', '图形切图：槽位顺序、图注并入与漏检保图')
const ROOT = path.resolve(process.cwd(), '..')
const SERVER = process.cwd()
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const TMP = path.join(ROOT, '.tmp', 'verify-figure-order')

function codeOnly(src) {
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
      'server/src/shared/figure-inline-layout.ts',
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
 * 真实样本：生产题目 b8534482（数学 10-21 第4题 / 题干「23【问题提出】」）的原图
 * 经 PP-StructureV3 跑出的版面，原图 1200×780。
 *
 * 三幅图并排在底部，顶边 y0 依次 529 / 519 / 506 —— **视觉同一行，但 y 差 23px**。
 * 图注「图1/图2/图3」是独立的 figure_title 块，在图框下方 20px 左右。
 */
const REAL = {
  cropW: 1200,
  cropH: 780,
  blocks: [
    { type: 'paragraph_title', box: [97, 27, 253, 50], text: '23【问题提出】' },
    { type: 'text', box: [138, 51, 1140, 90], text: '（1）如图1，在菱形ABCD中，AB=4，∠B=60°' },
    { type: 'text', box: [127, 89, 193, 127], text: '长为' },
    { type: 'paragraph_title', box: [115, 129, 238, 157], text: '【问题探究】' },
    { type: 'text', box: [116, 155, 1143, 196], text: '（2）如图2，在四边形ABCD中，AB=BC=4' },
    { type: 'text', box: [128, 199, 354, 226], text: 'ΔCEF周长的最小值为' },
    { type: 'paragraph_title', box: [116, 234, 239, 262], text: '【问题解决】' },
    { type: 'text', box: [117, 266, 1119, 305], text: '（3）如图3，规划部门准备绿化一块四边形空地ABCD' },
    { type: 'text', box: [126, 314, 1148, 357], text: 'AF将这块四边形空地ABCD分开' },
    { type: 'text', box: [128, 352, 1149, 393], text: '决定取AC的中点M，沿着ME，EC，CF' },
    { type: 'text', box: [126, 391, 1149, 433], text: 'km，BC=(3√2+√6)km，∠EAF=60°' },
    { type: 'text', box: [127, 427, 1100, 468], text: '门确定ME+EC+CF+MF是否有最小值' },
    { type: 'image', box: [188, 529, 444, 726], text: 'E' },
    { type: 'figure_title', box: [262, 748, 305, 773], text: '图1' },
    { type: 'image', box: [497, 519, 762, 732], text: 'E' },
    { type: 'figure_title', box: [612, 749, 653, 774], text: '图2' },
    { type: 'image', box: [822, 506, 1127, 717], text: 'E' },
    { type: 'figure_title', box: [980, 728, 1021, 753], text: '图3' },
  ],
  /** 文字行（与题干逐行对应；图形内标注不参与题干） */
  lines: [
    '23【问题提出】',
    '（1）如图1，在菱形ABCD中，AB=4，∠B=60°',
    '长为',
    '【问题探究】',
    '（2）如图2，在四边形ABCD中，AB=BC=4',
    'ΔCEF周长的最小值为',
    '【问题解决】',
    '（3）如图3，规划部门准备绿化一块四边形空地ABCD',
    'AF将这块四边形空地ABCD分开',
    '决定取AC的中点M，沿着ME，EC，CF',
    'km，BC=(3√2+√6)km，∠EAF=60°',
    '门确定ME+EC+CF+MF是否有最小值',
  ],
  /** 与 lines 一一对应的文字区域（末行下方即三幅图） */
  regions: [
    [97, 27, 253, 50],
    [138, 51, 1140, 90],
    [127, 89, 193, 127],
    [115, 129, 238, 157],
    [116, 155, 1143, 196],
    [128, 199, 354, 226],
    [116, 234, 239, 262],
    [117, 266, 1119, 305],
    [126, 314, 1148, 357],
    [128, 352, 1149, 393],
    [126, 391, 1149, 433],
    [127, 427, 1100, 468],
  ],
}

function realInput(over = {}) {
  return {
    rawText: REAL.lines.join('\n'),
    textRegions: REAL.regions.map((box, i) => ({ text: REAL.lines[i], box })),
    layoutBlocks: REAL.blocks,
    cropW: REAL.cropW,
    cropH: REAL.cropH,
    ...over,
  }
}

m.test('C1 并排三幅图按「从左到右」定槽位（不能按 y 顶边）', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline(realInput())
  c.eq(plan.figureMode, 'inline', '真实样本应能元素级切图')
  c.eq(plan.figures.length, 3, '应切出 3 幅图')
  // 事故现场：按 y0 排序会得到 822(图3) → 497(图2) → 188(图1)，整体倒序
  c.eq(plan.figures[0].box[0], 188, `slot1 应是左边那幅（图1），实际 x0=${plan.figures[0].box[0]}`)
  c.eq(plan.figures[1].box[0], 497, `slot2 应是中间那幅（图2），实际 x0=${plan.figures[1].box[0]}`)
  c.eq(plan.figures[2].box[0], 822, `slot3 应是右边那幅（图3），实际 x0=${plan.figures[2].box[0]}`)
  c.ok(plan.figures.every((f, i) => f.slot === i + 1), 'slot 必须从 1 连续')
})

m.test('C2 图注「图1/图2/图3」必须并进裁图框', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline(realInput())
  // 三幅图的 image 底边都在 717~732，图注底边 753~774 —— 裁到 732 就把标注切掉了
  const bottoms = plan.figures.map((f) => f.box[3])
  c.eq(bottoms[0], 773, `slot1 底边应到图注「图1」底部 773，实际 ${bottoms[0]}`)
  c.eq(bottoms[1], 774, `slot2 底边应到图注「图2」底部 774，实际 ${bottoms[1]}`)
  c.eq(bottoms[2], 753, `slot3 底边应到图注「图3」底部 753，实际 ${bottoms[2]}`)
  // 左右不能因为并图注而横向扩张（会框进邻图）
  c.eq(plan.figures[0].box[0], 188, '并入图注不得改变左边界')
  c.eq(plan.figures[0].box[2], 444, '并入图注不得改变右边界')
})

m.test('C3 只认出图注、没认出图块 ⇒ 按图注位置整条横切（不判 none，也不硬分三张）', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline(
    realInput({
      layoutBlocks: REAL.blocks.filter((b) => b.type !== 'image'),
    }),
  )
  // 2026-11-27 行为变更：图注在页面最底部、上方有题干 ⇒ 可以把「图区」整条切出来。
  // 但**不能**按图注中心硬分成三张：图注中心 283/632/1000 而图中心 316/630/974，
  // 图1 会被切在 457，而 D 点在 480 —— 平行四边形缺一个角（真实事故已验证）。
  c.eq(plan.figureMode, 'inline', '有图注、位置可反推就切出来，绝不能判 none')
  c.eq(plan.figures.length, 1, `无 image 块时应整条横切成 1 张，实际 ${plan.figures.length}`)
  const box = plan.figures[0] ? plan.figures[0].box : null
  c.ok(!!box && box[0] < 200 && box[2] > 1100, `整条框应横跨三幅图，实际 ${box ? box.join(',') : '(无)'}`)
})

m.test('C3b 图注下方还有正文 ⇒ 不是图注，仍降整题图', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline({
    rawText: '题\n图1\n还有文字在下面',
    textRegions: [
      { text: '题', box: [10, 10, 900, 40] },
      { text: '图1', box: [300, 150, 345, 180] },
      { text: '还有文字在下面', box: [10, 400, 900, 440] },
    ],
    layoutBlocks: [],
    cropW: 1000,
    cropH: 500,
  })
  c.eq(plan.figureMode, 'whole', '图注下方还有正文 ⇒ 竖切会把正文切进图里')
  c.eq(plan.reason, 'whole-title-only', `reason 应为 whole-title-only，实际 ${plan.reason}`)
})

m.test('C4 图注比图块多但位置可推断 ⇒ 补出漏检那幅，而不是降级', async (c) => {
  const F = await load('figure-inline-layout.js')
  // 去掉中间那幅 image，剩两幅图 + 三个图注。
  // 2026-11-27 起行为变更：三幅并排等距时，用已检出两幅的尺寸 + 图注位置
  // 能把中间那幅补回来（实测补出 [493,518,773,722]，真实是 [497,519,762,732]），
  // 比「只裁两幅」和「整题图」都更贴近用户想要的结果。
  const blocks = REAL.blocks.filter((b) => !(b.type === 'image' && b.box[0] === 497))
  const plan = F.planFigureInline(realInput({ layoutBlocks: blocks }))
  c.eq(plan.figureMode, 'inline', '图2 漏检但三幅并排等距 ⇒ 应补出中间那幅')
  c.eq(plan.figures.length, 3, `应补到 3 幅，实际 ${plan.figures.length}`)
  const mid = plan.figures[1]
  c.ok(
    !!mid && Math.abs(mid.box[0] - 497) < 20 && Math.abs(mid.box[1] - 519) < 20,
    `补出的图2 应落在真实位置 (497,519) 附近，实际 ${mid ? mid.box.join(',') : '(无)'}`,
  )
})

m.test('C4b 图注位置无法推断 ⇒ 仍降整题图（宁整题图不裁错）', async (c) => {
  const F = await load('figure-inline-layout.js')
  // 图块在右侧、图注却在最左：按已检出图块宽度反推会越出左边界 ⇒ 必须降级，
  // 不能为了「凑够张数」硬造一个框（那会把题干/邻图裁进来）。
  const plan = F.planFigureInline({
    rawText: '题\n图1\n图2',
    textRegions: [
      { text: '题', box: [10, 10, 900, 40] },
      { text: '图1', box: [60, 300, 110, 330] },
      { text: '图2', box: [700, 300, 750, 330] },
    ],
    layoutBlocks: [{ type: 'image', box: [600, 100, 900, 290], text: '' }],
    cropW: 1000,
    cropH: 400,
  })
  c.eq(plan.figureMode, 'whole', '推断不出来必须整题图')
  c.eq(plan.reason, 'whole-missing-figure', `reason 应为 whole-missing-figure，实际 ${plan.reason}`)
})

m.test('C5 题干说「如图」却一个图形块都没有 ⇒ 按有图处理', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline({
    rawText: '14.如图，菱形ABCD，E、F分别为BC、CD上的点，则∠CFE的度数为____',
    textRegions: [{ text: '14.如图，菱形ABCD，E、F分别为BC、CD上的点，则∠CFE的度数为____', box: [10, 10, 900, 60] }],
    layoutBlocks: [{ type: 'text', box: [10, 10, 900, 60], text: '14.如图，菱形ABCD' }],
    cropW: 1000,
    cropH: 400,
  })
  c.eq(plan.figureMode, 'whole', '题干自己说「如图」，写 none 会让出卷连整题图都不出')
  c.eq(plan.reason, 'whole-figure-hint', `reason 应为 whole-figure-hint，实际 ${plan.reason}`)
})

m.test('C6 题干为空（纯图题）⇒ 降整题图，不能出空白题', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline({
    rawText: '   ',
    textRegions: [],
    layoutBlocks: [{ type: 'text', box: [0, 0, 10, 10], text: '' }],
    cropW: 600,
    cropH: 400,
  })
  c.eq(plan.figureMode, 'whole', '没有可用文字时只能靠整题图')
})

m.test('C7 纯文字题仍判 none（不误伤）', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline({
    rawText: '1.计算：3+5=____\n2.计算：7-2=____',
    textRegions: [
      { text: '1.计算：3+5=____', box: [10, 10, 400, 40] },
      { text: '2.计算：7-2=____', box: [10, 50, 400, 80] },
    ],
    layoutBlocks: [{ type: 'text', box: [10, 10, 400, 80], text: '1.计算' }],
    cropW: 600,
    cropH: 400,
  })
  c.eq(plan.figureMode, 'none', '既无图形块、无图注、也无「如图」⇒ 纯文字')
})

m.test('C8 上下两排各一幅图：不能被行分组错误合并成一行', async (c) => {
  const F = await load('figure-inline-layout.js')
  const plan = F.planFigureInline({
    rawText: '（1）如图\n（2）如右图\n（3）如图3',
    textRegions: [
      { text: '（1）如图', box: [10, 10, 400, 40] },
      { text: '（2）如右图', box: [10, 240, 400, 270] },
      { text: '（3）如图3', box: [10, 470, 400, 500] },
    ],
    layoutBlocks: [
      { type: 'image', box: [420, 50, 700, 230], text: '' },
      { type: 'image', box: [420, 280, 700, 460], text: '' },
      { type: 'image', box: [420, 510, 700, 690], text: '' },
    ],
    cropW: 760,
    cropH: 760,
  })
  c.eq(plan.figureMode, 'inline')
  const ys = plan.figures.map((f) => f.box[1])
  c.ok(ys[0] < ys[1] && ys[1] < ys[2], `上下排列应按上→下，实际 ${ys.join(',')}`)
})

m.test('C9 接线：重裁脚本支持 --force / --ids，且裁完必须回读落盘', async (c) => {
  const s = read('scripts/backfill-inline-figures.mjs')
  const code = codeOnly(s)
  c.ok(code.includes("argv.includes('--force')"), '缺 --force（算法修好后存量题需要重裁，否则幂等分支永远跳过）')
  c.ok(code.includes("get('ids')"), '缺 --ids（按体检清单点名重裁）')
  c.ok(code.includes("if (!args.userId && !args.ids.length)"), '--ids 模式下仍需隔离收口校验')
  c.ok(code.includes("eq('user_id', row.user_id)"), '按每行自己的 user_id 收口（隔离红线）')
  c.ok(code.includes('readLocalObject(ing.key)'), '裁完必须回读落盘（防「登记在、文件没了」的裂图）')
  c.ok(code.includes('落盘校验失败'), '缺落盘校验的失败分支')
})

m.test('C10 接线：识别链路裁图也要回读落盘，失败整题降 whole', async (c) => {
  const s = codeOnly(read('src/image/image.service.ts'))
  c.ok(s.includes('readLocalObject(figIng.key)'), '识别链路缺落盘回读')
  c.ok(s.includes('内嵌图落盘校验失败'), '缺失败文案')
  // 失败必须走 catch → figureMode='whole'，不能吞成半截 inline
  const seg = s.slice(s.indexOf('内嵌图落盘校验失败') - 1400, s.indexOf('内嵌图落盘校验失败') + 600)
  c.ok(/catch[\s\S]{0,400}figureMode = 'whole'/.test(seg), '裁图异常必须降整题图，不得静默少图')
})

m.test('C11 图内标注行（E / 图1 / 图2 / 图3）不参与「标记插在第几行」', async (c) => {
  const F = await load('figure-inline-layout.js')
  // 真实 OCR 的 text_regions 会把这些标注也当成文字行（实测 20 行 = 12 行题干 + 6 行标注）
  const extraLines = ['E', 'E', 'E', '图3', '图1', '图2']
  const extraBoxes = [
    [918, 680, 947, 707],
    [274, 699, 298, 724],
    [550, 706, 574, 728],
    [975, 722, 1028, 759],
    [259, 741, 312, 779],
    [608, 744, 661, 780],
  ]
  const lines = [...REAL.lines, ...extraLines]
  const plan = F.planFigureInline({
    rawText: lines.join('\n'),
    textRegions: lines.map((t, i) => ({ text: t, box: i < REAL.regions.length ? REAL.regions[i] : extraBoxes[i - REAL.regions.length] })),
    layoutBlocks: REAL.blocks,
    cropW: REAL.cropW,
    cropH: REAL.cropH,
  })
  c.eq(plan.figureMode, 'inline')
  const out = plan.questionText.split('\n')
  // 标记必须落在最后一行**题干**上，而不是「图2」这种图内标注行
  c.ok(out[11].includes('[图1]'), `标记应插在第 12 行题干末尾，实际=${out[11]}`)
  c.ok(!out[17].includes('[图'), `不得插到「图2」标注行，实际=${out[17]}`)
  c.eq((plan.questionText.match(/\[图\d\]/g) || []).length, 3, '三幅图三个标记')
})

export default m
