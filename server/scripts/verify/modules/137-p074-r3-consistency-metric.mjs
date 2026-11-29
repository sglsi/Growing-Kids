// 模块 137：一致性校验判定口径（P-074 R3 / D-187）
//
// 背景：诊断报告的建议是「把 charOverlap 从双向 Jaccard 换成单向 Recall」。
// 实测（两图 × 11 变体）证明这个建议**只对了一半**：
//   · 方向确实错了 —— Jaccard 的分母含 B，SR 多认字会让分数下降
//     （doc1：SR 多认 32 个字符，Jaccard 0.644，而多重集召回 0.911）；
//   · 但「字符集召回」也不够 —— 字符集**去重**抹掉频次，
//     doc1 的 G5（裁掉 25% 内容）字符集召回 0.887，比「什么都没做」的 C 组（0.695）还高。
//   · 最要紧的是：无论 Jaccard / Recall / LCS / 行级匹配，**都无法分开**无损组与劣化组
//     （窗口全为负）。因为 G3 过锐化、G4 褪色、G2 轻压缩在文本域几乎满分（0.996/0.997/0.998）
//     —— 字一个没少，只是图变难看了。文本一致性测不到观感劣化，这是原理边界。
//
// 所以本模块锁的是**新口径的三条语义**，而不是「换了个公式」：
//   1) 单向：处理图多认字不得扣分（分母只取原图）；
//   2) 保频次：同样的字少出现几次也算丢（多重集，不是字符集）；
//   3) 只罚变少：题数/字符只罚「少了」，不罚「多了」。
// 阈值 0.85 = **换通道后**重标的中点（D-191）：真增强最低 0.874（828×1061 真机照）、
// 可判劣化最高 0.843（大图 JPEG q65）。旧值 0.83 依据的是 WebP q80 通道，R7 换通道后失效。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M137', '一致性校验判定口径：单向 + 保频次 + 只罚变少（P-074 R3）')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(ROOT, '.tmp', 'verify-pure-137')
const QUALITY = 'server/src/image/image-quality.ts'
const SERVICE = 'server/src/image/image.service.ts'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

function compile(entry, outDir) {
  fs.mkdirSync(outDir, { recursive: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      entry,
      '--outDir', outDir,
      '--module', 'commonjs',
      '--target', 'es2019',
      '--skipLibCheck',
      '--lib', 'es2019,dom',
    ],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
  )
}

let Q = null
/** 构造一条 OCR item（只用到 question_content 参与统计） */
const item = (q) => ({ question_content: q })

m.test('单编：image-quality.ts 可独立编译（纯函数契约）', async (c) => {
  try {
    compile(QUALITY, TMP)
  } catch (e) {
    throw new Error(`image-quality.ts 单编失败：${`${e.stdout || ''}${e.stderr || ''}`.slice(0, 400)}`)
  }
  // tsc 会按 src 的相对结构输出（image/image-quality.js），不是平铺到 outDir
  const p = [
    path.join(TMP, 'image', 'image-quality.js'),
    path.join(TMP, 'image-quality.js'),
  ].find((f) => fs.existsSync(f))
  c.ok(!!p, `编译产物不存在（已查找 ${TMP}/image/ 与 ${TMP}/）`)
  Q = await import(`file://${p.replace(/\\/g, '/')}?t=${Date.now()}`)
  c.ok(typeof Q.compareRecognized === 'function', '缺少 compareRecognized')
  c.ok(typeof Q.OCR_CONSISTENCY_THRESHOLD === 'number', '缺少 OCR_CONSISTENCY_THRESHOLD')
})

// ============ A 组：三条语义 ============

m.test('A1 单向：处理图多认字不扣分（旧 Jaccard 会因此掉分）', (c) => {
  const a = [item('甲乙丙丁戊己庚辛壬癸')]
  // 同内容 + 20 个原图没有的字（模拟 SR 放大后多认出字符）
  const b = [item('甲乙丙丁戊己庚辛壬癸' + 'ABCDEFGHIJKLMNOPQRST')]
  const r = Q.compareRecognized(a, b)
  c.ok(Math.abs(r.msRecall - 1) < 1e-9, `多认字不该影响 msRecall，实际 ${r.msRecall.toFixed(3)}`)
  c.ok(r.score >= Q.OCR_CONSISTENCY_THRESHOLD, `score 应过闸，实际 ${r.score.toFixed(3)}`)
  c.ok(r.similar === true, '多认字必须判为一致（否则就是在惩罚"画质变好"）')
  c.ok(r.charOverlap < 0.5, `旧指标此时已掉到 ${r.charOverlap.toFixed(3)}（这正是被替换的原因）`)
  c.ok(r.precision < 0.4, `诊断字段 precision 会低（${r.precision.toFixed(3)}）——但它不参与判定`)
})

