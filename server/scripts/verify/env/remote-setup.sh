#!/bin/bash
# 在生产机上搭一套**与当前 commit 对应**的接口层测试环境（D-251）。
#
# 前置：本地已跑 `build-dist.mjs --upload`，且以下文件已在 /tmp：
#   gk-qa-dist.tgz        当前 HEAD 构建的 dist 包
#   gk-qa-fingerprint.mjs 目录指纹（与本地同算法）
#   gk-qa-rest-proxy.js   /rest/v1 前缀剥离代理
#   qa-start-api.sh       临时 gk-api 启动脚本
#
# 用法：
#   bash remote-setup.sh [tgz] [期望TREE] [期望FILES]
# 给了期望指纹就**逐字节复核**，不一致直接失败 —— 这是防"测试跑在旧 dist 上"的关键闸门。
set -u

TGZ="${1:-/tmp/gk-qa-dist.tgz}"
WANT_TREE="${2:-}"
WANT_FILES="${3:-}"
RUN=/tmp/gk-qa-run
SRV=$RUN/server
DB=gk_qa

fail() { echo "SETUP_FAILED: $*"; exit 1; }

echo "=== 0. 前置检查 ==="
[ -f "$TGZ" ] || fail "缺 dist 包：$TGZ"
for f in /tmp/gk-qa-fingerprint.mjs /tmp/gk-qa-rest-proxy.js /tmp/qa-start-api.sh; do
  [ -f "$f" ] || fail "缺脚本：$f"
done
echo "tgz=$(stat -c%s "$TGZ") bytes"

echo "=== 1. 独立测试库 $DB（结构取自生产 gk，不带业务数据）==="
EX=$(sudo -n -u postgres psql -tAc "select 1 from pg_database where datname='$DB';" 2>/dev/null)
if [ "$EX" = "1" ]; then
  echo "已存在，drop 后重建（保证每轮从干净结构开始）"
  sudo -n -u postgres dropdb --if-exists "$DB" || fail "dropdb"
fi
sudo -n -u postgres createdb -O gk_owner "$DB" || fail "createdb"
sudo -n -u postgres pg_dump --schema-only -d gk > /tmp/gk_qa_schema.sql 2>/tmp/gk_qa_dump.err || fail "pg_dump schema"
sudo -n -u postgres pg_dump -a -t public.schema_migrations -d gk > /tmp/gk_qa_migr.sql 2>>/tmp/gk_qa_dump.err || fail "pg_dump migrations"
sudo -n -u postgres psql -q -d "$DB" -f /tmp/gk_qa_schema.sql > /tmp/gk_qa_import.log 2>&1 || fail "import schema"
sudo -n -u postgres psql -q -d "$DB" -f /tmp/gk_qa_migr.sql >> /tmp/gk_qa_import.log 2>&1 || fail "import migrations"
sudo -n -u postgres psql -d "$DB" -tAc "select 'tables=' || (select count(*) from information_schema.tables where table_schema='public') || ' migrations=' || (select count(*) from schema_migrations) || ' users=' || (select count(*) from users);" || fail "verify db"

echo "=== 2. 产物落位（解压当前 HEAD 的 dist）==="
# 注意：/tmp/gk-qa-storage 里的文件属主是 gk（临时后端写的），
# 不带 sudo 的 rm 会 Permission denied 并**静默留下旧 blob**，进而影响上传去重类用例。
sudo -n rm -rf "$RUN" /tmp/gk-qa-storage || fail "清理旧运行目录"
sudo -n mkdir -p "$SRV/dist" /tmp/gk-qa-storage || fail "mkdir"
sudo -n tar xzf "$TGZ" -C "$SRV/dist" || fail "解压 dist"
sudo -n ln -sfn /opt/gk/server/node_modules "$SRV/node_modules"     # 依赖复用生产（同 package.json）
sudo -n ln -sfn /opt/gk/ocr-engine "$SRV/ocr-engine"               # M17 必须让引擎可见
sudo -n chown -R gk:gk "$RUN" /tmp/gk-qa-storage || fail "chown"
[ -f "$SRV/dist/main.js" ] || fail "dist/main.js 缺失，包有问题"
[ -f "$SRV/ocr-engine/main.py" ] || fail "ocr-engine 不可见，M17 会红"

echo "=== 3. 产物指纹复核（与本地构建比对）==="
FP=$(/usr/bin/node /tmp/gk-qa-fingerprint.mjs "$SRV/dist") || fail "指纹计算失败"
echo "$FP" | sed 's/^/  /'
GOT_TREE=$(echo "$FP" | sed -n 's/^TREE=//p')
GOT_FILES=$(echo "$FP" | sed -n 's/^FILES=//p')
if [ -n "$WANT_TREE" ] && [ "$GOT_TREE" != "$WANT_TREE" ]; then
  fail "产物指纹不一致：期望 $WANT_TREE 实际 $GOT_TREE（传输损坏或包不是本次构建）"
fi
if [ -n "$WANT_FILES" ] && [ "$GOT_FILES" != "$WANT_FILES" ]; then
  fail "文件数不一致：期望 $WANT_FILES 实际 $GOT_FILES"
fi
echo "  指纹复核通过"

echo "=== 4. PostgREST(3002) → $DB ==="
sudo -n cp /etc/postgrest/gk.conf /tmp/gk-qa.conf || fail "copy postgrest conf"
sudo -n sed -i "s#5432/gk\"#5432/$DB\"#; s#^server-port = 3001#server-port = 3002#" /tmp/gk-qa.conf || fail "sed conf"
sudo -n chmod 644 /tmp/gk-qa.conf
sudo -n grep -q "5432/$DB" /tmp/gk-qa.conf || fail "conf 未被改到 $DB"
sudo -n systemd-run --unit=gk-qa-postgrest --uid=postgrest --gid=postgrest --working-directory=/tmp --collect \
  /usr/local/bin/postgrest /tmp/gk-qa.conf >/dev/null 2>&1
sleep 4
echo "  postgrest=$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://127.0.0.1:3002/) active=$(systemctl is-active gk-qa-postgrest)"

echo "=== 5. rest 代理(3004) ==="
sudo -n systemd-run --unit=gk-qa-proxy --uid=gk --gid=gk --working-directory=/tmp --collect \
  /usr/bin/node /tmp/gk-qa-rest-proxy.js >/dev/null 2>&1
sleep 3
echo "  proxy=$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://127.0.0.1:3004/rest/v1/) active=$(systemctl is-active gk-qa-proxy)"

echo "=== 6. gk-api(3003) ==="
sudo -n systemctl stop gk-qa-api >/dev/null 2>&1
sudo -n systemd-run --unit=gk-qa-api --uid=gk --gid=gk --working-directory="$SRV" --collect \
  /bin/bash /tmp/qa-start-api.sh >/dev/null 2>&1
for i in $(seq 1 20); do
  sleep 2
  H=$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://127.0.0.1:3003/api/health)
  [ "$H" = "200" ] && break
done
[ "$H" = "200" ] || fail "gk-api 未就绪（health=$H），看 journalctl -u gk-qa-api"
echo "  health=$H active=$(systemctl is-active gk-qa-api)"

echo "=== 7. 端口与生产隔离 ==="
ss -lnt 2>/dev/null | grep -E ':(3000|3002|3003|3004) ' | awk '{print "  " $4}'
PROD=$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://127.0.0.1:3000/api/health)
echo "  生产 3000 health=$PROD"
[ "$PROD" = "200" ] || echo "  ⚠️ 生产健康异常，先查生产再看测试结果"

echo "SETUP_OK tree=$GOT_TREE files=$GOT_FILES"
