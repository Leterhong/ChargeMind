# ChargeMind 参赛版阶段一交付报告：自主策略 Agent 整合

- 项目：ChargeMind —— 首席策略家（Chief Strategist）
- 阶段：参赛版阶段一「自主策略 Agent 整合」
- 日期：2026-12-15
- 分支：`main`
- HEAD：`5991cf316bef86804d0b00cc35fe94b66e52d644`
- 结论：**PASS（阶段一验收通过，含已披露的模型输出质量问题）**

---

## 1. 实际修改文件

本阶段只改主链路整合、策略可见性与规则版本登记相关代码，未改数据库 Schema、未新增迁移、未新增依赖。

| 文件 | 类型 | 作用 |
| --- | --- | --- |
| `src/lib/ai-agent/rule-versions.ts` | 新增 | 策略 / 空间 / 证据 / 需求四套规则版本登记；任务类型到规则包的映射；从 `constraints.rules` 读取实际使用版本，缺失返回 `null`，不猜测 |
| `src/lib/ai-agent/types.ts` | 修改 | `AiRequirementUnderstanding` 增加 `ruleVersion` |
| `src/lib/ai-agent/requirement-ai.ts` | 修改 | 模型理解与规则兜底结果都写入 `REQUIREMENT_RULES_VERSION` |
| `src/app/api/agent/requirements/understand/route.ts` | 修改 | 需求理解审计日志记录实际规则版本 |
| `src/services/strategy-engine.ts` | 修改 | 计划首次创建时写入 `rules: rulesForTask("strategy_investigation")`；续跑时仅补写缺失版本，不覆盖首次记录 |
| `src/services/strategy-advisor.ts` | 修改 | 策略 Prompt 明确单任务 `requiredTools` 最多 3 个；假设 Prompt 明确禁止 Markdown 围栏，降低真实模型格式失败率 |
| `src/services/strategy-read.ts` | 修改 | 读取层新增证据列表、真实时间线事件（含 `id/kind/refType/refId`）、决策不确定性 / 时间 / ID、计划规则版本；时间线文案中文化；决策时间改用真实 `createdAt` |
| `src/features/ai-agent/investigation-timeline.tsx` | 新增 | 统一调查时间线组件，按真实事件类型筛选、展示真实标识与证据标签，运行中 3 秒轮询 |
| `src/features/ai-agent/strategy-panels.tsx` | 重写 | 从 JSON 调试面板改为可读策略卡片：计划、调整、假设、风险质疑、最终决策、AI 参与 |
| `src/features/ai-agent/investment-workbench.tsx` | 修改 | 挂载调查时间线；版本徽章改为 V2.9；历史任务与历史报告标注为兼容入口；策略任务模型 / Token 文案改为真实语义 |
| `src/components/layout/topbar.tsx` | 修改 | `/ai-agent` 顶栏显示「V2.9 · 首席策略家」，其他页面保持原版本标识 |
| `docs/chargemind-competition-phase1-agent-integration-report.md` | 新增 | 本报告 |

Git 差异统计（不含本报告、不含两个新文件）：

```text
9 files changed, 654 insertions(+), 268 deletions(-)
```

---

## 2. 主链路整合前后架构图

### 2.1 整合前

```text
/ai-agent 工作台
  ├─ 需求理解（requirement-ai）
  ├─ POST /api/agent/investigate
  │    └─ executor
  │         ├─ 有 investigationId ──→ strategy-engine（V2.9，已存在）
  │         └─ 有 modelConfigId 且无 investigationId
  │              └─ V2.6 model-runner（旧工具循环，兼容路径）
  ├─ StrategyPanels：大量 JSON <pre>，计划 / 调整 / 模型输出混在一起
  └─ 缺少统一时间线：过程只在任务列表和执行日志中碎片化存在

旧入口 /api/agent/chat、/api/agent/run 仍在，但与 /ai-agent 的展示语义不统一。
```

### 2.2 整合后

