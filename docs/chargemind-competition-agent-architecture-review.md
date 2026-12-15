# ChargeMind 参赛版 Agent / 空间智能 / 策略闭环架构审查报告

- 审查日期：2026-12-15（Asia/Shanghai）
- 审查对象：`G:\ChargeMind`，分支 `main`，HEAD `5991cf3 feat(v2.10): complete AI reflection and counterfactual strategy analysis`
- 审查身份：首席 AI Agent 架构师 / 空间智能系统专家 / 竞赛技术负责人
- 审查性质：**只读专项架构审查**。本报告是唯一新增交付物；未修改业务代码、未迁移数据库、未安装依赖、未创建 Skill 文件、未提交 / push Git、未覆盖用户未提交文件。
- 产品定位基线：**“首席策略家”**。三个核心竞争力 = **自主调查、空间智能、证据驱动决策**。与定位无关的功能不纳入本次审查。
- 外部资料基线：高德 MCP Server / LBS Skill / 地图 CLI 官方文档（见 §6、§7、§13）。外部资料只用于能力对照，不代表项目已接入。

## 0. 执行摘要

**实际成熟度：后端策略与证据底座明显强于前端呈现；V2.9 策略引擎已具备“证据驱动动态调整”的真实代码路径，V2.10 闭环已具备数据模型 / 服务 / API，但尚未前端化、尚未完成真实模型与真实执行验收。当前不是“缺一个全新 Orchestrator”，而是“已有能力分裂、未整合、未展示、未真实验收”。**

最重要的 3 个问题：

1. **Agent 入口分裂，自主调查感知弱。** `/ai-agent` 主链路是“需求理解 → 确认 → investigate → 轮询任务详情”的任务式工作台，不走 `/api/agent/chat` SSE；旧 `agent-orchestrator` 是确定性 11 步流水线，V2.6 原生 Tool Calling 循环只服务无 `investigationId` 的旧任务。评委看到的不是“模型自主多轮调查”，而是“表单 + 任务进度 + 结果卡”。
2. **V2.10 闭环后端存在但前端不可见，真实执行未验证。** 复盘 / 反事实 / 审批 / 执行 / 学习 API 已存在，但 `InvestmentWorkbench` / `StrategyPanels` 未调用这些闭环面板；Phase B 报告明确真实模型 0 次 / 0 Token、执行引擎真实工具路径 NOT TESTED、经验只生成 `candidate`、`validated_improved` 当前实现不可达。
3. **空间智能与证据决策未形成评委可见闭环。** 当前调查主工具集主要读库内高德 POI 与 V2.4 空间结果；高德实时 Web 服务能力在 legacy `agent-tools` 中存在，但未进入 V2.9 调查主链路。地图在右栏 380px 侧栏中，不是核心工作区；策略调整 → 工具 → 证据 → 决策 → 复盘 → 反事实 → 审批 → 执行 → 学习没有在同一界面串起来。

关键裁决：

- **MCP：C 暂不接入（参赛版）。** 现有服务端高德 Web 服务封装已覆盖核心 POI / 驾车 / 地理编码 / 行政区边界；MCP 会带来重复工具、Adapter、权限与 Token 成本，且 MCP 本身不算创新。保留未来按 B 最小接入的条件（见 §6）。
- **三个自有 Skill：暂缓创建实体 Skill 文件。** `chargemind-strategy-skill` / `chargemind-spatial-skill` / `chargemind-evidence-skill` 的实质规则已分散在 `strategy-advisor` / `strategy-engine` / `tools` / `requirement-ai` / evidence / trust 中；当前没有统一 Skill 加载、版本管理、按任务类型注入机制。先做“服务端版本化规则模块”，不要先建装饰性 Skill 文件（见 §7）。
- **是否具备开始参赛版改造条件：具备，但只能按三阶段整合，不能重写。** 前置条件：保护未提交变更；先补真实执行 / 真实模型验收口径；先整合入口与前端闭环，再谈演示打磨。

## 1. 审查范围、方法与证据等级

### 1.1 证据等级

| 等级 | 含义 | 本报告使用口径 |
|---|---|---|
| A | 已追踪源码与真实执行路径 | 有源码调用链，且有真实只读调用 / 真实 PG 测试 / 已交付验收报告支撑 |
| B | 代码存在但缺执行验证 | 源码路径清楚，但缺真实模型、真实端到端执行或前端运行验证 |
| C | 仅接口 /  schema / 路由定义 | 有 API / 模型 / DTO，但未见完整业务执行或前端消费 |
| D | 无法确认 | 依赖生产 Key、配额、线上环境、用户审批或未保留证据 |

### 1.2 只读保护事实

当前工作区存在未提交变更，审查期间未触碰：

- 4 个既有 V2.9 文档 modified：`docs/v29-phase1-audit.md`、`docs/v29-phase1-progress.md`、`docs/v29-phase2-1-progress.md`、`docs/v29-phase2-audit.md`
- Phase A/B 未提交变更：`prisma/schema.prisma`、counterfactual / reflection engine、`src/lib/ai-agent/token-budget.ts`、`src/lib/agent/execution/*`、Phase1.2 API 路由、三个迁移目录、验收脚本与两份报告。
- 本地库：PostgreSQL `127.0.0.1:55432/chargemind`，25 个迁移 up to date；存在历史 schema/default drift，禁止无审查 `migrate dev`。
- 已交付验收基线：Closure 19/19、P1.1 services 34/34、P1.0 engine 24/24、Phase0 53/53、P1.1 API 17/17、P1.0 API 14/14、Phase0.1 API 11/11、Phase12 service 53/53、Phase12 API 23/23；`npm run build` PASS。来源：`docs/v210-phase11-closure-report.md`、`docs/v210-phase12-strategy-execution-learning-report.md`。

## 2. 产品定位与竞争力基线

ChargeMind 的参赛叙事不应是“接了 DeepSeek / 高德 / MCP / Skill”，而应是：

> 一个面向城市新能源基础设施投资的**证据约束型策略智能体**：把自然语言投资问题转成可审计假设，用空间工具取证，按证据动态调整调查策略，对结论做反向质疑，并在人工批准后执行替代策略、沉淀可复核经验。

三个核心竞争力的当前代码支撑：

| 竞争力 | 已有支撑 | 缺口 |
|---|---|---|
| 自主调查 | `requirement-ai` 双路径理解；`strategy-engine` H1-H7 / S1-S10；`strategy-advisor` 受约束建议；V2.6 `model-runner` 原生 Tool Calling | 主入口不是自由多轮对话；动态调整未在前端形成“自主感”；真实模型验收不足 |
| 空间智能 | V2.4 coverage / density / competition / blindspots / opportunity；`spatial-engine-service` 指纹缓存；GCJ02 地图上下文；高德 POI / 驾车 / 行政区封装 | 当前调查主链路偏库内分析；实时高德能力未统一进入 TOOL_DEFS；地图不是核心工作区 |
| 证据驱动决策 | `AgentEvidence` / evidence attribution / trust / decision；假设无证据必须 inconclusive；challenge 伪造证据拒绝；V2.10 复盘 / 反事实 / 审批 / 执行 / 学习 | 闭环未前端化；真实执行未验证；经验只 candidate；`validated_improved` 不可达 |

