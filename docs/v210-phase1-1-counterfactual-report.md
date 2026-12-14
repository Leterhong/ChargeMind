# ChargeMind V2.10 Phase 1.1 — 反事实策略分析与策略改进引擎交付报告

> 范围：Phase 1.1「Counterfactual Strategy Analysis Engine」后端实现与验收。
> 本阶段只做反事实场景、确定性替代计划、指标比较、AI 定性推演、事实校验、持久化和 API；**不执行替代策略，不修改历史调查，不进入 Phase 1.2，不提交、不 push Git**。
>
> 报告日期：2026-12-14
> 项目根：`G:\ChargeMind`
> 分支 / HEAD：`main` / `5dc7dcb`

## 0. 结论摘要

Phase 1.1 主链路已经实现并跑通：

```text
Phase 1.0 成功 AI 复盘（只读）
  → 确定性基线事实快照（任务 / 工具调用 / 证据 / 假设 / 决策 / 预算 / 时长）
  → 7 类场景的确定性替代计划与 10 维比较
  → 用户配置的真实模型定性推演
  → JSON 解析 → Zod 结构校验 → 事实校验
  → CounterfactualAnalysis 持久化（成功与失败均保留审计）
```

**结论：反事实分析已经真正实现，不是 Mock。** 使用真实 DeepSeek Chat 在真实任务 `cmxmyf0pz0002ez4gtlbawgo7` 上完成了规范要求的 3 类场景，并额外完成 1 个数据不足压力场景：

- 4 个场景、9 个分析版本；
- 4 个成功分析，均为 `completed` / `validationStatus=ok`；
- 5 个失败审计版本，原始输出与错误均保留；
- 3 个规范要求的真实场景全部成功：`investigation_order`、`duplicate_elimination`、`evidence_gap`（数据不足）；
- 成功结果分别为 `potentially_improved`、`potentially_improved`、`insufficient_information`，没有强行判定 `improved`。

**总体状态：PARTIAL（核心 PASS）。** 核心后端链路、数据模型、确定性比较、事实校验、API、服务测试和真实模型三场景均通过；但 7 类场景只对 3 类规范要求场景做了真实模型验收，取消、独立 ESLint、前端和全量真实场景仍未完成。

---

## 1. 开发前审计结果

### 1.1 工作区与 Git

| 项目 | 审计结果 |
|---|---|
| 分支 | `main` |
| HEAD | `5dc7dcb docs(v2.10): record relation type counts` |
| Phase 1.0 主提交 | `cb88f6a feat(v2.10): complete strategy evidence attribution chain` |
| 本地数据库 | PostgreSQL `127.0.0.1:55432/chargemind` |
| 已应用迁移 | 22 个 |
| Phase 1.0 报告 | `docs/v210-phase10-reflection-engine-report.md` 已存在 |
| Phase 1.1 提交 | 无 |
| Git push | 无 |

工作区在本阶段开工前已经存在大量未提交的 Phase 1.0/1.1 变更，包括 `prisma/schema.prisma`、`src/services/strategy-reflection.ts`、`src/app/api/agent/tasks/[id]/reflection/route.ts` 和 Phase 1.0 新增目录。本阶段没有回滚、重写或覆盖这些既有改动。

4 个用户 V2.9 文档在本阶段开工前已处于 `modified` 状态：

```text
docs/v29-phase1-audit.md
docs/v29-phase1-progress.md
docs/v29-phase2-1-progress.md
docs/v29-phase2-audit.md
```

本轮**未写入、未覆盖、未暂存**这 4 个文档；它们不计入 Phase 1.1 变更，也不在本次验收的写入范围内。

### 1.2 实际审计过的 Phase 1.0 依赖

没有依据旧交付报告推断实现，而是读取了真实代码和数据库：

- `StrategyReflection` 的 `inputSnapshot`、`inputFingerprint`、`engine`、`validationStatus`、`modelConfigId` 等字段；
- `ReflectionFinding` 及 Phase 1.0 的 findings 关系；
- Phase 1.0 的 Reflection Context Builder、Schema、Validator、Engine；
- `StrategyPlan`、`StrategyTask`、`StrategyAdjustment`；
- `AgentToolCall`、`AgentEvidence`；
- `EvidenceHypothesisRelation`、`InvestigationHypothesis`、`DecisionHypothesis`；
- `AgentDecision`、`DecisionRevision`；
- 任务取消/并发/版本/幂等行为；
- 真实工具注册表和工具参数 Schema；
- 本地 PostgreSQL 的真实行数和历史关系。

### 1.3 审计发现的关键事实

真实任务 `cmxmyf0pz0002ez4gtlbawgo7` 的 Phase 1.0 AI 复盘：

| 项目 | 值 |
|---|---|
| reflectionId | `cmxmzl4nq0001ezu01wielkb7` |
| engine | `ai` |
| status | `completed` |
| validationStatus | `ok` |
| version | 3 |
| findings | 4 |
| input / output tokens | 42,998 / 4,189 |
| latency | 15,371 ms |

确定性复盘 `cmxmzmbpu00rjezzgvi6db9ix` 是 `engine=deterministic`、`status=draft`，不能作为反事实来源；Phase 1.1 只接受成功且通过事实校验的 AI 复盘。

---

## 2. 实际新增和修改文件

### 2.1 Phase 1.1 新增

```text
prisma/migrations/20261214085616_v210_phase11_counterfactual/migration.sql
src/lib/agent/counterfactual/counterfactual-types.ts
src/lib/agent/counterfactual/counterfactual-metrics.ts
src/lib/agent/counterfactual/counterfactual-baseline.ts
src/lib/agent/counterfactual/counterfactual-comparator.ts
src/lib/agent/counterfactual/counterfactual-schema.ts
src/lib/agent/counterfactual/counterfactual-system-prompt.ts
src/lib/agent/counterfactual/counterfactual-validator.ts
src/lib/agent/counterfactual/counterfactual-normalize.ts
src/lib/agent/counterfactual/counterfactual-scenario.ts
src/lib/agent/counterfactual/counterfactual-engine.ts
src/app/api/agent/tasks/[id]/counterfactual/route.ts
src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/route.ts
src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/analyze/route.ts
src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/analysis/route.ts
src/app/api/agent/tasks/[id]/counterfactual/tools/route.ts
scripts/verify-v210-phase1-1-services.ts
scripts/verify-v210-phase1-1-api.ts
docs/v210-phase1-1-counterfactual-report.md
```

