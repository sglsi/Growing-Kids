/**
 * 批量命名模板（P-063 P3 / D-171）
 *
 * 场景：周末把一叠扫描件/导出件导进资料库，名字是「图片合成_20261127_1830.pdf」
 * 这种机器名，要按「日期-序号」「科目-序号」统一排一遍。逐份改名是纯体力活，
 * 交给模板一次做完，人只确认「模板对不对」。
 *
 * 模板 token（四个，足够覆盖命名习惯）：
 *   {日期} → 2026-11-28（设备本地日）
 *   {序号} → 01、02…（位数按总数自动取最少两位）
 *   {科目} → 该资料的学科名，没有学科写「未分类」
 *   {原名} → 原标题（自动去掉扩展名）
 *
 * 🔴 两条硬约束：
 *  1. **扩展名永远保留**：改名只改基名，`.pdf` / `.docx` 由原名带过来，绝不因模板被吃掉
 *     （吃掉扩展名会让资料再也打不开）。
 *  2. 模板里必须有 `{序号}` 或 `{原名}`：否则 N 份会叫同一个名字，等于把一批资料弄成
 *     无法区分的一坨。由 `templateKeepsUnique()` 判定，UI 上直接禁用提交。
 *
 * 🔴 零依赖：不放 Taro/React import，验证模块（M124）可直接编译真跑格式断言。
 */

export interface BatchNameItem {
  /** 原标题（含扩展名） */
  name: string
  /** 学科名快照；空 / null = 未分类 */
  subjectName?: string | null
}

export interface BatchNameToken {
  token: string
  label: string
  hint: string
}

export const BATCH_NAME_TOKENS: readonly BatchNameToken[] = [
  { token: '{日期}', label: '日期', hint: '2026-11-28' },
  { token: '{序号}', label: '序号', hint: '01、02…' },
  { token: '{科目}', label: '科目', hint: '学科名' },
  { token: '{原名}', label: '原名', hint: '原标题' },
]

/** 默认模板：日期 + 序号（最常用，且天然不重名） */
export const DEFAULT_BATCH_TEMPLATE = '{日期}-{序号}'

/** 基名上限（扩展名另算）；留足余量给「序号」等单位，不逼近后端字段上限 */
const MAX_BASE_LEN = 60

/** 只认文件名末尾 1~6 位字母数字扩展名；「数学 · 12题 · 2026-11-27」这类无扩展名照原样返回 */
export function splitExtension(name: string): { base: string; ext: string } {
  const trimmed = (name || '').trim()
  const m = /^(.+?)(\.[A-Za-z0-9]{1,6})$/.exec(trimmed)
  if (!m) return { base: trimmed, ext: '' }
  return { base: m[1], ext: m[2] }
}

/**
 * 清洗成可安全落库的基名：
 *  - 去掉控制字符；把 `\ / : * ? " < > |` 换成 `-`（这些字符在各端都可能被当路径分隔符）；
 *  - 连续空白压成一个空格；首尾的点和空白去掉（Windows 不允许名字以点/空格结尾）；
 *  - 截到 60 字符，不逼近字段上限。
 */
export function sanitizeNamePart(input: string): string {
  return (input || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, MAX_BASE_LEN)
    .trim()
}

/** 模板是否自带「区分位」：有 {序号} 或 {原名} 才不会让整批同名 */
export function templateKeepsUnique(template: string): boolean {
  return /\{序号\}|\{原名\}/.test(template || '')
}

function localDate(now: Date): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * 生成第 index 份的新名字（含扩展名）。
 * 模板替换后再清洗；如果清完为空（例如模板全是非法字符），退回原名基名，绝不返回空串
 * ——空名字会让列表里出现一行「看不见的资料」。
 */
export function buildBatchName(
  item: BatchNameItem,
  index: number,
  total: number,
  template: string,
  now: Date = new Date(),
): string {
  const { base, ext } = splitExtension(item.name)
  const width = Math.max(2, String(Math.max(total, 1)).length)
  const seq = String(index + 1).padStart(width, '0')
  const subject = (item.subjectName || '').trim() || '未分类'

  const rendered = (template || '')
    .replace(/\{日期\}/g, localDate(now))
    .replace(/\{序号\}/g, seq)
    .replace(/\{科目\}/g, subject)
    .replace(/\{原名\}/g, base)

  const cleaned = sanitizeNamePart(rendered)
  /**
   * 清完只剩分隔符（例如模板写了 `///` → `---`）不算名字：没有字母/数字/符号信息，
   * 整批还会撞成同一个名字。这种情况退回原名，宁可「没改」也不产出 `---.pdf`。
   */
  const usable = (v: string) => /[\p{L}\p{N}\p{S}]/u.test(v)
  const final = usable(cleaned) ? cleaned : (sanitizeNamePart(base) || '未命名')
  return ext ? `${final}${ext}` : final
}

/** 整批生成；顺序即传入顺序（列表顺序），序号从 01 起 */
export function buildBatchNames(
  items: readonly BatchNameItem[],
  template: string,
  now: Date = new Date(),
): string[] {
  return items.map((it, i) => buildBatchName(it, i, items.length, template, now))
}

/** 是否出现重名（用于提交前防错：模板漏了序号/原名时整批同名） */
export function hasDuplicateNames(names: readonly string[]): boolean {
  return new Set(names).size !== names.length
}
