/**
 * 数学符号面板态「自绘文本视图」的纯排版数据（D-357 建立，D-362 改为固定槽位）。
 *
 * 背景：D-355/D-356 在原生 `<textarea>` 上叠一层只读镜像覆盖层，真机证明不可行 ——
 * 原生 textarea 的字体/行高/内边距/折行由微信与各厂商系统决定，两份独立排版必然错位、
 * 边缘漏字、点击命中偏差。D-357 改为**面板态同一时刻只渲染一份文字**：打开面板时原生
 * 输入框让位给自绘视图（`DockPanelEditor`），关闭面板/切回系统键盘立刻换回原生输入框。
 *
 * 🔴 D-362（2026-12-30，模拟器实测定位面板态连续按键卡顿根因）：
 * Taro 的小程序数据模型把子节点**嵌在父节点的 `cn` 数组里**，数组一旦「变长/缩短/换序」
 * （删字符、中间插入、光标节点在字符间挪位），整段祖先数组都要重发 —— 实测面板里
 * 按一次删除/回车/←→ 的 `setData` 负载达 **15.8 KB（整篇文本全部节点重发）**，
 * 连按十几次在真机上排队数秒后一次性刷出（思傅《①》反馈）。
 *
 * 修法（本文件的 `buildPanelCells`）：把「文本 + 光标」摊平成**一个定长的单元格序列** ——
 * 光标本身就是一个单元格（`caret: true`，由视图渲染成品牌色真实色条），不再在字符间插入/移动节点；编辑只改若干格的
 * 文字（`v`，路径寻址、几十字节），单元格数组的长度与顺序保持不变 ⇒ 面板连续按键
 * 每次只有百字节级 `setData`（实测 15.8KB → <1KB）。
 *  - 光标格、空位格都是固定存在的 `<Text>`，⛔ 不新增/删除/挪动子节点；
 *  - 换行就是「内容为 `\n` 的单元格」，整篇文本在同一行内流里自然折行（不再按行切块，
 *    行块数组一变同样会触发整段重发）；
 *  - 仍然**不做任何像素坐标反算**：字符位置全部交给排版引擎自然折行（D-357 纪律）。
 */

/**
 * 光标格字形（D-362）：用 ASCII `|` 而不是 `▏`(U+258F) —— 模拟器实测 `▏` 在缺字时按全角
 * 豆腐块渲染（宽 16px），会把光标后的文字顶开一大截；`|` 在所有系统字体里都窄且必然存在，
 * 再加粗 + 品牌色即为一条跟随文字排版的真实光标竖条。
 */
export const PANEL_CARET_GLYPH = '|'

export interface PanelTextCell {
  /** 单元格实际渲染的文字（空格转不换行空格、制表符展开；光标格为 `PANEL_CARET_GLYPH`） */
  ch: string
  /** 在原文本中的 UTF-16 起始下标（光标格 start === end === 光标锚点；只做点击落点用） */
  start: number
  /** 在原文本中的 UTF-16 结束下标（代理对为 start+2） */
  end: number
  /** 是否光标格 */
  caret: boolean
}

function toDisplayChar(ch: string): string {
  if (ch === ' ') return '\u00A0'
  if (ch === '\t') return '\u00A0\u00A0\u00A0\u00A0'
  return ch
}

/**
 * 把「文本 + 光标锚点」摊平成定长单元格序列（`buildPanelCells` 的输出长度 = 字符数 + 1）。
 *
 * - 按 Unicode 码点切字符（代理对不拆）；`\r\n` / `\r` 归一为单个换行格；
 * - 光标锚点夹到 [0, text.length]；落在代理对 / `\r\n` 中间时吸附到该字符起点（不劈开字符）；
 * - 空格 / 制表符转不换行显示字符（与旧版 `buildPanelLines` 同口径，避免被排版折叠）。
 */
