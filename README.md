# ChargeMind

城市新能源汽车充电设施智能选址与运营决策平台（2026 高德空间智能开发者大赛 V2 · 阶段1 工程）。

技术栈：Next.js 15 App Router · React 19 · TypeScript Strict · Tailwind CSS · shadcn/ui 风格组件（Radix）· Zustand · Prisma · PostgreSQL · ECharts · 高德 JSAPI 2.0。

## 快速开始

### 1. 环境要求

- Node.js ≥ 18.18（建议 20/22）
- PostgreSQL ≥ 13（本地或远程实例）
- npm（或 pnpm/yarn，命令等价）

### 2. 安装

```bash
npm install
# 国内网络可用镜像：
# npm install --registry=https://registry.npmmirror.com
```

### 3. 配置环境变量

```bash
cp .env.example .env
```

编辑 `.env`（完整说明见 [docs/environment.md](docs/environment.md)）：

- `DATABASE_URL`：PostgreSQL 连接串（必填）
- `CONFIG_ENCRYPTION_KEY`：64 位十六进制（32 字节），用于加密用户模型密钥（必填）
  生成：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- `NEXT_PUBLIC_AMAP_JSAPI_KEY` / `NEXT_PUBLIC_AMAP_SECURITY_CODE`：高德「Web端 JS API」类型 Key（地图页面需要）
- `AMAP_WEBSERVICE_KEY`：高德「Web服务」类型 Key（服务端取数需要，与 JSAPI Key 不同类型）

未配置地图/取数/模型时，对应功能显示明确的配置指引，**不影响其余功能，也不会发起任何模型调用**。

### 4. 初始化数据库

```bash
# 确保 DATABASE_URL 指向的库已创建，例如：
# createdb chargemind
npx prisma migrate dev      # 建表（开发）；生产用 npx prisma migrate deploy
npm run db:seed             # 导入阶段0真实样本（7 POI / 2 候选 / 评分与供给快照）
```

### 5. 启动

```bash
npm run dev        # 开发 http://localhost:3000
# 或生产：
npm run build && npm start
```

### 6. 验证

```bash
npm run typecheck                 # TypeScript 严格检查
curl http://localhost:3000/api/health   # 数据库连通与配置状态
```

## 功能模块

| 路由 | 模块 | 说明 |
|---|---|---|
| /dashboard | 总览 | 库内指标、供给快照图表、配置状态 |
| /site-selection | 智能选址 | 地图工作台：POI/候选图层、筛选、评分执行、新建候选 |
| /business-analysis | 商圈分析 | 需求锚点结构与 1km 供给快照 |
| /competitor-analysis | 竞争分析 | 候选×竞品距离矩阵与图表 |
| /scenario-simulation | 情景模拟 | 假设移除竞品/调权重反事实重算，历史落库 |
| /ai-agent | AI 助手 | 确定性取数计算 + 可选 AI 解读（用户配置模型） |
| /decision-reports | 决策报告 | 由库内数据生成结构化评审报告 |
| /settings | 设置 | 模型配置（密钥加密）、系统健康、合规说明 |

## AI 模型配置（安全边界）

- 模型名称 / Base URL / API Key / 模型标识 / 兼容协议全部由用户在设置页自行配置；
- **无默认供应商、无内置 Key**；未配置时不发起任何模型调用；
- 密钥 AES-256-GCM 加密后仅存数据库，任何 API 响应只返回尾4位提示（`****xxxx`）；
- 当前支持 OpenAI Chat Completions 兼容协议，其他协议显式报错。

## 数据合规

- 业务数据仅经高德开放平台 API 获取（服务端 Web 服务 + 前端 JSAPI）；
- 千舆平台内分析数据不外带；
- 阶段0种子数据为真实调用样本（深圳·科技园片区，2026-12-10），评分口径 `demo_v0` 为演示公式，未经业务验证。

## 目录结构

```
src/
  app/            # App Router 页面与 API Routes
  components/     # ui / layout / map / charts 通用组件
  features/       # 按业务模块组织的客户端功能组件
  hooks/          # useApi 等
  lib/            # env / logger / errors / crypto / prisma / api-client / amap-loader
  services/       # 高德取数 / 模型调用 / 评分 / 页面数据
  stores/         # Zustand（ui / selection / model）
  types/          # 共享 DTO
  config/         # 导航注册
prisma/           # schema / migrations / seed
docs/             # 环境变量、架构说明
```

## 已知边界（阶段1）

- 竞品样本 5 站（阶段0核对样本），非围栏全量；扩大样本需配置 Web 服务 Key；
- 评分为演示口径，电力/租金等硬约束模块在后续阶段实现；
- 单用户模式，鉴权与多租户在后续阶段实现（见 docs/architecture.md）。