```text
/ai-agent（唯一参赛主入口）
  │
  ├─ POST /api/agent/requirements/understand
  │    └─ requirement-ai（真实模型或规则兜底）→ 结构化需求 + ruleVersion
  │
  ├─ 用户确认需求
  │
  ├─ POST /api/agent/investigate
  │    └─ executor.startAgentTask
  │         └─ investigationId 存在 → strategy-engine（V2.9，单一主链路）
  │              ├─ 规则基线计划（strategy-engine）
  │              ├─ 模型计划建议（strategy-advisor，仅建议）
  │              ├─ 服务端校验 / 合并计划（StrategyTask）
  │              ├─ TOOL_DEFS / runTool → AgentToolCall
  │              ├─ 证据归属 → AgentEvidence
  │              ├─ 假设状态 → InvestigationHypothesis
  │              ├─ 动态调整 → StrategyAdjustment（approved / executed / rejected）
  │              ├─ 风险复核 → AgentDecision.challengeReview
  │              └─ 最终决策 → AgentDecision（含 uncertainty）
  │
  ├─ GET /api/agent/tasks/[id]/strategy
  │    └─ strategy-read：plan + tasks + evidence + hypotheses + adjustments
  │         + decision + trace（真实 ID / 时间 / refType）
  │
  ├─ 调查时间线（InvestigationTimeline）
  └─ 策略决策轨迹（StrategyPanels：计划、调整、假设、风险、决策、AI 参与）

兼容保留：/api/agent/chat、/api/agent/run、V2.6 未关联调查任务
不再作为参赛主流程，不并入主链路，不产生第二套工具注册表。
```

---

## 3. 关键调用链

以深圳真实任务 `cmxo47bx40006ezusr83ezetb` 为例：

```text
浏览器 /ai-agent
 → POST /api/agent/requirements/understand
    → understandRequirementWithModel（用户已配置 DeepSeek）
    → 返回结构化需求 + ruleVersion

 → POST /api/agent/investigate（confirmed=true）
    → startAgentTask → createTaskVersion（创建 investigation / task version）
    → runAgentTask
       → investigationId 存在，进入 runStrategyTask
          → strategy-engine：创建 StrategyPlan，写入 rules 版本
          → strategy-advisor.proposeStrategy（真实模型，建议）
          → 服务端 schema / 工具 / 预算 / 城市校验
          → 合并为 StrategyTask（含 AI 建议任务 M1）
          → runTool（TOOL_DEFS 单一注册表）
          → AgentToolCall 记录工具状态与耗时
          → AgentEvidence 记录证据与来源
          → evaluateHypotheses（supported / rejected / inconclusive）
          → strategy-advisor.proposeAdjustment（真实模型，建议）
          → 服务端校验后写入 StrategyAdjustment
          → 执行已批准调整（插入任务 / 跳过 / 调优先级）
          → challengeDecision（真实模型反方复核）
          → buildDecision（决策类型 + 不确定性）
       → AgentTask 完成

 → GET /api/agent/tasks/[id]/strategy
    → strategy-read 组装 DTO
    → 调查时间线 68 条真实事件
    → 策略卡片：13 个任务、14 条证据、9 个假设、4 条调整、5 条质疑、1 个决策
```

关键代码位置：

- 主入口分发：`src/lib/ai-agent/executor.ts`
- 策略计划与执行：`src/services/strategy-engine.ts`
- 模型建议与校验：`src/services/strategy-advisor.ts`
- 工具注册与执行：`src/lib/ai-agent/tools.ts`（`TOOL_DEFS` / `runTool`）
- 证据与决策：`src/lib/ai-agent/evidence-attribution.ts`、`src/lib/ai-agent/decision.ts`
- 读取与时间线：`src/services/strategy-read.ts`
- 前端：`src/features/ai-agent/investigation-timeline.tsx`、`strategy-panels.tsx`

---

## 4. 时间线数据来源

时间线只读取 `GET /api/agent/tasks/[id]/strategy` 返回的 `trace`，不接受前端构造事件。

