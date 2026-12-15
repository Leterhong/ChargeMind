# ChargeMind V2.10 Phase 1.2 — 策略执行与结果学习引擎交付报告

> 阶段：
>
> `Strategy Execution & Outcome Learning Engine`
> 项目根：
>
> `G:\ChargeMind`
>
> 　分支：
>
> `main`
> 报告日期：2026-12-14
> 开工时真实 HEAD：
>
> `5991cf3 feat(v2.10): complete AI reflection and counterfactual strategy analysis`
> 用户文本中的基线 HEAD：
>
> `5dc7dcb`
>
> （与实际不一致）
> 本阶段不调用真实模型、不调用真实策略执行、不做生产迁移、不提交 Git。

## 0. 结论摘要

Phase 1.2 的**后端实现、数据模型、审批、执行计划、执行引擎、结果 / 效果 / 经验服务、API 和本地验收**已完成；Phase A Closure 已通过门槛，Phase B 在此基础上实现。



| 维度                      | 状态                                          |
| ----------------------- | ------------------------------------------- |
| Phase A Closure 门槛      | **PASS**（19/19 专项；关键回归通过）                   |
| Phase 1.2 审批机制          | **PASS（本地 PostgreSQL + API）**               |
| 执行计划快照                  | **PASS（订单场景 20 步可执行；重复场景 15 步被安全 blocked）** |
| 执行引擎状态 / 并发 / 取消 / 部分成功 | **PASS（注入 toolRunner 验收）**                  |
| 结果、效果、经验服务              | **PASS（本地验收；保守 unknown/candidate）**         |
| Phase 1.2 API           | **PASS（23/23；本地生产构建 HTTP）**                 |
| Phase 1.0 / 1.1 / 0 回归  | **PASS**                                    |
| 真实模型                    | **NOT TESTED（按要求未自动调用；0 Token）**            |
| 真实策略执行（引擎调用真实工具）        | **NOT TESTED（需要真实人工批准；未自动执行）**              |
| 真实只读工具注册表               | **PASS（1 次&#x20;**`get_city_dataset`**）**   |
| 生产部署 / 生产迁移             | **NOT TESTED / 未执行**                        |
| 总体结论                    | **PARTIAL（核心后端 PASS，真实执行验收待人工批准）**          |

**没有把注入执行称为真实执行，也没有把模拟结果称为 observed 真实结果。**

Phase 1.2 的核心闭环代码已经建立，但 “人工批准后在真实任务上跑完整替代策略” 的端到端验收尚未进行，因此不能宣称 Phase 1.2 已达到生产级真实策略执行。

## 1. Git / 环境 / 数据基线



| 项目         | 实际值                                     |
| ---------- | --------------------------------------- |
| 分支         | `main`                                  |
| HEAD       | `5991cf3`                               |
| 本地数据库      | PostgreSQL `127.0.0.1:55432/chargemind` |
| 当前迁移数      | 25                                      |
| 本地生产构建     | `npm run build` PASS                    |
| 本地 HTTP 服务 | `127.0.0.1:3000`，最新构建，health 200        |
| 提交 /push   | 未执行（遵守任务前部 “不提交、不 push” 约束）             |
| 生产迁移       | 未执行                                     |

真实任务与夹具：



* 任务：`cmxmyf0pz0002ez4gtlbawgo7`，城市 `440300`

* Phase 1.0 成功 AI 复盘：`cmxmzl4nq0001ezu01wielkb7`

* 订单场景：`cmxn1ptf20001ezr8g0nca4jq`

* 订单成功分析 v4：`cmxn1wtlr0001ezmsm3vcwx40`

* 重复场景：`cmxn1ptk30003ezr8z9bj9jsk`

* 重复成功分析 v1：`cmxn1zo2b0001ez0snnzqiq93`

## 2. 实现范围

### 2.1 数据模型

新增 6 个独立表，未改写历史调查表：



```
StrategyApproval
StrategyExecution
StrategyExecutionCall
StrategyOutcome
StrategyEffectiveness
StrategyLearningRecord
```

并在 `StrategyExecution` 增加：



```
taskStatusBefore
taskStatusAfter
```

用于记录执行前后的 `AgentTask.status`，只做审计，不改变任务状态。

