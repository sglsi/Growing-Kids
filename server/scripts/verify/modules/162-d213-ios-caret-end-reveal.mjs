// 模块 162：D-215「iOS 点文本哪一处 ⇒ 光标落在哪一处 + 那一行露在键盘上方」（2026-12-04）
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 思傅真机（iPhone 12 / iOS 18.1.1 / 微信 8.0.56）连测四轮，每一轮的结论都要留住：
//   ① D-213 第一版（点坐标 → 算索引 → 写 selection + focus 边沿）：
//      「刚进框点后面两行以上，光标大致落在点击处（**会串行**）；多次点击后失效、光标回开头；
//       点最后两行直接回开头，下半截仍被键盘压住」。
//   ② 「多次点击后失效」的根因在**我们这边**：`placedRef` 只在 blur 复位，而已聚焦时再点
//      **没有 focus 事件** ⇒ 第一次之后再也不摆位。
//   ③ D-214 为了绕开「串行」把光标一律放末尾 ⇒ 思傅 13:22 立刻指出更严重的问题：
//      「每次点击光标都回到结尾，**用户不能修改文本框其他地方的内容**」。
//      ⇒ 「能打字」不等于「能编辑」。这条必须钉在门禁里，防它再回来。
//   ④ D-215（本模块）：**点哪去哪**；「串行」用原生上报的 `lineCount` 校准折行来解。
//
// ── 锁的是什么 ────────────────────────────────────────────────────────────
//   A 现场编译 `src/lib/textarea-hit-point.ts`（B 组真跑）
//   B `caretRowRatio` / `rowOfIndex` 真值表：空文本 / 单行 / 多行 / 行边界 / 单调 / 夹取
//   B2 `layoutRows` 折行 + `rowOfIndex` 行边界归下一行
//   B3 `caretHitFromPoint` / `solveWidthScale`：索引与比例**同源**、校准后行数对齐、
//      索引永不越界、无校准值时退化为 1
//   C 接线契约（D-215）：
//     · **每一次触摸都复位 `placedRef`**（D-214 修掉的真 BUG，⛔ 不许删）
//     · `touchend` 走 `settlePlace`（已聚焦时没有 focus 事件可用）
//     · 长按 / 滑动 / 未聚焦 / 度量未到 四种情况分别让步
//     · 光标索引与滚动比例必须出自**同一次** `caretHitFromPoint` 调用
//     · ⛔ 不许再出现「光标恒放末尾」（`caretRatio: 1` 写死 / 索引只取文本长度）
//     · 回焦那一拍必须与 `selection-*` 同一次下发（Taro 只下发变化的属性）
//   C2 页面不得再自己调一次 `kb.reveal`（会滚两下）
//   D 文档：D-213 / D-214 / D-215 与提案 P-088 / P-089 / P-090 在场
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 本模块**不验证真机效果**：「边沿之后光标是否真落在点击处」「那一行是否真的露出来」
//    只有真机验收。校准能保证「行数对齐」，**行内差 1~2 个字是已知代价**。
// ⛔ 不得据本模块宣称「iOS 光标问题已解决」。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M162', 'D-215 iOS 点哪光标去哪 + 光标行露在键盘上方')

const ROOT = path.resolve(process.cwd(), '..')
const TMP = path.join(process.cwd(), '.tmp', 'verify-162')
const HIT = 'src/lib/textarea-hit-point.ts'
const TA = 'src/components/ui/textarea.tsx'
const DETAIL = 'src/pages/detail/index.tsx'
const MEMORY = 'src/pages/memory/edit.tsx'
const DECISION = 'docs/design/method/decision-log.md'
const P088 = 'docs/design/method/proposals/P-088-iOS光标摆位与可见区.md'
const P089 = 'docs/design/method/proposals/P-089-iOS点击即置末尾.md'
const P090 = 'docs/design/method/proposals/P-090-iOS点哪光标去哪.md'
const P091 = 'docs/design/method/proposals/P-091-iOS真实行高.md'
const P092 = 'docs/design/method/proposals/P-092-行高反算的甄别.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