m.test('A2 丢内容必须扣分：少一半字就回退', (c) => {
  const a = [item('甲乙丙丁戊己庚辛壬癸')]
  const b = [item('甲乙丙丁戊')]
  const r = Q.compareRecognized(a, b)
  c.ok(Math.abs(r.msRecall - 0.5) < 1e-9, `msRecall 应为 0.5，实际 ${r.msRecall.toFixed(3)}`)
  c.ok(r.similar === false, '丢一半内容必须回退')
})

m.test('A3 保频次：字符一个不少但次数少了，也算丢（字符集测不出来）', (c) => {
  const a = [item('一二三四五六七八九十'.repeat(3))]
  const b = [item('一二三四五六七八九十')]
  const r = Q.compareRecognized(a, b)
  c.ok(Math.abs(r.msRecall - 1 / 3) < 1e-9, `msRecall 应为 1/3，实际 ${r.msRecall.toFixed(3)}`)
  c.ok(Math.abs(r.charOverlap - 1) < 1e-9, '字符集 Jaccard 此时是满分——证明"去重"会漏掉频次损失')
  c.ok(r.similar === false, '频次掉到 1/3 必须回退')
})

m.test('A4 题数只罚变少：多切出 region 不罚，少一整块要罚', (c) => {
  const a = [item('第一题内容'), item('第二题内容'), item('第三题内容')]
  const more = [...a, item('第四题内容'), item('第五题内容')]
  const rMore = Q.compareRecognized(a, more)
  c.ok(rMore.countKeep === 1, `处理图 region 变多不该罚，实际 countKeep=${rMore.countKeep.toFixed(3)}`)

  const fewer = a.slice(0, 2)
  const rFewer = Q.compareRecognized(a, fewer)
  c.ok(Math.abs(rFewer.countKeep - 2 / 3) < 1e-9, `少 1/3 题时 countKeep 应为 0.667，实际 ${rFewer.countKeep.toFixed(3)}`)
  c.ok(rFewer.similar === false, '少掉一整块题必须回退')
})

m.test('A5 边界：两侧都空=一致；一侧有内容一侧全空=0', (c) => {
  const r0 = Q.compareRecognized([], [])
  c.ok(r0.similar === true && r0.score === 1, '两张图都没认出内容时不该回退（回退也没意义）')

  const r1 = Q.compareRecognized([item('有内容')], [])
  c.ok(r1.similar === false && r1.score === 0, '处理图一个字都认不出时必须回退')
  c.ok(r1.msRecall === 0 && r1.countKeep === 0, '两侧都要归零，不能只归一项')
})

// ============ B 组：判定分与阈值 ============

m.test('B1 判定分 = min(msRecall, countKeep)，最弱环节说了算', (c) => {
  // 「短题被整条漏掉」：字数几乎没少（msRecall 高），但题数少了一条。
  // 这正是单看字符比例会放过、必须靠 countKeep 兜住的情形。
  const a = [item('一二三四五六七八九十'), item('答')] // 11 字 / 2 题
  const b = [item('一二三四五六七八九十')] //             10 字 / 1 题
  const r = Q.compareRecognized(a, b)
  c.ok(Math.abs(r.msRecall - 10 / 11) < 1e-9, `msRecall 应约 0.909，实际 ${r.msRecall.toFixed(3)}`)
  c.ok(Math.abs(r.countKeep - 0.5) < 1e-9, `countKeep 应为 0.5，实际 ${r.countKeep.toFixed(3)}`)
  c.ok(Math.abs(r.score - r.countKeep) < 1e-9, `score 应取较小的 countKeep(${r.countKeep.toFixed(3)})，实际 ${r.score.toFixed(3)}`)
  c.ok(r.similar === false, '一项不达标即回退（硬闸串联，不是加权平均）')
})

m.test('B2 阈值锁 0.85：R7 换通道后重标的中点，两侧都有余量（D-191）', (c) => {
  c.ok(Math.abs(Q.OCR_CONSISTENCY_THRESHOLD - 0.85) < 1e-9,
    `阈值应为 0.85（无损通道重标：真增强最低 0.874 / 可判劣化最高 0.843 的中点），实际 ${Q.OCR_CONSISTENCY_THRESHOLD}`)
  const a = [item('甲乙丙丁戊己庚辛壬癸')] // 10 字
  const r8 = Q.compareRecognized(a, [item('甲乙丙丁戊己庚辛')]) // 8/10
  c.ok(Math.abs(r8.msRecall - 0.8) < 1e-9, `msRecall 应为 0.8，实际 ${r8.msRecall.toFixed(3)}`)
  c.ok(r8.similar === false, '0.8 < 0.85 应回退')
  const r9 = Q.compareRecognized(a, [item('甲乙丙丁戊己庚辛壬')]) // 9/10
  c.ok(Math.abs(r9.msRecall - 0.9) < 1e-9, `msRecall 应为 0.9，实际 ${r9.msRecall.toFixed(3)}`)
  c.ok(r9.similar === true, '0.9 ≥ 0.85 应通过')
})

