/**
 * 用户可见术语单一真相源（P-039 / P2 信息架构）
 *
 * 背景：多阶段迭代让同一概念出现过多种叫法——「复习本/收件箱」「不进入导出/已掌握」
 * 「快节奏 2 次/精简 2 次」「文档/资料」。本表只收口**跨页重复、语义稳定**的短标签，
 * 作为单一真相源；各页 import 使用，改一处全局生效，避免同一概念两种叫法。
 *
 * 边界（诚实）：
 * - 不收长说明句（如汇总页开关下的三行说明）——它们嵌在特定上下文，抽离反损可读性；
 * - 不动法务文案（privacy-policy / user-agreement / reference-disclaimer）——有法律效力，
 *   改术语须走政策版本与全员重同意，不属本次呈现层收敛；
 * - 不改变任何业务判定（mastered / in_review_book 口径见 D-112），只统一显示字面。
 */

/** 复习档数（D-112 定名：2 档=精简 2 次 / 5 档=标准 5 次） */
export const STAGE_LABELS = {
  2: '精简 2 次',
  5: '标准 5 次',
} as const

export function stageLabel(stages: number): string {
  return STAGE_LABELS[stages as 2 | 5] || `${stages} 次`
}

/** 核心导航/容器术语 */
export const LABELS = {
  inbox: '收件箱',
  reviewBook: '复习本',
  library: '资料库',
  /** Tab 名（app.config.ts 受配置态限制不能用 import，保留字面值并指向本表） */
  tabReview: '复习本',
  tabDocs: '资料',
} as const