## 3. AI 对话 / Agent 动态工具调用逐项核查

### 3.1 能力逐项标记

| 能力 | 状态 | 关键证据 | 等级 |
|---|---|---|---|
| `/ai-agent` 页面入口与鉴权 | 已实现有代码证据 | `src/app/ai-agent/page.tsx:11-66`：`requireAdminPage` → 城市上下文 → 并行取 investigations / legacy tasks / reports / modelConfigs / amap jsapi 设置 → 渲染 `InvestmentWorkbench` | B |
| 对话组件与多轮上下文 | 部分实现 | `src/features/ai-agent/investment-workbench.tsx`：本地 `useState messages`，初始 assistant 欢迎语硬编码；`understandAI()` POST `/api/agent/requirements/understand`；`confirm()` POST `/api/agent/investigate`；`pollTask()` 每 1200ms GET `/api/agent/tasks/[id]`。未见InvestmentWorkbench调用 `/api/agent/chat` SSE | B |
| 旧 SSE 对话入口 | 已实现但非主入口 | `src/app/api/agent/chat/route.ts:20-77`：zod input≤500，ChatSession / ChatMessage，调用 `runAgent()`；`src/services/agent-orchestrator.ts:117` 起为确定性 11 步流水线，模型仅可选结论解读 | B |
| 旧演示 run 入口 | 已实现但非主入口 | `src/app/api/agent/run/route.ts:25-83`：`site_review` / `supply_summary` 确定性取数 + `scoreCandidate`，可选 `chatWithUserModel` 解读 | B |
| System Prompt | 部分实现 | 分散硬编码：`model-runner.ts:118-152`（工具取数 / 不编造 / 机会分非收益 / 数据不足停止 / 城市服务端固定 / 最终 JSON / 反向质疑）；`strategy-advisor.ts:166-190` 四类 SYSTEM；`requirement-ai.ts`；reflection / counterfactual system-prompt。未见统一 Skill 加载 / 版本管理 / 按任务类型注入 | B |
| 模型配置与调用 | 已实现有代码证据 | `src/services/model-client.ts:28-67` `chatWithUserModel`：无默认供应商 / 内置 Key，未配置抛错，temperature 0.3，max_tokens=cfg.maxTokens；`probeToolCalling:84-142` 真实探测 tool_calls 并落库；`src/lib/ai-agent/llm.ts:67-122` `chatWithTools` 非流式 OpenAI 兼容 + SSRF guard | B |
| 任务创建与执行路由 | 已实现有代码证据 | `src/lib/ai-agent/executor.ts:33-117` `startAgentTask`：需求确认 / 城市匹配 / missing>0 needsConfirmation / hash 去重 / createTaskVersion / setTimeout 30ms 调度；`:120-176` `runAgentTask`：deterministic/strategy → `runStrategyTask`；modelConfigId 且无 investigationId → `runModelDrivenTask`；其余调查任务 → `runStrategyTask` | B |
| TOOL_DEFS 统一注册表 | 已实现有代码证据 | `src/lib/ai-agent/tools.ts:199-643` 14 个工具；`runTool:647-652` schema.parse → execute；`listToolCatalog:655-657`；`assertCity:43` 拒绝跨城 | A（注册表与真实只读调用路径已核实；Phase B 报告记录真实 `get_city_dataset` 1 次） |
| 模型动态 Tool Calling | 已实现但只服务旧任务 | `src/lib/ai-agent/model-runner.ts:192` `runModelDrivenTask`；主循环约 :399-671：`chatWithTools(cfg.id, messages, MODEL_TOOLS)` → 校验工具名 / 参数 / 城市 / 重复 / 预算 → `runTool` → role=tool 回传 messages；数据不足禁止 `search_candidate_areas`；最终服务端强制质量收口 | B |
| V2.9 策略引擎动态调整 | 已实现有代码证据 | `src/services/strategy-engine.ts`：`buildSeeds` H1-H7 / S1-S10；`evaluateHypothesis` 无证据必须 inconclusive；`runStrategyTask` 约 :1224 起原子抢占 / 检查点续跑 / dependencies+priority 主循环 / H1 rejected 短路 / S9 风险研判 / S10 证据决策 / AI 建议 / 规则插入 S2b、S4b | B |
| AI 策略建议与约束 | 已实现有代码证据 | `src/services/strategy-advisor.ts:215-319` `callAdvisor` 分项预算 + 输入 Token 预算，`chatWithTools(..., [], ...)` 不传工具；`adviseAdjustment:625-848` Zod+语义校验，合法 `insert_task` 创建 M{n}；`challengeDecision:851-927` 伪造证据整条拒绝 | B |
| 工具结果回传与审计 | 已实现有代码证据 | V2.6：role=tool 回传 + `AgentToolCall` / `AgentEvidence` / `StrategyAdjustment(tool_invocation)`；V2.9：`runTool` → `AgentEvidence` → `attributeTaskEvidence`；V2.10：`StrategyExecutionCall` 独立审计，不写历史 `AgentToolCall` | B |
| 计划 / 假设生成 | 已实现有代码证据 | `strategy-engine.buildSeeds` 生成 H1-H7 与 S1-S10；`strategy-advisor.adviseHypotheses` 可追加模型假设；假设状态 supported / rejected / inconclusive 由真实 artifacts 判定 | B |
| 策略调整 | 已实现有代码证据 | 模型建议 `insert_task / skip_task / reprioritize / prioritize_hypothesis / request_data / terminate`；规则动态插入 S2b / S4b；工具全失败记录 adjustment；`request_data` 被接受但只记录 missingData，不自动 halt / 补数 | B |
| 决策报告 | 已实现有代码证据 | `getAgentTaskDetail` 返回 candidates / toolCalls / evidence / decision / plan / mode / modelCalls / budget / trust / dataQuality / change；前端 `openReport()` GET `/api/reports/[id]`，导出 `/api/reports/[id]/export`；legacy `report_generate` 由库内评分与证据链生成 | B |
| 取消 / 重试 / 僵死恢复 | 已实现有代码证据 | `executor.ts:178-218` cancel / retry 事务内归档旧决策；策略重试保留已物化候选；`recoverStaleAgentTasks:221-228` >10min 标 failed | B |
| 前端执行过程展示 | 已实现有代码证据 | `investment-workbench.tsx:992` 起执行过程卡：`task.plan` 步骤 + `task.toolCalls`，mode 徽章 model / strategy / fallback / deterministic；`StrategyPanels` 挂载 :1061 | B |
| V2.10 闭环前端展示 | 尚未实现 | `StrategyPanels` 只 GET/POST `/api/agent/tasks/{id}/strategy`（:87/:117）；features 中未见 reflection / counterfactual / approval / execution / learning 面板调用 | C |

