/**
 * 符号面板与系统键盘「交替停靠」（D-351）的纯函数核心（零 React / 零 Taro 依赖，供门禁真跑）。
 *
 * ## 为什么要有这一层（思傅 2026-12-28 真机反馈与 12-06 D-223~D-225 历史教训）
 *
 * D-350 让 iOS 插符号保留「每次 `focus:true→false(20ms)→true` 边沿」：
 * 连点 20 次以上后，微信 iOS 原生的「重聚焦光标回开头/末尾」缺陷按概率累积命中，
 * 同时失焦迟到回声与未登记的 20ms deliver 定时器互踩 ⇒ 键盘随机收放、光标随机跳首/尾。
 *
 * 本模块支撑的解法：
 *  - 符号面板固定在屏幕底部、占键盘原来的位置与高度（`fixed; bottom:0`），与系统键盘**交替**出现；
 *  - 面板期间输入框保持**失焦**，插入与 ← → 只做**纯字符串拼接 + JS 锚点位置推进**：
 *    不碰 `focus`、不发 `cursor` 属性、不设任何 setTimeout、不调 `reveal` 滚屏。
 *    因此连插多少次都不会触发原生「重聚焦光标回开头/末尾」，安卓也不会出现「只改 cursor 原生忽略」；
 *  - 光标看不见的问题由「光标上下文预览条」（`formatCursorContext`）解决；
 *  - 切回系统键盘时**只做一次**失焦→聚焦（由调用方 `caret.focusAt` 同批 `value+cursor`），
 *    或用户直接点文本框走原生点击定位（面板同时立即关闭，绝不盖住键盘）。
 */

/** 模板光标停留位标记（U+0001，唯一真源；`use-symbol-insert.ts` 从这里再导出） */
export const CURSOR_MARK = '\u0001'

/** 把模板片段拆成「纯文本」与「光标相对落点」；无标记时光标落在片段末尾 */
export function parseSymbolSnippet(snippet: string): { plain: string; caretOffset: number } {
  const marker = snippet.indexOf(CURSOR_MARK)
  const plain = snippet.split(CURSOR_MARK).join('')
  return { plain, caretOffset: marker >= 0 ? marker : plain.length }
}

/** 把位置夹取到 [0, len] 的整数 */
export function clampDockPos(pos: number, len: number): number {
  const safeLen = Math.max(0, Math.round(len || 0))
  const p = Number.isFinite(pos) ? Math.round(pos) : safeLen
  return Math.max(0, Math.min(safeLen, p))
}

/**
 * 在指定位置插入一个符号/模板片段（纯函数，不读事件、不读定时器）。
 * 返回新文本与插入后的光标位置（模板有 U+0001 时落在标记处，否则片段末尾）。
 */
export function applySnippetAt(
  cur: string,
  pos: number,
  snippet: string,
): { next: string; caretPos: number } {
  const p = clampDockPos(pos, cur.length)
  const { plain, caretOffset } = parseSymbolSnippet(snippet)
  const next = cur.slice(0, p) + plain + cur.slice(p)
  return { next, caretPos: clampDockPos(p + caretOffset, next.length) }
}

/** 面板态 ← → 单字符移动（夹取边界；到顶/到底不越界） */
export function nudgeDockPos(pos: number, dir: -1 | 1, len: number): number {
  return clampDockPos(clampDockPos(pos, len) + dir, len)
}

/**
 * 光标位置上下文预览（面板期原生光标不显示时，给用户确定性的位置反馈）：
 * 取光标前 `span` 个字与后 `span` 个字；截断处加 `…`，换行替换为 `⏎` 保证单行显示。
 */
export function formatCursorContext(
  text: string,
  pos: number,
  span = 12,
): { before: string; after: string; pos: number } {
  const p = clampDockPos(pos, text.length)
  const cleanSpan = Math.max(2, Math.round(span))
  const rawBefore = text.slice(0, p)
  const rawAfter = text.slice(p)
  const beforeSlice = rawBefore.slice(Math.max(0, rawBefore.length - cleanSpan))
  const afterSlice = rawAfter.slice(0, cleanSpan)
  const before = (rawBefore.length > cleanSpan ? '…' : '') + beforeSlice.replace(/\n/g, '⏎')
  const after = afterSlice.replace(/\n/g, '⏎') + (rawAfter.length > cleanSpan ? '…' : '')
  return { before, after, pos: p }
}

/** 默认面板高度（首次尚未测到真实键盘高时兜底；实测后一律用最近真实键盘高） */
export const DEFAULT_DOCK_PANEL_HEIGHT = 320

/** 面板高度夹取：跟随真实键盘高度，异常值（过小/过大）夹到安全区间 */
export function clampDockPanelHeight(h: number): number {
  const n = Number(h)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_DOCK_PANEL_HEIGHT
  return Math.max(220, Math.min(440, Math.round(n)))
}

/** D-353：删除光标前一个码点（不劈开 emoji 代理对），返回新文本与新光标位置 */
export function deleteBefore(text: string, pos: number): { next: string; caretPos: number } {
  const safe = clampDockPos(pos, text.length)
  if (safe <= 0) return { next: text, caretPos: 0 }
  let start = safe - 1
  const code = text.charCodeAt(start)
  if (code >= 0xdc00 && code <= 0xdfff && start > 0) {
    const hi = text.charCodeAt(start - 1)
    if (hi >= 0xd800 && hi <= 0xdbff) start -= 1
  }
  return { next: text.slice(0, start) + text.slice(safe), caretPos: start }
}

export type KeyboardEditOp = 'left' | 'right' | 'delete' | 'newline'

/**
 * D-353 / D-354：键盘态固定栏 ← / → / 删除 / 回车 的有序操作批次结算（纯函数）。
 * 用真实失焦位置 `basePos`（`blur.detail.cursor`）作基准，按点击先后顺序依次移动或删除，
 * 连点多次合并成一次结算 ⇒ 只回焦一次、顺序不乱、边界夹取准确。
 */
export function applyKeyboardOps(text: string, basePos: number, ops: KeyboardEditOp[]): { next: string; caretPos: number } {
  let cur = text
  let p = clampDockPos(basePos, cur.length)
  for (const op of ops) {
    if (op === 'left') {
      p = nudgeDockPos(p, -1, cur.length)
    } else if (op === 'right') {
      p = nudgeDockPos(p, 1, cur.length)
    } else if (op === 'newline') {
      cur = cur.slice(0, p) + '\n' + cur.slice(p)
      p += 1
    } else {
      const r = deleteBefore(cur, p)
      cur = r.next
      p = r.caretPos
    }
  }
  return { next: cur, caretPos: p }
}
