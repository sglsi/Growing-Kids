// ============================================================
// 登录时「匿名数据 → 正式账号」的迁移表清单（P-059 / D-147）
//
// 为什么单独成文件：过去 auth.service.ts 与 qr-login.service.ts 各写一份
// 4 张表的字面量，两边悄悄漂移；而库里带 user_id 的用户表近 20 张。
// 结果是「登录成功但记忆/复习/文件夹全空」——匿名壳一删，数据永久丢失。
//
// 纳入口径（只增不减、失败不阻断登录）：
//   · 用户直接可见、删了就回不来的业务数据 ⇒ 纳入；
//   · 缓存 / 短期任务 / 标记位 / 全局共享 ⇒ 不纳入，见下方 NOT_MIGRATED。
//   · 原有 4 张表是 CORE：它们失败必须中止迁移并**保留匿名号**；
//     新增表是渐进增强，失败只记日志，不因环境少跑某个 migration 而阻断登录。
// ============================================================

/** 原有核心表：失败＝迁移无效，禁止删除匿名号 */
export const CORE_MIGRATION_TABLES = [
  'subjects',
  'timeline_items',
  'library_docs',
  'documents',
] as const

/** 本次补齐的用户业务表（无唯一键冲突风险，直接 update user_id 即可） */
export const EXTRA_MIGRATION_TABLES = [
  'memories',          // 0006 成长记忆
  'memory_media',      // 0006 记忆图片/录音
  'review_events',     // 0021 复习事件（正式号唯一够格的指标来源）
  'library_folders',   // 0033 资料文件夹
  'document_folders',  // 0037 文档文件夹
  'questions',         // 0009 题库（user_id 可空，直接改挂安全）
  'materials',         // 0009 材料（同上）
] as const

export const MIGRATION_TABLES: readonly string[] = [
  ...CORE_MIGRATION_TABLES,
  ...EXTRA_MIGRATION_TABLES,
]

/**
 * 刻意不迁移（提案 P-059 里逐张说明理由）：
 *   · 主键/唯一键含 user_id，目标号可能已有同名行，直接 update 会撞约束
 *     并让整批迁移失败；它们是配额/标记/缓存，可重建。
 *   · 短期任务 / 临时记录。
 *   · 派生表：按既有约定（备份恢复后重建）随主表重新生成。
 * 做成常量是为了让 M106 C5 能静态锁住，防止后来人「顺手加进去」把登录打挂。
 */
export const NOT_MIGRATED_TABLES = [
  'user_quota',                // 0005 主键 user_id，目标号可能已有
  'question_inline_done',      // 0030 主键 (user_id, source_id)
  'doc_convert_done',          // 0031 主键 (user_id, source_id)
  'netdisk_files',             // 0022 唯一 (user_id, fs_id)
  'answer_cache',              // 0014 唯一键含 user_id，纯缓存
  'async_jobs',                // 0020 短期任务
  'library_ocr_jobs',          // 0039 低峰补索引任务
  'login_tickets',             // 0012 扫码临时票据
  'chat_messages',             // 0007 user_id 可空
  'question_objects',          // 0026 派生，随主表重建
  'question_figures',          // 0028 派生
  'question_inline_figures',   // 0029 派生
] as const

export type MigrationCounts = Record<string, number>

/** 每张表都显式置 0，避免 `migrated[table] += n` 在新增表上得到 NaN */
export function emptyMigrationCounts(): MigrationCounts {
  const counts: MigrationCounts = {}
  for (const t of MIGRATION_TABLES) counts[t] = 0
  return counts
}

/** 核心表失败 ⇒ 不允许删除匿名号（删了就真丢了） */
export function isCoreMigrationTable(table: string): boolean {
  return (CORE_MIGRATION_TABLES as readonly string[]).includes(table)
}
