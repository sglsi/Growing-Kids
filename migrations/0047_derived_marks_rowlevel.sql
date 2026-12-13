-- 0047 派生表变更标记：语句级 → 行级（0 行 DML 不再误标）+ 周 GC 空跑保护（D-254）
-- ===========================================================================
-- 要解决的问题（2026-12-13 06:36 实证的「假变更」）：
--   0046 用**语句级**触发器（FOR EACH STATEMENT），语义是「执行过这条 DML 就算变」。
--   而 maintenance.service 的 weekly-gc（每周日 06:00）调用 gk_gc_orphan_derived()，
--   里面三条 DELETE **无条件执行**——即便没有孤儿、删除 0 行，语句照样"执行过"
--   ⇒ 标记被刷新 ⇒ 35 分钟后（备份窗口 06:35）的备份判定「派生表变了」
--   ⇒ 白备 466MB / 1086s / 15 分钟 5Mbps 上行（3.34GB files 备份之外再挤带宽）。
--     实证日志：
--       06:00:02 [maintenance][weekly-gc] ... orphan={"question_figures":0,
--                "question_objects":0,"question_inline_figures":0}
--       06:36:27 [backup] 派生表决策：纳入（question_objects 已变更（标记 … → …，last_op=DELETE））
--
-- 修法 C = A + B（思傅 2026-12-13 拍板）：
--   A. 触发器改**行级**（FOR EACH ROW）：只有真的影响到了行才刷新标记。
--      · 0 行 INSERT/UPDATE/DELETE（巡检 SQL、条件不命中的清理、`where 1=0`）⇒ 不刷。
--      · UPDATE 额外加 `WHEN (OLD.* IS DISTINCT FROM NEW.*)`：把行"改成同样的值"
--        也算没变（构建脚本里 self-update、幂等回写很常见）。
--      · TRUNCATE 不支持行级触发器 ⇒ 保留语句级（TRUNCATE 必然意味着全表变）。
--      · 批量灌数据（重建派生表 92 万行）时行级会逐行调用 ⇒ 用**事务级 GUC 短路**：
--        同一事务内每张表只在第一次真正命中时写一次标记，后续行立即 return。
--        （set_config(name, '1', is_local=true) ⇒ commit/rollback 自动清除，
--          不会跨事务残留，也就不会"一次标记永久短路"）
--   B. gk_gc_orphan_derived() 先 count 再删：没有孤儿就**连 DELETE 都不执行**。
--      双保险，且省掉一次对 61 万行表的多余 DELETE 计划开销。
--
-- 为什么不是「让周 GC 自己打标记」：写入派生表的入口不止周 GC（构建脚本、
--   dedupe、mark-meaningless、audit、db-restore 重建、运维手工 SQL），
--   挨个打标必漏，漏掉就变成「该备没备」——比多备一次危险得多。
--
-- 失败语义不变：函数仍 security definer（owner gk_owner、锁 search_path）、**不吞异常**。
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- A. 标记函数改行级语义 + 事务级短路
-- ---------------------------------------------------------------------------
create or replace function public.gk_mark_derived_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- GUC 名带点号 = 合法自定义参数；按表名分开，一个事务里三张表各自只写一次
  v_flag text := 'gk_dcm.' || tg_table_name;
begin
  -- 同一事务内已经写过这张表的标记 ⇒ 直接跳过（批量灌数据的性能关键）
  if coalesce(current_setting(v_flag, true), '0') = '1' then
    return null;
  end if;
  -- is_local = true：事务级，commit/rollback 自动失效
  perform set_config(v_flag, '1', true);

  insert into public.derived_change_marks as m
    (table_name, build_batch, marked_at, last_op, last_by)
  values (
    tg_table_name,
    'trg:' || replace(gen_random_uuid()::text, '-', ''),
    clock_timestamp(),
    tg_op,
    coalesce(current_user, 'unknown')
  )
  on conflict (table_name) do update
    set build_batch = excluded.build_batch,
        marked_at   = excluded.marked_at,
        last_op     = excluded.last_op,
        last_by     = excluded.last_by;

  return null;  -- AFTER 触发器，返回值被忽略
end;
$$;

comment on function public.gk_mark_derived_change() is
  'D-252/D-254：派生表**真正被改动**时刷新 derived_change_marks.build_batch。行级触发器调用（TRUNCATE 走语句级），同一事务内每表只写一次（事务级 GUC 短路）。security definer（owner gk_owner，search_path 已锁），不吞异常。';

-- ---------------------------------------------------------------------------
-- A. 触发器重建：删 0046 的 6 个，建 9 个行级 + 3 个 TRUNCATE 语句级
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['question_objects', 'question_figures', 'question_inline_figures'] loop
    -- 旧：语句级 DML 触发器（0046）
    execute format('drop trigger if exists %I on public.%I', 'trg_derived_chg_' || t, t);

    -- 新：INSERT / DELETE 行级（有行就是变化，不需要 WHEN）
    execute format('drop trigger if exists %I on public.%I', 'trg_derived_chg_ins_' || t, t);
    execute format(
      'create trigger %I after insert on public.%I
         for each row execute function public.gk_mark_derived_change()',
      'trg_derived_chg_ins_' || t, t
    );
    execute format('drop trigger if exists %I on public.%I', 'trg_derived_chg_del_' || t, t);
    execute format(
      'create trigger %I after delete on public.%I
         for each row execute function public.gk_mark_derived_change()',
      'trg_derived_chg_del_' || t, t
    );

    -- 新：UPDATE 行级 + 整行值比较（"改成同样的值"不算变）
    execute format('drop trigger if exists %I on public.%I', 'trg_derived_chg_upd_' || t, t);
    execute format(
      'create trigger %I after update on public.%I
         for each row when (old.* is distinct from new.*)
         execute function public.gk_mark_derived_change()',
      'trg_derived_chg_upd_' || t, t
    );

    -- TRUNCATE：不支持行级，保留语句级（截断必然全变）
    execute format('drop trigger if exists %I on public.%I', 'trg_derived_chg_trunc_' || t, t);
    execute format(
      'create trigger %I after truncate on public.%I
         for each statement execute function public.gk_mark_derived_change()',
      'trg_derived_chg_trunc_' || t, t
    );
  end loop;
