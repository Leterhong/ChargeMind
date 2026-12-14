# ChargeMind

全国城市级新能源基础设施智能选址与空间决策平台。

**V2.6 定位**：在 V2.5 智能体之上接入**真实大模型 Tool Calling**——
模型自主选择/多轮调用 14 个受控业务工具，服务端校验参数/城市/预算/重复并回传真实结果；
模型输出深度研判与反向质疑，服务端计算四级可信度并约束结论；模型未配置/不可用时显式降级为确定性分析。

- 模型驱动：`src/lib/ai-agent/{llm,model-tools,model-runner,capabilities,trust}.ts`
- 能力矩阵：对话/流式/Tool Calling/工具结果回传/多轮/JSON，用户主动探测后落库
- 成本控制：任务级模型/工具调用上限、Token 记录（供应商返回时）、预算耗尽停止
- 真实模型：DeepSeek `deepseek-chat` 已完成端到端验证（深圳 6 次模型调用/9 次工具、成都数据不足、预算耗尽）；JSON 模式不支持已如实标记

**V2.5 定位**：AI 智能选址与投资决策智能体（需求/规划/14 工具/证据/报告/任务可靠性）。

- AI 智能体：`src/lib/ai-agent/`（需求/规划/工具/执行/证据/报告），14 个受控工具，任务可取消/重试/恢复
- 数据质量：需求 POI 空间代表性、重复设施识别（只标记不删除）、数据不足时拒绝推荐
- 模型：用户自配置（无默认供应商/Key），AES-256-GCM 加密、超时/Token/工具能力探测；未配置时智能体仍可用确定性规划完成真实分析

**V2.4 定位**：统一空间智能分析引擎（覆盖/密度/竞争/盲区/机会），支持缓存、异步任务、导出与工作台。

技术栈：Next.js 15 App Router · React 19 · TypeScript Strict · Tailwind CSS · Radix UI · Zustand · Prisma · PostgreSQL 16 · ECharts · 高德 JSAPI 2.0 + Web 服务 API。

- 空间引擎：`src/lib/spatial-engine/`（纯函数）——GCJ02/WGS84/BD09、haversine、格网、覆盖并集/重叠、需求密度、竞争、盲区分级、机会评分
- 城市体系：**3638 条真实行政区划**（国 1 / 省 34 / 市 390 / 区县 3213），6 位 adcode 为唯一标识；**可分析城市 369**（385 地级市 + 4 直辖市，排除台湾 20 市与 5 个直辖市拆分单元；港澳台仅可浏览、不参与分析）
- 评分模型：`six_dim_v2`（确定性六维，权重强制归一，缺失不默认满分；**权重/数据完整度/可评估比例/可信度四者分离**）
- Agent：11 步真实工具链，需求锚点与候选位置分离，可达性用驾车实测；**分析城市锁定当前城市**，跨城任务直接拒绝
- 数据来源：`amap_webservice` / `amap_cache` / `db_sample` / `user_input`，与查询状态（success/empty/failed/not_queried/cached）**分开表示**
- 城市隔离：POI / 候选 / 覆盖 / 盲区 / 情景 / 报告 / 采集全部按城市 adcode 过滤，跨城计算直接拒绝
- 城市数据集：每城独立 `CityDataset`（`@@unique(cityAdcode, businessType)`），状态机 + 完整度 + 分类/来源统计
- 采集：DB 任务表 + 网格×类别分片 + 断点续跑 + 失败明细 + 重试/取消（不引入队列中间件）
- 空间分析：5 类同步分析 + 异步任务 + 缓存（城市×数据指纹×参数×算法版本）+ CSV/GeoJSON 导出；**缺失数据不按 0 计，数据不足不产出机会排名**
- 安全：HMAC 会话 + 双防线鉴权 + SSRF 四关卡 + 密钥加密 + 审计留痕；设置页**不回显**高德 Key/安全密钥（仅脱敏 hint）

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

