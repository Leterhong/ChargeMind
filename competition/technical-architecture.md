# 技术架构

> 目标：让技术评委能快速判断 ChargeMind 是不是“真 Agent、真工具、真证据、真审批、真执行”，而不是一套套壳 UI。

## 1. 技术栈

| 层 | 技术 | 作用 |
|---|---|---|
| Web | Next.js 15 App Router、React 19、TypeScript | 页面、API Routes、服务端渲染 |
| UI | Tailwind CSS、自有组件 | 企业级 SaaS 工作台 |
| 数据 | PostgreSQL、Prisma | 任务、证据、策略、审批、执行、学习 |
| 空间 | 高德地图 JSAPI + 服务端空间分析 | 地图图层、候选定位、证据联动 |
| 模型 | OpenAI-compatible Chat Completions | 需求理解、策略建议、假设、调整、质疑、反思、反事实 |
| 安全 | 管理员会话、城市 Cookie、密钥加密、SSRF 防护 | 权限、城市隔离、密钥不泄露 |
| 测试 | tsx 脚本、真实 PostgreSQL、Chrome Headless/CDP | API、服务层、引擎、浏览器验收 |

## 2. 系统架构图

```mermaid
flowchart LR
  U["管理员浏览器"] --> N["Next.js 15 App Router"]
  N --> P["页面: /ai-agent 空间智能工作台"]
  N --> API["API Routes"]

  API --> AUTH["requireAdmin + 城市 Cookie"]
  API --> AG["AI Agent 主链路"]
  API --> SP["空间上下文服务"]
  API --> SL["策略闭环服务"]

  AG --> SE["strategy-engine 规则基线"]
  AG --> SA["strategy-advisor 模型建议"]
  SA --> LLM["OpenAI-compatible 模型"]
  SE --> TR["TOOL_DEFS / runTool"]
  TR --> DB[("PostgreSQL / Prisma")]

  SP --> DB
  SL --> DB
  P --> AMAP["高德地图 JSAPI"]
  API --> AMAP
```

**关键约束**

- 只有一个 Agent 主链路：`src/lib/ai-agent/executor.ts` 分发到 V2.9 `strategy-engine`；没有第二套 Orchestrator。
- 只有一个工具注册表：`src/lib/ai-agent/tools.ts` 的 `TOOL_DEFS`；没有第二套工具注册表。
- 只有一套策略闭环服务：Reflection / Counterfactual / Approval / Execution / Outcome / Learning 复用 V2.10 后端，不重写引擎。

## 3. AI Agent 执行流程图

```mermaid
flowchart TD
  A["自然语言投资目标"] --> B["需求理解 requirement-ai"]
  B --> C{"用户确认结构化需求?"}
  C -- "否，补充/修改" --> B
  C -- "是" --> D["创建调查与任务版本"]
  D --> E["strategy-engine: 规则基线计划"]
  E --> F["strategy-advisor: 模型计划建议"]
  F --> G["服务端校验: 城市/预算/工具/参数/依赖"]
  G --> H["StrategyTask 计划任务"]
  H --> I["runTool 真实只读工具"]
  I --> J["AgentToolCall 调用账本"]
  J --> K["AgentEvidence 证据与来源"]
  K --> L["假设验证 supported / rejected / inconclusive"]
  L --> M["动态调整 StrategyAdjustment"]
  M --> N["风险挑战 challengeReview"]
  N --> O["最终决策 AgentDecision"]
  O --> P["报告 / 时间线 / 地图证据"]
```

**与普通聊天机器人的差别**

- 模型输出不是最终答案，而是计划建议、假设建议、调整建议、质疑建议。
- 服务端对模型输出做 schema、工具、预算、城市、依赖校验；不合格的输出不会进入执行。
- 工具结果写入独立账本，证据带来源与算法版本；没有证据的内容不能伪装成事实。

## 4. 空间数据分析流程图

