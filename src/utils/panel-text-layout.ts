/**
 * 数学符号面板态「自绘文本视图」的纯排版数据（D-357）。
 *
 * 背景：D-355/D-356 在原生 `<textarea>` 上叠一层只读镜像覆盖层，真机证明不可行 ——
 * 原生 textarea 的字体/行高/内边距/折行由微信与各厂商系统决定，两份独立排版必然错位、
 * 边缘漏字、点击命中偏差。D-357 改为**面板态同一时刻只渲染一份文字**：打开面板时原生
 * 输入框让位给自绘视图（`DockPanelEditor`），关闭面板/切回系统键盘立刻换回原生输入框。
 *
 * 本文件只做「文本 → 行/字符 token」与「光标槽位 / 点击落点」的纯函数计算，
 * 不做任何像素坐标反算（字符位置全部交给排版引擎自然折行）。
 */

export interface PanelTextChar {
  /** 实际渲染的字符（空格转不换行空格，避免被折叠；制表符展开为 4 个不换行空格） */
  ch: string
  /** 在原文本中的 UTF-16 起始下标（用于把点击落点回写为文本锚点） */
  start: number
  /** 在原文本中的 UTF-16 结束下标（代理对为 start+2） */
  end: number
}

export interface PanelTextLine {
  index: number
  /** 本行首字符在原文中的下标 */
  start: number
  /** 本行换行符所在下标（最后一行 = 文本长度）；光标落在换行符前即本行末尾 */
  end: number
  chars: PanelTextChar[]
}

function toDisplayChar(ch: string): string {
  if (ch === ' ') return '\u00A0'
  if (ch === '\t') return '\u00A0\u00A0\u00A0\u00A0'
  return ch
}

/** 按 `\n` / `\r\n` / `\r` 切行，再按 Unicode 码点切字符 token（代理对不拆） */
export function buildPanelLines(text: string): PanelTextLine[] {
  const src = typeof text === 'string' ? text : ''
  const lines: PanelTextLine[] = []
  let lineStart = 0
  let chars: PanelTextChar[] = []
  let i = 0
  while (i < src.length) {
    const cp = src.codePointAt(i) as number
    const ch = String.fromCodePoint(cp)
    const len = ch.length
    if (ch === '\n') {
      lines.push({ index: lines.length, start: lineStart, end: i, chars })
      chars = []
      i += len
      lineStart = i
      continue
    }
    if (ch === '\r') {
      if (src[i + 1] === '\n') {
        // \r\n：跳过 \r，由后面的 \n 收行（end 取 \n 下标，保持原文下标一致）
        i += len
        continue
      }
      lines.push({ index: lines.length, start: lineStart, end: i, chars })
      chars = []
      i += len
      lineStart = i
      continue
    }
    chars.push({ ch: toDisplayChar(ch), start: i, end: i + len })
    i += len
  }
  lines.push({ index: lines.length, start: lineStart, end: src.length, chars })
  return lines
}

/**
 * 光标锚点 `pos`（原文 UTF-16 下标）落在哪一行、该行第几个字符 token 之前。
 * `charIndex === line.chars.length` 表示画在该行末尾。
 */
export function panelCaretSlot(
  lines: PanelTextLine[],
  pos: number,
): { line: number; charIndex: number } {
  if (!lines.length) return { line: 0, charIndex: 0 }
  const p = Math.round(Number.isFinite(pos) ? pos : 0)
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li]
    if (p <= line.end || li === lines.length - 1) {
      let ci = 0
      while (ci < line.chars.length && line.chars[ci].start < p) ci += 1
      return { line: li, charIndex: ci }
    }
  }
  const last = lines.length - 1
  return { line: last, charIndex: lines[last].chars.length }
}

/**
 * 点击某个字符 token 时的落点：按触点横坐标相对该字符中线决定落在字符前还是字符后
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
