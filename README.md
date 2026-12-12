# ChargeMind

城市新能源汽车充电设施智能选址与运营决策平台。

**V2.1 定位**：从"比赛开发版本"升级为"真实可运行、数据可信、计算可解释、Agent 能实际执行任务、具备完整决策证据链"的平台。

技术栈：Next.js 15 App Router · React 19 · TypeScript Strict · Tailwind CSS · Radix UI · Zustand · Prisma · PostgreSQL 16 · ECharts · 高德 JSAPI 2.0 + Web 服务 API。

- 评分模型：`six_dim_v2`（确定性六维，权重强制归一，缺失不默认满分）
- Agent：11 步真实工具链，需求锚点与候选位置分离，可达性用驾车实测
- 数据来源：`amap_webservice` / `partial_amap` / `db_sample_fallback` 三级显式标注
- 安全：HMAC 会话 + 双防线鉴权 + SSRF 四关卡 + 密钥加密 + 审计留痕

## 快速开始

### 1. 环境要求

- Node.js ≥ 20（建议 22；`http-client` 依赖 Node 20+ 的 DNS/lookup 行为）
- PostgreSQL ≥ 13（建议 16）
- Docker 与 Docker Compose（推荐部署方式）

### 2. 安装

```bash
npm install
# 国内网络可用镜像：npm install --registry=https://registry.npmmirror.com
```

### 3. 配置环境变量

```bash
cp .env.example .env
```

**必填**

- `DATABASE_URL`：PostgreSQL 连接串
- `CONFIG_ENCRYPTION_KEY`：64 位十六进制（32 字节），用于加密用户模型密钥
  - 生成：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- `ADMIN_PASSWORD`：管理员登录口令（≥8 位，**无默认值**；未配置则无法登录）

**按需**

- `AMAP_WEBSERVICE_KEY`：高德**「Web服务」**类型 Key（服务端取数；用 JSAPI 类型会返回 `10009`）
- `NEXT_PUBLIC_AMAP_JSAPI_KEY` / `NEXT_PUBLIC_AMAP_SECURITY_CODE`：高德**「Web端 JS API」**类型 Key（前端地图）。也可在设置页**运行时配置**，免重新构建
- `COOKIE_SECURE`：纯 HTTP 部署必须为 `false`；前置 TLS 后改 `true`
- `SESSION_SECRET`：可选，缺省由 `CONFIG_ENCRYPTION_KEY` 派生

完整说明见 [docs/environment.md](docs/environment.md)，高德两类 Key 的区别见 [docs/v21-amap-setup.md](docs/v21-amap-setup.md)。

### 4. 初始化数据库

```bash
npx prisma migrate deploy    # 生产；开发可用 npx prisma migrate dev
npm run db:seed              # 阶段0真实样本（7 POI / 2 候选 / 评分与供给快照）
```

### 5. 启动

```bash
npm run dev                       # http://localhost:3000
# 生产：npm run build && npm start
```

首次访问会跳转 `/login`，用 `ADMIN_PASSWORD` 登录。

### 6. 验证

```bash
npm run typecheck                                    # TS 严格检查
curl -o /dev/null -w '%{http_code}\n' localhost:3000/api/health   # 200
npx tsx scripts/unit-tests.ts                        # 单元测试（期望 18/18）
ADMIN_PASSWORD=*** AMAP_BASE=http://127.0.0.1:3000 node scripts/e2e-tests.mjs  # 端到端（期望 25/25）
```

## 功能模块

| 路由 | 模块 | 说明 |
|---|---|---|
| `/login` | 登录 | 管理员认证（限流 5 次/10 分钟） |
| `/dashboard` | 总览 | 库内指标、供给快照图表、配置与健康状态 |
| `/site-selection` | 智能选址 | 地图工作台：POI/候选图层、筛选、评分、新建候选 |
| `/business-analysis` | 商圈分析 | 需求锚点结构与 1km 供给快照 |
| `/competitor-analysis` | 竞争分析 | 候选×竞品距离矩阵 + **多半径覆盖盲区识别** |
| `/scenario-simulation` | 情景模拟 | 方案A/B/C/D 四套权重策略 × 候选矩阵、假设调整、**敏感性分析** |
| `/ai-agent` | AI 助手 | 11 步真实工具链 + 可选 AI 解读（用户配置模型） |
| `/decision-reports` | 决策报告 | 证据链驱动的结构化报告，可导出 HTML / 打印 PDF |
| `/settings` | 设置 | 模型配置、**高德 JSAPI 运行时配置**、调用日志、健康与合规 |

## 核心能力要点

### 数据可信

- 每次取数写 `ApiCallLog`（endpoint / status / infocode / 结果数 / 耗时），可事后核对；
- POI 分 10 类采集（编码均经实测确认语义），24h 缓存，按 `poiId` 去重；
- 数据来源分级：实时 / 部分实时 / 库内样本降级，**绝不把样本说成实时**；
- 缺失一律标注"不可评估"，既不默认 0 分也不默认满分。

