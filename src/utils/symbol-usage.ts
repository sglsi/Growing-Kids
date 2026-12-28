/**
 * 常用符号使用频次（P-063 P3 / D-171）
 *
 * 目标：家长改到第三道题时，用的永远是那七八个符号（≤ ≥ △ ∠ ∵ ∴ …），
 * 但符号面板每次打开都停在「常用符号」第一页，得在一屏 50 个里再找一遍。
 * 让程序自己记：插过的符号按次数排序，插过 1 个就单开「我常用」页签置顶。
 *
 * 🔴 阈值为什么是 1（思傅 2026-11-28 明确）：原来的 3 是怕「只有一个符号也单独开页签」太空，
 *    但真到用的时候，哪怕只插过一个「≤」，下次直接点它就是省事——空不空是观感，
 *    找不到才是成本。四个固定页签一个没动，多的只是最前面这一格。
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
/**
 * 插过 1 个不同符号就显示「我常用」（原为 3，D-172 按思傅要求下调）。
 * 固定四页签保持不变，这一格只在最前面追加；不想用可以不点，不占路径。
 */
export const SYMBOL_FAV_MIN = 1
/** 「我常用」最多摆 12 个，正好四行三列，与既有网格同款 */
export const SYMBOL_FAV_LIMIT = 12

/**
 * 把 storage 里的脏数据洗成可用记录：类型不对、计数非正、缺字段的一律丢弃。
 *
 * 🔴 D-351（思傅 2026-12-28：「我常用中公式模板同一内容如分数/平均数多次重复出现」）：
 * 唯一键由 `insert` 改为 **`label`（显示名）**。
 * 旧版按 `insert` 去重：D-240 把模板标记从 `|` 改成 U+0001 后，本机缓存里同时存在
 * 同叫「分数」但 `insert` 分别为 `(|)/(|)` 与 `(\u0001)/(\u0001)` 的旧记录与新记录，
 * 渲染时按 label 取最新模板 ⇒ 一排多个同名「分数」（且 React key 重复）。
 * 合并口径：同 label 合并为一条，`count` 取较大值、`at` 取最近时间、`insert` 取较新记录的值
 * （展示层 `latestInsert` 还会再按当前符号表对齐一次 insert）。
 */
export function normalizeSymbolUsage(raw: unknown): SymbolUseRecord[] {
  if (!Array.isArray(raw)) return []
  const byLabel = new Map<string, SymbolUseRecord>()
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue
    const r = it as Partial<SymbolUseRecord>
    if (typeof r.insert !== 'string' || !r.insert) continue
    if (typeof r.label !== 'string' || !r.label) continue
    const count = Number(r.count)
    const at = Number(r.at)
    if (!Number.isFinite(count) || count <= 0) continue
    if (!Number.isFinite(at) || at <= 0) continue
    const prev = byLabel.get(r.label)
    if (!prev) {
      byLabel.set(r.label, { label: r.label, insert: r.insert, count, at })
    } else {
      byLabel.set(r.label, {
        label: r.label,
        // 保留较新记录（at 更大）的 insert；时间相同取当前遍历项
        insert: at >= prev.at ? r.insert : prev.insert,
        count: Math.max(prev.count, count),
        at: Math.max(prev.at, at),
      })
    }
  }
  return Array.from(byLabel.values())
    .sort((a, b) => (b.count - a.count) || (b.at - a.at))
    .slice(0, SYMBOL_USAGE_MAX)
}

/** 记一次插入：同 label 则次数 +1 并刷新时间与最新 insert，没有则新增；返回新数组（不改入参） */
export function bumpSymbolUsage(
  list: readonly SymbolUseRecord[],
  label: string,
  insert: string,
  now: number,
  max: number = SYMBOL_USAGE_MAX,
): SymbolUseRecord[] {
  const next = normalizeSymbolUsage(list).map((r) => ({ ...r }))
  const hit = next.find((r) => r.label === label)
  if (hit) {
    hit.count += 1
    hit.at = now
    hit.insert = insert
  } else {
    next.push({ label, insert, count: 1, at: now })
  }
  return next.sort((a, b) => (b.count - a.count) || (b.at - a.at)).slice(0, max)
}

/**
 * 取「我常用」页签内容：够 SYMBOL_FAV_MIN 个不同符号才返回，否则返回空数组（不显示页签）。
 * 排序＝次数降序，同次数按最近用过的在前；先经 `normalizeSymbolUsage` 保证 label 唯一。
 */
export function rankSymbolUsage(
  list: readonly SymbolUseRecord[],
  limit: number = SYMBOL_FAV_LIMIT,
  min: number = SYMBOL_FAV_MIN,
): SymbolUseRecord[] {
  const clean = normalizeSymbolUsage(list)
  if (clean.length < min) return []
  return clean
    .sort((a, b) => (b.count - a.count) || (b.at - a.at))
    .slice(0, limit)
}