### 2.2 修改

```text
prisma/schema.prisma
prisma/migrations/migration_lock.toml   # Prisma 自动补充的一行注释，无功能变化
```

`prisma/schema.prisma` 同时承载 Phase 1.0 与 Phase 1.1 的未提交变更；Phase 1.1 只新增 `CounterfactualScenario`、`CounterfactualAnalysis` 及 `AgentTask` / `StrategyReflection` 关系。

Phase 1.0 已存在但仍未提交的修改（本阶段未重写）：

```text
src/services/strategy-reflection.ts
src/app/api/agent/tasks/[id]/reflection/route.ts
src/app/api/agent/tasks/[id]/reflection/context/route.ts
src/app/api/agent/tasks/[id]/reflection/[reflectionId]/route.ts
src/lib/agent/reflection/**
scripts/verify-v210-phase1-api.ts
scripts/verify-v210-phase1-engine.ts
docs/v210-phase10-reflection-engine-report.md
```

---

## 3. 数据库迁移

### 3.1 迁移文件

`prisma/migrations/20261214085616_v210_phase11_counterfactual/migration.sql`，共 85 行，纯 additive：

- `CREATE TABLE "CounterfactualScenario"`；
- `CREATE TABLE "CounterfactualAnalysis"`；
- 两表主键、外键、唯一约束与索引；
- 不删除旧表、不删除旧列、不重命名、不改历史行。

规范建议使用固定的 `0022_...` 名称；Prisma 实际生成的是时间戳目录 `20261214085616_...`。这不影响迁移内容或顺序，但需要在版本管理说明中注明。当前本地数据库已应用 22 个迁移，最后一个就是本迁移。

### 3.2 迁移事故与恢复

Prisma 首次自动生成的迁移曾包含破坏性语句：

```sql
DROP INDEX "CollectionTask_status_idx";
ALTER TABLE "CollectionSchedule" ALTER COLUMN "updatedAt" DROP DEFAULT;
ALTER TABLE "CollectionTask" ALTER COLUMN "updatedAt" DROP DEFAULT;
ALTER TABLE "CollectionWorker" ALTER COLUMN "updatedAt" DROP DEFAULT;
ALTER TABLE "DataSourceQuota" ALTER COLUMN "updatedAt" DROP DEFAULT;
```

原因是本地数据库的 schema 与数据库默认值存在历史漂移，Prisma 误判为需要删除。该迁移**没有继续使用**；数据库被恢复到迁移前备份，然后手工恢复索引和 4 个 `CURRENT_TIMESTAMP` 默认值，再将迁移改为纯 additive 后执行 `prisma migrate deploy`。

迁移前备份：

```text
G:\ChargeMind\.local\backups\v210-phase11-before-20261214-165221.dump
3,825,692 bytes
SHA256 868F5CCB7DB17EEA759D0B8AD32E7DDBF2D9B2651AC3275C698B3DE61CA4A592
```

恢复后核验：

- 已应用迁移：22；
- `CollectionTask_status_idx` 存在；
- `CollectionSchedule`、`CollectionTask`、`CollectionWorker`、`DataSourceQuota` 的 `updatedAt` 默认值均为 `CURRENT_TIMESTAMP`；
- `CounterfactualScenario`、`CounterfactualAnalysis` 两表存在。

**警告：该库不能再次随意执行 `prisma migrate dev`。** 任何后续迁移都必须先审查生成的 SQL，确认不包含 `DROP INDEX` / `DROP DEFAULT` / 数据删除，再使用 `migrate deploy` 或受控 SQL。

### 3.3 数据模型

`CounterfactualScenario`：

| 字段 | 用途 |
|---|---|
| `id` | 场景主键 |
| `taskId` | 真实任务，外键 |
| `sourceReflectionId` | 来源 AI 复盘，外键；`onDelete: Restrict` |
| `cityAdcode` | 城市权限范围 |
| `baselineSnapshotId` | 来源复盘 ID，表示确定性快照来源 |
| `baselineFingerprint` | 事实快照稳定指纹 |
| `scenarioType` | 7 类场景之一 |
| `title` / `description` | 场景说明 |
| `assumptions` / `constraints` | 用户显式假设与约束，JSON |
| `status` | `draft/ready/running/completed/validation_failed/failed/cancelled` |
| `version` | 场景版本，默认 1 |
| `inputHash` | 场景输入稳定哈希，幂等键 |
| `createdAt` / `updatedAt` | 时间审计 |

唯一约束与索引：

- `@@unique([taskId, inputHash])`：同一任务同一输入不重复建场景；
- `@@index([taskId, createdAt])`；
- `@@index([sourceReflectionId])`；
- `@@index([cityAdcode, status])`。

`CounterfactualAnalysis`：

| 字段 | 用途 |
|---|---|
| `id` | 分析尝试主键 |
| `scenarioId` | 场景外键，`onDelete: Cascade` |
| `status` | `running/completed/validation_failed/failed/cancelled` |
| `version` | 场景内递增版本 |
| `inputFingerprint` | 分析输入指纹；`@@unique([scenarioId, inputFingerprint])` |
| `baselineSnapshotId` | 基线快照来源 |
| `baselineMetrics` | 真实观测指标快照 |
| `alternativePlan` | 确定性替代计划 |
| `deterministicComparison` | 7 类计划差异、10 维基线比较、allowedResults |
| `comparisonResult` | AI 最终比较结论 |
| `structuredResult` | 通过校验的结构化输出；失败时可保留解析中间结果 |
| `rawModelOutput` | 模型原始输出，截断至 30,000 字符，仅审计 |
| `modelConfigId` / `modelProvider` / `modelName` | 模型审计 |
| `promptVersion` | `v210-phase1.1-counterfactual-v1` |
| `inputTokens` / `outputTokens` / `latencyMs` | 资源审计 |
| `validationStatus` | `pending/ok/validation_failed/error/cancelled` |
| `validationErrors` | 错误与 warning |
| `errorMessage` | 失败原因 |
| `startedAt` / `finishedAt` | 调用时间边界 |