export function buildPanelCells(text: string, pos: number): PanelTextCell[] {
  const src = typeof text === 'string' ? text : ''
  const rawPos = Number.isFinite(pos) ? Math.round(pos) : src.length
  const caretPos = Math.max(0, Math.min(src.length, rawPos))
  const cells: PanelTextCell[] = []
  let caretPlaced = false
  let i = 0
  while (i < src.length) {
    const cp = src.codePointAt(i) as number
    const ch = String.fromCodePoint(cp)
    const len = ch.length
    if (!caretPlaced && caretPos <= i) {
      cells.push({ ch: PANEL_CARET_GLYPH, start: i, end: i, caret: true })
      caretPlaced = true
    }
    if (ch === '\n') {
      cells.push({ ch: '\n', start: i, end: i + 1, caret: false })
      i += 1
      continue
    }
    if (ch === '\r') {
      const isCrlf = src[i + 1] === '\n'
      cells.push({ ch: '\n', start: i, end: i + (isCrlf ? 2 : 1), caret: false })
      i += isCrlf ? 2 : 1
      continue
    }
    cells.push({ ch: toDisplayChar(ch), start: i, end: i + len, caret: false })
    i += len
  }
  if (!caretPlaced) {
    cells.push({ ch: PANEL_CARET_GLYPH, start: src.length, end: src.length, caret: true })
  }
  return cells
}

/**
 * 点击某个字符格时的落点：按触点横坐标相对该字符中线决定落在字符前还是字符后
 * （只做水平比较，不受页面纵向滚动影响）。拿不到坐标时落到字符前。
 */
export function panelTapBoundary(
  tapX: number | undefined,
  left: number | undefined,
  width: number | undefined,
  start: number,
  end: number,
): number {
  if (
    typeof tapX !== 'number' || !Number.isFinite(tapX) ||
    typeof left !== 'number' || !Number.isFinite(left) ||
    typeof width !== 'number' || !Number.isFinite(width) || width <= 0
  ) {
    return start
  }
  return tapX < left + width / 2 ? start : end
}

/* ============================================================================================
 * D-363（2026-12-30，思傅复测 `2026.12.29.11`：iOS 面板态连删/回车仍然卡顿）
 * --------------------------------------------------------------------------------------------
 * D-362 的定长单元格只解决了「子节点数组变长/换序 ⇒ 整段 `cn` 重发」，但**内容仍然是逐字符
 * 平移的**：光标锚点在第 k 个字符上时，删掉一个字符，锚点后面每一个字符格的内容都要往前挪一格
 * ⇒ 一次按键要改 `文本长度 − k` 格（模拟器只量了「光标在文本末尾」那一侧，得到 360~580B，
 * 中间连删/中间回车依旧是 O(n) 路径 + iOS 逐节点重排）。
 *
 * 修法 = **间隙缓冲（gap buffer）**：格池里在光标左右各留一段零宽空位格，编辑只就地填/挖空位：
 *  - 删除：光标前那一格内容改成空位（1 格），光标格不动 ⇒ 后面的字符格**一格都不改**；
 *  - 输入：优先写进光标左侧空位，其次「内容占光标格 + 光标色条右移一格」（≤2 格）；
 *  - ← →：光标色条与相邻格交换内容（2 格）；
 *  - 空位耗尽 / 大跳位（点字、粘贴、外部回填）/ 校验不过 ⇒ 整体重排（一次 O(n)，之后又是 O(1)）；
 *  - 每次 `sync` 都输出「本轮真正变了哪几格」，视图层据此只重建这几格的 React 元素，
 *    其余槽位复用**同一个元素对象** ⇒ Taro 不再逐格 diff、iOS 不再逐节点重排。
 * 渲染语义与 D-362 完全一致（同一格序列、同样的 `|` 光标格、同样的逐字符可点精度），
 * 只是「内容平移」变成「空位滑动」⇒ 每次按键的 setData 从 O(文本长度) 降到 O(1)~O(2)。
 * ========================================================================================== */

/** 空位格渲染内容：空字符串（⛔ 不用 `U+200B`：零宽空格本身是软断行机会，夹在单词中间会造出多余折行） */
export const PANEL_PAD_CELL = ''

/** 格池容量档位（沿用 D-362：只在长过容量时整体扩一档） */
export const CELL_CAPACITY_STEP = 64

/**
 * 光标左右两侧预置空位数：打字/删除优先消耗它，耗尽才整体重排。
 * D-365：下限从 6 提到 64 —— 旧值在 120 字题干上只有 10 个右侧空位，连续插十来个单字符符号
 * 就会耗尽空位触发整池重排（实测 20 次插符号重排 2 次、单帧 setData 18KB），是思傅反馈
 * 「数学符号输入卡得厉害」的直接原因之一。64 个右空位可覆盖连续数十次插符号零重排。
 */
