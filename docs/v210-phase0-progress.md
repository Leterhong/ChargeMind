# V2.10 Phase 0 进度：复盘数据底座与历史事实链补齐

> 状态：本地实现与真实数据库测试完成；**生产迁移未执行**，等待项目负责人确认。
> 基线提交：`3c368a1 fix(v2.9): verify real model strategy execution`
> 本阶段不包含 AI 复盘、AI 评分、前端改造、阶段 1 开发。

## 1. 改造前基线

### 1.1 Git 与工作区

- 改造前 HEAD：`3c368a1`。
- 用户已有未提交文档未覆盖、未暂存：
  - `docs/v29-phase1-audit.md`
  - `docs/v29-phase1-progress.md`
  - `docs/v29-phase2-1-progress.md`
  - `docs/v29-phase2-audit.md`
- 新增审计报告：`docs/v210-audit.md`（未提交）。

### 1.2 数据库与备份

- PostgreSQL 17，本地 `127.0.0.1:55432`，数据库 `chargemind`，schema `public`。
- 迁移前备份：`.local/backups/v210-phase0-before-20261214-135715.dump`
  - 大小：3,298,629 字节
  - SHA256：`A49AABCD36E41B274CC9E255C75730A72D6871A2C7C5AC171D2351BE3631AADC`
  - `pg_restore --list` 校验通过（exit 0）。
- 迁移前真实数据量：

| 表 | 迁移前 |
|---|---:|
| Investigation | 39 |
| AgentTask | 62 |
| AgentDecision | 62 |
| AgentEvidence | 664 |
| AgentToolCall | 662 |
| Report | 132 |
| AgentCandidate | 154 |
| StrategyPlan | 59 |

### 1.3 改造前缺口（审计结论复核）

- `AgentDecision` 每个任务只有一条，更新/重试/取消会覆盖或删除，没有历史快照。
- `AgentToolCall` 没有 `strategyTaskId`，无法直接回答“哪项策略执行了哪些工具”。
- `AgentEvidence` 只有 `taskId` / `toolCallId`，没有策略计划、策略任务、数据版本关联。
- 没有 `StrategyReflection`、`ReflectionFinding`。
- 现有确定性评估可复用，但没有统一、可复算、可版本化的复盘指标服务。

## 2. 数据库变更

### 2.1 Schema 新增/修改

#### `AgentToolCall`

- 新增 `strategyTaskId String?`。
- 关联 `StrategyTask`，`ON DELETE SET NULL`；新增索引。
- 历史记录保持 `NULL`，不做猜测回填。

#### `AgentEvidence`

- 新增可空字段：
  - `strategyPlanId`
  - `strategyTaskId`
  - `datasetVersion`
  - `dataFingerprint`
- 分别关联 `StrategyPlan` / `StrategyTask`，`ON DELETE SET NULL`；新增索引。
- 历史记录保持 `NULL`。

#### `DecisionRevision`（新增）

- 字段：`id`、`taskId`、`investigationId?`、`revision`、`previousDecisionId?`、`decisionType`、`recommendedCandidateId?`、`rationale`、`decisionSnapshot?`、`evidenceIds`、`hypothesisStates`、`changedHypothesisCodes`、`newEvidenceIds`、`triggerAdjustmentIds`、`triggerModelCallIds`、`ruleIds`、`changeSummary`、`sourceOperation`、`snapshotHash`、`createdAt`。
- `decisionSnapshot` 保存完整决策内容（可信度、风险、条件、模型叙事等），用于还原被覆盖前的决策；0019 迁移新增可空列，兼容 0018 既有 revision。
- 唯一约束：`[taskId, revision]`、`[taskId, snapshotHash]`。
- `previousDecisionId` 自关联前一历史快照；任务删除级联，调查删除置空。

#### `StrategyReflection`（新增）

- 字段：`id`、`investigationId?`、`taskId?`、`cityAdcode`、`scopeKey`、`kind`、`version`、`supersedesId?`、`status`、`metrics`、`assumptionSummary`、`aiAnalysis?`、`aiModelCallId?`、`validation`、`evidenceSnapshot?`、`confirmedById?`、`inputHash`、`createdAt`、`updatedAt`。
- `scopeKey` 由服务端生成：`task:{id}` 或 `investigation:{id}`。
- 唯一约束：`[scopeKey, kind, version]`、`[scopeKey, kind, inputHash]`。
- `supersedesId` 指向旧版本；历史版本只标记 `superseded`，不覆盖内容。
- 阶段 0 只写 `draft`；`aiAnalysis` / `aiModelCallId` 保持空值。