end;
$$;

-- ⚠️ 故意**不刷**存量标记：本迁移只换触发器实现，表内容一行没动。
--    标记保持原值 ⇒ 部署后下一次备份直接「跳过派生表」，
--    这正好是本次修复要的效果，也是最好的验证点（看到「跳过」即修复生效）。

-- ---------------------------------------------------------------------------
-- B. 周 GC 空跑保护：没有孤儿就不执行 DELETE
-- ---------------------------------------------------------------------------
create or replace function public.gk_gc_orphan_derived()
returns jsonb
language plpgsql
as $$
declare
  v_need_objects bigint;
  v_need_figures bigint;
  v_need_inline  bigint;
  v_objects      bigint := 0;
  v_figures      bigint := 0;
  v_inline       bigint := 0;
begin
  -- 先数，再决定要不要动手。数到 0 ⇒ 连 DELETE 都不执行
  --（D-254：无条件 DELETE 会让行级触发器之外的任何监控/标记误判「变了」，
  --  也让每周日的备份白备一次 466MB）
  select count(*) into v_need_objects
    from public.question_objects q
   where (q.source_type = 'netdisk'
          and not exists (select 1 from public.netdisk_files n where n.id = q.source_id))
      or (q.source_type = 'library'
          and not exists (select 1 from public.library_docs l where l.id = q.source_id));

  select count(*) into v_need_figures
    from public.question_figures f
   where (f.source_type = 'netdisk'
          and not exists (select 1 from public.netdisk_files n where n.id = f.source_id))
      or (f.source_type = 'library'
          and not exists (select 1 from public.library_docs l where l.id = f.source_id));

  select count(*) into v_need_inline
    from public.question_inline_figures i
   where (i.source_type = 'netdisk'
          and not exists (select 1 from public.netdisk_files n where n.id = i.source_id))
      or (i.source_type = 'library'
          and not exists (select 1 from public.library_docs l where l.id = i.source_id));

  if v_need_objects > 0 then
    delete from public.question_objects q
     where (q.source_type = 'netdisk'
            and not exists (select 1 from public.netdisk_files n where n.id = q.source_id))
        or (q.source_type = 'library'
            and not exists (select 1 from public.library_docs l where l.id = q.source_id));
    get diagnostics v_objects = row_count;
  end if;

  if v_need_figures > 0 then
    delete from public.question_figures f
     where (f.source_type = 'netdisk'
            and not exists (select 1 from public.netdisk_files n where n.id = f.source_id))
        or (f.source_type = 'library'
            and not exists (select 1 from public.library_docs l where l.id = f.source_id));
    get diagnostics v_figures = row_count;
  end if;

  if v_need_inline > 0 then
    delete from public.question_inline_figures i
     where (i.source_type = 'netdisk'
            and not exists (select 1 from public.netdisk_files n where n.id = i.source_id))
        or (i.source_type = 'library'
            and not exists (select 1 from public.library_docs l where l.id = i.source_id));
    get diagnostics v_inline = row_count;
  end if;

  return jsonb_build_object(
    'question_objects', v_objects,
    'question_figures', v_figures,
    'question_inline_figures', v_inline
  );
end;
$$;

comment on function public.gk_gc_orphan_derived() is
  '周级 GC：按 source_type 反查两张源表，清三张派生表里源行已物理删除的孤儿。D-254：先 count 再删，没有孤儿就完全不执行 DELETE（避免 0 行 DML 触发派生表变更标记，让周日备份白备一次）。';

-- ---------------------------------------------------------------------------
-- C. 核对（迁移脚本本身要能在日志里自证）
-- ---------------------------------------------------------------------------
do $$
declare
  v_row   int;
  v_after int;
  v_trunc int;
begin
  -- tgtype 位图：1=ROW / 2=BEFORE / 32=TRUNCATE（16 是 UPDATE 事件位，别拿来判级别）
  select count(*) into v_row from pg_trigger
   where not tgisinternal and tgname like 'trg_derived_chg_%' and (tgtype & 1) = 1;   -- 行级
  select count(*) into v_after from pg_trigger
   where not tgisinternal and tgname like 'trg_derived_chg_%' and (tgtype & 2) = 0;   -- AFTER
  select count(*) into v_trunc from pg_trigger
   where not tgisinternal and tgname like 'trg_derived_chg_trunc_%';                  -- TRUNCATE
  raise notice '0047 触发器核对：行级 % 个（应 9）、AFTER % 个（应 12）、TRUNCATE % 个（应 3）',
    v_row, v_after, v_trunc;
  if v_row <> 9 or v_trunc <> 3 or v_after <> 12 then
    raise exception '0047 触发器数量不符（行级 % / AFTER % / TRUNCATE %）', v_row, v_after, v_trunc;
  end if;
end;
$$;
