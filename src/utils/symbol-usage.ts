/**
 * 常用符号使用频次（P-063 P3 / D-171）
 *
 * 目标：家长改到第三道题时，用的永远是那七八个符号（≤ ≥ △ ∠ ∵ ∴ …），
 * 但符号面板每次打开都停在「常用符号」第一页，得在一屏 50 个里再找一遍。
 * 让程序自己记：插过的符号按次数排序，够 3 个就单开一个「我常用」页签置顶。
 *
 * 为什么不做「手动收藏/排序」：那是让用户自己维护一份清单，
 * 违背「程序能做就做」——插几次它就该知道，不需要用户管。
 *
 * 🔴 零依赖：本体只处理数组，验证模块（M124）可直接真跑；
 *    读写 storage 的胶水在 `src/lib/symbol-usage.ts`，只存本机、不上传、不进数据库。
 */

export interface SymbolUseRecord {
  /** chips 上的显示文字（如「分数」「≤」） */
  label: string
  /** 实际插入的片段（作为唯一键：同一段插入只算一个符号） */
  insert: string
  /** 累计插入次数 */
  count: number
  /** 最近一次插入的时间戳（次数相同时按「最近用过」优先） */
  at: number
}

/** 最多记 40 条，避免长期使用后 storage 无限膨胀 */
export const SYMBOL_USAGE_MAX = 40
/** 至少插过 3 个不同符号才显示「我常用」——少于这个数，置顶页签反而多一次点击 */
export const SYMBOL_FAV_MIN = 3
/** 「我常用」最多摆 12 个，正好四行三列，与既有网格同款 */
export const SYMBOL_FAV_LIMIT = 12

/** 把 storage 里的脏数据洗成可用记录：类型不对、计数非正、缺字段的一律丢弃 */
export function normalizeSymbolUsage(raw: unknown): SymbolUseRecord[] {
  if (!Array.isArray(raw)) return []
  const byInsert = new Map<string, SymbolUseRecord>()
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue
    const r = it as Partial<SymbolUseRecord>
    if (typeof r.insert !== 'string' || !r.insert) continue
    if (typeof r.label !== 'string' || !r.label) continue
    const count = Number(r.count)
    const at = Number(r.at)
    if (!Number.isFinite(count) || count <= 0) continue
    if (!Number.isFinite(at) || at <= 0) continue
    const prev = byInsert.get(r.insert)
    if (!prev || count > prev.count) {
      byInsert.set(r.insert, { label: r.label, insert: r.insert, count, at })
    }
  }
  return Array.from(byInsert.values())
    .sort((a, b) => (b.count - a.count) || (b.at - a.at))
    .slice(0, SYMBOL_USAGE_MAX)
}

/** 记一次插入：已有则次数 +1 并刷新时间，没有则新增；返回新数组（不改入参） */
export function bumpSymbolUsage(
  list: readonly SymbolUseRecord[],
  label: string,
  insert: string,
  now: number,
  max: number = SYMBOL_USAGE_MAX,
): SymbolUseRecord[] {
  const next = list.map((r) => ({ ...r }))
  const hit = next.find((r) => r.insert === insert)
  if (hit) {
    hit.count += 1
    hit.at = now
    // label 以最近一次为准（同一 insert 的显示名可能被改过）
    hit.label = label
  } else {
    next.push({ label, insert, count: 1, at: now })
  }
  return next.sort((a, b) => (b.count - a.count) || (b.at - a.at)).slice(0, max)
}

/**
 * 取「我常用」页签内容：够 SYMBOL_FAV_MIN 个不同符号才返回，否则返回空数组（不显示页签）。
 * 排序＝次数降序，同次数按最近用过的在前。
 */
export function rankSymbolUsage(
  list: readonly SymbolUseRecord[],
  limit: number = SYMBOL_FAV_LIMIT,
  min: number = SYMBOL_FAV_MIN,
): SymbolUseRecord[] {
  if (list.length < min) return []
  return [...list]
    .sort((a, b) => (b.count - a.count) || (b.at - a.at))
    .slice(0, limit)
}
