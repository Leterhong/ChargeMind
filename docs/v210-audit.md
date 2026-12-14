# ChargeMind V2.10 改造前专项审计：首席策略家决策复盘引擎

- 审计日期：2026-12-14
- 审计基准：Git `3c368a1 fix(v2.9): verify real model strategy execution`
- 工作区状态：`docs/v29-phase1-audit.md`、`docs/v29-phase1-progress.md`、`docs/v29-phase2-1-progress.md`、`docs/v29-phase2-audit.md` 存在未提交的文档改动（未计入本审计的代码基线）
- 审计边界：只读审计 + 方案设计。未修改业务代码、未修改 `prisma/schema.prisma`、未执行迁移、未删除历史数据、未重新部署、未改动测试预期。
- 审计原则：以当前 `G:\ChargeMind` 真实代码为准；找不到实现证据的一律标记“未发现实现”。

---

## 0. 执行摘要

当前系统已经具备一条“需求理解 → 策略计划 → 假设 → 策略任务 → 真实工具 → 证据 → 动态调整 → 风险研判 → 服务端决策 → 报告”的可执行链路，且已通过 V2.9 Phase 2.1 真实 DeepSeek 调用验证。

**但 V2.10 要做的“策略评估与决策复盘”目前基本不存在。** 现有能力集中在“执行与审计调查过程”，缺少“评价策略是否有效、识别调查偏差、解释决策为什么变化、沉淀可复用经验”的独立模型与界面。当前数据模型可以支持多轮复盘的事实原料，但没有把复盘结果结构化保存的实体。

审计结论：**有条件通过**。可以在现有架构上扩展 V2.10，但必须先解决若干数据完整性与幂等性问题（见 §10、§11），并且应把复盘能力做成“确定性指标 + AI 分析 + 服务端校验”的三层结构，而不是让模型直接写结论。

---

## 1. 现有架构审计

### 1.1 调查任务生命周期

#### 关键表

| 表 | 作用 | 关键字段 |
| --- | --- | --- |
| `Investigation` | 一次投资调查的根 | `id`、`cityAdcode`、`cityName`、`status`、`rootRequirement`、`currentRevision` |
| `AgentTask` | 每一轮实际执行任务 | `investigationId`、`parentTaskId`、`revision`、`requirementVersion`、`datasetVersion`、`dataFingerprint`、`status`、`mode`、`reportId` |
| `AgentRequirementRevision` | 需求版本记录 | `investigationId`、`taskId`、`revision`、`previousRequirement`、`currentRequirement`、`changedFields`、`changeSummary` |
| `AgentDecision` | 每轮最终决策 | `taskId` 唯一、`decisionType`、`evidenceIds`、`riskAssessment`、`strategyPlanId` |
| `Report` | 每轮报告 | `taskId`、`version`、`supersedesId`、`supersededBy` |

证据位置：`prisma/schema.prisma` 模型 `Investigation`、`AgentTask`、`AgentRequirementRevision`、`AgentDecision`、`Report`；服务实现 `src/services/investigation.ts`（`createInvestigation`、`createTaskVersion`、`getInvestigationDetail`、`listInvestigations`、`listRevisions`）。

#### 问题逐条回答

1. **一次 Investigation 如何关联多轮 AgentTask？**
   `AgentTask.investigationId` 关联 `Investigation.id`；同一调查的每一版任务都写同一个 `investigationId`，并携带递增 `revision` 与 `parentTaskId`。证据：`createTaskVersion()` 在事务内创建 `agentTask`，并设置 `parentTaskId = previousTask?.id ?? null`。

2. **每轮任务如何关联需求版本、数据版本和策略版本？**
   - 需求版本：`AgentTask.requirementVersion`、`AgentTask.requirement`（快照）、`AgentRequirementRevision`（差异）。
   - 数据版本：`AgentTask.datasetVersion`、`AgentTask.dataFingerprint`。
   - 策略版本：`StrategyPlan.taskId` 一对一任务，策略计划自身有 `round/maxRounds` 与 `source/driver`，但**没有独立“策略版本号”**；多轮策略通过 `Investigation.tasks` 顺序 + `StrategyPlan.round` 表达。证据：`src/services/strategy-engine.ts` 创建/更新 `StrategyPlan`；`src/services/strategy-read.ts` 返回 `StrategyPlanDto.round`。

3. **如何确定一份报告对应哪一轮调查？**
   `Report.taskId` 关联 `AgentTask.id`，且 `Report.version` + `(taskId, version)` 唯一；`AgentTask.reportId` 指向当前报告。证据：`prisma/schema.prisma` `Report` 的 `@@unique([taskId, version])`；`src/services/report.ts` 与 `src/lib/ai-agent/report.ts` 生成报告并回写 `AgentTask.reportId`。

4. **决策变化是否有完整历史？**
   **部分有，但不够完整。** 每个 `AgentTask` 只有一条 `AgentDecision`（`taskId @unique`），且 `AgentDecision` 没有 `updatedAt/version`。跨轮决策变化可以通过“各 `AgentTask.revision` 对应的 `AgentDecision`”按时间/版本串起来，但**同一任务内部决策被 upsert 覆盖时没有历史快照**。当前没有 `DecisionRevision` 或类似追加表。证据：`prisma/schema.prisma` `AgentDecision`；`src/services/strategy-engine.ts` 中 `prisma.agentDecision.upsert(...)` 与 `update(...)`。

5. **历史任务能否被准确复盘？**
   能复盘到“任务级别”的事实：任务、计划、策略任务、假设、调整、模型调用、工具调用、证据、候选、决策、报告都可按 `taskId` 读取。`getStrategyDetail()` 与 `getStrategyTrace()` 已聚合这些对象。证据：`src/services/strategy-read.ts` `getStrategyDetail()`、`getStrategyTrace()`；`src/app/api/agent/tasks/[id]/strategy/trace/route.ts`。