let H = null

m.test('A 现场编译 textarea-hit-point.ts（B 组真跑）', async (c) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      path.join(ROOT, HIT),
      '--outDir', TMP,
      '--module', 'commonjs',
      '--target', 'es2020',
      '--skipLibCheck',
      '--lib', 'es2020',
    ],
    { stdio: 'pipe' },
  )
  const out = [path.join(TMP, 'textarea-hit-point.js'), path.join(TMP, 'lib', 'textarea-hit-point.js')].find((p) => fs.existsSync(p))
  c.ok(!!out, 'textarea-hit-point.js 编译产物应存在')
  H = await import('file://' + out)
  c.ok(typeof H.caretRowRatio === 'function', '必须导出 caretRowRatio')
  c.ok(typeof H.rowOfIndex === 'function', '必须导出 rowOfIndex')
  c.ok(typeof H.caretHitFromPoint === 'function', '🔴 必须导出 caretHitFromPoint（索引与比例同源）')
  c.ok(typeof H.solveWidthScale === 'function', '🔴 必须导出 solveWidthScale（用原生 lineCount 校准折行）')
})

/* ==================== B 组：真值表 ==================== */

m.test('B caretRowRatio：行底比例（空文本 / 单行 / 多行 / 行边界）', (c) => {
  /** 固定 10px 等宽 + 宽 100 ⇒ 每行 10 字，排版能手算 */
  const even = () => 10
  const base = { width: 100, lineHeight: 20, fontSize: 10, measure: even }

  // B1 空文本 ⇒ 1（等于「露到尾部」，不会算出 0 把可见区拽回顶部）
  c.eq(H.caretRowRatio({ ...base, text: '', index: 0 }), 1, '空文本必须给 1')

  // B2 单行 ⇒ 恒为 1
  const one = 'abcdefghij'
  c.eq(H.caretRowRatio({ ...base, text: one, index: 0 }), 1, '单行：行首也是 1')
  c.eq(H.caretRowRatio({ ...base, text: one, index: 10 }), 1, '单行：行尾也是 1')

  // B3 两行（15 字）⇒ 第 1 行 0.5、第 2 行 1
  const wrap = 'abcdefghijklmno'
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 0 }), 0.5, '两行：第 1 行 ⇒ 0.5')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 9 }), 0.5, '两行：第 1 行末字 ⇒ 0.5')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 10 }), 1, '两行：第 2 行行首 ⇒ 1（**行边界归下一行**）')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 15 }), 1, '两行：末尾 ⇒ 1')

  // B4 硬换行：a\nb\nc 三行，每行一个字（索引 0='a' 1='\n' 2='b' 3='\n' 4='c'）
  const nl = 'a\nb\nc'
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 0 }), 1 / 3, '三行：第 1 行 ⇒ 1/3')
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 1 }), 1 / 3, '三行：`\\n` 本身不占位 ⇒ 仍算第 1 行')
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 2 }), 2 / 3, '三行：第 2 行行首 ⇒ 2/3')
  c.eq(H.caretRowRatio({ ...base, text: nl, index: 4 }), 1, '三行：第 3 行 ⇒ 1')

  // B5 夹取：负数 / 超长都落在 [0,1]
  for (const idx of [-100, -1, 0, 3, 15, 9999]) {
    const r = H.caretRowRatio({ ...base, text: wrap, index: idx })
    c.ok(r >= 0 && r <= 1, `比例必须落在 [0,1]：index=${idx} ⇒ ${r}`)
  }
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: -100 }), H.caretRowRatio({ ...base, text: wrap, index: 0 }),
    '负数索引与 0 等价')
  c.eq(H.caretRowRatio({ ...base, text: wrap, index: 9999 }), 1, '超长索引 ⇒ 1')

  // B6 单调不减：光标往后走，比例绝不许变小（否则滚动方向会反）
  const texts = [one, wrap, nl, '中文测试\n第二行', 'a'.repeat(37)]
  for (const text of texts) {
    let prev = -1
    for (let i = 0; i <= text.length; i += 1) {
      const r = H.caretRowRatio({ ...base, text, index: i })
      c.ok(r >= prev, `比例必须单调不减：text=${JSON.stringify(text)} index=${i}`)
      prev = r
    }
  }

  // B7 宽度极小 / 非法输入：不许崩、不许 NaN
  {
    const r1 = H.caretRowRatio({ ...base, text: 'abcdef', width: 1, index: 3 })
    c.ok(Number.isFinite(r1) && r1 >= 0 && r1 <= 1, '宽度 1px 时必须给出合法比例')
    const r2 = H.caretRowRatio({ text: 'abcdef', width: 0, lineHeight: 0, index: 3 })
    c.ok(Number.isFinite(r2) && r2 >= 0 && r2 <= 1, '宽度/行高非法时必须给出合法比例')
  }
})

