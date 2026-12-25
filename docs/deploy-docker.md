# 本地开发与部署指南

本文覆盖两种运行方式：**Docker Compose（推荐，包含数据库、Web 与采集 Worker）**和**本机 Node.js + PostgreSQL 开发**。每个变量的含义、默认值与生产安全要求见 [环境变量与运行配置](environment.md)；系统边界见 [架构说明](architecture.md)。

## 1. 环境要求

- **Docker 方式**：Linux 云主机或本机 Docker Engine + Docker Compose v2；建议至少 2 核 4 GB 内存。内存较小时可增加 2–4 GB swap，构建期已限制 Node 堆上限。两个应用镜像体积较大，建议预留 15 GB 以上磁盘。
- **本机开发**：Node.js 22 LTS（推荐；`package.json` 最低声明为 18.18）、npm、PostgreSQL 16。无需全局安装 Prisma CLI，使用项目依赖即可。
- **高德服务（可选）**：服务端「Web 服务」Key；前端「Web 端（JS API）」Key 与配套安全密钥。未配置时应用仍可启动，但对应地图或取数功能会显示未配置指引；高德配额与申请方式见 [高德配置说明](v21-amap-setup.md)。

## 2. Docker Compose

### 2.1 服务组成

| 服务 | 镜像/构建 | 作用 | 默认端口 |
|---|---|---|---|
| `db` | `postgres:16-alpine` | PostgreSQL，数据保存在命名卷 `pgdata` | 仅 Compose 内部 5432 |
| `web` | 仓库 `Dockerfile` 多阶段构建 | Next.js 页面与 API、定时任务以外的业务服务 | 宿主机 `127.0.0.1:8080 → 容器3000` |
| `worker` | 复用同一套代码 | 独立采集循环，经数据库队列领取任务 | 无对外端口 |

`web` 容器入口会依次等待数据库、执行版本化 **`prisma migrate deploy`**、执行幂等种子、检查行政区划（表为空且有 Web 服务 Key 时自动导入一次），最后启动 `next start`。迁移失败会退出，不会带着不完整的 schema 运行。

### 2.2 本机试用（HTTP）

仅用于本机/内网演示，**不要把 HTTP 试用配置直接暴露到公网**。

```bash
cp .env.example .env
```

编辑 `.env`，至少设置：

- `POSTGRES_PASSWORD`：数据库密码，建议 `openssl rand -hex 24`；Compose 的 `web` / `worker` 会自动用它拼接数据库连接；
- `CONFIG_ENCRYPTION_KEY`：`openssl rand -hex 32` 生成的 64 位 hex；
- `ADMIN_PASSWORD`：至少 12 位的本地管理员口令；
- 本机纯 HTTP 试用需设置 `ALLOW_INSECURE_DEFAULTS=true`、`FORCE_HTTPS=false`、`COOKIE_SECURE=false`，保持 `TRUST_PROXY=false`、`WEB_BIND=127.0.0.1`。

然后构建并启动：

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f web
```

首次构建需要数分钟。日志看到 `migrations applied`、`starting ChargeMind on :3000` 且 `/api/health` 返回成功后，即可访问：

- 普通用户：<http://127.0.0.1:8080/login>
- 管理员：<http://127.0.0.1:8080/admin/login>

### 2.3 公网生产（HTTPS）

1. 在 `.env` 使用强随机值配置 `POSTGRES_PASSWORD`、`CONFIG_ENCRYPTION_KEY`、`ADMIN_PASSWORD`（或只配置 `ADMIN_PASSWORD_HASH`）；详见 [推荐配置组合](environment.md#4-推荐配置组合)。
2. 显式设置 `NODE_ENV=production`、`FORCE_HTTPS=true`、`COOKIE_SECURE=true`、`TRUST_PROXY=true`、`TRUST_PROXY_HOPS=1`、`APP_BASE_URL=https://your-domain.example`，保持 `ALLOW_INSECURE_DEFAULTS=false`。
3. 同机 Nginx/Caddy 终止 TLS 后反向代理到 `http://127.0.0.1:8080`，保留 `Host` 并传递 `X-Forwarded-Proto: https`、`X-Forwarded-For`。同机反代保持 `WEB_BIND=127.0.0.1`；只有反代运行在其他主机时才设 `WEB_BIND=0.0.0.0`，并只放行代理来源访问宿主机 8080。
4. 执行 `docker compose up -d --build`。用域名访问 `/api/health` 与 `/login`，确认证书有效、登录后刷新仍保持会话。若出现 `503 INSECURE_CONFIG`，说明生产安全项未满足，按错误提示补齐，不要用放行不安全默认值绕过正式环境要求。

### 2.4 首次登录与账户

- **普通用户**：`/login` 使用邮箱注册/登录。调查、会话、报告、模型配置与投资案例跟随账号保存，跨设备登录可继续使用；模型 Key 需用户自行填写（BYOK）。
- **管理员**：`/admin/login` 使用 `ADMIN_PASSWORD` 或 `ADMIN_PASSWORD_HASH`；无默认口令，不要将管理员口令发给普通用户。
- **共享数据**：城市 POI、候选、可行性等共享数据由管理员维护，普通用户只读。
- **旧访客入口**：旧邀请码登录入口与 `VISITOR_ACCESS_CODE` 已移除；历史 `cm_visitor` 浏览器数据仍会在首次邮箱注册/登录后自动迁移到新账号。

### 2.5 首次/补充初始化高德数据