索引：

- `@@unique([scenarioId, version])`；
- `@@unique([scenarioId, inputFingerprint])`；
- `@@index([scenarioId, status, createdAt])`；
- `@@index([baselineSnapshotId])`。

没有单独的 `CounterfactualAssumption` / `CounterfactualRecommendation` 表；假设、约束和建议保存在场景/分析 JSON 中。这是本阶段的简化选择，优点是写路径少、审计快照完整；代价是不能对单条建议做关系查询。后续若需要建议工作流，应单独建表，不应回填改写现有分析。

---

## 4. 场景管理实现

`counterfactual-scenario.ts` 负责：

- 创建场景；
- 校验任务存在、任务属于当前城市、任务已结束；
- 校验来源复盘属于当前任务、`engine=ai`、`status=completed`、`validationStatus=ok`；
- 读取 Phase 1.0 `inputSnapshot` 并校验 `inputFingerprint` 与 `reflectionFingerprint`；
- 生成场景 `inputHash`，实现同输入幂等；
- 场景列表/详情 DTO；
- 从场景构建 `CounterfactualAnalysisContext`。

场景状态：

```text
draft → ready → running → completed
                    ├→ validation_failed
                    ├→ failed
                    └→ cancelled（枚举保留，当前无自动取消入口）
```

- 场景重复创建返回已有场景，不覆盖；
- `force` 只用于分析层创建新版本，不修改旧场景；
- 同一场景的旧分析版本始终保留；
- 场景不复制一套新的复盘系统，直接引用 Phase 1.0 `StrategyReflection`。

---

## 5. 反事实比较实现

`counterfactual-comparator.ts` 接收确定性基线、场景类型、假设和约束，输出：

- `alternativePlan`：替代任务、分支、移除的重复调用、新增任务、变更项、约束检查；
- `deterministicComparison`：基线指标、替代指标、优势、回归、未知项、allowedResults、10 个维度。

### 5.1 七类场景

| 场景类型 | 确定性替代计划 | 当前真实模型验收 |
|---|---|---|
| `investigation_order` | 依赖拓扑约束下重排，数据基线/未覆盖假设前移，综合任务后移；不删除任务 | **PASS**（v4 成功） |
| `duplicate_elimination` | 只移除 `exact_duplicate` 的重复调用；重叠/相似/未知只标记，不自动删除 | **PASS**（v1 成功） |
| `hypothesis_validation` | 未覆盖假设相关任务优先，属于顺序调整 | 仅服务测试 |
| `investigation_scope` | 增加 `ALT_SCOPE_1`，明确超出原范围、需人工批准 | 仅服务测试 |
| `tool_selection` | 用真实注册工具替换，例如 `get_city_facilities → get_city_statistics`，标记信息损失风险 | 仅服务测试 |
| `evidence_gap` | 增加 `ALT_GAP_1`，使用真实工具补齐数据缺口；不伪造缺失数据 | **PASS**（规范要求的“数据不足”场景 v1 成功；另有通用 evidence_gap v3 成功） |
| `strategy_branch` | 生成 A 优先级分支、B 去重分支，两个分支均标记未执行 | 仅服务测试 |

`strategy_branch` 当前只生成两个分支，且 `alternativePlan.tasks` 仍是单一路径的保留任务列表；分支差异在 `branches` 中表达。若要支持任意多分支和多路径预算，需要单独扩展。

### 5.2 十个比较维度

固定覆盖：

```text
objective_coverage
task_count
tool_calls
duplicate_investigation
evidence_gaps
hypothesis_coverage
sequence
budget
risk
decision_support
```

每个维度必须同时有 `observed`（基线）和 `alternative`（计划/估算/未知）；`alternative` 不允许标为 `observed`。

### 5.3 结果判定

允许集合由确定性比较计算，不由模型自由选择：

```text
improved
potentially_improved
no_clear_advantage
insufficient_information
not_comparable
```

关键规则：

- 没有结构性变化：只允许 `no_clear_advantage` / `insufficient_information` / `not_comparable`；
- 数据不足或原决策为 `insufficient_data`：只允许 `insufficient_information` / `not_comparable` / `no_clear_advantage`；
- 只有“移除完全重复调用，且未扩大范围、未超工具预算、没有新增任务”等确定性优势，才允许 `improved`；
- 其他计划性优势最多 `potentially_improved`；
- 所有替代计划均标记 `planningStatus=not_executed`，不声称实际节省时间/token/收入。

真实 `duplicate_elimination` 模型选择 `potentially_improved` 而非 `improved`；这符合“未执行不能声称已改善”的规则。

---

## 6. 确定性指标与重复识别

`counterfactual-metrics.ts` 计算的真实基线：

| 指标 | 值 |
|---|---:|
| 任务数 | 15 |
| 工具调用 | 20 |
| 证据 | 20 |
| 假设 | 11 |
| 未覆盖假设 | 5 |
| 未解决证据 | 3 |
| 数据缺口 | 8 |
| 策略输入 / 输出 tokens | 11,792 / 5,112 |
| 调查时长 | 32,170 ms |
| 可移除完全重复调用 | 6 |

重复分类：

| 分类 | 对数/组数 |
|---|---:|
| `exact_duplicate` | 7 对 |
| `similar_query` | 5 对 |
| `unknown` | 1 对 |
| `overlapping_scope` | 0 |
| `not_duplicate` | 0 |

完全重复组：

- `get_city_data_quality`：3 次，保留 1 次，移除 2 次；
- `get_city_pois`：2 次，保留 1 次，移除 1 次；
- `analyze_density`：2 次，保留 1 次，移除 1 次；
- `compare_candidate_areas`：2 次，保留 1 次，移除 1 次；
- `get_candidate_risks`：2 次，保留 1 次，移除 1 次。

合计 5 组、7 对 exact 关系、6 次可移除调用。

### 6.1 关键缺陷：任务 ID 口径不一致

**现象：**

`BaselineToolCall.strategyTaskId` 和 `BaselineEvidence.strategyTaskId` 最初保存的是数据库 `StrategyTask.id`（cuid），而替代计划任务使用 `strategyId`（如 `T1`、`M1`、`S8`）。`duplicate_elimination` 用 `strategyId` 建 `taskCallIds`，因此找不到重复调用所属任务：

