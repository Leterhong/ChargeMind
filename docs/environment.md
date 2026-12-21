# 环境变量与运行配置

项目的环境变量按**应用运行时、Docker Compose 编排、生产安全开关**三类管理。开始前以 [`.env.example`](../.env.example) 为模板，将真实配置只保存在未入库的 `.env` 中。

应用侧配置由 `src/lib/env.ts` 的 zod schema 校验：核心配置缺失会直接报错，未配置的可选能力返回明确的 `NOT_CONFIGURED`，不会用占位值静默运行。

## 1. 应用运行变量

| 变量 | 是否必需 | 默认值 | 说明 |
|---|---|---|---|
| `DATABASE_URL` | **应用必填** | — | PostgreSQL 连接串，供应用、Prisma 迁移与脚本使用。格式 `postgresql://用户:密码@主机:端口/库?schema=public`；密码含 `@ : / #` 等字符时需 URL 编码。使用 Docker Compose 时应用连接串由编排自动注入，见下文 `POSTGRES_PASSWORD`。 |
| `CONFIG_ENCRYPTION_KEY` | **应用必填** | — | 必须为 64 位十六进制（32 字节），用于 AES-256-GCM 加密用户的模型 API Key，并在未设置 `SESSION_SECRET` 时派生会话签名密钥。**丢失后已存模型密钥无法解密**；轮换后旧密钥配置与现有会话失效。 |
| `ADMIN_PASSWORD` | 管理员登录/生产必填 | 无 | 管理员登录口令，无默认值。设置时至少 8 位；`NODE_ENV=production` 且未放行不安全默认值时至少 12 位。普通用户不走该密码，而是邮箱注册/登录。留空时 `/admin/login` 无法登录，生产安全闸门也会阻断。 |
| `ADMIN_PASSWORD_HASH` | 可选 | — | 管理员口令的 scrypt 哈希，格式 `scrypt:<saltHex>:<hashHex>`。设置后优先于 `ADMIN_PASSWORD`；适用于不希望以明文形式保存管理员口令的部署。 |
| `SESSION_SECRET` | 可选 | 由 `CONFIG_ENCRYPTION_KEY` 派生 | 会话 Cookie 的 HMAC 密钥。直接设置时长度需 **≥ 32 个字符**才生效；否则回退到由加密密钥派生。单独设置可独立轮换会话密钥。 |
| `NODE_ENV` | 可选 | 本地 `development`；镜像运行阶段 `production` | `production` 会启用生产配置安全闸门。Docker Compose 默认传入 `production`。 |
| `LOG_LEVEL` | 可选 | `info` | `debug` / `info` / `warn` / `error`。结构化日志，敏感字段自动脱敏。 |
| `APP_BASE_URL` | 可选 | `http://127.0.0.1:3000` | 对外基础地址，主要用于生产 HTTP→HTTPS 重定向的目标。公网部署请填真实 HTTPS Origin（如 `https://your-domain.example`），不要填不可达的 localhost。 |
| `AMAP_WEBSERVICE_KEY` | 可选（取数功能需要） | 空 | 高德「Web 服务」Key，仅服务端使用。用于行政区划、POI 检索/周边/逆地理/路径等。未配置时接口返回 409 `NOT_CONFIGURED`，相关数据维度为“不可评估”；Docker 首次启动也不会自动导入行政区划。 |
| `NEXT_PUBLIC_AMAP_JSAPI_KEY` | 可选（地图功能需要） | 空 | 高德「Web 端（JS API）」Key，构建期注入浏览器，属官方设计的前端公开配置。未配置时地图显示配置指引，其余功能不受影响。 |
| `NEXT_PUBLIC_AMAP_SECURITY_CODE` | 可选（与 JSAPI Key 配套） | 空 | JSAPI 安全密钥，与上面的 Key 成对使用。JSAPI 配置也可以在设置页运行时写入数据库，**数据库配置优先于环境变量且免重新构建**。 |
| `VISITOR_ACCESS_CODE` | 可选（旧版兼容） | 空 | 旧版访客邀请码入口。当前普通用户使用邮箱注册/登录；配置后 `/login` 显示折叠的旧邀请码入口，同一浏览器旧访客数据会在首次邮箱注册/登录后迁移。 |
| `AMAP_COLLECTION_MINUTE_LIMIT` | 可选（Worker） | `60` | 采集 Worker 的每分钟请求保护阈值。是本地配额护栏，不是高德官方额度；Compose 将其注入 `worker` 服务。 |
| `AMAP_COLLECTION_DAY_LIMIT` | 可选（Worker） | `5000` | 采集 Worker 的每日请求保护阈值。与分钟阈值一样用于本地限流；上游仍可能因账号自身配额返回错误。 |