### 3.2 真实架构图（如实标缺失）

```text
用户自然语言
  │
  ▼
/ai-agent page.tsx ──渲染── InvestmentWorkbench
  │                         │
  │                         ├─ understandAI → /api/agent/requirements/understand
  │                         │      └─ requirement-ai：AI JSON 草案 / fallback 规则 / 服务端校验
  │                         ├─ confirm → /api/agent/investigate
  │                         │      └─ executor.startAgentTask → runAgentTask
  │                         │             ├─ V2.9 调查任务 → strategy-engine.runStrategyTask
  │                         │             │      ├─ H1-H7 / S1-S10 / dependencies+priority
  │                         │             │      ├─ runTool → TOOL_DEFS(14) → V2.4 spatial / DB
  │                         │             │      ├─ AgentEvidence / hypothesis / decision
  │                         │             │      └─ strategy-advisor：建议 / 假设 / 调整 / challenge
  │                         │             └─ V2.6 旧任务(无 investigationId) → model-runner
  │                         │                    └─ chatWithTools + MODEL_TOOLS + role=tool 回传
  │                         ├─ pollTask → /api/agent/tasks/{id}
  │                         ├─ StrategyPanels → /api/agent/tasks/{id}/strategy
  │                         └─ SpatialMapWorkbench → /api/map/context + /api/regions/boundary
  │
  ├─ 旧入口（非当前主链路）
  │    /api/agent/chat → agent-orchestrator：确定性 11 步 + 可选模型解读
  │    /api/agent/run  → 确定性 site_review / supply_summary + 可选模型解读
  │
  └─ V2.10 后端闭环（API 存在，前端未接）
       reflection-engine → StrategyReflection / ReflectionFinding
       counterfactual-engine → CounterfactualScenario / CounterfactualAnalysis
       strategy-approval → StrategyApproval
       strategy-execution-plan → buildExecutionPlan
       strategy-execution → StrategyExecution / StrategyExecutionCall
       recordOutcomeAndLearning → StrategyOutcome / StrategyEffectiveness / StrategyLearningRecord

缺失 / 弱连接：
  [缺失] InvestmentWorkbench ↔ V2.10 闭环面板
  [缺失] 统一多轮 SSE / 流式状态 ↔ 当前 pollTask 主链路
  [弱] 高德实时 Web 服务 ↔ V2.9 TOOL_DEFS（legacy agent-tools 有，主调查工具集偏库内）
  [缺失] 统一 Skill / Prompt 版本化加载 ↔ 分散硬编码 System Prompt
  [未验证] 真实模型 / 真实批准执行 / validated_improved / validated 经验
```

### 3.3 重复建设判定

| 问题 | 判定 | 依据 |
|---|---|---|
| 已有动态调用吗？ | **有，但分裂。** V2.6 `model-runner` 是原生 Tool Calling 动态循环；V2.9 `strategy-engine + strategy-advisor` 是证据驱动策略动态调整。二者不是同一层：前者模型直接选工具，后者模型只建议、服务端校验后执行 | `model-runner.ts`；`strategy-engine.ts`；`strategy-advisor.ts` |
| V2.9 能动态调整吗？ | **能。** 假设 rejected 短路、S2b / S4b 规则插入、模型 insert_task M{n}、skip / reprioritize / terminate、challenge 高严重度下调决策类型 | `strategy-engine.ts` 主循环与规则插入段；`strategy-advisor.ts:625-927` |
| 是否需要新 Orchestrator？ | **不需要重写。** 现有 executor + strategy-engine 已能完成调查闭环；应做“入口整合 + 状态流 + 前端呈现”，不是再造一个编排器 | `executor.ts:120-176` 路由注释明确 V2.9 调查必须走策略引擎 |
| 旧 chat / run 是否保留？ | **降级为兼容 / 演示入口，不作为参赛主叙事。** 主链路统一走 investigate；旧 SSE 可复用为状态流 adapter，但不应让评委看到两套 Agent | `chat/route.ts`；`agent-orchestrator.ts`；`run/route.ts` |
| 已有架构能完成就不重写 | **成立。** 参赛版最小改造是整合现有服务与前端，不新增 V2.11/V2.12，不拆十几个 Phase | 本报告 §11 / §12 |

## 4. 高德能力全面盘点

### 4.1 能力分层

| 层 | 模块 | 事实 | 等级 |
|---|---|---|---|
| 服务端 Web 服务封装 | `src/services/amap-webservice.ts` | `searchPoi:56` `/v3/place/text`；`searchAround:67` / `searchAroundPaged:80` `/v3/place/around`；`geocode:103` `/v3/geocode/geo`；`drivingRoute:111` `/v3/direction/driving`。Key 仅服务端 `AMAP_WEBSERVICE_KEY`，未配置明确报错 | B |
| 高德 POI 取数 v2 | `src/services/amap-poi.ts` | `callCached:81` PoiQueryCache TTL 24h + ApiCallLog；`aroundByCategory:141` 分页 / 去重 / status 与 source 分离；`searchText:186`；`driving:199`；`parseLocation:209` | B |
| 行政区边界 | `src/services/amap-district.ts` | `/v3/config/district`；`fetchBoundary:118` 单 adcode polyline，GCJ02；实测注释记录全量三级约 472KB / 54s，区县边界需逐个请求 | B |
| 库内空间分析 | `src/services/spatial-engine-service.ts` | `loadCitySpatialData:123-181` 只读库内 POI / 数据集 / 边界，不触发高德；指纹=算法版本+城市+实时统计+边界；`runSpatialAnalysis:258-330` cacheKey + upsert；五种 kind coverage / density / competition / blindspots / opportunity | B |
| 地图上下文 API | `src/app/api/map/context/route.ts:15-131` | 只返回当前任务 / 版本城市内空间数据；GCJ02；bbox=候选外扩 5km；每类最多 800 点按最近候选排序；返回 counts / truncated / quality；明确需求 POI 是空间代理 | B |
| 前端 JSAPI 加载 | `src/lib/amap-loader.ts` | `loadAmap:118-154` JSAPI 2.0 + key + securityCode；`loadPlugins:157-165` 支持 PlaceSearch / Driving 按需加载 | B |
| 前端地图工作台 | `src/features/ai-agent/spatial-map-workbench.tsx` | 图层：AOI / district / candidates / charging / competition / demand / rings / coverage；`fetch /api/map/context` :205；`loadAmap` :237；边界 `fetch /api/regions/boundary` :372；GCJ02 提示 :642。**未见 /ai-agent 实际调用 PlaceSearch / Driving 插件的证据** | B / D（插件实际使用无法确认） |
| legacy Agent 高德工具 | `src/services/agent-tools.ts` | `place_search:42` 真实高德 text；`nearby_search:65` around，无 Key 降级库内样本并标注；`charging_query:84` around 充电站，降级库内；`route_plan:120` driving，未配置如实报错；`area_stats:140` 库内覆盖格网；`candidate_score:167` 六维评分 + 可选 anchors 驾车实测；`compare_candidates:314`；`report_generate:358` | B |
| 当前 V2.9 调查工具 | `src/lib/ai-agent/tools.ts` | 14 个工具主要读 DB / CityDataset / DataQuality / SpatialAnalysisResult / AgentCandidate；不直接执行 SQL / Shell；`search_candidate_areas:469` 依赖 opportunity artifacts，最少间距 1500m，数据代表性低强制降置信度，不凑数 | A / B |

