# 00 项目概览（Project Overview）

- **审计阶段**：Web 项目第一阶段——全面安全侦察与攻击面建模（只读分析，未修改任何业务代码）
- **分析对象**：`G:\ChargeMind`（ChargeMind 代码仓库）
- **版本基准**：`src/lib/version.ts` → `APP_VERSION = "V2.10"`；`package.json` → `version: "0.1.0"`
- **分析方式**：静态代码阅读 + 配置文件/数据库模型/部署清单核对；未连接生产数据库，未执行写操作

---

## 1. 项目定位

**电策（ChargeMind）** 是城市充电基础设施智能选址与投资决策平台（`package.json` description、`README.md`）。核心能力：

- 全国行政区划、城市数据档案与城市地图联动（`src/services/region.ts`、`src/services/city-dataset.ts`）
- 空间智能分析：覆盖、需求密度、竞争、盲区、机会评分（`src/lib/spatial-engine/*`、`src/services/spatial-analysis.ts`）
- AI 投资调查 / 策略引擎 / 反事实分析 / 反思 / 执行学习（`src/lib/ai-agent/*`、`src/lib/agent/*`、`src/services/strategy-*.ts`）
- 高德地图工作台（前端 JSAPI 2.0 + 服务端 Web 服务 API）
- 证据与决策报告（`src/services/report.ts`、`src/lib/ai-agent/report.ts`）
- 后台数据采集 Worker（独立进程 + PostgreSQL 任务队列）
- 公共部署 BYOK：模型配置按浏览器访问者隔离（`src/lib/visitor.ts`、`src/lib/model-config-access.ts`）

### 1.1 目录结构（真实文件）

```text
G:\ChargeMind
├─ src/
│  ├─ app/                    Next.js App Router：10 个受保护页面 + /login + 92 个 route.ts API
│  ├─ features/               14 个前端功能域（ai-agent / auth / cities / spatial / settings ...）
│  ├─ components/             UI 组件（layout/app-shell、ui/*、map 等）
│  ├─ config/                 cities.ts、navigation.ts、poi-categories.ts
│  ├─ hooks/  stores/  types/
│  ├─ lib/                    基础设施：auth.ts、auth-token.ts、env.ts、errors.ts、logger.ts、
│  │                          prisma.ts、rate-limit.ts、ssrf-guard.ts、http-client.ts、crypto.ts、
│  │                          city-context.ts、city.ts、visitor.ts、model-config-access.ts、
│  │                          page-guard.ts、version.ts、ai-agent/*、agent/execution/*、agent/reflection/*、
│  │                          agent/counterfactual/*、spatial-engine/*
│  ├─ services/               业务服务层（40 个文件）：collection*.ts、region.ts、amap-*.ts、
│  │                          strategy-engine.ts（约 100 KB）、strategy-reflection.ts、strategy-advisor.ts、
│  │                          model-client.ts、model-config、report.ts、spatial-analysis.ts 等
│  └─ middleware.ts           全局准入控制（Edge Runtime）
├─ prisma/
│  ├─ schema.prisma           61 个 model
│  ├─ migrations/             0001_init 起共 22 个迁移目录（截至 20261216120000_v211_byok_visitor_model_config）
│  └─ seed.ts、seed-regions.ts
├─ scripts/                   collection-worker.ts、unit-tests.ts、e2e-tests.mjs、verify-*.ts/mjs
├─ docs/                      架构/验收/历史审计文档（v21-security-audit.md 等 60+ 篇）
├─ competition/               参赛材料（md）
├─ .github/workflows/ci.yml   CI（typecheck + unit + build）
├─ Dockerfile、docker-compose.yml、docker-entrypoint.sh
├─ next.config.mjs、tsconfig.json、tailwind.config.ts、postcss.config.mjs
├─ .env.example、.env（本地存在，已被 .gitignore 忽略）
└─ SECURITY.md、README.md、LICENSE
```

---

## 2. 技术栈总览

