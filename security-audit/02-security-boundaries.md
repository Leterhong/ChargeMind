# 02 安全边界与信任模型（Security Boundaries）

- 本文按“数据/控制流跨越信任边界的位置”梳理 `G:\ChargeMind` 的现有控制与可疑缺口。
- 结论区分：**[有效]** 已实现且从代码看有效；**[有缺陷]** 已实现但存在薄弱点；**[待验证]** 需第二阶段动态/深读确认；**[缺失]** 未发现实现。
- 所有文件路径相对 `G:\ChargeMind\`。

---

## 1. 边界总览

```text
                       ┌─────────────────────────────┐
  Internet/Browser ──▶ │  Next.js Edge middleware.ts │  ← ① 准入边界（签名 Cookie 验签）
                       └──────────────┬──────────────┘
                                      │
              ┌───────────────────────┼────────────────────────┐
              ▼                       ▼                        ▼
      Page (RSC, 10 pages)     API Route Handlers (92)     /login (public)
      requireAdminPage()       requireAdmin()/PUBLIC
              │                       │
              │                       ├─▶ Prisma ─▶ PostgreSQL（② 输入→DB）
              │                       ├─▶ safeHttpsPost/getJson ─▶ 外部 HTTPS（③ 出站请求）
              │                       ├─▶ runTool() —— 模型输出→工具/DB（④ AI 执行边界）
              │                       └─▶ Response（HTML/CSV/JSON 导出，⑤ 输出边界）
              ▼
      AppShell + features/*（客户端组件，通过 /api 调用）
```

---

## 2. 边界 ①：浏览器 → Next.js Edge middleware → 页面/API

**实现位置**：`src/middleware.ts`

| 控制 | 代码 | 评价 |
| --- | --- | --- |
| 公开白名单 | `PUBLIC_EXACT = new Set(["/login","/api/auth/login","/api/auth/me","/api/health"])`（line 16） | [有效] 精确匹配，避免前缀误放行（如 `/api/health/x` 会被拦截） |
| 会话准入 | 读 `cm_sess` → `verifySession(token)`；无会话：`/api/*` 返回 401 JSON，其他路径 307 → `/login?next=<pathname>` | [有效] 仅验签，不查库（Edge 限制），权威校验后置到 `requireAdmin`/`requireAdminPage` |
| HTTPS 强制 | `shouldForceHttps()` 为真时，`x-forwarded-proto`/`nextUrl.protocol !== "https"` → 308 到 `https://${host}${pathname}${search}`（line 59-66） | [待验证] `host` 取 `x-forwarded-host` 或 `nextUrl.host`；若未在可信代理后清理该头，可能影响生成的重定向目标（重定向到攻击者控制的 host？注意是 308 跳转地址由请求头决定 → 开放重定向/缓存投毒面）；需要验证部署前置代理是否覆盖 `X-Forwarded-Host` |
| 安全响应头 | `harden()` 设置 `X-Content-Type-Options`、`X-Frame-Options: DENY`、`Referrer-Policy`、`X-DNS-Prefetch-Control`（line 29-35） | [有缺陷] 缺 `Content-Security-Policy`、`Strict-Transport-Security`；`next.config.mjs` 未关闭 `X-Powered-By` |
| 访客 ID | 读 `cm_visitor`，无则 `crypto.randomUUID()` 写入 HttpOnly Cookie；设置请求头 `x-cm-visitor` | [有缺陷] 已有 `cm_visitor` 原样信任，不校验 UUID 格式或签名（line 40-44） |
| 路由匹配排除 | `matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|webp|gif|ico|txt|xml|map)$).*)"]` | [待验证] 以 `.map/.txt/.xml/.svg/.png...` 结尾的路径不经过 middleware；`_next/image` 完全公开。需确认是否存在可触达非静态处理逻辑的路由/前缀绕过；`/_next/image` 需测试 SSRF/本地文件读取 |

**与登录页相关的边界缺陷（此前已确认）**：
- `src/app/login/page.tsx:17`：`const next = typeof sp.next === "string" && sp.next.startsWith("/") ? sp.next : "/dashboard";` —— 放行 `//evil.example`、`/\evil.example`。
- `src/features/auth/login-form.tsx:37`：登录成功后 `window.location.assign(next || "/dashboard")`。→ 开放重定向（VULN-02）。

---

## 3. 边界 ②：HTTP 输入 → 校验 → 数据库

**总体控制**：
- 绝大多数路由在 `requireAdmin(req)` 之后立即 `schema.parse(await req.json())`（zod），或对 `searchParams` 做 `z.object(...).parse(Object.fromEntries(url.searchParams))`（例：`api/regions/route.ts:8-17,33`、`api/spatial/export/route.ts:10-13,26`）。
- 数据访问几乎全部通过 Prisma Client（参数化）。`src/` 中的原生 SQL 共 28 处 `$queryRaw/$executeRaw/$transaction` 调用：
  - `SELECT 1`（`api/health/route.ts:18`）
  - `SELECT ... FOR UPDATE` 行锁（`strategy-reflection.ts:1273,1275`、`candidate-lifecycle.ts:236`、`decision-history.ts:113`、`investigation.ts:107`、`lib/ai-agent/report.ts:491`、`reflection-engine.ts:141`、`counterfactual-engine.ts:176`、`model-runner` 等）
  - `collection-worker.ts:53` 的 `claimTask`：`WITH candidate AS (...) UPDATE ... SET ... WHERE ...` 以模板标签传 `${workerId}` 参数（未见字符串拼接）
  - `region.ts:208` 批量 upsert：`Prisma.sql` 元组 + `Prisma.join(values)` 参数化
  - `data-quality.ts:37` 统计查询
- **未发现** 由用户输入直接拼接进 SQL 片段的代码（`$queryRawUnsafe` / `$executeRawUnsafe` 无命中）。

**需重点复核**：
| 位置 | 关注点 |
| --- | --- |
| `src/app/api/regions/route.ts:42` | `parsed.levels.split(",")` 直接传给 `searchRegions(q, {levels})` → 下游是否把 levels 当 SQL/Prisma 枚举过滤（`services/region.ts` 内实现需细读） |
| `src/app/api/candidates/route.ts` / `api/candidates/batch/route.ts` | 批量导入/更新的字段白名单、数组长度上限、事务/部分失败语义 |
| `src/services/collection.ts`、`city-dataset.ts` | 采集数据入库字段（来自高德响应）的类型/长度约束；`categories` 来自请求，是否限制在 `POI_CATEGORIES` |
| 所有 `[id]` 路径参数 | 是否只做 `findUnique` 而不校验资源属于当前城市/任务（单管理员使越权影响有限，但属状态一致性与逻辑缺陷面） |

---

## 4. 边界 ③：服务端出站请求（SSRF 与外部依赖）

### 4.1 BYOK 模型调用 `baseUrl`

**入口**：`POST /api/model-config`（`src/app/api/model-config/route.ts:12-25,71-109`）
- `baseUrl: z.string().url().startsWith("https://", "Base URL 必须为 https")`；`protocol` 仅 `openai_chat_completions`；`apiKey` 8..300。
- `assertSafeUrl(body.baseUrl)` 预校验（line 79）。

**出站执行**：`safeHttpsPost()`（`src/lib/ssrf-guard.ts:168-254`），被 `src/services/model-client.ts:40,93` 与 `src/lib/ai-agent/llm.ts:80,134` 调用，endpoint 为 `${baseUrl.replace(/\/+$/,"")}/chat/completions`。

**四道防线（代码事实）**：
1. `assertSafeUrl`：强制 `https:`；禁止 `username/password`；`BLOCKED_HOSTNAMES`（localhost/metadata/metadata.google.internal/instance-data/169.254.169.254）；`BLOCKED_SUFFIXES`（.localhost/.local/.internal/.home.arpa/.lan）；端口 <1024 且 ≠443 拒绝；IP 字面量直接 `isBlockedIp`。
2. `resolveAndValidateHost`：`dnsLookup(host,{all:true})` 后逐个 IP 校验；任一内网即拒；优先 IPv4。
3. `pinnedLookup`：把连接钉在已校验 IP（`httpsRequest` 的 `lookup`），防 DNS Rebinding。
4. 不跟随 3xx（直接 reject）；默认超时 60s；响应体上限 2MB。

**IPv4/IPv6 拦截范围**：`V4_BLOCKED_RANGES` 覆盖 0/8、10/8、100.64/10、127/8、169.254/16、172.16/12、192.0.0/24-192.0.2/24、192.168/16、198.18/15、224/4、240/4；IPv6 仅放行 `2000::/3` 全球单播并显式拒绝 `::`、`fc/fd`、`fe8- fe b`。

**待验证点**：
- [待验证] IPv4 保留段有遗漏（如 `192.0.0.0/24` 中部分特殊、`198.51.100/24` 文档段、`203.0.113/24` 文档段、`255.255.255.255` 已含于 240/4）是否可被用于绕过？文档段本身不可路由，影响低。
- [待验证] 主机名大小写/尾部点后 `host` 处理：`host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")`（line 103）——黑名单校验用去尾点后的值；DNS 解析也用 `url.hostname`（line 126 只去括号未去尾点），需验证带尾点域名（`localhost.`）是否会被 Node URL 规范化。
- [待验证] `httpsRequest` 的 `servername` 用 `url.hostname`（IPv6 字面量带括号已剥离）；`Host` 头由 Node 自动生成。
- [待验证] `model-config` 的 `PATCH` 不允许改 `baseUrl`（`patchSchema` 无 baseUrl 字段），`DELETE ?id=` 及 GET 受 visitor 约束——需确认所有代码路径（含 `probeModelCapabilities`、`testModelConnection`、agent 各类调用）调用前都做 `assertOwnedModelConfig`/归属校验（部分路由已见；`/api/agent/run`、`/api/agent/chat`、`/api/agent/investigate`、`/api/agent/requirements/understand`、`/api/agent/candidates/explain` 有 `assertOwnedModelConfig`；**需逐一复核 `/api/agent/tasks/[id]/...` 内触发 LLM 的 POST 是否也校验 modelConfigId 归属**）。

### 4.2 高德 Web 服务调用（服务端）

- `src/services/amap-webservice.ts:15` `BASE = "https://restapi.amap.com"`；`call()` 用 `new URL(path, BASE)` + `searchParams.set`（自动编码）；Key 来自 `getServerEnv().AMAP_WEBSERVICE_KEY`。
- `src/lib/http-client.ts:153` `getJson`：仅 https；只解析 IPv4（`dnsLookup(host,{all:true,family:4})`）并钉住 IP；不跟随重定向；2MB/15s 上限；`User-Agent: ChargeMind/2.1`。**没有**私网 IP 校验——但调用方只传固定 `restapi.amap.com` 的 URL（`amap-poi.ts`、`amap-district.ts`、`amap-webservice.ts`），未见用户可控 host。**若新增调用方复用它需注意**。
- `src/app/api/amap/route.ts`：zod 强约束 `keywords(≤80)`、`city(≤30)`、`location` 正则、`radiusM` 100..50000；`save:true` 时把高德返回 POI upsert 入库（`id/name/lng/lat/adcode`）。
- `api/regions/boundary?refresh=1`：调用 `ensureBoundary(adcode)` → 高德 `/v3/config/district`（需确认 `amap-district.ts` 的 URL 构造与响应存储大小上限）。

### 4.3 其他出站

- 未发现用户可控的 webhook/回调 URL、未发现服务端抓取任意 URL 的其他入口。
- Next.js `/_next/image`：`next.config.mjs` 无 `images` 配置 → Next 15 默认仅允许同源本地图片（远程 URL 需 `remotePatterns` 配置）；需在运行环境实测（此前渗透阶段已测试：远程 URL 返回 `"url" parameter is not allowed`）。
- 高德 JSAPI 2.0 在浏览器端加载（`src/lib/amap-loader.ts`）——属客户端边界（脚本来源、CSP 缺失）。

---

## 5. 边界 ④：AI 模型输出 → 业务执行逻辑

这是本项目最复杂、最值得优先审计的信任边界。数据流：

```text
管理员自然语言/前端参数 → /api/agent/investigate（parseRequirement/mergeRequirement）
  → startAgentTask（executor.ts）→ 需求结构化 + 预算限额
  → 服务端确定性工具（tools.ts TOOL_DEFS，13 个只读业务工具）
  → 可选：LLM（model-client/llm.model-runner）——BYOK、safeHttpsPost
      ├─ 自由文本（解释/报告文本）→ 数据库 JSON/文本字段（展示层）
      └─ tool_calls → 映射到注册表 ToolName → runTool(name, args, ctx)（zod schema.parse）
  → 策略计划/调整/证据/审批/反事实/反思 → 策略执行（仅对已批准分析快照）
  → execution/[executionId]/run → buildExecutionPlan() → 校验工具存在 + 参数 Schema → runTool
```

**已实现的控制**：
| 控制 | 位置 | 说明 |
| --- | --- | --- |
| 工具注册表白名单 | `src/lib/ai-agent/tools.ts:199-643,647-652` | `TOOL_DEFS[name]` 不存在即 `Errors.invalid("未知工具")`；`def.schema.parse(rawArgs)` 强制 z21 参数校验；工具文档注释声明“不执行 SQL/Shell，不直接写业务表” |
| 工具城市校验 | `tools.ts:43-47` `assertCity(ctx, requested)`；`ModelContext.cityAdcode` 来自服务端当前城市 | 工具参数显式传其他城市 → 403 |
| 模型输出不直接改可信度 | `src/lib/ai-agent/trust.ts:23-110` | `computeTrust` 服务端计算；`capRecommendation` 在投资可信度 low 时把 `recommend_visit` 降级为 `next_round` |
| 模型工具调用参数 | `model-runner.ts:591` | `runTool(registryName, args, ctx)`；但 **`registryName` 的来源映射逻辑需细读**（`model-tools.ts` / `model-runner.ts` 中 call.name → registryName） |
| 执行计划生成 | `src/lib/agent/execution/strategy-execution-plan.ts:110-209` | 不读当前 AI 输出，只用已批准快照；`TOOL_DEFS[tool]` 不存在 → blocked；参数 `safeParse` 不过 → blocked；工具调用数超 `executionLimits.maxToolCalls` → blocked；hash 校验（`hashJson`） |
| 审批约束 | `strategy-execution.ts:80-170` | 仅 `approval.status==="approved"`；校验 `taskId/cityAdcode/scenarioId/analysisId/analysisVersion/inputFingerprint/alternativePlanHash/baselineFingerprint`；审批过期拒绝；唯一键并发保护 |
| 预算/超时 | `agent/investigate` 的 `budget`（maxModelCalls 1..12、maxToolCalls 4..30、maxInputTokens 5000..200000、maxMinutes 1..10）；`withTimeout(runTool(...),30000)` | 需审计预算在模型循环内是否严格生效（`token-budget.ts`、`model-runner.ts`） |
| SSRF | 模型调用走 `safeHttpsPost`（见边界③） | [有效] |
| 提示词注入的“数据出口” | 工具为只读业务数据 + 调度；模型文本输出经 React 渲染（React 默认转义）与报告 `esc()` | [待验证] 模型文本是否被用于任何 `dangerouslySetInnerHTML`/URL 构造/命令？全仓 grep `dangerouslySetInnerHTML` 无命中；需检查模型生成的 URL 是否被前端直接用于 `<a href>`/地图加载 |

**待验证/风险点**：
- [待验证] `model-runner.ts` 中模型 `tool_calls[].function.name` → `registryName` 的映射是否只接受服务端下发过的工具定义（`model-tools.ts`），能否被模型伪造任意名称。
- [待验证] `runTool` 的 `ctx` 来源（`task.cityAdcode` 等）是否始终来自服务端任务记录而非请求参数。
- [待验证] 模型输出文本（策略/反思/反事实）是否在任何地方被作为 Prisma 查询条件、文件名、URL、HTML（原始）使用。
- [待验证] 多轮/并发：同一 task 并发触发审批/执行/取消时的状态机竞态（已有唯一键与事务，但需逐条核对）。
- [待验证] `strategy-engine.ts:1789` 模型推荐工具调用同样 `runTool(tool,args,ctx)`——tool 来源与校验点需核对。
- [待验证] 反事实/反思 POST 请求体中是否存在可被客户端直接塞入“已批准/已执行”快照字段的入参（Mass assignment 类）。

---

## 6. 边界 ⑤：导出与渲染输出（XSS / 注入）

| 输出点 | 生成方式 | 现有控制 | 评价 |
| --- | --- | --- | --- |
| `GET /api/reports/[id]/export` | `renderReportHtml(report.title, content)`（`services/report.ts:198-256`） | 所有动态字段经 `esc()`（`& < > " '` 五字符转义）；`Content-Type: text/html; charset=utf-8`；`Cache-Control: no-store`；`Content-Disposition` 文件名仅用服务端 `report.title` 编码（`encodeURIComponent`） | [有效] 需确认 `ReportContent` 所有子字段都经 `esc`（抽查了 heading/body/table/note/title/modelVersion/generatedAt/candidate.name/disclaimer —— 是） |
| `GET /api/spatial/export` | `resultToCsv()` / `resultToGeoJson()`（`spatial-engine-service.ts:465+`） | `Content-Type: text/csv; charset=utf-8`、`application/geo+json`；filename 由 `kind/cityAdcode/algorithmVersion` 拼接 | [待验证] CSV 公式注入：`csvEscape` 是否对以 `= + - @ \t \r` 开头的单元格加前缀？CSV 内容来自库内分析结果（`reasons` 等可能含外部 POI 名称/类别）——若高德返回的 POI 名称以 `=` 开头且进入 `reasons`，打开 Excel 时可能触发公式执行 |
| 页面（RSC/客户端组件） | React JSX 渲染 | React 自动转义；`dangerouslySetInnerHTML` 全仓无命中 | [有效] 需确认无直接 `innerHTML` 赋值（grep 无命中） |
| JSON API | `NextResponse.json` | 统一 `{ok,data}` / `{ok:false,error}` | [有效]；`handleApiError` 未知错误脱敏为 `INTERNAL_ERROR`（`errors.ts:52-56`） |

---

## 7. 边界 ⑥：第三方/外部数据入湖（采集 Worker）

- 入口：`POST /api/collect/tasks`（zod：`cityAdcode ^\d{6}$`，`categories` 1..20 个，长度 ≤40）→ `createTask` → DB `CollectionTask`。
- 后台：`runWorkerLoop()`（`src/services/collection-worker.ts`）→ `claimTask()` 原生 SQL `FOR UPDATE SKIP LOCKED`；`processTask(taskId)`（`src/services/collection.ts`）→ `aroundByCategory`（`src/services/amap-poi.ts` → `getJson` 固定高德域名）→ 写 `Poi`、`PoiChange`、`CityDataSnapshot`、`CollectionCheckpoint/Log/Attempt`、`ApiCallLog`、`DataSourceQuota`。
- 配额：`AMAP_COLLECTION_MINUTE_LIMIT` / `AMAP_COLLECTION_DAY_LIMIT`（compose worker env，默认 60/5000）由 `collection-quota.ts` 控制。
- 计划任务：`createDueScheduledTasks()` 读取 `CollectionSchedule`（enabled && nextRunAt<=now）→ 建任务并推进 `nextRunAt`。
- **待验证点**：
  - [待验证] 采集请求参数（`location/types/radius`）是否由库内 adcode/边界推导还是可直接受客户端影响（`createTask` 入参到 `aroundByCategory` 的完整链路）。
  - [待验证] `claimTask` 的 SQL 是否可被 `workerId` 注入（模板标签参数化应为安全，但需看完整语句拼接触点）。
  - [待验证] 任务取消/删除的权限与状态转换（`api/collect/tasks/[id]` POST 的 action 枚举？DELETE 是否会删除运行中任务）。
  - [待验证] 并发 `/api/collect/tasks` GET 的 `recoverInterrupted()` 副作用（GET 触发写）。

---

## 8. 边界 ⑦：日志与错误处理

- `src/lib/logger.ts:11-27`：单行 JSON；按 **key 名称**正则 `/key|secret|password|token|authorization/i` 把值替换 `[REDACTED]`。
  - [待验证] 只按 key 名脱敏，未对 value 内容做模式匹配（若 URL query 中含 `key=` 被放入 message 字符串或 `err.message`，不会脱敏）；`logger.error("api_unexpected_error", { scope, err })` 会把 Error 的 `name/message` 原样输出（可能是 Prisma/上游错误信息）。
- `handleApiError`（`src/lib/errors.ts:37-56`）：`AppError` 透传 `code/message/detail`；zod → 422；未知 → 500 通用消息。
  - [待验证] 哪些路由把上游 `detail`（如高德 `info`、SSRF 解析错误 `host`）直接放进了 `AppError.detail` 返回给前端（`errors.upstream("高德 Web 服务", { infocode, info })`、`Errors.upstream("域名解析", { host })`）——信息量不大，但会暴露内部出站行为。
- `/api/health` 返回 `database.errorCode`（Prisma 错误码字符串）与 `collectSecurityIssues()` 的 key 列表 —— 已在 VULN-01 中记录。

---

## 9. 边界 ⑧：传输与部署

| 项 | 代码/配置 | 评价 |
| --- | --- | --- |
| 生产安全闸门 | `assertProductionSafety()`（`env.ts:157-169`），登录接口与 `requireAdminPage()` 调用 | [有效思路，受部署配置影响] 若 `ALLOW_INSECURE_DEFAULTS=true`（靶标健康接口显示为 true）则闸门放行，HTTP、非 Secure Cookie 被允许 |
| Cookie Secure | `sessionCookieOptions()` 与 `getCookieOptions()` 均按 `COOKIE_SECURE==="true" || forceHttpsEnabled()` | [有缺陷-环境依赖] 靶标实测 `httpsEnforced=false`、`cookieSecure=false` |
| HSTS/CSP | 未设置 | [缺失] |
| 反向代理信任 | `TRUST_PROXY` 默认 false → `resolveClientIp` 返回 `"direct"`（所有人共享一个限流桶）；true 时只取 `X-Forwarded-For[len - hops]` 且 `isIP` 校验 | [有缺陷/待验证] `TRUST_PROXY=true` 且代理未正确覆盖 XFF 时，客户端可伪造最左值？代码取**右侧** N 跳（`parts.length - hops`），设计上为“右侧 N 跳为可信代理”；需按实际代理拓扑验证 |
| 反向代理配置 | 仓库无 Nginx/Caddy 配置 | [未知] |
| Docker | 多阶段；`USER node` 非 root；入口脚本 `db push` fallback | [待验证] `db push --skip-generate` 回退在生产是否会绕过迁移审批导致模式漂移；构建期 `CONFIG_ENCRYPTION_KEY` 占位值是否会在运行镜像中残留（仅 builder 阶段 ENV，未在 runner 设置——应不残留，但需确认镜像） |
| CI | `.github/workflows/ci.yml` | 使用固定占位密钥（测试库），无发布部署流水线；无 secret 扫描 |
| 依赖版本 | Next.js 锁 15.5.29；Prisma 6.5；zod 3.24；ECharts 5.5 | [待验证] 是否受近期 Next.js RSC/中间件相关 CVE 影响（含 CVE-2025-29927 已修于 15.2.3，锁版本 > 修复版；仍需漏洞库比对） |

---

## 10. 关键安全边界结论速览

| 边界 | 结论 |
| --- | --- |
| ① 页面/API 准入 | 结构清晰、白名单精确；缺陷在登录 `next` 校验、缺 CSP/HSTS、matcher 排除静态扩展、访客 Cookie 不校验格式 |
| ② 输入 → DB | zod + Prisma 参数化为主，未见 raw SQL 拼接；需逐路由复核 zod 覆盖与单管理员下的资源归属/城市校验 |
| ③ 出站 SSRF | BYOK 链接有 4 层防护（含 IP 钉住），整体设计扎实；需验证边缘语义与所有调用链归属校验 |
| ④ AI 输出 → 执行 | 工具注册表 + zod + 审批快照 + planHash 多重约束，设计上不信任模型输出；提示词注入与状态机竞态仍需深查 |
| ⑤ 导出/渲染 | 报告 HTML 全量 `esc()`；CSV 公式注入待核对；React 无 `dangerouslySetInnerHTML` |
| ⑥ 采集 Worker | 固定上游域名 + 配额 + 租约队列；需核对任务入参与状态转换 |
| ⑦ 日志/错误 | 日志按 key 脱敏；`logger.error` 的 `err.message` 与上游 `detail` 可能带内部信息 |
| ⑧ 传输/部署 | 安全闸门可被 `ALLOW_INSECURE_DEFAULTS=true` 显式关闭；缺 HSTS/CSP；代理配置不在仓库 |