### 计算可解释

- 每维度输出 `raw`（原始指标）+ `evidence`（来源与口径）+ 公式与阈值；
- 权重强制归一为 100%，缺失维度按可评估权重重新归一；
- 情景模拟给出"换策略是否换答案"与"单维权重 ±pp 是否改名次"的确定性判定。

### Agent 能执行

- 11 步：理解任务 → 计划 → 锚点 → 周边与需求锚点 → 竞争设施 → 覆盖统计 → 生成候选 → 可达性实测 → 六维评分 → 多方案对比 → 结论与证据；
- **候选位置与需求锚点分离**（候选取覆盖缺口格网中心，距锚点 ≥200m）；
- 可达性方向固定为「需求锚点 → 候选」，直线 <30m 跳过，不用直线距离冒充驾车。

## 安全边界

- 无默认密码；`scrypt` + `timingSafeEqual` 校验；HMAC 会话 Cookie（HttpOnly / SameSite=Lax）；登出服务端撤销；
- middleware 准入 + 路由级 `requireAdmin` 双防线；全部业务 API 需登录；
- SSRF 四关卡（https 强制 / 主机名黑名单 / DNS 后逐 IP 校验 / 连接钉住 IP），IPv6 保守白名单；
- 模型 Key AES-256-GCM 加密，任何接口不回传明文或密文；日志只记 host；
- 敏感操作写 `AuditLog`（不含密钥内容）。

## 目录结构

```
src/
  app/            # App Router 页面与 API Routes（含 login / api/auth）
  components/     # ui / layout / map / charts
  features/       # 业务模块客户端组件（含 coverage 盲区面板、scenario 矩阵）
  lib/            # env / logger / errors / crypto / prisma / auth / auth-token
                  # ssrf-guard / rate-limit / http-client（出站 IPv4 钉住）/ api-client
  services/       # amap-poi（取数缓存）/ amap-webservice / spatial-analysis
                  # decision-engine（six_dim_v2）/ scenario / evidence / report
                  # agent-tools / agent-orchestrator / model-client
  stores/         # Zustand
  config/         # 导航、城市、POI 十类注册表
prisma/           # schema / migrations（0001 基线 + 0002 安全）/ seed
scripts/          # unit-tests.ts / e2e-tests.mjs
docs/             # 交付文档（见下）
```

## 文档索引

| 文档 | 内容 |
|---|---|
| [docs/v21-audit-report.md](docs/v21-audit-report.md) | 工程审计报告（逐模块状态） |
| [docs/v21-priority-list.md](docs/v21-priority-list.md) | P0/P1/P2 问题清单 |
| [docs/v21-database-migration.md](docs/v21-database-migration.md) | 数据库迁移记录 |
| [docs/v21-api-changes.md](docs/v21-api-changes.md) | API 变更说明 |
| [docs/v21-model-and-scoring.md](docs/v21-model-and-scoring.md) | 空间分析与六维评分模型 |
| [docs/v21-agent-toolchain.md](docs/v21-agent-toolchain.md) | Agent 工具链说明 |
| [docs/v21-security-audit.md](docs/v21-security-audit.md) | 安全审计报告 |
| [docs/v21-test-report.md](docs/v21-test-report.md) | 自动化测试报告（真实执行结果） |
| [docs/v21-docker-acceptance.md](docs/v21-docker-acceptance.md) | Docker 验收报告 |
| [docs/v21-open-items.md](docs/v21-open-items.md) | 未完成事项与已知限制 |
| [docs/environment.md](docs/environment.md) | 环境变量说明 |
| [docs/v21-amap-setup.md](docs/v21-amap-setup.md) | 高德两类 Key 配置与故障对照 |
| [docs/architecture.md](docs/architecture.md) | 架构说明 |
| [docs/deploy-docker.md](docs/deploy-docker.md) | Docker 部署步骤 |

## 数据合规

- 业务数据仅经高德开放平台 API 获取（服务端 Web 服务 + 前端 JSAPI）；
- 千舆平台内分析数据不外带；
- 种子数据为真实调用样本（深圳·科技园片区），评分口径 `six_dim_v2` 仍属演示口径，未经业务验证。

## 已知边界

见 [docs/v21-open-items.md](docs/v21-open-items.md)。摘要：

- 竞品为站点级口径（无枪数/功率/价格/利用率）；
- 六维阈值与预设权重为演示口径，未经真实运营数据标定；
- 若无 IPv6 出口，出站请求必须走 `http-client`（不要改回 `fetch`）；
- 限流为进程内实现，多副本部署前需替换；
- 容器当前以 root 运行，纯 HTTP 部署建议前置 TLS。