| 层次 | 技术 | 证据 |
| --- | --- | --- |
| 前端框架 | Next.js 15（App Router，`next` 锁文件 **15.5.29**，`package.json` 声明 `^15.2.4`）+ React 19 | `package.json`、`package-lock.json` |
| 语言 | TypeScript strict（`tsc --noEmit`） | `package.json` scripts、`tsconfig.json` |
| UI/可视化 | Tailwind CSS、Radix UI、lucide-react、ECharts 5.5、Zustand 5 | `package.json` |
| 校验 | zod 3.24（API 输入与环境变量） | `src/lib/env.ts`、各 `route.ts` |
| 后端 | Next.js Route Handlers（Node.js runtime）92 个 `route.ts`；无独立后端服务 | `src/app/api/**/route.ts` |
| 数据库 | PostgreSQL 16（compose 镜像 `postgres:16-alpine`） | `docker-compose.yml` |
| ORM | Prisma 6.5（`@prisma/client` / `prisma`） | `package.json`、`prisma/schema.prisma` |
| 认证 | 自建单管理员会话：HMAC-SHA256 签名 Cookie `cm_sess`（8 小时）+ `AdminSession` 数据库记录；密码 scrypt 校验 | `src/lib/auth.ts`、`src/lib/auth-token.ts`、`prisma/schema.prisma:254` |
| 加密 | AES-256-GCM（用户模型 API Key 落库）、HMAC 会话签名；密钥来自 `CONFIG_ENCRYPTION_KEY` | `src/lib/crypto.ts`、`src/lib/auth-token.ts` |
| 限流 | 进程内 Map 滑动窗口（单实例） | `src/lib/rate-limit.ts` |
| 出站 HTTP | 自研 `getJson`（高德固定域名：只用 A 记录 + IP 钉住 + 不跟随重定向）；`safeHttpsPost`（BYOK 模型：https 强制 + DNS 校验 + IP 钉住 + 大小/超时限制） | `src/lib/http-client.ts`、`src/lib/ssrf-guard.ts` |
| 第三方服务 | ① 高德 Web 服务 API（`https://restapi.amap.com`：place/text、place/around、geocode/geo、direction/driving、district）② 高德 JSAPI 2.0（浏览器端，Key/securityCode 来自 `AppSetting` 或构建期 `NEXT_PUBLIC_*`）③ 用户自配 OpenAI 兼容 Chat Completions 模型（BYOK，管理员按访问者维度配置） | `src/services/amap-webservice.ts`、`src/services/amap-poi.ts`、`src/services/amap-district.ts`、`src/services/model-client.ts`、`src/lib/ai-agent/llm.ts` |
| 消息队列/缓存 | 无 Redis/MQ；PostgreSQL 表队列（`CollectionTask` + `FOR UPDATE SKIP LOCKED`）；DB 缓存表（`PoiQueryCache`、`RegionBoundary`、`CityDataset`、`CityDataSnapshot`）；进程内限流桶 | `src/services/collection-worker.ts`、`prisma/schema.prisma` |
| 定时/后台任务 | 独立 Worker 进程：`scripts/collection-worker.ts` → `runWorkerLoop()`（2s 轮询；租约 5min；心跳 20s；`createDueScheduledTasks` 按 `CollectionSchedule` 生成任务） | `src/services/collection-worker.ts`、`docker-compose.yml` 的 `worker` 服务 |
| 文件存储/上传 | 未发现上传接口、FormData/multipart 解析或对象存储；导出均为内存生成 Response | 全仓 grep `FormData|multipart|upload` 无业务命中；`api/reports/[id]/export/route.ts`、`api/spatial/export/route.ts` |
| 实时通信 | 未发现 WebSocket / SSE / socket.io | 全仓 grep 无命中 |
| 部署 | Docker 多阶段构建（`node:22-alpine`，`USER node` 非 root）；compose 三服务：db / web(8080→3000) / worker；入口脚本 `prisma migrate deploy`（失败回落 `db push`）→ seed → seed-regions → `npm start`；CI：GitHub Actions | `Dockerfile`、`docker-compose.yml`、`docker-entrypoint.sh`、`.github/workflows/ci.yml` |
| 反向代理 | 仓库内**无** Nginx/Caddy 配置文件；实测靶标 80 端口返回 Caddy 默认页（见既有渗透报告），443 提供 HTTPS | 仓库文件清单（无 Nginx/Caddy 配置） |

---

## 3. API 路由结构

所有路由位于 `src/app/api/**/route.ts`，共 **92 个**，统一响应契约 `{ok:true,data}` / `{ok:false,error}`（`src/lib/errors.ts`）。