迁移：



```
prisma/migrations/20261214193000_v210_phase12_execution_learning/migration.sql
prisma/migrations/20261214203000_v210_phase12_task_status_snapshot/migration.sql
```

特点：



* additive-only；

* 未删除或修改历史字段；

* 未执行自动生成的破坏性 drift 清理；

* 已通过 `prisma validate`；

* 已在本地开发库应用，未执行生产迁移。

### 2.2 审批

服务：`src/lib/agent/execution/strategy-approval.ts`

状态：



```
pending / approved / rejected / cancelled / expired
```

审批记录绑定：



* `taskId`、`cityAdcode`、`scenarioId`；

* `analysisId`、`analysisVersion`、`analysisInputFingerprint`；

* `baselineFingerprint`；

* `alternativePlanHash` 与 `alternativePlan` 快照；

* `requestedBy`、`decidedBy`、`decidedAt`、`decisionNote`；

* `executionLimits`；

* `expiresAt`、`createdAt`。

安全行为：



* 只有 `completed` 且 `validationStatus=ok` 的分析可以申请审批；

* 只有 `approved` 的审批可以创建执行；

* 执行创建时再次校验分析版本、fingerprint、基线 fingerprint、替代方案 hash；

* 跨任务、跨城市、跨场景读取 / 执行被拒绝；

* 过期审批不可批准或执行；

* 审批可主动取消；

* 审批 API 只接受 `requireAdmin` 的真实管理员会话；当前系统没有多角色权限系统，AI / 服务身份不能直接调用审批路由。

### 2.3 执行计划

服务：`src/lib/agent/execution/strategy-execution-plan.ts`

从已批准的快照构建**独立执行计划**，不读取当前 AI 输出作为执行依据。

校验：



* 工具必须在真实 `TOOL_DEFS` 注册表；

* 参数必须通过真实 Zod Schema；

* 任务依赖必须存在且无环；

* 移除任务后的悬空依赖会被 blocked；

* `withinOriginalScope=false` 且审批未允许 scope expansion 会被 blocked；

* 工具数量超过审批上限会被 blocked；

* 新增 `ALT_*` 任务没有历史真实参数时直接 blocked，不猜参数。

真实结果：



* 订单 alternative plan：**20 steps，**`executable=true`；

* 重复消除 alternative plan：**15 steps，**`executable=false`；


  * 原因示例：`S9` 依赖被移除的 `S8`，系统标记为依赖不合法；

  * 这是安全 block，没有用临时依赖猜测继续执行。

### 2.4 执行引擎

服务：`src/lib/agent/execution/strategy-execution.ts`

状态：



```
pending / queued / running / partially_completed / completed / failed / cancelled / blocked
```

行为：



* 只执行 `approved` 方案；

* 每次执行绑定 `approvalId`；

* 执行计划与审批快照独立落库；

* 每个步骤写 `StrategyExecutionCall`，保存：


  * 工具、真实参数；

  * 状态、结果摘要、结果数据、证据元数据、来源；

  * 耗时、错误、`isSimulated`；

* 不写历史 `AgentToolCall` / `AgentEvidence` / `StrategyTask`；

* 取消后不再执行后续步骤；

* 如果工具在取消时仍在运行，返回后记录为 `cancelled`，不记录为成功；

* 全失败不生成经验；

* 部分成功保持 `partially_completed`，不伪装成全部成功；

* 并发创建由 `[approvalId, attempt]` 唯一约束和 P2002 回读处理；

* 并发运行由 `running` 条件更新保证只有一个执行者；

* 失败的 attempt 只有在没有成功调用时才允许新 attempt，避免重复已成功工具调用。

### 2.5 结果 / 效果 / 经验

服务：



```
strategy-execution.ts  → StrategyOutcome / StrategyEffectiveness / StrategyLearningRecord
strategy-learning.ts   → 经验列表 / 详情
```

结果区分：



```
observed  → 真实 StrategyExecutionCall 产生的实际调用数、成功数、失败数、耗时
planned   → 批准计划中的计划步骤/工具数
estimated → 不使用
unknown   → 证据产出、假设验证变化、决策支持变化、新风险
```

明确未知：



* `evidenceProduced` 始终 `unknown`，不把工具结果自动冒充 `AgentEvidence`；

