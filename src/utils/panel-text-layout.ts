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
