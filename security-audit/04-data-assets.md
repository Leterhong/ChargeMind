# 04 数据资产清单（Data Assets）

- 数据存储：单一 PostgreSQL 16 实例（`docker-compose.yml` 服务 `db`），Prisma 6.5 访问；`prisma/schema.prisma` 共 **61 个 model**。
- 仓库内**未发现**任何数据库备份脚本、导出任务或备份配置；也未见文件系统持久化业务数据的代码（无上传功能）。业务数据全部在 PostgreSQL 中。
- 本文按“资产类别 → 承载模型/位置 → 敏感级别 → 现有保护 → 暴露面/风险”整理。

---

## 1. 数据资产总表

| 资产类别 | 载体（表/位置） | 典型字段 | 敏感级别 | 现有保护 | 主要暴露面 |
| --- | --- | --- | --- | --- | --- |
| 管理员口令 | 环境变量 `ADMIN_PASSWORD` / `ADMIN_PASSWORD_HASH` | 明文口令或 `scrypt$N$r$p$salt$hash` | **极高** | 不落库；scrypt + timingSafeEqual；未配置拒绝启动登录 | 进程环境变量；`.env` 本地文件（未入库）；`/api/health` 仅返回是否配置 |
| 加密主密钥 | 环境变量 `CONFIG_ENCRYPTION_KEY`（64 hex） | AES 密钥；派生会话密钥 | **极高** | 仅环境变量；不在任何接口返回；模式校验 | 进程环境变量；`.env`；`Dockerfile:27` 构建期占位值 |
| 会话密钥 | `SESSION_SECRET` 或派生值 | HMAC-SHA256 密钥（`chargemind:session:v1`） | **极高** | 仅环境变量/派生 | 同上 |
| 管理员会话 | `AdminSession` | `tokenHash`(sha256)、`ip`、`userAgent`、`expiresAt`、`revokedAt` | **高** | 仅存 token 哈希不存原文；HttpOnly Cookie；DB 可撤销 | 数据库；`AdminSession` 无读取接口；`ip/userAgent` 仅留痕 |
| BFYOK 模型 API Key | `ModelConfig.apiKeyEnc`、`apiKeyHint` | `v1:<iv>:<tag>:<ct>`；尾 4 位提示 | **高** | AES-256-GCM（随机 IV、认证标签）；DDP 不回传；DTO 仅 `apiKeyHint`；日志脱敏 | 数据库；仅在调用模型时服务端解密到内存；`model-config/test|probe` 可被同 `visitorId` 触发使用 |
| 模型配置元数据 | `ModelConfig` | `displayName`、`modelName`、`modelId`、`baseUrl`、`protocol`、`capabilities`、`toolCallingSupported`、`visitorId`、`scope` | 中 | 按 `cm_visitor` 归属隔离（**弱身份**，Cookie 可伪造） | API `/api/model-config` 列表/详情；页面 `/settings` |
| 高德 JSAPI 设置 | `AppSetting(key="amap_jsapi")` | `key`、`securityCode`（**明文 JSON**，服务端 JS 安全码本应只用于前端加载） | **高**（`securityCode` 可直接用于高德接口签名） | 仅管理员会话可读写；`GET /api/settings/amap` 只返回 masked hint（前 4+后 4）；不参与 `collectSecurityIssues` 判空以外的逻辑 | 数据库明文；需要管理员会话；`masked` 时前缀/后缀可见 |
| 高德 Web 服务 Key | 环境变量 `AMAP_WEBSERVICE_KEY` | 服务端 API Key | 高 | 不落库、不入日志（`amap-webservice.ts` 在 `log` 前剔除 URL）；`/api/health` 仅返回布尔 | 进程环境变量；`.env`；`ApiCallLog.params` 是否含 key 需复核（`http-client.ts:162` 记录 `redactUrl`，`apiCallLog` 在 `amap-webservice.ts:112` 用 `_url.pathname` —— 不含 query） |
| 城市与行政区划 | `City`、`Region` 等 | adcode、名称、层级、parent、dataConfidence、中心/边界 | 低-中（业务元数据） | 只读/管理员可触发刷新边界 | `/api/cities`、`/api/regions`、`/api/regions/boundary` |
| POI 与业务地理数据 | `Poi`、`PoiQueryCache`、`CityDataSnapshot`、`Candidate`、`CandidateMetrics`、`DataQuality*` 等 | 名称、地址、坐标、类别、adcode、来源、评分指标 | 中（来自高德，公开数据聚合；但体积大） | PoI 缓存表存 `payload` JSON（高德原始响应裁剪？）；仅管理员可经 API 读取 | `/api/pois`、`/api/dashboard/*`、`/api/map/context`、`/api/candidates*` |
| 采集运行数据 | `CollectionTask`、`CollectionSchedule`、`CollectionWorker`、`CollectionCheckpoint`、`CollectionAttempt`、`CollectionLog`、`DataSourceQuota`、`ApiCallLog` | 任务参数、游标、状态、错误、配额计数、调用参数 JSON | 中（`ApiCallLog.params` 含查询查询串如 keyword/location/types） | 仅管理员；Worker 以 DB 租约为准 | `/api/collect/*`、`/api/call-logs` |
| AI 调查与需求 | `Investigation`、`AgentRequirementRevision`、`AgentTask`、`AgentEvidence`、`ChatSession`、`ChatMessage`、`AgentToolCall` | `rootRequirement`(JSON)、修订、消息 `content`(自由文本)、工具入参 `args`、证据 `payload` | **中-高**（含管理员输入的商业需求与策略判断；模型输出文本） | 仅管理员会话；无字段级脱敏 | `/api/agent/**`、`/api/chat/sessions*`、`/api/agent/tasks/*` |
| 策略/审批/执行记录 | `StrategyPlan`、`StrategyTask`、`StrategyAdjustment`、`StrategyReflection`、`CounterfactualScenario`、`StrategyApproval`、`StrategyExecution`、`DecisionRevision`、`CandidateIdentity` 等 | 工具调用快照、审批人/时间、`planHash`/`inputFingerprint`、`autoChecks` JSON | 中 | 审批状态机 + 哈希指纹（完整性）；仅管理员 | `/api/agent/tasks/[id]/counterfactual/*`（含 execution run/cancel、approval decision/cancel） |
| 空间分析与结果 | `SpatialAnalysisTask`、`SpatialAnalysisResult`、`OpportunityArea` 等 | 算法参数、网格/区域结果 `metrics` JSON、`reasons` | 中 | 仅管理员；导出限当前城市 | `/api/spatial/*`、`/api/spatial/export` |
| 决策报告 | `Report` | `title`、`content`(JSON：标题/正文/表格/免责声明等)、`version`、`taskId`、`cityKey` | 中 | 导出 HTML 全量 `esc()`；`GET /api/reports?id=` 按主键直查（未校验城市） | `/api/reports`、`/api/reports/[id]`、`/api/reports/[id]/export` |
| 审计日志 | `AuditLog` | `action`、`actor`(固定 `"admin"`)、`ip`、`userAgent`、`detail` JSON、`createdAt` | 中（含 IP/UA 等个人信息） | 无删除接口（未见清理逻辑）；仅 DB 可读 | 数据库；本次未发现 `/api/audit*` 查询路由（需确认是否有页面读取） |
| 应用日志 | 进程 stdout（`logger.ts` JSON 行） | route/method/duration/status/error（按 key 脱敏） | 中 | key 名脱敏；`logger.error` 的 `err.message` 原样 | 容器日志驱动/宿主日志（非仓库控制） |
| 运行环境配置 | `.env`、docker-compose env、CI secrets | 上述全部 secrets | **极高** | `.gitignore` 排除 `.env*`（保留 `.env.example`）；`git ls-files` 仅跟踪 `.env.example` | 本地磁盘 `G:\ChargeMind\.env`（真实存在，本次未读取/未输出内容）；部署环境 |
| 前端公共配置 | 构建期 `NEXT_PUBLIC_AMAP_JSAPI_KEY`、`NEXT_PUBLIC_AMAP_SECURITY_CODE` | 高德 JSAPI Key+安全码（必须对浏览器可见） | 中（设计公开，但应配合高德域名白名单） | 内联进客户端 bundle（Next 公共 env 机制） | 任意访问者可见（`/login` 页面 JS/chunk 即可提取）；无 CSP |

