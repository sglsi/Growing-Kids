-- P1-2 收尾：删除 anon / authenticated 角色（2026-11-26）
-- ---------------------------------------------------------------------------
-- ⚠️ 必须由 **superuser** 执行（迁移账号 gk_owner 无成员管理权限）：
--    ssh ubuntu@42.192.36.120
--    sudo -u postgres psql -d gk -v ON_ERROR_STOP=1 -f /opt/gk/server/scripts/drop-public-api-roles.sql
--
-- 前置：迁移 0043 已应用（游客授权已收回）、PostgREST 已切到 gk_rest_anon 并验证。
-- 顺序不可颠倒，否则 postgrest 因 db-anon-role 不存在而启动失败。
--
-- 本脚本幂等：角色不存在时全部跳过。

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    -- REVOKE 成员身份需要 ADMIN OPTION，只有 superuser 稳定可行
    REVOKE anon FROM authenticator, postgres;
    DROP OWNED BY anon;   -- 连带收回该库内残留授权；取证显示不拥有任何对象
    DROP ROLE anon;
    RAISE NOTICE 'anon 已删除';
  ELSE
    RAISE NOTICE 'anon 不存在，跳过';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE authenticated FROM authenticator, postgres;
    DROP OWNED BY authenticated;
    DROP ROLE authenticated;
    RAISE NOTICE 'authenticated 已删除';
  ELSE
    RAISE NOTICE 'authenticated 不存在，跳过';
  END IF;
END
$$;

-- 核验：以下两条都应返回 0 行
-- SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated');
-- SELECT grantee FROM information_schema.role_table_grants WHERE grantee IN ('anon','authenticated');