m.test('B3 旧指标降级为诊断：仍计算、但不得参与判定', (c) => {
  const src = read(QUALITY)
  c.ok(/const score = Math\.min\(msRecall, countKeep\)/.test(src),
    '判定分必须只由 msRecall 与 countKeep 决定')
  const scoreLine = src.match(/const score = [^\n]+/)?.[0] || ''
  c.ok(!/charOverlap|precision|lengthRatio|countRatio/.test(scoreLine),
    `判定分不得混入旧指标：${scoreLine}`)
  // 四个旧字段仍要算出来（便于与改口径前的日志对比）
  for (const f of ['charOverlap', 'countRatio', 'lengthRatio', 'precision']) {
    c.ok(new RegExp(`${f}[,:]`).test(src), `诊断字段 ${f} 应保留`)
  }
})

m.test('B4 禁止在文本域加"字符集护栏"（会同时卡住 SR）', (c) => {
  const src = read(QUALITY)
  // SR 的「多认字」与褪色的「多吐幻觉字」在字符集层面几乎一样（prec 0.740 vs 0.708）
  // ⇒ 任何 precision/膨胀比硬闸都会误伤 SR。这条断言防的是"为了让 G4 不通过"去加护栏。
  const guardLines = src.split('\n').filter((l) =>
    !/^\s*(\/\/|\*)/.test(l) && /(precision|growth|膨胀)/.test(l) && /(similar|score|threshold|>=|<)/.test(l),
  )
  c.ok(guardLines.length === 0,
    `不得用 precision/膨胀比参与判定（会误伤 SR）：${guardLines.map((s) => s.trim()).slice(0, 2).join(' | ')}`)
})

m.test('B5 服务侧日志要能看出卡在哪一条', (c) => {
  const src = read(SERVICE)
  c.ok(/msRecall=\$\{consistency\.msRecall\.toFixed\(3\)\}/.test(src), '日志须输出 msRecall')
  c.ok(/countKeep=\$\{consistency\.countKeep\.toFixed\(3\)\}/.test(src), '日志须输出 countKeep')
  c.ok(/const bottleneck = consistency\.msRecall <= consistency\.countKeep/.test(src),
    '须有 bottleneck 判定，否则回退时看不出是"字丢了"还是"整块题丢了"')
  c.ok(/回退原图\(\$\{bottleneck\}\)/.test(src), '回退日志须带 bottleneck')
})

// ============ C 组：标定数据回归（用实测分数构造） ============

m.test('C1 真实链路 SR（doc1 实测 msRecall 0.911）必须通过', (c) => {
  // 1000 字原图，处理图保留 911 字 + 多出 300 字（SR 多认字），题数不变
  const a = [item('甲'.repeat(1000))]
  const b = [item('甲'.repeat(911) + '乙'.repeat(300))]
  const r = Q.compareRecognized(a, b)
  c.ok(Math.abs(r.msRecall - 0.911) < 1e-9, `msRecall 应为 0.911，实际 ${r.msRecall.toFixed(3)}`)
  c.ok(r.similar === true, '真链路 SR 必须过闸（旧口径 0.788 贴线，这才是"连续回退"的直接原因）')
})

m.test('C2 真丢内容（doc1 C 组 1/4 往返 0.788、G2 强压缩 0.769）必须拦', (c) => {
  const a = [item('甲'.repeat(1000))]
  for (const [label, keep] of [['C 1/4 往返', 788], ['G2 强 JPEG', 769]]) {
    const r = Q.compareRecognized(a, [item('甲'.repeat(keep) + '乙'.repeat(1000 - keep))])
    c.ok(r.similar === false, `${label}(msRecall ${r.msRecall.toFixed(3)}) 应被拦`)
  }
})

m.test('C3 已知边界：文本域对褪色/过锐化无感知（不得视为回归失败）', (c) => {
  // doc2 实测：G4 褪色 msRecall 0.997、G3 过锐化 0.996 —— 字一个没少
  const a = [item('甲'.repeat(1000))]
  const r = Q.compareRecognized(a, [item('甲'.repeat(997) + '乙'.repeat(3))])
  c.ok(r.similar === true,
    '文本一致性对"字没少但图变难看"必须放行——要拦这类劣化只能靠图像域指标（D-187 已登记为待办）')
  const src = read(QUALITY)
  c.ok(/不度量「图好不好看」/.test(src), '源码须写明这条原理边界，避免后人以为改指标就能拦观感劣化')
})

export default m