6. **任务失败、取消、重试是否会影响复盘数据？**
   - 失败：策略任务/工具/证据/候选按真实状态落库，不会伪成功。
   - 取消：`cancelAgentTask()` 删除候选、决策、报告，保留证据与工具调用，并清理候选生命周期，避免把取消任务当成功。
   - 重试：`retryAgentTask()` 对确定性策略计划保留候选、只清决策，并复用计划与证据检查点；模型原生路径（`driver=model_tools`）仍会删除候选并重建。
   - **风险**：重试会删除旧的 `AgentDecision`；如果 V2.10 复盘要回答“上一版决策为什么变化”，必须在删除前把决策追加存档。证据：`src/lib/ai-agent/executor.ts` `cancelAgentTask()`、`retryAgentTask()`。

7. **是否存在历史数据无法关联的问题？**
   存在三类兼容性断点：
   - 历史 `AgentTask` 的 `investigationId` 可能为空（`Investigation` 是 V2.7 才引入），无法按调查聚合。
   - `Report` 有 `candidateId/cityKey/taskId` 三套归属，历史候选报告可能只有 `candidateId`，无法与 `AgentTask` 对应。
   - `AgentEvidence` 没有 `investigationId`、`planId`、`strategyTaskId` 外键，只能通过 `taskId` 间接关联；跨轮聚合需要额外 join。
   证据：`prisma/schema.prisma` 注释“历史任务可为空 / legacy/unlinked”；`AgentEvidence` 字段列表。

---

### 1.2 策略引擎

#### 关键文件与函数

- `src/services/strategy-engine.ts`
  - `parseBudget()`：解析/夹紧工具与模型预算（默认 `maxToolCalls=24`，clamp 6–30）。
  - `buildStrategySeeds()` / `buildSeeds()`：生成基础策略任务与 H1–H7 假设。
  - `runStrategyTask()`：策略任务总调度，含工具执行、假设验证、动态调整、决策、报告。
  - `evaluateHypothesis()`：确定性评估 H1–H7。
  - `decideFromEvidence()`：确定性决策规则。
  - `assessCandidateRisks()`：候选风险研判。
  - `recordAdjustment()` / `addDynamicTask()`：写策略调整 / 插入动态任务。
  - `persistCandidateDrafts()`、`syncTaskPlan()`、`hydrate...()`：候选物化、计划同步、检查点水合。
- `src/services/strategy-advisor.ts`
  - `adviseStrategy()`、`adviseHypotheses()`、`adviseAdjustment()`、`challengeDecision()`：真实模型建议。
  - `markCall()`：模型调用落库。
- `src/services/strategy-evidence.ts`
  - `validateEvidenceIds()`：证据归属校验（任务 + 城市）。
- `src/services/strategy-read.ts`
  - `getStrategyDetail()`、`getStrategyTrace()`、`getStrategyHypotheses()`、`getStrategyAdjustments()`、`getStrategyModelCalls()`、`getStrategyRisk()`、`getStrategyDecision()`。

#### 问题逐条回答

1. **策略计划是否有明确目标、约束和停止条件？**
   **有。** `StrategyPlan` 存 `goal`、`scope`、`constraints`、`focus`、`stopConditions`、`expectedOutputs`；`StrategyTask` 每项有 `objective`、`successCriteria`、`stopConditions`、`dependencies`。证据：`prisma/schema.prisma` `StrategyPlan`、`StrategyTask`；`strategy-read.ts` 输出这些字段。

2. **每个假设是否能关联实际调查任务？**
   **间接关联。** `StrategyTask.hypothesisCode` 指向假设编号，`InvestigationHypothesis` 通过 `planId` 关联计划、通过 `taskId` 关联任务，但**没有 `strategyTaskId` 外键**。关联靠 `hypothesisCode` 字符串匹配，可能出现同一 code 下多个任务的解释歧义。证据：`StrategyTask.hypothesisCode`、`InvestigationHypothesis` 字段。

3. **每项策略任务是否能关联真实工具调用？**
   **不能直接关联到 StrategyTask。** `AgentToolCall` 只有 `taskId`（可选 `sessionId/round/tool`），没有 `strategyTaskId`；`StrategyTask.evidenceIds` 记录产物，但工具调用本身未回写 `strategyTaskId`。要复盘“某任务用了哪些工具、参数与耗时”，只能靠时间/轮次近似。证据：`prisma/schema.prisma` `AgentToolCall`；`strategy-engine.ts` 工具执行处只创建 `AgentToolCall` 并记录 `taskId`。

4. **工具调用产生的证据能否追溯到对应策略？**
   **只能追溯到任务，不能精确到策略任务/计划。** `AgentEvidence.taskId` + `toolCallId` 可定位工具调用；`StrategyTask.evidenceIds` 与 `InvestigationHypothesis.supportingEvidenceIds/opposingEvidenceIds` 可定位用途，但证据表本身没有 `planId`、`strategyTaskId`、`hypothesisCode`。证据：`AgentEvidence` 字段；`strategy-engine.ts` 在完成任务时写 `StrategyTask.evidenceIds`、`InvestigationHypothesis.supporting/opposingEvidenceIds`。

5. **动态调整是否记录调整前后的策略状态？**
   **有。** `StrategyAdjustment.beforePlan`、`afterPlan` 记录计划快照，另有 `reason`、`trigger`、`validationResult`、`executionResult`、`triggerEvidenceIds`。证据：`prisma/schema.prisma` `StrategyAdjustment`；`strategy-engine.ts` `recordAdjustment()`/`addDynamicTask()`。

6. **是否能判断某次调整是否真正改善了调查结果？**
   **未发现实现。** 只有“调整是否被批准/执行/失败”的状态，没有“调整前后有效证据、目标覆盖、成本、决策质量”的量化对比。当前 `executionResult` 只是任务状态与证据 ID 列表，不构成效果评价。证据：`StrategyAdjustment.status/executionResult`；未找到 `StrategyEvaluation` 或等价计算。

