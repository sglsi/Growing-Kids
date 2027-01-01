/**
 * 光标决策（零 import 纯函数，由 `utils/use-caret.ts` 调用）
 *
 * ## 版本史：同一个 bug 连报五次，方向换了四次
 * 1. 10-26 逐字绑定 cursor 想"钉住" ⇒ 拽走输入法组词光标；
 * 2. 10-31 撤销一次性定位时落回 -1 ⇒ -1 的语义是"置于末尾"，逗号跳末尾；
 * 3. 10-31 改成"删除时才补 cursor" ⇒ 标点、连续删除照样跳（判断错了）；
 * 4. 10-31 每次输入都钉住 `detail.cursor` ⇒ 标点仍跳：**钉的那个值本身是错的**；
 * 5. 10-31 输入期间不下发 value（回声吸收）⇒ 真机上输入直接失效（内容不显示）。
 *
 * ## 从这五次得到的确定结论
 * - **`value` 必须下发**，否则真机上文本表现不可控（第 5 版教训）。所以做"标准受控"。
 * - **下发 value 就会把光标重置到末尾**，必须靠同批的 `cursor` 把它钉回去。
 * - **`detail.cursor` 不可信**（社区实证：中间输入时报错位）。钉它等于钉一个假值 ——
 *   这才是"标点跳、句号不跳、删着删着跳"反复治不好的真正原因。
 * - 可信的是**文本差值**：`上一次文本 → 这一次文本`，公共前缀之后、公共后缀之前
 *   那一截就是本次编辑的位置。光标 = 那个位置的末尾。这是纯字符串运算，没有平台口味。
 *
 * ## 第六、七次（同日，最终定性）：问题不在"钉哪个值"，在"要不要让 value 变"
 * 第 6 次：组词中整体跳过 cursor ⇒ 英文打标点/空格时（composition 边沿与 input
 * 交错，input 到达时 composing 仍为 true）跳过纠正，光标留在末尾。
 * 改成"按位置分流"后，用户反馈**故障依旧**：英文字符后打标点/空格仍跳，
 * 快速删除时好时坏。
 *
 * 第 7 次用 `server/scripts/repro-caret.mjs` 建模复现，才看清平台规则：
 *   · `value` 被 setData ⇒ 原生文本重建、**光标落到末尾**；
 *   · `cursor` 是「**指定 focus 时的光标位置**」⇒ 输入过程中写它**根本不生效**。
 * 这两条一叠加，受控输入框必然每次输入都把光标甩到末尾且无法纠正；
 * 末尾打字看不出（重置到末尾恰好正确），只有中间编辑才暴露 ——
 * 这才是"标点跳、末尾删正常、中间删有时跳"的全部由来。
 *
 * ⇒ 治法改为**不让 value 变**（`ui/textarea` 的回声吸收）。
 *   `decideInputCursor` 随之删除：输入期间不再下发 cursor，写它无效还白白多一次 setData。
 *   本文件只保留两个仍然有用的函数：`diffCursor`（算插入点，供 track 记录位置）
 *   与 `decideBlurCursor`（失焦时写下真实光标，重新聚焦才落在用户离开处）。
 */

/** 一次光标相关的事件类型：用户输入 / 输入框失焦 */
export type CaretEventKind = 'input' | 'blur'

/**
 * 从「上一次文本 → 这一次文本」的差值算出编辑后的真实光标位置。
 *
 * 为什么不直接用事件给的 `detail.cursor`：它在文本中间输入时本身不可信
 * （社区实证 + 本项目连续删除/标点跳末尾的表现）。文本差值是确定的。
 *
 * @param prev 上一次的文本（`null` = 没有基准，无法推算）
 * @param next 这一次的文本
 * @param hint 上一次已知的光标位置（只在"编辑点有歧义"时用来消歧，-1 = 未知）
 * @returns 编辑后的光标位置；`null` = 文本没变（没有可推算的编辑）
 */
