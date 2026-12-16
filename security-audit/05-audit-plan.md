# 05 审计计划与风险地图（Audit Plan）

- 本文件给出第二阶段（漏洞审计与验证）的优先级、每个高风险模块的审计理由、可能攻击类型、需追踪文件/接口、所需测试账号与环境。
- 排序依据：外部可达性 × 未授权/低权限可达性 × 数据敏感度 × 代码复杂度 × 已有控制薄弱点。

---

## 1. 风险地图（模块优先级）

### P0 — 认证准入与信息暴露边界

| 项 | 内容 |
| --- | --- |
| 模块 | 准入中间件、登录流程、健康检查、会话管理 |
| 为什么有风险 | ① `/api/health` 公开返回 config/security/database 详情（已确认 VULN-01）；② 登录 `next` 参数开放重定向（已确认 VULN-02）；③ middleware 的 HTTPS 重定向用 `x-forwarded-host` 拼目标 host；④ matcher 排除 `.map/.txt/.xml/.svg/.png...` 后缀；⑤ 访客 Cookie 无格式校验；⑥ 缺 CSP/HSTS、`X-Powered-By` 未关 |
| 可能攻击类型 | 未授权信息收集；开放重定向/钓鱼；Host 头注入/缓存投毒；中间件绕过（路径规范化、后缀排除、编码差异）；CSRF（依赖 Lax + GET 副作用）；会话固定/撤销面 |
| 需追踪文件 | `src/middleware.ts`、`src/lib/auth.ts`、`src/lib/auth-token.ts`、`src/lib/rate-limit.ts`、`src/lib/cookie-options.ts`、`src/lib/visitor.ts`、`src/lib/page-guard.ts`、`src/app/api/health/route.ts`、`src/app/api/auth/*/route.ts`、`src/app/login/page.tsx`、`src/features/auth/login-form.tsx`、`next.config.mjs` |
| 需检查接口 | `GET /api/health`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`GET /login?next=`、`/_next/image?url=`；任意受保护路径的畸形/双斜杠/编码变体 |
| 需要测试账号 | 无需登录（未授权面）；1 个管理员测试账号（登录/会话面） |
| 需要测试环境 | 隔离测试实例，`TRUST_PROXY` 分别 false/true 两套；模拟反代（至少 Nginx/Caddy 一层）验证 `X-Forwarded-*` 处理 |

### P0 — AI Agent 模型输出 → 工具执行与审批执行边界

| 项 | 内容 |
| --- | --- |
| 模块 | LLM 工具调用、模型运行器、策略执行计划、反事实/审批/执行状态机 |
| 为什么有风险 | 数据流从外部 LLM（BYOK，不可信输出）进入服务端工具执行与数据库写入；虽有多层控制（工具注册表 `TOOL_DEFS`、`schema.parse`、`assertCity`、`buildExecutionPlan` 基于已批准快照、hash 校验），但存在提示词注入、工具调用映射、状态机竞态、Mass assignment、预算绕过等经典风险点；且审批与执行同一管理员，无角色分离 |
| 可能攻击类型 | 提示词注入→越权工具调用/参数注入（如传入其他城市 adcode、越界参数、非白名单工具名）；伪造 tool_call 参数/名称；审批记录/快照参数篡改（绕过 hash 或利用未覆盖字段）；重放/并发执行；预算与超时绕过；模型输出 XSS/链接注入（若进入报告 href）；SSRF 变体通过 baseUrl |
| 需追踪文件 | `src/lib/ai-agent/model-runner.ts`、`model-tools.ts`、`tools.ts`、`llm.ts`、`trust.ts`、`strategy-engine.ts`、`token-budget.ts`、`src/lib/agent/execution/strategy-execution-plan.ts`、`strategy-execution.ts`、`candidate-lifecycle.ts`、`strategy-reflection.ts`、`reflection-engine.ts`、`counterfactual-engine.ts`、`decision-history.ts`、`investigation.ts`、`src/app/api/agent/**`、`src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/**` |
| 需检查接口 | `POST /api/agent/investigate`、`POST /api/agent/chat`、`POST /api/agent/run`（核对 `configId` 是否归属校验）、`POST /api/agent/requirements/understand`、`POST /api/agent/tasks/[id]/counterfactual`、`.../approval`、`.../approval/[approvalId]/decision`、`.../execution`、`.../execution/[executionId]/run`、`.../cancel`、`POST /api/agent/tasks/[id]/reflection`、`POST /api/agent/tasks/[id]/report`、所有带 `[id]` 嵌套路由 |
| 需要测试账号 | 1 个管理员测试账号；1 个可用的 BYOK 模型配置（建议指向本地受控的 mock OpenAI 兼容服务，位于受控公网 HTTPS 域名以通过 SSRF 校验——或用测试环境白名单/自签 CA 方案，见“测试环境”） |
| 需要测试环境 | 独立测试 DB（`docker compose` 启 db + web + worker）；可控 mock LLM 服务（能任意伪造模型响应/`tool_calls`）；可调 `ALLOW_INSECURE_DEFAULTS`、`TRUST_PROXY` 的测试编排 |