依赖必须可重现：仓库已提交 `package-lock.json`，Docker 构建与 CI 一律使用 `npm ci`（lockfile 缺失或不一致会直接失败）。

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
- `NODE_ENV` / `FORCE_HTTPS` / `TRUST_PROXY` / `TRUST_PROXY_HOPS` / `ALLOW_INSECURE_DEFAULTS`：V2.2 安全闸门（见下）

**V2.2 安全闸门（会实际阻断运行，不只是配置）**

- 生产环境（`NODE_ENV=production`）默认强制 HTTPS：非 https 请求 308，Cookie 自动加 Secure；
- 弱数据库口令（示例值或 <12 位）、未配置管理员密码、Cookie 未 Secure → `503 INSECURE_CONFIG`；
- `TRUST_PROXY=false`（默认）时**忽略** `X-Forwarded-For`/`X-Real-IP`，伪造 IP 无法重置登录限流；
  确有反向代理时设 `TRUST_PROXY=true` 并按实际跳数设 `TRUST_PROXY_HOPS`；
- 纯 HTTP 内网/演示部署需显式 `ALLOW_INSECURE_DEFAULTS=true`（健康检查会持续报告未满足项）。

完整说明见 [docs/environment.md](docs/environment.md)，高德两类 Key 的区别见 [docs/v21-amap-setup.md](docs/v21-amap-setup.md)。

### 4. 初始化数据库

```bash
npx prisma migrate deploy     # 生产；0001→0006 全部应用（含 V2.3 城市体系）
npm run db:seed               # 阶段0真实样本（7 POI / 2 候选 / 评分与供给快照）
npm run db:seed:regions       # 全国行政区划（1 次高德调用，3638 条，幂等）
```

> `seed-regions` 需要 `AMAP_WEBSERVICE_KEY`（「Web服务」类型）。Docker 首次启动会自动执行。

### 5. 启动

```bash
npm run dev                       # http://localhost:3000
# 生产：npm run build && npm start
```

首次访问会跳转 `/login`，用 `ADMIN_PASSWORD` 登录。

### 6. 验证

```bash
npm run typecheck                                    # TS 严格检查（0 错误）
curl -o /dev/null -w '%{http_code}\n' localhost:3000/api/health   # 200
npm run test:unit                                    # 单元测试（26/26）
npm run verify:regions                               # 行政区划（26/26，含真实边界与港澳台受限）
npm run verify:region-update                         # 区划增量更新与失效标记（12/12，真实导入 2 次）
npm run verify:datasets                              # 城市数据集（10/10）
npm run verify:migration                             # 迁移统计与异常清单
npm run verify:collect                               # 真实采集（消耗高德配额）
npm run test:spatial                                 # 空间引擎算法（19/19，纯函数）
npm run verify:spatial-engine                        # 空间引擎服务层（11/11，真实查库）
npm run verify:agent                                 # AI 智能体（25/25，真实工具调用）
npm run verify:agent-tools                           # 智能体工具/权限/参数（12/12）
npm run verify:agent-protocol                        # 模型工具循环协议（11/11，注入响应，非真实模型）
ADMIN_PASSWORD=*** AMAP_BASE=http://127.0.0.1:3000 npm run verify:spatial-api  # 空间分析 API（17/17）
ADMIN_PASSWORD=*** AMAP_BASE=http://127.0.0.1:3000 npm run test:e2e   # 端到端（40/40）
```

端到端覆盖城市隔离、无效城市回退、多页面城市上下文、跨城 Agent 拒绝、SSRF、限流抗伪造、登出后 SSR 拦截等；
限流为进程内实现，重跑前重启进程。

## 功能模块