```mermaid
flowchart LR
  DB[("POI / 设施 / 行政区 / 数据集")] --> C["GET /api/map/context"]
  C --> Q["数据质量与重复设施"]
  C --> D["需求密度分析"]
  C --> F["设施与竞争分析"]
  C --> V["覆盖与盲区分析"]
  C --> O["机会格网与候选筛选"]
  Q --> CTX["SpatialContext DTO"]
  D --> CTX
  F --> CTX
  V --> CTX
  O --> CTX
  CTX --> MAP["地图图层与候选标记"]
  CTX --> RAIL["候选 rail"]
  CTX --> EVD["证据浏览器"]
  CTX --> DETAIL["右侧详情面板"]
  MAP --> SEL["选择候选/证据/地图对象"]
  RAIL --> SEL
  EVD --> SEL
  SEL --> DETAIL
```

**真实数据原则**

- 候选坐标来自空间分析结果，不从模型文本解析，不使用随机坐标。
- 城市级或无坐标证据：明确提示“不可定位”，不伪造地图点。
- 数据集版本、算法版本、数据质量与不确定性在 UI 中展示。
- 地图加载失败时，候选/证据列表与详情仍可读取；不把地图空白当成“没有数据”。

## 5. 策略审批与执行流程图

```mermaid
sequenceDiagram
  participant U as 管理员
  participant UI as 策略闭环 UI
  participant API as Approval / Execution API
  participant S as 服务层
  participant DB as PostgreSQL
  participant T as 只读工具注册表

  U->>UI: 查看反事实分析与替代计划
  U->>UI: 创建审批申请
  UI->>API: POST /approval
  API->>S: createStrategyApproval
  S->>DB: 保存 analysis 版本/指纹/计划快照/hash/执行限制
  U->>UI: 批准
  UI->>API: POST /approval/{id}/decision
  API->>S: decideStrategyApproval
  S->>DB: status=approved + 审批人/时间

  U->>UI: 创建执行
  UI->>API: POST /execution
  API->>S: createStrategyExecution
  S->>DB: 再次校验 task/city/scenario/status/指纹/hash
  S->>DB: 保存执行与计划快照

  U->>UI: 运行执行
  UI->>API: POST /execution/{id}/run
  API->>S: runStrategyExecution
  S->>DB: 条件更新 pending/queued -> running
  loop 每个计划步骤
    S->>T: runTool(tool, args)
    T-->>S: 结果/错误
    S->>DB: StrategyExecutionCall(ok / error / skipped / cancelled)
  end
  S->>DB: Outcome + Effectiveness + Learning(candidate)
  S-->>UI: 执行详情
```

**不可绕过的服务端校验**

- 审批必须是 `approved`。
- `taskId / cityAdcode / scenarioId / analysisId` 必须匹配。
- analysis 版本、analysis fingerprint、baseline fingerprint、alternative plan hash 必须匹配。
- 计划快照 hash 必须与执行记录一致。
- 工具必须存在于真实 `TOOL_DEFS`，参数必须通过 Zod。
- 工具预算、最大调用次数、最大执行时长受审批限制。
- 执行是独立账本，不回写原调查的 `AgentToolCall / AgentEvidence / StrategyTask`，不自动改写原决策。

## 6. 数据与证据关联图

```mermaid
erDiagram
  AgentTask ||--o{ AgentToolCall : "调用"
  AgentTask ||--o{ AgentEvidence : "产生"
  AgentTask ||--o{ InvestigationHypothesis : "提出"
  AgentTask ||--o{ StrategyAdjustment : "调整"
  AgentTask ||--o{ AgentDecision : "决策"

  AgentEvidence ||--o{ EvidenceHypothesisRelation : "支持/反对/未使用"
  InvestigationHypothesis ||--o{ EvidenceHypothesisRelation : "被验证"
  AgentDecision ||--o{ DecisionHypothesis : "使用"
  InvestigationHypothesis ||--o{ DecisionHypothesis : "被引用"

  AgentTask ||--o{ StrategyReflection : "复盘"
  AgentTask ||--o{ CounterfactualScenario : "反事实"
  CounterfactualScenario ||--o{ CounterfactualAnalysis : "分析"
  AgentTask ||--o{ StrategyApproval : "审批"
  CounterfactualAnalysis ||--o{ StrategyApproval : "被批准"
  StrategyApproval ||--o{ StrategyExecution : "执行"
  StrategyExecution ||--o{ StrategyExecutionCall : "调用账本"
  StrategyExecution ||--o| StrategyOutcome : "结果"
  StrategyExecution ||--o| StrategyEffectiveness : "有效性"
  StrategyExecution ||--o{ StrategyLearningRecord : "候选学习"
```

