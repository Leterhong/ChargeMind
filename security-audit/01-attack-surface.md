# 01 攻击面清单（Attack Surface Inventory）

- 依据：对 `G:\ChargeMind` 全仓静态检索与逐路由核对（共 92 个 `route.ts`、10 个受保护页面、1 个公开登录页）
- 图例：`admin` = 路由文件内调用 `requireAdmin(req)`（仍需 middleware 会话放行）；`PUBLIC` = 未调用 `requireAdmin` 的公开入口

---

## A. 外部入口

### A.1 Web 页面（App Router）

| 路径 | 文件 | 守卫 | 说明 |
| --- | --- | --- | --- |
| `/login` | `src/app/login/page.tsx` | 公开（middleware `PUBLIC_EXACT`） | 管理员登录页；接收 `?next=`（**开放重定向问题见 02/05**） |
| `/` | `src/app/page.tsx` | 重定向 `/dashboard`（middleware 要求已登录） | 服务端 `redirect("/dashboard")` |
| `/dashboard` | `src/app/dashboard/page.tsx` | `requireAdminPage()` | 总览页 |
| `/cities`、`/cities/[adcode]` | `src/app/cities/page.tsx`、`src/app/cities/[adcode]/page.tsx` | `requireAdminPage()` | 城市数据中心 / 城市详情 |
| `/site-selection` | `src/app/site-selection/page.tsx` | `requireAdminPage()` | 智能选址/评分 |
| `/business-analysis` | `src/app/business-analysis/page.tsx` | `requireAdminPage()` | 商业分析 |
| `/competitor-analysis` | `src/app/competitor-analysis/page.tsx` | `requireAdminPage()` | 竞品分析 |
| `/scenario-simulation` | `src/app/scenario-simulation/page.tsx` | `requireAdminPage()` | 情景模拟 |
| `/decision-reports` | `src/app/decision-reports/page.tsx` | `requireAdminPage()` | 决策报告 |
| `/ai-agent` | `src/app/ai-agent/page.tsx` | `requireAdminPage()` | AI 投资调查工作台 |
| `/settings` | `src/app/settings/page.tsx` | `requireAdminPage()` | 模型/数据源/系统设置 |

- 所有页面由 `src/app/layout.tsx` 包 `AppShell`，服务端通过 `getCurrentCityResolution()` 读取 `cm_city` Cookie 解析顶栏城市。
- 页面与 API 的准入统一由 `src/middleware.ts` 执行；其 matcher 排除：`_next/static`、`_next/image`、`favicon.ico` 以及路径以 `.svg/.png/.jpg/.jpeg/.webp/.gif/.ico/.txt/.xml/.map` 结尾的请求（`src/middleware.ts:89-92`）。

### A.2 API 接口（全部 92 个 `route.ts`，按域列举）

> 以下每一行均为真实 `src/app/api/**/route.ts`；方法来自 `export async function GET/POST/PUT/PATCH/DELETE`。

**认证与健康（4，全部公开）**

| 路由 | 方法 | 鉴权 | 备注 |
| --- | --- | --- | --- |
| `/api/auth/login` | POST | PUBLIC | zod `{password}`；全局 20/10min + IP 5/10min 限流；写 `AdminSession`、`AuditLog` |
| `/api/auth/logout` | POST | PUBLIC | 无会话也返回 `{loggedOut:true, revoked:false}`；有则撤销 `AdminSession` 并清 Cookie |
| `/api/auth/me` | GET | PUBLIC | 返回 `authenticated`、`expiresAt`、`passwordConfigured` |
| `/api/health` | GET | PUBLIC | 返回 `database`、`config`、`security`、`time`（**VULN-01 配置泄露**） |

