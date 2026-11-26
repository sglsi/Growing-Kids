/**
 * 跨端本地时间解析（D-143 / P-055）。
 *
 * 🔴 为什么不能裸写 `new Date(str)`：
 * 微信 iOS 用的是 JavaScriptCore（WebKit），对 ISO 串的解析比 Android 的
 * Chromium 严格得多。`formatDateTimeLocal()` 产出的 `yyyy-MM-ddTHH:mm`
 * （无秒、无时区）在 Android 能解析，在 iOS 会直接得到 Invalid Date，
 * `.toISOString()` 随即抛 `RangeError: Invalid time value` —— 记忆页
 * 「图片/录音/纯文字」全在最后一步统一报「保存失败」，而安卓一切正常。
 *
 * 这里按数字分量手工构造 Date，两端语义完全一致（都按设备本地时区），
 * 不依赖任何引擎的宽松解析分支。Android 行为不变，iOS 不再踩空。
 */
export class LocalDatetimeError extends Error {
  readonly code = 'BAD_LOCAL_DATETIME'

  constructor(reason: string) {
    super(`本地时间格式不对（${reason}）`)
    this.name = 'LocalDatetimeError'
  }
}

const PTN = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/

/**
 * `yyyy-MM-ddTHH:mm[:ss]` / `yyyy-MM-dd HH:mm[:ss]` → 本地时间 Date。
 * 带时区后缀的完整 ISO（后端返回值）不在本函数职责内，交给调用方 `new Date`。
 */
export function parseLocalDateTime(value: string): Date {
  const m = PTN.exec(String(value || '').trim())
  if (!m) throw new LocalDatetimeError('需要 yyyy-MM-ddTHH:mm 格式')

  const [, ys, mos, ds, hs, mis, ss] = m
  const y = Number(ys), mo = Number(mos), d = Number(ds)
  const h = Number(hs), mi = Number(mis), se = Number(ss || 0)
  // 逐项校验，避免 `2026-02-31` 被 Date 静默滚到 3 月 3 日
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) {
    throw new LocalDatetimeError('月/日/时/分超出范围')
  }
  const out = new Date(y, mo - 1, d, h, mi, se, 0)
  if (
    out.getFullYear() !== y || out.getMonth() !== mo - 1 || out.getDate() !== d ||
    out.getHours() !== h || out.getMinutes() !== mi || out.getSeconds() !== se
  ) {
    throw new LocalDatetimeError('日期不存在')
  }
  return out
}

/** 表单里的本地时间串 → 后端要的 UTC ISO（两端同语义） */
export function localDateTimeToIso(value: string): string {
  return parseLocalDateTime(value).toISOString()
}

/** 本地今天 00:00 的 UTC ISO，给「今天」 calendar-day 筛选使用 */
export function startOfTodayIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).toISOString()
}

/** 统一格式化本地时间（原来散落在 memory 编辑页） */
export function formatDateTimeLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