| 时间线类型 | 数据库来源 | 关联标识 | 说明 |
| --- | --- | --- | --- |
| 需求理解完成 | `AgentTask.rawInput / createdAt` | `refType=task`，`refId=taskId` | 仅有原始需求时生成；没有就不显示 |
| 调查计划生成 | `StrategyPlan` | `refType=plan`，`refId=planId` | 含规则版本、轮次、预算 |
| 假设建立 | `InvestigationHypothesis` | `refType=hypothesis`，`refId=hypothesisId` | 初始状态 pending；未验证不伪造结论 |
| 假设状态变化 | `InvestigationHypothesis.status / conclusion / verifiedAt` | `hypothesis-verdict:{id}` | 只有实际验证后才生成 |
| 任务开始 / 完成 | `StrategyTask` | `refType=task`，`refId=taskId` | 含 proposedBy（规则 / AI） |
| 工具调用开始 / 完成 | `AgentToolCall` | `refType=tool`，`refId=toolCallId` | 状态、耗时、错误均来自真实记录 |
| 证据获取 | `AgentEvidence` | `refType=evidence`，`refId=evidenceId` | 含来源类型、来源 ID、归属状态 |
| 策略调整 | `StrategyAdjustment` | `refType=adjustment`，`refId=adjustmentId` | 标题区分 AI 建议 / 规则 / 人工；rejected 明确写“服务端拒绝，未执行” |
| 风险质疑 | `AgentDecision.challengeReview` | `refType=decision`，`refId=decisionId` | 无独立质疑表，使用决策记录时间，不伪造独立时间 |
| 最终决策 | `AgentDecision` | `refType=decision`，`refId=decisionId` | 使用真实 `createdAt`，原实现使用 `new Date()` 已修正 |

---

## 5. 策略规则版本管理方式

新增 `src/lib/ai-agent/rule-versions.ts`，只做轻量登记，不引入 Skill 文件或加载框架。

| 规则 | 版本 | 实际生效位置 |
| --- | --- | --- |
| 策略规则 | `chargemind-strategy-rules@1.0.0` | `strategy-engine` 计划/调整约束、`strategy-advisor` 策略/调整/质疑 Prompt |
| 空间调查规则 | `chargemind-spatial-rules@1.0.0` | `tools`、`spatial-engine-service`、地图上下文约束 |
| 证据使用规则 | `chargemind-evidence-rules@1.0.0` | 证据归属、假设判定、决策证据引用 |
| 需求理解规则 | `chargemind-requirement-rules@1.0.0` | `requirement-ai` 模型理解与规则兜底 |

任务类型映射：

- `strategy_investigation`：`/ai-agent` 主链路（V2.9）。
- `legacy_model_tools`：V2.6 兼容任务（有模型、无调查）。
- `deterministic_legacy`：历史确定性任务。

记录方式：

- 需求理解：`AiRequirementUnderstanding.ruleVersion`，并写入审计日志。
- 策略计划：`StrategyPlan.constraints.rules = { profile, strategy, spatial, evidence, requirement, recordedAt }`。
- 续跑任务：仅在缺失时补写，不覆盖首次记录。
- 历史任务：读取层返回 `ruleVersions: null`，前端显示“历史任务（无规则版本记录）”，不推断。

---

## 6. 实际完成的功能

1. **统一主入口**：`/ai-agent` 确认后的任务全部带 `investigationId`，由 `executor` 进入 `strategy-engine`。旧 `/api/agent/chat`、`/api/agent/run` 保留但不在参赛主流程。没有新增 Orchestrator，没有第二套工具注册表。
2. **自主调查过程可见**：需求理解、计划、假设、工具选择、服务端校验、工具执行、证据、假设判断、策略调整、继续/停止、最终决策，全部来自真实记录。
3. **统一时间线**：新增 `InvestigationTimeline`，支持 9 类事件、6 个筛选、真实引用 ID、证据标签；无数据阶段不显示。
4. **策略调整可读化**：`StrategyPanels` 从 JSON 改为卡片，逐条回答“为什么调整、哪项证据触发、原方向、新方向、是否通过校验、实际执行结果”；区分 AI 建议、规则触发、服务端批准/拒绝、实际执行。
5. **规则版本统一**：四套版本、三类任务映射、计划/需求实际记录；历史任务不伪造版本。
6. **界面统一**：浅色背景、科技蓝主色、青绿辅助、白/浅灰卡片；`/ai-agent` 顶栏与工作台均标识 V2.9 首席策略家；无紫色主视觉、无原始 JSON 堆砌。
7. **模型建议与执行分离**：AI 计划/假设/调整建议与 `StrategyAdjustment`、`AgentToolCall` 分开显示；“通过校验”不等于“已执行”。

