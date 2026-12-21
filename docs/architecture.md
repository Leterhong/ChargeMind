# ChargeMind 架构说明

> 对应 `main` 分支当前实现（产品版本 V2.10，数据库迁移至 V2.14）。本文描述稳定边界与关键数据流；各阶段的实现与验收记录见 `docs/v*.md`。

## 1. 总体结构

电策是 Next.js 全栈应用，采用**单体 Web + 独立采集 Worker + PostgreSQL** 的部署形态。确定性评分、空间指标和投资测算不依赖大模型；AI 只负责在受控工具与证据范围内做调查、解释和策略建议。

```text
浏览器
  │  HTTPS（反向代理终止 TLS）
  ▼
Next.js Web
  ├─ App Router 页面（RSC 优先，交互区为客户端组件）
  ├─ /api/* Route Handlers（鉴权、参数校验、统一响应）
  ├─ 领域服务（空间分析 / 选址评分 / 投资测算 / AI 调查 / 策略闭环 / 报告）
  └─ Prisma ORM
          │
          ▼
     PostgreSQL 16
          ▲
          │  任务、租约、检查点、配额
独立 Worker 容器
  └─ 高德 Web 服务 API

外部依赖：高德 Web 服务 API（仅服务端）、高德 JS API（浏览器）、用户自行配置的模型 API
```

## 2. 代码分层

| 位置 | 职责 |
|---|---|
| `src/app` | App Router 页面、布局、API Route Handlers；页面负责服务端取数和访问守卫 |
| `src/features`、`src/components` | 工作台、地图、评分、投资测算、AI 调查等交互界面与通用 UI |
| `src/stores`、`src/hooks` | 客户端交互状态与请求封装 |
| `src/services` | 领域逻辑：城市数据、空间分析、候选生命周期、决策/投资、Agent 编排、策略与报告、采集任务 |
| `src/lib` | 基础设施：环境变量、认证与会话、访问控制、错误契约、HTTP 客户端、SSRF 防护、日志、纯函数空间引擎 |
| `prisma` | 数据模型、版本化迁移与幂等种子 |
| `scripts` | 独立采集 Worker 入口、单元/空间/端到端验证脚本 |

页面读取优先走服务端组件，直接经领域服务查询 Prisma；地图、表单、筛选等交互以客户端组件增强，通过同源 API 完成写操作和长任务。API 响应统一为 `{ ok: true, data }` 或 `{ ok: false, error }`。

## 3. 核心数据流

### 3.1 城市数据与空间分析

- PostgreSQL 保存行政区划、POI、城市数据集、供给快照与数据质量结果；`CityDataset` 的完整度与空间覆盖率分开计算。
- `src/lib/spatial-engine` 是纯函数层，实现距离/格网、需求密度、竞争、覆盖、盲区与机会评分；服务层负责证据、单位、参数和持久化，缺失数据不会按 0 分或满分处理。
- 城市上下文以服务端 Cookie 为唯一来源，顶栏切换城市后重新取数，页面与 API 按 `cityKey` 隔离，不混用其他城市数据。
- 候选身份、跨版本匹配和变化记录独立保存；展示层按距离口径去重，不覆盖历史候选、评分或报告。

### 3.2 确定性评分与投资测算

- 候选评分保存口径、权重、指标快照与评分结果，可复算、可追溯；不把空间机会分数表述为真实订单或收益预测。
- 投资测算把候选接入 CAPEX/OPEX、利用率、服务费、NPV/IRR、回收期和敏感性分析，保存假设与结果快照；结果显示风险与数据边界。

### 3.3 AI 投资调查与策略闭环

1. 调查保存自然语言需求、需求修订版本和任务版本链；模型通过受控工具读取空间、评分和投资证据。
2. 输出策略计划、假设、工具调用与证据关联；支持反向质疑、反思、反事实情景和修订记录。
3. 策略执行前可进入人工审批；审批绑定分析版本、指纹与计划。执行账本、结果（Outcome）、有效性（Effectiveness）和候选学习分开记录。
4. 关键数字必须有证据关联；模型输出不直接反向改写基础数据。历史版本保留，`candidate` 不会因模型建议自动升级为已验证结论。