7. **是否能识别重复调查和无效调查？**
   **部分规则有，系统化能力未实现。** 已实现：动态任务插入前会过滤重复任务（`strategy-advisor.ts` 提示与 `strategy-engine.ts` 的重复过滤逻辑）；重复设施由 `detectDuplicateFacilities()` 标记。但“两次调查是否重复、某次工具调用是否无信息增量、某项策略任务是否无效”没有统一判定。证据：`src/services/data-quality.ts detectDuplicateFacilities()`；`strategy-advisor.ts` 中重复任务过滤。

8. **是否能判断调查范围是否偏离最初需求？**
   **有约束守卫，但不是偏差评估。** 工具跨城市访问被 `assertCity()` 拒绝；区县类别越界被拒绝/忽略；候选筛选尊重 `districts`。但“调查重点是否偏离初始目标”没有专门的偏差检测。证据：`src/lib/ai-agent/tools.ts assertCity()`；`src/lib/ai-agent/requirement-ai.ts buildRequirement()`。

9. **是否存在模型建议被记录，但实际没有执行的情况？**
   **存在且会被记录，不会伪装成功。** `StrategyAdjustment.status` 可为 `rejected/failed`；`StrategyModelCall.accepted=false` 表示未被采纳；`InvestigationHypothesis` 最终可被标记 `inconclusive`。证据：`strategy-read.ts` `AdjustmentDto`、`StrategyModelCallDto`；`strategy-engine.ts` 对模型假设 `source=model/status=pending` 最终标记 `inconclusive`。

---

### 1.3 证据体系

#### 关键字段

`AgentEvidence`：`id`、`taskId`、`toolCallId?`、`kind`、`label`、`source`、`sourceId?`、`cityAdcode`、`algorithmVersion?`、`params?`、`summary?`、`createdAt`。

证据来源生成：`src/lib/ai-agent/tools.ts` 的 `TOOL_DEFS`，各工具返回 `evidence` 与 `citations`；执行写库在 `src/services/strategy-engine.ts` 工具循环 `prisma.agentEvidence.create(...)`。

#### 问题逐条回答

1. **证据是否具有稳定唯一标识？**
   **有。** `id` 由 cuid 生成；`source + sourceId + algorithmVersion` 提供逻辑溯源。证据：`AgentEvidence` 字段。

2. **是否记录证据来源、采集时间、所属城市和数据版本？**
   **大部分有，数据版本不完整。** 记录 `source/sourceId/cityAdcode/algorithmVersion/createdAt/params/summary`；但证据表没有 `datasetVersion` 或 `dataFingerprint` 字段。数据版本只能通过 `AgentTask.datasetVersion` 间接取得。证据：`AgentEvidence` 字段列表。

3. **是否可以关联假设、策略任务、工具调用和最终决策？**
   - 工具调用：`AgentEvidence.toolCallId` ✅。
   - 决策：`AgentDecision.evidenceIds` ✅（写库前经 `validateEvidenceIds()` 校验任务 + 城市）。
   - 假设：`InvestigationHypothesis.supportingEvidenceIds/opposingEvidenceIds` ✅。
   - 策略任务：`StrategyTask.evidenceIds` ✅。
   - **缺口**：证据表自身缺少反向外键，跨表一致性靠代码约定，DB 层面无强约束。证据：`AgentEvidence`、`AgentDecision`、`InvestigationHypothesis`、`StrategyTask`。

4. **是否可以判断证据支持、反驳或无法判断某个假设？**
   **可部分判断。** `InvestigationHypothesis` 有 `status`（pending/supported/rejected/inconclusive）、`supportingEvidenceIds`、`opposingEvidenceIds`、`conclusion`。但支持/反对证据的“权重”和“证据冲突”没有结构化结果。证据：`strategy-engine.ts evaluateHypothesis()`；`InvestigationHypothesis`。

5. **是否能够识别重复证据？**
   **未发现实现。** `detectDuplicateFacilities()` 识别的是 POI 重复，不是 `AgentEvidence` 去重。同一工具重跑可能产生多条语义重复证据；当前靠工具预算与步骤状态防止无谓重跑，但没有证据级去重。证据：`data-quality.ts`；`AgentEvidence` 无唯一约束。

6. **数据更新后，历史证据是否仍然可以还原？**
   **基本可以，但有风险。** 证据是事实快照（`summary/params/algorithmVersion`），不随 `Poi` 更新；但缺少显式 `datasetVersion/dataFingerprint`，如果只保留 `sourceId`（如 `SpatialAnalysisResult` id），而空间分析结果本身可被重算，历史还原依赖该结果不被覆盖。证据：`AgentEvidence` 字段；`tools.ts` 中证据 `sourceId` 指向 `SpatialAnalysisResult.id`。

7. **是否能够识别证据冲突？**
   **未发现实现。** 假设验证只是统计支持/反对证据 ID，没有冲突检测、矛盾归因或置信度融合规则。证据：`evaluateHypothesis()`；未找到冲突检测函数。

8. **是否存在证据数量增加但有效信息没有增加的情况？**
   **存在，且当前没有量化。** 例如 `compare_candidate_areas`、`get_candidate_details`、`get_candidate_risks` 都可能产生低增量证据；系统只统计证据数量，不计算信息增益。复盘引擎必须把“工具成功 ≠ 策略有效”作为设计原则。证据：`tools.ts` 各 `compare_*/get_*` 工具；当前无证据价值评分。

---

### 1.4 AI 模型调用与审计

#### 关键表/文件

`StrategyModelCall`：`purpose`、`round`、`modelConfigId`、`inputSummary`、`rawOutput`、`parsedOutput`、`validationResult`、`status`、`accepted`、`errorMessage`、`inputTokens/outputTokens/latencyMs/timeoutMs`。

关键文件：`src/lib/ai-agent/llm.ts`（`chatWithTools`、`probeChat`）、`src/lib/ai-agent/capabilities.ts`（`probeModelCapabilities`）、`src/lib/ai-agent/model-errors.ts`（`modelHttpError`、`normalizeModelError`）、`src/services/strategy-advisor.ts`（各 advise 函数与 `markCall()`）、`src/lib/ai-agent/model-runner.ts`（`runModelDrivenTask`）。