| 域 | 路由前缀（代表） | 鉴权 | 说明 |
| --- | --- | --- | --- |
| 认证/运维 | `/api/auth/login`、`/api/auth/logout`、`/api/auth/me`、`/api/health` | 公开（4 个） | 登录、登出、当前会话状态、健康检查（含配置状态，见 VULN-01） |
| 模型配置（BYOK） | `/api/model-config`（GET/POST/PATCH/DELETE）、`/api/model-config/test`、`/api/model-config/probe` | `requireAdmin` + visitor 归属 | API Key 加密存储、仅返回 hint；按访问者隔离 |
| Agent / 调查 | `/api/agent/run`、`/api/agent/investigate`、`/api/agent/chat`、`/api/agent/sessions`、`/api/agent/history`、`/api/agent/tools`、`/api/agent/requirements/understand`、`/api/agent/candidates/explain` | `requireAdmin` | 任务编排、需求理解、工具目录；部分校验 `assertOwnedModelConfig` |
| Agent 调查/任务 | `/api/agent/investigations/**`（6 个）、`/api/agent/tasks/**`（20 个，含 strategy / reflection / counterfactual / approval / execution / learning） | `requireAdmin` | 只读查询 + 少量 POST（反思、反事实、审批、执行） |
| 采集 | `/api/collect/tasks`、`/api/collect/tasks/[id]`、`/api/collect/schedules`、`/api/collect/status` | `requireAdmin` | 采集任务 CRUD、计划任务、Worker 状态 |
| 城市/区域 | `/api/city/switch`、`/api/city/datasets`、`/api/regions`、`/api/regions/boundary` | `requireAdmin` | 城市 Cookie、行政区划、边界（可回源高德） |
| 空间分析 | `/api/spatial/analysis`、`/api/spatial/tasks`、`/api/spatial/tasks/[id]`、`/api/spatial/search`、`/api/spatial/nearby`、`/api/spatial/coverage`、`/api/spatial/competition`、`/api/spatial/opportunities`、`/api/spatial/results/[id]`、`/api/spatial/export` | `requireAdmin` | 空间分析计算、任务、结果与导出 |
| 决策/评分 | `/api/decision/score`、`/api/decision/scenario`、`/api/decision/feasibility`、`/api/decision/compare`、`/api/scores`、`/api/simulation` | `requireAdmin` | 六维评分、场景、可行性、对比、模拟 |
| 数据查询 | `/api/dashboard`、`/api/pois`、`/api/supply`、`/api/call-logs`、`/api/map/context`、`/api/candidates`、`/api/candidates/batch` | `requireAdmin` | 业务数据读取、候选点管理、空间上下文 |
| 报告 | `/api/reports`（GET/POST/DELETE）、`/api/reports/[id]`、`/api/reports/[id]/export` | `requireAdmin` | 报告生成、查询、导出 HTML |
| 设置 | `/api/settings/amap`（GET/PUT） | `requireAdmin` | 高德 JSAPI Key/securityCode 运行时配置（脱敏返回） |
| 外部代理 | `/api/amap`（POST） | `requireAdmin` | 服务端高德检索/周边/地理编码/驾车路线（固定上游域名） |

> 逐条路由与 HTTP 方法详见 `01-attack-surface.md`。

---

## 4. 身份认证机制（概要）

