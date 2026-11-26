-- 0041 令牌版本号（可吊销）—— D-152 / 2026-11-24
-- ---------------------------------------------------------------------------
-- 背景：身份令牌 v1.<uid>.<exp>.<sig> 无状态、不可吊销。用户「退出登录」只清
-- 本地存储，令牌本身到 exp（30 天滑续）前仍有效；设备丢失/令牌泄露后无法单点
-- 作废。这里给 users 行加一个单调自增的版本号，令牌载荷带上它，验签时与库内
-- 版本比对，不等即判失效 ⇒ 退出即吊销，且下次登录按 openid 回同一 user_id，
-- 数据归属（全表 .eq('user_id')）完全不变。
--
-- 兼容性（存量令牌绝不集体掉线）：
--   · 列 default 0；存量用户行版本 = 0；旧 4 段令牌无版本段 ⇒ 按 0 处理。
--   · 新签令牌为 5 段 v1.<uid>.<exp>.<ver>.<sig>，验签同时支持 4/5 段。
--   · 尚未应用本迁移的环境：验签拿到 version 段但库里取不到列 ⇒ 按 0 放行
--     （见 users.service.getTokenVersion 的降级），行为与改造前一致。
--
-- 匿名 30 天 / 正式长期存储口径零变更；AUTH_STRICT_TOKEN 开关未动。
-- ---------------------------------------------------------------------------

alter table public.users
  add column if not exists token_version integer not null default 0;

comment on column public.users.token_version is
  '身份令牌版本号：退出登录 +1 使旧令牌立即失效；重新登录按 openid 回同一行，数据不变。';

-- 退出登录时原子自增：返回新版本号。用 SQL 函数而非「读-改-写」，避免并发
-- 两次退出丢更新。service_role 调用（RLS 未启用，见 ADD-05）。
create or replace function public.gk_bump_token_version(p_user_id text)
returns integer
language plpgsql
as $$
declare
  v_new integer;
begin
  update public.users
     set token_version = token_version + 1
   where id = p_user_id
  returning token_version into v_new;
  return v_new;
end;
$$;

comment on function public.gk_bump_token_version(text) is
  '退出登录：原子自增用户令牌版本号并返回新值；旧令牌验签时版本不符即 401。';