#### 问题逐条回答

1. **是否保存原始模型输出？**
   **是。** `StrategyModelCall.rawOutput` 保存原始文本（`strategy-read.ts` 读取时截断到 8000 字符）。证据：`StrategyModelCall`；`strategy-read.ts toModelCallDto()`。

2. **是否保存解析和 Zod 校验结果？**
   **是。** `parsedOutput` 保存解析后的 JSON；`validationResult` 保存 `{ok, errors[], warnings[]}`。需求理解使用 `AI_REQUIREMENT_SCHEMA.safeParse()`；策略/假设/调整/复核各有 Zod 校验。证据：`strategy-advisor.ts` 各 `*Schema.safeParse`；`requirement-ai.ts`。

3. **是否保存模型建议、服务端审核结果和最终执行状态？**
   **是，分层保存。** `StrategyModelCall.accepted` 表示建议是否采纳；`StrategyAdjustment.status` 表示建议是否批准/拒绝/执行/失败；`StrategyTask.status` 表示任务执行结果；`InvestigationHypothesis.status` 表示假设验证结果。证据：上述模型与 `strategy-read.ts` DTO。

4. **是否能区分模型建议、规则建议和人工建议？**
   **是。** `StrategyAdjustment.source` 为 `model|rule|human`，`StrategyTask.proposedBy` 为 `rule|model`，`InvestigationHypothesis.source` 为 `requirement|rule|model`。人工建议目前数据模型中已预留，但未发现前端写入入口。证据：`prisma/schema.prisma` 字段；`strategy-panels.tsx` 展示 `source`。

5. **是否能够追溯某次决策变化由哪次模型调用触发？**
   **部分可追溯，但有断链。** `StrategyAdjustment.modelCallId` 关联模型调用；`AgentDecision.challengeReview` 记录反向复核内容，但 `AgentDecision` 没有 `modelCallId`，决策变化与模型调用之间没有直接外键。跨轮决策变化只能通过 `StrategyAdjustment` + 任务顺序推断。证据：`StrategyAdjustment.modelCallId`；`AgentDecision` 无 `modelCallId`。

6. **模型失败后是否能够安全回退？**
   **是。** `normalizeModelError()` 分类 401/403/404/408/429/500/超时/网络/坏响应；`runAgentTask()` 无可用模型时降级到 `fallback` 或 `runStrategyTask()` 的确定性路径；模型输出非法时服务端拒绝且不阻塞确定性决策。证据：`model-errors.ts`；`executor.ts runAgentTask()`；`strategy-engine.ts` 对模型建议失败只 warn、继续规则。

7. **模型复盘是否可能引用其他任务的证据？**
   **会被拦截。** `validateEvidenceIds(taskId, cityAdcode, ids)` 要求证据同时属于该 `taskId` 和 `cityAdcode`，不存在的 ID 进 `rejected`。证据：`strategy-evidence.ts`。

8. **模型是否可能对不存在的证据作出判断？**
   **在策略链路上会被拦截；但需要确认所有入口都调用校验。** `challengeDecision()` 与 `evaluateHypothesis()` 使用校验；`runModelDrivenTask` 的 `runHypothesisChecks()` 也调用校验。**风险**：某些自由文本 `modelNarrative` 只作展示，未逐句证据校验，可能包含不存在的引用但不会被程序拒绝。证据：`strategy-engine.ts` 中 `modelNarrative` 生成；`AgentDecision.challengeReview` 仅展示，未强制逐条证据断言。

---

## 2. V2.10 核心能力缺口分析

### 能力 A：策略有效性评估

现状：只有“任务是否完成、工具是否成功、证据数量、候选数量、决策类型”，没有“策略有效性”指标。

| 建议指标 | 现状 | 判定主体 |
| --- | --- | --- |
| 策略任务执行成功率 | 可由 `StrategyTask.status` 计算 | 服务端 |
| 有效证据获取 | 无“信息增益”定义，仅有证据数量 | 服务端定规则 + AI 解释 |
| 调查目标覆盖 | 有 `focus` 与任务 `objective`，但无覆盖率计算 | 服务端定规则 |
| 无效工具调用 | 有失败/成功，但“成功却无用”无法识别 | AI 分析（服务端给事实） |
| 重复调查 | 无统一识别 | 服务端 + AI |
| 调查成本 | 有 `toolCallCount`、模型调用次数/token/耗时 | 服务端 |
| 调查完成度 | 有 `progressOf()` | 服务端 |
| 调整前后效果 | 无前后指标对比 | 服务端计算 + AI 解释 |

**缺口结论**：`StrategyEvaluation` 不一定要成为独立表，但需要一个可复算、不可被模型篡改的“客观指标快照”，并允许 AI 只写“分析文本”，不写指标。

### 能力 B：假设验证闭环

现状：`InvestigationHypothesis.status` 已有 `supported/rejected/inconclusive`，但缺少 `contradicted`（反驳）与 `invalidated`（假设本身逻辑/数据基础不成立）两态。当前 `rejected` 同时承担“被证据否定”，`inconclusive` 承担“证据不足”，语义不够细分。

- H1–H7 由 `buildSeeds()` 生成，H8+ 可由模型追加（`adviseHypotheses()`）。
- 假设没有版本表，但每个任务都有一份新的 `InvestigationHypothesis` 集合，可视为“按任务版本”的假设快照。
- 假设与证据关系只有 `supportingEvidenceIds/opposingEvidenceIds`，没有“证据为什么支持/反驳”的解释（`conclusion` 为文本，可解释但不结构化）。
- 相互矛盾的假设未识别；相关性与因果性未区分，模型可能把相关性说成因果，服务端没有因果校验规则。

### 能力 C：策略偏差识别