#### `ReflectionFinding`（新增）

- 字段：`id`、`reflectionId`、`kind`、`code`、`severity`、`statement`、`evidenceIds`、`impact`、`suggestion`、`source`、`status`、`modelCallId?`、`createdAt`。
- 唯一约束：`[reflectionId, code]`；复盘删除级联。
- 阶段 0 只写 `source=rule`、`status=proposed`。

### 2.2 Migration

- 迁移目录：
  - `prisma/migrations/0018_v210_reflection_foundation/migration.sql`
  - `prisma/migrations/0019_v210_decision_snapshot/migration.sql`
- 0018 只包含本阶段新增字段、表、索引、外键；0019 只新增可空 `DecisionRevision.decisionSnapshot`，兼容已存在的 revision；未 DROP 任何现有业务表。
- 已执行 `npx prisma migrate deploy`：19 个迁移全部成功。
- 已执行 `npx prisma generate`：Prisma Client v6.19.3。
- `npx prisma migrate status`：Database schema is up to date。
- `prisma migrate diff` 仍显示以下 **0018/0019 之前已存在** 的 drift，未纳入本次迁移，也未擅自修复：
  - `DROP INDEX "CollectionTask_status_idx"`
  - `CollectionSchedule.updatedAt` / `CollectionTask.updatedAt` / `CollectionWorker.updatedAt` / `DataSourceQuota.updatedAt` 的 `DROP DEFAULT`
- 未发现 0018/0019 引入的额外 diff。

### 2.3 迁移后数据量与关联覆盖

迁移后经多轮真实数据库回归，数据量未减少（测试新增数据导致总量增加）：

| 表 | 迁移前 | 本次记录时 |
|---|---:|---:|
| Investigation | 39 | 51 |
| AgentTask | 62 | 84 |
| AgentDecision | 62 | 84 |
| AgentEvidence | 664 | 901 |
| AgentToolCall | 662 | 899 |
| Report | 132 | 175 |
| AgentCandidate | 154 | 211 |
| StrategyPlan | 59 | 81 |
| StrategyTask | 未记录 | 964 |
| DecisionRevision | 0 | 10（7 条为 0019 前的测试历史，`decisionSnapshot=NULL`；3 条为新快照） |
| StrategyReflection | 0 | 0（测试夹具已清理） |

- `AgentEvidence.strategyTaskId` 非空：113 / 901。
- `AgentToolCall.strategyTaskId` 非空：113 / 899。
- 其余历史记录保持 `NULL`，未回填。
- 数据量相对迁移前未减少；增量来自真实回归测试创建的任务/证据。

## 3. 服务与 API

### 3.1 新增服务

#### `src/services/decision-history.ts`

统一决策归档入口：

- `archiveDecisionSnapshot(tx, taskId, sourceOperation)`
- `createDecisionGuarded`
- `updateDecisionGuarded`
- `deleteDecisionGuarded`
- `upsertDecisionGuarded`
- `listDecisionRevisions`

关键机制：

1. 同一事务内先 `SELECT ... FOR UPDATE` 锁 `AgentTask` 行，串行化同一任务归档。
2. 读取当前 `AgentDecision`；校验 `evidenceIds` 属于同一 `taskId` + `cityAdcode`。
3. 读取假设状态、策略调整、模型调用，生成稳定 `snapshotHash`。
4. `revision` 由服务端按 `max(revision)+1` 生成；`previousDecisionId` 指向前一快照。
5. 同一内容重复归档通过 `[taskId, snapshotHash]` 幂等返回。
6. 归档失败抛错，调用方事务整体回滚，原决策不会被更新/删除。
7. 所有生产 `AgentDecision` 写入口已统一接入：
   - `strategy-engine.ts` 两处 upsert、一处 update。
   - `model-runner.ts` 重跑前删除、最终决策创建。
   - `executor.ts` 取消、重试删除。