### 4.2 已接 / 未接 / 仅前端 / 无法验证

| 能力 | 状态 | 说明 |
|---|---|---|
| 地理编码 | 已接高德 API | `amap-webservice.geocode`；但是否进入当前调查主链路未见证据 |
| 关键词 POI | 已接高德 API | `amap-webservice.searchPoi` / `amap-poi.searchText` / legacy `place_search` |
| 周边 POI | 已接高德 API | `amap-poi.aroundByCategory` / legacy `nearby_search` / `charging_query` |
| 驾车路径 | 已接高德 API | `amap-poi.driving` / `amap-webservice.drivingRoute` / legacy `route_plan` / `candidate_score` anchors |
| 行政区边界 | 已接高德 API | `amap-district.fetchBoundary`；前端 `/api/regions/boundary` 消费 |
| 坐标系 | 已明确 GCJ02 | map context / spatial-map / amap-district 均标注 GCJ02；未见 WGS84 转换链路证据 |
| 覆盖率 / 网格 / 竞争 / 盲区 / 机会 | 已实现库内空间分析 | V2.4 五种 kind；不是实时高德计算 |
| 缓存与来源记录 | 已实现 | PoiQueryCache / ApiCallLog；SpatialAnalysisResult cacheKey / dataFingerprint；工具 evidence / citations |
| 逆地理编码 | 未接 | 官方 MCP 有 `maps_regeocode`；项目未见封装 |
| POI 详情搜索 | 未接 | 官方 MCP 有 `maps_search_detail`；项目未见封装 |
| 距离测量 API | 未接 | 官方 MCP 有 `maps_distance`；项目用 haversine / driving，未见独立距离 API |
| 天气 / 公交 / 步行 / 骑行 / 打车 / 专属地图 | 未接 | 与充电投资核心定位弱相关，参赛版不优先 |
| JSAPI PlaceSearch / Driving 插件 | 仅具备加载能力，实际使用无法确认 | `loadPlugins` 存在；/ai-agent 未见调用证据，不得声称已用 |
| 生产 Key / 配额 / 线上成功率 | 无法确认 | 依赖环境变量与高德控制台，本次只读审查未读取密钥 |

## 5. 高德 MCP 接入评估（必须三选一）

### 5.1 官方能力对照

高德官方 MCP Server 概述列出的能力包括：生成专属地图、导航到目的地、打车、地理编码、逆地理编码、IP 定位、天气、骑行 / 步行 / 驾车 / 公交路径规划、距离测量、关键词搜索、周边搜索、详情搜索。官方快速接入说明支持 Streamable HTTP 与 Node.js I/O 两种接入方式，推荐 Streamable HTTP；Node.js I/O 示例使用 `npx -y @amap/amap-maps-mcp-server` 与 `AMAP_MAPS_API_KEY`。官方文档截图中的 Streamable HTTP 工具名包括 `maps_geo`、`maps_regeocode`、`maps_text_search`、`maps_around_search`、`maps_search_detail`、`maps_direction_driving`、`maps_distance` 等。<RichMediaReference>["https://lbs.amap.com/api/mcp-server/summary","https://lbs.amap.com/api/mcp-server/gettingstarted"]</RichMediaReference>

### 5.2 裁决：**C 暂不接入（参赛版）**

理由：

1. **重复性高。** 核心 POI text / around、驾车、地理编码、行政区边界已有服务端封装；MCP 的 `maps_text_search` / `maps_around_search` / `maps_direction_driving` / `maps_geo` 与现有能力高度重叠。
2. **动态调查提升有限。** V2.9 的“自主性”来自假设 / 证据 / 策略调整，而不是工具协议。把现有工具换成 MCP 不会自动产生更强调查能力。
3. **开发量与风险不低。** 需要 MCP Client / Adapter、工具发现、schema 映射、错误分类、超时 / 取消、审计、城市边界、预算、Key 权限、重复请求治理；这些现有 `runTool` / `llm` / `model-client` 已有一套。
4. **Token 与上下文成本。** MCP 工具清单进入模型上下文会增加 Token；当前已有 14 个 TOOL_DEFS + MODEL_TOOLS，再叠一套协议工具会稀释模型注意力。
5. **统一管理冲突。** 任务书要求 TOOL_DEFS 统一管理；MCP 若直接暴露给模型，会形成第二套工具注册表，破坏服务端 zod / 城市 / 预算 / 审计收口。
6. **参赛创新口径。** DeepSeek / 高德 / MCP / Skill 本身不算创新；评委更应看到证据约束策略闭环。

### 5.3 未来若转为 B 的最小范围

仅当真实案例证明以下缺口影响结论时，才按 **B 有选择接入**，且必须经 Adapter 收口进 TOOL_DEFS：

- `maps_regeocode`：候选点行政区 / 地址归属复核（当前 district 归属主要靠库内行政区中心 / 边界）。
- `maps_search_detail`：关键 POI 详情补证（商圈 / 类型 / 地址），用于证据链而非候选凑数。
- `maps_distance`：仅当需要官方距离口径且与 haversine / driving 口径冲突时。

不推荐接入：天气、打车、导航唤端、专属地图、公交 / 步行 / 骑行、IP 定位、热力图链接生成。

## 6. Skill 体系评估

### 6.1 现有模型调用是否支持 Skill 化

| 检查项 | 结论 | 证据 |
|---|---|---|
| 系统提示注入 | 支持 | `llm.chatWithTools` messages 含 system；`model-runner.buildMessages` / `strategy-advisor.SYSTEM_*` / reflection / counterfactual system-prompt |
| 动态上下文 | 支持 | requirement-ai 上一版需求保持；strategy-advisor payload 含 latestEvidence / failedTools / dataStatus / remainingBudget；reflection / counterfactual deterministic_json_context |
| 按任务类型加载规则 | 部分支持 | executor 按 investigationId / mode 路由；advisor 按 purpose 选择 SYSTEM；但未见统一“任务类型 → Skill 规则包”加载器 |
| 版本管理 | 部分支持 | reflection / counterfactual 有 promptVersion；SpatialAnalysisResult 有 algorithmVersion；System Prompt 本身未见统一版本注册 |
| Skill 与工具分离 | 概念上可分离，实体未建 | advisor 不传工具，只输出建议；工具执行在 runTool；但无 Skill 文件 / 注册表 |
| 执行审计 | 支持 | StrategyModelCall / StrategyAdjustment / AgentToolCall / AgentEvidence / StrategyExecutionCall / AuditLog |
| 影响工具选择 | 支持但受约束 | advisor insert_task 的 requiredTools 必须在 TOOL_DEFS；model-runner 工具名 / 参数 / 城市 / 预算服务端校验 |
| 项目内 Skill 实体 | 未发现 | Glob `**/SKILL.md` 无结果；src / docs 无 *skill* 文件；未见三个 chargemind-*-skill |

