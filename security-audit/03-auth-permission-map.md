# 03 认证与权限映射（Auth & Permission Map）

- 依据：`src/middleware.ts`、`src/lib/auth.ts`、`src/lib/auth-token.ts`、`src/lib/page-guard.ts`、`src/lib/rate-limit.ts`、`src/lib/visitor.ts`、`src/lib/model-config-access.ts`、`src/lib/env.ts`、`src/lib/city-context.ts`、`src/lib/spatial-api-helpers.ts` 以及全部 92 个 `src/app/api/**/route.ts`。
- 角色模型：**单管理员（无 RBAC、无多用户、无注册）**。

---

## 1. 认证机制全景

```text
[浏览器] ──POST /api/auth/login {password}──▶ [Next Route Handler]
                                               ├─ assertProductionSafety()
                                               ├─ rateLimit("login:global", 20 / 10min)
                                               ├─ rateLimit("login:ip:<ip>", 5 / 10min)
                                               ├─ zod: password 1..200
                                               ├─ verifyAdminPassword(password)
                                               │    ├─ ADMIN_PASSWORD_HASH: scrypt + timingSafeEqual
                                               │    └─ ADMIN_PASSWORD: scrypt(input) vs scrypt(plain)，salt 由 sha256("chargemind:pwd:"+CONFIG_ENCRYPTION_KEY) 派生
                                               ├─ issueSession(meta) → signSession({sub:"admin",iat,exp}) → AdminSession.create(tokenHash=sha256(token))
                                               ├─ audit("login.success"/"login.fail"/"login.rate_limited")
                                               └─ Set-Cookie: cm_sess=<payload.sig>; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800; Secure=条件
                                                         │
[后续请求] ──Cookie: cm_sess=...──▶ middleware.verifySession()（Edge：HMAC 验签 + exp + sub）
                                     ├─ 公开路径：/login、/api/auth/login、/api/auth/me、/api/health → 放行
                                     ├─ 页面：无有效签名 → 307 /login?next=<pathname>
                                     └─ /api/*：无有效签名 → 401 {"code":"UNAUTHORIZED"}
                                                         │
                                 页面：requireAdminPage() ─┐
                                 API ：requireAdmin(req) ──┴─▶ validateSessionToken()
                                                                ├─ verifySession()（签名/exp/sub）
                                                                ├─ AdminSession.findUnique({tokenHash: sha256(token)})
                                                                ├─ !rec / rec.revokedAt / expiresAt<=now → 401
                                                                └─ DB 异常 → 503 AUTH_UNAVAILABLE（失败关闭）
```

### 1.1 关键函数（真实名称与位置）

| 函数 | 文件:行 | 作用 |
| --- | --- | --- |
| `verifyAdminPassword(input)` | `src/lib/auth.ts:24-51` | scrypt + timingSafeEqual；支持 `ADMIN_PASSWORD_HASH`（优先）或 `ADMIN_PASSWORD`；未配置抛 `NOT_CONFIGURED(409)` |
| `hashToken(token)` | `src/lib/auth.ts:53-55` | sha256 hex，用于 `AdminSession.tokenHash` |
| `issueSession(meta)` | `src/lib/auth.ts:64-78` | 签发 token + 写 `AdminSession`；写库失败抛 503 `AUTH_UNAVAILABLE` |
| `readCookie(req,name)` | `src/lib/auth.ts:80-89` | 手动解析 Cookie 头 |
| `validateSessionToken(token)` | `src/lib/auth.ts:99-118` | 权威会话校验（签名 + DB 记录 + 撤销 + 过期） |
| `requireAdmin(req)` | `src/lib/auth.ts:121-125` | API 守卫：读 `cm_sess` → `validateSessionToken` |
| `revokeSession(req)` | `src/lib/auth.ts:128-141` | `AdminSession.updateMany({revokedAt:now})`；异常返回 false |
| `guarded(handler)` | `src/lib/auth.ts:144-149` | 包装式守卫（当前路由中未见实际使用） |
| `clientMeta(req)` / `resolveClientIp(req)` | `src/lib/auth.ts:163-190` | IP 解析：`TRUST_PROXY!="true"` → `"direct"`；true 时取 XFF 右数第 hops 个并 `isIP` 校验 |
| `audit(action, meta)` | `src/lib/auth.ts:206-217` | 写 `AuditLog`（失败仅告警，不阻塞业务） |
| `signSession(payload)` / `verifySession(token)` | `src/lib/auth-token.ts:69-94` | Web Crypto HMAC-SHA256；payload `{sub,iat,exp}`；`sub!=="admin"` 或过期返回 null |
| `resolveSessionSecret()` | `src/lib/auth-token.ts:39-57` | `SESSION_SECRET`（≥32 字符）优先，否则由 `CONFIG_ENCRYPTION_KEY` 派生 |
| `sessionCookieOptions()` | `src/lib/auth-token.ts:101-120` | `HttpOnly; SameSite=Lax; path=/; maxAge=28800; secure=条件` |
| `requireAdminPage()` | `src/lib/page-guard.ts:18-35` | 页面守卫：无 token → `redirect("/login")`；校验失败 → `redirect("/login")`；`AUTH_UNAVAILABLE` 抛出 |
| `rateLimit(key,limit,windowMs)` | `src/lib/rate-limit.ts:24-37` | 进程内 Map 滑动窗口（`resetAt=now+windowMs`） |
| `rateLimitReset(key)` | `src/lib/rate-limit.ts:40-42` | 登录成功后清除 IP 桶与全局桶 |
| `assertProductionSafety()` | `src/lib/env.ts:157-169` | 生产安全闸门（被登录接口与页面守卫调用） |