### P1 — 服务端出站请求（BYOK SSRF）与密钥边界

| 项 | 内容 |
| --- | --- |
| 模块 | `safeHttpsPost`、`model-client.ts`、`llm.ts`；模型配置 CRUD；`getJson` |
| 为什么有风险 | 出站目标（`baseUrl`）由管理员配置，虽经 `assertSafeUrl` + DNS 校验 + IP 钉住，但任何边界语义偏差（尾点域名、IPv6 表示、URL 解析差异、重定向、连接复用、错误信息回显）都可导致 SSRF 或内网探测；`getJson` 无私网校验（仅靠调用方固定 host）；`api/model-config/test|probe` 会把响应/错误返回给客户端 |
| 可能攻击类型 | SSRF（内网/元数据/本地回环/非标准端口）；DNS Rebinding；通过错误信息/延迟侧信道探测内网；Key 泄露（错误回显、审计 detail、日志） |
| 需追踪文件 | `src/lib/ssrf-guard.ts`、`src/lib/http-client.ts`、`src/services/model-client.ts`、`src/lib/ai-agent/llm.ts`、`src/app/api/model-config/route.ts`、`src/app/api/model-config/test/route.ts`、`src/app/api/model-config/probe/route.ts`、`src/services/amap-webservice.ts`、`src/lib/model-config-access.ts`、`src/lib/visitor.ts` |
| 需检查接口 | `POST /api/model-config`、`PATCH /api/model-config`、`POST /api/model-config/test`、`POST /api/model-config/probe`、`GET /api/model-config`（归属校验/IDOR）、`GET /api/amap?action=*` |
| 需要测试账号 | 管理员测试账号 + 一个受控测试 `cm_visitor` Cookie（验证跨 visitor IDOR） |
| 需要测试环境 | 内网靶机（不同端口/私网 IP）与公网可控 HTTPS 域名（可切 DNS 记录做 Rebinding 测试，或使用通配 DNS + 短 TTL 服务）；禁止对生产网络探测 |

### P1 — 数据接口越权/IDOR 与输入注入

