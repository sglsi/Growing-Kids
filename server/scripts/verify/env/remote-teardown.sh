#!/bin/bash
# 收尾：停临时单元、drop 测试库、删临时文件，并核对生产未被波及（D-249/D-251）。
#
# 用法：bash remote-teardown.sh
# 判据："生产 gk 的 users 数量与跑前一致 + 生产 3000 健康 200 + 3002/3003/3004 无监听"
set -u
DB=gk_qa

echo "=== 1. 停临时单元 ==="
for u in gk-qa-api gk-qa-proxy gk-qa-postgrest; do
  sudo -n systemctl stop "$u" >/dev/null 2>&1
  printf '  %-16s %s\n' "$u" "$(systemctl is-active "$u" 2>/dev/null)"
done

echo "=== 2. drop 测试库 ==="
sudo -n -u postgres dropdb --if-exists "$DB" && echo "  $DB dropped"
echo "  残留计数=$(sudo -n -u postgres psql -tAc "select count(*) from pg_database where datname='$DB'")"

echo "=== 3. 清临时文件 ==="
sudo -n rm -rf /tmp/gk-qa-run /tmp/gk-qa-storage
sudo -n rm -f /tmp/gk-qa.conf /tmp/gk-qa-dist.tgz /tmp/gk-qa-fingerprint.mjs /tmp/gk-qa-rest-proxy.js \
  /tmp/qa-start-api.sh /tmp/gk_qa_schema.sql /tmp/gk_qa_migr.sql /tmp/gk_qa_import.log /tmp/gk_qa_dump.err
ls /tmp 2>/dev/null | grep -Ei 'gk-qa|qa-start' || echo "  无 QA 临时残留"

echo "=== 4. 生产终态（应与跑前一致）==="
echo "  prod health=$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://127.0.0.1:3000/api/health)"
echo "  gk users=$(sudo -n -u postgres psql -d gk -tAc 'select count(*) from users')"
echo "  gk tables=$(sudo -n -u postgres psql -d gk -tAc "select count(*) from information_schema.tables where table_schema='public'")"
echo "  units=$(systemctl is-active gk-api caddy postgrest | tr '\n' ' ')"
ss -lnt 2>/dev/null | grep -E ':(3002|3003|3004) ' && echo "  ⚠️ 测试端口仍在监听" || echo "  3002/3003/3004 已释放"

echo "TEARDOWN_OK"