### 1.2 Cookie 与令牌细节

| 项 | 值/行为 | 证据 |
| --- | --- | --- |
| Cookie 名 | `cm_sess` | `auth-token.ts:8` |
| 格式 | `base64url(JSON payload).base64url(HMAC-SHA256(secret, body))` | `auth-token.ts:69-75` |
| Payload | `{sub:"admin", iat, exp}` | `auth-token.ts:11-15`、`auth.ts:67` |
| TTL | `SESSION_TTL_S = 60*60*8`（8h）；**无滑动续期/刷新令牌** | `auth-token.ts:9` |
| 签发记录 | `AdminSession { tokenHash @unique, ip, userAgent, expiresAt, revokedAt }` | `schema.prisma:254-264` |
| 撤销 | 登出仅撤销当前 token（`updateMany`），无“全部登出”；过期记录未见清理逻辑 | `auth.ts:128-141` |
| Cookie 非敏感辅助 | `cm_city`（`getCookieOptions()`：HttpOnly/Lax/30d/secure 条件）；`cm_visitor`（middleware 直接设置：HttpOnly/Lax/30d/secure 条件） | `lib/cookie-options.ts`、`middleware.ts:47-55` |
| 站点无 HTTPS 时 | `secure=false`；靶标 `/api/health` 实测 `cookieSecure:false`、`httpsEnforced:false`、`insecureDefaultsAllowed:true` | 既有渗透证据 `01_health_unauth.txt` |

### 1.3 登录限流与 IP 处理

- 全局闸门：`rateLimit("login:global", 20, 600000)` —— 所有登录尝试（含失败与后续）10 分钟 20 次；`login.rate_limited` 写审计（`detail.scope="global"`）。
- 单 IP：`rateLimit("login:ip:${meta.ip}", 5, 600000)`。
- 成功登录后 `rateLimitReset("login:ip:${meta.ip}")` 与 `rateLimitReset("login:global")`（注意：**全局桶也被重置**，见下方缺陷）。
- IP 来源：`resolveClientIp()`：
  - `TRUST_PROXY!=="true"`（默认）→ 返回固定 `"direct"`：所有请求共享一个 IP 桶（靶标健康接口返回 `trustProxy:false`）。
  - `TRUST_PROXY==="true"` → `x-forwarded-for` 分割后取 `parts[parts.length - hops]`，必须通过 `isIP(stripPort())`；否则尝试 `x-real-ip`；再否则 `"untrusted"`。
- 限流存储：`buckets: Map<string, Bucket>`（进程内，重启清空，多进程/多副本不共享）；`sweep()` 仅在 `buckets.size >= 5000` 时清理过期桶。

**限流潜在缺陷（需验证）**：
1. 全局桶在任一成功登录后清零（`rateLimitReset("login:global")`）→ 若攻击者知道/猜中一次口令即可重置全局闸门；并且成功登录本身意味着已获得管理员权限（影响有限）。
2. `TRUST_PROXY=true` 时若代理未规范化 `X-Forwarded-For`，客户端可控制右侧第 hops 元素（取决于代理追加行为）；若部署为 `TRUST_PROXY=true` 需实测。
3. 内存桶 `MAX_BUCKETS` 仅在到达 5000 时清理一次过期项；`key` 受 IP 控制（`TRUST_PROXY=true` 时 `isIP` 允许任意 IPv4/IPv6 字符串，数量可很大）→ 理论上可造成 Map 膨胀（内存耗尽面，影响有限）。

