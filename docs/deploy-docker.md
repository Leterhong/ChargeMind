# ChargeMind 云服务器 Docker 部署教程

目标：在您自己的云服务器上把 ChargeMind 跑成**公网可访问的网页**，得到 `http://服务器IP:3000`（可再配域名）。

## 一、准备（约 10 分钟）

1. **云服务器**：阿里云/腾讯云等任意 Linux 服务器，建议 2核4G 起（构建 Next.js 需要内存；1G 小机器可用本地构建后传镜像）。
2. **安装 Docker 与 Compose**（以阿里云 Linux/Ubuntu 为例）：
   ```bash
   curl -fsSL https://get.docker.com | bash
   systemctl enable --now docker
   docker compose version   # 确认 v2 可用
   ```
3. **安全组/防火墙**：放行 TCP 3000 端口（生产建议改为 80/443 + 反向代理，见文末）。
4. **两个高德 Key**（https://console.amap.com/dev/key/app）：
   - 「Web服务」类型 Key → `AMAP_WEBSERVICE_KEY`（服务端取数：搜索/周边统计/驾车路径）
   - 「Web端(JS API)」类型 Key + 配套安全密钥 → `NEXT_PUBLIC_AMAP_JSAPI_KEY` / `NEXT_PUBLIC_AMAP_SECURITY_CODE`（前端地图）
   - 注意：两类 Key 不可混用（混用报 10009/10021 等错误，系统会如实提示）。

## 二、上传工程并配置

```bash
# 解压下载的 ChargeMind 工程包，进入 chargemind 目录
cd chargemind

# 生成部署环境变量文件（不要提交到 git）
cat > .env <<'EOF'
POSTGRES_PASSWORD=换成强密码
CONFIG_ENCRYPTION_KEY=换成64位hex
AMAP_WEBSERVICE_KEY=你的Web服务Key
NEXT_PUBLIC_AMAP_JSAPI_KEY=你的JSAPIKey
NEXT_PUBLIC_AMAP_SECURITY_CODE=你的JSAPI安全密钥
EOF

# 生成加密密钥（填入上面 CONFIG_ENCRYPTION_KEY）：
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# 无 node 也可用：openssl rand -hex 32
```

> 安全说明：`CONFIG_ENCRYPTION_KEY` 用于加密用户在设置页配置的模型 API Key，**丢失将无法解密已存密钥**；`.env` 只存在服务器上。JSAPI Key 会出现在前端（官方开发模式设计），生产可在高德控制台为该 Key 绑定域名白名单。

## 三、一条命令启动

```bash
docker compose up -d --build
```

首次构建约 3~8 分钟。启动流程自动完成：等待数据库就绪 → `prisma db push` 建表 → 导入种子（幂等）→ 启动 Web。

```bash
docker compose logs -f web    # 看到 "starting ChargeMind on :3000" 即就绪
curl http://localhost:3000/api/health
# 期望：{"ok":true,"data":{"database":{"connected":true},...,"webserviceKey":true,"jsapi":true}}
```

**访问地址：`http://你的服务器公网IP:3000`** —— 这就是可以直接打开、操作、演示的网页。

## 四、验收清单

- [ ] `/dashboard` 指标与供给图表有数据
- [ ] `/site-selection` 地图渲染（真实底图 + 图层）
- [ ] `/ai-agent` 发送示例任务 → 11 步执行、工具记录、推荐结论（配好 Web服务 Key 后应为 high 置信）
- [ ] `/settings` 健康检查全绿；可添加您的 AI 模型配置（密钥加密存储不回传）

## 五、常见问题

| 现象 | 原因与处理 |
|---|---|
| 地图空白/加载失败 | JSAPI Key 与安全密钥不配套，或控制台设置了域名白名单未包含当前地址 |
| 搜索/统计报 10021 | Web服务 Key QPS 限流：系统已内置退避重试；个人 Key 额度低，稍候重试或提升配额 |
| 取数报 10009 | Key 类型不匹配：Web服务与 JSAPI 是两类 Key，分别申请 |
| 构建 OOM | 小内存机器加 swap：`fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile` |
| 3000 打不开 | 云安全组未放行 3000；或 `docker compose ps` 看容器状态 |

## 六、生产加固（可选）

- **域名 + HTTPS**：Nginx/Caddy 反代 3000 → 443；Caddy 一行：`reverse_proxy localhost:3000`（自动签证书）
- **改端口**：compose 中 `"3000:3000"` 改 `"80:3000"`
- **数据备份**：`docker compose exec db pg_dump -U chargemind chargemind > backup.sql`
- **鉴权**：当前为单用户设计，公网长期开放前建议加访问认证（后续阶段实现 RBAC；临时可用 Nginx basic auth）

## 七、本套件验证状态（如实说明）

- 应用本体：已在沙箱真实构建、启动、全页面与 Agent 完整分析实测（含用户 Web服务 Key 实时通路，置信度 high）。
- Docker 套件：Dockerfile/compose/entrypoint 按上述实测环境编写；**沙箱无 Docker 守护进程，镜像构建未在本环境实际执行**。若构建报错，把日志发我即可修复。