| 项 | 内容 |
| --- | --- |
| 模块 | 报告、候选点、空间、模拟、决策、采集、`[id]` 资源路由 |
| 为什么有风险 | 92 路由中大量 `[id]` 直接主键查询；城市一致性校验只在部分接口（`spatial-api-helpers.ts`/`requireCurrentCity`）实现；`/api/reports?id=`、`/api/reports/[id]` 未校验城市；`/api/reports` POST 校验 candidate 城市；zod 覆盖需逐路由确认；可能存在 GET 副作用（CSRF 面） |
| 可能攻击类型 | 越权访问其他城市/其他受试者数据（同管理员下为逻辑一致性缺陷，但需记录）；参数注入（数组/对象/类型混淆、超大 JSON、超长字符串）；NoSQL/JSON 路径注入（Prisma JSON 过滤）；SQL 注入复核（原生 SQL 与动态排序/分页参数）；CSV/报告输出注入 |
| 需追踪文件 | `src/app/api/reports/**`、`api/candidates/**`、`api/spatial/**`、`api/simulation/**`、`api/decision/**`、`api/collect/**`、`api/pois/route.ts`、`api/map/context/route.ts`、`src/services/report.ts`、`src/services/spatial-engine-service.ts`、`src/services/collection.ts`、`src/lib/spatial-api-helpers.ts`、`src/lib/api-helpers.ts`、`src/lib/errors.ts` |
| 需检查接口 | `GET/POST/DELETE /api/reports`、`GET/DELETE /api/reports/[id]`、`GET /api/reports/[id]/export`、`GET /api/spatial/export`、`POST /api/spatial/*`、`POST /api/candidates/batch`、`GET /api/pois`、`POST /api/collect/tasks`、`GET /api/collect/tasks`、`POST /api/collect/schedules` |
| 需要测试账号 | 管理员测试账号（全部路由均需）；准备两个城市数据与跨城资源样本 |
| 需要测试环境 | 独立测试 DB，seed 数据；浏览器/HTTP 客户端；Excel/LibreOffice 用于验证 CSV 公式注入 |

### P2 — 采集 Worker 与后台任务

| 项 | 内容 |
| --- | --- |
| 模块 | `scripts/collection-worker.ts`、`services/collection-worker.ts`、`services/collection.ts`、`services/collection-quota.ts`、`services/amap-*.ts` |
| 为什么有风险 | 后台进程以数据库为消息队列，原生 SQL 租约/认领；任务参数来自 API（categories、cityAdcode）；写入量大、状态机复杂；多 worker 并发/租约过期恢复；GET 触发 `recoverInterrupted()` |
| 可能攻击类型 | 任务参数注入（耗尽配额、异常类型/坐标、SSRF（若参数影响上游 URL））；并发/重放导致重复写或数据错乱；租约饥饿/取消竞态；日志注入 |
| 需追踪文件 | `scripts/collection-worker.ts`、`src/services/collection-worker.ts`、`services/collection.ts`、`services/collection-quota.ts`、`services/amap-poi.ts`、`services/amap-webservice.ts`、`services/amap-district.ts`、`src/app/api/collect/**`、`api/regions/boundary/route.ts` |
| 需检查接口 | `POST /api/collect/tasks`、`POST /api/collect/tasks/[id]`、`DELETE /api/collect/tasks/[id]`、`GET /api/collect/tasks`、`POST /api/collect/schedules`、`GET /api/regions/boundary?refresh=1` |
| 需要测试账号 | 管理员测试账号；测试环境需可 mock 高德上游（或限速/配额调小）避免消耗真实 Key 配额 |
| 需要测试环境 | docker compose 启 worker；测试高德 mock 域名不可行（代码固定 `restapi.amap.com`）→ 需在测试环境用网络层 mock（本地 DNS/代理 + CA）或使用低配额限制 + 真实调用少量样本 |

### P2 — 部署、配置与依赖面

| 项 | 内容 |
| --- | --- |
| 模块 | Dockerfile/compose/entrypoint、CI、`.env` 管理、依赖版本、安全响应头 |
| 为什么有风险 | `ALLOW_INSECURE_DEFAULTS=true` 可关闭生产安全闸门；`docker-entrypoint.sh` 在 migrate 失败时回退 `db push`；构建期占位密钥；CI 无 secret 扫描/SCA；缺少 CSP/HSTS；`next@15.5.29` 等依赖 CVE 需比对；本地 `.env` 明文 | 
| 可能攻击类型 | 配置错误导致的明文传输/弱 Cookie；镜像构建上下文泄露（如 `.env` 被打入镜像？`.dockerignore` 需核对）；CVE 利用（Next.js、Prisma、ECharts 等前端库已知 XSS 链）；供应链攻击（npm 包） |
| 需追踪文件 | `Dockerfile`、`.dockerignore`、`docker-compose.yml`、`docker-entrypoint.sh`、`.github/workflows/ci.yml`、`package.json`/`package-lock.json`、`next.config.mjs`、`.env.example`、`README.md` |
| 需检查接口 | 不必接口级；以配置审阅 + 运行镜像检查（`docker inspect`/`docker history`）+ 依赖扫描为主 |
| 需要测试账号 | 无 |
| 需要测试环境 | 本地 Docker 构建环境；SCA 工具（`npm audit`/OSV/Grype/Trivy，离线可用时） |

