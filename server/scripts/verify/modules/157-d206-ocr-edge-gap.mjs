// 模块 157：D-206「贴边漏检四边化」（2026-12-03）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// D-205（M156）只修了**顶部**整行丢失，且判据是「首行框顶部距图顶 ≥ 0.8 行高」。
// 该判据隐含假设「漏掉的是完整一行」，对**被切了一半的首行**（topY 很小）直接放行不补
// ⇒ 顶行继续缺。D-206 改用墨迹**投影成行**判据，并把范围扩到四条边：
//   · top/bottom：整行被丢 ⇒ 补出**新行**；
//   · left/right：行还在但行首/行尾字符被切 ⇒ 只按「与已有行纵向对齐」拼回，不新增行。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 现场编译 ocr-edge-gap.ts（B/C/D 组跑真函数）
//   B decideEdgeGap：真缺口/半截行/留白/贴边/底边/碎墨迹 六种形态
//   C decideSideGap：行首/行尾被切 vs 边上是图形（必须整条丢弃）
//   D 合并层：条带外、窄于一行、纵向重叠、重复文本、无对齐行 全都不收
//   E 源码契约：三入口 + 题块通道传 buffer + panel 补检坐标系 + 四边开关
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// 锁的是判定与接线，**不是识别效果**。⛔ 不得据本模块宣称「贴边丢字已消除」：
// 真实效果必须用题库真实图在生产实测（见 P-082 报告）。左右两侧只补字符级文本，
// 补出来是否可用取决于窄条 rapid 的召回，实测数据一并写在报告里。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M157', 'D-206 贴边漏检四边化：投影判据 / 四边判定 / 侧向合并 / 接线')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-157')
const EDGE = 'server/src/ocr/ocr-edge-gap.ts'
const EDGE_RESCUE = 'server/src/ocr/ocr-edge-rescue.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const IMG_SVC = 'server/src/image/image.service.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-082-OCR贴边漏检四边化.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

const box = (x0, y0, x1, y1) => [x0, y0, x1, y1]
/** 造一条逐行/逐列投影：`runs` 是 [起, 止) 的墨迹段，其余为 0 */
const prof = (len, runs, ink = 0.05) => {
  const a = new Array(len).fill(0)
  for (const [s, e] of runs) for (let i = s; i < e && i < len; i++) a[i] = ink
  return a
}

let T = null

m.test('A 现场编译 ocr-edge-gap.ts（B/C/D 组真跑）', async (c) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, EDGE),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2020',
      '--skipLibCheck',
      '--lib', 'es2020',
    ],
    { stdio: 'pipe' },
  )
  const out = [path.join(TMP, 'ocr-edge-gap.js'), path.join(TMP, 'ocr', 'ocr-edge-gap.js')].find((p) => fs.existsSync(p))
  c.ok(!!out, 'ocr-edge-gap.js 编译产物应存在')
  T = await import('file://' + out)
  for (const fn of ['segmentProfile', 'decideEdgeGap', 'decideSideGap', 'edgeStripRange', 'mergeRescuedEdgeLines', 'mergeSideRescuedLines']) {
    c.ok(typeof T[fn] === 'function', `必须导出 ${fn}`)
  }
  c.eq(T.EDGE_MIN_INK, 0.004, '墨迹阈值 0.4%（改成 0 会让每页都补检）')
})

/* ==================== B 组：top/bottom 判定 ==================== */