- 重复调用可以被标记；
- 但任务无法与调用对齐；
- 去重后 T1 仍被保留；
- `plannedTaskCount` 仍为 15，而不是 13。

**修复：**

在 baseline 构建完任务后建立：

```text
数据库 StrategyTask.id → 业务 strategyId（T1/M1/S8…）
```

并统一改写 `toolCalls` / `evidence` 的 `strategyTaskId`；重复检测、替代计划和 removedDuplicateCalls 全部使用 `strategyId`。

**修复后：**

- 移除 6 次完全重复调用；
- 移除任务 `S8`、`M2`；
- 替代计划保留 13 个任务、14 次工具调用；
- `removedDuplicateCalls.strategyTaskId` 为 `M1/M2/S8` 等业务 ID，不再出现数据库 cuid；
- 服务测试 `P1.1-S3b` 断言映射为 `M1,M2,M2,M2,S8,S8`；
- `P1.1-S3c` 断言 13 任务 / 14 调用。

该缺陷是“数据正确但口径错误”的典型案例；如果不修复，报告会显示“移除了重复调用”，但计划任务数和任务级审计会自相矛盾。

---

## 7. AI 推演输出结构

### 7.1 输出区块

`counterfactual-schema.ts` 强制：

```text
summary
observed_facts
counterfactual_assumptions
alternative_plan
comparison
decision_check
simulated_outcomes
answers（Q1–Q8 各一次）
recommendations
limitations
model_metadata（可选）
```

关键约束：

- `alternative_plan.planningStatus = "planned_not_executed"`；
- `comparison.dimensions` 恰好 10 个且覆盖固定维度；
- `decision_check.decisionChange = "not_changed"`；
- `answers` 恰好 Q1–Q8 各一次；
- `recommendations` 1–8 条，`requiresHumanApproval=true`；
- `simulated_outcomes.outcomeType` 只能是 `qualitative_simulation` / `deterministic_projection` / `unknown`；
- 置信度支持 `high/medium/low/unknown`；
- 推荐字段包括 `recommendationCode` / `recommendationId`、`title`、`priority`（`critical/high/medium/low`）、`objective`、`currentProblem`、`proposedChange`、`expectedBenefit`、`evidenceBasis`、关系 ID、`proposedTool`、`toolAvailability`、`estimatedCost`、`estimationStatus`、`risks`、`limitation`、`requiresHumanApproval`。

### 7.2 提示词

版本：`v210-phase1.1-counterfactual-v1`

`counterfactual-system-prompt.ts` 明确：

- 只基于 `deterministic_json_context`；
- 区分 Observed Facts / Counterfactual Assumptions / Simulated Outcomes；
- 不编造证据、工具调用、调查结果；
- 不修改历史决策；
- 不把 planned 写成 executed；
- 不把 estimated 写成 observed；
- 不把 unknown 变成已知；
- 不输出 ROI、收入、精确节省百分比；
- 无法判断时返回 `unknown` 或 `insufficient_information`；
- 替代计划必须标记未执行、需人工批准。

提示词已从“长篇描述 + 自然字段名”改为“紧凑字段名清单”，避免模型用 `fact` / `note` / `baseline` 等同义字段导致 Schema 校验失败。`counterfactual-normalize.ts` 仍会归一化少量同义字段，但只做结构映射，不补造事实；归一化后仍由 Schema 和 Validator 检查 ID、数字、工具、状态。

### 7.3 输出预算

- `MIN_OUTPUT_TOKENS = 8192`；
- `MAX_OUTPUT_TOKENS = 12000`；
- 上下文最大 200,000 字符；
- `MAX_RAW_OUTPUT_CHARS = 30000`；
- 输入 token 按任务 `maxInputTokens`（真实任务 80,000）检查；
- 模型调用超时上限 90,000 ms。

真实模型配置 `maxTokens=4096`，引擎强制下限 8192；DeepSeek 的实际输出在一次调用中于 8192 截断，导致 `INVALID_JSON`。缩短提示词后成功，但“8192–12000 是否是最终产品口径”仍需产品确认。

---

## 8. 事实校验规则

`counterfactual-validator.ts` 在 Schema 通过后执行：

| # | 校验 | 失败/降级 |
|---:|---|---|
| 1 | 来源复盘属于当前任务、当前城市 | 场景创建/上下文阶段拒绝 |
| 2 | 来源复盘 `completed` 且 `validationStatus=ok` | 拒绝 |
| 3 | `baselineSnapshotId` / 指纹对应真实快照 | 拒绝 |
| 4 | 所有 evidenceId 存在且属于当前任务 | 错误 |
| 5 | 所有 taskId 属于当前任务；新增任务必须是 `ALT_`，非新增任务不得使用 `ALT_` | 错误 |
| 6 | 所有 hypothesisCode 存在 | 错误 |
| 7 | 所有 findingCode 存在 | 错误 |
| 8 | 所有工具来自真实注册表 | 错误；未知工具必须 `unavailable` |
| 9 | 所有观测数字来自基线/确定性计算 | 错误 |
| 10 | planned/estimated 不得写成 observed | 错误 |
| 11 | unknown 不得带确定值或确定结论 | 错误 |
| 12 | 模拟结果不得写成已执行/真实证据 | 错误 |
| 13 | 历史决策不得改写 | 错误 |
| 14 | 未验证假设不得写成已验证 | 错误 |
| 15 | 非 `supported` 证据不得写成确定支持 | 错误 |
| 16 | 百分比必须有快照依据 | 错误 |
| 17 | 8 个问题必须完整且不重复 | 错误 |

关键失败处理：

- 不标记 `completed`；
- 保留 `rawModelOutput`；
- 保存 `validationErrors`（errors + warnings）；
- 保留 `structuredResult`（若可解析）；
- 不覆盖旧场景/旧分析；
- 不写入真实调查表。

真实成功输出在归一化后用当前 validator 离线复验，4 个成功分析均 `validation=true`、无 error。

---

## 9. 引擎执行与版本/并发

`counterfactual-engine.ts` 顺序：