* `hypothesisValidationChanges` 始终 `unknown`；

* `decisionSupportChanges` 始终 `unknown`；

* `newRisks` 始终 `unknown`；

* 没有真实执行数据时，效果不会判定为改善。

效果结果：



```
validated_improved / partially_improved / no_measurable_improvement
/ regressed / inconclusive / insufficient_data
```

当前实现：



* 不使用 `validated_improved`（除非确定性真实指标支持，当前没有该条件）；

* 全失败时返回 `insufficient_data`，不返回 “regressed”；

* 取消返回 `inconclusive`；

* 部分成功只允许 `partially_improved` 或更低等级。

经验：



* 只有 `completed` 或 `partially_completed` 且存在实际调用时才生成；

* 取消、blocked、全失败不生成经验；

* 新经验默认 `candidate`；

* `validated_improved` 之外不允许自动进入 `validated`；

* 经验记录城市、业务场景、数据版本、适用 / 不适用条件；

* 当前每条执行最多一条经验（`executionId` 唯一）。

## 3. API

新增路由：



```
GET/POST  /api/agent/tasks/[id]/counterfactual/[scenarioId]/approval
GET       /api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]
POST      /api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]/decision
POST      /api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]/cancel
GET       /api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/[approvalId]/plan
GET/POST  /api/agent/tasks/[id]/counterfactual/[scenarioId]/execution
GET       /api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]
POST      /api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]/run
POST      /api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]/cancel
GET       /api/agent/tasks/[id]/counterfactual/[scenarioId]/execution/[executionId]/outcome
GET       /api/agent/tasks/[id]/learning
GET       /api/agent/tasks/[id]/learning/[learningId]
```

共同约束：



* `requireAdmin` 登录认证；

* 任务级与城市级服务校验；

* Zod 参数校验；

* 写操作审计日志：审批创建 / 决策 / 取消、执行创建 / 运行 / 取消；

* 执行创建和运行具备幂等 / 并发控制；

* 读取接口不做写操作。

## 4. 测试与验收

### 4.1 Phase 1.2 服务测试

命令：



```
npx tsx --env-file=.env scripts/verify-v210-phase12.ts
```

结果：**53 passed, 0 failed**

覆盖：



* pending /rejected/expired /cancelled 审批不能执行；

* 审批幂等、批准绑定；

* 旧版本不能冒充新批准；

* 跨任务 / 跨城市拒绝；

* 未知工具、缺失参数新增任务、超预算、未批准 scope expansion；

* 工具参数 Zod 拒绝非法 `gridM`；

* 订单计划 20 步 executable；

* 注入执行 completed、部分成功、全失败；

* 取消时工具仍在运行，结果记为 cancelled；后续步骤不执行；

* 并发创建只产生一个 execution；并发运行只执行一次；

* 执行审计步骤唯一；

* 实际调用数与计划 / 基线分离；

* 证据产出、假设、决策支持显式 unknown；

* 经验只能 candidate；

* 执行前后任务状态落库；

* 真实只读工具 `get_city_dataset`；

* 历史调查表前后计数不变。

### 4.2 Phase 1.2 API 测试

命令：



```
npx tsx --env-file=.env scripts/verify-v210-phase12-api.ts
```

结果：**23 passed, 0 failed**

覆盖：



* 未登录 401；

* 创建 / 列表 / 详情审批；

* 未审批不能创建执行；

* 拒绝不能创建执行；

* 批准、查询批准计划；

* 创建执行、查询状态；

* 未执行 outcome 为空；

* 取消执行、取消后运行不执行；

* 不可执行计划创建为 blocked，blocked 不调用工具；

* 跨城市审批拒绝；

* 查询策略经验；

* 非法经验 ID；

* 写操作审计日志实际存在。

### 4.3 回归