### 6.2 三个待评估方案裁决

| 方案 | 裁决 | 理由 |
|---|---|---|
| `chargemind-strategy-skill` | **暂缓创建实体文件；先做服务端版本化策略规则模块** | 实质已在 `strategy-engine` / `strategy-advisor`：H1-H7、S1-S10、预算、依赖、insert_task 校验、challenge。建 Skill 文件若无加载器 / 版本 / 注入机制，不产生执行价值 |
| `chargemind-spatial-skill` | **暂缓创建实体文件；先统一空间工具与地图联动规则** | 实质已在 `tools.ts` 空间工具 + `spatial-engine-service` + map context。缺口是实时高德能力是否进入主链路、地图是否核心工作区，不是缺一个 Skill 文件 |
| `chargemind-evidence-skill` | **暂缓创建实体文件；先统一证据 / 信任 / 决策展示规则** | 实质已在 evidence / trust / decision / challenge / reflection validator。缺口是前端证据链与闭环展示，不是缺一个 Skill 文件 |

### 6.3 高德官方 LBS Skill 的定位

高德官方提供 `amap-jsapi-skill`（前端地图开发）与 `amap-lbs-skill`（LBS 综合服务：POI 搜索、周边、路径、旅游规划、热力图链接、Key 配置），通过 ClawHub / zip 分发，面向 OpenClaw 工作区 skills 目录。官方地图 CLI 则是“Skill + CLI + GUI 容器”方案，用命令行操控地图容器。<RichMediaReference>["https://lbs.amap.com/api/skill/ready-to-use/summary","https://lbs.amap.com/api/cli/map-cli/summary"]</RichMediaReference>

对 ChargeMind 的结论：

- **只作地图能力用法参考，不安装为参赛核心依赖。**
- Skill 不得当权限系统；不得绕过服务端执行；不得让前端 Skill 直接决定投资结论。
- 若未来引入 Skill 机制，必须先有：服务端规则注册表、版本、按任务类型注入、审计、与 TOOL_DEFS 的边界。否则暂缓。

## 7. V2.10 策略闭环评估

### 7.1 十个模型与数据关系

| 模型 | schema 位置 | 作用 | 闭环状态 |
|---|---|---|---|
| StrategyReflection | `prisma/schema.prisma:889` | 确定性 / AI 复盘版本化记录，inputSnapshot / inputFingerprint / structuredResult / validation | 服务与 API 存在；前端未接 |
| ReflectionFinding | :955 | 复盘发现，rule / model / human，证据 ID 与关联事实 | 同上 |
| CounterfactualScenario | :988 | 替代策略假设场景，绑定来源复盘与 baselineFingerprint | 同上 |
| CounterfactualAnalysis | :1027 | 一次反事实分析尝试，attempt / version / inputFingerprint / alternativePlan / comparison | 同上 |
| StrategyApproval | :1068 | 人工审批绑定分析版本与替代方案快照，executionLimits / expiresAt | API 存在；单一 admin；前端未接 |
| StrategyExecution | :1103 | 经审批的执行尝试，planHash / planSnapshot / taskStatusBefore/After | 服务存在；真实工具路径 NOT TESTED |
| StrategyExecutionCall | :1142 | 真实工具调用审计，不写历史 AgentToolCall | 注入 runner 测试通过；真实执行未验证 |
| StrategyOutcome | :1168 | 执行结果与计划 / 基线确定性比较 | 服务存在；无 observed 真实策略结果 |
| StrategyEffectiveness | :1183 | 效果验证结论，客观指标优先 | `validated_improved` 当前实现不可达 |
| StrategyLearningRecord | :1196 | 只从真实执行与效果验证沉淀经验 | 只生成 candidate；validated 分支不可达 |

### 7.2 可复用服务与真实执行缺口

| 服务 | 关键事实 | 等级 |
|---|---|---|
| `reflection-engine.generateAiReflection:303` | 任务未结束拒绝；模型未配置拒绝；`resolveStageOutputBudget`；上下文过大拒绝截断；`chatWithTools(..., [], ...)`；JSON / schema / 事实一致性校验；失败保留 raw / errors | B |
| `counterfactual-engine.generateCounterfactualAnalysis:269` | 场景 / 城市校验；任务未结束拒绝；Token 预算；`prepareAnalysis:173` 用 `SELECT ... FOR UPDATE` 锁场景行；同 fingerprint 成功复用；失败重试 attempt+1；取消后禁止写成功 | B |
| `strategy-execution-plan.buildExecutionPlan:105-210` | 只从已批准分析快照 + Phase1.0 真实 AgentToolCall 历史参数生成计划；缺失参数 blocked 不猜测；依赖环检测；scope expansion 需审批允许；工具必须 TOOL_DEFS 存在且 zod 通过；`hashExecutionPlanSnapshot:213-216` 排除 planHash 自身 | B |
| `strategy-execution.createStrategyExecution:80-171` | 校验 approved / 未过期 / 分析版本 + fingerprint + planHash + baselineFingerprint；P2002 并发回读 created=false | B |
| `strategy-execution.runStrategyExecution:348-509` | 真实 `runTool`（可注入 toolRunner 测试）；取消后工具返回写 cancelled 不计成功；blocked / 超时写 skipped；状态 completed / partially_completed / failed / blocked / cancelled | B（真实工具路径 NOT TESTED） |
| `recordOutcomeAndLearning:182-336` | 客观指标来自 StrategyExecutionCall；evidence / hypothesis / decision / newRisks 显式 unknown；全成功且调用数<基线→partially_improved，=基线→no_measurable_improvement，>基线→regressed；部分失败→partially_improved / insufficient_data；经验只从 completed / partially_completed 且 actualCalls>0 生成，status 只 candidate | B |
| `strategy-approval` | 单一 admin 审批，`requireAdmin`，无多角色；写操作 audit | B |
| Token 预算 | `src/lib/ai-agent/token-budget.ts:29` effective=min(model,stage)，低于 min 抛 `MODEL_OUTPUT_BUDGET_TOO_LOW` 422；reflection / counterfactual 阶段请求 8192 / min 1024 | A（Closure 测试覆盖） |

### 7.3 是否形成真实数据关系闭环？

**数据模型与服务层：能形成闭环。产品层：尚未形成评委可见闭环。验收层：尚未真实闭环。**