1. 读取场景与任务，校验城市、任务状态；
2. 构建确定性上下文，校验来源指纹；
3. 检查模型配置（启用、协议 `openai_chat_completions`）；
4. 检查上下文长度与输入 token 预算；
5. 计算分析指纹；
6. 在事务中锁 `CounterfactualScenario` 行；
7. 复用已有 `completed`/`running` 分析，或创建新的 `running` 版本；
8. 调用真实 `chatWithTools`；
9. 解析 JSON → 归一化 → Zod → 事实校验；
10. 成功写 `completed`，失败写 `validation_failed` / `failed`；
11. 更新场景状态，但不写入任何历史调查表。

版本与幂等：

- 同输入普通请求返回已有 `completed` 或 `running`，`created=false`；
- `forceNewVersion=true` 创建新版本；
- 失败重试创建新的 attempt，不覆盖旧失败审计；
- `CounterfactualAnalysis` 通过 `@@unique([scenarioId, inputFingerprint])` 与场景行锁防止并行重复分析；
- 旧成功版本并列保留，不删除；当前没有 `supersedesId` 字段，版本链通过 `version` 递增和 `inputFingerprint` 追溯。

并发测试 `P1.1-S27` 使用 4 个并发 force 请求，只产生 1 个实际分析调用，其余复用，验证没有并行重复模型消耗。

---