m.test('B decideEdgeGap：真缺口/半截行/留白/贴边/底边/碎墨迹', (c) => {
  const H = 1270
  const W = 1164
  const lines = [box(60, 120, 1000, 150), box(60, 200, 1000, 230), box(60, 280, 1000, 310)]

  // B1 顶部真缺口（生产样本形态：首行被整行漏掉，条带 y 0~120 里有 40 行墨迹）
  {
    const d = T.decideEdgeGap({ side: 'top', boxes: lines, width: W, height: H, profile: prof(120, [[0, 40]]) })
    c.eq(d.rescue, true, '顶部真缺口应补检')
    c.eq(d.from, 0, 'top 条带必须从 0 起')
    c.eq(d.to, 120, 'top 条带应截至首行框顶部')
    c.eq(d.segments[0].start, 0, '段坐标应平移到图像坐标')
  }

  // B2 半截行：D-205 旧判据只要求 topY ≥ 0.8×30=24 才补，topY=18 会放行不补；
  //    新判据看投影，必须补 —— 这是本次升级的核心动因
  {
    const half = [box(60, 18, 1000, 48), box(60, 200, 1000, 230)]
    const d = T.decideEdgeGap({ side: 'top', boxes: half, width: W, height: H, profile: prof(18, [[0, 12]]) })
    c.eq(d.rescue, true, 'topY=18（0.6 行高）的半截首行必须补检，旧判据会漏')
    c.eq(d.to, 18, '条带截至 18')
  }

  // B3 留白：正常页最常见形态，绝不能每页都补
  {
    const d = T.decideEdgeGap({ side: 'top', boxes: lines, width: W, height: H, profile: new Array(120).fill(0.0005) })
    c.eq(d.rescue, false, '条带墨迹 0.05% 属留白，不补检')
  }

  // B4 贴边：首行框本身贴顶（y0=5），上方没有条带
  {
    const d = T.decideEdgeGap({ side: 'top', boxes: [box(60, 5, 1000, 35)], width: W, height: H, profile: prof(5, [[0, 5]]) })
    c.eq(d.rescue, false, '条带不足 0.5 行高不补检')
  }

  // B5 底部真缺口：末行框到图底仍有 100px，其中末尾 40 行有墨迹
  {
    const boxes = [box(60, 20, 1000, 50), box(60, 1170, 1000, 1200)]
    const d = T.decideEdgeGap({ side: 'bottom', boxes, width: W, height: 1300, profile: prof(100, [[60, 100]]) })
    c.eq(d.rescue, true, '底部缺口应补检')
    c.eq(d.from, 1200, 'bottom 条带应从末行框底部起（贴边截断后）')
    c.eq(d.to, 1300, 'bottom 条带必须到图底')
    c.eq(d.segments[0].start, 1260, '段坐标 = 条带起点 + 段偏移')
  }

  // B6 碎墨迹（每 7 行才 1 行有墨）：面积够但不成行，不补
  {
    const runs = []
    for (let i = 0; i < 120; i += 7) runs.push([i, i + 1])
    const d = T.decideEdgeGap({ side: 'top', boxes: lines, width: W, height: H, profile: prof(120, runs) })
    c.eq(d.rescue, false, '碎墨迹（最大段 1px）不成行，不补检')
  }

  // B7 退化输入不得算出 NaN/负值
  c.eq(T.decideEdgeGap({ side: 'top', boxes: [], width: W, height: H }).rescue, false, '无行框不补检')
  c.eq(T.decideEdgeGap({ side: 'top', boxes: lines, width: 0, height: 0 }).rescue, false, '尺寸无效不补检')
  {
    const d = T.decideEdgeGap({ side: 'top', boxes: lines, width: W, height: H, profile: new Array(50).fill(0.05) })
    c.eq(d.rescue, false, '投影长度与条带不一致时不补检（防坐标错配）')
  }
})

/* ==================== C 组：left/right 判定 ==================== */