- 已具备：Reflection → Scenario → Analysis → Approval → ExecutionPlan → Execution → ExecutionCall → Outcome → Effectiveness → LearningRecord 的 schema 关系与服务调用。
- 未具备：前端面板消费；真实人工批准后的真实工具执行；真实模型端到端；`validated_improved` / `validated` 经验。
- 是否需要统一工作流？**需要一个薄工作流 facade / 状态机整合现有服务，不需要重新实现 V2.10，不新增学习算法。** 当前服务已可复用，缺的是“按任务状态推进 + 前端展示 + 真实验收”。
- 哪些只是 API 存在：approval / execution / learning 的 GET/POST 路由存在，但 features 未见调用；reflection / counterfactual 同样未见前端面板。
- 哪些未经真实执行验证：执行引擎真实工具路径、真实模型、生产部署 / 迁移、真实策略结果、validated 经验。来源：`docs/v210-phase12-strategy-execution-learning-report.md` 第 6 / 10 节。

## 8. `/ai-agent` 前端体验审查与三区域设计

### 8.1 12 项必备体验逐项核对

| # | 必备体验 | 当前状态 | 证据 / 缺口 |
|---|---|---|---|
| 1 | 自然语言输入与需求确认 | 已实现 | `understandAI` / `parseRule` / 结构化需求确认表单，explicit / context / inferred / default 来源徽章，澄清问题列表 |
| 2 | 模型选择与能力提示 | 已实现 | 左栏模型选择，Tool Calling 探测徽章，maxModelCalls 默认 10 / maxToolCalls 默认 16；未配置模型提示确定性模式 |
| 3 | 任务启动 / 取消 / 重试 | 已实现 | `confirm` / `cancel` DELETE / `retry` POST；预算 / 候选数缺失禁止开始 |
| 4 | 执行进度与步骤可见 | 已实现 | `pollTask` 1200ms；执行过程卡 :992 起展示 plan 步骤与 toolCalls |
| 5 | 工具调用与结果可见 | 部分实现 | toolCalls 记录可见，但工具参数 / 证据来源 / 失败原因的结构化展示不足 |
| 6 | 假设 / 策略调整可见 | 部分实现 | `StrategyPanels` 展示策略详情，但调整前后计划 / 校验 / 执行结果偏 JSON 调试态 |
| 7 | 候选列表与排序 | 已实现 | 候选区域卡 :1063 起，rank / score / grade / confidence / metrics |
| 8 | 地图联动与图层 | 部分实现 | `SpatialMapWorkbench` :1127 挂载，但位于右栏 380px aside，不是核心工作区；图层丰富但策略 / 证据联动弱 |
| 9 | 证据链与来源 | 部分实现 | 右栏证据链 / 决策可信度存在，但证据 → 假设 → 决策 → 复盘的可追溯叙事不足 |
| 10 | 决策与不确定性 | 已实现 | 决策与不确定性卡、trust / dataQuality、机会分非收益提示 |
| 11 | 版本对比与报告导出 | 已实现 | `loadComparison` / `explainChanges` / `loadCandidateHistory` / `openReport` / export |
| 12 | 复盘 / 反事实 / 审批 / 执行 / 学习闭环 | 尚未实现 | V2.10 API 存在但前端未接；评委无法在 /ai-agent 看到闭环 |

### 8.2 当前布局事实

- `investment-workbench.tsx:540`：`grid-cols-1 xl:grid-cols-[260px_minmax(0,1fr)_380px] 2xl:grid-cols-[280px_minmax(0,1fr)_420px]`
- 左栏：调查版本历史 + legacy 任务 + 模型选择 / 预算。
- 中栏：聊天区 + 需求确认 + AI 理解结果卡 :817 + 调查版本卡 + 跨版本对比 + 执行过程 :992 + StrategyPanels :1061 + 候选区域 :1063。
- 右栏 aside :1101：当前城市与数据质量、候选地图 :1127、候选详情、决策可信度、决策与不确定性、证据链、报告预览 / 导出。
- 页面 badge 仍写 “V2.7 投资调查” :680，与 V2.9/V2.10 叙事不一致。
- 视觉基线：`tailwind.config.ts` primary `#1668dc` 科技蓝、surface 白 / 浅灰、accent 青绿，符合浅色专业科技风。`spatial-map-workbench.tsx:65` coverage 图层色 `#7b5cd6` 为紫色辅助色，虽非主色，但参赛版建议替换为蓝 / 青绿系，避免紫色观感。

### 8.3 参赛版三区域设计

**原则：地图是核心工作区，不是聊天框旁边的数据卡片。**

1. **左区：对话与策略控制（约 300–340px）**
   - 自然语言输入、需求确认、模型 / 预算、任务启动 / 取消 / 重试。
   - 策略计划 / 假设 / 调整建议以“策略卡片”呈现，不直接暴露调试 JSON。
   - 明确显示当前模式：strategy / model / fallback / deterministic。
2. **中区：空间地图分析（弹性主区，≥50% 宽度）**
   - 地图默认放大为核心工作区；候选 / 充电站 / 需求 POI / 竞争 / 盲区 / 机会 / 覆盖格网 / 行政区 / 分析环。
   - 点击候选 → 左区策略与右区证据同步；点击证据 → 地图定位；策略调整插入 S2b / S4b → 地图显示复核范围。
   - 保留 GCJ02 / 数据截断 / 空间代理 / 数据质量提示。
3. **右区 / 底区：时间线证据决策（约 360–420px 或底部抽屉）**
   - 时间线：需求 → 假设 → 工具 → 证据 → 调整 → 决策 → 复盘 → 反事实 → 审批 → 执行 → 学习。
   - 证据链可展开来源 / 参数 / 算法版本 / 置信度；决策卡显示不确定性与反向质疑。
   - V2.10 闭环面板：复盘发现、反事实对比、审批状态、执行调用、效果验证、经验 candidate。

视觉：白 / 浅灰背景、科技蓝主色、青绿辅助；禁紫色主色；地图为核心；不能只是聊天框 + 数据卡片。

## 9. 评委视角竞争力

### 9.1 最有竞争力 3 创新点

1. **证据约束的策略动态调整与反向质疑。** 模型不是直接写结论，而是在预算 / 依赖 / 证据归属 / 工具注册表约束下提出 insert_task / skip / reprioritize / terminate；challenge 伪造证据整条拒绝，高严重度可下调决策类型。
2. **空间代理指标 + 数据质量降置信度 + 不凑数候选。** 机会分明确非收益；数据代表性低强制降置信度；候选最少间距 1500m；不足目标数量如实返回更少；地图明确需求 POI 是空间代理。
3. **可审计反事实 → 人工审批 → 真实执行 → 经验沉淀闭环。** 执行计划只从已批准快照与真实历史工具参数生成，缺失参数 blocked 不猜测；执行调用独立审计；经验只 candidate，未验证不进入 validated。（当前需补真实执行验收后才能作为完整演示。）

### 9.2 最影响获奖 3 短板