**Agent / AI 调查（30）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/agent/candidates/explain` | POST | admin（+ `assertOwnedModelConfig`） |
| `/api/agent/chat` | POST | admin（+ `assertOwnedModelConfig`） |
| `/api/agent/history` | GET | admin |
| `/api/agent/investigate` | POST | admin（+ `assertOwnedModelConfig`） |
| `/api/agent/investigations` | GET, POST | admin |
| `/api/agent/investigations/[id]` | GET | admin |
| `/api/agent/investigations/[id]/candidates/[key]` | GET | admin |
| `/api/agent/investigations/[id]/compare` | GET | admin |
| `/api/agent/investigations/[id]/reflection` | GET, POST | admin |
| `/api/agent/investigations/[id]/revisions` | GET | admin |
| `/api/agent/investigations/[id]/strategy` | GET | admin |
| `/api/agent/requirements/understand` | POST | admin（+ `assertOwnedModelConfig`） |
| `/api/agent/run` | POST | admin（可选 `chatWithUserModel`） |
| `/api/agent/sessions` | GET, DELETE | admin |
| `/api/agent/tasks` | GET | admin |
| `/api/agent/tasks/[id]` | GET, POST, DELETE | admin |
| `/api/agent/tasks/[id]/learning` | GET | admin |
| `/api/agent/tasks/[id]/learning/[learningId]` | GET | admin |
| `/api/agent/tasks/[id]/reflection` | GET, POST | admin |
| `/api/agent/tasks/[id]/reflection/[reflectionId]` | GET | admin |
| `/api/agent/tasks/[id]/reflection/context` | GET | admin |
| `/api/agent/tasks/[id]/strategy` | GET, POST | admin |
| `/api/agent/tasks/[id]/strategy/adjustments` | GET | admin |
| `/api/agent/tasks/[id]/strategy/decision` | GET | admin |
| `/api/agent/tasks/[id]/strategy/decision-revisions` | GET | admin |
| `/api/agent/tasks/[id]/strategy/evaluation` | GET | admin |
| `/api/agent/tasks/[id]/strategy/fact-chain` | GET | admin |
| `/api/agent/tasks/[id]/strategy/hypotheses` | GET | admin |
| `/api/agent/tasks/[id]/strategy/model-calls` | GET | admin |
| `/api/agent/tasks/[id]/strategy/progress` | GET | admin |
| `/api/agent/tasks/[id]/strategy/risk` | GET | admin |
| `/api/agent/tasks/[id]/strategy/trace` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual` | GET, POST | admin |
| `/api/agent/tasks/[id]/counterfactual/tools` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/analysis` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/analysis/[analysisId]/cancel` | POST | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/analyze` | POST | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval` | GET, POST | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]/plan` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]/decision` | POST | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]/cancel` | POST | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/execution` | GET, POST | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]/run` | POST | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]/outcome` | GET | admin |
| `/api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]/cancel` | POST | admin |
| `/api/agent/tools` | GET | admin |

> 注：上表 agent 路由按目录列出（含嵌套子路径）；总数以第 2 节与 `00-project-overview.md` 的 92 个 `route.ts` 为准。

**模型配置（BYOK，4）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/model-config` | GET, POST, PATCH, DELETE | admin + `visitorId` 归属校验（GET 只列本人） |
| `/api/model-config/test` | POST | admin + 归属校验（`visitorId`、`scope`） |
| `/api/model-config/probe` | POST | admin + 归属校验 |

**数据采集（5）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/collect/tasks` | GET, POST | admin |
| `/api/collect/tasks/[id]` | GET, POST, DELETE | admin |
| `/api/collect/schedules` | GET, POST, PATCH, DELETE | admin |
| `/api/collect/status` | GET | admin |

**城市 / 区域（4）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/city/switch` | GET, POST | admin |
| `/api/city/datasets` | GET, POST | admin |
| `/api/regions` | GET | admin |
| `/api/regions/boundary` | GET | admin（`refresh=1` 可强制回源高德并落库） |

**空间分析（10）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/spatial/analysis` | GET | admin |
| `/api/spatial/coverage` | GET | admin |
| `/api/spatial/opportunities` | GET | admin |
| `/api/spatial/competition` | POST | admin |
| `/api/spatial/nearby` | POST | admin |
| `/api/spatial/search` | POST, PUT | admin |
| `/api/spatial/tasks` | GET, POST | admin |
| `/api/spatial/tasks/[id]` | GET, POST, DELETE | admin |
| `/api/spatial/results/[id]` | GET | admin |
| `/api/spatial/export` | GET | admin（CSV / GeoJSON 下载） |