| 套件                | 命令                                         | 结果     |
| ----------------- | ------------------------------------------ | ------ |
| Phase 1.1 Closure | `scripts/verify-v210-phase11-closure.ts`   | 19 / 0 |
| Phase 1.1 服务      | `scripts/verify-v210-phase1-1-services.ts` | 34 / 0 |
| Phase 1.1 API     | `scripts/verify-v210-phase1-1-api.ts`      | 17 / 0 |
| Phase 1.0 引擎      | `scripts/verify-v210-phase1-engine.ts`     | 24 / 0 |
| Phase 1.0 API     | `scripts/verify-v210-phase1-api.ts`        | 14 / 0 |
| Phase 0           | `scripts/verify-v210-phase0.ts`            | 53 / 0 |
| Phase 0.1 API     | `scripts/verify-v210-phase01-api.ts`       | 11 / 0 |

构建：



```
npm run build  → PASS
```

## 5. B10 测试要求对照



| #  | 要求                  | 结果                                                               |
| -- | ------------------- | ---------------------------------------------------------------- |
| 1  | 未审批方案不能执行           | PASS                                                             |
| 2  | 被拒绝方案不能执行           | PASS                                                             |
| 3  | 旧分析版本不能冒充新批准版本      | PASS                                                             |
| 4  | 跨任务审批拒绝             | PASS                                                             |
| 5  | 跨城市审批拒绝             | PASS                                                             |
| 6  | 无效工具拒绝              | PASS                                                             |
| 7  | 工具参数不合法拒绝           | **PARTIAL**：Zod schema + 真实 runTool 拒绝非法参数；没有用伪造历史调用构造执行计划非法参数夹具 |
| 8  | 超预算拒绝               | PASS                                                             |
| 9  | 并发执行不重复调用           | PASS                                                             |
| 10 | 成功工具调用记录真实结果        | **PARTIAL**：引擎成功记录来自注入 runner；真实只读工具单独调用通过                       |
| 11 | 工具失败保留审计            | PASS（注入失败）                                                       |
| 12 | 部分成功正确显示            | PASS（注入部分成功）                                                     |
| 13 | 取消后不再执行后续工具         | PASS（注入在途取消）                                                     |
| 14 | 实际指标与模拟指标严格区分       | PASS（`isSimulated`、`observed/unknown` 字段；真实引擎执行未跑）               |
| 15 | 未验证经验不能进入 validated | PASS（当前只生成 candidate）                                            |
| 16 | 历史数据前后对比不变          | PASS（服务测试前后计数一致）                                                 |
| 17 | Phase 1.0 回归        | PASS                                                             |
| 18 | Phase 1.1 回归        | PASS                                                             |

## 6. 真实模型 / 真实工具 / Token



| 项目          | 结果                                                 |
| ----------- | -------------------------------------------------- |
| 真实模型调用      | **0 次**                                            |
| 真实模型 Token  | **0**（未配置 / 未调用真实供应商）                              |
| 注入模型测试      | Phase 1.0/1.1 使用注入 chat；Phase 1.2 不依赖模型            |
| 真实工具注册表只读调用 | **1 次** `get_city_dataset`，返回真实 CityDataset 摘要     |
| 真实工具非法参数拒绝  | `analyze_density({gridM:100})` 被真实 Zod 拒绝          |
| 执行引擎真实工具路径  | **NOT TESTED**：未在真实任务上自动执行已批准替代策略                  |
| 执行引擎注入工具路径  | 53 项服务测试中使用注入 `toolRunner`，调用记录 `isSimulated=true` |
| 真实策略执行结果    | **NOT TESTED / 无 observed 真实策略结果**                 |

因此：



* 不能把服务测试中的 completed 写成真实策略执行 completed；

* 不能把注入 evidence 写成 `AgentEvidence`；

* 不能声称已经节省成本、增加收入或提高真实决策准确率。

## 7. 历史数据保护

服务测试在开始和结束分别统计：



```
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
StrategyReflection
CounterfactualAnalysis
CounterfactualScenario
```

结果：**前后计数完全一致**。

Phase 1.2 的数据只写入新增表：



```
StrategyApproval
StrategyExecution
StrategyExecutionCall
StrategyOutcome
StrategyEffectiveness
StrategyLearningRecord
```

未写入历史调查 / 证据 / 决策表；执行引擎不创建 `AgentToolCall` 或 `AgentEvidence`。

## 8. 数据库迁移与备份