export function diffCursor(prev: string, next: string, hint = -1): number | null {
  if (prev === next) return null
  const min = Math.min(prev.length, next.length)
  // 公共前缀
  let p = 0
  while (p < min && prev.charCodeAt(p) === next.charCodeAt(p)) p++
  // 公共后缀（不与前缀交叠）
  let s = 0
  while (
    s < prev.length - p &&
    s < next.length - p &&
    prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)
  ) s++
  // 光标 = 前缀末尾 + 本次插入/替换进来的长度
  const byDiff = next.length - s

  /**
   * 歧义：前缀把较短那串吃满了（典型是"aaaa"里删/插一个 a）。
   * 单纯靠差值无法确定编辑点在哪，此时用上一次的光标位置兜底：
   *  - 插入（变长）：编辑点最可能就在前缀末尾，光标落在 p + 新增长度；
   *  - 删除（变短）：从上次位置往前退掉删掉的字数。
   * 没有 hint 就退化为差值结果（至少落在合理区间内）。
   */
  if (p >= min && hint >= 0) {
    const delta = next.length - prev.length
    if (delta > 0) return Math.min(next.length, p + delta)
    return Math.max(0, Math.min(next.length, hint + delta))
  }
  return Math.max(0, Math.min(next.length, byDiff))
}

/**
 * 失焦事件 → 该写进 `cursor` 属性的值。
 *
 * 失焦也要写：让重新聚焦时 caret 停在用户离开的位置（与原生输入习惯一致）。
 *
 * @returns 要写入的 cursor；`null` = 本次不要改
 */
export function decideBlurCursor(
  cursor: number | undefined,
  valueLen = -1,
): number | null {
  if (typeof cursor !== 'number' || !Number.isFinite(cursor) || cursor < 0) return null
  const len = typeof valueLen === 'number' && valueLen >= 0 ? valueLen : cursor
  return Math.max(0, Math.min(Math.round(cursor), len))
  // ⚠️ 任何分支都不得返回 -1：微信 textarea 的 cursor 默认值 -1 语义是
  //    「置于文本末尾」，写 -1 等于命令光标去末尾（2026-10-31 逗号事故）。
}

/**
 * D-381 换行编辑后的光标锚点结算（只在 `useCaret.track` 里调用）。
 *
 * 真机实证（2027-01-01，ALT-AL10 / 微信 8.0.81，`gk-trace-01-01-212738.txt`）：
 * 行 35 结尾回车再删除后，原生 `detail.cursor = 1816`（行 35 结尾、`\n` 之前），
 * 而 `diffCursor` 算出的 1817 恰好跨过 `\n` 落到「【行 36】」开头。开符号面板时
 * `caret.position()` 取 1817 ⇒ 面板自绘光标和插符号都落到下一行开头（思傅第 6 步回执）。
 *
 * 根因是「纯文本差值」无法表达微信对换行编辑的光标落点约定，而原生 `detail.cursor`
 * 正是用户肉眼看到的真实光标。故仅当本次编辑片段含换行、且原生 cursor 有效时采信原生值；
 * ⛔ 不得扩大到普通中间输入（组词/标点时 detail.cursor 不可信，见本文件顶部版本史）。
 */
export function resolveNewlineEditCursor(
  prev: string | null,
  next: string,
  nativeCursor: number | undefined,
  diffed: number,
): number {
  if (prev === null || prev === next) return diffed
  if (typeof nativeCursor !== 'number' || !Number.isFinite(nativeCursor) || nativeCursor < 0) return diffed
  const min = Math.min(prev.length, next.length)
  let p = 0
  while (p < min && prev.charCodeAt(p) === next.charCodeAt(p)) p++
  let s = 0
  while (
    s < prev.length - p &&
    s < next.length - p &&
    prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)
  ) s++
  const edited = prev.slice(p, prev.length - s) + next.slice(p, next.length - s)
  if (!edited.includes('\n') && !edited.includes('\r')) return diffed
  const c = Math.round(nativeCursor)
  return c >= 0 && c <= next.length ? c : diffed
}