### 3.4 数据采集 Worker

- Web 创建和管理采集任务；独立 `worker` 服务轮询数据库，通过租约和 `SKIP LOCKED` 领取任务。
- 采集支持游标、检查点、分页、重试、租约回收和断点续采；按单元与类别记录进度，POI 以高德 `poiId` 幂等写入，新增/更新/疑似失效写入变更记录。
- 分钟/日配额是本地保护阈值，不等同于高德账号额度；遇到配额错误进入等待状态，不伪造成功，也不通过多 IP/多账号绕过。
- 全国批量采集必须由管理员显式启动；调度配置持久化在数据库，Worker 重启后可恢复。

## 4. 认证、权限与安全

- 中间件在 Edge 层生成匿名访客标识、签发安全响应头、检查会话签名并执行生产 HTTPS 跳转；业务页面守卫与服务端接口再次校验会话有效性和账号归属。
- 普通用户在 `/login` 使用邮箱与密码（scrypt 哈希）；管理员入口为 `/admin/login`，无默认口令。会话为有时效的 HMAC 签名 Cookie，并在数据库保留可追溯/可撤销的会话记录。
- 模型 API Key、调查、报告和投资案例按账号隔离；用户模型密钥以 AES-256-GCM 加密存储，响应只返回尾部提示，不在日志中输出明文。
- 输入使用 zod 校验；服务端外呼通过 HTTP 客户端、SSRF 防护与目标限制控制；登录等敏感行为有限流和审计记录。
- 生产配置有硬闸门：弱数据库/管理员口令、未强制 HTTPS 或未启用 Secure Cookie 时拒绝业务请求；仅显式放行不安全默认值的本地/内网演示可跳过，详见 [环境变量与运行配置](environment.md)。

## 5. 数据模型概览

| 领域 | 主要数据 |
|---|---|
| 城市与供给 | `AdministrativeRegion`、`RegionBoundary`、`Poi`、`CityDataset`、`CityDataSnapshot`、`PoiChange`、`SupplySnapshot` |
| 选址与测算 | `Candidate`、`CandidateMetrics`、`Score`、`DecisionScore`、`FeasibilityRecord`、`Simulation`、`InvestmentCase` |
| 空间分析 | `AnalysisRun`、`SpatialAnalysisTask`、`SpatialAnalysisResult`、`SpatialOpportunityArea` |
| 数据采集 | `CollectionTask`、`CollectionCheckpoint`、`CollectionAttempt`、`CollectionLog`、`CollectionWorker`、`DataSourceQuota`、`CollectionSchedule` |
| AI 调查与策略 | `Investigation`、`AgentTask`、`AgentToolCall`、`AgentEvidence`、`StrategyPlan`、`StrategyReflection`、`CounterfactualScenario`、`StrategyApproval`、`StrategyExecution`、`StrategyOutcome`、`StrategyLearningRecord` |
| 账户与审计 | `User`、`AdminSession`、`ModelConfig`、`AppSetting`、`AuditLog`、`ApiCallLog`、`Report` |

数据来源与口径见 [数据合规与来源](DATA.md)、[空间引擎与口径](v24-spatial-engine.md)；全国城市采集细节见 [V2.8 架构](v28-architecture.md)。

## 6. 部署拓扑

- `docker compose` 包含 `db`（PostgreSQL 16 + 命名卷）、`web`（多阶段构建的 Next.js 生产镜像）和 `worker`（复用应用代码，单独入口运行采集循环）。
- `web` 容器内部监听 3000；默认仅发布到宿主机回环 `127.0.0.1:8080`，由同机或受信反向代理提供 HTTPS。跨机反代才显式设置 `WEB_BIND=0.0.0.0` 并限制防火墙。
- `web` 入口在启动时执行版本化 `prisma migrate deploy`、幂等种子和首次行政区划导入，随后启动 Next.js；迁移失败则拒绝启动。
- 环境变量、生产安全开关、启动/升级/备份步骤分别见 [环境变量与运行配置](environment.md) 与 [本地开发与部署](deploy-docker.md)；高德两类 Key 的配置与故障排查见 [高德配置说明](v21-amap-setup.md)。