export function panelGapSize(textLen: number): number {
  return Math.max(64, Math.min(128, Math.ceil(textLen / 4)))
}

/** 小于等于该跨度的光标移动按「逐格交换」处理（← → / 连点相邻字）；更大跨度直接整体重排 */
export const CARET_MOVE_LIMIT = 8

/** 单个内容格（不含光标格、不含空位格） */
interface PlanCell {
  ch: string
  start: number
  end: number
}

/** 把文本切成内容格（与 `buildPanelCells` 同一套字符口径：码点不拆、`\r\n` 归一为换行格） */
function planCells(src: string): PlanCell[] {
  const out: PlanCell[] = []
  let i = 0
  while (i < src.length) {
    const cp = src.codePointAt(i) as number
    const ch = String.fromCodePoint(cp)
    if (ch === '\n') {
      out.push({ ch: '\n', start: i, end: i + 1 })
      i += 1
      continue
    }
    if (ch === '\r') {
      const isCrlf = src[i + 1] === '\n'
      out.push({ ch: '\n', start: i, end: i + (isCrlf ? 2 : 1) })
      i += isCrlf ? 2 : 1
      continue
    }
    out.push({ ch: toDisplayChar(ch), start: i, end: i + ch.length })
    i += ch.length
  }
  return out
}

/**
 * 锚点吸附 + 定位：返回「光标格应当落在第几个内容格之前」。
 * 落在代理对 / `\r\n` 内部时吸附到该格末尾（与 `buildPanelCells` 的既有口径一致：
 * 该循环是「`caretPos <= i` 才插光标」，落在字符内部时会插到该字符之后）。
 */
function splitAtPos(plan: PlanCell[], rawPos: number): { pos: number; left: number } {
  let pos = rawPos
  let left = 0
  for (let k = 0; k < plan.length; k += 1) {
    if (pos <= plan[k].start) break
    left = k + 1
    if (pos < plan[k].end) {
      pos = plan[k].end
      break
    }
  }
  return { pos, left }
}

/** 一次 `sync` 的输出（数组是格池本体：只读，下一次 `sync` 之前有效） */
export interface PanelCellView {
  /** 每格渲染内容（`PANEL_PAD_CELL` = 空位，`PANEL_CARET_GLYPH` = 光标格） */
  ch: string[]
  /** 每格对应的原文 UTF-16 起点（空位 = -1；光标格 = 当前锚点） */
  li: number[]
  /** 每格对应的原文 UTF-16 终点（空位/光标格 = 起点） */
  ln: number[]
  /** 光标格下标 */
  caret: number
  /** 本轮内容/样式发生变化的槽位（视图层只重建这些元素） */
  changed: number[]
  /** 本轮是否整体重排（true 时 changed 覆盖全部槽位） */
  rebuilt: boolean
  /** 格池容量（只增不减） */
  capacity: number
  /** 本次同步的文本与锚点（供视图层做点击映射） */
  text: string
  pos: number
}

export interface PanelCellBuffer {
  sync(text: string, pos: number): PanelCellView
  reset(): void
  view(): PanelCellView | null
}

const EMPTY_VIEW: PanelCellView = {
  ch: [],
  li: [],
  ln: [],
  caret: -1,
  changed: [],
  rebuilt: true,
  capacity: 0,
  text: '',
  pos: 0,
}

/**
 * 间隙缓冲格池（D-363）。状态机不变量（`sync` 返回后必然成立，返回前用 `verify()` 兜底）：
 *  - 内容格按原文顺序连续排列（跳过空位格即为全文）；
 *  - 空位格只出现在「光标两侧」与「池尾」，⛔ 不允许夹在两段正文之间造成断行差异；
 *  - 光标格唯一，且其 `li === pos`。
 */