- 未配置 `AMAP_WEBSERVICE_KEY` 时，区划表为空会在 Web 日志给出警告且城市选择器无数据。补上 Key 后执行 `docker compose restart web`，入口会再次检测并导入；也可在 Web 就绪后执行 `docker compose exec web npm run db:seed:regions`（仅表为空时导入，幂等，需要 Web 服务 Key）。
- 全国行政区划导入只调用一次高德接口，通常需要约 30–60 秒；实际耗时与配额以高德账号为准。
- 地图使用高德 JS API；除构建期环境变量外，也可以在登录后的「设置」页填写 JS API Key 与安全密钥，保存后数据库配置优先，免重建生效。

### 2.6 更新、备份与回滚

更新代码并备份数据库后，重建 Web 与 Worker 并替换容器（数据库卷保留）：

```bash
# 升级前备份（示例：压缩后保存在当前目录）
docker compose exec -T db pg_dump -U chargemind -d chargemind | gzip > chargemind-backup-$(date +%F-%H%M).sql.gz

docker compose build web worker
docker compose up -d --force-recreate web worker
docker compose ps
docker compose logs --tail 100 web
```

- 仅改文档或数据库无变化的纯前端改动可以只重建 `web`；涉及服务端、依赖、Worker 或数据迁移时应同时重建 `worker`。
- `docker compose down` 不删除命名卷；**不要随意执行 `docker compose down -v`**，它会删除数据库数据卷。
- 若新版本异常，可切回发布前提交重新构建镜像；数据库回滚需使用升级前备份，不能只回退代码而忽略结构迁移。
- 构建完成后磁盘紧张时，可在确认镜像正常后清理构建缓存：`docker builder prune`。不要清理仍在使用的镜像或数据库卷。

### 2.7 部署后检查与常见问题

```bash
docker compose ps                         # db healthy；web healthy；worker running
docker compose logs --tail 80 web         # 应看到迁移、种子、区划及 Ready
curl -fsS http://127.0.0.1:8080/api/health
```

健康响应应为 `{"ok":true, ...}`，数据库连接为正常。进一步可在登录后检查 `/dashboard` 指标、`/site-selection` 地图、`/ai-agent` 与 `/settings`。

| 现象 | 原因与处理 |
|---|---|
| `POSTGRES_PASSWORD 必填` 或 Web 无法通过环境校验 | `.env` 没有填写 `POSTGRES_PASSWORD` 或 `ADMIN_PASSWORD` 等必需值，按 [环境变量](environment.md) 补齐后重建。 |
| 页面/接口返回 `503 INSECURE_CONFIG` | 生产安全闸门未通过：检查强数据库/管理员口令、`FORCE_HTTPS=true`、`COOKIE_SECURE=true`；本地 HTTP 试用则按 2.2 设置 `ALLOW_INSECURE_DEFAULTS=true`。 |
| 证书正常但浏览器反复重定向或 Cookie 不生效 | 反代未传 `X-Forwarded-Proto: https`、`TRUST_PROXY` 未开启，或 `APP_BASE_URL` 仍是 localhost；同 HTTPS 部署应统一为 https + Secure Cookie。 |
| 从代理访问 502 | 跨机反代时 `WEB_BIND` 仍为 `127.0.0.1`，或未放行代理到宿主 8080；同机反代则确认代理指向 `127.0.0.1:8080` 且 `web` 已 healthy。 |
| 城市选择器为空 | 未导入行政区划：配置 `AMAP_WEBSERVICE_KEY` 后重启 Web，或执行 `docker compose exec web npm run db:seed:regions`。 |
| 地图空白/加载失败 | JSAPI Key 与安全密钥不配套、域名白名单不含当前地址，或数据库里保存的运行时配置覆盖了环境变量；见 [高德配置说明](v21-amap-setup.md)。 |
| 取数报 `10009` / `10021` / `10045` | Key 类型不匹配、QPS 受限或账号配额不足；系统会记录/降级并进入等待，不会伪造数据。 |
| 构建时 OOM | 增加内存或 swap（如 2 GB），释放构建缓存，保持 Dockerfile 默认的 Node 堆上限。 |

## 3. 本机开发（不使用 Docker）

1. 准备 PostgreSQL 16 数据库与账号，并复制配置：

   ```bash
   npm ci
   cp .env.example .env
   ```

2. 编辑 `.env`：`DATABASE_URL` 指向本机实际数据库，设置 `CONFIG_ENCRYPTION_KEY` 与 `ADMIN_PASSWORD`。本机开发为 `NODE_ENV=development`，不需要 `POSTGRES_PASSWORD`、`WEB_BIND` 等 Compose 变量。需要地图/取数时再配置高德变量与前端 JSAPI 变量。
3. 让当前终端加载 `.env`（`tsx` 种子脚本不会自动读取该文件），然后生成客户端、应用版本化迁移并写入演示种子：

   ```bash
   # Linux / macOS；Windows 可使用 Git Bash，或在每条 tsx 命令前用 --env-file=.env
   set -a
   . ./.env
   set +a

   npm run db:generate
   npm run db:deploy
   npm run db:seed
   # 可选：需要全国城市选择器时
   npm run db:seed:regions
   npm run dev
   ```

   Windows PowerShell 的等价种子命令为 `npx tsx --env-file=.env prisma/seed.ts` 与 `npx tsx --env-file=.env prisma/seed-regions.ts`。`npm run dev` 由 Next.js 读取 `.env`。

4. 打开 <http://localhost:3000>：普通用户 `/login` 邮箱注册/登录；管理员 `/admin/login`。页面、登录与会话依赖数据库，完整使用前请确认第 1–3 步已完成。

> 真实高德采集会消耗账号配额。开发时如需调用外部取数或采集，请使用自己的 Key，并遵守官方服务条款与配额。
