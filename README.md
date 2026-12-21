<h1 align="center">电策 <sub>ChargeMind</sub></h1>

<p align="center"><strong>城市充电基础设施智能选址与投资决策平台</strong></p>

<p align="center">
  <img src="public/mascot.svg" width="190" alt="电策吉祥物“策策”" />
</p>

<p align="center">
  <a href="https://nextjs.org/"><img src="https://img.shields.io/badge/Next.js-15-111827?logo=nextdotjs&amp;logoColor=white" alt="Next.js 15"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript strict"></a>
  <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/PostgreSQL-16-336791?logo=postgresql&amp;logoColor=white" alt="PostgreSQL 16"></a>
  <a href="https://www.prisma.io/"><img src="https://img.shields.io/badge/Prisma-ORM-2D3748?logo=prisma&amp;logoColor=white" alt="Prisma ORM"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green.svg" alt="License: MIT"></a>
</p>

> 电策（ChargeMind）用**真实城市数据 + 受控空间分析 + 可追溯 AI 策略**回答一个问题：
> **在哪个城市、哪个区域、以什么依据，布置值得进一步考察的充电基础设施？**

**在线演示**：<https://chargemind.lethehong.top>

**演示视频**：[competition/demo-video.mp4](competition/demo-video.mp4)（1920×1080、30 fps、3 分 50.9 秒；中文配音 + 烧录字幕；另附 [SRT 字幕](competition/demo-video.srt) 与 [旁白时间轴](competition/demo-video-narration.md)）

<p align="center">
  <img src="docs/assets/readme/dashboard.png" width="880" alt="电策工作台：城市投资态势总览与分区导航" />
</p>

## 它能做什么

- **全国城市数据中心**：真实行政区划、城市数据档案、全国城市地图联动、区县/网格采集与数据质量画像。
- **空间智能分析**：多半径覆盖、需求密度、竞争设施、服务盲区、投资机会评分；所有结果来自库内真实 POI，缺失数据不按 0 处理。
- **候选评审**：同位置重复候选按 15m 口径在展示层合并，保留最新一条；同名不同点位用坐标后缀区分；智能选址页可直接对选中候选执行默认权重的六维评分。
- **覆盖分析定位**：优先分析当前选中候选，其次当前地图选点，最后回退到城市重点片区/城市中心；页面显示分析中心，切换目标时旧结果会被清除并中止未完成请求。
- **AI 投资调查**：自然语言理解投资需求 → 策略计划 → 假设验证 → 工具调用 → 反向质疑 → 决策报告；调查与报告有独立版本。
- **策略闭环与人工审批**：AI 可反思、做反事实比较并提出替代调查计划；人工审批绑定分析版本、指纹与计划 hash，真实执行只走只读工具并记独立账本；Outcome、Effectiveness 与候选学习分开记录，candidate 不会自动升级为 validated。
- **投资测算**：把空间候选接到 CAPEX/OPEX、利用率、服务费、NPV/IRR、回收期与单因素敏感性；保存假设与结果快照，支持候选排序与风险披露。
- **候选区域生命周期**：候选身份、跨版本匹配、新增/变化/淘汰/重新激活、AI 变化解释。
- **后台数据采集**：独立 Worker 进程、PostgreSQL 任务队列、租约与断点续采、配额保护、检查点与运行日志。
- **高德地图工作台**：高德 JSAPI 2.0、分层管理、候选/设施/覆盖/盲区/机会图层，GCJ-02 坐标统一；接入逆地理编码补全地址、地点搜索输入提示，以及驾车/步行/骑行/公交真实路网路径。
- **证据与报告**：关键数字可追溯，报告保留历史版本，不从模型输出反向写库。
- **邮箱账号与 BYOK**：普通用户用邮箱注册/登录；模型配置、调查记录、报告和投资案例跟随账号保存；模型 Key 加密存储、按账号隔离，不共享平台 Key，未配置时 AI 不发起模型调用。

## 为什么是“电策”

“电”代表新能源与充电基础设施，“策”代表策略、选址与决策。
吉祥物**策策**是一枚带插脚耳朵与闪电胸章的小充电伙伴：青绿到电能蓝的渐变代表清洁能源与空间数据，金色插脚代表充电设施，闪电代表数据连接与策略判断，圆形体态传递可靠、持续运行的品牌气质。

> 吉祥物与标识为本项目原创 SVG 资产：`public/mascot.svg`、`src/app/icon.svg`。

## 技术架构

```text
Next.js 15 App Router / React 19 / TypeScript Strict
        │
        ├── 全国城市 / 空间分析 / AI 调查 / 决策报告 / 高德地图
        ├── 认证与会话 / SSRF 防护 / 限流 / 审计
        ├── 空间引擎（纯函数）
        └── AI 策略引擎（计划 / 假设 / 工具 / 证据 / 反思 / 反事实）
        │
Prisma / PostgreSQL
        ├── 行政区划 / POI / 城市数据集 / 快照 / PoiChange
        ├── Investigation / Revision / AgentTask / CandidateIdentity
        ├── CollectionTask / Checkpoint / Attempt / Quota / Schedule
        └── StrategyPlan / Hypothesis / Evidence / Decision / Report
        │
独立 Collection Worker（PostgreSQL SKIP LOCKED 领取）
        └── 高德 Web 服务 API / 缓存 / 配额与退避
```

## 快速开始

### Docker（推荐）

