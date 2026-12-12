#!/bin/bash
# 测试环境 gk-api 启动脚本（3003）。
#
# 端口约定：3003 本服务 ｜ 3004 /rest/v1 代理 ｜ 3002 测试 PostgREST ｜ 5432 gk_qa
#
# 🔴 顺序陷阱（踩过）：`export` 必须写在 `source .env` **之后**。
#    生产 `.env` 里有 `SERVER_PORT=3000`，先 export 会被 source 反覆盖 ⇒ 临时实例
#    抢占生产端口，生产 gk-api 直接被顶掉。
set -a
. /opt/gk/server/.env
. /opt/gk/server/.env.secrets
set +a

export SERVER_PORT=3003
export SUPABASE_URL=http://127.0.0.1:3004
export STORAGE_LOCAL_DIR=/tmp/gk-qa-storage
# 导出类用例会回读直链；不给隧道地址就会拿到生产域名 deep-root.cn，判据必然假失败
export STORAGE_PUBLIC_BASE_URL=http://127.0.0.1:13003
# 全量 231 条连跑必然超过默认 300 次/60s；只在本测试实例放开，生产仍是 300
export THROTTLE_LIMIT=1000000

cd "${GK_QA_RUN_DIR:-/tmp/gk-qa-run/server}" || exit 1
exec /usr/bin/node dist/main.js