现状：`strategy-engine.ts` 的规则能识别**少数**偏差：`H2` 被否定→加密度复核；候选竞争密集→加竞争复核；工具失败→可信度降级；数据不足→拒绝推荐。`data-quality.ts` 能识别需求 POI 空间代表性不足与重复设施。

其余偏差类型未实现：错误假设（逻辑无效）、无效调查、重复调查、证据冲突、调查范围偏离、预算使用不合理、过早停止、结论超出证据支持。

判定方式建议：

| 偏差 | 服务端规则 | AI 分析 |
| --- | --- | --- |
| 数据代表性不足 | ✅ 可确定 | 解释影响 |
| 数据不足 | ✅ 可确定 | 解释为什么 |
| 工具失败 | ✅ 可确定 | 解释影响 |
| 预算耗尽 | ✅ 可确定 | 解释原因 |
| 结论超证据 | ✅ 部分可确定（decisionType 与投资可信度封顶） | 解释风险 |
| 无效/重复调查 | ❌ 需要规则阈值 | 综合判断 |
| 证据冲突 | ❌ 无冲突检测 | 重点分析 |
| 范围偏离 | ❌ 无规则 | 重点分析 |
| 过早停止 | ❌ 无规则 | 重点分析 |

### 能力 D：决策变化解释

现状：`AgentDecision` 每任务一条，缺少“决策变化”追加表；`Report` 有版本链 `supersedesId/supersededBy`，`CandidateChange` 有候选变化原因。但**没有把“为什么决策从 A 变到 B”和真实证据直接绑定**。

必须新增（或通过追加表）决策快照，字段至少含：旧决策类型、新决策类型、变化原因、触发证据、被推翻假设、新增证据、未解决风险、模型调用 ID、服务端规则 ID。

### 能力 E：策略经验沉淀

现状：**完全未实现。** 没有结构化经验库、没有策略/城市/数据条件标签、没有跨城市相似场景检索，也没有“经验只作参考、禁止替代当前城市真实数据”的护栏。

建议：V2.10 先做“本调查内沉淀”，暂不做跨城市通用知识库；只有人工确认后才进入 `StrategyKnowledge`，且必须带来源调查、适用城市条件、证据 ID、有效期与失效规则。

---

## 3. 数据模型与架构设计

### 3.1 总体原则

- 优先复用 `StrategyPlan/StrategyTask/InvestigationHypothesis/StrategyAdjustment/AgentEvidence/AgentDecision/Report`。
- 复盘必须**只读历史事实**，复盘结果单独存储，不修改原调查链路的任何行。
- 复盘版本化，新版本追加、旧版本保留，不覆盖。
- 关键事实指标由服务端计算；AI 只能写文本分析，不能写数值指标、决策类型或证据归属。

### 3.2 建议新增实体（最小集）

候选实体审计结果：

| 候选实体 | 是否新增 | 结论 |
| --- | --- | --- |
| `StrategyEvaluation` | 不建议独立建表 | 客观指标作为 `StrategyReflection.metrics` JSON + 服务端可复算函数；独立表会与复盘重复 |
| `HypothesisEvaluation` | 不新增 | 复用 `InvestigationHypothesis`，每轮任务已形成快照；如需“反驳/无效”细分，扩充 `status` 枚举即可 |
| `InvestigationFinding` | 不新增 | 复用 `ReflectionFinding` 的 `kind=assumption|bias|scope|conflict|gap` |
| `StrategyReflection` | ✅ 新增 | 复盘主记录：版本、触发、状态、指标快照、AI 分析、证据校验结果 |
| `DecisionRevision` | ✅ 新增 | 决策变化追加记录，解决 `AgentDecision` 单条覆盖且无历史的问题 |
| `StrategyKnowledge` | ⚠️ 后续阶段 | 经验库有跨城市误用风险，不建议 V2.10 首期引入 |

### 3.3 新增表设计（草案）

#### `StrategyReflection`

| 字段 | 类型/建议 | 说明 |
| --- | --- | --- |
| `id` | String cuid | 主键 |
| `investigationId` | String? | 调查级复盘 |
| `taskId` | String? | 任务级复盘 |
| `cityAdcode` | String | 城市归属 |
| `kind` | String | `task_complete` / `investigation_complete` / `manual` |
| `version` | Int | 复盘版本 |
| `supersedesId` | String? | 上一版本复盘 |
| `status` | String | `draft` / `ai_pending` / `ai_failed` / `confirmed` / `superseded` |
| `metrics` | Json | 服务端计算的客观指标（见 §4.2） |
| `assumptionSummary` | Json | 假设验证结果快照 |
| `biasFindings` | Json 或关系 | 结构化偏差；建议用 `ReflectionFinding` 关系 |
| `aiAnalysis` | Json? | AI 文本分析（未确认前不可写正式经验） |
| `aiModelCallId` | String? | 复盘模型调用 |
| `validation` | Json | 证据归属/数据版本/权限校验结果 |
| `evidenceSnapshot` | Json? | 复盘时使用的证据 ID 与数据版本 |
| `confirmedById` | String? | 人工确认 |
| `createdAt/updatedAt` | DateTime | 时间 |

约束建议：
- `@@unique([investigationId, kind, version])`（`investigationId` 为空时不可同时为空，需服务端约束）；
- `@@unique([taskId, kind, version])`；
- 写操作走事务；`version` 只由服务端生成，不允许前端指定；
- 历史兼容：不修改任何现有表字段，旧调查通过 `investigationId` 为空/任务级数据逐步接入。

#### `DecisionRevision`

| 字段 | 说明 |
| --- | --- |
| `id` | 主键 |
| `taskId` | 当前任务 |
| `investigationId` | 调查归属 |
| `revision` | 调查轮次（冗余，便于查询） |
| `previousDecisionId` | 上一决策快照 |
| `decisionType` | 本次决策类型 |
| `recommendedCandidateId` | 候选 |
| `rationale` | 决策理由 |
| `evidenceIds` | 真实证据 ID |
| `changedHypothesisCodes` | 状态发生变化的假设 |
| `newEvidenceIds` | 相比上一版本新增证据 |
| `triggerAdjustmentIds` | 触发调整 |
| `triggerModelCallIds` | 触发模型调用 |
| `ruleIds` | 触发的确定性规则 |
| `changeSummary` | 服务端可读的变化摘要 |
| `createdAt` | 时间 |

