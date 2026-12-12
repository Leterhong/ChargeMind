#!/bin/sh
# 启动流程：等待数据库 → 应用版本化迁移（失败回落 db push）→ 导入种子（幂等）→ 启动 Web
set -e

echo "[entrypoint] waiting for database..."
SCHEMA_OK=0
for i in $(seq 1 30); do
  # 优先使用版本化迁移，保证库结构与代码可追溯
  if [ -d prisma/migrations ] && [ "$(ls -A prisma/migrations 2>/dev/null)" ]; then
    if npx prisma migrate deploy >/tmp/migrate.log 2>&1; then
      echo "[entrypoint] migrations applied (prisma migrate deploy)"
      SCHEMA_OK=1
      break
    fi
    echo "[entrypoint] migrate deploy not applicable (retry $i/30), see /tmp/migrate.log"
  fi
  # 兜底：既有未基线化的库或迁移不可用时，用 db push 保证结构一致
  if npx prisma db push --skip-generate >/dev/null 2>&1; then
    echo "[entrypoint] schema synced via db push (fallback)"
    SCHEMA_OK=1
    break
  fi
  echo "[entrypoint] db not ready, retry $i/30"
  sleep 2
done

if [ "$SCHEMA_OK" != "1" ]; then
  echo "[entrypoint] WARN: schema sync did not succeed after 30 retries; starting anyway"
fi

# 种子幂等（已存在则更新），失败不阻塞启动
npx tsx prisma/seed.ts || echo "[entrypoint] seed skipped (may already exist)"

echo "[entrypoint] starting ChargeMind on :3000"
exec npm start