export function createPanelCellBuffer(capacityStep = CELL_CAPACITY_STEP): PanelCellBuffer {
  let ch: string[] = []
  let li: number[] = []
  let ln: number[] = []
  let caretIdx = -1
  /** 光标左侧的「内容格」数量（= 光标落在第 left 个内容格之前） */
  let leftCount = 0
  let capacity = 0
  let prevText = ''
  let prevPos = -1
  let last: PanelCellView | null = null

  /** 只跟踪「渲染内容」变化（逻辑下标 li/ln 每轮重算，不产生 setData 路径） */
  const setCh = (idx: number, content: string, changed: Set<number>) => {
    if (ch[idx] === content) return
    ch[idx] = content
    changed.add(idx)
  }

  /**
   * 光标色条换槽时必须显式标记两格：原文里可能本来就含 `|` 字符，
   * 此时「内容不变但样式变（加粗品牌色）」，只比内容会漏更新（视图层按内容缓存元素）。
   */
  const markCaretMove = (from: number, to: number, changed: Set<number>) => {
    changed.add(from)
    changed.add(to)
  }

  const isPad = (idx: number): boolean => ch[idx] === PANEL_PAD_CELL

  /** 重建整池（结构变化 / 空位耗尽 / 校验失败的兜底） */
  const rebuild = (src: string, plan: PlanCell[], pos: number, left: number): PanelCellView => {
    const gap = panelGapSize(src.length)
    const need = plan.length + 1 + gap * 2
    capacity = Math.max(capacity, Math.ceil(need / capacityStep) * capacityStep)
    ch = new Array<string>(capacity).fill(PANEL_PAD_CELL)
    li = new Array<number>(capacity).fill(-1)
    ln = new Array<number>(capacity).fill(-1)
    for (let k = 0; k < left; k += 1) ch[k] = plan[k].ch
    caretIdx = left + gap
    ch[caretIdx] = PANEL_CARET_GLYPH
    for (let k = left; k < plan.length; k += 1) {
      // 光标格右侧留一段空位（连续打字就地填），内容格从空位之后依次排开
      ch[caretIdx + 1 + gap + (k - left)] = plan[k].ch
    }
    leftCount = left
    const changed = Array.from({ length: capacity }, (_v, i) => i)
    relabel(plan, pos, left)
    last = { ch, li, ln, caret: caretIdx, changed, rebuilt: true, capacity, text: src, pos }
    prevText = src
    prevPos = pos
    return last
  }

  /**
   * 重算每格的原文下标（供点字定位用）**并且**校验格池与目标文本一致：
   * 内容序列必须逐格等于 `plan`，光标格左侧恰好 `left` 个内容格；不一致返回 false ⇒ 整体重排。
   * 逻辑下标随删除会整体位移，但它不参与渲染，重算是零成本的。
   */
  const relabel = (plan: PlanCell[], pos: number, left: number): boolean => {
    if (caretIdx < 0 || caretIdx >= capacity) return false
    if (ch[caretIdx] !== PANEL_CARET_GLYPH) return false
    if (leftCount !== left) return false
    let k = 0
    for (let i = 0; i < capacity; i += 1) {
      if (i === caretIdx) {
        if (k !== left) return false
        li[i] = pos
        ln[i] = pos
        continue
      }
      const c = ch[i]
      if (c === PANEL_PAD_CELL) {
        li[i] = -1
        ln[i] = -1
        continue
      }
      const want = plan[k]
      if (!want || want.ch !== c) return false
      li[i] = want.start
      ln[i] = want.end
      k += 1
    }
    return k === plan.length
  }

  /** 光标右移一格：被越过的那一格内容前移到旧光标位、色条落到该格位（≤2 格，光标后的字符一格不动） */
  const moveCaretRight = (changed: Set<number>): boolean => {
    const from = caretIdx
    let j = from + 1
    while (j < capacity && isPad(j)) j += 1
    if (j >= capacity) return false
    setCh(from, ch[j], changed)
    setCh(j, PANEL_CARET_GLYPH, changed)
    markCaretMove(from, j, changed)
    caretIdx = j
    leftCount += 1
    return true
  }

  /** 光标左移一格：被越过的那一格内容后移到旧光标位、色条落到该格位（≤2 格） */
  const moveCaretLeft = (changed: Set<number>): boolean => {
    const from = caretIdx
    let j = from - 1
    while (j >= 0 && isPad(j)) j -= 1
    if (j < 0) return false
    setCh(from, ch[j], changed)
    setCh(j, PANEL_CARET_GLYPH, changed)
    markCaretMove(from, j, changed)
    caretIdx = j
    leftCount -= 1
    return true
  }

  /**
   * D-365：把一段 `n` 个插入格一次性放进「光标 + 右侧连续空位」区段，光标停在段内第 `caretK` 格之后。
   * 适用于带中间光标标记的公式模板（如 `(\u0001)/(\u0001)`：`n=5, k=1`）与普通单字符输入（`k=n`）。
   *
   * 放置结果（`oldCaret` = 原光标槽位，`newCaret = oldCaret + k`）：
   * ```
   * [原有左空位] [前 k 个插入格] [|] [后 n-k 个插入格] [剩余右空位] [原有右正文…]
   * ```
   * 变化严格限制在连续区间 `[oldCaret, oldCaret + n]` 内（≤ `n + 1` 格），原有左右正文一格不动，
   * 空位仍然只聚成光标左侧一段与右侧一段（不产生夹在两段正文中间的空位孤岛）。
   * ⛔ 所有前置检查在写入前完成：右空位不足直接返回 false（不弄脏池），由调用方兜底重排。
   */
  const insertCellsBlock = (inserted: PlanCell[], caretK: number, changed: Set<number>): boolean => {
    const n = inserted.length
    const k = caretK
    if (n <= 0 || k < 0 || k > n || caretIdx < 0 || ch[caretIdx] !== PANEL_CARET_GLYPH) return false

    /**
     * D-365 连插兜底：若光标紧邻右侧不是空位（上一次插的是中间光标模板，后半截字符紧跟在光标后），
     * 就把光标右侧这一小段连续正文**整体右移 n 格进它的右空位段**，腾出紧邻光标的 n 个空位。
     * 只搬动这紧邻的一小段字符（通常 ≤ 模板长度几格），左侧正文与远端正文一格不动；
     * 右空位段不够吸收时直接返回 false（不写任何槽位），交整体重排兜底。
     */
    if (caretIdx + 1 < capacity && !isPad(caretIdx + 1)) {
      const runStart = caretIdx + 1
      let runEnd = runStart
      while (runEnd < capacity && !isPad(runEnd)) runEnd += 1
      let padRun = 0
      for (let j = runEnd; j < capacity && isPad(j); j += 1) padRun += 1
      if (padRun < n) return false
      // 从高往低写，源槽位尚未被覆盖；再把腾出的前 n 格清为空位
      for (let t = runEnd - 1 + n; t >= runStart + n; t -= 1) setCh(t, ch[t - n], changed)
      for (let t = runStart; t < runStart + n; t += 1) setCh(t, PANEL_PAD_CELL, changed)
    }

    let rightPads = 0
    for (let j = caretIdx + 1; j < capacity && isPad(j); j += 1) rightPads += 1
    if (rightPads < n) return false

    const from = caretIdx
    const to = from + n
    const newCaret = from + k
    for (let i = from; i <= to; i += 1) {
      const rel = i - from
      const want = rel < k
        ? inserted[rel].ch
        : rel === k
          ? PANEL_CARET_GLYPH
          : inserted[rel - 1].ch
      setCh(i, want, changed)
    }
    if (newCaret !== from) markCaretMove(from, newCaret, changed)
    caretIdx = newCaret
    leftCount += k
    return true
  }

  /** 删除光标前最后一个内容格（改成空位；后面的字符一格都不改） */
  const deleteCellBefore = (changed: Set<number>): boolean => {
    let j = caretIdx - 1
    while (j >= 0 && isPad(j)) j -= 1
    if (j < 0) return false
    setCh(j, PANEL_PAD_CELL, changed)
    leftCount -= 1
    return true
  }

  const reset = () => {
    ch = []
    li = []
    ln = []
    caretIdx = -1
    leftCount = 0
    capacity = 0
    prevText = ''
    prevPos = -1
    last = null
  }

  const sync = (text: string, pos: number): PanelCellView => {
    const src = typeof text === 'string' ? text : ''
    if (src.length === 0) {
      reset()
      return EMPTY_VIEW
    }
    const plan = planCells(src)
    const snapped = splitAtPos(plan, Math.max(0, Math.min(src.length, Math.round(Number.isFinite(pos) ? pos : src.length))))
    const { pos: p, left } = snapped
    if (last && last.text === src && last.pos === p) return last

    const changed = new Set<number>()
    if (capacity > 0 && caretIdx >= 0 && prevPos >= 0) {
      /** ① 纯光标移动（文本不变） */
      if (src === prevText) {
        const steps = left - leftCount
        if (Math.abs(steps) <= CARET_MOVE_LIMIT) {
          let ok = true
          for (let s = 0; s < Math.abs(steps); s += 1) {
            ok = steps > 0 ? moveCaretRight(changed) : moveCaretLeft(changed)
            if (!ok) break
          }
          if (ok && relabel(plan, p, left)) {

            return commit(src, p, changed)
          }
        }
      } else if (src.length > prevText.length) {
        /**
         * ② 在光标处插入（面板插符号 / 公式模板 / 连续打字）。
         * D-365 根因修复：旧实现用 `p`（插入后的新光标位）去切插入串，`tailKept = src.slice(p) === prevText.slice(prevPos)`
         * 在「光标标记在片段中间」的公式模板（分数/绝对值/幂/平均数等 17 个模板）上**每次必为 false**
         * ⇒ 每点一下公式模板都整池重排（实测 21/21 重排、每次改 219 格、setData 均值 7.5KB）。
         * 现在按 `prevPos`（插入前锚点）验证纯插入区间 `[prevPos, prevPos + insLen)`，光标 `p` 只决定
         * `|` 落在插入段的哪一格之后（用 `splitAtPos` 吸附到字符格边界，天然防代理对劈开）。
         */
        const insLen = src.length - prevText.length
        const headKept = src.slice(0, prevPos) === prevText.slice(0, prevPos)
        const tailKept = src.slice(prevPos + insLen) === prevText.slice(prevPos)
        if (headKept && tailKept && insLen > 0 && p >= prevPos && p <= prevPos + insLen) {
          const inserted = planCells(src.slice(prevPos, prevPos + insLen))
          const sub = splitAtPos(inserted, p - prevPos)
          if (
            inserted.length > 0 &&
            sub.pos === p - prevPos &&
            insertCellsBlock(inserted, sub.left, changed) &&
            relabel(plan, p, left)
          ) {
            return commit(src, p, changed)
          }
        }
      } else if (src.length < prevText.length) {
        /** ③ 删除光标前的若干格（连删 / 删除代理对） */
        const headKept = src.slice(0, p) === prevText.slice(0, p)
        const tailKept = src.slice(p) === prevText.slice(prevPos)
        if (headKept && tailKept) {
          const removedUnits = prevText.slice(p, prevPos)
          const removedCells = planCells(removedUnits).length
          let ok = removedUnits.length > 0
          for (let n = 0; n < removedCells; n += 1) {
            if (!deleteCellBefore(changed)) {
              ok = false
              break
            }
          }
          if (ok && relabel(plan, p, left)) return commit(src, p, changed)
        }
      }
      /** 结构被兜底路径改坏过（例如插入半途失败）⇒ 用重排覆盖，永远返回正确结果 */
      changed.clear()
    }
    return rebuild(src, plan, p, left)
  }

  /** 快速路径成功后打包视图（changed 升序，视图层只重建这些槽位） */
  const commit = (src: string, p: number, changed: Set<number>): PanelCellView => {
    prevText = src
    prevPos = p
    last = {
      ch,
      li,
      ln,
      caret: caretIdx,
      changed: Array.from(changed).sort((a, b) => a - b),
      rebuilt: false,
      capacity,
      text: src,
      pos: p,
    }
    return last
  }

  return { sync, reset, view: () => last }
}