1. **真实验收不足。** 真实模型 0 次 / 0 Token；执行引擎真实工具路径 NOT TESTED；评委若问“真的跑过吗”，当前只能回答服务测试与注入测试。
2. **前端闭环不可见。** V2.10 后端强但 /ai-agent 看不到复盘 / 反事实 / 审批 / 执行 / 学习，创新被埋没。
3. **自主调查感知弱。** 主入口是任务式工作台，旧 SSE 与 V2.6 动态调用分裂；评委可能认为是“固定流程 + AI 解读”，而非自主策略智能体。

### 9.3 最值得展示 1 完整案例

**深圳 440300 投资调查案例**（真实任务 ID `cmxmyf0pz0002ez4gtlbawgo7`，策略计划 `cmxmyf0ra0004ez4g0tkltmcv`）：

自然语言需求 → 服务端需求确认 → H1-H7 假设 → S1 数据基线 / S2 需求分布 / S3 覆盖 / S4 竞争 / S5 盲区 / S6 机会 / S7 候选筛选 / S8 比较 / S9 风险 / S10 证据决策 → 候选地图与证据链 → 复盘 → 反事实场景 → 人工审批 → 执行替代策略 → 效果验证 → candidate 经验。

当前可演示到：需求 / 策略 / 候选 / 证据 / 决策 / 复盘与反事实 API。执行段必须经真实人工批准后验收，不能模拟。

### 9.4 评委最可能 5 个技术问题与真实系统回答

| 问题 | 用真实系统能力回答 |
|---|---|
| 如何防止模型编造数据 / 证据？ | 工具只能经 `runTool` + zod + 城市边界；假设无证据必须 inconclusive；challenge / adjustment 校验证据 ID 归属，伪造证据拒绝；数据不足禁止候选筛选；最终服务端质量收口 |
| 策略如何动态调整而不是固定流水线？ | `strategy-engine` 按 dependencies+priority 调度；H1 rejected 短路；H2 rejected 插 S2b；候选竞争密集插 S4b；advisor 合法 insert_task 创建 M{n}；预算 / 任务上限 / 关键任务不可跳过 |
| 空间结论凭什么可信？ | GCJ02 库内高德 POI + V2.4 空间算法版本 + 数据指纹缓存；数据质量 / 代表性评估；机会分非收益；候选置信度随数据质量降级；地图明示空间代理与截断 |
| MCP / Skill / DeepSeek / 高德是不是创新？ | 不是。它们是基础设施；创新在证据约束策略闭环、空间代理决策口径、可审计反事实执行学习 |
| V2.10 是否真的“学习”了？ | 当前只从真实执行生成 candidate 经验；`validated_improved` 当前实现不可达；evidence / hypothesis / decision 变化指标显式 unknown；必须真实批准执行后才谈验证 |

## 10. 方案分类：A 必须保留 / B 必须整合 / C 必须新增 / D 暂缓或删除

### A 必须保留

- `TOOL_DEFS` / `runTool` / `listToolCatalog` / `assertCity`
- `strategy-engine` / `strategy-advisor` / `strategy-read`
- `requirement-ai` / `requirements` / `executor`
- `spatial-engine-service` / V2.4 spatial / `amap-poi` / `amap-webservice` / `amap-district`
- `model-client` / `llm` / `probeToolCalling` / `token-budget`
- evidence / trust / decision / candidate lifecycle / report
- V2.10 reflection / counterfactual / approval / execution-plan / execution / learning 服务与 schema

### B 必须整合

- **统一 Agent 入口：** `/ai-agent` 主链路统一 investigate；旧 chat / run 降级兼容，不作为主叙事。
- **统一状态流：** 复用 pollTask 或增加 SSE adapter，把 plan / tool / evidence / adjustment / decision / V2.10 状态推给前端。
- **Prompt / 规则版本化模块：** 把分散 SYSTEM 抽为服务端版本化规则模块，按任务类型注入；不是先建 Skill 文件。
- **前端三区域：** 地图核心工作区 + 对话策略控制 + 时间线证据决策。
- **V2.10 前端面板：** 复盘 / 反事实 / 审批 / 执行 / 学习接入现有 API。
- **地图与策略 / 证据联动：** 候选 ↔ 证据 ↔ 假设 ↔ 调整 ↔ 复盘定位。

### C 必须新增（最小范围，说明现有代码为何无法完成）

| 新增项 | 为什么现有代码无法直接完成 | 最小范围 |
|---|---|---|
| V2.10 闭环前端面板 | API / 服务存在，但 features 未消费；评委无法看到闭环 | 在 /ai-agent 增加复盘 / 反事实 / 审批 / 执行 / 学习面板，复用现有 DTO |
| 真实执行验收案例编排 | 引擎存在但真实工具路径 NOT TESTED；需要真实人工批准与可复现验收 | 一个深圳案例的真实批准 → 执行 → 结果 → 经验验收脚本 / 记录，不新增引擎 |
| 统一任务状态流 adapter | 当前 pollTask 能工作，但多轮 / 流式自主感弱；旧 SSE 与主链路分裂 | 薄 adapter 把 executor / strategy / V2.10 事件统一为前端时间线，不重写编排 |
| 服务端规则注册表 | System Prompt 分散硬编码，无统一版本 / 按任务类型加载 | 版本化规则模块 + 注入点 + 审计字段，不建装饰性 Skill 文件 |

### D 暂缓或删除

- 参赛版接入高德 MCP（保留未来 B 条件）
- 创建三个实体 Skill 文件 / 安装高德 LBS Skill / 地图 CLI GUI 容器
- 新 Orchestrator / 重写 V2.10 / 新增学习算法
- V2.11 / V2.12 / 十几个 Phase 拆分
- 多角色审批权限系统（当前单一 admin 已够参赛最小闭环）
- 自动产生 `validated_improved` / `validated` 经验
- 天气 / 打车 / 导航唤端 / 专属地图 / 公交 / 步行 / 骑行 / IP 定位 / 热力图链接等无关能力
- 把 coverage 紫色图层作为主视觉（替换为蓝 / 青绿辅助色）

## 11. 三阶段路线（封顶，不新增 V2.11/V2.12）

### 阶段一：AI Agent 核心能力整合

目标：让评委看到“一个自主策略智能体”，而不是两套入口。

- 统一 /ai-agent 主链路为 investigate + strategy-engine。
- 整合对话 / 需求确认 / 策略计划 / 动态调用 / 状态展示。
- 建立服务端版本化策略规则模块（strategy / spatial / evidence 概念映射，不建实体 Skill 文件）。
- 统一任务状态流，展示 plan / tool / evidence / adjustment / decision。
- 旧 chat / run 降级兼容，不作为参赛主入口。

验收：真实模型至少完成一次深圳案例需求理解 + 策略建议 / 调整 / challenge；前端可见策略动态调整；不模拟数据。

### 阶段二：空间智能与证据决策整合

目标：让地图成为核心工作区，让空间结论可追溯。