---

## 7. 测试结果及测试类型

| 测试 | 类型 | 结果 |
| --- | --- | --- |
| `npm run typecheck`（`tsc --noEmit`） | 静态类型 | PASS |
| `npm run build`（`next build`） | 生产构建 | PASS（Next.js 15.5.29，`/ai-agent` 首屏 158 kB） |
| `npx tsx scripts/verify-v29-strategy.ts` | 服务层 + 真实空间工具（不调用模型） | 37/37 PASS |
| `npx tsx scripts/verify-v210-phase12.ts` | V2.10 Phase B 服务层回归 | 53/53 PASS |
| `npx tsx scripts/verify-v210-phase12-api.ts` | V2.10 Phase B API 回归 | 23/23 PASS |
| `npx tsx scripts/verify-v210-phase1-engine.ts` | V2.10 Phase A 引擎回归 | 24/24 PASS |
| `npx tsx scripts/verify-v29-phase2-engine.ts` | V2.9 Phase 2 引擎回归 | 9/9 PASS |
| 浏览器人工验收（`/ai-agent`，969×870） | UI / 真实数据 | PASS：V2.9 顶栏、68 条时间线、规则版本 chips、4 条调整卡片、9 个假设、5 条质疑、最终决策均正常渲染，无原始 JSON 面板 |

合计自动化检查：**146/146 PASS**。

说明：测试使用本地 PostgreSQL `127.0.0.1:55432/chargemind`；未执行生产迁移、未部署、未提交/推送 Git。

---

## 8. 真实模型调用情况及 Token 使用量

模型：用户已配置的 **DeepSeek（DeepSeek Chat，`deepseek-chat`）**，配置 ID `cmxmpva0h0007ez08wjo8vo65`。未使用内置 Key、未切换默认供应商。

### 8.1 最终验收任务 `cmxo47bx40006ezusr83ezetb`

| 调用 | 状态 | 是否通过校验 | 输入 / 输出 Token | 耗时 |
| --- | --- | --- | --- | --- |
| 策略计划建议 | ok | 是 | 1674 / 2174 | 10,842 ms |
| 假设建议 | invalid | 否（模型输出不是合法 JSON） | 1067 / 1400 | 7,835 ms |
| 策略调整建议 1 | ok | 是 | 2318 / 687 | 2,955 ms |
| 策略调整建议 2 | invalid | 否（相同证据重复调整，服务端拒绝） | 2890 / 615 | 2,819 ms |
| 决策前反向复核 | ok | 是 | 2464 / 715 | 3,969 ms |
| **合计** |  |  | **10413 / 5591（16,004）** |  |

### 8.2 前一次真实任务 `cmxo2vjsy000hezoshvxgx0st`（Prompt 修正前）

| 调用 | 状态 | 是否通过校验 | 输入 / 输出 Token |
| --- | --- | --- | --- |
| 策略计划建议 | invalid | 否（单任务 `requiredTools` 超过 3 个） | 1639 / 2089 |
| 假设建议 | invalid | 否（模型输出不是合法 JSON） | 951 / 1400 |
| 策略调整建议 1 | ok | 是 | 2051 / 245 |
| 策略调整建议 2 | ok | 是 | 2437 / 303 |
| 决策前反向复核 | ok | 是 | 2338 / 818 |
| **合计** |  |  | **9416 / 4855（14,271）** |

**两次真实模型调用合计：19829 输入 + 10446 输出 = 30,275 Token。**

