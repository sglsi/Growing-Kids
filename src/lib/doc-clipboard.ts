/**
 * P-042：文档编辑的应用内剪贴板（单槽、会话内有效）。
 *
 * 🔴 为什么不用系统剪贴板：微信读不到（无 getClipboardData），且图文无法解析回富文本。
 *    这里只做应用内一次复制一次粘贴：后一次复制覆盖前一次，页面离开即失效（不持久化，
 *    避免跨会话的状态与隐私泄漏）。
 *
 * 粒度（思傅 2026-11-21 拍板）：整段落复制 + 粘贴插到当前光标处。
 *   - text：整段纯文本，粘贴时用 use-caret 的 position() 插到光标所在位置；
 *   - image：临时图片 storage key，粘贴作为新图片段落追加。
 */

export type ClipItem =
  | { kind: 'text'; text: string; at: number }
  | { kind: 'image'; key: string; at: number }

/** 复制入参（联合类型不能用 Omit，故显式列出两种） */
export type ClipInput =
  | { kind: 'text'; text: string }
  | { kind: 'image'; key: string }

let slot: ClipItem | null = null

export function copyToClipboard(item: ClipInput): void {
  slot = { ...item, at: Date.now() }
}

export function peekClipboard(): ClipItem | null {
  return slot
}

export function takeClipboard(): ClipItem | null {
  const v = slot
  slot = null
  return v
}

export function clearClipboard(): void {
  slot = null
}