### P3 — 信息泄露细节、日志与错误处理、前端输出

| 项 | 内容 |
| --- | --- |
| 模块 | `logger.ts`、`errors.ts`、页面/报告/CSV 导出、前端组件 |
| 为什么有风险 | 错误 `detail`/`err.message` 进入响应或日志；报告 `href` 协议未确认；CSV 公式注入未确认；模型文本进入前端 `<a href>`/提示词；`docs/` 历史审计文档可能泄露内部实现细节 |
| 可能攻击类型 | 信息泄露、XSS（低概率，React 转义）、CSV 注入、日志注入 |
| 需追踪文件 | `src/lib/logger.ts`、`errors.ts`、`services/report.ts`、`services/spatial-engine-service.ts`、`src/features/**`、`docs/**` |
| 需检查接口 | 所有返回 `error.detail` 的接口；导出接口 |
| 需要测试账号 | 管理员测试账号 |
| 需要测试环境 | 测试实例 + 浏览器 |

---

## 2. 审计优先级（建议顺序）

| 优先级 | 审计包 | 目标 | 产出 |
| --- | --- | --- | --- |
| 1 | 准入层与认证 | 复现/确认 VULN-01、VULN-02；核验 `X-Forwarded-Host` 重定向、matcher 排除、`/_next/image`、HSTS/CSP 缺失、Cookie 策略、`cm_visitor` 伪造、GET 副作用 CSRF、限流绕过（`TRUST_PROXY` 两态、全局桶重置、并发） | 漏洞清单（严重度+证据） |
| 2 | 路由级授权与输入校验矩阵 | 92 路由 × 方法 × 守卫位置 × zod schema × 资源归属；重点审查 `[id]` 直查、报告/空间/候选/采集 | 权限矩阵修订 + 缺陷列表 |
| 3 | Agent 执行链 | 模型输出→工具名映射→`runTool`→审批/执行计划/hash/预算；提示词注入实验（mock LLM 返回恶意 `tool_calls`/参数） | 信任边界缺陷与 PoC |
| 4 | BYOK SSRF 实测 | `assertSafeUrl`/DNS/IP 钉住边界：域名尾点、IPv6、DNS Rebinding（以测试 DNS 服务器）、端口、错误回显、IDOR（`visitorId`） | SSRF 结论与 PoC |
| 5 | 数据与格式安全 | 导出文件（HTML/CSV/GeoJSON）注入、日志脱敏、错误回显、敏感字段扫描（测试 DB 中查 `ApiCallLog`/`PoiQueryCache`/`AgentEvidence` 是否夹带密钥） | 数据安全缺陷列表 |
| 6 | 后台 Worker、部署与依赖 | 采集任务参数/并发/租约；docker 镜像内容（`docker history`/tar 检查 `.env` 是否入镜像）、entrypoint 回退、SCA/依赖 CVE | 部署安全结论 |

---

## 3. 测试环境与测试账号需求

### 3.1 测试账号

| 账号 | 用途 | 备注 |
| --- | --- | --- |
| 无（匿名） | 未授权面测试（health、login 限流、`next` 重定向、中间件绕过） | 无需凭据 |
| 管理员测试账号 1 个 | 受保护接口全部功能测试 | 测试环境自行设置 `ADMIN_PASSWORD`（或 `ADMIN_PASSWORD_HASH`）；**不得**使用生产/靶标口令 |
| 两个 `cm_visitor` 测试 Cookie | 验证 BYOK 归属隔离与 IDOR | 通过测试实例的 middleware 自动签发或手动设置 |
| 可控 LLM Mock（非账号） | 模拟模型输出/恶意 tool_calls | OpenAI Chat Completions 兼容，HTTPS |

