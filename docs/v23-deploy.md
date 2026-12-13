# V2.3 部署与升级说明（全国城市体系）

> 适用：从 V2.2 升级到 V2.3，或全新部署 V2.3。
> 结论先说：**必须执行 3 个迁移 + 1 次行政区划导入**，否则城市选择器为空、页面会提示"行政区划未导入"。

---

## 1. 升级前检查

```bash
# 代码版本
git log --oneline -1        # 期望包含 V2.3 各步骤提交

# 数据库连通
docker compose ps           # db healthy
curl -s localhost:8080/api/health | head -c 300
```

备份（强烈建议，迁移只加表/加列，但生产数据不做试验）：

```bash
docker exec chargemind-db-1 pg_dump -U chargemind chargemind > backup_$(date +%F_%H%M).sql
```

---

## 2. 数据库迁移（0004 / 0005 / 0006）

`docker-entrypoint.sh` 启动时会自动 `prisma migrate deploy`；也可手动：

```bash
docker exec chargemind-web-1 npx prisma migrate deploy
docker exec chargemind-web-1 npx prisma migrate status   # 期望：Database schema is up to date
```

| 迁移 | 内容 | 是否破坏数据 |
|---|---|---|
| `0004_v23_national_regions` | 5 张新表 + 业务表补列 + `cityKey` 旧值精确迁移 | 否（只加；不做批量默认归属） |
| `0005_v23_backfill_city` | `Simulation.cityKey` 由候选继承 | 否（只补空值） |
| `0006_v23_collection_cursor` | 采集任务断点游标 | 否（只加列） |

迁移统计与异常清单：

```bash
docker exec chargemind-web-1 npx tsx scripts/verify-v23-migration.ts
```

输出各表 `cityKey` 分布、非 6 位异常值、候选与 adcode 一致性、外省误归属检查、
以及"待人工确认（保持 NULL，未删除）"清单。

---

## 3. 全国行政区划导入（必须，一次即可）

```bash
docker exec chargemind-web-1 npx tsx prisma/seed-regions.ts
```

- 只调用 **1 次**高德 `/v3/config/district`（`keywords=中国&subdistrict=3`），约 30–60 s；
- 幂等：以 `adcode` 为冲突键 upsert，重复执行不产生重复行；
- 期望结果：`country 1 / province 34 / city 390 / district 3213`，`重复 adcode 组数=0`；
- 失败排查：`INVALID_USER_KEY`（10001）→ Key 类型不对（必须是「Web服务」Key）；超时 → 网络出口问题（见 `docs/v21-amap-setup.md`）。

Docker 首次启动时，entrypoint 会检测区划表是否为空，为空且配置了 `AMAP_WEBSERVICE_KEY` 就自动导入；
已有数据则跳过（日志：`administrative regions: N (skip import)`）。

---

## 4. 环境变量（无新增必填项）

V2.3 没有新增必填环境变量，沿用 V2.2：

| 变量 | 用途 | 备注 |
|---|---|---|
| `DATABASE_URL` | PostgreSQL | 容器内由 compose 注入 |
| `AMAP_WEBSERVICE_KEY` | 区划/边界/POI 采集 | **必须「Web服务」类型**；区划导入、边界拉取、POI 采集都依赖它 |
| `ADMIN_PASSWORD` | 管理员登录 | 无默认值 |
| `COOKIE_SECURE` / `ALLOW_INSECURE_DEFAULTS` / `TRUST_PROXY` | 安全闸门 | 纯 HTTP 演示：`COOKIE_SECURE=false` + `ALLOW_INSECURE_DEFAULTS=true` |

---

## 5. 构建与启动

```bash
docker compose build web        # 必须等到 "naming to ... chargemind-web ... done"
docker compose up -d --force-recreate web
docker compose logs -f web      # 看到 migrations applied / administrative regions / starting ChargeMind 即就绪
```

> 构建日志出现 `#xx DONE` 不代表镜像已完成导出，必须等到 `naming to docker.io/... done`
> 再 `up -d`，否则会用旧镜像（V2.1 已实测踩过）。

---

## 6. 部署后验收（真实执行）

```bash
BASE=http://127.0.0.1:8080
curl -s $BASE/api/health                                  # ok=true, database.connected=true

# 页面（需登录 Cookie，或用 e2e 脚本）
for p in /dashboard /site-selection /business-analysis /competitor-analysis \
         /scenario-simulation /ai-agent /decision-reports /cities; do
  echo -n "$p "; curl -s -o /dev/null -w '%{http_code}\n' -b ck.txt $BASE$p
done

# 容器内自动化验收
docker exec chargemind-web-1 npx tsx scripts/unit-tests.ts              # 26/26
docker exec chargemind-web-1 npx tsx scripts/verify-v23-region.ts       # 26/26
docker exec chargemind-web-1 npx tsx scripts/verify-v23-region-update.ts # 12/12（真实导入 2 次）
docker exec chargemind-web-1 npx tsx scripts/verify-v23-dataset.ts      # 10/10（369 可分析城市）
docker exec chargemind-web-1 npx tsx scripts/verify-v23-collect.ts      # 会真实调用高德并写入 POI
ADMIN_PASSWORD=xxx AMAP_BASE=http://127.0.0.1:8080 node scripts/e2e-tests.mjs  # 40/40
```

**界面验收（需登录）**：`/cities` 应显示"覆盖城市 369 / 共 369 个城市"；
城市详情页应能看到真实边界（自动缩放）与"城市数据采集"面板（区县/类别选择、创建、进度、失败原因、重试、取消）。

`verify-v23-collect.ts` 会消耗高德配额（按网格 × 类别分片）。配额耗尽时表现为
`infocode=10045`，失败原因会写入任务 `errorSummary`，这是真实配额边界而非代码缺陷。

---

## 7. 回滚

- 代码：`git checkout <v2.2 提交>` 后重新构建镜像；
- 数据库：V2.3 只新增表/列，不改旧列类型，**旧代码可继续运行**（会忽略新表）；
  若要彻底回退，用第 1 步的 `pg_dump` 恢复即可。

---

## 8. 已知部署限制

1. 采集 runner 为**进程内实现**（单副本）。多副本部署需要把 runner 拆成独立 worker（未实现）。
2. 边界按需拉取并缓存；省级边界单条约 0.5 MB，首次浏览有 1–3 s 延迟。
3. 高德配额受限账号（实测出现过 `10045`）无法一次采完整城，需分批执行或提高配额。
4. 港澳台已入库但 `dataConfidence=partial`：可浏览区划与边界，**不参与正式分析**、不允许发起采集。