约束：`@@unique([taskId, revision])`，追加只写，不 update/delete（除事务回滚）。

#### `ReflectionFinding`

| 字段 | 说明 |
| --- | --- |
| `id` | 主键 |
| `reflectionId` | 所属复盘 |
| `kind` | `assumption` / `bias` / `scope_deviation` / `evidence_conflict` / `ineffective_task` / `data_gap` |
| `code` | 稳定编码（如 `BIAS_DATA_REPRESENTATIVITY`） |
| `severity` | high/medium/low |
| `statement` | 问题描述 |
| `evidenceIds` | 证据依据 |
| `impact` | 影响范围 |
| `suggestion` | 改进建议（AI 建议，需展示来源） |
| `source` | `rule` / `model` / `human` |
| `status` | `proposed` / `confirmed` / `dismissed` |
| `modelCallId` | 关联 AI 分析 |
| `createdAt` | 时间 |

约束：`@@index([reflectionId, kind, severity])`；`evidenceIds` 写入前由服务端校验归属。

### 3.4 ER 图（现有 + 新增）

```mermaid
erDiagram
  Investigation ||--o{ AgentTask : "investigationId"
  Investigation ||--o{ AgentRequirementRevision : "investigationId"
  AgentTask ||--o{ AgentRequirementRevision : "taskId"
  AgentTask ||--o| AgentDecision : "taskId"
  AgentTask ||--o{ Report : "taskId"
  AgentTask ||--o{ AgentToolCall : "taskId"
  AgentTask ||--o{ AgentEvidence : "taskId"
  AgentTask ||--o{ AgentCandidate : "taskId"
  AgentTask ||--o| StrategyPlan : "taskId"

  StrategyPlan ||--o{ StrategyTask : "planId"
  StrategyPlan ||--o{ InvestigationHypothesis : "planId"
  StrategyPlan ||--o{ StrategyAdjustment : "planId"
  StrategyPlan ||--o{ StrategyModelCall : "planId"
  StrategyTask }o--|| AgentTask : "taskId"

  StrategyReflection }o--|| Investigation : "investigationId"
  StrategyReflection }o--|| AgentTask : "taskId"
  StrategyReflection ||--o{ ReflectionFinding : "reflectionId"
  StrategyReflection ||--o{ DecisionRevision : "reflectionId"
  DecisionRevision }o--|| AgentTask : "taskId"
  DecisionRevision }o--|| AgentDecision : "previousDecisionId"
  ReflectionFinding }o--|| StrategyModelCall : "modelCallId"
```

---

## 4. 复盘引擎执行架构

### 4.1 完整流程

```mermaid
flowchart TD
  A[调查完成 / 用户触发 / 多轮完成] --> B[服务端读取真实任务记录]
  B --> C[服务端计算客观指标]
  C --> D[服务端校验证据归属与数据版本]
  D --> E{是否需要 AI 分析}
  E -- 否 --> H[生成确定性复盘草稿]
  E -- 是 --> F[调用 AI 做策略/假设/偏差/决策分析]
  F --> G[服务端校验 AI 输出与证据引用]
  G --> H
  H --> I[保存 StrategyReflection + DecisionRevision]
  I --> J[用户查看与确认]
  J --> K{确认后是否沉淀经验}
  K -- 是 --> L[写入 StrategyKnowledge 候选]
  K -- 否 --> M[仅保留复盘记录]
```

### 4.2 服务端与 AI 的职责边界

| 职责 | 服务端 | AI |
| --- | --- | --- |
| 读取任务/证据/模型调用 | ✅ | ❌ |
| 计算成功率/成本/覆盖/完成度/无效调用 | ✅ | ❌ |
| 校验证据归属 | ✅（`validateEvidenceIds`） | ❌ |
| 校验数据版本/权限/预算 | ✅ | ❌ |
| 保存复盘与决策版本 | ✅ | ❌ |
| 分析策略合理性 | ❌ | ✅ |
| 识别偏差 | 规则候选 | ✅ 综合判断 |
| 解释调整原因 | ❌ | ✅ |
| 分析假设与证据关系 | 证据 ID | ✅ 文本 |
| 解释决策变化 | 事实对比 | ✅ 叙事 |
| 提出改进建议 | ❌ | ✅ |
| 直接写库/SQL/Shell/编造证据/改历史/绕过权限 | ❌ | ❌ |

### 4.3 复盘触发机制

建议混合触发，控制模型成本：

1. **任务完成后自动生成“确定性复盘草稿”**：只计算指标，不调用模型。适合每次任务完成，成本为 0。
2. **用户主动点击“生成 AI 复盘”**：才调用模型，消耗受 `StrategyReflection` 预算约束。这是 AI 分析的主要入口。
3. **多轮调查整体复盘**：当一个 `Investigation` 下所有非取消任务均完成时，服务端生成整体指标快照；AI 分析仍由用户主动触发，避免后台自动烧 Token。

不建议“每次工具调用后触发完整复盘”：成本高、信息增量低，且工具调用建议已有 `StrategyAdjustment.tool_invocation` 审计。

### 4.4 幂等与失败恢复

- **重复复盘**：`(taskId, kind, version)` / `(investigationId, kind, version)` 唯一；服务端同一输入返回已有版本。
- **并发复盘**：`StrategyReflection.version` 在事务内通过行锁生成（复用 `createTaskVersion` 的行锁思路）；唯一约束兜底。
- **模型失败**：复盘草稿状态保留 `draft`，`ai_failed` 记录错误；重试只补 AI 分析，不重算/覆盖指标。
- **服务端异常**：指标计算与草稿写入同一事务；AI 分析失败不影响确定性草稿。
- **证据更新**：调查重跑产生新 `AgentTask/evidence` 时，生成新的复盘版本，`supersedesId` 指向旧版本，不覆盖。
- **用户修改需求**：新 `AgentTask.revision` 触发新复盘版本；历史版本可追溯。