首次创建决策不额外生成快照；第一次覆盖/删除前才生成 `revision=1`。这样 `AgentDecision` 始终是当前决策，`DecisionRevision` 保存被替换/删除前的历史版本。

#### `src/services/strategy-reflection.ts`

纯服务端确定性指标与复盘草稿：

- `computeMetrics(facts)`：可复算指标。
- `generateDeterministicReflection({ taskId | investigationId, cityAdcode, kind })`。
- `getLatestReflection`、`listReflectionVersions`。
- `getDeterministicEvaluation(taskId, cityAdcode)`。
- 不引用 `chat`、`advise`、`llm`、`fetch`；不调用任何 AI。

复盘生成流程：

1. 事务内锁定任务或调查行。
2. 读取真实任务、策略、假设、工具调用、证据、模型调用。
3. 计算确定性指标与假设摘要。
4. 生成规则发现（全部 `source=rule`、`status=proposed`）。
5. 计算 `inputHash`；同输入幂等返回已有版本。
6. 新事实创建新版本，`supersedesId` 指向旧版本；旧版本只标记 `superseded`。
7. 证据快照保存证据元数据、`datasetVersion`、`dataFingerprint`、稳定指纹。

### 3.2 API 清单

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/agent/tasks/{id}/reflection` | 读取任务级最新复盘 + 版本列表 |
| POST | `/api/agent/tasks/{id}/reflection` | 生成任务级确定性复盘；忽略前端 version/evidenceIds |
| GET | `/api/agent/tasks/{id}/strategy/decision-revisions` | 读取决策追加快照 |
| GET | `/api/agent/tasks/{id}/strategy/evaluation` | 读取任务级确定性指标（不落库） |
| GET | `/api/agent/investigations/{id}/reflection` | 读取调查级最新复盘 |
| POST | `/api/agent/investigations/{id}/reflection` | 生成调查级确定性复盘 |

权限与校验：

- 全部使用 `requireAdmin(req)`。
- 校验任务/调查存在性、城市归属。
- 复盘写操作不接受前端 version / evidenceIds。
- 重复请求幂等。
- 复盘失败不影响原调查任务状态。
- 阶段 0 不提供 AI 复盘 API。

## 4. 策略任务、工具调用、证据关联

### 4.1 确定性策略路径

`src/services/strategy-engine.ts` 工具执行入口：

- 创建 `AgentToolCall` 时写入 `strategyTaskId: current.id`。
- 创建 `AgentEvidence` 时写入：
  - `strategyPlanId: plan.id`
  - `strategyTaskId: current.id`
  - `datasetVersion: task.datasetVersion ?? null`
  - `dataFingerprint: task.dataFingerprint ?? null`
- 保留原有 `taskId`、`toolCallId`。
- 工具失败只更新 `AgentToolCall.status=error`，不创建证据。

### 4.2 模型驱动路径

`src/lib/ai-agent/model-runner.ts` 模型工具循环：

- 每次模型选择工具时先创建动态 `StrategyTask`。
- `AgentToolCall.strategyTaskId` 写入该动态任务 ID。
- `AgentEvidence.strategyPlanId` / `strategyTaskId` 写入当前计划与动态任务。
- 证据保留 `taskId` / `toolCallId`。
- 模型传入的工具名/参数仍由服务端 schema 校验；策略任务 ID 由服务端创建并写入，不信任模型传入 ID。

### 4.3 兼容方案

- 历史 `AgentToolCall` / `AgentEvidence` 没有关联信息时保持 `NULL`，不猜测回填。
- 模型路径重跑仍按 V2.9 既有逻辑重建 `StrategyPlan`；旧计划/任务删除时，外键 `ON DELETE SET NULL` 会使旧工具/证据的策略关联变为 `NULL`。这是本阶段已知残留风险：历史证据本身保留，但旧计划被重建后无法继续指向已删除的策略任务。
- 决策归档在旧计划删除前执行，因此 `DecisionRevision` 仍保留旧调整/模型调用 ID（字符串快照，不依赖外键）。

## 5. 指标定义

所有指标由 `computeMetrics` 确定性计算，服务端返回 `definitions`，包含：名称、公式、来源、分母、缺失数据处理、是否可复算、适用范围。

| 指标 | 计算方式 | 分母 / 缺失处理 |
|---|---|---|
| `totalTasks` | count(StrategyTask) | 无任务记 0 |
| `completedTasks` / `failedTasks` / `skippedTasks` / `blockedTasks` / `pendingTasks` | 按状态计数 | pending 含 pending/running/blocked；blocked 单列 |
| `taskSuccessRate` | completed / (completed + failed) | skipped/pending/running/blocked 不进入分母；分母 0 为 null |
| `totalToolCalls` | 业务工具调用数 | 排除 `isSimulated=true` 与 `tool=model_risk_review` |
| `toolSuccessRate` | ok / totalToolCalls | 分母 0 为 null；工具成功不等于策略有效 |
| `totalToolLatencyMs` | sum(durationMs) | 同业务工具口径 |
| `totalEvidence` | count(AgentEvidence) | 无 |
| `evidenceByKind` / `evidenceBySource` | groupBy kind/source | 无 |
| `evidenceLinkedToStrategyTask` / `evidenceWithoutStrategyTask` | strategyTaskId 非空/为空 | 历史 NULL 保留，不猜测回填 |
| `evidenceLinkedToHypothesis` | 被假设 supporting/opposingEvidenceIds 引用的去重证据数 | 未引用不等于无效 |
| `totalHypotheses` / `supported` / `rejected` / `inconclusive` / `pending` | 按现有状态计数 | 沿用现有语义，不改变 rejected 含义 |
| `hypothesisCoverage` | (supported + rejected + inconclusive) / total | pending 不进入分子；总数 0 为 null |
| `modelCallCount` | count(StrategyModelCall) | 无 |
| `inputTokens` / `outputTokens` | sum，仅 usage 已知时 | 全部为 0 → null + unknown；部分有值 → 已知下界 + partial；不补零冒充真实消耗 |
| `totalLatencyMs` | sum(StrategyModelCall.latencyMs) | 无 |
| `budgetUsage` | model/tool/time 实际使用 / plan 预算 | 缺少预算为 null；任一项 ≥1 标记 exhausted |
| `goalCoverage` | focus 关键词映射任务 + 任务状态 | covered/partial/uncovered 进分母；unknown 单列；不使用模型主观评价 |
| `dataQuality` | 从 data_quality 证据读取 | 类别完整度、空间代表性、覆盖范围、时效性分开；缺失标 unknown；不生成综合分 |

数据质量分维度：

- 类别完整度：有样本需求类别数 / 配置需求类别数；不是空间覆盖率。
- 空间代表性：沿用 `occupancy500m`、`topGridShare`、`level`、`sufficient` 等原始字段。
- 覆盖范围：仅记录 `districtsCovered`、`cacheQueryCenters`；缺少区县总数/目标范围分母时标 unknown。
- 时效性：当前证据未保存数据源采集/更新时间，`dataUpdatedAt` 标 null、status=unknown；不把评估时间冒充数据时间。

阶段 0 不生成综合策略质量分，不使用“AI 自评 95 分”。

## 6. 确定性复盘发现

已实现规则代码：

- `DATA_INSUFFICIENT`
- `DATA_REPRESENTATIVENESS_LOW`
- `DATA_CATEGORY_COMPLETENESS_LOW`
- `TOOL_FAILURE_RATE_HIGH`
- `STRATEGY_TASKS_INCOMPLETE`
- `HYPOTHESIS_UNVERIFIED`
- `TOOL_WITHOUT_STRATEGY_TASK`
- `EVIDENCE_WITHOUT_STRATEGY_TASK`
- `BUDGET_EXHAUSTED`
- `FOCUS_ITEM_UNCOVERED_{n}`
- `FOCUS_ITEM_UNKNOWN_{n}`

全部 `kind` 使用现有枚举语义，`source=rule`，`status=proposed`。阶段 0 不生成 AI 认知偏差、语义冲突、信息增益、投资收益预测、结论正确率等判断。

## 7. 测试结果

### 7.1 V2.10 专项真实数据库测试

`npx tsx scripts/verify-v210-phase0.ts`：**53 通过 / 0 失败**。

覆盖：

- 决策首次归档 revision=1；
- 更新前归档、previousDecisionId 链；
- `changedHypothesisCodes`、`newEvidenceIds`；
- 重复归档幂等、并发归档仅一个 revision；
- 删除前归档；归档失败原决策保留、无半成品历史；
- 仅 `confidence` 更新也生成完整决策快照；
- 确定性策略 upsert 前归档旧决策；模型路径重生成前归档旧决策；
- `cancelAgentTask` 实际取消前归档；
- `retryAgentTask` 实际重试前归档（隔离异步执行）；
- 跨任务证据拒绝、跨城市证据拒绝；
- 确定性策略真实执行后工具/证据关联；
- 工具失败不产生证据；
- 指标成功率分母、跳过任务、Token 缺失、证据关联率、假设覆盖率、目标 unknown、数据质量分维度；
- 复盘 v1、幂等、新事实 v2/v3、历史 v1 标记 superseded、并发生成一个版本、AI 字段为空、历史任务 investigationId 为空兼容；
- 复盘失败不改变任务状态。

### 7.2 模型动态关联真实数据库测试

`npx tsx --env-file=.env scripts/verify-v210-model-association.ts`：**7 通过 / 0 失败**（注入模型文本，工具/数据真实）。

- 模型工具调用全部关联动态 `StrategyTask`。
- 模型证据全部关联 `StrategyPlan` / `StrategyTask`。
- 证据保留 `toolCallId`，且与工具调用的策略任务一致。
- 动态任务由模型提出，工具关联任务均为模型任务。
- 模型路径重生成前归档旧决策，归档快照保存完整旧决策内容。

### 7.3 复盘 API 真实 HTTP 测试

`npx tsx --env-file=.env scripts/verify-v210-api.ts`（生产构建，端口 3001）：**12 通过 / 0 失败**。

- 管理员登录、城市上下文；
- evaluation 返回指标且不落复盘；
- 首次决策无历史快照；
- POST 忽略前端 version/evidenceIds，生成 v1；
- 重复 POST 幂等；
- GET 最新版本，AI 字段为空；
- 调查级复盘；
- 跨城市 403；
- 未登录 401。

### 7.4 回归测试

| 测试 | 结果 | 类型 |
|---|---|---|
| `verify-v29-strategy.ts` | 37 / 0 | 真实数据库 + 真实工具，确定性策略 |
| `verify-v29-phase2-rules.ts` | 14 / 0 | 注入模型输出，服务端规则 |
| `verify-v29-phase2-engine.ts` | 9 / 0 | 注入模型，真实工具/数据 |
| `verify-v29-phase2-path.ts` | 12 / 0 | 注入模型，真实工具/数据 |
| `verify-v29-phase2-1-reliability.ts` | 28 / 0 | 注入模型故障，真实工具/数据 |
| `verify-v29-phase2-1-real-model.ts` | 19 / 0 | **真实 DeepSeek**，真实工具/数据，Token 12333/4928 |
| `verify-v25-agent.mjs` | 25 / 0 | HTTP + 真实数据 |
| `verify-v25-cancel.mjs` | 6 / 0 | HTTP 取消/重试 |
| `verify-v26-protocol.ts` | 11 / 0 | 假模型协议 + 真实工具 |
| `verify-v27-investigation.ts` | 18 / 0 | 真实数据库 |
| `verify-v27-phase3.ts` | 14 / 0 | 真实数据库 |
| `verify-v27-api.mjs` | 14 / 0 | HTTP |
| `verify-v27-phase3-api.mjs` | 14 / 0 | HTTP；其中候选解释调用真实模型 |
| `verify-v29-api.mjs` | 25 / 0 | HTTP |
| `npm run build` | 通过 | Next.js 生产构建 |
| `npx tsc --noEmit` | 通过 | TypeScript |

**真实模型 / 注入模型 / 普通服务端测试区分：**

- V2.10 复盘与指标测试：**普通服务端 + 真实数据库，无任何 AI 调用**。
- V2.10 模型关联测试：**注入模型文本**，真实工具与数据库。
- V2.9 Phase 2 / 2.1 回归：**注入模型输出或注入故障**，真实工具/数据。
- V2.9 Phase 2.1 真实模型回归：**真实 DeepSeek 调用**，19/0，输入 12,333 tokens、输出 4,928 tokens；属于既有策略链路回归，不是复盘调用。
- V2.7 Phase 3 API 测试中的候选解释：**真实模型调用**，产生少量 Token；不属于复盘调用，但本阶段执行了该既有回归，需如实记录。
- 阶段 0 复盘与指标本身：**没有调用任何 AI 模型，未产生复盘 Token**。
- 未运行任何“真实模型复盘”测试；`verify-v29-phase2-1-real-model.ts` 验证的是 V2.9 策略执行，不是 V2.10 复盘。

## 8. 未通过项

阶段 0 专项与回归测试均通过；无“测试失败但写成通过”的情况。

## 9. 未验证项与残留风险

1. **生产迁移未执行**：仅本地/隔离库执行 0018/0019；生产需单独审批。
2. **真实模型路径已做既有回归，但未做复盘调用**：V2.9 Phase 2.1 真实 DeepSeek 策略 E2E 19/0（12333/4928 tokens）；V2.10 复盘未调用 AI。
3. **旧策略计划重建的关联残留风险**：模型路径/策略重跑仍按 V2.9 逻辑删除旧 `StrategyPlan`；旧工具/证据的策略外键会 `SET NULL`。历史证据保留，但旧计划关联无法继续指向已删除任务。未在本阶段改变既有重建逻辑。
4. **历史关联不猜测回填**：901 条证据中仅 113 条有 `strategyTaskId`，其余为历史 NULL；这是兼容策略，不是缺失写入。
5. **Token 缺失识别限制**：`StrategyModelCall.inputTokens/outputTokens` 默认 0，无法区分“供应商未返回 usage”和真实 0；指标在全 0 时标 unknown、部分有值时标 partial，不补零。
6. **数据时效性未知**：现有证据未保存数据源采集/更新时间，只记录评估时间；指标标 unknown。
7. **目标覆盖为关键词映射**：`StrategyPlan.focus` 无稳定 ID，阶段 0 用确定性关键词映射；无法映射的关注项标 unknown，不主观补齐。
8. **首次决策无历史快照**：首次创建不写 `DecisionRevision`；第一次覆盖/删除前才写 revision=1。这是当前生命周期选择。
9. **既有 Collection drift**：`CollectionTask_status_idx` 与四个 `updatedAt` 默认值的 Prisma drift 在本阶段之前已存在；0018/0019 未引入、未修复。

## 10. 生产迁移状态

- 本地迁移：`0018_v210_reflection_foundation`、`0019_v210_decision_snapshot` 已应用。
- 生产迁移：**未执行**。
- 生产迁移前必须：
  1. 确认数据库备份可恢复；
  2. 在隔离环境执行 0018/0019；
  3. 迁移前后核对表数量与历史行数；
  4. 执行 `prisma migrate diff`，区分既有 drift；
  5. 经项目负责人审批后再部署。
- 未在生产环境制造失败任务，未做生产数据清理。

### 10.1 回滚方案

- 首选回滚：使用迁移前备份 `G:\ChargeMind\.local\backups\v210-phase0-before-20261214-135715.dump` 在隔离库执行 `pg_restore`，核对历史表行数与备份一致后，再按生产变更流程切换。
- 原地回滚仅在确认没有新数据依赖、且经项目负责人批准后执行：按 0019 → 0018 逆序删除本阶段新增的列、索引、外键和三张新表；不 DROP 任何既有业务表，不删除历史调查、报告、证据或候选。
- 本阶段未执行任何回滚；生产环境未做任何迁移或清理。

## 11. 进入 V2.10 阶段 1 的条件判断

**阶段 0 代码与本地真实数据库验收满足进入条件**，但属于“有条件通过”：

- 必须确认生产迁移审批与备份策略；
- 必须接受旧计划重建导致旧策略关联 `SET NULL` 的残留风险，或在阶段 1 前单独设计历史计划保留方案；
- 阶段 1 的 AI 复盘只能读取本阶段确定性指标与发现，不得让模型改写客观指标；
- 本阶段完成后立即停止，不提前开发 AI 复盘、AI 评分或前端。