m.test('B2 rowOfIndex：行边界归下一行（差一行就是「光标被盖住」）', (c) => {
  const rows = H.layoutRows('abcdefghijklmno', 100, 10, () => 10)
  c.eq(rows.length, 2, '15 字 / 每行 10 字 ⇒ 2 行')
  c.eq(H.rowOfIndex(rows, 0, 15).row, 0, '索引 0 ⇒ 第 1 行')
  c.eq(H.rowOfIndex(rows, 9, 15).row, 0, '索引 9 ⇒ 仍第 1 行')
  c.eq(H.rowOfIndex(rows, 10, 15).row, 1, '索引 10 = 第 2 行行首 ⇒ 第 2 行')
  c.eq(H.rowOfIndex(rows, 15, 15).row, 1, '索引 15 = 末尾 ⇒ 最后一行')
  c.eq(H.rowOfIndex(rows, 999, 15).row, 1, '超长索引 ⇒ 最后一行')
  c.eq(H.rowOfIndex(rows, -5, 15).row, 0, '负数 ⇒ 第 1 行')
})

m.test('B3 caretHitFromPoint / solveWidthScale：索引与比例同源 + 行数校准', (c) => {
  /** 固定 10px 等宽 + 宽 100 ⇒ 每行 10 字 */
  const even = () => 10
  const base = { width: 100, lineHeight: 20, fontSize: 10, measure: even }

  /* ---- ① 索引与比例必须靠同一次计算：y 落在哪一行，ratio 就是那一行的行底 ---- */
  const text = 'a'.repeat(30) // 3 行（每行 10 字）
  c.eq(H.caretHitFromPoint({ ...base, text, x: 35, y: 5 }).ratio, 1 / 3, '点第 1 行 ⇒ 比例 1/3')
  c.eq(H.caretHitFromPoint({ ...base, text, x: 35, y: 25 }).ratio, 2 / 3, '点第 2 行 ⇒ 比例 2/3')
  c.eq(H.caretHitFromPoint({ ...base, text, x: 35, y: 45 }).ratio, 1, '点第 3 行 ⇒ 比例 1')

  // 索引必须落在被点的那一行里（行内差 1~2 字允许，跨行不允许）
  {
    const r0 = H.caretHitFromPoint({ ...base, text, x: 0, y: 5 }).index
    c.ok(r0 >= 0 && r0 <= 10, `点第 1 行最左 ⇒ 索引应落在第 1 行（0..10），实际 ${r0}`)
    const r2 = H.caretHitFromPoint({ ...base, text, x: 95, y: 45 }).index
    c.ok(r2 >= 20 && r2 <= 30, `点第 3 行最右 ⇒ 索引应落在第 3 行（20..30），实际 ${r2}`)
  }

  // 平局取右（与 iOS 手感一致）
  c.eq(H.caretHitFromPoint({ ...base, text, x: 5, y: 5 }).index, 1, '点在首字正中 ⇒ 光标落到该字之后')

  /* ---- ② 与 caretIndexFromPoint 同一实现（不许两套横向取字规则） ---- */
  for (const x of [0, 3, 5, 9, 10, 17, 55, 99, 120]) {
    c.eq(
      H.caretIndexFromPoint({ ...base, text, x, y: 25 }),
      H.caretHitFromPoint({ ...base, text, x, y: 25 }).index,
      `caretIndexFromPoint 必须与 caretHitFromPoint 同源：x=${x}`,
    )
  }

  /* ---- ③ 校准：给原生真实行数，折行必须收敛到那个行数 ---- */
  {
    // 估算 3 行，原生说 2 行 ⇒ 系数必须调小（字更窄、每行装更多）
    const s2 = H.solveWidthScale({ text, width: 100, fontSize: 10, measure: even, targetRows: 2 })
    c.eq(H.layoutRows(text, 100, 10, (ch, f) => even(ch, f) * s2).length, 2,
      `targetRows=2 时校准后的折行必须是 2 行（系数 ${s2}）`)

    // 估算 3 行，原生说 4 行 ⇒ 系数必须调大
    const s4 = H.solveWidthScale({ text, width: 100, fontSize: 10, measure: even, targetRows: 4 })
    c.eq(H.layoutRows(text, 100, 10, (ch, f) => even(ch, f) * s4).length, 4,
      `targetRows=4 时校准后的折行必须是 4 行（系数 ${s4}）`)

    // 行数本来就对 ⇒ 系数必须是 1（不要无谓地改宽度）
    c.eq(H.solveWidthScale({ text, width: 100, fontSize: 10, measure: even, targetRows: 3 }), 1,
      '行数已经对上时系数必须为 1')

    // 没有可信行数 ⇒ 不校准
    c.eq(H.solveWidthScale({ text, width: 100, fontSize: 10, measure: even, targetRows: 0 }), 1,
      'targetRows=0 必须不校准')
    c.eq(H.solveWidthScale({ text: '', width: 100, fontSize: 10, measure: even, targetRows: 5 }), 1,
      '空文本必须不校准')

    // 系数本身必须有限且为正（否则乘出来的宽度会把折行搞成 NaN）
    for (const targetRows of [1, 2, 3, 4, 7, 40]) {
      const s = H.solveWidthScale({ text, width: 100, fontSize: 10, measure: even, targetRows })
      c.ok(Number.isFinite(s) && s > 0, `系数必须有限且为正：targetRows=${targetRows} ⇒ ${s}`)
    }
  }

  /* ---- ④ 校准之后：点第 N 行，比例必须跟着变成「N / 总行数」---- */
  {
    const calibrated = H.caretHitFromPoint({ ...base, text, x: 35, y: 25, targetRows: 2 })
    // 校准成 2 行后，y=25 落在第 2 行（行高 20）
    c.eq(calibrated.ratio, 1, '校准成 2 行后点 y=25 ⇒ 落在最后一行，比例 1')
    c.ok(calibrated.index >= 0 && calibrated.index <= text.length, '校准后索引仍须在 [0, len]')
  }

  /* ---- ⑤ 索引永不越界（网格扫，含越界点击 / 空行 / 硬换行）---- */
  {
    const cases = [
      'a'.repeat(30),
      '第一行\n\n第三行',
      '中文混排 with English and 12345 数字，看看会不会串行。',
      'x',
      '   \n  \n',
    ]
    for (const t of cases) {
      for (let y = -20; y <= 400; y += 7) {
        for (const x of [-30, 0, 15, 60, 140, 500]) {
          for (const targetRows of [0, 1, 2, 3, 9]) {
            const r = H.caretHitFromPoint({ ...base, text: t, x, y, targetRows })
            c.ok(
              Number.isInteger(r.index) && r.index >= 0 && r.index <= t.length,
              `索引必须是 [0,${t.length}] 内的整数（text=${JSON.stringify(t)} x=${x} y=${y} rows=${targetRows} ⇒ ${r.index}）`,
            )
            c.ok(r.ratio >= 0 && r.ratio <= 1, `比例必须落在 [0,1]（text=${JSON.stringify(t)} y=${y} ⇒ ${r.ratio}）`)
          }
        }
      }
    }
  }

  /* ---- ⑥ 非法输入不许崩 ---- */
  {
    const r = H.caretHitFromPoint({ text: 'abc', width: 0, lineHeight: 0, x: 0, y: 0 })
    c.ok(Number.isInteger(r.index) && r.index >= 0 && r.index <= 3, '宽度/行高非法时必须给出合法索引')
    const z = H.caretHitFromPoint({ ...base, text: '', x: 0, y: 0 })
    c.eq(z.index, 0, '空文本 ⇒ 索引 0')
    c.eq(z.ratio, 1, '空文本 ⇒ 比例 1（露到尾部，不要拽回顶部）')
  }
})

