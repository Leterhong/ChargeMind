#!/bin/sh
# 启动流程：等待数据库 → 应用版本化迁移（失败即退出，禁止运行期 schema 漂移）→ 导入种子（幂等）→ 启动 Web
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
  echo "[entrypoint] db not ready, retry $i/30"
  sleep 2
done

if [ "$SCHEMA_OK" != "1" ]; then
  echo "[entrypoint] ERROR: prisma migrate deploy did not succeed after 30 retries; refusing to start" >&2
  exit 1
fi

# 种子幂等（已存在则更新），失败不阻塞启动
npx tsx prisma/seed.ts || echo "[entrypoint] seed skipped (may already exist)"

# V2.3：首次启动自动导入全国行政区划（仅当表为空且配置了高德 Web 服务 Key）
# 全量导入只需 1 次上游调用（约 30-60 s），重复启动不会重复导入。
REGION_COUNT=$(npx tsx prisma/region-count.ts 2>/dev/null || echo 0)
if [ "$REGION_COUNT" = "0" ] && [ -n "$AMAP_WEBSERVICE_KEY" ]; then
  echo "[entrypoint] administrative regions empty, importing (one upstream call)..."
  npx tsx prisma/seed-regions.ts || echo "[entrypoint] WARN: region import failed (check key/quota); city selector will be empty"
elif [ "$REGION_COUNT" = "0" ]; then
  echo "[entrypoint] WARN: AMAP_WEBSERVICE_KEY is not configured and administrative regions are empty."
  echo "[entrypoint]        The app will start with a setup notice. Configure AMAP_WEBSERVICE_KEY and restart, or run: npm run db:seed:regions"
else
  echo "[entrypoint] administrative regions: $REGION_COUNT (skip import)"
fi

echo "[entrypoint] starting ChargeMind on :3000"
exec npm start