模型服务（OpenAI 兼容接口）的 API Key **不是环境变量**：用户在设置页按账号填写，密文保存于 `ModelConfig`，系统没有默认模型 Key，也不会共享平台 Key。高德两类 Key 的配置与故障排查见 [高德配置说明](v21-amap-setup.md)。

## 2. Docker Compose 变量

以下变量由 `docker-compose.yml` 读取，不属于 Next.js 应用的 `getServerEnv` schema。

| 变量 | 是否必需 | 默认值 | 说明 |
|---|---|---|---|
| `POSTGRES_PASSWORD` | **Compose 必填** | — | PostgreSQL 容器首次初始化的密码，也是 `web` / `worker` 注入 `DATABASE_URL` 时的密码来源。请用至少 12 位随机值，建议 `openssl rand -hex 24`（十六进制可避免 URL 保留字符问题）。修改 `.env` 不会自动修改已存在数据卷里的数据库口令：需先在数据库中改口令，或谨慎评估后重建数据卷（会清空数据）。 |
| `WEB_BIND` | 可选 | `127.0.0.1` | `web` 服务宿主端口绑定的 IP，映射为 `WEB_BIND:8080 → 容器3000`。默认仅本机可访问，适合同机 Nginx/Caddy 反代；仅当反向代理在另一台主机上时设置 `0.0.0.0`，同时用防火墙限制可信来源。 |

Docker Compose 的 `web` / `worker` 使用上面 `POSTGRES_PASSWORD` 自动拼接 `DATABASE_URL`，因此 `.env` 里供本地非容器开发使用的 `DATABASE_URL` 不会覆盖容器内数据库地址。若用本机 `npm run dev` 直连 PostgreSQL，则需把 `.env` 的 `DATABASE_URL` 改成本机实际可用的用户、密码、端口和数据库。

## 3. 生产安全开关

| 变量 | 默认值 | 作用 |
|---|---|---|
| `ALLOW_INSECURE_DEFAULTS` | `false` | 显式放行弱口令、纯 HTTP、非 Secure Cookie 等不安全默认值，仅用于**本机/内网演示**。生产公网部署必须保持 `false`；设为 `true` 后安全自检不会硬阻断，但不应作为正式上线配置。 |
| `FORCE_HTTPS` | 应用层：生产且未放行不安全默认值时自动 `true`；Compose 中默认传入 `false` | 强制将业务请求 308 跳转到 HTTPS。**Docker Compose 会显式传递该变量，所以容器化生产环境必须在 `.env` 写明 `FORCE_HTTPS=true`**，同时在前置代理配置证书。 |
| `COOKIE_SECURE` | `false` | 会话 Cookie 的 `Secure` 标志。HTTPS 部署应设为 `true`；强制 HTTPS 开启时也会自动按 Secure 处理。纯 HTTP 内网试用需要 `FORCE_HTTPS=false` 且 `COOKIE_SECURE=false`，否则浏览器不会回传登录 Cookie。 |
| `TRUST_PROXY` | `false` | 是否信任反向代理传入的 `X-Forwarded-For` / `X-Forwarded-Proto`。仅当请求必然经过受控代理时设为 `true`；直接暴露给公网时保持 `false`，否则客户端可伪造来源 IP。HTTPS 在代理终止时必须设为 `true`，应用才会接受代理传入的 https 标记。 |
| `TRUST_PROXY_HOPS` | `1` | 可信反向代理跳数（1–10），用于计算客户端 IP。单层 Nginx/Caddy 反代保持 `1`。 |

