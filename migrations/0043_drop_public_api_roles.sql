-- 0043：撤销 Supabase 模板遗留游客角色的授权（P1-2，2026-11-26）
-- ---------------------------------------------------------------------------
-- 背景（生产只读取证，详见 docs/reports/P1-P2-整改方案与评估-20261125.md §1.1）：
--   · anon / authenticated 各持 29 张表全部 7 项权限；28 张表仅 1 张开 RLS；
--   · PostgREST 配置 db-anon-role=anon，Caddy 把 /rest/v1/* 反代到公网；
--   · 应用侧全走 service_role，全仓无 anonKey 调用点 ⇒ 收权不打断业务。
--
-- 🔴 本迁移由 migrate.mjs 以 gk_owner 执行（非超级用户），因此**只收权、不 DROP ROLE**。
--    删除角色需 superuser，另见 server/scripts/drop-public-api-roles.sql，
--    由生产 `sudo -u postgres psql -d gk -f ...` 执行。
--
-- 🔴 执行前置（不可颠倒，否则 postgrest 启动失败）：
--   1. CREATE ROLE gk_rest_anon NOLOGIN;
--   2. /etc/postgrest/gk.conf: db-anon-role = "gk_rest_anon"，systemctl restart postgrest
--   3. 验证匿名 /rest/v1/* 为 401/403、/api/health 200、登录/资料库正常
--   4. 才应用本迁移，最后再删角色。
--
-- 事务中执行；任一语句失败整体回滚。

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gk_rest_anon') THEN
    RAISE EXCEPTION '前置条件未满足：gk_rest_anon 不存在。请先把 PostgREST db-anon-role 切到零权限角色并重启，再应用 0043。';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    -- 默认特权：否则以后新建表又把游客加回来。
    -- 只处理 gk_owner —— 当前执行角色；migrator 的默认特权由
    -- server/scripts/setup-migrator-role.sql 在 migrator 身份下单独维护。
    ALTER DEFAULT PRIVILEGES FOR ROLE gk_owner IN SCHEMA public
      REVOKE ALL ON TABLES FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES FOR ROLE gk_owner IN SCHEMA public
      REVOKE ALL ON SEQUENCES FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES FOR ROLE gk_owner IN SCHEMA public
      REVOKE EXECUTE ON ROUTINES FROM anon, authenticated;

    -- 现存对象授权；gk_owner 是这些表的属主，收权不需要 superuser。
    REVOKE ALL ON ALL TABLES     IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES  IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS  IN SCHEMA public FROM anon, authenticated;
  END IF;
END
$$;
