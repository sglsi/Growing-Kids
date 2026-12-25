-- ============================================================
-- CI 接口契约测试库默认特权（以 gk_owner 身份执行，migrate.mjs 之前）
-- ------------------------------------------------------------
-- 迁移由 gk_owner 建表；本节让新建的表/序列/函数自动授权给
-- service_role（应用读写）与 gk_backup（只读），对齐生产 gk_owner
-- 的 pg_default_acl：{service_role=arwdDxtm, ...}。
-- ⛔ 必须在 migrate.mjs 前执行，否则新建表不会带默认授权。
-- ============================================================

ALTER DEFAULT PRIVILEGES FOR ROLE gk_owner IN SCHEMA public
  GRANT ALL ON TABLES TO service_role, gk_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE gk_owner IN SCHEMA public
  GRANT ALL ON SEQUENCES TO service_role, gk_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE gk_owner IN SCHEMA public
  GRANT ALL ON FUNCTIONS TO service_role, gk_backup;
