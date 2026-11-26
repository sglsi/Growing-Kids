-- ============================================================
-- 0038 学科更名：政治 → 道法（D-130 · 思傅 2026-11-21 拍板）
-- ------------------------------------------------------------
-- 背景：`subjects` 的默认学科名一直是「政治」，但初中阶段对应的国家课程名是
--       「道德与法治」，教材/考试/家长日常都叫「道法」。孩子对着「政治」找自己
--       的科目时对不上号，属于用词与课标脱节，不是内容问题。
--
-- 范围（严格限定在「名字」这一列）：
--   · 只改 `subjects.name`；`id` / `user_id` / `color` / `sort_order` 一律不动
--     ⇒ timeline / documents / library_docs 里的 `subject_id` 外键全部继续有效，
--        题目、资料、导出成品的归属不会因为改名而失联。
--   · 新用户的默认学科由 `server/src/subjects/subjects.types.ts` 的 DEFAULT_SUBJECTS
--     给出（同一版本已改为「道法」）；本迁移负责**存量用户**那 68 行。
--
-- 幂等与安全：
--   · `WHERE name = '政治'` ⇒ 重复执行为 0 行；
--   · 若某用户自己已建过「道法」，改名会撞 `unique(user_id, name)` ⇒ 用 NOT EXISTS 跳过，
--     宁可保留该用户的「政治」也不让整个迁移失败（迁移失败会回滚全部、且难定位到具体用户）。
--   · 回滚：`UPDATE subjects SET name = '政治' WHERE name = '道法';`（同样加 NOT EXISTS 保护）。
-- ============================================================

update subjects s
   set name = '道法'
 where s.name = '政治'
   and not exists (
     select 1 from subjects t
      where t.user_id = s.user_id
        and t.name = '道法'
   );
