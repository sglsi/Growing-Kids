// 模块 153：D-203 自动调正「处理效果变形严重」——UVDoc 后二次射影 + 几何保真门
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 2026-12-02 思傅真机：点「自动调正」后整页变形——文字被横向拉宽、行被斜切。
// 题库里同时存了处理前后两张（18:37 1164×1270 / 18:41 1600×1022 display，原图 2495×1594）。
//
// 生产日志（18:39:23~24）把链路完整记下来了：
//   UVDoc 输出 1266x1372（pad 51px）            ← 整页已被学习的展平模型压平
//   检测到透视残留并校正：行不平行度 0.88° → 0.20°
//   自动调正(几何纠偏) 完成：1164x1270 → 2495x1594；路径 rectify+perspective
//
// 即：UVDoc 已经把页面展平，`fixPerspectiveFromText`（文本行 + 内容包络四角的**兜底**方法）
// 又在其上做了一次射影。它估出的四角是「内容包络」而不是纸角：
//   左上(221.6,333.3) 右上(1264.0,316.6) 右下(655.0,1288.4) 左下(25.8,1288.4)
// 上边横跨 1043px、下边只有 630px —— 一个梯形，纵向只覆盖画面 70.8%，顶部 24% 的
// 白边被当成"纸外"。射影把它拉成矩形 ⇒ 宽高比 0.923 → 1.566（×1.69）、长边 ×1.82。
//
// ── 修法（两层，缺一不可）────────────────────────────────────────────────
// F1 **有 UVDoc 就不做文本行透视**：两个几何模型串联只会放大彼此的误差；
//    文本行法定位是"没有更强模型时"的兜底（image-dewarp 的注释早已这么写）。
//    UVDoc 成功 ⇒ 只保留 deskew（纯刚体旋转，不改变形状）。
// F2 **几何保真门**（`image-perspective-guard.ts`，纯函数）：
//    ① 内容包络必须两个方向都 ≥78%（旧判据是面积乘积 0.7×0.98=0.69 > 0.5，照样放行）；
//    ② 射影前后宽高比偏差 ≤ ±10%、长边放大 ≤ 1.25×。
//    「行更平行」不等于「图更正确」：0.88°→0.20° 的自检通过，代价却是整页形状被毁。
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// 这里锁的是代码契约 + 纯函数真跑。⛔ 不得据 M153 通过宣称「真机观感已达标」：
// 那要真机拍同一张纸比对（本轮已用生产侧车 + 事故图跑出 1266×1372，仍属离线证据）。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M153', 'D-203 自动调正不二次射影 + 几何保真门')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-153')

const BE_DEWARP = 'server/src/image/image-dewarp.ts'
const BE_PERSPECTIVE = 'server/src/image/image-perspective.ts'
const BE_GUARD = 'server/src/image/image-perspective-guard.ts'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/自动调正变形-二次射影根因与修复-20261202.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 剥掉整行注释，避免负向断言被说明文字自己判红 */
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

/** 现场转译零依赖纯函数文件成 CJS 真跑（与 M150/M152 同法，不依赖 dist） */
function loadGuard() {
  const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
  const js = ts.transpileModule(read(BE_GUARD), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, `guard-${Date.now()}.cjs`)
  fs.writeFileSync(file, js)
  return createRequire(path.join(ROOT, 'package.json'))(file)
}

