# V2.2 安全修复说明

对照任务书第二部分（4 类问题）逐项说明**实际运行逻辑**如何被修改与验证。

---

## 1. 管理员会话认证（3 处 fail-open → fail-closed）

### 1.1 写库失败仍签发令牌 —— `src/lib/auth.ts::issueSession`

```ts
// 修复前：catch 只记日志，继续 return token
catch (e) { logger.warn("admin_session_persist_failed", { err: e }); }
return { token, expiresAt };

// 修复后：写库失败即拒绝签发
catch (e) { logger.error("admin_session_persist_failed", { err: e });
  throw new AppError("AUTH_UNAVAILABLE", "会话签发失败（会话存储不可用），请稍后重试", 503); }
```

理由：撤销依赖 `AdminSession` 记录，签发失败仍下发令牌 = 发放一个**无法撤销**的凭证。

### 1.2 查不到记录仍放行 —— `validateSessionToken`

修复前：`if (!rec) logger.warn(...)` 后继续放行。
修复后：`if (!rec) throw 401("会话不存在或已被清理，请重新登录")`，并新增 `expiresAt` 兜底校验。

### 1.3 数据库异常 fail-open

修复前：`catch (e) { if (401) throw; logger.warn }` —— 连接超时被当成"认证通过"。
修复后：任何查询异常 → `503 AUTH_UNAVAILABLE`（失败关闭），并在页面守卫中向上抛出而不是重定向。

### 1.4 SSR 与 API 规则统一 —— `src/lib/page-guard.ts`（新增）

middleware 只验签名（Edge 无 Prisma），因此"已登出但仍签名有效"的令牌可渲染页面。新增守卫：

```
requireAdminPage() → cookies() → validateSessionToken()  ← 与 requireAdmin 同一个函数
```

8 个受保护页面（dashboard / site-selection / competitor-analysis / business-analysis /
ai-agent / scenario-simulation / decision-reports / settings）入口统一调用。

**实测**：登出后 `/dashboard` → 307 跳转 `/login`（此前为 200 且数据可见）。

---

## 2. 登录限流（IP 不可被伪造）

### 2.1 修复前

```ts
const fwd = req.headers.get("x-forwarded-for");
const ip = fwd ? fwd.split(",")[0] : req.headers.get("x-real-ip");  // 直接信任
```

任何人改一个请求头即可重置失败计数。V2.1 的 e2e 测试正是靠 `x-real-ip` 分桶绕过限流——漏洞已实证。

### 2.2 修复后 —— `src/lib/auth.ts::resolveClientIp`

| 配置 | 行为 |
|---|---|
| `TRUST_PROXY=false`（默认） | **完全忽略** IP 头，返回固定标识 `direct`；所有请求共用一个桶。粒度粗，但无法通过伪造绕过 |
| `TRUST_PROXY=true` + `TRUST_PROXY_HOPS=N` | 取 `X-Forwarded-For[len - N]`（右侧 N 跳为自建代理），且必须通过 `isIP()` 校验；非法回落 `untrusted` |

### 2.3 双层限流 —— `src/app/api/auth/login/route.ts`

| 层 | 限额 | 目的 |
|---|---|---|
| 全局闸门 | 20 次 / 10 分钟（任意 IP 合计） | 防止换 IP、伪造 IP 后无限尝试 |
| 单 IP | 5 次 / 10 分钟 | 常规暴力破解防护 |
| 成功即清零 | 同时重置两层 | 避免正常管理员被历史失败牵连 |

**实测**：连续 8 次错误密码，每次携带不同的 `X-Forwarded-For`，第 6 次返回 429 —— 伪造 IP 无效。

---

## 3. 生产环境安全闸门

新增 `src/lib/env.ts`：`isProduction()` / `forceHttpsEnabled()` / `cookieSecureEnabled()` / `collectSecurityIssues()` / `assertProductionSafety()`。

| 项 | 实现 | 生效点（运行时，不只是配置） |
|---|---|---|
| 强制 HTTPS | 生产默认开启（`ALLOW_INSECURE_DEFAULTS=true` 可显式放行） | `middleware.ts` 对非 https 请求返回 **308**；由反向代理设置 `x-forwarded-proto` |
| Cookie Secure | `COOKIE_SECURE=true` **或** 强制 HTTPS 时自动为 secure | `auth-token.ts::sessionCookieOptions()`、`cookie-options.ts` |
| 弱数据库口令 | 检测已知示例值 + 长度 <12 | `assertProductionSafety()` 抛 `503 INSECURE_CONFIG`（登录与页面入口），`/api/health` 列出 issues |
| 未配置管理员密码 | 同上 | 同上 |
| 容器权限 | Dockerfile runner 阶段 `USER node` + `chown -R node:node /app` | 实测容器内 `id -u` = **1000** |
| 健康接口泄露 | 去掉原始 `dbError` 文本，只回传错误码 | `/api/health` → `database.errorCode` |
| 安全响应头 | `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy` | middleware 对全部响应 `harden()` |

当前部署（纯 HTTP 演示）显式设置 `ALLOW_INSECURE_DEFAULTS=true`，健康检查会如实报告
`issues=["cookie_not_secure","https_not_enforced"]` —— 这是**已知且被声明**的状态，不是静默降级。

---

## 4. 修改文件

| 文件 | 变更 |
|---|---|
| `src/lib/auth.ts` | issueSession 失败关闭；新增 `validateSessionToken`；`resolveClientIp` 可信代理解析 |
| `src/lib/page-guard.ts` | 新增，SSR 守卫，与 API 共用校验 |
| `src/lib/env.ts` | 新增安全闸门与配置项（NODE_ENV/FORCE_HTTPS/TRUST_PROXY/TRUST_PROXY_HOPS/ALLOW_INSECURE_DEFAULTS） |
| `src/lib/auth-token.ts` | Cookie secure 与强制 HTTPS 联动 |
| `src/lib/cookie-options.ts` | 新增，非敏感 Cookie 统一属性 |
| `src/middleware.ts` | HTTPS 308 强制 + 安全响应头 |
| `src/app/api/auth/login/route.ts` | 双层限流 + 生产闸门 |
| `src/app/api/health/route.ts` | 不泄露原始错误 + 输出 security 状态 |
| `src/app/{8 个页面}/page.tsx` | 入口调用 `requireAdminPage()` |
| `Dockerfile` | `USER node` + 目录归属 |
| `docker-compose.yml` | 移除弱默认口令（`${POSTGRES_PASSWORD:?}`）、新增安全环境变量、web 健康检查 |
| `.env.example` | 新增安全配置说明 |
| `scripts/e2e-tests.mjs` | 新增"伪造 IP 无效""登出后 SSR 307""健康检查不泄露"用例 |

## 5. 遗留（已知）

- 纯 HTTP 部署仍存在（前置 TLS 后设 `FORCE_HTTPS=true` + `COOKIE_SECURE=true` 即可满足闸门）。
- 限流仍为进程内实现，多副本需替换为 Redis（本次通过全局闸门缓解单实例下的绕过风险）。