/** 点字命中测试用的槽位矩形（与 `boundingClientRect` 同口径：相对视口左上角） */
export interface PanelTapRect {
  left?: number
  top?: number
  right?: number
  bottom?: number
  width?: number
  height?: number
}

export interface PanelTapResolveInput {
  /** 触点视口横坐标（clientX）；拿不到时只信候选槽位 */
  tapX?: number
  /** 触点视口纵坐标（clientY）；与 boundingClientRect 同一坐标系 */
  tapY?: number
  /** 由 target.dataset.slot / target.id 解析出的候选槽位（可为 undefined） */
  candidateSlot?: number
  capacity: number
  caret: number
  /** 各槽位在原文中的起止锚点（空位格 li = -1，跳过） */
  li: Array<number | undefined>
  ln: Array<number | undefined>
  /** 全量槽位 selectAll 矩形（顺序 = 槽位下标，长度须等于 capacity） */
  rects?: Array<PanelTapRect | null>
}

export interface PanelTapResolveResult {
  slot: number
  pos: number
}

/**
 * D-364：解析面板一次点按应把光标放到哪个槽位、哪个字符边界。
 *
 * 真机教训（`2026.12.30.2` iOS）：D-363 只靠 `e.target.id` 定位槽位，真机上拿不到匹配 id 时
 * 组件兜底 `onSelectPos(text.length)` ⇒ 点哪儿光标都钉死在文本末尾。
 * 本函数纯数据决策，铁律：
 *  - `target.dataset.slot` / id 候选槽位有效（是内容格或光标格，`li >= 0`）时优先用；
 *  - 否则用**触点视口坐标 (clientX, clientY)** 对照 `selectAll` 实测槽位矩形做二维命中
 *    （先匹配行、再在行内找横向最近槽位，按字符中线算前/后落点；点行尾空白落该行行尾）；
 *  - 两者都拿不到可信结果 ⇒ 返回 `null`（调用方保持原光标不动），**绝不默认落文本末尾**。
 */
