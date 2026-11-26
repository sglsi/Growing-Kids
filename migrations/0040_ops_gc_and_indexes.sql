-- 0040: 运维 GC 函数 + 冗余索引修正 + 慢查询监控（2026-11-24 数据库审查 P1/P2/P3）
--
-- 背景（审查报告的「缓存只增不减 / 派生表孤儿无人回收 / 部分索引白占空间」三项）：
--   · answer_cache：成功结果永久保留（设计如此），但 source='none' 的失败/零命中缓存
--     只按 ANSWER_CACHE_NEG_TTL_HOURS（默认 12h）在**读取时**判过期，行本身永不删；
--   · ocr_results：引擎版本进 key，逻辑上自然失效，但冷行永不物理删除；
--   · question_objects / question_figures / question_inline_figures：多态来源
--     （source_type='netdisk'/'library'）不做外键，源行删掉后留下孤儿，无回收路径；
--   · 0035 / 0039 两个部分索引把谓词里恒定的列放进键，白占空间、拖慢写入；
--   · 未启用 pg_stat_statements，无定期 ANALYZE，慢查询无从定位。
--
-- 🔴 边界（不许越线）：
--   · 匿名用户 30 天过期、正式用户长期存储由 users.expire_at / maintenance 负责，
--     本迁移**不改任何用户留存口径**；清的只是缓存表和派生表的孤儿行；
--   · 派生表**不加外键**（多态来源无法建单列 FK），改由本迁移的 GC 函数定期反查清理；
--   · ocr_results 是全局共享缓存，只回收「长期未被命中（默认 180 天）且 hit_count<=1」的冷行，
--     不按 user_id 删（它没有 user_id，见 0016 / maintenance.purgeUserData 注释）；
--   · 所有函数幂等，全部可重复执行；GC 删除量与 ANALYZE 调用由 maintenance 周任务记账。

-- ---------------------------------------------------------------------------
-- 1) 失败/零命中答案缓存 GC
--    成功结果默认永久保留（CACHE_PERSIST_DAYS=0），只有显式设置正数时才按天回收。
--    created_at 在 upsert 冲突时不更新（见 answer-search.service.ts:233-251），
--    故它就是该缓存行的写入时间，可作为 TTL 基准。
-- ---------------------------------------------------------------------------
create or replace function public.gk_gc_answer_cache(
  p_neg_hours integer default 12,
  p_pos_days  integer default 0
) returns bigint
language plpgsql
as $$
declare
  v_deleted bigint;
begin
  delete from public.answer_cache
   where (coalesce(result ->> 'source', '') = 'none'
          and created_at < now() - make_interval(hours => greatest(p_neg_hours, 1)))
      or (coalesce(result ->> 'source', '') <> 'none'
          and p_pos_days > 0
          and created_at < now() - make_interval(days => p_pos_days));
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.gk_gc_answer_cache(integer, integer) is
  '周级 GC：清 source=none 的过期失败缓存；成功缓存仅当 p_pos_days>0 时按天回收（0=永久，默认）。';

-- ---------------------------------------------------------------------------
-- 2) OCR 结果缓存 GC（只清冷行，引擎版本升级后旧版本自然不再命中）
-- ---------------------------------------------------------------------------
create or replace function public.gk_gc_ocr_cache(p_idle_days integer default 180)
returns bigint
language plpgsql
as $$
declare
  v_deleted bigint;
begin
  delete from public.ocr_results
   where last_hit_at < now() - make_interval(days => greatest(p_idle_days, 30))
     and hit_count <= 1;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.gk_gc_ocr_cache(integer) is
  '周级 GC：回收长期未命中且几乎无人用的 ocr_results 冷行（跨用户共享缓存，不按 user_id 删）。';

-- ---------------------------------------------------------------------------
-- 3) 派生表孤儿回收
--    source_type 是多态的（两张源表），不能建单个 FK；这里按 source_type 分支反查。
--    只删「源行物理不存在」的孤儿；软删（deleted_at 非空）的源行仍在，保守保留。
-- ---------------------------------------------------------------------------
create or replace function public.gk_gc_orphan_derived()
returns jsonb
language plpgsql
as $$
declare
  v_objects bigint;
  v_figures bigint;
  v_inline  bigint;
begin
  delete from public.question_objects q
   where (q.source_type = 'netdisk'
          and not exists (select 1 from public.netdisk_files n where n.id = q.source_id))
      or (q.source_type = 'library'
          and not exists (select 1 from public.library_docs l where l.id = q.source_id));
  get diagnostics v_objects = row_count;

  delete from public.question_figures f
   where (f.source_type = 'netdisk'
          and not exists (select 1 from public.netdisk_files n where n.id = f.source_id))
      or (f.source_type = 'library'
          and not exists (select 1 from public.library_docs l where l.id = f.source_id));
  get diagnostics v_figures = row_count;

  delete from public.question_inline_figures i
   where (i.source_type = 'netdisk'
          and not exists (select 1 from public.netdisk_files n where n.id = i.source_id))
      or (i.source_type = 'library'
          and not exists (select 1 from public.library_docs l where l.id = i.source_id));
  get diagnostics v_inline = row_count;

  return jsonb_build_object(
    'question_objects', v_objects,
    'question_figures', v_figures,
    'question_inline_figures', v_inline
  );
end;
$$;

comment on function public.gk_gc_orphan_derived() is
  '周级 GC：按 source_type 反查两张源表，清三张派生表里源行已物理删除的孤儿。';