---

## 2. 页面访问控制矩阵

| 页面 | 文件 | 守卫函数 | middleware 准入 | 结果 |
| --- | --- | --- | --- | --- |
| `/login` | `src/app/login/page.tsx` | 无（公开） | `PUBLIC_EXACT` 放行 | 匿名可访问 |
| `/` | `src/app/page.tsx` | 无 | 需签名会话；`redirect("/dashboard")` | 匿名被 307 到 `/login` |
| `/dashboard` | `src/app/dashboard/page.tsx:21` | `requireAdminPage()` | 需签名会话 | 匿名 307；有效会话仍需 DB 校验 |
| `/cities` | `src/app/cities/page.tsx:12` | `requireAdminPage()` | 同上 | 同上 |
| `/cities/[adcode]` | `src/app/cities/[adcode]/page.tsx:28` | `requireAdminPage()` | 同上 | 同上 |
| `/site-selection` | `src/app/site-selection/page.tsx:10` | `requireAdminPage()` | 同上 | 同上 |
| `/business-analysis` | `src/app/business-analysis/page.tsx:14` | `requireAdminPage()` | 同上 | 同上 |
| `/competitor-analysis` | `src/app/competitor-analysis/page.tsx:16` | `requireAdminPage()` | 同上 | 同上 |
| `/scenario-simulation` | `src/app/scenario-simulation/page.tsx:17` | `requireAdminPage()` | 同上 | 同上 |
| `/decision-reports` | `src/app/decision-reports/page.tsx:12` | `requireAdminPage()` | 同上 | 同上 |
| `/ai-agent` | `src/app/ai-agent/page.tsx:13` | `requireAdminPage()` | 同上 | 同上 |
| `/settings` | `src/app/settings/page.tsx:8` | `requireAdminPage()` | 同上 | 同上 |

- 注：`/api/...` 之外的任意非静态路径在无签名会话时都会被 middleware 307 到 `/login?next=<pathname>`；但**页面自身仍调用 `requireAdminPage()`** 做权威 DB 校验（防止“已登出但签名未过期”的令牌渲染页面）。
- 登录页 `searchParams.next` 过滤：`sp.next.startsWith("/") ? sp.next : "/dashboard"` —— 放行 `//evil.example` / `/\evil.example`（VULN-02 开放重定向）；**未放行 `https://...` / `javascript:`**（被回退 `/dashboard`）。

---

## 3. API 访问控制矩阵

### 3.1 汇总（机械核对）

- `src/app/api/**/route.ts` 总数：**92**
- 其中包含 `requireAdmin` 的：**88**
- 未包含 `requireAdmin` 的公开路由：**4**（`/api/auth/login`、`/api/auth/logout`、`/api/auth/me`、`/api/health`）

### 3.2 公开路由（4）

| 路由 | 方法 | 实际鉴权逻辑 | 说明 |
| --- | --- | --- | --- |
| `/api/auth/login` | POST | 无（凭 password 换取会话） | 双层限流；`assertProductionSafety()`；成功/失败均写审计 |
| `/api/auth/logout` | POST | 无（仅撤销请求自带的 cookie） | 未登录调用也返回 `{ok:true,data:{loggedOut:true,revoked:false}}`；写审计 `logout` |
| `/api/auth/me` | GET | 可选（读 cookie，调用 `verifySession` 仅验签） | 返回 `authenticated` / `expiresAt` / `passwordConfigured` |
| `/api/health` | GET | 无 | 返回 DB 状态 + config + security（VULN-01） |

### 3.3 受保护路由（88）——按域汇总

> 完整 92 条路由清单（路径 + 方法 + admin/PUBLIC）见 `01-attack-surface.md` 的 A.2 节。以下为权限属性归纳。