- 评估并最小接入必要高德能力（优先复用现有 Web 服务；MCP 仍暂不接入）。
- 统一空间工具与地图联动：候选 / 证据 / 假设 / 调整 / 复核范围。
- 完善证据链展示：来源 / 参数 / 算法版本 / 数据质量 / 置信度 / 不确定性。
- 策略调整在地图与时间线中可见（S2b / S4b / M{n}）。
- 修正视觉：浅色科技蓝，地图核心，禁紫色主色，替换 coverage 紫色辅助色。

验收：深圳案例地图 ↔ 证据 ↔ 策略联动可演示；数据不足 / 截断 / 空间代理口径明确。

### 阶段三：参赛版产品整合与演示

目标：把 V2.10 闭环变成可演示、可验收、可部署的参赛产品。

- V2.10 闭环前端接入：复盘 / 反事实 / 审批 / 执行 / 学习。
- 完成 1 个完整深圳案例：真实批准 → 真实执行 → 真实结果 → candidate 经验。
- 界面打磨与演示材料：三区域布局、案例脚本、评委 Q&A、部署说明。
- 部署演示环境；不自动做生产迁移 / 不提交 push 除非用户另行明确批准。

验收：端到端真实执行记录；闭环面板可见；演示材料不夸大 validated；保留测试与验证报告。

## 12. 明确不做什么

- 不改业务代码、不迁移数据库、不装依赖、不建 Skill 文件、不提交 / push Git、不覆盖未提交文件（本次审查已遵守）。
- 不重新实现 V2.10，不新增学习算法，不新增 V2.11/V2.12。
- 不把 MCP / Skill / DeepSeek / 高德包装成创新点。
- 不让 Skill 当权限系统，不绕过服务端执行。
- 不模拟真实模型 / 真实工具执行结果。
- 不宣称 `validated_improved` / `validated` 经验已产生。
- 不宣称 /ai-agent 已使用 JSAPI PlaceSearch / Driving 插件。
- 不宣称已接入高德 MCP。
- 不做与“首席策略家”无关的天气 / 打车 / 旅游 / 专属地图等功能。

## 13. 开始参赛版改造的条件与附录证据索引

### 13.1 是否具备开始条件

**具备。** 但必须满足：

1. 用户批准三阶段整合路线，且接受“不重写、只整合”。
2. 保护当前未提交 Phase A/B 变更与 4 个 V2.9 文档；后续开发不得覆盖。
3. 先明确真实模型 / 真实执行验收口径与人工审批边界。
4. 先做阶段一入口与状态整合，再做阶段二空间证据，最后阶段三闭环演示。
5. 任何提交 / push / 生产迁移 / 部署必须另行获得用户明确指令。

### 13.2 关键源码证据索引

| 结论 | 路径 / 符号 |
|---|---|
| /ai-agent 服务端入口 | `src/app/ai-agent/page.tsx:11-66` |
| 主工作台布局 / 轮询 / 面板挂载 | `src/features/ai-agent/investment-workbench.tsx:540,680,817,992,1061,1063,1101,1127` |
| 策略面板只接 strategy API | `src/features/ai-agent/strategy-panels.tsx:87,117` |
| 地图上下文 GCJ02 / bbox / 800 点 | `src/app/api/map/context/route.ts:15-131` |
| JSAPI 加载 / 插件能力 | `src/lib/amap-loader.ts:118,157` |
| 地图图层 / 边界 / coverage 紫色 | `src/features/ai-agent/spatial-map-workbench.tsx:53-66,205,237,372,642` |
| 14 工具注册表 / runTool | `src/lib/ai-agent/tools.ts:199-643,647,655` |
| V2.6 动态 Tool Calling | `src/lib/ai-agent/model-runner.ts:118-152,192,399-671` |
| 任务路由 / 取消 / 重试 / 僵死恢复 | `src/lib/ai-agent/executor.ts:33-117,120-176,178-218,221-228` |
| V2.9 策略引擎 | `src/services/strategy-engine.ts` buildSeeds / evaluateHypothesis / runStrategyTask / 主循环 / S2b / S4b |
| AI 策略顾问 / 调整 / challenge | `src/services/strategy-advisor.ts:166-190,215-319,625-848,851-927` |
| 需求理解 AI / 规则 / 服务端校验 | `src/lib/ai-agent/requirement-ai.ts:120-232,259-278,283-370` |
| 模型调用 / Tool Calling 探测 | `src/services/model-client.ts:28-67,84-142`；`src/lib/ai-agent/llm.ts:67-122` |
| 旧 SSE / 确定性编排 / 旧 run | `src/app/api/agent/chat/route.ts:20-77`；`src/services/agent-orchestrator.ts:103-115,117`；`src/app/api/agent/run/route.ts:25-83` |
| 高德 Web 服务 / POI / 行政区 | `src/services/amap-webservice.ts:56,67,80,103,111`；`src/services/amap-poi.ts:81,141,186,199`；`src/services/amap-district.ts:118` |
| legacy 高德 Agent 工具 | `src/services/agent-tools.ts:42,65,84,120,140,167,314,358` |
| 空间分析缓存 / 指纹 / 五 kind | `src/services/spatial-engine-service.ts:123-181,258-330,364` |
| V2.10 schema 十模型 | `prisma/schema.prisma:889,955,988,1027,1068,1103,1142,1168,1183,1196` |
| 复盘 / 反事实引擎 | `src/lib/agent/reflection/reflection-engine.ts:303`；`src/lib/agent/counterfactual/counterfactual-engine.ts:173,269` |
| 执行计划 / 执行 / 结果学习 | `src/lib/agent/execution/strategy-execution-plan.ts:105-216`；`strategy-execution.ts:80-171,182-336,348-509` |
| Token 预算 | `src/lib/ai-agent/token-budget.ts:29` |
| 真实执行未验证 / 0 Token / candidate | `docs/v210-phase12-strategy-execution-learning-report.md` 第 6 / 10 节 |
| Closure / 回归基线 | `docs/v210-phase11-closure-report.md` |
| 浅色科技蓝主题 | `tailwind.config.ts:8-30` |

### 13.3 外部官方资料

- 高德 MCP Server 概述：https://lbs.amap.com/api/mcp-server/summary
- 高德 MCP Server 快速接入：https://lbs.amap.com/api/mcp-server/gettingstarted
- 高德基础能力 Skill：https://lbs.amap.com/api/skill/ready-to-use/summary
- 高德地图 CLI 概述：https://lbs.amap.com/api/cli/map-cli/summary

---

**最终审查结论：ChargeMind 已具备参赛版改造的后端基础，但当前最大风险不是“能力不够”，而是“能力分裂、闭环不可见、真实验收不足”。参赛版应按三阶段整合现有架构：先统一 Agent 入口与策略状态，再整合空间地图与证据决策，最后接入 V2.10 闭环并完成真实案例演示。MCP 暂不接入，三个自有 Skill 暂缓建实体文件，不重写 Orchestrator，不新增 V2.11/V2.12。**