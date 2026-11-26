-- 一次性修正：把「被 content 引用、但 ref_count = 0」的 blob 提升到 1
--
-- 为什么必须做（2026-11-26）：
--   旧维护任务 releaseSoftDeleted 每晚对软删行反复调 gk_blob_release_many，
--   把一批还在用的 blob 计数减到 0；它同时每次刷新 last_ref_at，
--   所以 04:00 的孤儿回收（ref_count=0 且静止 24h）一直没敢删这些文件。
--   本轮把释放逻辑改成「绑定行真消失」后，刷新停止 ⇒ 24h 内这些图会被当孤儿删掉。
--
-- 只升不降（红线）：ref_count 只能往上提，绝不按「业务表活引用数」重算 ——
--   memory_media 没有 file_hash（不参与引用计数），重算会把记忆里的图抹成 0。
begin;

with used as (
  select jsonb_array_elements_text(coalesce(content->'question_images', '[]'::jsonb)) as k
  from timeline_items where deleted_at is null
  union all
  select f->>'file_key'
  from timeline_items t, jsonb_array_elements(coalesce(t.content->'question_inline_figures', '[]'::jsonb)) f
  where t.deleted_at is null
), u as (
  select distinct k from used where k is not null and k <> ''
)
update blob_objects b
set ref_count = 1,
    last_ref_at = now()
from u
where b.storage_key = u.k
  and b.ref_count = 0
returning left(b.content_hash, 12) as hash12, b.ref_count as new_ref;

commit;