---

## 5. 前端产品设计审计

现有 `StrategyPanels`（`src/features/ai-agent/strategy-panels.tsx`）已经覆盖：策略面板、AI 协作、调查过程、假设验证、风险研判、最终决策。缺少：策略表现评分、偏差识别、决策变化时间线、复盘总结。

建议在现有组件上新增一个 **“复盘”** Tab（`StrategyPanels` 的 `TABS` 增加 `reflection`），而不是重开 AI 聊天窗口：

| 区域 | 展示内容 | 数据来源 |
| --- | --- | --- |
| 策略表现 | 每项策略：目标、状态、有效发现、预算、效果、问题 | 服务端指标 + `StrategyReflection.metrics` |
| 假设验证 | 假设内容、状态、支持/反驳证据、未解决问题 | `InvestigationHypothesis` + `ReflectionFinding` |
| 调查偏差 | 偏差类型、具体问题、影响、证据、建议 | `ReflectionFinding` |
| 决策变化 | 时间线：历史决策、当前决策、新增证据、假设变化、风险变化、原因 | `DecisionRevision` + `CandidateChange` |
| 复盘总结 | 可审计报告 + 证据引用 | `StrategyReflection` |

交互要点：
- 每个指标卡片可点击下钻到证据 ID 与工具调用；
- 决策变化时间线按 `DecisionRevision.createdAt` 排序，每个节点标注证据、假设、调整；
- AI 分析标记“未确认”，用户确认后才可进入经验候选；
- 保持 ChargeMind 现有浅色科技风、卡片式信息层次，不堆砌无证据的指标。

---

## 6. API 接口设计（草案）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/agent/tasks/{id}/reflection` | 获取任务复盘详情（含指标、发现、AI 分析） |
| POST | `/api/agent/tasks/{id}/reflection` | 生成/重算任务复盘（`run=deterministic` 或 `run=ai`） |
| POST | `/api/agent/tasks/{id}/reflection/confirm` | 人工确认复盘 |
| GET | `/api/agent/investigations/{id}/reflection` | 获取调查整体复盘 |
| POST | `/api/agent/investigations/{id}/reflection` | 生成调查整体复盘 |
| GET | `/api/agent/tasks/{id}/strategy/decision-revisions` | 决策变化时间线 |
| GET | `/api/agent/tasks/{id}/strategy/evaluation` | 服务端客观指标 |
| POST | `/api/agent/tasks/{id}/reflection/export` | 导出复盘报告 |
| POST | `/api/agent/knowledge/candidates` | 经验候选（后续阶段） |
| POST | `/api/agent/knowledge/confirm` | 经验确认（后续阶段） |

所有 POST 必须 `requireAdmin()`，并校验任务城市；AI 分析接口显式带 `modelConfigId` 与预算，密钥不入接口、不入日志。

---

## 7. 数据模型变更建议

### 立即需要（V2.10 首期）

1. `StrategyReflection`：复盘主记录与版本。
2. `DecisionRevision`：决策变化追加记录。
3. `ReflectionFinding`：结构化偏差/假设问题/冲突发现。

### 推荐但不强制（首期可延后）

4. `StrategyKnowledge`：经验库，建议第二阶段再引入。

### 不建议新增

- `StrategyEvaluation`：作为 `StrategyReflection.metrics` JSON + 服务端纯函数即可，避免重复存储。
- `HypothesisEvaluation`：复用 `InvestigationHypothesis`，增加 `status` 枚举与结构化 `conclusionDetail` 即可。
- `InvestigationFinding`：由 `ReflectionFinding.kind` 覆盖。

### 兼容性要求

- 不改现有表主键与现有唯一约束，避免破坏 V2.9 数据。
- 旧任务 `investigationId` 为空时，复盘只做任务级，不猜测回填。
- 新表全部追加，删除策略用 `supersedesId/status=superseded`，不物理删除历史复盘。

---

## 8. 测试矩阵

### 测试分层定义

- U：单元测试（不触库）
- S：服务层集成测试（真实 DB + 注入模型输出）
- A：API 测试（真实 DB，模型可用注入或真实）
- D：真实数据库测试
- R：真实模型测试
- E：浏览器 E2E
- P：线上生产验证

| # | 场景 | U | S | A | D | R | E | P |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 正常调查完成后生成确定性复盘 | | ✅ | ✅ | ✅ | | ✅ | |
| 2 | 调查存在无效工具调用 | | ✅ | | ✅ | | | |
| 3 | 假设被真实证据反驳 | | ✅ | | ✅ | ✅ | | |
| 4 | 假设证据不足 | | ✅ | | ✅ | | | |
| 5 | 两组证据冲突 | | ✅ | | ✅ | ✅ | | |
| 6 | 数据代表性不足 | | ✅ | | ✅ | | | |
| 7 | 调查范围偏离 | | ✅ | | ✅ | ✅ | | |
| 8 | 多轮调查决策变化 | | ✅ | ✅ | ✅ | | ✅ | |
| 9 | 同一任务重复复盘 | | ✅ | ✅ | ✅ | | | |
| 10 | 同一任务并发复盘 | | ✅ | ✅ | ✅ | | | |
| 11 | 模型不可用 | | ✅ | ✅ | ✅ | | | |
| 12 | 模型输出非法 JSON | | ✅ | | ✅ | | | |
| 13 | 模型引用不存在的证据 | | ✅ | | ✅ | ✅ | | |
| 14 | 模型引用其他城市证据 | | ✅ | | ✅ | ✅ | | |
| 15 | 复盘中断后恢复 | | ✅ | ✅ | ✅ | | | |
| 16 | 历史报告兼容 | | ✅ | | ✅ | | | |
| 17 | 用户修改需求后重新调查 | | ✅ | ✅ | ✅ | | | |

