#!/bin/sh
# 启动前自动建表与导入种子（幂等：种子用 upsert）
set -e
echo "[entrypoint] waiting for database..."
for i in $(seq 1 30); do
  if npx prisma db push --skip-generate >/dev/null 2>&1; then
    echo "[entrypoint] schema synced"
    break
  fi
  echo "[entrypoint] db not ready, retry $i/30"
  sleep 2
done
# 种子幂等（已存在则更新），失败不阻塞启动
npx tsx prisma/seed.ts || echo "[entrypoint] seed skipped (may already exist)"
echo "[entrypoint] starting ChargeMind on :3000"
exec npm start