## 10. API 说明

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/agent/tasks/[id]/counterfactual` | 场景列表、历史分析摘要、基线指纹 |
| `POST` | `/api/agent/tasks/[id]/counterfactual` | 创建场景；要求来源 AI 复盘合法；同输入幂等 |
| `GET` | `/api/agent/tasks/[id]/counterfactual/[scenarioId]` | 场景详情、来源复盘、假设/约束、分析摘要 |
| `POST` | `/api/agent/tasks/[id]/counterfactual/[scenarioId]/analyze` | 触发分析；默认幂等，`forceNewVersion` 开新版本 |
| `GET` | `/api/agent/tasks/[id]/counterfactual/[scenarioId]/analysis` | 分析详情、版本列表；`?version=N` 读取旧版本 |
| `GET` | `/api/agent/tasks/[id]/counterfactual/tools` | 真实工具注册表清单；真实任务返回 14 个工具 |

统一行为：

- 登录鉴权；未登录 401；
- 任务级权限；跨任务 403/404；
- 城市范围权限；跨城市 403；
- 输入 Schema 校验；非法类型/来源返回 400 或 422（当前 Next.js/校验层实际为 422）；
- 来源复盘必须是 `completed` + `validationStatus=ok` 的 AI 复盘；
- 模型未配置返回清晰错误，不自动切换供应商；
- 只有用户主动 POST 分析才调用模型，不自动触发、不自动重试；
- 预算/上下文检查在模型调用前执行；
- 失败分析保留审计，不覆盖旧版本。

API 参数错误当前实际返回 **422**，不是 400。测试按 400/422 接受；如果产品契约要求固定 400，需要统一错误映射。

---

## 11. 历史保护

本阶段没有对以下表执行写操作：

```text
AgentTask
StrategyPlan
StrategyTask
AgentToolCall
AgentEvidence
EvidenceHypothesisRelation
InvestigationHypothesis
DecisionHypothesis
AgentDecision
DecisionRevision
StrategyReflection（Phase 1.0 已完成行）
```

服务测试 `P1.1-S28` 在反事实分析前后比对：

```text
tasks: 15 → 15
evidence: 20 → 20
revisions: 1 → 1
```

反事实分析只写 `CounterfactualScenario` / `CounterfactualAnalysis`；替代任务不是真实 `StrategyTask`，模拟结果不是 `AgentEvidence`。

真实模型验收也确认没有新增真实 `AgentEvidence`、没有修改历史决策。风险控制依赖三个边界：

1. 代码层只允许写两张反事实表；
2. Validator 拒绝改写决策/伪造证据/把模拟写成执行；
3. 测试层比对历史表行数。

这三层不能证明“未来任何代码变更都绝对不会污染”，但当前实现未发现污染。

---

## 12. 自动化测试结果

### 12.1 测试矩阵

| 测试 | 结果 | 说明 |
|---|---|---|
| `npx prisma validate` | PASS | Schema 合法 |
| `npx tsc --noEmit` | PASS | 无类型错误 |
| `npm run build` | PASS | 生产构建成功；5 个 counterfactual 路由出现在构建清单 |
| Phase 1.1 服务层 `verify-v210-phase1-1-services.ts` | **34 / 0** | 真实 PostgreSQL；模型调用为注入；测试后清理临时数据 |
| Phase 1.1 HTTP API `verify-v210-phase1-1-api.ts` | **17 / 0** | 最新 production build + `next start -p 3000` |
| Phase 0 `verify-v210-phase0.ts` | 53 / 0 | 决策归档、指标、复盘、策略执行 |
| Phase 0 模型关联 `verify-v210-model-association.ts` | 7 / 0 | 模型输出为注入，工具与数据真实 |
| Phase 0.1 `verify-v210-phase01.ts` | 37 / 0 | 证据—假设—决策关系、历史未知、跨城市 |
| Phase 1.0 引擎 `verify-v210-phase1-engine.ts` | 24 / 0 | 复盘引擎回归 |
| Phase 0 API `verify-v210-api.ts` | 12 / 0 | 确定性复盘 API 兼容 |
| Phase 0.1 API `verify-v210-phase01-api.ts` | 11 / 0 | fact-chain、完整性、权限 |
| Phase 1.0 API `verify-v210-phase1-api.ts` | 14 / 0 | 真实 AI 复盘、权限、幂等 |
| 单元测试 `npm run test:unit` | 26 / 0 | 原有评分/覆盖/公式 |
| 独立 ESLint | **NOT TESTED** | 项目没有 `lint` script；`next build` 内部 Lint 阶段通过，但未单独执行 ESLint |

累计：Phase 1.1 服务 34 + API 17 + Phase 0/0.1/1.0 回归 121 + 既有 API 37 + 单元 26 = 235 项检查通过；这是测试项计数，不是独立测试用例总数。

### 12.2 Phase 1.1 服务层覆盖（34 项）

- 真实基线稳定：15 任务 / 20 调用 / 20 证据 / 11 假设；
- 来源快照指纹 64 位并校验；
- 基线可重复；
- exact / overlapping / similar / unknown 分类；
- 重复调用映射为 strategyId；
- 去重计划 13 任务 / 14 调用；
- 相似查询/未知重复不自动删除；
- 7 类场景的确定性生成；
- observed/planned/estimated/unknown 状态；
- 确定性复盘不能作为来源；
- 场景幂等；
- 合法输出解析与事实校验；
- 恶意输出：虚构 taskId、evidenceId、工具、数字、ROI、改决策、未覆盖假设；
- 引擎成功持久化；
- 同输入幂等；
- force 新版本、旧版本保留；
- 旧版本读取；
- 非法 JSON 失败审计与 raw 保留；
- 失败重试不覆盖旧失败；
- 并发 force 只调用一次；
- 历史任务/证据/决策不变。

### 12.3 Phase 1.1 API 覆盖（17 项）

- 登录、切换深圳；
- 未登录 401；
- 场景列表（4 个真实场景、基线指纹）；
- 场景详情；
- 工具清单（14 个真实工具）；
- 分析详情（completed/ok/structuredResult/4 个版本）；
- 比较结果 `potentially_improved`；
- 按 version 读取；
- 非法 version 400/422（实际 422）；
- 默认分析幂等（`duplicate=true`，不调用模型）；
- 创建场景与同输入幂等；
- 非法场景类型 400/422；
- 确定性复盘来源拒绝；
- 跨任务读取/分析 403/404。

测试临时场景/分析已清理；真实任务的 4 个场景、9 个分析仍保留。

---

## 13. 真实模型验收

### 13.1 模型配置

| 项目 | 值 |
|---|---|
| 配置 ID | `cmxmpva0h0007ez08wjo8vo65` |
| 模型 | DeepSeek Chat |
| 模型标识 | `deepseek-chat` |
| Provider host | `api.deepseek.com` |
| 协议 | `openai_chat_completions` |
| 数据库 maxTokens | 4,096 |
| 引擎输出范围 | 8,192–12,000 |
| 真实任务 | `cmxmyf0pz0002ez4gtlbawgo7` |
| 任务预算 | maxInputTokens=80,000；maxToolCalls=28；maxMinutes=6 |

### 13.2 四个成功分析

| 场景 | scenarioId | 成功 analysisId | 版本 | 结果 | Input / Output tokens | Latency |
|---|---|---|---|---:|---|---:|---:|
| `investigation_order` | `cmxn1ptf20001ezr8g0nca4jq` | `cmxn1wtlr0001ezmsm3vcwx40` | v4 | `potentially_improved` | 22,844 / 6,256 | 24,576 ms |
| `duplicate_elimination` | `cmxn1ptk30003ezr8z9bj9jsk` | `cmxn1zo2b0001ez0snnzqiq93` | v1 | `potentially_improved` | 22,190 / 5,863 | 16,526 ms |
| `evidence_gap`（通用） | `cmxn1ptl80005ezr86dun62de` | `cmxn21vyx0001ezv485drcbh0` | v3 | `potentially_improved` | 22,018 / 5,371 | 11,718 ms |
| `evidence_gap`（数据不足） | `cmxn23da50001ezc02kzjvjew` | `cmxn23k8r0001ez0gah5j19yv` | v1 | **`insufficient_information`** | 22,074 / 6,198 | 13,387 ms |

四个成功的总消耗：**89,126 input / 23,688 output tokens；66,207 ms**。

### 13.3 规范要求的三类场景结论

**1）调查顺序调整**

- 成功版本把数据基线与未覆盖假设相关任务前移，把综合任务后移；
- 未移除重复调用、未新增任务；
- 模型明确写“基线 15 任务、20 次调用全部成功，最终决策 further_investigation；6 次可移除完全重复调用、5 个未覆盖假设、3 条未解决证据”；
- 结论 `potentially_improved`，不是 `improved`；
- 说明顺序优势只是计划层，未执行、未验证。

**2）重复调查消除**

- 替代计划移除 6 次完全重复调用；
- 计划任务 13、计划工具调用 14；
- 模型摘要明确承认“未执行，无法证明证据质量/决策支持改善”；
- 结论 `potentially_improved`；
- 历史决策保持 `further_investigation`。

**3）数据不足**

- 场景 `cmxn23da50001ezc02kzjvjew`，标题“数据不足：关键指标无法验证”；
- 通过 assumptions/constraints 明确要求：关键指标未知时选择 `insufficient_information`；
- 模型结论 `insufficient_information`；
- 明确说明时效、空间覆盖、来源可信度均为 unknown，新增任务信息增益未知，不能声称更好。

### 13.4 失败审计版本

| analysisId | 场景/版本 | 状态 | 失败原因 |
|---|---|---|---|
| `cmxn1qbgt0001ez3cfzqqmtpl` | order v1 | `validation_failed` | 模型使用 `fact`/`note` 等自然字段名，`SCHEMA_INVALID` |
| `cmxn1tna50001ezn4j0yu6n7o` | order v2 | `validation_failed` | 提示词过长，输出在 8192 token 截断，`INVALID_JSON` |
| `cmxn1v2f40001ezgcm6rp0soe` | order v3 | `validation_failed` | `simulated_outcomes.confidence=unknown`，当时枚举不接受 |
| `cmxn207430001ez0st2bcixr6` | gap v1 | `validation_failed` | `ALT_GAP_1` 被当作未知 taskId；复合工具字符串被当作未知工具 |
| `cmxn2172q0001ezr4qpgccwgn` | gap v2 | `validation_failed` | `recommendations.1.proposedTool` 超过 80 字符 |

5 个失败版本均保留了 `rawModelOutput` 和 `validationErrors`，没有被后续成功版本覆盖。失败原因反映的是协议/提示词/校验器迭代，而不是用 Mock 掩盖真实失败。

### 13.5 真实调用总量

9 次真实模型尝试合计：

```text
input:   201,793 tokens
output:   56,432 tokens
latency: 179,134 ms
```

其中 4 次成功、5 次失败；失败 attempt 也计入真实消耗，不能从审计中抹掉。

### 13.6 模拟结果边界

四个成功输出均：

- `alternative_plan.planningStatus = planned_not_executed`；
- 未生成真实 `AgentEvidence`；
- 未创建真实 `StrategyTask`；
- 未修改 `AgentDecision` / `DecisionRevision`；
- 对 `deterministic_projection` 给出 warning，要求人工确认它是否真的来自确定性计算；
- 没有 ROI、收入或精确节省百分比。

---

## 14. Token 与成本

### 14.1 成功分析

| analysisId | Input | Output | Latency |
|---|---:|---:|---:|
| `cmxn1wtlr0001ezmsm3vcwx40` | 22,844 | 6,256 | 24,576 ms |
| `cmxn1zo2b0001ez0snnzqiq93` | 22,190 | 5,863 | 16,526 ms |
| `cmxn21vyx0001ezv485drcbh0` | 22,018 | 5,371 | 11,718 ms |
| `cmxn23k8r0001ez0gah5j19yv` | 22,074 | 6,198 | 13,387 ms |
| **合计** | **89,126** | **23,688** | **66,207 ms** |

### 14.2 全部真实尝试

| 类别 | 次数 | Input | Output | Latency |
|---|---:|---:|---:|---:|
| 成功 | 4 | 89,126 | 23,688 | 66,207 ms |
| 失败审计 | 5 | 112,667 | 32,744 | 112,927 ms |
| **合计** | **9** | **201,793** | **56,432** | **179,134 ms** |

### 14.3 输出上限问题

- 数据库模型配置 `maxTokens=4096`；
- Phase 1.1 引擎对反事实分析使用 `max(8192, 配置值)`，上限 12000；
- DeepSeek 单次输出在 8192 截断，曾导致 JSON 不完整；
- 目前通过压缩提示词和归一化规避，成功输出 5,371–6,256 tokens；
- “8192–12000 是否为最终产品口径”尚未确认；
- 不应在不确认的情况下修改普通任务模型配置或默认模型。

---

## 15. 已知限制

### 15.1 真实模型覆盖不完整

- 规范要求的 3 类场景已真实验收：调查顺序、重复消除、数据不足；
- 额外完成了 1 个通用证据缺口场景；
- `hypothesis_validation`、`investigation_scope`、`tool_selection`、`strategy_branch` 只有服务层/确定性测试，没有真实模型成功输出；
- 因此不能声称“7 类场景全部真实模型 PASS”。

### 15.2 场景/分支表达有限

- `strategy_branch` 只有两个分支；
- 替代计划只有一条 `tasks` 主路径，两个分支的差异在 `branches` 中；
- 不支持分支级预算、分支级依赖图和多路径叠加；
- `investigation_scope` 的新增任务固定为 `ALT_SCOPE_1`；
- `evidence_gap` 的新增任务固定为 `ALT_GAP_1`；
- 工具替换只覆盖 `get_city_facilities` / `get_city_pois` → `get_city_statistics` 的确定性映射。

### 15.3 版本链

- `CounterfactualAnalysis` 通过 `version` 递增，旧成功版本并列保留；
- 没有 `supersedesId` 字段，不能像 Phase 1.0 `StrategyReflection` 那样显式标记“哪个成功版本被哪个版本替代”；
- 读取方必须按 `version` / `createdAt` 判断最新；
- 失败版本也占用版本号，前端展示应区分成功与失败。

### 15.4 取消与重试

- 失败重试已测试：新 attempt、不覆盖旧失败；
- 模型调用有超时上限；
- 但 Phase 1.1 没有实现用户主动取消分析的服务层入口，也没有把 `cancelled` 状态写入引擎；
- 取消/重试回归只覆盖了既有任务取消逻辑，不是反事实引擎的完整取消测试。

### 15.5 API 错误码

- 参数/来源校验错误实际返回 422；
- 测试按 400/422 接受；
- 如果规范要求固定 400，需要统一错误映射并补测试。

### 15.6 迁移命名与漂移

- 迁移目录使用 Prisma 自动时间戳 `20261214085616_...`，不是规范示例的 `0022_...`；
- 本地库存在 schema/数据库默认值漂移；
- 禁止再次随意 `prisma migrate dev`；
- 生产迁移未执行。

### 15.7 无前端

- 本阶段没有新增反事实工作台 UI；
- 当前只有 API 和持久化结果；
- 规范要求“前端明确区分三类信息”，本轮未实现/未测试可视化。

### 15.8 历史建议字段

- 分析 Schema 已支持 `recommendationId`、`title`、`currentProblem`、`estimationStatus` 和 `critical` 优先级；
- 4 个已成功真实分析产生于字段扩展前，其 `structuredResult` 中可能没有这些新增字段；
- 没有回填历史分析，避免改写审计快照；
- 新分析会通过归一化补齐这些字段。

### 15.9 单一真实任务

- 真实验收只覆盖任务 `cmxmyf0pz0002ez4gtlbawgo7` / 深圳；
- 没有多任务、多城市、无模型配置任务、历史 legacy 任务的真实反事实验收；
- 跨城市/跨任务权限由服务测试和 API 测试覆盖，真实模型未逐项重跑。

### 15.10 `improved` 未被真实模型产生

- 确定性规则允许 `duplicate_elimination` 在满足“只移除完全重复、不扩大范围、不超预算、无新增任务”时进入 `improved` 允许集合；
- 真实模型仍选择 `potentially_improved`；
- 因此 `improved` 分支只有单元/服务测试，没有真实模型样本。

---

## 16. 尚未完成的功能

- 前端反事实工作台 / 三类信息可视化；
- 用户主动取消反事实分析；
- 7 类场景全部真实模型验收；
- 任意多分支策略树、分支预算；
- 建议工作流表（`CounterfactualRecommendation`）与人工批准状态机；
- 生产数据库迁移；
- 跨任务/多城市批量反事实；
- Git 提交与 push；
- Phase 1.2 及后续阶段。

---

## 17. PASS / PARTIAL / BLOCKED / NOT TESTED 汇总

| 能力 | 状态 | 依据 |
|---|---|---|
| 开发前代码/工作区审计 | **PASS** | 读取真实代码与数据库；HEAD/迁移/工作区已记录 |
| 数据模型 | **PASS** | 两个 Prisma 模型、关系、索引、唯一约束 |
| 本地迁移 | **PASS** | 纯 additive；22 个已应用；备份与 SHA256 已核验 |
| 场景管理 | **PASS** | 创建/列表/详情/来源校验/幂等；真实 4 场景 |
| 确定性替代计划 | **PASS** | 7 类场景；服务测试覆盖 |
| 10 维比较 | **PASS** | Schema 强制 10 维；allowedResults 规则 |
| 确定性指标/重复识别 | **PASS** | 真实 15/20/20/11；exact 7 对；6 次可移除 |
| 任务 ID 口径修复 | **PASS** | 13 任务 / 14 调用；S3b/S3c 断言 |
| AI Schema/Prompt | **PASS** | 真实模型成功输出；Q1–Q8、10 维、not_changed |
| 事实校验 | **PASS** | 4 个成功输出离线复验 `true`；恶意输出测试 |
| 引擎幂等/版本/失败审计 | **PASS** | force、旧版本、失败 raw、并发 4→1 |
| API | **PASS** | 17/17；鉴权、城市、幂等、版本、工具 |
| 历史保护 | **PASS** | 前后 15/20/1 不变；未写真实表 |
| 真实模型 3 类规范场景 | **PASS** | order、duplicate、data insufficient 均成功 |
| 真实模型 7 类全覆盖 | **PARTIAL** | 4 类只有确定性/服务测试 |
| `improved` 真实样本 | **PARTIAL** | 规则允许，但真实模型未产生 |
| 用户取消 | **NOT TESTED** | 无引擎取消入口 |
| 独立 ESLint | **NOT TESTED** | 无 lint script；build 内 Lint 通过 |
| 前端/UI | **NOT TESTED** | 本阶段未实现 |
| 生产迁移 | **BLOCKED（按约束）** | 明确禁止；本地库存在漂移 |
| Git 提交/push | **BLOCKED（按约束）** | 明确禁止 |

---

## 18. 最终回答

### 18.1 是否真正实现反事实分析？

**是。** 不是 Mock：真实 DeepSeek Chat 在真实任务上完成 4 个成功分析，输出包含 observed facts、assumptions、alternative plan、10 维比较、模拟结果、Q1–Q8 和 recommendations，并全部持久化到 `CounterfactualAnalysis`。

### 18.2 是否能够区分事实与模拟？

**是，当前实现有三层区分：**

1. 数据结构：`observed_facts` / `counterfactual_assumptions` / `simulated_outcomes` 分离；
2. 指标状态：`observed` / `planned` / `estimated` / `unknown`；
3. 校验器：拒绝 observed 写成假设、planned 写成 observed、模拟写成执行、unknown 写成确定。

但这是启发式校验，不是形式化证明；复杂自然语言仍可能绕过措辞规则，因此只能声明“当前测试和真实输出未发现混写”，不能声明“数学上不可能混写”。

### 18.3 是否存在模拟结果污染真实数据的风险？

**当前未发现污染，风险受控但非零。**

- 代码只写 `CounterfactualScenario` / `CounterfactualAnalysis`；
- 测试前后历史表行数不变；
- Validator 拒绝伪造证据/改写决策；
- 真实模型未生成 `AgentEvidence` 或真实 `StrategyTask`。

残余风险来自未来的代码改动、Validator 规则遗漏、或有人绕过 API 直接写库；这些不在当前实现能证明的范围内。

### 18.4 是否可以进入 Phase 1.2？

**可以进入 Phase 1.2 的后端集成评估，但 Phase 1.1 只能标记 PARTIAL，不能标记全量 PASS。**

进入前必须先确认：

1. 8192–12000 输出上限是否作为产品口径；
2. 是否要求 7 类场景全部真实模型验收；
3. 本地迁移漂移和生产迁移策略；
4. 是否要求 API 参数错误统一为 400；
5. 是否要求反事实取消入口和前端可视化。

如果 Phase 1.2 依赖“7 类真实模型全覆盖 / 取消 / 前端 / 生产迁移”，则当前还不满足，应先补齐再进入。

---

## 19. 交付物与复现命令

### 19.1 主要交付物

```text
docs/v210-phase1-1-counterfactual-report.md
prisma/migrations/20261214085616_v210_phase11_counterfactual/migration.sql
src/lib/agent/counterfactual/
src/app/api/agent/tasks/[id]/counterfactual/
scripts/verify-v210-phase1-1-services.ts
scripts/verify-v210-phase1-1-api.ts
```

### 19.2 复现命令

```powershell
cd G:\ChargeMind
npx prisma validate
npx tsc --noEmit
npm run build

