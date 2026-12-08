// ============================================================
// 错误详情统一格式化（P2-3 / D-230 共用）
//
// PostgREST 的错误不是 `Error` 实例，只取 `.message` 会得到空串；
// 而 `subjects_user_id_name_key` 这类约束名只看 `.message` 也不完整。
// 收敛成一处，避免「登录迁移」与「扫码迁移」各写一份、口径慢慢漂移（P-059 教训）。
// ============================================================

export function errText(e: unknown): string {
  if (e == null) return ''
  if (typeof e === 'string') return e
  if (e instanceof Error) return e.message || e.name
  if (typeof e === 'object') {
    const o = e as Record<string, unknown>
    const parts = [o.message, o.code, o.details, o.hint]
      .filter((v) => v != null && v !== '')
      .map(String)
    if (parts.length) return parts.join(' ')
  }
  return String(e)
}
