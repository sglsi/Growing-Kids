// ============================================================
// 关键词检索归一化与 PostgREST or 过滤串构造（D-334）
// 位置：server/src/shared/search-keyword.ts
//
// 背景（思傅 2026-12-26 反馈「一次函数」搜不到已存题目）：
//   题目文本多来自 OCR/整卷识别，常见形近字误识：
//     「一」被识成「—」(U+2014 破折号) / 「－」(全角减号) / 「-」/「–」…
//     「十」↔「+」、「1」↔「l/I」、「0」↔「O/〇」、「x」↔「×」。
//   生产实证：题目 4f7cc397… 的 question 与 ocr_text 存的是「—次函数」，
//   用户照屏幕输入「一次函数」→ ilike 字面不命中 ⇒ 搜索 0 条。
//
// 口径：
//   1. 纯函数、零依赖：可离线跑门禁，不碰 Supabase / Nest。
//   2. 查询侧「形近字变体展开」，不改库、不改判定层、不建迁移；
//      单字符替换优先（覆盖绝大多数场景），变体总数受子句上限约束。
//   3. PostgREST `.or()` 的语法字符（逗号、半/全角括号）安全化为通配符 %，
//      避免关键词里带 `,` / `(` / `)` 时把 or 列表截断导致 500 或漏查；
//      通配符 `*` / `_` 与引号/反斜杠剔除，避免放大命中面。
//   4. 空关键词（或清理后为空）返回 undefined ⇒ 调用方不得加任何过滤。
// ============================================================

/** 形近字分组：同组内任一字符可替换为同组其它字符（大小写不敏感由 ilike 保证） */
const CONFUSABLE_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  // 破折号 / 连字符 / 减号 ↔ 汉字「一」
  ['一', '—', '－', '-', '–', '−', '―', '─'],
  // 汉字「十」↔ 加号
  ['十', '+', '＋'],
  // 数字 0 ↔ 字母 O / 汉字〇 / 全角
  ['0', 'O', 'o', 'Ｏ', '０', '〇'],
  // 数字 1 ↔ 小写 l / 大写 I / 全角
  ['1', 'l', 'I', '１'],
  // 变量 x ↔ 乘号 ×
  ['x', 'X', '×', '✕'],
]

const GROUP_OF: Map<string, ReadonlyArray<string>> = (() => {
  const map = new Map<string, ReadonlyArray<string>>()
  for (const g of CONFUSABLE_GROUPS) for (const ch of g) if (!map.has(ch)) map.set(ch, g)
  return map
})()

/** 每份检索最多拼的 or 子句数（太多会拉长 URL 并拖慢 PostgREST 解析） */
export const MAX_OR_CLAUSES = 60
/** 默认最多展开的变体数（字段多时会按子句上限自动再收紧） */
export const DEFAULT_MAX_VARIANTS = 8
/**
 * QA24-BUG-01：清理后关键词的最大长度（按 Unicode 码点计）。
 * 根因：超长关键词（如 5000 字）经「字段 × 变体」展开会把 PostgREST `.or()` 查询串
 * 撑爆，导致 `GET /api/timeline?keyword=` 返回 500。清理后按码点截断到 200，
 * 既覆盖用户可能输入的任意正常检索词，又把 or 串长度控制在解析安全范围内。
 */
export const MAX_KEYWORD_LENGTH = 200
/** QA24-BUG-01：单条 `.or()` 过滤串的字符预算（长词 × 多形近字变体 × 多字段时按此收紧变体数） */
export const MAX_OR_FILTER_CHARS = 6000

/**
 * 清理用户输入的关键词：
 *  - 换行/制表统统化成一个空格（避免把多行粘贴成搜索）
 *  - 逗号、括号 → `%`：PostgREST or 列表的语法字符若原样进入会截断表达式；
 *    换成通配符后「(1)」仍能命中「（1）」这类全/半角差异
 *  - 引号、反斜杠、`*`、`_` 剔除（不给用户意外放大 wildcard）
 *  - 首尾空白去掉
 */
