-- 0045 清理函数改为 security definer（D-156 补丁 / 2026-11-26）
-- ---------------------------------------------------------------------------
-- 为什么需要这一支：
--   0044 的 gk_purge_soft_deleted 是 invoker 权限函数。生产实测：
--     gk_backup : EXECUTE=true, timeline_items.DELETE=false, memories.DELETE=false
--     gk_owner  : EXECUTE=true, DELETE=true
--   db-backup.mjs 走的是备份角色（gk_backup，选它是为了 BYPASSRLS 能导出全量），
--   于是「备份前清理」会在权限不足处抛错 —— 而那段是 try/catch 只告警，
--   结果就是**清理每天静默跳过、日志看着还正常**。正是 D-154 反复踩的坑型：
--   看着跑了，其实没跑。
--
-- 做法：函数改 security definer（owner = gk_owner），以函数属主身份删行。
--   · 比直接给 gk_backup 六张表的 DELETE 更窄：备份角色只获得「通过这条固定
--     语句删 deleted_at 行」的能力，拿不到任意 DELETE 的能力；
--   · 必须锁 search_path，否则 definer 函数可能被 search_path 劫持到攻击者
--     schema 的同名表上（security definer 的经典坑）。
--
-- 授权收紧：默认 PUBLIC 可执行在 definer 语境下等于「任何角色都能触发删除」，
--   显式 revoke，只留给三个真正的调用方：
--     gk_owner    —— 人工运维 / migrate
--     gk_backup   —— db-backup.mjs 快照前清理
--     service_role —— gk-api 的 03:00 定时任务（MaintenanceService）
--
-- 只读演练仍然安全：p_dry_run=true 时函数在任何权限下都不写数据。
-- ---------------------------------------------------------------------------

alter function public.gk_purge_soft_deleted(integer, boolean) security definer;
alter function public.gk_purge_soft_deleted(integer, boolean) set search_path = public, pg_temp;

revoke all on function public.gk_purge_soft_deleted(integer, boolean) from public;

-- 角色存在性守卫：开发库（Supabase 云）没有 gk_owner / gk_backup 这批自建角色，
-- 直接 grant 会整支迁移失败。生产三个角色齐全，逐个授予。
do $$
declare
  r text;
begin
  foreach r in array array['gk_owner', 'gk_backup', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format(
        'grant execute on function public.gk_purge_soft_deleted(integer, boolean) to %I', r
      );
    end if;
  end loop;
end;
$$;

comment on function public.gk_purge_soft_deleted(integer, boolean) is
  'D-156 软删残留清理：宽限期内软删行先释放 blob 引用再物理删行；宽限期外只删行。p_dry_run=true 只返回清单。0045 起为 security definer（owner gk_owner，search_path 已锁），因为 db-backup 用只有 SELECT 的 gk_backup 角色调用。';