---

## 2. 敏感字段与保护细节

### 2.1 加密/脱敏处理

| 字段 | 写入 | 读取/返回 | 判断 |
| --- | --- | --- | --- |
| `ModelConfig.apiKeyEnc` | `encryptSecret(apiKey)`（`crypto.ts:28-36`） | 不返回；仅服务端 `decryptSecret()` 解密用于 `Authorization: Bearer` | [有效] AES-256-GCM，IV 随机 12 字节，密文+tag 独立校验 |
| `ModelConfig.apiKeyHint` | `maskApiKey` 仅保留最后 4 位（`model-config/route.ts:38`） | 返回给前端列表 | [有效] 低于 8 位直接 `"****"`（需复核） |
| `AppSetting("amap_jsapi")` | 明文 JSON `{key, securityCode}`（`app-settings.ts:29-57`） | GET 仅 `maskedSecret()`（前 4+后 4） | [有缺陷] 库内明文；无字段级加密；但读写受管理员会话限制 |
| `AdminSession.tokenHash` | `sha256(token)` | 不返回 | [有效] |
| 登录失败/限流审计 | `detail` 不含 password | — | [有效] |
| 日志 | key 名正则匹配脱敏 | — | [有缺陷] 仅按字段名；`err.message` 和 `detail` 对象可能含内部信息 |