m.test('C decideSideGap：行首/行尾被切 vs 边上是图形', (c) => {
  const H = 1270
  const W = 1164
  const boxes = [box(40, 63, 1100, 94), box(40, 200, 1100, 230), box(40, 600, 1100, 630)]

  // C1 左侧：条带 x 0~40 里有墨迹且与第 1、2 行纵向对齐 ⇒ 行首被切
  {
    const rowProfile = prof(H, [[63, 94], [200, 230]])
    const d = T.decideSideGap({ side: 'left', boxes, width: W, height: H, rowProfile, flatInk: 0.03 })
    c.eq(d.rescue, true, '与已有行对齐的左侧墨迹应判为行首被切')
    c.eq(d.rows.length, 2, '应识别出 2 行被切')
    c.eq(d.to, 40, 'left 条带截至首列框左边')
  }

  // C2 左侧：墨迹落在行与行之间的空白处（图形/页边装饰）⇒ 整条丢弃
  {
    const rowProfile = prof(H, [[120, 150], [300, 330]])
    const d = T.decideSideGap({ side: 'left', boxes, width: W, height: H, rowProfile, flatInk: 0.03 })
    c.eq(d.rescue, false, '与任何行都不对齐的墨迹不得当成行首被切')
  }

  // C3 右侧：末列框右边到图边 64px，末两行有墨迹
  {
    const rboxes = [box(40, 63, 1100, 94), box(40, 200, 1100, 230)]
    const d = T.decideSideGap({ side: 'right', boxes: rboxes, width: W, height: H, rowProfile: prof(H, [[63, 94], [200, 230]]), flatInk: 0.02 })
    c.eq(d.rescue, true, '右侧行尾被切应判补检')
    c.eq(d.to, W, 'right 条带必须到图右边')
  }

  // C4 条带过窄（首列框 x0=8 < 0.5 行高）⇒ 不补
  {
    const tight = [box(8, 63, 1100, 94)]
    const d = T.decideSideGap({ side: 'left', boxes: tight, width: W, height: H, rowProfile: prof(H, [[63, 94]]), flatInk: 0.3 })
    c.eq(d.rescue, false, '条带不足 0.5 行高宽不补检')
  }
})

/* ==================== D 组：合并层 ==================== */

m.test('D 合并层：条带外/窄行/重叠/重复/无对齐行都不收', (c) => {
  const existing = [
    { text: '线交于点G，连结GD', box: box(65, 63, 1088, 94) },
    { text: '（1）如图1，在菱形ABCD中', box: box(60, 200, 1000, 230) },
  ]

  // D1 正常补回：整行、在条带内、不与已有行重叠
  {
    const r = T.mergeRescuedEdgeLines(existing, [{ text: '16.如图，在△ABC,AC>AB', box: box(57, 13, 1090, 55) }], { from: 0, to: 63, medH: 31 })
    c.eq(r.length, 3, '应补回 1 行')
    c.eq(r[0].box[1], 13, '补回行应排最前（y0 最小）')
  }

  // D2 条带外（y1 超出条带）不收 —— 防重影
  {
    const r = T.mergeRescuedEdgeLines(existing, [{ text: '跨条带的行', box: box(57, 40, 1090, 90) }], { from: 0, to: 63, medH: 31 })
    c.eq(r.length, 2, '越过条带下沿的行不收')
  }

  // D3 窄于 1.6 行高（图形里的字母标注）不收
  {
    const r = T.mergeRescuedEdgeLines(existing, [{ text: 'A', box: box(100, 20, 120, 45) }], { from: 0, to: 63, medH: 31 })
    c.eq(r.length, 2, '窄行（可能是图形标注）不收')
  }

  // D4 与已有行纵向重叠过半不收（同一物理行的碎片）
  {
    const r = T.mergeRescuedEdgeLines(existing, [{ text: '线交于点G，连结GD且', box: box(65, 66, 1088, 92) }], { from: 0, to: 95, medH: 31 })
    c.eq(r.length, 2, '与已有行重叠过半不收')
  }

  // D5 左右侧只拼文本、不新增行
  {
    const left = T.mergeSideRescuedLines(existing, [{ text: '16.', box: box(8, 65, 36, 92) }])
    c.eq(left.length, 2, '侧向补检不得新增行')
    c.eq(left[0].text, '16.线交于点G，连结GD', '左侧文本应拼在行首')
    c.eq(left[0].box[0], 8, '拼完后 box 左边界应外扩')

    const right = T.mergeSideRescuedLines(existing, [{ text: '（续）', box: box(1090, 65, 1140, 92) }])
    c.eq(right[0].text, '线交于点G，连结GD（续）', '右侧文本应拼在行尾')
    c.eq(right[0].box[2], 1140, '拼完后 box 右边界应外扩')
  }

  // D6 无纵向对齐行（图形）不收；已包含的文本不重复拼
  {
    const r = T.mergeSideRescuedLines(existing, [{ text: '图1', box: box(8, 400, 36, 430) }])
    c.eq(r.length, 2, '无对齐行不新增')
    c.eq(r[0].text, existing[0].text, '无对齐行不改文本')

    const dup = T.mergeSideRescuedLines(existing, [{ text: '线交于点G，连结GD', box: box(8, 65, 36, 92) }])
    c.eq(dup[0].text, '线交于点G，连结GD', '已包含的文本不得重复拼接')
  }

  // D7 纯函数：不得就地改写入参
  {
    const snapshot = JSON.stringify(existing)
    T.mergeRescuedEdgeLines(existing, [{ text: '新行内容', box: box(57, 13, 1090, 55) }], { from: 0, to: 63, medH: 31 })
    T.mergeSideRescuedLines(existing, [{ text: '16.', box: box(8, 65, 36, 92) }])
    c.eq(JSON.stringify(existing), snapshot, '合并函数不得就地改写入参')
  }
})