需求理解另有 1 次真实模型调用，当前 API 未单独返回 Token，未计入上表，不虚报。

---

## 9. 深圳 440300 真实案例运行情况

### 9.1 案例输入

> 在深圳评估住宅、办公、商场三类场景的充电站投资机会，总预算 100 万元，目标 3 个候选，分析半径 1000 米，格网 500 米，优先南山区和福田区。缺少车流和运营成本数据，请如实说明不确定性。

真实需求理解结果：`source=model`，`ruleVersion=chargemind-requirement-rules@1.0.0`，城市 440300，预算 100 万元，目标 3 个，半径 1000 m，格网 500 m，区县南山区 / 福田区。

### 9.2 最终验收任务结果

- 任务：`cmxo47bx40006ezusr83ezetb`，状态 `succeeded`，`mode=strategy`
- 调查：`cmxo47bu20004ezus886ayrhb`
- 计划：`cmxo47ca2000dezusqyq7xzks`，`strategy_investigation`，规则版本四件套齐全
- 计划任务：13 个，其中 **M1 由 AI 建议生成**（`proposedBy=model`）
- 工具调用：15 次，包含 `compare_candidate_areas` 的真实失败记录「没有候选区域可比较」
- 证据：14 条，均有来源类型 / 来源 ID / 归属状态
- 假设：9 个（H1 / H3 / H6 成立；H2 / H4 / H5 否定；H7 / H8 / H9 证据不足）
- 策略调整：4 条
  - AI 建议 → 服务端校验通过 → 实际执行，插入 M1
  - 规则触发（H2 否定）→ 实际执行，插入 S2b
  - AI 建议 → 服务端拒绝（重复调整），明确显示未执行
  - 规则触发（竞争阈值）→ 实际执行，插入 S4b
- 风险质疑：5 条，高风险 3 条，均为决策前真实复核
- 最终决策：`further_investigation`，置信度 `medium`，5 项不确定性（车流/订单、枪数功率价格、车位产权电容消防、建设运营成本、缺少经营数据）
- 搜索候选：3 个（南山区机会区 #1/#2/#3），#1 机会分 51.6（B 级）

### 9.3 结论性质

真实模型参与计划、调整与质疑；服务端拒绝了不合法的假设建议与重复调整建议，未把被拒绝的建议显示为已执行。案例可以完整展示“理解需求 → 制定计划 → 工具取证 → 假设判断 → 动态调整 → 风险质疑 → 决策”的闭环。

---

## 10. 尚未解决的问题

1. **模型假设建议仍不稳定**：两次真实调用均返回非合法 JSON，被服务端拒绝；当前 9 个假设由规则基线生成，未伪造模型假设。建议后续统一 JSON mode / 输出修复重试，但本阶段未改模型调用协议。
2. **模型计划建议需要强约束**：第一次真实调用因单任务工具数超限被拒；补充 Prompt 约束后第二次通过。说明模型对结构化约束仍敏感，后续应继续用 schema 约束与回归样例固化。
3. **重复调整会被拒绝**：第二次真实调用出现“相同证据触发相同调整”的拒绝记录。这是预期保护，但会消耗一次模型调用；后续可在 Prompt 中提前告知已执行调整。
4. **质疑时间不是独立时间**：当前无独立质疑表，时间线使用决策记录时间，已在报告中如实说明。
5. **需求理解 Token 未记录**：需求理解调用的 Token 未单独返回，报告只统计策略引擎记录到的 30,275 Token。
6. **时间线为轮询**：按本阶段约束继续使用任务轮询（运行中 3 秒），未改 SSE。

---

## 11. 未完成项目及原因

以下均为任务书明确排除，不计为阶段一失败：

| 项目 | 原因 |
| --- | --- |
| 高德 MCP / LBS Skill 接入 | 本阶段明确不接入 |
| 三个自有 Skill 文件 | 本阶段明确不创建 |
| 新 Orchestrator / 重写 strategy-engine | 本阶段只整合，不重写 |
| V2.10 复盘 / 反事实前端闭环 | 本阶段明确不做 |
| 地图空间联动重做 | 属于阶段二 |
| SSE 实时推送 | 本阶段允许继续轮询 |
| 生产数据库迁移 / 部署 / Git 提交 | 任务书明确禁止 |

