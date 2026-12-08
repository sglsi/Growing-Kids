// ============================================================
// 匿名学科 → 正式账号的「合并」迁移（D-230）
//
// ── 为什么不能用一句批量 update ────────────────────────────────────────────
// `subjects` 上有 `UNIQUE (user_id, name)`（生产约束名 `subjects_user_id_name_key`）。
// 匿名号与正式号**几乎必然**有同名学科：注册时会自动建一批**默认学科**
// （语文/数学/英语/物理/化学/生物/历史/地理/道法/生活…），两边名字一字不差。
//
// 于是
//   update subjects set user_id = 目标 where user_id = 匿名
// 在**任何**「先在未登录态用过、之后才登录」的账号上必然撞唯一约束：
// 登录直接 400「数据迁移未完成，原数据已保留，请稍后重新登录重试」，
// 而且每次重试都撞同一行 ⇒ 用户永远登不进去（重试永远不会成功）。
//
// 实测（生产 L3，2026-12-08）：匿名号 3fe5d251 与正式号 cc6d7b10 各有 11 个
// 同名默认学科，`duplicate key value violates unique constraint
// "subjects_user_id_name_key"` 就打在 subjects 这一步。
//
// ── 正确做法（不丢数据、不破引用完整性）────────────────────────────────────
//   · 目标账号**没有**同名学科 → 单行 update 改挂（逐行执行，永不撞键）
//   · 目标账号**已有**同名学科 → 先把引用它的 6 张表改指向目标学科，
//     再删掉匿名那份（默认学科同名同义，删掉不丢信息；先改挂引用 ⇒ 不留悬挂外键）
//     ⚠️ 改挂引用时**不加 user_id 条件**：生产实测存在跨账号脏引用（正式号的行指向
//        匿名号的学科），漏掉它们会被 `ON DELETE SET NULL` 静默清空学科归属。
//
// ⚠️ 调用顺序：必须在其它表 `update user_id` **之前**跑。改挂引用时用
//    `.eq('user_id', anonId)` 圈定匿名号名下的行，先迁了其它表就圈不到了。
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { errText } from '../shared/err-text'

/**
 * 外键指向 `subjects.id` 的表（生产 2026-12-08 实测全量）。
 * 漏一张 ⇒ 删除匿名字科行会撞外键（或留下悬挂引用），所以清单要跟 migrations 对齐。
 */
export const SUBJECT_REF_TABLES = [
  'timeline_items',
  'library_docs',
  'memories',
  'questions',
  'materials',
  'documents',
] as const

export interface SubjectMergeResult {
  /** 真正改挂到目标账号的学科条数（计入登录返回的 migrated.subjects） */
  moved: number
  /** 与目标账号同名、被合并掉的条数（删匿名行 + 引用改挂到目标行） */
  merged: number
  /** 任一行出错 ⇒ 调用方必须保留匿名号（核心表语义） */
  failed: boolean
  /** 出错说明（已格式化，调用方直接打日志；不面客） */
  errors: string[]
}

interface SubjectRow {
  id: string
  name: string
}

/** 表不存在（老环境未跑某 migration）：跳过，不算失败——不能因为缺一张表就让人登不进来 */
function isMissingTable(e: unknown): boolean {
  const o = e as Record<string, unknown> | null
  const code = o && typeof o.code === 'string' ? o.code : ''
  const text = errText(e)
  return code === '42P01' || code === 'PGRST205' || /does not exist|schema cache/i.test(text)
}

/**
 * 把某个匿名号名下的学科合并到正式账号。
 *
 * 幂等：改挂过的行不再匹配匿名号；被合并删掉的行下次查不到。重试只会补没做完的部分。
 */
export async function mergeAnonSubjects(
  client: SupabaseClient,
  targetUserId: string,
  anonId: string,
): Promise<SubjectMergeResult> {
  const out: SubjectMergeResult = { moved: 0, merged: 0, failed: false, errors: [] }

  const { data: anonRows, error: anonErr } = await client
    .from('subjects')
    .select('id, name')
    .eq('user_id', anonId)
  if (anonErr) {
    out.failed = true
    out.errors.push(`查询匿名学科失败（${anonId}）：${errText(anonErr)}`)
    return out
  }
  const rows = (anonRows || []) as SubjectRow[]
  if (!rows.length) return out

  const { data: targetRows, error: targetErr } = await client
    .from('subjects')
    .select('id, name')
    .eq('user_id', targetUserId)
  if (targetErr) {
    out.failed = true
    out.errors.push(`查询目标账号学科失败（${targetUserId}）：${errText(targetErr)}`)
    return out
  }
  const byName = new Map<string, string>()
  for (const r of (targetRows || []) as SubjectRow[]) byName.set(r.name, r.id)

  for (const row of rows) {
    const sameId = byName.get(row.name)

    // ① 目标账号没有同名学科：单行改挂
    if (!sameId) {
      const { data, error } = await client
        .from('subjects')
        .update({ user_id: targetUserId })
        .eq('id', row.id)
        .eq('user_id', anonId)
        .select('id')
      if (error) {
        out.failed = true
        out.errors.push(`改挂学科 ${row.name}（${row.id}）失败：${errText(error)}`)
        continue
      }
      out.moved += (data || []).length
      // 后续匿名号若有同名学科，应合并到刚迁过来的这条上
      byName.set(row.name, row.id)
      continue
    }

    // ② 同名：引用先改挂到目标行，再删匿名那份
    //
    // 🔴 **不加 `.eq('user_id', anonId)`，这是故意的（2026-12-08 实测踩过）**：
    //    生产上存在**跨账号脏引用**——正式号自己的 2 条 timeline_items 竟指向
    //    匿名号的「数学」学科（历史迁移失败留下的）。只按 user_id 圈匿名号的行
    //    会漏掉它们，随后删学科行触发外键 `ON DELETE SET NULL`（生产实测
    //    confdeltype='n'）⇒ **这 2 条记录的学科归属被静默清空**。
    //    `subject_id = row.id` 本身就是强定位（只有一个学科行），
    //    把指向它的行改指向**同名**目标学科 = 学科名不变的最小语义变更；
    //    这里只改 `subject_id` 一个字段，不移动任何行的所有权。
    let refFailed = false
    for (const table of SUBJECT_REF_TABLES) {
      const { error } = await client
        .from(table)
        .update({ subject_id: sameId })
        .eq('subject_id', row.id)
      if (!error) continue
      if (isMissingTable(error)) continue
      refFailed = true
      out.errors.push(`改挂 ${table} 的学科引用失败（${row.id} → ${sameId}）：${errText(error)}`)
    }
    if (refFailed) {
      // 引用没全改挂就删行 ⇒ 外键报错或悬挂引用，宁可保留匿名行让下次重试补齐
      out.failed = true
      continue
    }

    const { data: delData, error: delErr } = await client
      .from('subjects')
      .delete()
      .eq('id', row.id)
      .eq('user_id', anonId)
      .select('id')
    if (delErr) {
      out.failed = true
      out.errors.push(`删除重复学科 ${row.name}（${row.id}）失败：${errText(delErr)}`)
      continue
    }
    if ((delData || []).length) out.merged += 1
  }

  return out
}