# 服务层（真实 PostgreSQL；模型调用为注入；测试后清理）
npx tsx --env-file=.env scripts/verify-v210-phase1-1-services.ts

# 启动生产构建后运行 HTTP 验收
npm start
npx tsx --env-file=.env scripts/verify-v210-phase1-1-api.ts

# Phase 0 / 0.1 / 1.0 回归
npx tsx --env-file=.env scripts/verify-v210-phase0.ts
npx tsx --env-file=.env scripts/verify-v210-model-association.ts
npx tsx --env-file=.env scripts/verify-v210-phase01.ts
npx tsx --env-file=.env scripts/verify-v210-phase1-engine.ts
npx tsx --env-file=.env scripts/verify-v210-api.ts
npx tsx --env-file=.env scripts/verify-v210-phase01-api.ts
npx tsx --env-file=.env scripts/verify-v210-phase1-api.ts
npm run test:unit
```

### 19.3 恢复备份

```powershell
pg_restore -h 127.0.0.1 -p 55432 -U postgres -d chargemind `
  --clean --if-exists `
  "G:\ChargeMind\.local\backups\v210-phase11-before-20261214-165221.dump"
```

恢复前必须确认目标库、备份 SHA256 和当前连接；不要在未确认时执行。

---

## 20. 停止状态

Phase 1.1 到此停止。

- 未创建 Phase 1.1 commit；
- 未 push；
- 未进入 Phase 1.2；
- 未覆盖 4 个用户 V2.9 文档；
- 未修改历史 AgentTask / StrategyPlan / StrategyTask / AgentToolCall / AgentEvidence / 假设关系 / AgentDecision / DecisionRevision / 已完成 StrategyReflection；
- 4 个真实场景、9 个分析版本保留在真实任务上，作为验收与失败审计证据；
- 本地 production build 已重启（`next start -p 3000`），仅用于验收，不是 Git 操作。

HEAD 仍为 `5dc7dcb`。