```bash
cp .env.example .env
# 编辑 .env：至少配置 POSTGRES_PASSWORD、CONFIG_ENCRYPTION_KEY、ADMIN_PASSWORD
# 可选：AMAP_WEBSERVICE_KEY、NEXT_PUBLIC_AMAP_JSAPI_KEY、NEXT_PUBLIC_AMAP_SECURITY_CODE
# 首次部署若暂不配置 AMAP_WEBSERVICE_KEY，服务仍可启动，但全国行政区划不会自动导入；
# 页面会提示配置后重启或执行 npm run db:seed:regions
docker compose up -d --build
# Web: http://localhost:8080  Worker: chargemind-worker-1
```

### 本地开发

```bash
npm install
cp .env.example .env
npx prisma migrate deploy
npm run db:seed
# 可选：npm run db:seed:regions（需要高德 Web 服务 Key）
npm run dev
```

访问 `http://localhost:3000`：普通用户在 `/login` 使用邮箱注册/登录；管理员在 `/admin/login` 使用 `ADMIN_PASSWORD` 登录。

公共部署模式下：

- 普通用户入口：`/login`，邮箱注册/登录；用户库以邮箱唯一标识账号，后续切换邮箱验证码登录不需要重新注册；
- 管理员入口：`/admin/login`，继续使用 `ADMIN_PASSWORD`，不要公开给普通用户；
- 模型配置、调查、任务、会话、报告和投资案例跟随账号保存，跨设备登录可继续使用；需自行填写模型 API Key；
- 共享城市 POI/候选/可行性数据由管理员维护，普通用户只读；
- 旧版 `VISITOR_ACCESS_CODE` 邀请码保留为兼容回退入口（配置后登录页显示折叠入口）；同一浏览器旧访客数据在首次邮箱注册/登录后自动迁移到新账号。

### 必需环境变量

| 变量 | 说明 |
|---|---|
| `DATABASE_URL` | PostgreSQL 连接串 |
| `CONFIG_ENCRYPTION_KEY` | 64 位十六进制（32 字节），用于加密模型密钥 |
| `ADMIN_PASSWORD` | 管理员登录口令，无默认值 |
| `AMAP_WEBSERVICE_KEY` | 高德 Web 服务 Key，服务端取数 |
| `NEXT_PUBLIC_AMAP_JSAPI_KEY` | 高德 Web 端 JSAPI Key |
| `NEXT_PUBLIC_AMAP_SECURITY_CODE` | 高德 JSAPI 安全密钥 |

完整说明：[docs/environment.md](docs/environment.md)、[docs/v21-amap-setup.md](docs/v21-amap-setup.md)。

## 数据与合规

- 业务 POI、行政区划等数据通过**高德开放平台官方 API**获取；仓库不包含生产数据库、真实 API Key 或商用 POI 全量导出。
- 使用高德数据必须遵守高德开放平台的服务条款、授权范围、配额和速率限制；本项目不提供绕过配额、爬取或数据转售能力。
- 采集受后台 Worker 的分钟/日配额保护；采集网格会跳过行政区划边界外的单元（不查询香港等境外坐标或邻市网格）。上游返回 `10045` 等配额错误时任务进入 `waiting_quota`，不会伪造入库或重试刷量。
- 演示截图和种子数据仅用于说明产品形态，不构成投资收益、车流、订单、人口或功率数据。
- 数据模型、来源、版本追踪与开发自测说明见 [docs/DATA.md](docs/DATA.md)。

## 文档

- [架构说明](docs/architecture.md)
- [数据合规与来源](docs/DATA.md)
- [环境变量](docs/environment.md)
- [Docker 部署](docs/deploy-docker.md)
- [空间引擎与口径](docs/v24-spatial-engine.md)
- [AI 投资调查](docs/v27-phase3-acceptance.md)
- [全国城市数据采集](docs/v28-final-acceptance.md)
- [V2.10 策略执行与结果学习](docs/v210-phase12-strategy-execution-learning-report.md)
- [开发与验证记录](docs/)

## 开源协议

代码以 [MIT License](LICENSE) 开源。
高德地图/POI 数据、第三方模型服务、行政区划边界数据不随代码一并授权，使用者需自行取得合法授权并遵守对应服务条款。

## 贡献

欢迎提交 Issue 和 Pull Request：

1. Fork 仓库并创建分支；
2. 保持 TypeScript、测试和迁移可复现；
3. 不提交 `.env`、API Key、生产数据库或未脱敏用户数据；
4. 涉及数据口径/算法变更时同步更新文档与测试。

## 已知边界

- 赛道数据以真实 API 配额为约束；采集网格已跳过市界外单元，避免因查询境外/邻市坐标触发 `10045`。若账号自身配额仍受限，任务会暂停等待而非伪造。
- 候选机会评分是空间代理指标，不是投资收益、回本周期或订单预测。
- 智能选址的“客流代理（POI 需求指数）”使用库内真实需求 POI 的类别权重生成相对指数，不是实际客流或车流；地图热力格网与附近地址均标注为代理口径，可在页面显示或隐藏。
- 地址字段由高德逆地理编码补全，作为补充字段保存，不覆盖原始采集 `source` / `rawPayload`；这是高德真实返回的地址，不是人工编造。
- 人口、车流、充电订单、功率等真实运营数据未接入时，系统不会声称拥有这些数据。
- 投资测算（NPV/IRR/回收期/敏感性）由用户输入的利用率、服务费、成本等假设驱动，属于投前桌面测算；仓库中的深圳示范案例是半真实示例，不代表真实客户试点结果。
- 全国大规模采集必须由管理员显式启动，并受配额与后台队列控制。

---

**电策 · 城市充电投资决策平台** · 让每一个选址结论都有数据依据。
