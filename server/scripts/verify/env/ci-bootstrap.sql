-- ============================================================
-- CI 接口契约测试库角色初始化（自起隔离栈，D-248 / QA-15 §2.9）
-- ------------------------------------------------------------
-- 用途：GitHub Actions `api-core` 作业在 postgres:17 服务容器上
--       重建与生产 gk 等价的角色拓扑，使接口套件无需任何外部密钥
--       即可跑在真实 PostgreSQL + PostgREST 上。
--
-- 执行：以 postgres superuser 在空库 gk_qa 上执行一次，
--       必须在 `node scripts/migrate.mjs` 之前。
--
-- 🔴 本文件所有口令都是 CI 一次性测试容器的固定公开值，库随作业销毁；
--    ⛔ 不得把生产口令、生产 jwt-secret 写进本文件或 workflow。
-- 🔴 角色名与权限对齐生产（生产拓扑见 docs/design/GK-ADD-05、
--    decision-log D-248 / D-230）：
--    · gk_owner      迁移执行者（public schema 对象属主）
--    · authenticator PostgREST 连接角色，可 SET ROLE 到 service_role / gk_rest_anon
--    · gk_rest_anon  零权限匿名角色（PostgREST db-anon-role）
--    · service_role  应用侧全部读写权限（BYPASSRLS，JWT role=service_role）
--    · gk_backup     只读备份角色（BYPASSRLS，0045/0046/0047 守卫需要存在）
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gk_owner') THEN
    CREATE ROLE gk_owner LOGIN PASSWORD 'ci_owner_pwd' NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    CREATE ROLE authenticator LOGIN PASSWORD 'ci_auth_pwd' NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gk_rest_anon') THEN
    CREATE ROLE gk_rest_anon NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gk_backup') THEN
    CREATE ROLE gk_backup LOGIN PASSWORD 'ci_backup_pwd' BYPASSRLS;
  END IF;
END
$$;

-- authenticator 通过 JWT 的 role claim 切换身份；对齐生产角色成员关系
GRANT gk_rest_anon, service_role TO authenticator;
GRANT pg_read_all_data TO gk_backup;

-- public schema：gk_owner 拥有建对象权；service_role / gk_backup 可用
GRANT ALL ON SCHEMA public TO gk_owner, service_role, gk_backup;
GRANT USAGE ON SCHEMA public TO authenticator, gk_rest_anon;

-- 预装 pg_trgm：生产 gk_owner 非 superuser（D-248），pg_trgm 由 postgres superuser
-- 预装；迁移 0024/0027 的 `create extension if not exists pg_trgm` 因此直接跳过。
-- 本脚本以 postgres superuser 执行，故对齐生产预装，避免 gk_owner 越权报错 42501。
CREATE EXTENSION IF NOT EXISTS pg_trgm;