### 2.2 数据最小化与保留

- **未见**任何数据保留策略/TTL 清理任务（`PoiQueryCache`、`ApiCallLog`、`CollectionLog`、`AuditLog`、`ChatMessage` 等无过期清理代码，仓库内无 cron/后台清理任务；唯一后台进程是 `scripts/collection-worker.ts`）。
- **未见**数据导出/删除（GDPR 式）接口；`DELETE` 路由集中在报告删除、模型配置删除、任务删除等，均为物理删除且大多无审计。
- **备份**：仓库无 `pg_dump`/快照/备份配置；由部署方负责（未知）。

### 2.3 数据流中的副本位置

| 原始资产 | 副本/衍生位置 | 说明 |
| --- | --- | --- |
| `ADMIN_PASSWORD_HASH`/`CONFIG_ENCRYPTION_KEY` | `docker-compose.yml` 的 env 注入、容器 inspect、CI secrets | 不在仓库明文（`.env` 本地除外） |
| 模型 `apiKey`（明文） | 请求体 → `ModelConfig` 加密列（仅内存短暂持有） | 无明文落库；`apiKeyEnc` 是唯一持久化 |
| 高德 Web Key | env → `amap-webservice.ts` 请求 URL query | 可能被 `ApiCallLog` 记录（`amap-webservice.ts:112` 用 `_url.pathname`，需确认 `params` 是否带完整 URL）；`http-client` 日志 `redactUrl` 遮 `key` 参数 |
| 高德 POI 数据 | `Poi`、`PoiQueryCache.payload`、`CityDataSnapshot`、`SpatialAnalysisResult`、`Report.content`、`AgentEvidence` | 多份 JSON 副本；`PoiQueryCache.payload` 存原始响应（体量大） |
| 模型输出文本 | `ChatMessage.content`、`StrategyReflection`、`CounterfactualScenario`、`Report.content`、`AgentEvidence` | 均为纯文本/JSON 存库；展示时 React 转义或 `esc()` |
| 审计 IP/UA | `AuditLog.ip/userAgent`、`AdminSession.ip/userAgent` | 个人数据；`TRUST_PROXY=false` 时 IP 固定 `"direct"` |

---

## 3. 数据资产的接口暴露矩阵（按敏感度）

| 敏感资产 | 暴露接口 | 认证要求 | 返回内容 | 备注 |
| --- | --- | --- | --- | --- |
| 安全配置摘要 | `GET /api/health` | **无** | `config:{webserviceKey, jsapi, jsapiSource, encryptionKey, adminPasswordConfigured, logLevel}`、`security:{production, httpsEnforced, cookieSecure, trustProxy, insecureDefaultsAllowed, issues[]}`、`database:{connected, errorCode?}` | VULN-01 未授权信息泄露 |
| 模型配置（含 hint） | `GET /api/model-config`、`GET /api/model-config?id=` | 管理员 + `visitorId` 归属 | 不含 `apiKeyEnc` | 列表仅当前访问者 |
| 模型连通性/工具能力测试 | `POST /api/model-config/test`、`POST /api/model-config/probe` | 管理员 + 归属 | 延迟、模型列表/工具支持状态 | [待验证] 是否返回上游原始错误/响应片段 |
| 高德 JSAPI 配置（掩码） | `GET /api/settings/amap` | 管理员 | `{configured, masked:{key,securityCode}}` | 仅首尾 4 位 |
| 高德代理查询 | `GET /api/amap?action=...` | 管理员 | POI 列表/地址解析/行政区/天气等 | 消耗服务端 Key 配额（`api/amap` 未走 `collection-quota` 配额？需核对） |
| 报告导出 | `GET /api/reports/[id]/export` | 管理员 | `text/html` 完整内容 | 按主键直查 |
| 空间结果导出 | `GET /api/spatial/export?taskId=&kind=csv\|geojson` | 管理员 + 当前城市校验 | CSV/GeoJSON | CSV 公式注入待验证 |
| 采集与调用日志 | `GET /api/collect/tasks`、`GET /api/call-logs` | 管理员 | 任务列表、调用参数 JSON | 参数中可能有查询词 |
| Agent 任务与证据 | `/api/agent/tasks*`、`/api/chat/sessions*` | 管理员 | 需求文本、工具入参/结果、模型输出 | 含商业意图信息 |