### 3.2 测试环境

1. **独立部署实例**：`docker compose`（db + web + worker）在隔离网络（如本机/专用测试主机/云 VM），数据库用独立数据卷与测试数据（`prisma/seed.ts` + 城市样本），`NEXT_PUBLIC_AMAP_*` 可使用测试 Key 或留空（仅影响地图/JSAPI，不影响多数接口）。
2. **环境变量矩阵**：至少三套配置分别验证 `<ALLOW_INSECURE_DEFAULTS=true, TRUST_PROXY=false>`、`<ALLOW_INSECURE_DEFAULTS=false, FORCE_HTTPS=true, COOKIE_SECURE=true, TRUST_PROXY=true>`、以及带前置反代（Nginx/Caddy 模板需自建，不在仓库内）的组合。
3. **可控网络条件**：用于 SSRF 验证的内网靶标（私网 IP:80/443/8080 等）、公网可控 HTTPS 域名（测试用证书/域名）、DNS 测试（Rebinding）。
4. **Mock 外部依赖**：可控 LLM 服务；高德上游因固定 `restapi.amap.com`，需控制配额或在测试网络做透明代理/CA 注入（或仅做少量真实调用并读 `ApiCallLog`）。
5. **工具**：HTTP 客户端（curl/脚本）、浏览器、Excel/LibreOffice（CSV 注入验证）、Docker CLI、`npm audit`/Trivy/OSV-Scanner（依赖扫描）、`git-secrets`/gitleaks（secret 扫描）。
6. **边界**：所有测试仅针对自有测试实例，不得对靶标 `43.164.0.215:8080` 进行破坏性/压力测试；不修改业务代码（第二阶段若发现漏洞仅记录）。

---

## 4. 第二阶段审计检查清单（可直接执行）

### 4.1 认证/准入
- [ ] 未登录态遍历全部 92 路由的全部 HTTP 方法，确认仅 4 个公开路由返回非 401（核对实际状态码，不只看文件）。
- [ ] 验证 `GET /api/health` 返回字段与生产含义（VULN-01 复核与定级）。
- [ ] 验证 `/login?next=//evil.example`、`/\evil.example`、`/login?next=https://...` 行为（VULN-02 复现；补充其他 payload）。
- [ ] 直接在请求中发送 `X-Forwarded-Host: evil.example` + `X-Forwarded-Proto: http`，观察 HTTPS 强制 308 的 Location。
- [ ] 尝试 `GET /api/health`、`/api/auth/login` 的路径变体（`//`、`%2f`、大小写、尾点、`.txt`/`.map` 后缀路径）观察 middleware 与路由行为。
- [ ] 测试 `/_next/image?url=http://127.0.0.1:...`、`&w=...&q=...`。
- [ ] 登录失败 5 次 / 全局 20 次限流行为；`TRUST_PROXY=true` 下伪造 XFF 是否能绕过 IP 桶；成功登录是否重置全局桶。
- [ ] 登出后旧 Cookie 复用（应 401）；过期 token；篡改 payload/signature。
- [ ] 伪造 `cm_visitor` 为他人值访问 `/api/model-config` 与 `/api/model-config/test`（IDOR）。
- [ ] 写操作（POST JSON）跨站请求模拟（SameSite=Lax 下顶层表单 POST 不携带；实际影响评估）；GET 副作用接口 CSRF 演示。