| 路由 | 模块 | 说明 |
|---|---|---|
| `/login` | 登录 | 管理员认证（限流 5 次/10 分钟） |
| `/dashboard` | 总览 | 库内指标、供给快照图表、配置与健康状态（按当前城市） |
| `/cities` | **全国城市** | 全国概览（覆盖/已建数据集/采集中/失败/POI 总量）、城市列表（省份/状态/完整度/搜索/排序）、行政区划地图 |
| `/cities/[adcode]` | **城市详情** | 面包屑、真实边界、数据集状态与完整度、分类与来源统计、遗留类别、采集任务、数据受限提示 |
| `/site-selection` | 智能选址 | 地图工作台：搜索地址与定位、**真实路线绘制**、三档盲区、候选去重与评估状态 |
| `/business-analysis` | 商圈分析 | 需求锚点结构与 1km 供给快照 |
| `/competitor-analysis` | 竞争分析 | 候选×竞品距离矩阵（**仅本城**）+ **空间分析工作台**（覆盖/密度/盲区/机会/竞争、地图色阶格网、任务与导出） |
| `/scenario-simulation` | 情景模拟 | 方案A/B/C/D 四套权重策略 × 候选矩阵、假设调整、**敏感性分析** |
| `/ai-agent` | AI 智能体 | 模型驱动/确定性双模式 → V2.4 五类分析 → 候选 AI 研判/反向质疑 → 可信度 → 可追溯报告 |
| `/decision-reports` | 决策报告 | 证据链驱动的结构化报告，可导出 HTML / 打印 PDF |
| `/settings` | 设置 | 模型配置、**高德 JSAPI 运行时配置**、调用日志、健康与合规 |

## 全国城市体系（V2.3）

| 能力 | 实现 | 真实口径 |
|---|---|---|
| 行政区划 | `AdministrativeRegion`（3638 条）+ `RegionBoundary` 独立存边界 | 高德 `config/district` 一次全量；直筒子市/直辖市拆分单元/港澳台受限均已处置 |
| 城市选择器 | `CitySelector`（顶栏全局唯一入口） | 省→市→区级联、名称/拼音/首字母/adcode 搜索、最近使用、收藏、当前城市 |
| 城市上下文 | Cookie `cm_city` = 6 位市级 adcode | 页面/接口/地图同一来源；非法或已失效的码回退到默认城市并**明示原因**，不静默换城 |
| 全国地图 | `RegionMap` + `/api/regions/boundary` | 只绘制省/市/区县真实边界（不画国界）；按层级懒加载，避免一次加载全国区县 |
| 城市数据集 | `CityDataset` + `computeDatasetStats` | 每城独立统计 POI/候选/分类/来源/完整度/缺失类别；完整度只按注册表 10 类计算 |
| 城市采集 | 采集管理界面 + `CollectionTask` + 进程内 runner | 选城市/区县/类别创建任务、进度轮询、成功/失败/缓存/入库计数、失败原因、重试、取消；2500m 网格 × 类别分片、断点续跑、心跳恢复、幂等 upsert |
| 空间分析留痕 | `AnalysisRun` | 记录 cityAdcode + datasetVersion + 参数 + 摘要，回答"这次分析用的哪城哪版数据" |

状态机：`not_started → collecting → partial | completed | failed`；采集任务
`queued → running → succeeded | partial | failed | interrupted | cancelled`。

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
  app/            # App Router 页面与 API Routes（含 login / cities / api/{regions,city,collect}）
  components/     # ui / layout（含全局 city-selector）/ map（amap-view + region-map）/ charts
  features/       # 业务模块客户端组件（cities / regions / coverage / scenario 等）
  lib/            # env / logger / errors / crypto / prisma / auth / auth-token
                  # city / city-context / spatial-api-helpers
                  # spatial-engine/（geo / grid / coverage / density / competition / blindspots / opportunity）
                  # ssrf-guard / rate-limit / http-client（出站 IPv4 钉住）/ api-client
  services/       # region（区划查询/边界）/ amap-district / city-dataset / collection
                  # amap-poi（取数缓存）/ spatial-analysis（含 AnalysisRun 留痕）
                  # decision-engine（six_dim_v2）/ scenario / evidence / report
                  # agent-tools / agent-orchestrator / model-client
  stores/         # Zustand
  config/         # 导航、默认城市常量、POI 十类注册表