m.test('A UVDoc 成功后不再叠加文本行透视（D-203 F1）', (c) => {
  const src = read(BE_DEWARP)
  // 调用点必须被 rectInfo 否条件拦住
  c.ok(
    /if\s*\(\s*opts\.perspective\s*!==\s*false\s*&&\s*!rectInfo\s*\)/.test(src),
    '文本行透视校正必须带 `!rectInfo` 条件（UVDoc 已展平时跳过）',
  )
  const bare = stripComments(src)
  c.ok(
    !/if\s*\(\s*opts\.perspective\s*!==\s*false\s*\)\s*\{\s*\n?\s*try/.test(bare),
    '⛔ 不得留一条「无条件下就跑 fixPerspectiveFromText」的旧分支（那正是事故当次的路径）',
  )
  c.ok(/UVDoc 已展平，跳过文本行透视校正/.test(src), '跳过时须留可检索日志（生产取证要用）')
})

m.test('B 覆盖率判据真跑：单维塌缩必须拦下（D-203 F2①）', (c) => {
  const G = loadGuard()
  c.eq(G.COVER_MIN, 0.78, '覆盖率阈值须为 0.78')

  // B1 事故当次：纵向 71.0% / 横向 97.9%（面积 0.69 > 0.5，旧判据放行）
  const bad = G.coverageVerdict(0.979, 0.71)
  c.eq(bad.ok, false, '纵向 71% 必须判否（事故当次就是这样被放行的）')
  c.ok(/71/.test(bad.reason) && /97\.9/.test(bad.reason), '理由里要带两个方向的实际占比，便于生产对账')

  // B2 正常满幅页
  c.eq(G.coverageVerdict(0.95, 0.96).ok, true, '满幅页面必须放行（不能把功能焊死）')
  // B3 单维塌缩的另一方向
  c.eq(G.coverageVerdict(0.7, 0.99).ok, false, '横向 70% 同样要拦（判据必须对称）')
  // B4 边界：正好 0.78 应放行（阈值是「最低要求」，不是排他）
  c.eq(G.coverageVerdict(0.78, 0.78).ok, true, '恰好等于阈值须放行（否则阈值表述与行为不一致）')
})

m.test('C 形状判据真跑：宽高比 / 放大上限（D-203 F2②）', (c) => {
  const G = loadGuard()

  // C1 事故当次：1266×1372 → 2495×1598（宽高比 ×1.69、长边 ×1.82）
  const bad = G.shapeVerdict(1266, 1372, 2495, 1598)
  c.eq(bad.ok, false, '事故输出必须判否')
  c.ok(bad.aspectRatio > 1.6 && bad.aspectRatio < 1.75, `宽高比倍数应≈1.69（实测 ${bad.aspectRatio.toFixed(2)}）`)
  c.ok(bad.grow > 1.7 && bad.grow < 1.95, `长边倍数应≈1.82（实测 ${bad.grow.toFixed(2)}）`)

  // C2 恒等变换必须放行
  c.eq(G.shapeVerdict(1266, 1372, 1266, 1372).ok, true, '尺寸不变必须放行')
  // C3 轻透视：宽高比变 1.9%、长边不变 —— 这是本功能真正该处理的场景
  c.eq(G.shapeVerdict(1200, 1600, 1215, 1590).ok, true, '轻透视校正必须放行（否则功能被误杀）')
  // C4 只放大 1.4× 但比例不变：仍要拦（四角把画面切碎后放大铺满）
  c.eq(G.shapeVerdict(1000, 1400, 1400, 1960).ok, false, '纯放大 1.4× 必须拦（内容包络被当页面放大的典型）')
  // C5 尺寸缺失时保守判否
  c.eq(G.shapeVerdict(0, 0, 100, 100).ok, false, '拿不到尺寸时必须判否（宁可不动）')
})

m.test('D 两处调用都接在真实路径上（不是死代码）', (c) => {
  const src = stripComments(read(BE_PERSPECTIVE))
  c.ok(/import \{[^}]*coverageVerdict[^}]*\}\s*from\s*'\.\/image-perspective-guard'/.test(src), '须从 guard 引入覆盖率判据')
  c.ok(/coverageVerdict\(/.test(src), '覆盖率判据必须有调用点')
  c.ok(/shapeVerdict\(/.test(src), '形状判据必须有调用点')
  // 调用必须在四角计算之后、返回结果之前（顺序错了就是空转）
  const iQuad = src.indexOf('cornersFromTextRows')
  const iCover = src.indexOf('coverageVerdict(')
  const iShape = src.indexOf('shapeVerdict(')
  const iSelfCheck = src.indexOf('afterAll >= beforeAll')
  c.ok(iQuad > 0 && iCover > iQuad, '覆盖率判据须在四角估计之后')
  c.ok(iShape > iCover, '形状判据须在覆盖率判据之后（先便宜后昂贵）')
  c.ok(iSelfCheck > iShape, '两条几何闸都须在「行平行度自检」之前（形状不对就不必再花一次检测）')

  // guard 自身不许再依赖 image-perspective（避免循环依赖把门禁真跑搞坏）
  const g = read(BE_GUARD)
  c.ok(!/from '\.\/image-perspective'/.test(g), 'guard 不得反向依赖 image-perspective（零依赖单文件）')
})

m.test('E 文档在场：台账 D-203 与取证报告', (c) => {
  c.ok(/## D-203/.test(read(DECISION)), '台账须有 D-203 条目')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `取证报告须存在：${path.basename(REPORT)}`)
  const rep = fs.readFileSync(path.join(ROOT, REPORT), 'utf8')
  c.ok(/2495/.test(rep) && /1266/.test(rep), '报告须写明事故输入输出尺寸（1266x1372 → 2495x1598）')
  c.ok(/UVDoc/.test(rep), '报告须交代 UVDoc 与二次射影的关系')
})

export default m
