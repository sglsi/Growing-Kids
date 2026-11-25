-- 0042 周 GC 扫描索引补齐 —— P2-7 / 2026-11-25
-- ---------------------------------------------------------------------------
-- 背景：0040 的四个 GC 函数已经上生产，但扫描条件与现有索引前导列对不上，
--       周 GC 会退化成全表顺序扫。当前数据量小（answer_cache 仅数百行）无感，
--       但 question_objects 已 61 万行、且持续增长，不补索引迟早拖慢周日 06:00
--       的清理窗口，并与备份/演练时段叠在一起。
--
-- 本迁移只加索引，不改任何业务数据、不改 GC 语义、不改用户留存口径。
-- 使用普通 CREATE INDEX（非 CONCURRENTLY），与 migrate.mjs 的事务包装兼容；
-- 表数据量有限，锁表时间可接受。若将来单表到千万级，再单独评估在线建索引。
-- ---------------------------------------------------------------------------

-- 1) answer_cache GC：条件里用的是 (result ->> 'source') + created_at，
--    原 (user_id, created_at) 索引以 user_id 打头，GC 没有 user_id 条件，用不上。
create index if not exists answer_cache_gc_source_time_idx
  on public.answer_cache ((result ->> 'source'), created_at);

-- 2) ocr_results GC：last_hit_at 范围 + hit_count<=1。
--    原 ocr_results_lru_idx 只有 last_hit_at，这里补成复合索引。
create index if not exists ocr_results_gc_lru_idx
  on public.ocr_results (last_hit_at, hit_count);

-- 3) 三张派生表的孤儿 GC：按 (source_type, source_id) 反查源表。
--    question_objects / question_figures 的现有索引都以 user_id 打头；
--    question_inline_figures 只有 (source_id, object_index)，缺 source_type 前导列。
create index if not exists question_objects_gc_source_idx
  on public.question_objects (source_type, source_id);

create index if not exists question_figures_gc_source_idx
  on public.question_figures (source_type, source_id);

create index if not exists question_inline_figures_gc_source_idx
  on public.question_inline_figures (source_type, source_id);

comment on index public.answer_cache_gc_source_time_idx is
  '0040 gk_gc_answer_cache 专用：按 source 表达式 + created_at 范围扫描，替代 user_id 打头索引。';
comment on index public.question_objects_gc_source_idx is
  '0040 gk_gc_orphan_derived 专用：按 (source_type, source_id) 反查源表，无 user_id 条件。';