1. **管理员密码**：`ADMIN_PASSWORD`（≥8 位，`src/lib/env.ts`）或 `ADMIN_PASSWORD_HASH`（`scrypt:<saltHex>:<hashHex>`）。`verifyAdminPassword()` 使用 scrypt + `timingSafeEqual`，未配置时抛 `NOT_CONFIGURED`，无默认口令（`src/lib/auth.ts:24-51`）。
2. **登录**：`POST /api/auth/login`，zod `{password: string 1..200}`。双层限流：全局 20 次/10 分钟、单 IP 5 次/10 分钟（`rateLimit("login:global")`、`rateLimit("login:ip:${meta.ip}")`）；成功后 `rateLimitReset` 清零并留审计 `login.success`（`src/app/api/auth/login/route.ts`）。
3. **会话签发**：`signSession({sub:"admin", iat, exp})` → `<base64url(payload)>.<base64url(HMAC-SHA256)>`，Cookie `cm_sess`，`SESSION_TTL_S = 8h`；同时写 `AdminSession`（`tokenHash = sha256(token)`、ip、userAgent、expiresAt）；写库失败即 503 失败关闭（`src/lib/auth.ts:64-78`）。
4. **会话校验**：`verifySession()` 只验签名/exp/sub（Edge 可用）；`validateSessionToken()` 再查 `AdminSession`：记录不存在、`revokedAt` 非空、`expiresAt` 过期均 401，DB 不可用 503（`src/lib/auth.ts:99-118`）。
5. **准入层**：`src/middleware.ts` 只放行 `PUBLIC_EXACT = {/login, /api/auth/login, /api/auth/me, /api/health}`；其余页面 307 → `/login?next=...`，API 401 JSON。`requireAdmin()`（API）与 `requireAdminPage()`（页面）最终都调用 `validateSessionToken()`（`src/lib/page-guard.ts`）。
6. **登出**：`POST /api/auth/logout` → `revokeSession` 将当前 token 的 `AdminSession.revokedAt` 置为当前时间并清除 Cookie。
7. **Cookie 属性**：`HttpOnly`、`SameSite=Lax`、`path=/`、`maxAge=8h`、`secure = COOKIE_SECURE==="true" || forceHttpsEnabled()`（`src/lib/auth-token.ts:101-120`）。
8. **签名密钥**：优先 `SESSION_SECRET`（≥32 字符）；否则从 `CONFIG_ENCRYPTION_KEY` 用 HMAC-SHA256 派生（`src/lib/auth-token.ts:39-57`）。

---

## 5. 权限控制机制（概要）

- **单管理员模型**：无注册入口、无角色/权限表、无多用户；`AdminSession` 仅标识 `sub:"admin"`，`AuditLog.actor` 固定 `"admin"`（`src/lib/auth.ts:206-217`）。**通过 `requireAdmin` 即拥有全部数据与操作权限**。
- **API 守卫覆盖**：机械检查全部 92 个 `route.ts`：88 个包含 `requireAdmin`（每个导出方法内调用）；仅 4 个公开路由未包含：`auth/login`、`auth/logout`、`auth/me`、`health`。
- **页面守卫**：10 个业务页面 `page.tsx` 全部首行 `await requireAdminPage()`（ai-agent、business-analysis、cities、cities/[adcode]、competitor-analysis、dashboard、decision-reports、scenario-simulation、settings、site-selection）；`/login` 公开；`src/app/page.tsx` 仅 `redirect("/dashboard")`。
- **城市级数据范围**：当前城市存于 Cookie `cm_city`（6 位市级 adcode），经 `resolveCity()` 校验存在且 `dataConfidence === "full"`（`src/lib/city-context.ts`、`src/lib/city.ts`）；空间分析等接口用 `requireCurrentCity(requested)` 拒绝与当前城市不一致的显式参数（`src/lib/spatial-api-helpers.ts`）。这是**客户端可控 Cookie 驱动的数据一致性隔离，不是对管理员的权限隔离**。
- **BYOK 访问者隔离**：`cm_visitor`（UUID，middleware 在缺失时下发，30 天）→ 请求头 `x-cm-visitor`；`ModelConfig` 仅按 `visitorId + scope="visitor"` 读写，`assertOwnedModelConfig()`/PATCH/DELETE/probe/test 均校验归属（`src/lib/visitor.ts`、`src/lib/model-config-access.ts`、`src/middleware.ts:40-45`）。
- **审计留痕**：`audit(action, {ip, userAgent, detail})` 写 `AuditLog`（登录成功/失败/限流、模型配置增改删探测、AMAP JSAPI 更新、城市切换、agent 任务启动等）；`src/lib/auth.ts:206`。

---

## 6. 数据与配置管理

- **环境变量**：`src/lib/env.ts` 定义 zod schema：
  - 必填：`DATABASE_URL`、`CONFIG_ENCRYPTION_KEY`（64 位 hex，32 字节）
  - 可选/默认：`AMAP_WEBSERVICE_KEY`、`LOG_LEVEL`、`APP_BASE_URL`、`ADMIN_PASSWORD`（min 8）、`ADMIN_PASSWORD_HASH`、`SESSION_SECRET`、`COOKIE_SECURE`、`NODE_ENV`、`FORCE_HTTPS`、`TRUST_PROXY`、`TRUST_PROXY_HOPS`、`ALLOW_INSECURE_DEFAULTS`
  - 构建期公开变量：`NEXT_PUBLIC_AMAP_JSAPI_KEY`、`NEXT_PUBLIC_AMAP_SECURITY_CODE`（Dockerfile ARG/ENV）