### 生产硬闸门

当 `NODE_ENV=production` 且 `ALLOW_INSECURE_DEFAULTS` 不为 `true` 时，以下问题会导致业务请求被拒绝并返回 `503 INSECURE_CONFIG`：

- `DATABASE_URL` 的数据库口令为空、少于 12 位或属于仓库示例弱口令；
- 未配置 `ADMIN_PASSWORD` / `ADMIN_PASSWORD_HASH`，或明文 `ADMIN_PASSWORD` 不足 12 位；
- 有效 Cookie 安全标志未开启；
- 未启用强制 HTTPS。

## 4. 推荐配置组合

### 本地开发（`npm run dev`，直接连本机 PostgreSQL）

```dotenv
DATABASE_URL="postgresql://chargemind:你的本地密码@127.0.0.1:5432/chargemind?schema=public"
CONFIG_ENCRYPTION_KEY="<openssl rand -hex 32 的结果>"
ADMIN_PASSWORD="<至少 12 位的本地管理员口令>"
NODE_ENV="development"
```

本地开发不经过生产闸门，高德 Key 可留空；需要地图或真实取数时再配置对应 Key。

### 本机 Docker Compose 试用（纯 HTTP）

```dotenv
POSTGRES_PASSWORD="<openssl rand -hex 24 的结果>"
CONFIG_ENCRYPTION_KEY="<openssl rand -hex 32 的结果>"
ADMIN_PASSWORD="<至少 12 位的本地管理员口令>"
ALLOW_INSECURE_DEFAULTS="true"
FORCE_HTTPS="false"
COOKIE_SECURE="false"
TRUST_PROXY="false"
WEB_BIND="127.0.0.1"
```

只在本机浏览器访问 `http://127.0.0.1:8080`；不要将这套 HTTP 放行配置用于公网。

### 公网生产（HTTPS 反向代理，同机部署）

```dotenv
NODE_ENV="production"
POSTGRES_PASSWORD="<openssl rand -hex 24 的结果>"
CONFIG_ENCRYPTION_KEY="<openssl rand -hex 32 的结果>"
ADMIN_PASSWORD="<至少 12 位强口令，建议 openssl rand -hex 16>"
SESSION_SECRET="<可选的独立随机会话密钥，至少 32 字符>"
ALLOW_INSECURE_DEFAULTS="false"
FORCE_HTTPS="true"
COOKIE_SECURE="true"
TRUST_PROXY="true"
TRUST_PROXY_HOPS="1"
APP_BASE_URL="https://your-domain.example"
WEB_BIND="127.0.0.1"
```

反向代理必须把 HTTPS 请求转发到 `127.0.0.1:8080` 并传递 `X-Forwarded-Proto: https`。如代理在另一台主机，将 `WEB_BIND` 改为 `0.0.0.0`，把宿主 `8080` 只放行给代理并调整可信跳数。

## 5. 生成密钥与运行注意

```bash
# 64 位十六进制：CONFIG_ENCRYPTION_KEY
openssl rand -hex 32
# 32 位十六进制：可作 POSTGRES_PASSWORD 或 ADMIN_PASSWORD（≥12 位）
openssl rand -hex 16
# 也可用 Node.js 生成 32 字节 hex
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

- `.env` 不要提交到 Git，权限建议设为 `600`；仓库只保留示例占位值。
- `CONFIG_ENCRYPTION_KEY` 和数据库密码需要纳入备份与密钥管理；修改加密密钥前先在测试环境验证已有密文兼容性。
- `NEXT_PUBLIC_*` 仅适合公开配置，任何服务端密钥都不要加该前缀。
- `AMAP_BASE`、`AGENT_BASE`、`API_BASE`、`TEST_DISTRICT` 等仅由验证脚本使用，不是正常部署配置。
- 具体启动步骤、健康检查和升级备份流程见 [本地开发与部署指南](deploy-docker.md)。