## 7. 关键目录

```text
src/
  app/
    ai-agent/page.tsx                  # 主工作台
    api/agent/...                      # 需求、任务、策略、反思、反事实、审批、执行、学习
    api/map/context/route.ts           # 空间上下文
    api/model-config/route.ts          # 模型配置（密钥脱敏）
  features/ai-agent/
    investment-workbench.tsx           # 三栏工作台 + 策略闭环 tab
    spatial-map-workbench.tsx          # 地图与图层
    spatial-candidate-rail.tsx         # 候选 rail
    spatial-detail-panel.tsx           # 右侧详情
    spatial-evidence-explorer.tsx      # 证据浏览器
    investigation-timeline.tsx         # 调查时间线
    strategy-panels.tsx                # 策略与决策
    strategy-loop-panel.tsx            # 六模块策略闭环
  lib/
    ai-agent/tools.ts                  # 唯一工具注册表
    ai-agent/executor.ts               # Agent 主链路
    agent/reflection/                  # 反思引擎
    agent/counterfactual/              # 反事实引擎
    agent/execution/                   # 审批、执行计划、执行、学习
  services/
    strategy-engine.ts                 # 规则基线 + 动态调整
    strategy-advisor.ts                # 模型建议
    strategy-read.ts                   # 读取与 trace
prisma/
  schema.prisma
  migrations/
scripts/
  verify-v210-phase3-loop.ts           # Stage 3 API/异常验收
  verify-v210-phase12-api.ts           # Phase 1.2 API 回归（有真实审批保护）
  verify-v210-phase12.ts               # Phase 1.2 服务层
```

## 8. 安全与数据完整性

| 风险 | 机制 | 当前状态 |
|---|---|---|
| 未登录访问 | 所有业务 API `requireAdmin`；页面 `requireAdminPage` | PASS |
| 跨城市读取 | 城市 Cookie + `task.cityAdcode` 校验；不匹配 403 | PASS |
| 跨任务串联 | 审批/执行/学习服务同时校验 taskId + cityAdcode + scenarioId | PASS |
| 密钥泄露 | 服务端 AES 加密；DTO 只返回 `apiKeyHint`，不返回 `apiKeyEnc`/明文 | PASS |
| SSRF | `assertSafeUrl` 限制 https + 内网/保留地址；调用期 DNS 校验 | PASS（代码审计） |
| 绕过审批 | 执行前校验 `approved`、计划 hash、快照 hash、指纹 | PASS |
| 工具越权 | 唯一 `TOOL_DEFS` + Zod；执行计划只从真实历史参数取参 | PASS |
| 测试误删真实数据 | 测试脚本使用独立标签/ID；Phase 1.2 API 脚本有“已有审批则中止”保护 | PASS（含一次历史事故，已披露） |
| 数据伪造 | 候选坐标来自空间分析；证据无坐标时明确不可定位 | PASS |
| 历史覆盖 | 决策追加、证据独立；测试不清理真实审批/执行/Outcome/Learning | PASS |

## 9. 当前部署形态

- 本地 PostgreSQL：`127.0.0.1:55432/chargemind`。
- 本地生产构建：`http://127.0.0.1:3000`。
- 未 commit、未 push、未部署线上。
- 因此本材料只声明“本地生产构建验收”，不声明“线上验收”。