### 4.2 授权/输入
- [ ] 逐路由检查 `requireAdmin` 是否在每个导出方法第一段调用（脚本化确认）。
- [ ] 对每个 `[id]` 路由测试：不存在 ID、其他城市 ID、非法 ID 格式、超大/畸形 JSON、缺字段、类型混淆（数组当字符串等）。
- [ ] `GET /api/reports?id=<其他城市或任意>`、`/api/reports/[id]`、`/api/reports/[id]/export` 的城市一致性。
- [ ] `POST /api/collect/tasks` 极端参数：categories 边界、cityAdcode 非存在/非 full、快速重复提交并发、取消/删除运行中任务。
- [ ] 原生 SQL 复核：`claimTask`、`region.ts` 批量 upsert、所有 `$queryRaw` 参数化正确性（重点 `Prisma.sql` 拼接）。
- [ ] 搜索接口 `q`/`levels` 是否可能进入动态 SQL/Prisma 字段。
- [ ] `POST /api/agent/run` 的 `configId` 是否未做 `assertOwnedModelConfig`（对照其他路由）；`POST /api/agent/*` 所有 LLM 入口逐一核对。

### 4.3 Agent 执行链
- [ ] `model-runner.ts` 中模型 `tool_calls[].function.name` → `registryName` 完整映射代码审阅；伪造未注册工具名/原型污染名（`__proto__`/`constructor`）。
- [ ] mock LLM 返回越权参数（其他城市 adcode、超范围 radius/limit、异常 JSON、提示词注入指令）观察 `runTool` 行为与是否写入受信证据。
- [ ] `buildExecutionPlan` 的 `safeParse` 与实际执行参数是否完全一致（是否会使用计划外参数/默认值覆盖）。
- [ ] 审批/执行/取消的并发竞态（同时两次 decision/run/cancel）。
- [ ] `strategy-engine.ts:1789` 工具调用的参数校验路径。
- [ ] 模型输出文本在前端的渲染：查找 `href`/`src`/地图弹窗 HTML 拼接。
- [ ] 预算（token/工具调用/时间）在模型循环内的强制执行点；超限后的状态与审计。
- [ ] `probeModelCapabilities`/`testModelConnection` 返回给前端的错误/响应片段是否含上游原始报错或 Key。

### 4.4 数据/输出/部署
- [ ] `services/report.ts` 的 `href`/链接字段协议过滤；`renderReportHtml` 全字段 `esc()` 复核；构造含 `javascript:`/`data:` 的报告内容测试导出页面。
- [ ] `resultToCsv` 的 `csvEscape`：构造以 `= + - @ \t \r` 开头的 `reasons`/名称，导出后在 Excel 验证。
- [ ] 搜索测试 DB 中 `ApiCallLog.params`、`PoiQueryCache.payload`、`AgentEvidence.payload`、`AuditLog.detail`、日志输出是否含 `AMAP_WEBSERVICE_KEY`、`apiKey`、`securityCode` 明文（用测试 key 标记值检索）。
- [ ] 错误响应：触发 zod/Prisma/高德/mock LLM 各类错误，检查响应体 `error.detail` 是否泄露内部主机/栈/上游原始信息。
- [ ] 构建镜像后检查层内容与 `docker history` 是否有 `.env`、占位密钥或源码秘密；确认 `USER node`、入口脚本逻辑。
- [ ] 依赖扫描（`npm audit`/OSV）并比对 Next.js 15.5.29、React 19 等版本已知 CVE 与公告；检查 `package-lock.json` 完整性。
- [ ] 与 `docs/` 历史审计文档逐篇比对，记录已修复/未修复/新引入的问题差异。

---

## 5. 阶段一已完成产出对照

| 要求 | 文档 | 状态 |
| --- | --- | --- |
| 项目结构分析 | `00-project-overview.md` | 已完成 |
| 攻击面清单（A 外部入口 / B 身份与权限 / C 数据资产 / D 信任边界） | `01-attack-surface.md` | 已完成 |
| 信任边界与现有安全机制分级 | `02-security-boundaries.md`、`03-auth-permission-map.md` §4 | 已完成 |
| 认证与权限映射 | `03-auth-permission-map.md` | 已完成 |
| 数据资产清单 | `04-data-assets.md` | 已完成 |
| 风险地图与审计计划 | `05-audit-plan.md`（本文件） | 已完成 |

> 本阶段仅读取、分析并写入 `G:\ChargeMind\security-audit\` 下的 6 份文档，**未修改任何业务源代码，未执行破坏性操作**。第二阶段指令到达前停止。