**必须遵守**：场景 3/5/7/8/13/14 的“AI 正确分析”结果只能标记为真实模型通过；Mock/注入输出只能验证服务端校验逻辑，不能计入真实模型验收。

---

## 9. 分阶段开发计划

### 阶段 0：数据与可复算指标（纯服务端，无新前端）

- 实现 `StrategyReflection`、`DecisionRevision`、`ReflectionFinding` 迁移。
- 实现服务端指标计算纯函数：成功率、有效证据、目标覆盖、无效调用、重复调查、成本、完成度。
- 实现复盘草稿生成、幂等、版本、并发保护。
- 验收：注入模型输出通过服务层测试；真实 DB 测试 9/10 通过。

### 阶段 1：AI 复盘分析（服务端校验 + 模型文本分析）

- 新增 AI 复盘 advisor：策略合理性、偏差、假设与证据关系、调整原因、决策变化叙事、改进建议。
- 服务端校验 AI 输出的证据引用与城市归属；不通过则标记 `ai_failed`。
- 验收：真实模型测试完成“反驳/冲突/范围偏离/决策变化”分析；非法 JSON/引用不存在证据被拒绝。

### 阶段 2：决策变化解释与前端复盘页

- 在 `StrategyPanels` 增加“复盘”Tab：策略表现、假设验证、调查偏差、决策变化时间线、复盘总结。
- 决策变化时间线从 `DecisionRevision` 渲染，并链接证据/假设/调整。
- 验收：浏览器 E2E 覆盖 17 个场景中的前端可见部分。

### 阶段 3：经验沉淀（可选，需用户确认边界）

- `StrategyKnowledge` 候选、确认、城市条件标签、来源调查与证据。
- 复用逻辑与“历史经验不得替代当前城市真实数据”护栏。
- 验收：经验确认/失效/跨城市隔离测试。

---

## 10. 开发前必须解决的阻塞问题

1. **决策历史没有追加表**：`AgentDecision` 单条覆盖且 `retryAgentTask` 会删除旧决策。若 V2.10 要解释决策变化，必须先实现 `DecisionRevision` 或等效追加存储。
2. **证据缺少任务外键之外的精细关联**：`AgentEvidence` 没有 `planId/strategyTaskId/hypothesisCode/datasetVersion`，复盘聚合只能 join，缺少数据库级保证。
3. **策略任务与工具调用无法直接关联**：`AgentToolCall` 缺 `strategyTaskId`，导致“策略有效性”无法精确到单项策略。
4. **模型分析的证据引用校验不是强约束**：`modelNarrative` 等自由文本可能包含不存在证据但不会被拒绝；复盘 AI 输出必须逐条校验证据 ID 与城市。
5. **重试/取消会删除决策或候选**：`cancelAgentTask` 删除决策/候选，`retryAgentTask` 删除旧决策；复盘历史需要在这些删除动作前归档。
6. **复盘成本与触发没有预算模型**：需在 `StrategyReflection` 明确 AI 分析次数、token、超时与降级策略，否则后台自动复盘可能失控。
7. **历史兼容路径**：旧任务 `investigationId` 为空、旧报告只有 `candidateId`，需要在复盘读取层显式处理 legacy/unlinked，不能猜测回填。

---

## 11. 最终审计结论

A. **当前架构是否适合直接扩展 V2.10？**
   适合做增量扩展，但不适合“直接在现有决策/证据表上原地改”。复盘必须走追加式新表，复用现有读取层。

B. **是否需要先修复 V2.9 遗留问题？**
   需要先解决 §10 中 1–5 项（决策历史、证据/策略任务/工具关联、自由文本证据校验、删除前归档），否则复盘会产生“看似可解释、实则无完整事实链”的结果。

C. **是否需要新增数据库实体？**
   是。最小新增：`StrategyReflection`、`DecisionRevision`、`ReflectionFinding`。`StrategyKnowledge` 延后；`StrategyEvaluation`、`HypothesisEvaluation`、`InvestigationFinding` 不建议单独建表。

D. **哪些能力必须由确定性服务端实现？**
   证据归属、城市校验、指标计算、预算、版本号、幂等、并发、归档、权限、复盘状态流转、决策快照写入。

E. **哪些能力适合交给 AI？**
   策略合理性、偏差解释、假设与证据关系、调整原因、决策变化叙事、改进建议；这些必须在服务端给足事实与证据 ID 的前提下进行。

F. **哪些功能不应该在 V2.10 开发？**
   跨城市经验自动套用、AI 直接写结论/数据库、全自动后台高频复盘、基于候选数量/证据数量/模型自评分的“策略质量评分”、以生成式对话代替复盘界面。

G. **推荐的最小可行开发顺序？**
   阶段 0（服务端指标 + 数据表 + 幂等）→ 阶段 1（AI 复盘分析 + 证据校验）→ 阶段 2（决策时间线 + 复盘 UI）→ 阶段 3（经验沉淀，需单独确认边界）。

H. **哪些问题可能影响“首席策略家”参赛竞争力？**
   “工具成功即策略有效”是最大风险；其次是证据数量代替信息增益、模型自评代替客观验证、决策变化缺乏证据链。V2.10 如果把复盘做成有证据下钻、有决策时间线、有偏差识别、能解释“为什么变”的可审计工作台，正好补上首席策略家相对普通 Agent 的差异化能力；反之如果只做 AI 总结段落，会削弱竞争力。

---

## 12. 最终判定

- **审计结论：有条件通过。**
- **阻塞问题**：§10 的 1–5 项必须在本阶段方案批准后、开发前先定稿并纳入迁移与归档设计。
- **建议下一步**：先确认是否采用“3 张新表 + 决策追加归档”的最小方案；确认后按阶段 0 → 1 → 2 实施，阶段 3 单独评审。
- **是否允许进入 V2.10 开发**：允许进入**阶段 0**（数据模型与确定性指标，无 AI 写结论、无前端），待阶段 0 验收通过后再进入 AI 分析与前端阶段。
