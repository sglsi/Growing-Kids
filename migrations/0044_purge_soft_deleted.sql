-- 0044 软删残留统一清理（D-156 / 2026-11-26）
-- ---------------------------------------------------------------------------
-- 背景（思傅 2026-11-26 指令原文）：
--   「项目中应该没有删除后再恢复的功能，既然用户选择删除，那就从库里真正删除，
--     或者在每天备份的时候统一进行清理，完成后再备份。」
--
-- 落地分两半：
--   1) 应用层（timeline / library / documents / memories / 两类 folder）已改为**物理删除**，
--      用户点删除即真删，不再留 deleted_at 标记（见各 service 的 remove/removeMany）；
--   2) 历史遗留的 deleted_at 行由本函数每天在**备份之前**统一清掉，
--      保证「备份里不含垃圾数据、恢复出来就是干净库」。
--
-- 为什么做成 SQL 函数而不是 Node 逻辑：
--   ① 备份脚本 db-backup.mjs 走裸 pg（不依赖 server/dist，dist 缺失/过期也能备份），
--      删除与释放必须一条路径，否则「app 里一套、脚本里一套」迟早漂移；
--   ② 一次事务内完成「释放引用 → 删行」，堵住两个中间态：
--      · 行删了引用没释放 ⇒ 文件永泄漏（ref_count 永远 ≥1，回收不到）；
--      · 释放了行没删 / 释放两次 ⇒ ref_count 虚低 ⇒ 别人还在用的图被当孤儿删掉。
--
-- 🔴 释放规则（本函数最容易写错的地方）：
--   只对「宽限期内的软删行」释放引用，宽限期外的一律**只删行、不释放**。
--   原因：旧的 03:00 任务 releaseSoftDeleted 每天对 deleted_at < now()-7d 的行重复
--   调用 gk_blob_release_many（它没有「已释放」标记），同一行被减过很多次
--   （ref_count 在 0 处被 greatest() 夹住）。若这里再释放一次，正常行会二次减计数，
--   与别人共享同一内容的条目可能因此被判归零而删文件。宽限期内的行没被扫到过，
--   释放一次才是正确的「补释放」。
--
-- 🔴 幂等：删完即行不存在，第二天扫到 0 行、集合为空，天然不重复释放。
--    宽限期默认 7 天，仅作为「历史遗留行的兜底窗口」，不是「误删恢复窗口」
--    —— 本项目没有回收站，用户主动删除在应用层已经是真删。
--
-- 表不存在时跳过（to_regclass 守卫）：开发库常常只跑了部分迁移，
-- 不能让「备份前清理」因为少一张表就整段失败（生产六张表齐全）。
--
-- 只读演练：select public.gk_purge_soft_deleted(7, true);
--           返回各表待删行数与待释放指纹数，不动任何数据。
-- ---------------------------------------------------------------------------

create or replace function public.gk_purge_soft_deleted(
  p_grace_days integer default 7,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
as $$
declare
  v_grace_days integer := greatest(0, coalesce(p_grace_days, 7));
  v_cutoff     timestamptz := now() - make_interval(days => greatest(0, coalesce(p_grace_days, 7)));
  -- 有 file_hash、参与 blob 引用计数的三张表
  v_hash_tables text[] := array['timeline_items', 'library_docs', 'documents'];
  -- 全部需要清行的表（顺序无关：folder 的 on delete set null 只影响活行）
  v_all_tables  text[] := array[
    'timeline_items', 'library_docs', 'documents', 'memories', 'library_folders', 'document_folders'
  ];
  v_hashes     text[] := '{}';
  v_part       text[];
  v_skipped    text[] := '{}';
  v_released   integer := 0;
  v_rows       jsonb := '{}'::jsonb;
  v_n          bigint;
  t            text;
begin
  -- 1) 收集「宽限期内软删行」的内容指纹（这些行的引用尚未被释放过）
  foreach t in array v_hash_tables loop
    if to_regclass('public.' || t) is null then
      v_skipped := v_skipped || t;
      continue;
    end if;
    execute format(
      'select coalesce(array_agg(distinct file_hash), ''{}'')
         from public.%I
        where deleted_at is not null and deleted_at >= $1 and file_hash is not null', t
    ) into v_part using v_cutoff;
    v_hashes := v_hashes || coalesce(v_part, '{}');
  end loop;
  select coalesce(array_agg(distinct h), '{}') into v_hashes from unnest(v_hashes) as h;

  -- 2) 只读演练：给出清单，绝不改数据
  if coalesce(p_dry_run, false) then
    foreach t in array v_all_tables loop
      if to_regclass('public.' || t) is null then
        v_skipped := v_skipped || t;
        continue;
      end if;
      execute format('select count(*) from public.%I where deleted_at is not null', t) into v_n;
      v_rows := v_rows || jsonb_build_object(t, v_n);
    end loop;
    return jsonb_build_object(
      'dryRun', true,
      'graceDays', v_grace_days,
      'cutoff', v_cutoff,
      'rowsToDelete', v_rows,
      'hashesToRelease', coalesce(array_length(v_hashes, 1), 0),
      'skippedTables', to_jsonb(v_skipped)
    );
  end if;

  -- 3) 先释放引用（此时行还在，出错可直接重跑；释放失败也只多删行少释放=保守方向）
  if coalesce(array_length(v_hashes, 1), 0) > 0 then
    perform public.gk_blob_release_many(v_hashes);
    v_released := array_length(v_hashes, 1);
  end if;

  -- 4) 再物理删行。级联说明：
  --    timeline_items  → review_events（on delete cascade，复习历史随题一起走）
  --    library_docs    → library_ocr_index / library_ocr_jobs（cascade）
  --    memories        → memory_media（cascade，文件层无 file_hash，不参与引用计数）
  --    library_folders / document_folders → 子级 parent_id / 资料 folder_id 由
  --      `on delete set null` 自动落到根目录（软删行即将消失，无需再提升）
  --    派生表 question_objects / question_figures / question_inline_figures 是多态来源、
  --    无外键，行消失后由周日 06:00 的 gk_gc_orphan_derived 回收（0040）。
  foreach t in array v_all_tables loop
    if to_regclass('public.' || t) is null then
      v_skipped := v_skipped || t;
      continue;
    end if;
    execute format('delete from public.%I where deleted_at is not null', t);
    get diagnostics v_n = row_count;
    v_rows := v_rows || jsonb_build_object(t, v_n);
  end loop;

  return jsonb_build_object(
    'dryRun', false,
    'graceDays', v_grace_days,
    'cutoff', v_cutoff,
    'rowsDeleted', v_rows,
    'hashesReleased', v_released,
    'skippedTables', to_jsonb(v_skipped)
  );
end;
$$;

comment on function public.gk_purge_soft_deleted(integer, boolean) is
  'D-156 软删残留清理：宽限期内软删行先释放 blob 引用再物理删行；宽限期外只删行（引用早已被旧的每日任务重复释放过）。p_dry_run=true 只返回清单。生产六张表齐全，开发库缺表自动跳过。';
