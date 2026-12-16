# 环境变量说明

复制 `.env.example` 为 `.env`。所有变量在 `src/lib/env.ts` 中经 zod 校验：必填缺失启动报错，可选缺失时对应功能返回 `NOT_CONFIGURED` 明确错误。

| 变量 | 必填 | 作用域 | 说明 |
|---|---|---|---|
| `DATABASE_URL` | ✅ | 服务端 | PostgreSQL 连接串，格式 `postgresql://user:pass@host:port/db?schema=public`。Prisma migrate/seed 与运行时共用 |
| `CONFIG_ENCRYPTION_KEY` | ✅ | 服务端 | 64 位十六进制（32 字节）。AES-256-GCM 加密用户模型 API Key。**丢失将无法解密已存密钥**；生产必须重新生成并纳入密钥管理 |
| `AMAP_WEBSERVICE_KEY` | ⭕ | 服务端 | 高德「Web服务」类型 Key。服务端 POI 检索/周边/地理编码/路径取数；首次启动时还用于自动导入全国行政区划。未配置时不会阻止启动，但行政区划为空，页面会提示初始化方式。**JSAPI 类型 Key 用在此处会返回 10009 类型不匹配** |
| `NEXT_PUBLIC_AMAP_JSAPI_KEY` | ⭕ | 前端公开 | 高德「Web端 JS API」类型 Key。地图页面渲染。未配置时地图区显示配置指引 |
| `NEXT_PUBLIC_AMAP_SECURITY_CODE` | ⭕ | 前端公开 | JSAPI 配套安全密钥（2021-12 后申请的 Key 必须配套）。前端可见属官方开发模式设计，生产建议代理转发 |
| `ADMIN_PASSWORD` | ⭕ | 服务端 | 管理员登录口令（开发 ≥8 位；生产安全闸门要求 ≥12 位）。**无默认值**；未配置时登录接口返回 409 `NOT_CONFIGURED`。生产用 `openssl rand -hex 16` 生成 |
| `VISITOR_ACCESS_CODE` | ⭕ | 服务端 | 旧版访客邀请码兼容入口。普通用户已改为邮箱注册/登录；配置后登录页保留折叠的旧邀请码入口，未配置时只显示邮箱入口 |
| `WEB_BIND` | ⭕ | Docker Compose | Web 容器端口绑定地址，默认 `127.0.0.1`。同机反代保持默认；跨机反代（如 101 nginx → 43:8080）需设为 `0.0.0.0` |
| `ADMIN_PASSWORD_HASH` | ⭕ | 服务端 | 可选，预置 scrypt 哈希 `scrypt:<saltHex>:<hashHex>`；设置后优先于 `ADMIN_PASSWORD` |
| `SESSION_SECRET` | ⭕ | 服务端 | 可选，会话 HMAC 密钥（hex ≥32 字节）。缺省由 `CONFIG_ENCRYPTION_KEY` 派生 |
| `COOKIE_SECURE` | ⭕ | 服务端 | `true/false`，默认 `false`。**纯 HTTP 部署必须 false**，否则浏览器不发送会话 Cookie；前置 TLS 后必须改 `true` |
| `LOG_LEVEL` | ⭕ | 服务端 | `debug/info/warn/error`，默认 `info`。结构化 JSON 日志，敏感字段自动脱敏 |
| `APP_BASE_URL` | ⭕ | 服务端 | 默认 `http://127.0.0.1:3000`，用于服务端自调用；当 `FORCE_HTTPS=true` 时也作为 HTTP→HTTPS 重定向的目标基础地址，生产请设为对外访问地址（如 `https://your-domain.example`） |

## V2.1 变更说明

- 新增 `ADMIN_PASSWORD` / `ADMIN_PASSWORD_HASH` / `SESSION_SECRET` / `COOKIE_SECURE`：这是 V2.1 引入认证后必须关注的四个变量。
- 高德 JS API 的 Key 与安全密钥**也可以在设置页运行时配置**（存 `AppSetting` 键 `amap_jsapi`，免重启生效，优先于环境变量）。详见 `docs/v21-amap-setup.md`。
- 未配置项的行为一律是"明确报错"而非"静默降级"：`AMAP_WEBSERVICE_KEY` 缺失 → 周边取数返回 `NOT_CONFIGURED`，相关维度判为**不可评估**（不默认 0 分、不默认满分）。

## 安全边界

- 服务端秘密（`AMAP_WEBSERVICE_KEY`、`CONFIG_ENCRYPTION_KEY`、`ADMIN_PASSWORD`、`SESSION_SECRET`、数据库口令）不带 `NEXT_PUBLIC_` 前缀，不会进入前端 bundle；
- 用户模型 API Key 只存 `ModelConfig.apiKeyEnc`（AES-256-GCM），所有 API 响应仅含 `apiKeyHint`（尾 4 位）；任何接口不回传明文或密文；
- 日志对 `key/secret/password/token/authorization` 字段自动 `[REDACTED]`；模型调用的失败日志只记 `host`，不回显上游响应体。

## 生成加密密钥

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