---

## 12. Git 工作区变化

### 12.1 本阶段新增 / 修改

```text
 M src/app/api/agent/requirements/understand/route.ts
 M src/components/layout/topbar.tsx
 M src/features/ai-agent/investment-workbench.tsx
 M src/features/ai-agent/strategy-panels.tsx
 M src/lib/ai-agent/requirement-ai.ts
 M src/lib/ai-agent/types.ts
 M src/services/strategy-advisor.ts
 M src/services/strategy-engine.ts
 M src/services/strategy-read.ts
?? src/features/ai-agent/investigation-timeline.tsx
?? src/lib/ai-agent/rule-versions.ts
?? docs/chargemind-competition-phase1-agent-integration-report.md
```

### 12.2 原有未提交内容保持不变

开发前已存在的 V2.10 Phase A/B 代码、迁移、测试报告与四个 V2.9 文档均未被覆盖、删除或回滚：

```text
 M docs/v29-phase1-audit.md
 M docs/v29-phase1-progress.md
 M docs/v29-phase2-1-progress.md
 M docs/v29-phase2-audit.md
 M prisma/schema.prisma
 M src/lib/agent/counterfactual/counterfactual-engine.ts
 M src/lib/agent/counterfactual/counterfactual-scenario.ts
 M src/lib/agent/reflection/reflection-engine.ts
?? docs/v210-phase11-closure-report.md
?? docs/v210-phase12-strategy-execution-learning-report.md
?? prisma/migrations/20261214182500_v210_phase11_closure_attempt/
?? prisma/migrations/20261214193000_v210_phase12_execution_learning/
?? prisma/migrations/20261214203000_v210_phase12_task_status_snapshot/
?? scripts/verify-v210-phase11-closure.ts
?? scripts/verify-v210-phase12-api.ts
?? scripts/verify-v210-phase12.ts
?? src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/analysis/[analysisId]/
?? src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/
?? src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/
?? src/app/api/agent/tasks/[id]/learning/
?? src/lib/agent/execution/
?? src/lib/ai-agent/token-budget.ts
```

另有开发前已存在的 `docs/chargemind-competition-agent-architecture-review.md` 未改动。

未提交、未推送、未执行生产迁移、未部署。

---

## 13. 验收结论

| 验收项 | 结果 | 依据 |
| --- | --- | --- |
| 主入口 | PASS | `/ai-agent` 真实任务 `mode=strategy`，统一进入 strategy-engine |
| 需求理解 | PASS | 真实模型理解 + 确认，记录需求规则版本 |
| 调查计划 | PASS | 真实计划 13 个任务，含 AI 建议任务 M1 |
| 工具调用 | PASS | 15 次真实调用，成功与失败状态均展示 |
| 证据展示 | PASS | 14 条证据，来源 / 来源 ID / 归属状态完整 |
| 假设判断 | PASS | 成立 / 否定 / 证据不足均有真实记录 |
| 策略调整 | PASS | AI 建议、规则触发、服务端批准/拒绝、实际执行四类可分 |
| 风险质疑 | PASS | 5 条真实质疑，高风险 3 条 |
| 最终决策 | PASS | `further_investigation` + 5 项不确定性 |
| 历史兼容 | PASS | 历史任务可加载；旧 API 保留；未改 Schema / 迁移 |
| 回归测试 | PASS | 146/146；typecheck、build 通过 |
| 深圳 440300 真实案例 | PASS | 两次真实模型运行，最终任务完整闭环 |

**最终结论：PASS。**

阶段一已把现有 requirement-ai、executor、strategy-engine、strategy-advisor、工具注册、证据、决策与策略读取整合为一条可展示、可追溯、可区分“建议 / 校验 / 执行”的自主调查主链路。模型假设 JSON 不稳定、重复调整消耗调用等问题已如实列入“尚未解决”，不影响阶段一验收结论。
