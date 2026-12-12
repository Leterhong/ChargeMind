# ChargeMind V2.1 安全审计报告

审计范围：认证与会话、API 鉴权、SSRF、密钥管理、传输与 Cookie、错误信息泄露、限流、审计留痕、容器与凭据存放。
结论：**本次修复的 10 项 P0 中，9 项与安全直接相关，均已实测验证。**

---

## 一、认证与会话

| 项 | 实现 | 验证 |
|---|---|---|
| 密码存储 | `ADMIN_PASSWORD`（服务端 env，`.env` 权限 600）或预置 `ADMIN_PASSWORD_HASH`（`scrypt:<saltHex>:<hashHex>`）；校验用 `scrypt` + `timingSafeEqual`，两路都用等长比较 | 错误密码 → 401；正确 → 200 |
| 默认密码 | **不存在**；未配置时登录接口返回 409 `NOT_CONFIGURED` | 代码层面无 fallback 常量 |
| 会话令牌 | HMAC-SHA256 签名（Web Crypto，Edge 兼容），载荷含 `sub/iat/exp/jti`；密钥优先 `SESSION_SECRET`，缺省由 `CONFIG_ENCRYPTION_KEY` 派生 | Cookie 值形如 `<b64url>.<b64url>` |
| Cookie 属性 | `HttpOnly`、`SameSite=Lax`、`Path=/`、`Max-Age=28800`、`Secure` 由 `COOKIE_SECURE` 控制（纯 HTTP 部署必须 false） | 响应头实测含 `HttpOnly` |
| 会话撤销 | `AdminSession.tokenHash` 落库，登出写 `revokedAt`；`requireAdmin` 每次校验 | 登出后同 Cookie → 401「会话已退出」 |
| 准入控制 | `src/middleware.ts`（Edge）+ 每个路由 `requireAdmin` 双防线 | 未登录 API 401 / 页面 307 |

**注意**：`ADMIN_PASSWORD` 为自选口令（2026-12-12 由部署时随机值改为用户指定口令），仅存服务器 `.env`（600 权限）。改密后应同时执行 `UPDATE "AdminSession" SET "revokedAt"=now() WHERE "revokedAt" IS NULL` 撤销历史会话，否则旧 Cookie 在 TTL 内仍然有效。

## 二、API 鉴权覆盖

- 覆盖范围：全部业务路由（dashboard / pois / candidates / supply / scores / spatial.* / decision.* / simulation / reports / call-logs / settings.amap / model-config / agent.*）。
- 公开白名单仅 4 个：`/login`、`/api/auth/login`、`/api/auth/me`、`/api/health`。
- 校验方式：middleware 先挡，路由内 `requireAdmin` 二次校验 → 即使 middleware 被绕过仍有防线。

## 三、SSRF 防护（四关卡）

1. **URL 结构**：强制 `https:`；禁止 userinfo；端口合法且非 <1024 特权端口（443 除外）。
2. **主机名黑名单**：`localhost`、`metadata`、`metadata.google.internal`、`instance-data`、`169.254.169.254`；后缀 `.localhost/.local/.internal/.home.arpa/.lan`。
3. **DNS 后逐 IP 校验**：解析全部记录，**任一**为私有/保留即拒绝（阻断"公网域名 → 内网 IP"）；IPv4 覆盖 0/8、10/8、100.64/10、127/8、169.254/16、172.16/12、192.0.0/24、192.168/16、198.18/15、224/4、240/4；**IPv6 采用保守白名单**，仅放行 `2000::/3` 全球单播，其余（`::1`、`::`、IPv4-mapped、fc00::/7、fe80::/10）一律拒绝。
4. **连接钉住 IP**：自定义 `lookup` 返回已校验地址，杜绝 DNS Rebinding（校验与连接使用同一次解析结果）；**Node 20 会以 `{all:true}` 调用 lookup，回调必须回数组**，否则 `ERR_INVALID_IP_ADDRESS`。

其他：不跟随 3xx（直接拒绝）、60s 超时、响应体上限 2MB、`agent:false`。

实测（9 例）：