| 域 | 路由数（约） | 守卫方式 | 额外授权/归属校验 | 备注 |
| --- | --- | --- | --- | --- |
| 模型配置（`/api/model-config*`） | 3 个路由文件（4+1+1 方法） | `requireAdmin` | `visitorIdFromRequest(req)` + `visitorId`/`scope==="visitor"` 归属校验（GET 列表过滤、POST 写 `visitorId`、PATCH/DELETE/probe/test 比对 `existing.visitorId !== visitorId`） | `apiKey` 只在创建/修改时接收；DTO 不回传密钥 |
| Agent 调查/任务（`/api/agent/**`） | 约 50 个路由文件（含嵌套） | `requireAdmin`（每个导出方法） | 部分工具/模型入口校验 `assertOwnedModelConfig`；城市来自 `getCurrentCityKey()` Cookie；`[id]` 资源按主键查询，**未见按任务/城市的归属校验**（单管理员背景下主要风险为逻辑/一致性） | 见 `01` 列表 |
| 采集（`/api/collect/**`） | 4 个路由文件 | `requireAdmin` | 无明显归属校验（全局资源） | 写操作：创建/取消/删除任务/计划 |
| 城市/区域（`/api/city/**`、`/api/regions/**`） | 4 | `requireAdmin` | 城市存在性 + `dataConfidence==="full"`（`resolveCity`） | `boundary?refresh=1` 可触发外呼+落库 |
| 空间（`/api/spatial/**`） | 10 | `requireAdmin` | `requireCurrentCity()` / `row.cityAdcode !== current` 校验 | 导出仅当前城市 |
| 决策/评分/模拟（`/api/decision/**`、`/api/scores`、`/api/simulation`） | 6 | `requireAdmin` | 部分比对当前城市（需逐一核对） | — |
| 查询/候选点（dashboard/pois/supply/call-logs/map context/candidates） | 7 | `requireAdmin` | 多数按 `getCurrentCityKey()` 过滤 | — |
| 报告（`/api/reports/**`） | 3 | `requireAdmin` | `POST` 校验 candidate 属于当前城市；`GET ?id=` 与 `[id]`/`export` **按主键直查，未比对城市** | 单管理员下影响低；城市隔离非强一致 |
| 设置（`/api/settings/amap`） | 1 | `requireAdmin` | 无 | `PUT` 可写/清除 JSAPI 配置 |
| 外部代理（`/api/amap`） | 1 | `requireAdmin` | zod discriminatedUnion 限定 action 与参数 | 服务端高德 Key |

### 3.4 权限边界要点

1. **没有 per-route 角色差异**：只要通过 `requireAdmin`，即拥有全部数据读写与高权操作能力（单管理员设计）。
2. **“城市隔离”不是安全授权边界**：`cm_city` 由客户端 Cookie 控制，任意已登录管理员可自由切换；其作用是防止跨城数据混用/误读（`requireCurrentCity` 拒绝显式不同 `cityAdcode`），而非隔离不同用户。
3. **“访客隔离”是弱身份边界**：`cm_visitor` 由 middleware 直接采信 Cookie 原值（不校验 UUID/签名），任何客户端可自设；`assertOwnedModelConfig` 只比较字符串。若其他访问者的 UUID 泄露（日志、URL、错误信息、数据库读取等），即可在管理员会话下冒用其模型配置（含 `model-config/test` 使用其加密 API Key 发起调用）。评估为需加固的弱边界。
4. **跨资源引用**：`/api/agent/tasks/[id]/...` 大量嵌套路径仅按 `taskId/scenarioId/approvalId` 主键查询并校验相互关联；未校验 `task.cityAdcode` 是否等于当前城市——单管理员下影响为数据一致性；若未来引入多用户需重新建模。
5. **方法级核对**：本次为文件级检查（文件含 `requireAdmin`）；第二阶段需逐个导出方法确认 `await requireAdmin(req)` 位于函数体第一段、且在读取 body/执行副作用之前（部分 POST 方法在 line 20-30 已看到正确顺序）。

---

## 4. 会话/认证相关安全机制实现情况分级

> 按“已实现且有效 / 已实现但存在缺陷 / 仅前端实现 / 后端尚未实现 / 完全缺失 / 目前无法确认”分类（覆盖项目现有安全机制）。

### 4.1 已实现且有效（代码层面成立）