/* ==================== C 组：接线契约（D-215） ==================== */

m.test('C 点哪光标去哪：索引与比例同源、每次点击都重新摆位（D-215）', (c) => {
  const src = read(TA)

  c.ok(/export interface TextareaRevealBox/.test(src), '必须导出 TextareaRevealBox（页面要传的类型）')
  c.ok(/revealBox\?:\s*TextareaRevealBox/.test(src), '必须有 revealBox 这个可选入参（不传则行为不变）')
  c.ok(/const IS_IOS = PLATFORM === "ios"/.test(src), '必须按 getSystemInfoSync().platform 判定 iOS')
  c.ok(/const placeEnabled = IS_IOS && !!revealBox/.test(src), '摆位必须同时满足「iOS」与「调用方传了 revealBox」')

  /* 🔴 D-214 修掉的真 BUG：`placedRef` 只在 blur 复位 ⇒ 第二次点击再也不摆位 */
  const touch = src.slice(src.indexOf('const handleTouchStart'), src.indexOf('const handleTouchEnd'))
  c.ok(/placedRef\.current = false/.test(touch),
    '🔴 onTouchStart 必须复位 placedRef —— 已聚焦时再点没有 focus 事件，不复位就「多次点击后失效」')
  c.ok(!/setIos|setLockMin|setState\(/.test(touch), '⚠️ onTouchStart 里不许 setState（会打断长按选词）')
  c.ok(/tapAtRef\.current = Date\.now\(\)/.test(touch), '必须记下点击时刻（区分点出来的聚焦与程序化聚焦）')
  c.ok(/tapPointRef\.current = pt/.test(touch), '🔴 必须记下点击坐标（否则无法换算光标位置）')
  c.ok(/measureBox\(\)/.test(touch), '必须当场量一次包裹层（矩形 + 字号/行高）')

  /* touchend 才是「轻点」的判据：长按要留给系统选词 */
  const end = src.slice(src.indexOf('const handleTouchEnd'), src.indexOf('const handleLongPress'))
  c.ok(/settlePlace\(\)/.test(end), '抬手必须结算摆位（已聚焦时没有 focus 事件，只能靠这里修第二次点击）')
  c.ok(/longPressRef\.current/.test(end), '长按必须跳过（否则强制失焦会关掉系统选区菜单）')
  c.ok(/TAP_MOVE_TOLERANCE/.test(end), '滑动超过阈值不算点击（正在看内容时别把光标甩走）')
  c.ok(/const handleLongPress = React\.useCallback/.test(src), '必须有长按处理（只有它才能取消本次摆位）')

  /* settlePlace 的四道门 */
  const settle = src.slice(src.indexOf('const settlePlace'), src.indexOf('const measureBox'))
  c.ok(/if \(placedRef\.current\) return/.test(settle), '已摆过就不重复（focus 与 touchend 谁先到都只摆一次）')
  c.ok(/if \(!pendingPlaceRef\.current\) return/.test(settle), '不是点击引起的不许摆（程序化聚焦不许动光标）')
  c.ok(/if \(!focusRef\.current\) return/.test(settle),
    '未聚焦时必须等 focus 事件：先发 `focus:false` 可能吞掉即将到来的原生聚焦')
  c.ok(/if \(!rectRef\.current \|\| !cssRef\.current\)/.test(settle), '度量没到就等它（别用上一次的矩形）')
  c.ok(/PLACE_METRICS_MS/.test(settle),
    '度量迟迟不回来必须有兜底（到点按末尾摆位，⛔ 不许把光标留在开头）')
  c.ok(!/placingRef/.test(settle),
    '⚠️ settlePlace 不许被 placingRef 拦住：连点第二下必须能顶掉第一下（否则「多次点击失效」重演）')

  /* 换算：索引与比例必须出自同一次 caretHitFromPoint */
  const resolve = src.slice(src.indexOf('const resolveTarget'), src.indexOf('const doPlace'))
  c.ok(/caretHitFromPoint\(\{/.test(resolve), '🔴 必须用 caretHitFromPoint 换算（索引 + 比例一次算完）')
  c.ok(/targetRows/.test(resolve), '🔴 必须把原生行数传进去做校准（D-215 解「串行」的关键）')
  c.ok(/lm\.text === text/.test(resolve),
    '⚠️ 行数报告与当前文本不是同一份时不许校准（过期行数会把整片算歪）')
  c.ok(!/caretRowRatio\(/.test(src), '⛔ 组件里不许再调 caretRowRatio（比例必须与索引同源，分开算＝滚到框外）')

  /* ⛔ 拒绝「恒放末尾」的旧口径回来 */
  c.ok(!/caretRatio: 1 \}/.test(src), '⛔ 不许再把滚动比例写死成 1（那等于「点哪都到末尾」）')
  c.ok(!/const len = \(latestRef\.current \?\? value \?\? ""\)\.length/.test(src),
    '⛔ 不许再把光标位置只取文本长度（D-214 已被思傅否掉：那样用户改不了别处）')

  /* 回焦那一拍必须带上选区：Taro 只下发「变化了」的属性 */
  const place = src.slice(src.indexOf('const doPlace'), src.indexOf('const settlePlace'))
  c.ok(/setIosSel\(null\)/.test(place),
    '失焦时必须先撤销选区 —— 否则回焦那次 `selection-*` 没有变化 ⇒ Taro 不下发 ⇒ 光标又回开头')
  c.ok(/setIosSel\(target\.index\)[\s\S]{0,80}setIosFocus\(true\)/.test(place),
    '回焦必须与 `selection-*` **同一次**下发（P4 验过的形态：受控 focus + selection 一起到）')
  c.ok(/caretRatio: target\.ratio/.test(place),
    '滚动比例必须用这次换算出来的比例（不是常量），且与光标索引同源')

  /* `focus:false` 全程只允许出现在摆位这一处 */
  const falseHits = src.match(/\{\s*focus:\s*false\s*\}/g) || []
  c.eq(falseHits.length, 1, '`{ focus: false }` 只允许出现一次（摆位的强制失焦），多了就是一打字就收键盘')
  c.ok(/iosFocus === false \? \{ focus: false \}/.test(src), '必须由 iosFocus 三态控制（null / true / false）')
  c.ok(/cursor: iosSel, selectionStart: iosSel, selectionEnd: iosSel/.test(src),
    '`cursor` 与 `selection-*` 必须**同值**下发（iOS 只认其中一条，谁生效结果都要一样）')

  /* 边沿回环护栏 */
  c.ok(/expectBlurRef/.test(src), '必须消费自己制造的那次失焦（否则回焦→摆位→失焦死循环）')
  c.ok(/placingRef/.test(src), '边沿期间必须挡住重复摆位')
  c.ok(/PLACE_GUARD_MS/.test(src), '必须有护栏时长（边沿期间不认 focus 事件）')
  c.ok(/PLACE_GUARD_MS = 200/.test(src),
    '护栏时长必须是 200ms 量级：调大就会吞掉用户紧接着的第二次点击')

  /* 程序化聚焦（页面 focus 属性 / useCaret 回焦）不许改光标 */
  c.ok(/pendingPlaceRef\.current && Date\.now\(\) - tapAtRef\.current < TAP_WINDOW_MS/.test(src),
    '必须区分「点出来的聚焦」与「程序化聚焦」：后者只滚可见区，⛔ 不许动光标')

  /* 原生行数 / 真实行高的采集（D-216 修正、D-217 收紧） */
  const lineChange = src.slice(src.indexOf('const handleLineChange'), src.indexOf('const handleBlur'))
  c.ok(/lineCount/.test(lineChange), '🔴 必须从 linechange 取 lineCount（校准折行的唯一可信来源）')
  c.ok(/nativeLineHeightRef/.test(lineChange), '原生真实行高必须在这里算出来')
  c.ok(/h \/ rows/.test(lineChange),
    '🔴 真实行高必须是 `height / lineCount` —— detail 里没有 lineHeight 字段（官方文档 + Taro 类型都只有 height/heightRpx/lineCount）')
  c.ok(!/detail\?\.lineHeight|detail\.lineHeight/.test(src),
    '⛔ 不许再读 `detail.lineHeight` —— 那个字段不存在，D-215 写的那条从未生效（恒为 0）')
  c.ok(/nativeLineHeightRef\.current > 0 \? nativeLineHeightRef\.current : css\.lineHeight/.test(src),
    '🔴 换算时必须优先用原生真实行高 —— CSS line-height（24px）比 iOS CoreText 的真实行高（≈22.4px）大')

  /**
   * 🔴 D-217：`height / lineCount` 必须排除「被 minHeight 撑住」才能用。
   *
   * 事故链（思傅 2026-12-04 20:27「越往下差别越大，还不如不修复」）：
   * 题干框 `minHeight:128` + 4 行内容 ⇒ `detail.height` 报 128（不是内容高度）
   * ⇒ 反算 32px（CoreText 真实 22.4px）⇒ 只被 D-216 那条 `[1.0fs, 2.4fs]`
   * 的宽松护栏放行（32 < 38.4）⇒ 16 行文本点第 16 行偏上 5 行，
   * **比修之前的 CSS 24px（最多偏 1 行）更差 5 倍**。
   */
  c.ok(/const floored = minHeightRef\.current > 0 && h <= minHeightRef\.current \+ 1/.test(lineChange),
    '🔴 必须有「h 恰好等于调用方 minHeight ⇒ 被地板撑住」的确定性判据（autoHeight 下 detail.height 报的就是 minHeight）')
  c.ok(/const lo = Math\.max\(fs \* 1\.0, cssLh \* 0\.8\)/.test(lineChange),
    '🔴 反算行高下界必须同时受 CSS 行高约束（允许 CoreText 更紧凑：22.4 < 24）')
  c.ok(/const hi = Math\.min\(fs \* 2\.4, cssLh \* 1\.15\)/.test(lineChange),
    '🔴 反算行高上界必须同时受 CSS 行高约束（挡住被 minHeight 撑高的 32px）')
  c.ok(/nativeLineHeightRef\.current = !floored && lh >= lo && lh <= hi \? lh : 0/.test(lineChange),
    '🔴 判据不通过必须**归零**（⛔ 不许保留上一次的值 —— 上一次可能正是被污染的那一个）')
  c.ok(/snap = latestRef\.current \?\? \(typeof valueRef\.current === "string"/.test(lineChange),
    '🔴 行数快照的文本要兜底到受控 value：首屏 linechange 早于任何 input，存成 "" 会让校准永久失效')

  /* 🔴 D-217：⛔ 不许再把原生行高写回 css.lineHeight —— 那会形成污染回路，交叉验证永远通过 */
  const measure = src.slice(src.indexOf('const measureBox'), src.indexOf('const handleTouchStart'))
  c.ok(/const lh = Number\.isFinite\(lhRaw\) && lhRaw > 0 \? lhRaw : fs \* 1\.5/.test(measure),
    '🔴 css.lineHeight 必须只存 CSS 口径（computedStyle / 1.5 倍字号）')
  c.ok(!/lineHeight:\s*nativeLineHeightRef/.test(src) && !/nativeLineHeightRef[\s\S]{0,40}lineHeight:/.test(measure),
    '⛔ measureBox 不许把 nativeLineHeightRef 写进 css.lineHeight：行高被污染成 32 后，' +
    '交叉验证拿 32 当锚点会与自身自洽 ⇒ 永远通过、再也修不回来')

  /* 安卓逐字节不变 */
  c.ok(/if \(!placeEnabled\) \{[\s\S]{0,240}?rb\.reveal\(rb\.selector\)/.test(src),
    '非 iOS 必须原样调 reveal（不带比例），安卓行为不许变')
  c.ok(/\.\.\.\(placeEnabled[\s\S]{0,220}?onTouchStart/.test(src),
    '触摸三件套只许在 placeEnabled 时挂载（安卓一个监听器都不加）')
})

m.test('C2 页面不得再自己调一次 kb.reveal（会滚两下）', (c) => {
  const detail = read(DETAIL)
  const memory = read(MEMORY)

  c.ok(/revealBox=\{\{ selector: '#question-box', reveal: kb\.reveal \}\}/.test(detail),
    '题干框必须把 revealBox 交给 Textarea')
  c.ok(!/kb\.reveal\('#question-box'/.test(detail), '题干框页面侧不许再调 kb.reveal')
  c.ok(/revealBox=\{\{ selector: '#answer-box', reveal: kb\.reveal \}\}/.test(detail),
    '答案框（AnswerSolutionEditor）必须把 revealBox 透传下去')
  c.ok(!/kb\.reveal\('#answer-box'/.test(detail), '答案框页面侧不许调 kb.reveal')

  c.ok(/revealBox=\{\{ selector: '#memory-content-box', reveal: kb\.reveal \}\}/.test(memory),
    '记忆页内容框必须把 revealBox 交给 Textarea')
  c.ok(!/kb\.reveal\('#memory-content-box'/.test(memory), '记忆页内容框不许再自己调 kb.reveal')
})

/* ==================== D 组：文档 ==================== */

m.test('D 文档：决策日志 D-213~D-217 与提案 P-088~P-092', (c) => {
  const log = read(DECISION)
  c.ok(/## D-213/.test(log), '决策日志必须有 D-213（点哪去哪第一版，已被真机部分否掉）')
  c.ok(/## D-214/.test(log), '决策日志必须有 D-214（点框即置末尾：能打字但不能编辑）')
  c.ok(/## D-215/.test(log), '决策日志必须有 D-215（回到点哪去哪 + 行数校准）')
  c.ok(/## D-216/.test(log), '🔴 决策日志必须有 D-216（真实行高用 height/lineCount，修正 D-215 的失效字段）')
  c.ok(/## D-217/.test(log), '🔴 决策日志必须有 D-217（height/lineCount 被 minHeight 撑高时必须拒绝）')
  c.ok(/placedRef/.test(log), '必须写清「placedRef 只在 blur 复位」这个根因')
  c.ok(/lineCount/.test(log), 'D-215 必须写清用 `lineCount` 校准折行')
  c.ok(/detail.*没有.*lineHeight|没有 `lineHeight` 字段/.test(log),
    '🔴 D-216 必须写清「linechange 的 detail 里没有 lineHeight 字段」这个事实（否则下一个人会再踩一次）')
  c.ok(/minHeight/.test(log) && /32/.test(log),
    '🔴 D-217 必须写清「minHeight ÷ 行数 = 32px」这个数值证据（否则下一个人会再次相信这个比值）')
  c.ok(/还不如不修复/.test(log),
    '🔴 D-217 必须保留用户的原话：那次修复确实比修之前更差（这是行为改变的依据，⛔ 不许洗掉）')
  c.ok(fs.existsSync(path.join(ROOT, P088)), '必须留下提案 P-088')
  c.ok(fs.existsSync(path.join(ROOT, P089)), '必须留下提案 P-089')
  c.ok(fs.existsSync(path.join(ROOT, P090)), '必须留下提案 P-090')
  c.ok(fs.existsSync(path.join(ROOT, P091)), '🔴 必须留下提案 P-091')
  c.ok(fs.existsSync(path.join(ROOT, P092)), '🔴 必须留下提案 P-092')
})

export default m