export function resolvePanelTapSlot(input: PanelTapResolveInput): PanelTapResolveResult | null {
  const cap = input.capacity
  const li = input.li
  const ln = input.ln
  if (!Number.isInteger(cap) || cap <= 0) return null
  const tapX = typeof input.tapX === 'number' && Number.isFinite(input.tapX) ? input.tapX : undefined
  const tapY = typeof input.tapY === 'number' && Number.isFinite(input.tapY) ? input.tapY : undefined
  const rects = Array.isArray(input.rects) ? input.rects : undefined

  const isContentSlot = (i: number): boolean =>
    Number.isInteger(i) && i >= 0 && i < cap && (li[i] ?? -1) >= 0

  const boundaryAt = (i: number, x: number | undefined): number => {
    const r = rects && rects.length === cap ? rects[i] : null
    const start = li[i] as number
    const end = ln[i] ?? start
    return panelTapBoundary(x, r?.left, r?.width, start, end)
  }

  // ① 直接点中的槽位（dataset.slot / id）：非空位格即可信
  if (typeof input.candidateSlot === 'number' && isContentSlot(input.candidateSlot)) {
    const slot = input.candidateSlot
    return { slot, pos: boundaryAt(slot, tapX) }
  }

  // ② 纯坐标二维命中（e.target 归因失效时的兜底，全部基于实测矩形，零字宽估算）
  if (typeof tapX !== 'number' || typeof tapY !== 'number' || !rects || rects.length !== cap) {
    return null
  }
  interface RowItem { i: number; left: number; right: number; width: number; vDist: number }
  const items: RowItem[] = []
  let bestVDist = Infinity
  for (let i = 0; i < cap; i += 1) {
    if (!isContentSlot(i)) continue
    const r = rects[i]
    if (!r || typeof r.left !== 'number' || !Number.isFinite(r.left)) continue
    if (typeof r.top !== 'number' || !Number.isFinite(r.top)) continue
    const width = typeof r.width === 'number' && Number.isFinite(r.width) ? Math.max(0, r.width) : 0
    const height = typeof r.height === 'number' && Number.isFinite(r.height) ? r.height : 0
    const bottom = typeof r.bottom === 'number' && Number.isFinite(r.bottom) ? r.bottom : r.top + height
    const right = typeof r.right === 'number' && Number.isFinite(r.right) ? r.right : r.left + width
    const vDist = tapY < r.top ? r.top - tapY : tapY > bottom ? tapY - bottom : 0
    items.push({ i, left: r.left, right, width, vDist })
    if (vDist < bestVDist) bestVDist = vDist
  }
  if (items.length === 0 || bestVDist > 28) return null
  const row = items.filter((it) => it.vDist <= bestVDist + 6)
  let best: RowItem | null = null
  let bestHDist = Infinity
  for (const it of row) {
    const hDist = it.width > 0
      ? (tapX < it.left ? it.left - tapX : tapX > it.right ? tapX - it.right : 0)
      : Math.abs(tapX - it.left)
    const better = !best
      || hDist < bestHDist - 0.01
      || (Math.abs(hDist - bestHDist) <= 0.01 && (it.width > 0 && best.width === 0 || (it.width > 0 === best.width > 0 && it.i < best.i)))
    if (better) {
      best = it
      bestHDist = hDist
    }
  }
  if (!best) return null
  return { slot: best.i, pos: boundaryAt(best.i, tapX) }
}