-- ---------------------------------------------------------------------------
-- 4) 定期 ANALYZE（大表统计信息不过期）
--    ANALYZE 只更新统计信息，不改业务数据；与 VACUUM 不同，可在事务/函数内执行。
-- ---------------------------------------------------------------------------
create or replace function public.gk_weekly_analyze()
returns void
language plpgsql
as $$
begin
  analyze public.question_objects;
  analyze public.question_figures;
  analyze public.question_inline_figures;
  analyze public.answer_cache;
  analyze public.ocr_results;
  analyze public.timeline_items;
  analyze public.library_docs;
end;
$$;

comment on function public.gk_weekly_analyze() is
  '周级维护：刷新大表统计信息，配合 pg_stat_statements 定位慢查询。';

-- ---------------------------------------------------------------------------
-- 4b) blob 引用批量释放（P2 N+1 修复）
--     原路径：循环里每个 hash 先 find 再 CAS update（2 次往返），50 张图 = 100 次。
--     现在一次 UPDATE...FROM 完成同样的 CAS 语义（只更新 ref_count 仍等于旧值的行），
--     返回 hash → { remaining, shouldDelete } 映射；并发未命中的 hash 不返回，
--     调用方按「未释放」处理，与单条 release() 的失败语义一致（安全方向：不删文件）。
-- ---------------------------------------------------------------------------
create or replace function public.gk_blob_release_many(p_hashes text[])
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
begin
  with target as (
    select content_hash, ref_count
      from public.blob_objects
     where content_hash = any(p_hashes)
  ),
  updated as (
    update public.blob_objects b
       set ref_count = greatest(0, t.ref_count - 1),
           last_ref_at = now()
      from target t
     where b.content_hash = t.content_hash
       and b.ref_count = t.ref_count
    returning b.content_hash, b.ref_count
  )
  select coalesce(
           jsonb_object_agg(
             content_hash,
             jsonb_build_object('remaining', ref_count, 'shouldDelete', ref_count = 0)
           ),
           '{}'::jsonb
         )
    into v_result
    from updated;
  return v_result;
end;
$$;

comment on function public.gk_blob_release_many(text[]) is
  '批量 CAS 减引用：一次往返完成 N 个 blob 的 release，返回 hash→{remaining,shouldDelete}。';

-- ---------------------------------------------------------------------------
-- 5) 冗余部分索引修正
--    0035: (user_id, review_paused) where review_paused=true —— 第二列在谓词里恒定；
--    0039: (status, created_at)   where status='pending'   —— 第一列在谓词里恒定。
--    缩列后索引体积更小、写入更快，查询能力不变（谓词已把恒定列钉死）。
-- ---------------------------------------------------------------------------
drop index if exists public.timeline_items_user_paused_idx;
create index if not exists timeline_items_user_paused_idx
  on public.timeline_items (user_id)
  where review_paused = true and deleted_at is null;

drop index if exists public.library_ocr_jobs_pending_idx;
create index if not exists library_ocr_jobs_pending_idx
  on public.library_ocr_jobs (created_at)
  where status = 'pending';

-- 复核结论（questions 为 per-user 表，见 0009 的 user_id 列）：
-- 主列表固定 .eq('user_id') + .order('recognized_at', desc)，旧索引 questions_subject_created_idx
-- 以 subject_id 打头、且排序用的是 created_at 而非 recognized_at，命中不了该查询。
-- 保留旧索引（全局按学科统计仍有用），新增与真实查询对齐的复合索引。
create index if not exists questions_user_recognized_idx
  on public.questions (user_id, recognized_at desc);

-- ---------------------------------------------------------------------------
-- 6) pg_stat_statements（需 shared_preload_libraries 已含该扩展并重启过实例）
--    自建库可执行；托管库若无 superuser 会抛权限错，这里用异常捕获降级为 NOTICE，
--    绝不因监控扩展让迁移失败。
-- ---------------------------------------------------------------------------
do $$
declare
  v_ok boolean := false;
begin
  -- ⚠️ 读 shared_preload_libraries 需要超级用户/被授权角色；业务角色会抛 42501。
  --    这里必须内层捕获：否则整段迁移 abort（2026-11-24 生产首跑即栽在这）。
  begin
    v_ok := coalesce(current_setting('shared_preload_libraries', true), '') like '%pg_stat_statements%';
  exception when others then
    v_ok := false;
  end;

  if not v_ok then
    raise notice '[0040] 无法确认 pg_stat_statements 预加载（权限不足或未启用），跳过；请由 DBA 在 postgresql.conf 启用后手动 create extension';
    return;
  end if;

  begin
    execute 'create extension if not exists pg_stat_statements';
    raise notice '[0040] pg_stat_statements 已就绪';
  exception when others then
    raise notice '[0040] pg_stat_statements 建扩展失败（不影响业务）：%', sqlerrm;
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7) 回滚口径（历史迁移不改文件内容，避免破坏 schema_migrations.checksum）
--    0013: alter table documents/library_docs alter column mime_type type varchar(128)
--      回滚前必须先确认无超长值：
--        select count(*) from documents where length(mime_type) > 64;  -- 必须为 0
--        select count(*) from library_docs where length(mime_type) > 64; -- 必须为 0
--      再执行：alter table ... alter column mime_type type varchar(64);
--    0038: 政治→道法 的回滚必须带 NOT EXISTS，避免把用户自建「政治」撞成重名：
--        update subjects s set name = '政治'
--         where s.name = '道法'
--           and not exists (select 1 from subjects t
--                            where t.user_id = s.user_id and t.name = '政治');
-- ---------------------------------------------------------------------------