/* ==================== E 组：源码契约 ==================== */

m.test('E 源码契约：四边开关 / 三入口 / 题块 buffer / panel 坐标系', (c) => {
  const svc = stripComments(read(OCR_SVC))
  const core = stripComments(read(EDGE_RESCUE))
  const img = stripComments(read(IMG_SVC))

  // 判定与执行必须分层：service 只管开关与注入，判定/合并都在 core
  c.ok(/OCR_EDGE_GAP_SIDES/.test(svc), '必须有四边开关（填 top 可退回 D-205 行为）')
  // 🔴 默认只补上下：生产实测 30 张，右侧补检 3 例全部把相邻选项误拼（C.-3 → D.3）
  c.ok(/DEFAULT_EDGE_SIDES: EdgeSide\[\] = \['top', 'bottom'\]/.test(core), '左右侧默认必须关闭（实测会改错文本）')
  c.ok(/OCR_EDGE_GAP_SIDES \?\? 'top,bottom'/.test(svc), 'service 默认只补上下两边')
  c.eq((svc.match(/rescueEdgeGaps\(/g) || []).length >= 3, true, '三条整页入口都必须接补检')
  c.ok(/rescueEdgeGapsCore\(/.test(svc), 'service 必须调用抽出的 core（保证实测脚本跑的是同一份代码）')
  c.ok(/decideSideGap\(\{ side, boxes, width: w, height: h, rowProfile: rowInk/.test(core), '左右边必须用逐行投影判对齐')
  c.ok(/mergeSideRescuedLines\(/.test(core), '左右边必须走「只拼文本不新增行」的合并')
  c.ok(/decideEdgeGap\(\{[\s\S]{0,240}?profile: rowInk\.slice\(strip\.clipFrom/.test(core), '上下边必须用裁剪区逐行投影判成行')
  // 分段裁剪：一整段 6 行高送 OCR 识别率低，必须按 ≤3 行高切窗（生产实测倒逼）
  c.ok(/EDGE_CLIP_WINDOW_LINES \* strip\.medH/.test(core), '补检必须按 3 行高窗口切段识别')
  c.ok(/for \(const part of parts\)/.test(core), '必须逐窗识别并合并，不得整段一次送 OCR')
  c.ok(/fixed\.added\.map\(\(a, i\) => \(\{[\s\S]{0,200}bbox: \[a\.box\[0\] \* sx/.test(svc), 'panel 通道补块必须换算回原图坐标（乘 sx/sy）')
  c.ok(/blocks\.unshift\(\.\.\.extra\)/.test(svc), '精准通道补回行必须进 blocks')
  c.ok(/hit\.content = hit\.content\.replace\(p\.before, p\.after\)/.test(svc), 'panel 通道侧向补检须同步替换 blocks 内容')
  c.ok(/recognizeBlockFull\(cropUrl, cropBuf\)/.test(img), '题块识别必须传裁图 buffer')
  c.ok(/recognizeBlockRegions\(url: string, buf\?: Buffer\)/.test(svc), 'recognizeBlockRegions 必须支持可选 buffer')
})

/* ==================== F 组：文档在场 ==================== */

m.test('F 文档在场：决策日志 D-206 + 提案 P-082', (c) => {
  const d = read(DECISION)
  c.ok(/D-206/.test(d), '决策日志应有 D-206')
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `提案应存在：${PROPOSAL}`)
})

export default m