| 目标 | 结果 |
|---|---|
| `http://api.openai.com/v1` | 422 `INVALID_INPUT`（schema 层先拦） |
| `https://localhost/v1` | 400 `BLOCKED_TARGET` |
| `https://192.168.1.10/v1` | 400 `BLOCKED_TARGET` |
| `https://127.0.0.1/v1` | 400 `BLOCKED_TARGET` |
| `https://[::1]/v1` | 400 `BLOCKED_TARGET` |
| `https://169.254.169.254/latest/meta-data` | 400 `BLOCKED_TARGET` |
| `https://user:pass@api.openai.com/v1` | 400 `BLOCKED_TARGET` |
| `https://api.openai.com:22/v1` | 400 `BLOCKED_TARGET` |
| `https://api.openai.com/v1` | 201 放行（响应不含 Key） |

## 四、密钥管理

| 项 | 实现 |
|---|---|
| 模型 API Key | AES-256-GCM 加密存 `ModelConfig.apiKeyEnc`，`apiKeyHint` 仅存尾部片段；**任何接口不回传明文或密文**；日志只记 `host`，不回显上游响应体 |
| 高德 Web 服务 Key | 仅服务端环境变量 `AMAP_WEBSERVICE_KEY`，前端不接触；所有高德调用经服务端代理（`/api/spatial/search` 等） |
| 高德 JS API Key（前端公开） | `NEXT_PUBLIC_AMAP_JSAPI_KEY` + 安全密钥，属官方设计的公开变量；支持在设置页运行时配置（存 `AppSetting` 键 `amap_jsapi`，免重启生效） |
| 配置加密主密钥 | `CONFIG_ENCRYPTION_KEY`（64 位 hex）仅存 `.env`（600），部署时随机生成 |
| 部署凭据 | SSH 密码不落盘、不作为文件传输，仅通过环境变量传给部署脚本 |

实测：`POST /api/model-config` 成功后响应 JSON 中检索明文 Key → 未出现。

## 五、限流与暴力破解防护

- 登录：同 IP 10 分钟 5 次；成功即 `rateLimitReset` 清零；超限返回 429 且写 `login.rate_limited` 审计。
- 实测：第 6 次 → 429（`retryAfterS≈600`）。
- 已知局限：进程内滑动窗口，多副本/重启后计数丢失。若需强保证，应改 Redis/DB 计数（P2-3）。

## 六、审计留痕（`AuditLog`）

| action | 触发点 | 记录字段 |
|---|---|---|
| `login.success` / `login.fail` / `login.rate_limited` | 登录 | ip、userAgent、（失败原因） |
| `model_config.create` / `.update` / `.delete` | 模型配置 | id、modelId、host、变更字段 |
| `amap_jsapi.update` / `.clear` | 高德 JSAPI 配置 | 是否配置、来源 |

`detail` 明确不含任何密钥内容（已按此约束实现）。

## 七、错误信息与信息泄露

- 统一错误出口 `handleApiError`：已知业务错误透出 `code` 与可控 `message`；未知错误一律 `INTERNAL_ERROR` + "服务内部错误，请查看服务端日志"（不返回堆栈）。
- 上游错误只透出 `infocode` / `networkCode` / `httpStatus`，不透出完整响应体。
- 前端无 `dangerouslySetInnerHTML`、无 `innerHTML` 拼接。
- 报告导出 HTML 对全部动态内容做转义（`& < > " '`），避免内容注入。

## 八、容器与部署面

- 仅暴露 `8080 → 3000`；数据库 `5432` 未映射到宿主机（compose 内网）。
- `db` 与 `web` 均 `restart: unless-stopped`；`web` 依赖 `db` 健康检查。
- 非 root 用户运行：**未做**（镜像以默认 root 运行，属遗留项，建议后续加 `USER node`）。
- `.env` 600 权限，不进入镜像（`.dockerignore` + 未 COPY `.env`）。

## 九、遗留风险（按优先级）

| # | 风险 | 影响 | 建议 |
|---|---|---|---|
| S-1 | 容器以 root 运行 | 容器逃逸时权限过大 | 加非 root 用户 |
| S-2 | 纯 HTTP 部署（8080） | 密码与会话明文传输 | 前置 Caddy/Nginx + TLS，并置 `COOKIE_SECURE=true` |
| S-3 | 限流为进程内 | 多副本时失效 | Redis 计数 |
| S-4 | 无 CSRF Token（依赖 SameSite=Lax） | 跨站表单型攻击面极小但非零 | 敏感写操作加自定义头校验 |
| S-5 | 单人管理员账户，无 RBAC | 无法分权 | 后续接多用户 |