prisma/           # schema / migrations（0001 基线 → 0006 采集游标）
                  # seed.ts（阶段0样本）/ seed-regions.ts（全国区划）/ region-count.ts
scripts/          # unit-tests.ts / e2e-tests.mjs / verify-v23-*.ts（四套验收脚本）
docs/             # 交付文档（见下）
```

## 文档索引

| 文档 | 内容 |
|---|---|
| [docs/v29-phase2-progress.md](docs/v29-phase2-progress.md) | **V2.9 Phase 2 实施进度**（AI 策略建议、假设、动态调整、路径统一、反向复核、预算、审计、测试与未验证项） |
| [docs/v29-phase2-audit.md](docs/v29-phase2-audit.md) | **V2.9 Phase 2 审计**（模型参与缺口、V2.6 绕过策略、调整来源、预算覆盖） |
| [docs/v29-phase1-progress.md](docs/v29-phase1-progress.md) | **V2.9 Phase 1 实施进度**（策略引擎、假设验证、动态调整、风险研判、决策类型、API/UI、验收结果） |
| [docs/v29-phase1-audit.md](docs/v29-phase1-audit.md) | **V2.9 Phase 1 审计**（现有 Agent 链路、固定流水线缺口、改造原则与目标架构） |
| [docs/v27-phase3-acceptance.md](docs/v27-phase3-acceptance.md) | **V2.7 Phase 3 验收报告**（候选身份/生命周期/匹配/变化/报告、A–D、遗留） |
| [docs/v27-phase3-design.md](docs/v27-phase3-design.md) | **V2.7 Phase 3 设计**（CandidateIdentity/Match/Change、算法、事务、API） |
| [docs/v27-phase3-audit.md](docs/v27-phase3-audit.md) | **V2.7 Phase 3 审计**（现有候选/版本/证据缺口、历史兼容策略） |
| [docs/v27-map-acceptance.md](docs/v27-map-acceptance.md) | **V2.7 地图专项验收**（高德 2.0、GCJ02、12 图层、版本隔离、浏览器/回归/尚未验证） |
| [docs/v27-map-architecture.md](docs/v27-map-architecture.md) | **V2.7 地图架构**（MapLayerManager、/api/map/context、图层/坐标/性能） |
| [docs/v27-map-audit.md](docs/v27-map-audit.md) | **V2.7 地图审计**（现有实现、坐标、性能、交互缺口与修改范围） |
| [docs/v27-phase2-acceptance.md](docs/v27-phase2-acceptance.md) | **V2.7 Phase 2 验收报告**（AI 自然语言需求理解、校验/确认/降级、UI 优化、A–D 测试与结论） |
| [docs/v27-ui-audit.md](docs/v27-ui-audit.md) | **V2.7 UI/UX 审计**（8 个页面、布局/交互/信息层级、优先级、修改范围） |
| [docs/v27-ui-change-log.md](docs/v27-ui-change-log.md) | **V2.7 UI 变更记录**（全局/Dashboard/AI 工作台、前后截图、响应式） |
| [docs/v27-phase1-acceptance.md](docs/v27-phase1-acceptance.md) | **V2.7 Phase 1 验收报告**（调查/版本/需求变更/报告归属、迁移、测试与结论） |
| [docs/v27-audit.md](docs/v27-audit.md) | **V2.7 开发前审计**（六方向、数据/架构缺口、优先级） |
| [docs/v26-final-acceptance.md](docs/v26-final-acceptance.md) | **V2.6 最终验收报告**（模型架构/能力探测/Tool Calling 协议/可信度/A–E/未验证项） |
| [docs/v26-audit.md](docs/v26-audit.md) | **V2.6 开发前审计**（现有模型链、能力探测缺口、兼容性风险） |
| [docs/v25-final-acceptance.md](docs/v25-final-acceptance.md) | **V2.5 最终验收报告**（智能体架构/工具/演示/安全/回归/A–E 分类与结论） |
| [docs/v25-audit.md](docs/v25-audit.md) | **V2.5 开发前审计**（现有 AI 能力、复用清单、V2.4 遗留、数据限制） |
| [docs/v24-final-acceptance.md](docs/v24-final-acceptance.md) | V2.4 最终独立验收报告（8 项任务、13 项重点验证、需求 POI 审计、迁移检查） |
| [docs/v24-acceptance-report.md](docs/v24-acceptance-report.md) | V2.4 验收报告（功能/文件/数据库/API/算法/公式/测试/未完成/限制/风险/V2.5 建议） |
| [docs/v24-audit.md](docs/v24-audit.md) | **V2.4 开发审计**（已有能力、重复算法、数据与性能约束、修改清单） |
| [docs/v24-spatial-engine.md](docs/v24-spatial-engine.md) | **空间引擎算法与接口**（坐标/覆盖/密度/竞争/盲区/机会公式、缓存与任务、API） |
| [docs/v23-acceptance-report.md](docs/v23-acceptance-report.md) | V2.3 验收报告（10 项验收逐条证据） |
| [docs/v23-audit.md](docs/v23-audit.md) | **V2.3 审计报告**（现状、区划接口实测、5 张新表设计、修改清单、风险清单） |
| [docs/v23-step2-regions.md](docs/v23-step2-regions.md) | **全国行政区划**（数据源、模型、导入机制、数据怪癖、24 项验证） |
| [docs/v23-api-changes.md](docs/v23-api-changes.md) | **V2.3 API 说明**（区划/边界/城市数据集/采集任务/页面路由 + 行为变更） |
| [docs/v23-deploy.md](docs/v23-deploy.md) | **V2.3 部署与升级**（迁移、区划导入、验收命令、回滚、限制） |
| [docs/v23-changeset.md](docs/v23-changeset.md) | **V2.3 变更记录**（按阶段列出代码/模型/测试） |
| [docs/v23-test-report.md](docs/v23-test-report.md) | **V2.3 测试报告**（真实执行结果与未自动化项） |
| [docs/v22-audit.md](docs/v22-audit.md) | V2.2 审计报告（34 项问题、文件矩阵、实施顺序） |
| [docs/v22-security-fixes.md](docs/v22-security-fixes.md) | **V2.2 安全修复**（认证失败关闭 / IP 抗伪造 / 生产闸门） |
| [docs/v22-city-isolation.md](docs/v22-city-isolation.md) | **V2.2 城市隔离**（迁移、上下文、22 处查询、空态） |
| [docs/v22-scoring-and-completeness.md](docs/v22-scoring-and-completeness.md) | **V2.2 评分与数据完整度**（部分失败不补零、四概念分离） |
| [docs/v22-map-and-poi-status.md](docs/v22-map-and-poi-status.md) | **V2.2 地图工作台与 POI 状态**（路线绘制、搜索竞态、五态） |
| [docs/v22-test-report.md](docs/v22-test-report.md) | **V2.2 测试报告**（26 单元 + 33 端到端，含未执行项） |
| [docs/v21-audit-report.md](docs/v21-audit-report.md) | V2.1 工程审计报告 |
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
- 纯 HTTP 部署需 `ALLOW_INSECURE_DEFAULTS=true`（生产闸门会如实报告未满足项），对外请前置 TLS；
- 城市注册表：全国 3638 条区划由 `seed-regions` 导入；新增/调整城市**不需要改代码**，只需重跑导入脚本（幂等，失效码只置 `deprecatedAt` 不删除）；
- 港澳台：已入库但 `dataConfidence=partial`，可浏览区划/边界，不参与正式分析、不允许发起采集；
- 采集 runner 为进程内实现（单副本），多副本部署前需拆独立 worker；
- 高德配额：实测受限账号连续采集会触发 `10045`，失败单元会如实记录原因，需分批或提升配额；
- 边界按需拉取并缓存，省级边界单条约 0.5 MB，首次浏览有 1–3 s 延迟；
- 搜索结果"加入图层"与候选创建只允许落在当前城市。