- **生产安全闸门**：`assertProductionSafety()` 在 `NODE_ENV=production` 且未设置 `ALLOW_INSECURE_DEFAULTS=true` 时，若存在 `weak_db_password` / `admin_password_missing` / `cookie_not_secure` / `https_not_enforced` 之一即 503 拒绝服务；`collectSecurityIssues()` 在 `/api/health` 输出 `issues` 键名（`src/lib/env.ts:123-169`）。
- **数据库配置项**：`AppSetting` 表（key/value JSON）存 `amap_jsapi`（key + securityCode 明文，`src/services/app-settings.ts`）。
- **本地 `.env`**：存在（`G:\ChargeMind\.env`），被 `.gitignore` 的 `.env`/`.env.*` 规则排除；`git ls-files` 中仅跟踪 `.env.example`（未发现真实密钥入库）。
- **迁移与种子**：`docker-entrypoint.sh` 启动时先 `prisma migrate deploy`，失败回落 `prisma db push --skip-generate`，然后 `prisma/seed.ts`（幂等）与可选 `prisma/seed-regions.ts`。
- **CI**：`.github/workflows/ci.yml` 的 job 内使用占位 `DATABASE_URL`、`CONFIG_ENCRYPTION_KEY=0123...`、`ci_password_please_change`（仅测试用，不是生产配置）。

---

## 7. 已知安全基线与本次侦察可见的问题（摘要）

| 项 | 位置 | 说明 |
| --- | --- | --- |
| 健康检查未授权配置披露 | `src/app/api/health/route.ts:29-48` | 公开接口返回 `config`/`security`/`database` 字段（此前渗透阶段已验证并报告 VULN-01） |
| 登录 `next` 参数开放重定向 | `src/app/login/page.tsx:17` | `sp.next.startsWith("/")` 放行 `//evil.example`；`login-form.tsx:37` 执行 `window.location.assign(next)`（此前渗透阶段 VULN-02） |
| 无 CSRF Token | 全部写 API | 依赖 `SameSite=Lax` Cookie；需进一步审计是否有状态变更 GET 接口可利用 |
| 审计覆盖不完整 | 多处写操作 | 例如 `POST /api/reports`、`DELETE /api/reports`、`POST /api/reports` 未见 `audit()` 调用（后续核对） |
| 限流为单进程内存态 | `src/lib/rate-limit.ts` | 多副本/重启即失效；`MAX_BUCKETS=5000` 仅在到达阈值才清理 |
| 访客 Cookie 不校验格式 | `src/middleware.ts:40-41` | `cm_visitor` 原样信任，作为模型配置隔离标识（见 03 文档） |
| 中间件 matcher 排除静态扩展名 | `src/middleware.ts:91` | 以 `.map/.txt/.xml/.svg/.png...` 结尾的 path 不经过 middleware 准入；是否可触达业务路由需验证 |
| 缺 CSP/HSTS 响应头 | `src/middleware.ts:29-35`、`next.config.mjs` | 仅设置 nosniff / X-Frame-Options / Referrer-Policy / X-DNS-Prefetch-Control |
| Docker 构建期占位密钥 | `Dockerfile:27` | `CONFIG_ENCRYPTION_KEY=0123...` 仅构建期 `prisma generate` 用，但需确认真实镜像运行时不会沿用 |

---

## 8. 尚未确认/无法从代码单独确认的信息

1. 生产/靶标环境实际环境变量取值（本地 `.env` 存在但不在本次文档中展示；靶标健康接口曾观测到 `ALLOW_INSECURE_DEFAULTS=true`、`httpsEnforced=false`、`cookieSecure=false`、`jsapiSource=db`）。
2. 反向代理（Caddy/Nginx）配置与 TLS 终止方式不在仓库中；`TRUST_PROXY` 实际部署值未知。
3. 数据库实际数据内容、口令强度、是否有备份与备份保护策略（仓库无备份脚本）。
4. `docs/` 下历史审计文档（v21-security-audit.md 等）与当前 V2.10/2.11 代码是否完全一致（本次未逐篇比对）。
5. Worker 是否以独立容器持续运行、是否存在多副本部署（影响进程内限流与 task 领取并发行为）。
6. `next.config.mjs` 未配置 `poweredByHeader: false`、`images` 远程模式等（帧指纹与图片优化行为以 Next 15 默认为准，需在运行环境验证）。