**决策 / 评分 / 模拟（6）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/decision/score` | GET, POST | admin |
| `/api/decision/scenario` | GET, POST | admin |
| `/api/decision/feasibility` | GET, PUT | admin |
| `/api/decision/compare` | POST | admin |
| `/api/scores` | GET, POST | admin |
| `/api/simulation` | GET, POST, DELETE | admin |

**业务查询 / 候选点（7）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/dashboard` | GET | admin |
| `/api/pois` | GET | admin |
| `/api/supply` | GET | admin |
| `/api/call-logs` | GET | admin |
| `/api/map/context` | GET | admin |
| `/api/candidates` | GET, POST | admin |
| `/api/candidates/batch` | POST, PUT | admin |

**报告（3）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/reports` | GET, POST, DELETE | admin |
| `/api/reports/[id]` | GET | admin |
| `/api/reports/[id]/export` | GET | admin（HTML，`?download=1` 触发附件下载） |

**设置与外部代理（2）**

| 路由 | 方法 | 鉴权 |
| --- | --- | --- |
| `/api/settings/amap` | GET, PUT | admin |
| `/api/amap` | POST | admin（服务端调用高德 Web 服务：`search / around / geocode / driving`） |

### A.3 WebSocket / 实时通道

- 全仓检索 `WebSocket|socket.io`：**无命中**。页面轮询（`setInterval`）调用普通 HTTP API（如 `src/features/cities/collection-panel.tsx`、`src/features/ai-agent/strategy-loop-panel.tsx`）。
- 未发现 Server-Sent Events、Next.js Server Actions（`use server` 无命中）。

### A.4 文件上传与下载

- **上传**：未发现 `FormData` / `multipart` / 上传路由 / 对象存储；无用户可写文件路径（`src` 中无 `fs.writeFile/readFile` 业务调用）。
- **下载/导出**：
  - `GET /api/reports/[id]/export`：`renderReportHtml()` 生成自包含 HTML 返回（`text/html; charset=utf-8`；`?download=1` 时 `Content-Disposition: attachment`）；所有插值经 `esc()` 转义（`src/services/report.ts:192-255`）。
  - `GET /api/spatial/export?resultId=&format=csv|geojson`：`resultToCsv()` / `resultToGeoJson()`（`src/services/spatial-engine-service.ts:465+`）；要求结果 `cityAdcode` 等于当前城市。
  - 静态资源：`public/mascot.svg`、`src/app/icon.svg` 等（middleware matcher 对图片/静态扩展名直接排除）。
  - Next.js 内置 `/_next/image` 图片优化端点（middleware matcher 排除，本次审计作为框架信任边界列入 02 文档）。

### A.5 回调接口 / 第三方 Webhook

- 全仓检索 `webhook|callback`：**无业务回调/Webhook 入口**，无外呼第三方回调注册。

### A.6 管理后台

- 本系统全部业务页面即管理员后台（单管理员模型）；无独立的 `/admin` 前缀。
- 关键管理操作入口：`/settings`（`/api/settings/amap`、`/api/model-config*`）、`/api/collect/*`（采集任务与计划）、`/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]/decision`（审批决策）、`.../execution/[executionId]/run`（执行已批准计划）、`/api/reports`（生成/删除）、`/api/candidates/batch`、`/api/simulation`。

### A.7 其他框架层暴露面

- `/_next/static/*` 静态 chunk（公开）；打包产物包含客户端 JS（含页面交互逻辑）。
- `/_next/image?url=&w=&q=`（middleware matcher 排除；Next.js 15.5.29 默认本地图片优化，next.config.mjs 未配置 `images.remotePatterns`）。
- RSC / Flight 请求（`RSC: 1` 请求头）走同一页面路由与 middleware。

---

## B. 身份与权限

### B.1 注册 / 登录 / 退出

| 能力 | 状态 | 证据 |
| --- | --- | --- |
| 注册 | **不存在**（单管理员） | 无注册路由；`SECURITY.md`、登录页说明“单管理员访问控制” |
| 登录 | `POST /api/auth/login` | `src/app/api/auth/login/route.ts`；zod 校验；双层限流；`verifyAdminPassword()` |
| 退出 | `POST /api/auth/logout` | `src/app/api/auth/logout/route.ts`；`revokeSession(req)` 置 `AdminSession.revokedAt` |
| 当前会话查询 | `GET /api/auth/me` | 返回 `authenticated`、`expiresAt`、`passwordConfigured` |

### B.2 Token 签发与验证

- 签发：`issueSession(meta)`（`src/lib/auth.ts:64`）→ `signSession({sub:"admin",iat,exp})`（`src/lib/auth-token.ts:69`）→ Cookie `cm_sess` + `AdminSession` 记录（`tokenHash`）。
- 验证：`verifySession(token)`（Edge 可用，验 HMAC + `exp` + `sub==="admin"`）与 `validateSessionToken(token)`（数据库记录存在 + 未撤销 + 未过期）。所有 API 用 `requireAdmin(req)` → `validateSessionToken`；页面用 `requireAdminPage()` → 同函数。
- 无刷新令牌（refresh token）、无 remember-me；8 小时固定 TTL；无会话滑动续期逻辑（需在 03 文档复核）。

### B.3 Session 管理

- 存储：`AdminSession` 表（`prisma/schema.prisma:254-264`）：`tokenHash` 唯一、`ip`、`userAgent`、`expiresAt`、`revokedAt`、`createdAt`。
- 撤销：登出只撤销当前 token；无“登出全部会话”接口；过期记录无清理任务（未见清理代码）。
- Cookie：`HttpOnly; SameSite=Lax; Path=/; Max-Age=28800; Secure=条件`（`sessionCookieOptions()`，`src/lib/auth-token.ts:101`）。

### B.4 角色与权限

- 无角色表、无 RBAC；仅“管理员”单角色。所有 `admin` 路由之间无权限差异。
- 管理员操作（示例）：`PUT /api/settings/amap`、`POST/PATCH/DELETE /api/model-config`、`POST/DELETE /api/collect/tasks`、审批与执行接口、`POST/DELETE /api/reports`、`POST /api/candidates/batch`。

### B.5 用户数据隔离

| 隔离维度 | 载体 | 实现 | 证据 |
| --- | --- | --- | --- |
| 城市维度 | Cookie `cm_city`（6 位 adcode） | `getCurrentCityResolution()` 校验行政区域存在且 `dataConfidence==="full"`；显式跨城参数被 `requireCurrentCity()` 拒绝 403；多处路由比对 `cityKey/cityAdcode` | `src/lib/city-context.ts`、`src/lib/spatial-api-helpers.ts`、`src/app/api/candidates/route.ts`、`src/app/api/reports/route.ts` 等 |
| 模型配置维度 | Cookie `cm_visitor`（UUID，middleware 下发）→ 请求头 `x-cm-visitor` | `ModelConfig` 按 `visitorId` + `scope="visitor"` 过滤；`assertOwnedModelConfig()`、`PATCH/DELETE/probe/test` 校验归属 | `src/middleware.ts:40-45`、`src/lib/visitor.ts`、`src/lib/model-config-access.ts`、`src/app/api/model-config/route.ts` |
| 多用户隔离 | 无 | 单管理员，所有业务表无 userId 字段；无多租户设计 | `prisma/schema.prisma` |

- 注意：`cm_city` 与 `cm_visitor` 均为客户端 Cookie；middleware 对已有 `cm_visitor` **不校验格式/来源**（`existingVisitor ?? crypto.randomUUID()`），可被调用方自设（详见 02、03 文档）。

### B.6 管理员操作清单（需重点审计的高权动作）

- 模型配置：创建/修改/删除/测试/探测（触发对外 HTTPS 请求并使用加密保存的 API Key）。
- 设置：`PUT /api/settings/amap` 写入/清除高德 JSAPI Key 与 securityCode。
- 采集：创建任务（触发对高德 API 的分页调用与 DB 批量 upsert）、取消/删除任务、创建/修改/删除采集计划。
- Agent：发起调查任务（消耗 LLM Token）、审批（approve/reject）、执行已批准计划（`runTool` 真实工具调用）与取消。
- 数据：评分、模拟、候选点批量导入/更新、报告生成/删除。

---

## C. 数据资产

### C.1 数据库模型（61 个 model，`prisma/schema.prisma`）

| 域 | 模型 | 敏感度/说明 |
| --- | --- | --- |
| 模型配置 | `ModelConfig` | **高**：`apiKeyEnc`（AES-256-GCM 密文）、`apiKeyHint`（尾 4 位）、`baseUrl`、`visitorId`、`scope` |
| 应用配置 | `AppSetting` | **高**：`amap_jsapi` 值内含高德 JSAPI `key` 与 `securityCode`（明文 JSON） |
| 会话/审计 | `AdminSession`、`AuditLog` | **高**：会话 `tokenHash`（sha256）、IP、User-Agent；审计含操作明细 |
| 平台地理数据 | `AdministrativeRegion`、`RegionBoundary`、`CityDataset`、`CityDataSnapshot`、`Poi`、`PoiChange`、`PoiQueryCache`、`DataSourceQuota`、`SupplySnapshot`、`ApiCallLog` | 中：POI/边界/数据版本；`ApiCallLog.params` 存调用参数（不含 Key，由调用层保证） |
| 候选与评分 | `Candidate`、`CandidateMetrics`、`CandidateIdentity`、`CandidateMatch`、`CandidateChange`、`DecisionScore`、`Score`、`FeasibilityRecord`、`Simulation`、`SpatialAnalysisTask`、`SpatialAnalysisResult`、`SpatialOpportunityArea`、`AnalysisRun` | 中：业务分析结果 |
| Agent / 策略 | `ChatSession`、`ChatMessage`（原始用户输入与模型输出）、`AgentToolCall`（args/结果摘要/evidence）、`AgentTask`、`Investigation`、`AgentRequirementRevision`、`AgentEvidence`、`AgentCandidate`、`AgentDecision`、`StrategyPlan`、`StrategyTask`、`InvestigationHypothesis`、`EvidenceHypothesisRelation`、`DecisionHypothesis`、`DecisionRevision`、`StrategyAdjustment`、`StrategyModelCall`、`StrategyReflection`、`ReflectionFinding`、`CounterfactualScenario`、`CounterfactualAnalysis`、`StrategyApproval`、`StrategyExecution`、`StrategyExecutionCall`、`StrategyOutcome`、`StrategyEffectiveness`、`StrategyLearningRecord` | 中-高：任务输入（自然语言）、模型调用记录、审批/执行快照 |
| 采集 | `CollectionTask`、`CollectionWorker`、`CollectionCheckpoint`、`CollectionAttempt`、`CollectionLog`、`CollectionSchedule` | 中：任务 cursor、错误摘要、租约 |
| 报告 | `Report` | 中：`content` JSON（决策报告正文、证据链） |

> 共 61 个 model；本次未连接数据库核对实际数据量或数据主体。

### C.2 敏感字段/机密

| 资产 | 存放位置 | 保护方式 | 风险备注 |
| --- | --- | --- | --- |
| 管理员密码 | 环境变量 `ADMIN_PASSWORD` / `ADMIN_PASSWORD_HASH` | scrypt + `timingSafeEqual`；无默认值 | 若配置 `ADMIN_PASSWORD` 明文存于 `.env`（仓库外） |
| 会话签名密钥 | `SESSION_SECRET` 或由 `CONFIG_ENCRYPTION_KEY` 派生 | HMAC-SHA256；缺省派生 | 轮换 `CONFIG_ENCRYPTION_KEY` 会使会话全部失效 |
| 配置加密密钥 | `CONFIG_ENCRYPTION_KEY`（64 hex） | 仅环境变量注入；未入库 | 泄露可解密所有 `ModelConfig.apiKeyEnc` |
| 模型 API Key | DB `ModelConfig.apiKeyEnc`；请求内存 | AES-256-GCM（`encryptSecret`/`decryptSecret`）；DTO 不回传 | `apiKeyEnc` 与密文共用密钥；`apiKeyHint` 只存尾 4 位 |
| 高德 Web 服务 Key | 环境变量 `AMAP_WEBSERVICE_KEY` | 仅服务端使用 | 出现在上游请求 query |
| 高德 JSAPI Key/SecurityCode | DB `AppSetting("amap_jsapi")` 明文 JSON 或构建期 `NEXT_PUBLIC_*` | GET 接口脱敏（`toPublicSetting`）；官方定位为前端可见 | `AppSetting.value` 明文；直接读库/导出即泄露 |
| 数据库口令 | `DATABASE_URL`（环境变量/ compose `.env`） | compose 强制必填 | `collectSecurityIssues()` 会检查弱口令 |
| 会话令牌 | 浏览器 Cookie `cm_sess` | HttpOnly + SameSite=Lax + 条件 Secure | `cookieSecureEnabled()` 在靶标上为 false |
| 访客标识 | Cookie `cm_visitor` | HttpOnly | 非机密，但作为模型配置归属依据 |
| 审计日志 | `AuditLog` | 仅管理员接口可间接触达（无专门查询接口） | 含 IP/UA 操作明细 |
| 原始对话/模型输出 | `ChatMessage.content`、`Agent*` 各类 JSON | 仅管理员 API 可读 | 含用户输入与 LLM 返回 |

### C.3 文件与附件

- 无用户上传文件；无附件存储目录。
- 导出物：报告 HTML（`/api/reports/[id]/export`）、空间分析 CSV/GeoJSON（`/api/spatial/export`）。
- 静态资产：`public/mascot.svg`、`src/app/icon.svg`（构建产物）。

### C.4 数据库备份

- 仓库内**未发现**备份脚本/定时备份任务；`docker-compose.yml` 使用命名卷 `pgdata:/var/lib/postgresql/data`（数据持久化），无备份/恢复流程定义。

### C.5 日志与缓存

| 类型 | 位置 | 内容 |
| --- | --- | --- |
| 应用日志 | stdout JSON（`src/lib/logger.ts`） | `model_call`（configId/modelId/host）、`llm_tool_call`、`task_*` 等；按字段名正则 `key|secret|password|token|authorization` 替换为 `[REDACTED]` |
| 审计日志 | `AuditLog` 表 | `login.success`/`login.fail`/`login.rate_limited`/`logout`/`model_config.*`/`amap_jsapi.update`/`city.switch`/`agent_task.start` 等 |
| 采集日志 | `CollectionLog`、`CollectionAttempt`、`CollectionTask.lastError/errorSummary` | Worker 运行与错误摘要 |
| 缓存表 | `PoiQueryCache`（queryHash 为键，存 params/payload）、`RegionBoundary`、`CityDataset`、`CityDataSnapshot` | 高德响应缓存与数据快照 |
| 进程内缓存 | `rate-limit.ts` 的 `buckets: Map<string, Bucket>` | 登录失败计数/限流窗口（单实例、重启丢失） |

---

## D. 信任边界

| 边界 | 数据流（来源 → 去向） | 当前控制 | 重点文件 |
| --- | --- | --- | --- |
| D1 用户输入 → 数据库 | HTTP body/query → zod → Prisma（`prisma.*`）/ 少量 `$queryRaw`/`$executeRaw` | 大多数路由 `schema.parse`；Prisma 参数化；`$queryRaw` 使用模板标签参数化（`services/collection-worker.ts:53`、`strategy-reflection.ts:1273`、`candidate-lifecycle.ts:236`、`region.ts:208` 的 `Prisma.sql` 参数数组） | `src/app/api/**/route.ts`、`src/services/**` |
| D2 用户输入 → 系统命令 | 无 | `src/` 中未发现 `child_process`/`exec`/`spawn`/`eval`/`new Function` | 全仓 grep 无命中 |
| D3 外部 URL → 服务端请求 | ① 管理员配置的模型 `baseUrl`（`POST /api/model-config`）→ `safeHttpsPost`；② 高德固定 `https://restapi.amap.com`（`getJson`）；③ 框架 `/_next/image`（`url` 查询参数） | ① `assertSafeUrl`（仅 https、禁 userinfo、禁特权端口、黑名单主机）+ `resolveAndValidateHost`（解析后逐 IP 校验私网/保留/链路本地，IPv6 保守白名单）+ `pinnedLookup` 连接钉住 IP + 不跟随重定向 + 超时 + 2MB 上限；PATCH 不允许改 baseUrl。② 固定 BASE，参数经 `URLSearchParams` 编码。③ 需在第二阶段验证 `images` 配置（`next.config.mjs` 未配置 remotePatterns） | `src/lib/ssrf-guard.ts`、`src/services/model-client.ts`、`src/lib/ai-agent/llm.ts`、`src/services/amap-webservice.ts`、`src/lib/http-client.ts` |
| D4 文件上传 → 文件处理 | 无上传 | 不适用 | — |
| D5 AI 模型输出 → 业务执行逻辑 | LLM 文本/工具调用 → 解析（zod）→ 写入 `AgentEvidence`/`Strategy*` → 审批 → 执行计划 → `runTool()` 执行 | LLM 工具名映射到 `TOOL_DEFS` 注册表并用 `def.schema.parse` 校验参数（`model-runner.ts:591`、`tools.ts:647`）；执行计划只读“已批准的分析快照”，工具白名单校验（`strategy-execution-plan.ts:142-158,180-184`）；可信度由服务端 `computeTrust()` 计算，模型不能覆盖（`trust.ts`）；模型输出不直接写业务表（`tools.ts` 头部注释：工具只读） | `src/lib/ai-agent/model-runner.ts`、`src/lib/ai-agent/tools.ts`、`src/lib/agent/execution/*`、`src/services/strategy-engine.ts`、`src/services/strategy-advisor.ts` |
| D6 第三方 API 返回值 → 内部系统 | 高德 `place/text`、`place/around`、`geocode/geo`、`direction/driving`、`district` 响应 → 解析 → `Poi`/`RegionBoundary`/`CityDataset`/`Snapshot` 入库；用户模型响应 → `ModelConfig.capabilities`、对话与策略文本 | `getJson` 仅 JSON；调用层按 `status/infocode` 判定；写入前数值/字段转换（如 `Number.isFinite` 过滤坐标）；模型 HTTP 错误不回显响应体（`model-client.ts:53-56`） | `src/services/amap-*.ts`、`src/services/collection.ts`、`src/services/region.ts`、`src/services/model-client.ts` |

---

## E. 攻击面观察（供第二阶段验证）

1. **公开入口极小但信息量集中**：4 个公开路由中 `/api/health` 已确认泄露配置与安全开关（VULN-01）；`/api/auth/me` 泄露 `passwordConfigured`；`/api/auth/login` 暴露限流行为与错误差异。
2. **全部业务 API 依赖单点 `requireAdmin`**：需验证 92 路由逐一在**每个导出 HTTP 方法**内正确调用（本次仅文件级检查到“含 requireAdmin”，需逐方法核对是否存在某方法漏掉守卫或先执行副作用后鉴权）。
3. **middleware matcher 排除静态扩展名**：`.map/.txt/.xml/.svg/...` 结尾路径跳过准入；需验证是否存在可通过路径归一化/参数触达业务处理器的组合。
4. **写操作缺 CSRF Token**：`SameSite=Lax` 对跨站 POST 有缓解，但对顶层 GET 导航不阻断；需审计所有 GET 是否有状态变更副作用（如 `/api/regions/boundary?refresh=1`、`/api/collect/tasks` 的 `recoverInterrupted()`、各查询接口的惰性写/恢复行为）。
5. **AI Agent 面**：提示词注入 → 模型工具调用 → `runTool` 的真实工具（只读数据但可写 `AgentEvidence`、`AgentToolCall`、`StrategyAdjustment` 等）与审批/执行状态机；需验证跨任务/跨城/预算约束与并发状态竞争。
6. **BYOK 面**：`baseUrl` SSRF 防线是否可被 IPv6/域名重绑定/证书/端口绕过；`cm_visitor` 自设与模型配置归属；`probe` 响应对 `ModelConfig.capabilities` 写入内容。
7. **导出面**：报告 HTML 转义完整；CSV 需核对 `csvEscape` 是否防公式注入（`= + - @` 前缀）与 `Content-Disposition` 文件名注入（文件名来自服务端拼接而非用户输入）。
8. **Cookie 与传输**：`/api/health` 自报 `httpsEnforced=false`、`cookieSecure=false`；`sessionCookieOptions()` 依赖环境变量，需核对生产部署值。