| 机制 | 证据 | 说明 |
| --- | --- | --- |
| 管理员口令 scrypt 校验 + 恒时比较 | `src/lib/auth.ts:24-51` | 支持 hash 模式与明文模式（均 scrypt 到定长后 `timingSafeEqual`） |
| 无默认管理员口令 | `src/lib/auth.ts:28-30`、`env.ts:17-20` | 未配置即 `NOT_CONFIGURED`，无兜底口令 |
| 会话签名 + 数据库可撤销记录 | `auth-token.ts:69-94`、`auth.ts:99-118` | 签名有效仍需 DB 记录存在、未撤销、未过期；DB 异常 503 失败关闭 |
| 会话签发失败关闭 | `auth.ts:64-78` | `AdminSession.create` 失败 → 503，不发令牌 |
| Cookie HttpOnly + SameSite=Lax | `auth-token.ts:101-120` | 防 JS 读取；Lax 抑制跨站子请求携带 |
| 全页面/全 API 的守卫覆盖 | 10 页面 `requireAdminPage`；92 路由中 88 个 `requireAdmin`、4 个为公开白名单 | 中间件 + 权威校验双层 |
| 登录双层限流（IP + 全局） | `api/auth/login/route.ts:13-46`、`rate-limit.ts` | 5/10min + 20/10min；错误口令/限流均审计 |
| 默认不信任代理头 | `auth.ts:168-170` | `TRUST_PROXY` 默认 false → 固定 `"direct"`，不可用 XFF 伪造 |
| 输入校验 | 各路由 zod schema；`env.ts` zod 校验环境变量 | 类型/长度/枚举/正则约束广泛存在 |
| 加密存储模型 API Key | `src/lib/crypto.ts` | AES-256-GCM、随机 12B IV、认证标签；仅在服务端内存解密 |
| 响应中不回传密钥 | `toDto`（不含 `apiKeyEnc`）、`toPublicSetting`（仅 hint） | `apiKeyHint` 仅尾 4 位；`settings/amap` 首尾 4 位 hint |
| SSRF 防护（BYOK） | `src/lib/ssrf-guard.ts:1-254` | https 强制 + 黑名单 + DNS 校验 + IP 钉住 + 禁重定向 + 大小/超时限制 |
| 出站高德固定域名 + 最小 IPv4 解析 | `services/amap-webservice.ts:15`、`lib/http-client.ts` | 无用户可控 host |
| 报告 HTML 转义 | `services/report.ts:192-256` | `esc()` 覆盖所有插值 |
| 统一错误脱敏 | `lib/errors.ts:37-56` | 未知异常固定 `INTERNAL_ERROR`；不回显上游响应体（模型调用） |
| 日志按字段名脱敏 | `lib/logger.ts:11-22` | `key/secret/password/token/authorization` → `[REDACTED]` |
| 审计基础 | `audit()` + 25 处调用 | 登录/登出/限流/模型配置/JSAPI 设置/城市切换/Agent 任务与审批执行等 |
| 单管理员单点收敛 | 无注册/无用户表 | 无“注册接口被滥用”类风险 |

### 4.2 已实现但存在缺陷

| 机制/问题 | 位置 | 缺陷说明 |
| --- | --- | --- |
| 登录 `next` 参数校验 | `src/app/login/page.tsx:17`、`login-form.tsx:37` | 仅 `startsWith("/")` → 放行 `//evil.example`、`/\evil.example`；登录成功后 `window.location.assign(next)` → 开放重定向（VULN-02） |
| 健康检查信息边界 | `src/app/api/health/route.ts:29-48` | 公开返回 `config`、`security.issues`、`database` 状态 → 未授权配置泄露（VULN-01） |
| 传输 Cookie Secure | `auth-token.ts:101-120` | `secure` 取决于 `COOKIE_SECURE`/`FORCE_HTTPS`/`ALLOW_INSECURE_DEFAULTS`；靶标显式 `ALLOW_INSECURE_DEFAULTS=true` → Cookie 无 Secure，HTTP 明文 |
| 生产安全闸门可被显式关闭 | `env.ts:157-169` | `ALLOW_INSECURE_DEFAULTS=true` 直接 `return`，绕过硬闸门（设计为内网/演示开关，但缺少额外限制） |
| 访客隔离 Cookie 无格式校验 | `middleware.ts:40-44` | 任意 `cm_visitor` 值被采信为归属依据（弱边界） |
| 限流内存态 + 全局桶重置 | `rate-limit.ts`、`api/auth/login/route.ts:56-57` | 多实例不共享；重启清零；成功登录会 `rateLimitReset("login:global")`；`MAX_BUCKETS` 仅到 5000 才清理 |
| 中间件 matcher 排除静态扩展 | `middleware.ts:91` | `.map/.txt/.xml/.svg/...` 后缀路径不经过准入（是否可触达业务路由需第二阶段验证） |
| 审计覆盖不完整 | 例如 `api/reports/route.ts`（POST 创建 / DELETE 删除）无 `audit()`；`api/candidates/batch`、`api/simulation`、`api/decision/*` 等写接口也未见审计调用 | 不是所有敏感写操作都留痕 |
| 安全响应头不完整 | `middleware.ts:29-35` | 无 CSP、无 HSTS；`next.config.mjs` 未关 `X-Powered-By` |
| 错误细节可能外泄 | `api/regions/boundary` 返回 `error: message`（`AmapDistrictError.message`/`Error.message`）；`Errors.upstream(...,{infocode,info})` 进入 `detail` | 面较窄，但会放大上游错误信息（已确认在健康接口之外仍存在） |
| HTTPS 强制重定向的 host 来源 | `middleware.ts:59-65` | 使用 `x-forwarded-host` 或 `nextUrl.host` 拼 `https://` 跳转地址；若前置未净化 `X-Forwarded-Host` 有开放重定向/缓存投毒风险 |