| 迁移                                                 | 用途                      | 状态  |
| -------------------------------------------------- | ----------------------- | --- |
| `20261214182500_v210_phase11_closure_attempt`      | Closure attempt/version | 已应用 |
| `20261214193000_v210_phase12_execution_learning`   | Phase 1.2 六表            | 已应用 |
| `20261214203000_v210_phase12_task_status_snapshot` | 执行前后任务状态字段              | 已应用 |

当前：



```
npx prisma validate  → PASS
npx prisma migrate status → 25 migrations, Database schema is up to date
```

Closure 前备份仍可作为回退点：



```
G:\ChargeMind\.local\backups\v210-phase11-closure-before-20261214-181505.dump
SHA256：9084B53E0E4A47FCBB2317B0D455E6F15A7F7CD443810F9D1414354A339E55B3
```

未执行生产数据库迁移；未用未经审查的 `prisma migrate dev`。

## 9. 开发中发现并修复的真实缺陷

### 9.1 执行计划 hash 计算错误

测试首次执行时出现：



```
执行计划快照 hash 不一致，拒绝执行
```

根因：



* `planHash` 原本只对部分字段计算；

* 落库后校验却对包含 `planHash` 自身的完整快照重新计算；

* 因此每次运行必然不一致。

修复：



* 对完整快照（排除 `planHash` 自身）计算 hash；

* 新增 `hashExecutionPlanSnapshot`，执行前按同一规则复算；

* 订单 20 步执行测试通过。

### 9.2 取消在途工具后仍写成功

原循环只在步骤开始前检查取消；若工具调用过程中用户取消，返回后仍会写 `ok`。

修复：



* 工具返回后再次读取执行状态；

* 若已 `cancelled`，写 `cancelled` 调用记录并注明 “结果未计入成功调用”；

* 后续步骤不再执行；

* 取消测试通过。

### 9.3 全失败被误判为 regressed

原逻辑在全部工具失败时返回 `regressed`，这会把 “没有数据” 误读成 “策略变差”。

修复：



* 全部失败返回 `insufficient_data`；

* 全失败不生成经验；

* 测试通过。

### 9.4 并发创建唯一键冲突

两个并发 create 可能同时通过 `findFirst`，其中一个触发 `[approvalId, attempt]` 唯一键错误。

修复：



* 捕获 P2002 并回读已创建执行；

* 返回 `created=false`，不重复调用工具；

* 并发创建测试通过。

## 10. 未完成项与风险



| 项目                   | 状态              | 说明                                  |
| -------------------- | --------------- | ----------------------------------- |
| 真实人工批准后的完整策略执行       | **NOT TESTED**  | 未自动执行；需要用户真实审批与触发                   |
| 真实工具执行引擎路径           | **NOT TESTED**  | 只验证了真实只读工具注册表调用                     |
| 重复消除计划               | **BLOCKED（安全）** | S9/S10 依赖被移除的 S8，计划被 blocked；没有猜测依赖 |
| `validated_improved` | **PARTIAL**     | 当前保守实现不产生；缺少真实完整执行数据                |
| 证据增益 / 假设变化 / 决策变化   | **UNKNOWN**     | 不伪造；执行不改写历史表                        |
| 多角色审批权限              | **PARTIAL**     | 仅 `requireAdmin` 单一管理员；无独立审批人角色系统   |
| 经验人工复核流转             | **PARTIAL**     | 只有 candidate；没有多经验 / 人工审核 API       |
| 真实模型验证               | **NOT TESTED**  | 按要求不自动调用，0 Token                    |
| 生产部署 / 生产迁移          | **NOT TESTED**  | 未执行                                 |
| Git 提交 /push         | **未执行**         | 任务最高优先级约束与末尾停止条件存在冲突，按最高优先级不提交      |

## 11. 阶段结论



* Phase A Closure：**PASS**，允许进入 Phase B；

* Phase B 后端实现：**PASS（本地服务 / API / 构建）**；

* Phase B 真实策略执行验收：**NOT TESTED**，不能宣称生产可用；

* 未进入 Phase 1.3；

* 未执行生产迁移；

* 未提交 Git、未 push。

**最终状态：PARTIAL。**

核心闭环代码已建立，但 “人工审批 → 真实任务执行 → 真实工具结果 → 客观效果验证” 的端到端验收仍需用户主动批准后执行；在此之前，不应把 Phase 1.2 标记为生产完成。