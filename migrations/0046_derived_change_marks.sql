-- 0046 派生表变更标记：把「派生表要不要纳入本次备份」从 O(N) 全量扫描降为 O(1)
-- ===========================================================================
-- 要解决的问题（D-252，2026-12-12 生产连续备份失败）：
--   db-backup.mjs 的 decideDerived() 为了判断「三张派生表是否变化」，每次备份都
--   把三张表**全量读一遍算加法多重集摘要**：
--     question_objects 61.5 万行 / 1255MB + question_inline_figures 27.3 万行 +
--     question_figures 3.2 万行，实测单页（order by ctid limit 2000）3.45s、
--     读 800MB（ctid 顺序扫描，不是索引），整步历史耗时 144~190 秒。
--   而备份连接（lib/gk-env.mjs#pgConfig）带 statement_timeout=120000，撞上
--   gk-libocr 低峰 OCR 窗口（22:00–06:00）的 IO 争抢 ⇒ 单语句被 PG 取消
--   ⇒ 整次备份 failed（12-12 04:27 实证）。等于「判断要不要备份」比备份本身还贵。
--
-- 做法：把「有没有变」变成一个**由数据库自己维护的表**。
--   三张派生表都属于「只能由构建脚本 / 恢复重建写入」的派生数据，因此可以挂
--   **语句级触发器**：任何 insert/update/delete/truncate 都刷新该表的 build_batch。
--   备份侧只读三行（毫秒级）比对 build_batch 是否与上次备份时一致。
--
--   为什么用触发器而不是「让构建脚本自己打标记」：
--     写入派生表的入口不止构建脚本 —— 还有 question-objects-dedupe.mjs、
--     question-objects-mark-meaningless.mjs、audit-question-figures.mjs、
--     db-restore.mjs 的重建，以及运维手工 SQL。挨个改脚本必然漏，而漏掉的那个
--     入口会让备份**静默沿用旧快照**（D-154 反复踩的「看着跑了，其实没跑」坑型）。
--     触发器挂在表上，任何写入路径都逃不掉，包括手工 SQL。
--
--   ⛔ 不能只用 count(*) 判「没变」：内容变而行数不变（update 改正文/图形）会漏判，
--      那会让备份里的派生表变旧、manifest 却写「一致」。本迁移的判据是
--      **build_batch 变化**（写入即变），count(*) 只做交叉校验（行数对不上也纳入），
--      方向始终是保守的「多备一次」。
--
-- 失败语义：触发器函数是 security definer（owner=gk_owner，锁 search_path），
--   不接受任何调用者的权限差异；函数内**不吞异常** —— 标记写不进去就让写入失败，
--   因为「静默漏标记 ⇒ 备份跳过 ⇒ 恢复时用的是旧派生表」比构建脚本报错危险得多。
--
-- 授权：marks 表不给 PUBLIC；只读给 gk_backup（db-backup 用只读角色），
--   写由 definer 函数完成，故调用者不需要 INSERT/UPDATE 权限。
-- ===========================================================================

-- ① 标记表：三行，按表名一列一行
create table if not exists public.derived_change_marks (
  table_name  text        primary key,
  build_batch text        not null,
  marked_at   timestamptz not null default now(),
  last_op     text        not null,
  last_by     text
);

comment on table public.derived_change_marks is
  'D-252：三张派生表的写入变更标记。任何对派生表的 insert/update/delete/truncate 由语句级触发器刷新 build_batch；db-backup 只读这张表判断是否需要重新纳入派生表备份（O(1)），不再全量扫描。';
comment on column public.derived_change_marks.build_batch is
  '每次写入刷新为新批次号；与 DERIVED-SNAPSHOT.json 里记录的批次一致即视为「自上次含派生表的备份以来未改动」。';

-- ② 基线行：迁移即生成，避免「部署后第一次备份因为缺标记而白备一次」
insert into public.derived_change_marks (table_name, build_batch, marked_at, last_op, last_by)
values
  ('question_objects',        'init:0046', now(), 'INIT', 'migration:0046'),
  ('question_figures',        'init:0046', now(), 'INIT', 'migration:0046'),
  ('question_inline_figures', 'init:0046', now(), 'INIT', 'migration:0046')
on conflict (table_name) do nothing;

-- ③ 触发器函数（语句级：一条语句刷一次，61 万行分页灌入也只刷 ~300 次）
create or replace function public.gk_mark_derived_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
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
  'D-252：派生表写入即刷新 derived_change_marks.build_batch。语句级触发器，security definer（owner gk_owner，search_path 已锁）。不吞异常：标记写失败要让写入失败，否则备份会静默沿用旧快照。';

revoke all on function public.gk_mark_derived_change() from public;

-- ④ 三张派生表各挂两个触发器（DML 一个、TRUNCATE 一个；TRUNCATE 不触发 DML 触发器）
do $$
declare
  t text;
begin
  foreach t in array array['question_objects', 'question_figures', 'question_inline_figures'] loop
    execute format('drop trigger if exists %I on public.%I', 'trg_derived_chg_' || t, t);
    execute format(
      'create trigger %I after insert or update or delete on public.%I
         for each statement execute function public.gk_mark_derived_change()',
      'trg_derived_chg_' || t, t
    );

    execute format('drop trigger if exists %I on public.%I', 'trg_derived_chg_trunc_' || t, t);
    execute format(
      'create trigger %I after truncate on public.%I
         for each statement execute function public.gk_mark_derived_change()',
      'trg_derived_chg_trunc_' || t, t
    );
  end loop;
end;
$$;

-- ⑤ 授权：marks 只读给备份角色与业务角色；PUBLIC 一律不给。
--    角色存在性守卫（开发库没有这批自建角色，直接 grant 会让整支迁移失败）。
revoke all on table public.derived_change_marks from public;

do $$
declare
  r text;
begin
  foreach r in array array['gk_owner', 'gk_backup', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('grant select on table public.derived_change_marks to %I', r);
    end if;
  end loop;
end;
$$;