### 4.3 仅前端实现

| 项 | 位置 | 说明 |
| --- | --- | --- |
| 登录失败提示与限流提示 | `features/auth/login-form.tsx:39-43` | 仅展示文案；真正判定仍在后端 |
| 菜单/按钮可见性 | `components/layout/app-shell.tsx` 等 | 单管理员系统，无独立权限隐藏逻辑；不能作为访问控制依据 |
| 页面按钮 disabled / 确认对话框 | 各 `features/*` | UI 约束，不构成服务端安全控制 |

### 4.4 后端尚未实现 / 完全缺失

| 项 | 状态 | 说明 |
| --- | --- | --- |
| CSRF Token / Origin 校验 | 缺失（依赖 SameSite=Lax） | 写接口均为 JSON POST/PUT/PATCH/DELETE；但存在 **GET 副作用**（`/api/regions/boundary?refresh=1` 外呼落库、`/api/collect/tasks` GET 调用 `recoverInterrupted()`、`/api/city/switch` GET 仅读）→ 顶层 GET 导航会携带 Lax Cookie，需第二阶段评估 CSRF 可利用性 |
| 多用户 / RBAC / 权限分离 | 未实现（设计如此） | 单管理员；无“审批人/操作人分离”（审批与执行同一管理员可完成） |
| 会话刷新/绝对过期 | 无刷新；8h 固定 TTL；无“全部登出” | 过期 `AdminSession` 记录无清理任务 |
| 注册/改密/忘记密码 | 不存在 | 密码只能改环境变量并重启 |
| 文件上传安全 | 无上传功能 | 不适用 |
| CSP / HSTS / X-Powered-By 关闭 | 缺失 | 见上 |
| 依赖漏洞扫描 / SAST / secret 扫描 | 仓库 CI 未包含（仅 tsc + unit + build） | — |
| 账号锁定后的管理员通知 | 无 | 仅审计日志记录 `login.rate_limited` |
| 高风险操作的二次认证 | 无 | 单密码会话即可审批/执行/删除 |

### 4.5 目前无法确认

| 项 | 原因 | 验证方法（第二阶段） |
| --- | --- | --- |
| `TRUST_PROXY` / `FORCE_HTTPS` / `COOKIE_SECURE` / `ALLOW_INSECURE_DEFAULTS` 在目标环境的真实值 | 代码只读；本地 `.env` 不代表部署环境（靶标健康接口曾显示部分值） | 用测试环境/部署配置核对；对照 `/api/health` 返回值 |
| 反向代理是否净化 `X-Forwarded-Host`/`X-Forwarded-Proto`/`X-Forwarded-For` | 仓库无 Nginx/Caddy 配置 | 查部署机/容器编排；动态验证 |
| 每个路由文件的**每个**导出方法是否都先 `requireAdmin` 再读 body/执行副作用 | 本次仅做文件级存在性核对 | 逐方法代码审阅 / 以未登录态逐一请求各方法（应全部 401） |
| 模型工具调用 `registryName` 的映射与未知工具处理 | 尚未逐行读完 `model-tools.ts` / `model-runner.ts` 映射段 | 阅读该段 + 构造 mock 模型响应测试 |
| `next.config.mjs` 之外 Next 15.5.29 的默认行为（image optimizer、RSC 处理） | 需运行态验证 | 起测试实例 + 动态测试 `/_next/image`、RSC 请求头 |
| 生产数据库实际权限/账号与迁移状态 | 未连接数据库 | 在隔离测试环境 `docker compose` 起库核对 |
| `cm_visitor` 是否会在日志/错误/页面泄漏他人的 UUID | 未见直接输出，但需全链路确认 | 检索日志与响应体；运行态检查 |