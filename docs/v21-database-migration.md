# ChargeMind V2.1 数据库迁移记录

数据库：PostgreSQL 16（`postgres:16-alpine`），ORM：Prisma 6.5。
迁移目录：`prisma/migrations/`，容器启动时由 `docker-entrypoint.sh` 执行 `prisma migrate deploy`（失败回落 `db push`）。

---

## 一、迁移文件清单

| 版本 | 文件 | 内容 | 性质 |
|---|---|---|---|
| `0001_init` | `prisma/migrations/0001_init/migration.sql`（273 行） | 既有全量 schema 基线：`Poi`、`Candidate`、`Score`、`SupplySnapshot`、`Simulation`、`ModelConfig`、`Report`、`AppSetting`、`PoiQueryCache`、`ApiCallLog`、`CandidateMetrics`、`DecisionScore`、`FeasibilityRecord`、`ChatSession`、`ChatMessage`、`AgentToolCall` | **基线（baseline）**，用于已建库的版本化 |
| `0002_v21_security` | `prisma/migrations/0002_v21_security/migration.sql`（38 行） | 新增 `AdminSession`（tokenHash unique / ip / userAgent / expiresAt / revokedAt）、`AuditLog`（action / actor / ip / userAgent / detail）及索引 | **增量迁移** |

`migration_lock.toml` 固定 provider 为 `postgresql`。

## 二、本次未新增表的原因

V2.1 新增的能力全部复用了既有表：

| 新增能力 | 落库位置 | 说明 |
|---|---|---|
| 六维评分 v2 | `DecisionScore` | `model` 字段写 `six_dim_v2`；`weights`/`dimensions` 保存权重与维度快照；`batchId`/`rank`/`evaluableWeight` 用于批次与排名 |
| 指标快照与来源 | `CandidateMetrics` | `metrics` 内存 `sourceMode`/`queriedCategories`/`chargingDistancesById`；`dataSources`/`completeness` 记录来源与完整度 |
| 情景模拟 v2 | `Simulation` | `params` 记录预设、假设项、敏感性扰动幅度；`result` 记录各预设分数、名次与敏感性结论 |
| 决策证据链与报告 | `Report.content` | 报告正文、证据节点、公式表、缺失清单、模型版本全部存于 JSON 字段 |
| 取数审计 | `ApiCallLog` | 每次真实上游调用记录 endpoint/params/status/infocode/resultCount/durationMs |

**没有删除任何字段、没有修改既有字段类型**，因此不存在数据回填风险。

## 三、迁移执行与基线建立（实际操作记录）

已建库（此前用 `db push` 建表）无法直接 `migrate deploy`（会报"检测到已存在的表"）。处置步骤：

1. `docker-entrypoint.sh` 优先 `prisma migrate deploy`，失败回落 `db push`，保证首次部署可用；
2. 用 `prisma migrate resolve --applied 0001_init` 把既有库标记为已应用基线；
3. 再 `prisma migrate deploy` 应用 `0002_v21_security`（新增两张表，纯增量）；
4. 校验：`prisma migrate status` → `Database schema is up to date!`
5. 运行时校验：`AdminSession` 在登录时写入、登出时 `revokedAt` 置位；`AuditLog` 在登录成功/失败/限流、模型配置增删改、JSAPI 配置更新时写入。

## 四、环境变量与数据库

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | 是 | `postgresql://chargemind:<pwd>@db:5432/chargemind?schema=public`（docker-compose 内由 `POSTGRES_PASSWORD` 拼装） |
| `POSTGRES_PASSWORD` | 是 | 部署时 `openssl rand -hex 24` 生成，仅存 `.env`（600） |

`pgdata` 使用命名卷持久化，`--force-recreate web` 不影响数据。

## 五、种子数据

- 脚本：`prisma/seed.ts`（`tsx` 执行，通过 `@/*` 别名引用 `src`）。
- runner 镜像必须含 `tsconfig.json` 与 `src/`，否则 `MODULE_NOT_FOUND` 且被静默跳过（已在 Dockerfile 修复）。
- 当前库内规模：POI 含 7 条阶段 0 核对样本（充电站），候选 2 条（后续由 Agent 追加），可正常评分。

## 六、回滚方式

按逆序执行对应 SQL 即可（`0002_v21_security` 仅新增两表）：

```sql
DROP TABLE IF EXISTS "AuditLog";
DROP TABLE IF EXISTS "AdminSession";
```

数据卷保留，回滚不涉及既有业务表。