---

## 4. 数据完整性与一致性风险（与安全相关）

| 项 | 观察 |
| --- | --- |
| 单管理员 + 无操作人区分 | `AuditLog.actor` 固定 `"admin"`；无法归因到具体自然人（单账号设计） |
| 审批与执行未分离 | 同一管理员可完成“审批→执行”；`StrategyApproval` 有哈希/版本绑定防篡改，但操作者无角色分离 |
| 跨城市引用校验不一致 | 报告 `GET /api/reports?id=` 不校验 `cityKey`；Agent 任务子资源不校验当前城市；空间导出/部分接口校验（`spatial-api-helpers.ts`）——属一致性缺陷而非多租户越权 |
| GET 副作用 | `GET /api/regions/boundary?refresh=1`（外呼+落库）、`GET /api/collect/tasks` 内 `recoverInterrupted()`（写库）——影响审计/幂等与 CSRF 面评估 |
| 写审计覆盖不全 | `POST/DELETE /api/reports`、`api/candidates/batch`、`api/simulation`、`api/decision/*` 未见 `audit()` 调用（需逐一核对） |
| 数据删除不可追溯 | `DELETE` 报告/模型配置/任务后仅剩少量审计（模型配置删除有 `model_config.delete`）；报告删除无审计 |

---

## 5. 第三方与外部数据

| 第三方 | 方向 | 数据 | 传输控制 | 备注 |
| --- | --- | --- | --- | --- |
| 高德 Web 服务（`restapi.amap.com`） | 出站（服务端） | 城市/POI/行政区边界/地址 | HTTPS（`http-client.ts` 固定 host、钉 IP、禁重定向） | Key 在 query；`ApiCallLog` 记录调用元数据 |
| 高德 JSAPI 2.0（浏览器） | 前端脚本 + 直连 | 地图瓦片/POI 搜索（若浏览器直调 JSAPI） | 浏览器原生，由高德控制 | 当前无 CSP；安全码 `securityCode` 会出现在前端配置（`amap-loader.ts`） |
| 用户自选 LLM API（BYOK，OpenAI Chat Completions 兼容） | 出站（服务端） | 调查需求文本、城市数据摘要、工具结果（写入 messages）、策略上下文 | `safeHttpsPost`：强制 https、DNS/IP 校验、钉 IP、禁 3xx、超时 60s、2MB | **数据出境/外泄面**：模型输入包含业务/城市分析数据；需要审计发送范围与脱敏；目标服务器由管理员自行配置（SSRF 已防） |
| 无其他 webhook/回调/消息队列/对象存储 | — | — | — | 全仓未发现 |

---

## 6. 尚未确认的数据相关问题

1. 目标环境数据库的实际账号权限、是否启用 TLS、备份与快照策略、是否共享/公网可达。
2. `PoiQueryCache.payload`、`SpatialAnalysisResult`、`AgentEvidence` 等 JSON 中是否夹带高德 Key、内部 URL、模型 Key 片段（需运行态/样例数据检查；只读）。
3. 模型调用（BYOK）发送给外部 LLM 的具体字段范围（`model-client.ts`/`llm.ts` 的 messages 组装是否含完整 POI/证据），以及是否对敏感信息脱敏——属数据外泄评估重点。
4. `ApiCallLog.params` 中是否记录完整请求 URL/query（含高德 Key）——需细读 `amap-webservice.ts:100-120` 与 `collection.ts`。
5. `src/lib/env.ts` 的 `CONFIG_ENCRYPTION_KEY` 在目标环境是否为真实随机值（本地 `.env` 存在但本次未读取）。
6. `Report.content` 是否会写入模型生成的任意链接/HTML（`renderReportHtml` 已转义 `<>&"'`，但链接 `href` 的协议白名单需检查：`http/https` 才允许？`esc()` 不阻止 `javascript:` 进入 href 属性——需在 `services/report.ts:198-256` 中核对 `link()` 实现）。