export function sanitizeSearchKeyword(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[,，()（）]/g, '%')
    .replace(/["\\*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  // 只输入标点/% 时清理后全是通配符：若照发 `%` 会匹配全表，按空关键词处理
  if (!cleaned || /^%+$/.test(cleaned)) return ''
  // QA24-BUG-01：按码点截断，避免代理对/emoji 被从中间劈开；截断后去尾空白并再判一次全通配符
  const chars = Array.from(cleaned)
  if (chars.length > MAX_KEYWORD_LENGTH) {
    const capped = chars.slice(0, MAX_KEYWORD_LENGTH).join('').trim()
    return !capped || /^%+$/.test(capped) ? '' : capped
  }
  return cleaned
}

/**
 * 把形近字分组里的字符展开成候选变体（返回 [原词, 单字替换…, 双字组合…]）。
 * 规则：
 *  - 第一个永远是清理后的原词；
 *  - 第一轮只替换一个位置（保证「一次函数」→「—次函数」这类核心修复在任何上限下都生效）；
 *  - 第二轮再补双位置组合，直到达到 maxVariants；
 *  - 若原词含空格，额外补「去掉全部空格」的变体（OCR 常把词断行）。
 */
export function expandSearchKeywordVariants(
  raw: string | undefined | null,
  maxVariants: number = DEFAULT_MAX_VARIANTS,
): string[] {
  const base = sanitizeSearchKeyword(raw)
  if (!base) return []
  const limit = Math.max(1, Math.floor(maxVariants))
  const chars = Array.from(base)
  const altPos: Array<{ pos: number; alts: string[] }> = []
  for (let i = 0; i < chars.length; i += 1) {
    const group = GROUP_OF.get(chars[i])
    if (!group) continue
    const alts = group.filter((c) => c !== chars[i])
    if (alts.length) altPos.push({ pos: i, alts })
  }

  const out: string[] = [base]
  const seen = new Set<string>([base])
  const push = (s: string) => {
    if (!s || seen.has(s) || out.length >= limit) return
    seen.add(s)
    out.push(s)
  }

  // 第一轮：单字符形近替换
  for (const ap of altPos) {
    for (const alt of ap.alts) {
      if (out.length >= limit) break
      const arr = chars.slice()
      arr[ap.pos] = alt
      push(arr.join(''))
    }
  }
  // 第二轮：双字符组合（仅在上限仍有余量时）
  if (out.length < limit && altPos.length >= 2) {
    for (let p = 0; p < altPos.length && out.length < limit; p += 1) {
      for (let q = p + 1; q < altPos.length && out.length < limit; q += 1) {
        for (const a of altPos[p].alts) {
          for (const b of altPos[q].alts) {
            if (out.length >= limit) break
            const arr = chars.slice()
            arr[altPos[p].pos] = a
            arr[altPos[q].pos] = b
            push(arr.join(''))
          }
        }
      }
    }
  }
  // 去空白变体（中文 OCR 断行场景）
  if (/\s/.test(base) && out.length < limit) push(base.replace(/\s+/g, ''))
  return out
}

export interface KeywordOrOptions {
  /** 最多展开几个变体（仍受 maxClauses 约束） */
  maxVariants?: number
  /** 最多拼多少条 or 子句，默认 60 */
  maxClauses?: number
}

/**
 * 为若干文本列构造 PostgREST `.or()` 过滤串：
 *   `<field1>.ilike.%<v1>%,<field2>.ilike.%<v1>%,…,<field1>.ilike.%<v2>%,…`
 * 关键词清理后为空时返回 undefined（调用方不得 `.or(undefined)`）。
 */
export function buildKeywordOrFilter(
  fields: ReadonlyArray<string>,
  raw: string | undefined | null,
  opts: KeywordOrOptions = {},
): string | undefined {
  if (!fields.length) return undefined
  const maxClauses = Math.max(1, Math.floor(opts.maxClauses ?? MAX_OR_CLAUSES))
  let variantCap = Math.min(
    Math.max(1, Math.floor(opts.maxVariants ?? DEFAULT_MAX_VARIANTS)),
    Math.max(1, Math.floor(maxClauses / fields.length)),
  )
  // QA24-BUG-01：即使关键词已截断到 200 字，若同时含大量形近字，10 字段 × 多变体仍可能
  // 把 or 串撑到 PostgREST 解析上限。按「每变体约 200 字 + 字段前缀」估算并收紧变体数。
  const baseLen = sanitizeSearchKeyword(raw).length
  if (baseLen > 0) {
    // 每条子句 = `${field}.ilike.%${variant}%`，前缀约 field.length + 9 字符
    const fieldOverhead = fields.reduce((sum, f) => sum + f.length + 9, 0)
    const perVariantChars = fieldOverhead + fields.length * baseLen
    const byChars = Math.max(1, Math.floor(MAX_OR_FILTER_CHARS / perVariantChars))
    variantCap = Math.min(variantCap, byChars)
  }
  const variants = expandSearchKeywordVariants(raw, variantCap)
  if (!variants.length) return undefined
  const clauses: string[] = []
  for (const v of variants) {
    for (const f of fields) clauses.push(`${f}.ilike.%${v}%`)
  }
  return clauses.join(',')
}
