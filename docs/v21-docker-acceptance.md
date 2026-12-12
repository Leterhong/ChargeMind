# ChargeMind V2.1 Docker 验收报告

- 服务器：`43.164.0.215`（Ubuntu 24.04 / Docker 29.1.3 / Compose 2.40.3 / 内存 1.9G，已加 2G swap）
- 部署目录：`/home/ubuntu/chargemind`
- 访问：`http://43.164.0.215:8080`（容器 3000 → 宿主 8080）
- 镜像：多阶段构建（`deps → builder → runner`），Node 22 Alpine

---

## 一、构建与启动验收

| 检查项 | 结果 |
|---|---|
| `docker compose build web` | **exit 0**（多次重建验证，本次迭代共 5 次构建） |
| `docker compose up -d --force-recreate web` | 容器 Started，`Ready in ~500ms` |
| `GET /api/health` | **200** |
| `docker ps` | `chargemind-web-1` Up、`chargemind-db-1` Up (healthy) |
| 端口映射 | `0.0.0.0:8080->3000/tcp` |
| 与既有服务共存 | TraceLab（`8081`）零中断，307 正常 |

### 已修复的构建/启动阻断项

1. 仓库缺 `public/` → 构建失败 → `RUN mkdir -p /app/public`
2. `docker-entrypoint.sh` 为 CRLF → `exec: no such file or directory` → 本地转 LF + 镜像内 `sed -i 's/\r$//'`
3. runner 缺 `tsconfig.json` + `src/` → 种子脚本 `@/lib/prisma` 别名 `MODULE_NOT_FOUND`（静默跳过、全站空数据）→ 补两行 `COPY`
4. 1.9G 内存机构建 OOM → `ENV NODE_OPTIONS=--max-old-space-size=1536` + 2G swap
5. 磁盘曾达 93% → `docker builder prune -af` 回收 11.2G，降至 69%
6. 新增代码若静态 `import "node:net"` 并被编入 Edge/浏览器图 → `UnhandledSchemeError` → 相关能力收敛到服务端专用模块，删除 `instrumentation.ts` 方案
7. runner 阶段漏 `scripts/` → 镜像内 `npx tsx scripts/unit-tests.ts` 报 `ERR_MODULE_NOT_FOUND`（此前靠手工 `docker cp` 才跑通）→ Dockerfile 增 `COPY --from=builder /app/scripts ./scripts`，验收脚本随镜像交付

---

## 二、镜像与运行时结构

```
runner 阶段:
  /app/.next            Next.js 构建产物
  /app/node_modules     Prisma Client + 运行时依赖（含 tsx，供 seed 使用）
  /app/prisma           schema + migrations
  /app/src              seed 与脚本所需的别名源码
  /app/scripts          unit-tests.ts / e2e-tests.mjs
  /app/public
  /app/tsconfig.json    路径别名解析
  /app/docker-entrypoint.sh
```

启动顺序：等待 `db` healthy → `prisma migrate deploy`（失败回落 `db push`）→ 种子（幂等）→ `next start -p 3000`。

---

## 三、环境变量注入（均来自 compose，密钥不落盘镜像）

| 变量 | 来源 | 说明 |
|---|---|---|
| `DATABASE_URL` | compose 拼装 | `postgresql://chargemind:***@db:5432/chargemind` |
| `POSTGRES_PASSWORD` | `.env`（600，openssl 随机） | 数据库口令 |
| `CONFIG_ENCRYPTION_KEY` | `.env`（64 hex 随机） | 模型 Key AES-256-GCM 主密钥 |
| `AMAP_WEBSERVICE_KEY` | `.env` | 高德 Web 服务 Key（服务端专用） |
| `ADMIN_PASSWORD` | `.env` | 管理员登录口令（无默认值） |
| `COOKIE_SECURE` | 默认 `false` | 纯 HTTP 部署必须 false，否则浏览器不发送 Cookie |
| `SESSION_SECRET` | 可选 | 缺省由 `CONFIG_ENCRYPTION_KEY` 派生 |
| `NEXT_PUBLIC_AMAP_JSAPI_KEY` / `_SECURITY_CODE` | 构建期 ARG | 前端公开变量（官方设计），亦可在设置页运行时配置 |

---

## 四、部署操作要点（避免重复踩坑）

1. **`docker compose build` 日志出现 `#12 DONE` 时镜像尚未导出**。必须等到 `naming to docker.io/library/chargemind-web:latest done` 与 `web Built`，否则 `up -d` 仍用旧镜像（本次曾因此误判"修复无效"）。
2. `docker compose up -d web` 在镜像 ID 未变时会判定 Running 而**不重建**，需 `--force-recreate`。
3. 上传文件若来自 Windows 检出，会带 CRLF；`node:net`/`tsx`/shell 脚本对 CRLF 敏感，统一 `sed -i 's/\r$//'`。
4. Git Bash 的 SFTP/SCP 会做路径转换，需 `MSYS_NO_PATHCONV=1`；`ssh2` 的 `fastPut` 不可用，改用 `readFileSync + writeFile`。
5. 服务器 root 直登已关闭，实际账号为 `ubuntu`（sudo NOPASSWD）。

---

## 五、验收命令清单（可复现）

```bash
# 构建与重启
cd /home/ubuntu/chargemind
sudo docker compose build web          # 等 "web Built"
sudo docker compose up -d --force-recreate web

# 健康检查
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/health   # 200

# 单元测试
sudo docker exec chargemind-web-1 npx tsx scripts/unit-tests.ts             # 18/18

# 端到端验收（需 ADMIN_PASSWORD）
sudo docker exec -e ADMIN_PASSWORD=<pw> -e AMAP_BASE=http://127.0.0.1:3000 \
  chargemind-web-1 node scripts/e2e-tests.mjs                               # 25/25

# 迁移状态
sudo docker exec chargemind-web-1 npx prisma migrate status
```

---

## 六、验收结论

**通过**。镜像可重复构建、容器可重复重建、健康检查 200、单元 18/18、端到端 25/25、页面 8/8 返回 200、与同机既有服务无冲突。

遗留：容器以 root 运行；纯 HTTP 部署（建议前置 TLS）；镜像体积 1.75GB（Prisma + Next 产物，可后续用 standalone 输出压缩）。
