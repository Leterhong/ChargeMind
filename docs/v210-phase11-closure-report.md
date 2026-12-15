# ChargeMind V2.10 Phase 1.1 Closure 核验与修复报告

> 范围：V2.10 Phase 1.1 Closure（A1 失败重试 / 唯一约束、A2 Token 预算治理、A3 取消与超时）。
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
> 用户任务文本中写的基线 HEAD：
>
> `5dc7dcb`
>
> ；与实际仓库 HEAD 不一致，本报告按真实 HEAD 记录。
> 本阶段不提交 Git、不 push、不执行生产迁移、不调用真实模型。

## 0. 结论摘要

**Phase A 安全门槛：PASS（关键项全部通过）。**



| 项目                   | 结果                                        |
| -------------------- | ----------------------------------------- |
| A1 失败重试与唯一约束         | PASS（19 项 Closure 测试中的 A1 全部通过）           |
| A2 Token 预算治理        | PASS（2048/4096/8192/12000 向下取小；512 调用前拒绝） |
| A3 取消与超时             | PASS（主动取消、重复取消、取消后禁止成功写入、超时记为 failed）     |
| Phase 1.0 回归         | PASS（引擎 24/24；API 14/14）                  |
| Phase 1.1 回归         | PASS（服务 34/34；API 17/17）                  |
| Phase 0 / 0.1 回归     | PASS（Phase 0 53/53；Phase 0.1 API 11/11）   |
| Phase 1.1 Closure 专项 | PASS（19/19）                               |
| 数据库变更                | PASS（已审查 SQL，已应用到本地开发库；未做生产迁移）            |
| Git 工作区保护            | PASS（4 个既有 V2.9 文档未被本阶段写入、覆盖或暂存）          |

**总体状态：PASS（安全门槛）/ PARTIAL（生产化）。**

Closure 的关键安全问题已经关闭，可以进入 Phase B；但真实模型验证按用户要求未自动运行，生产迁移与生产部署未执行，属于阶段性限制而不是 Closure 失败。

## 1. 开发前真实 Git / 数据库审计

### 1.1 Git



| 项目       | 实际值                                                                                |
| -------- | ---------------------------------------------------------------------------------- |
| 分支       | `main`                                                                             |
| HEAD     | `5991cf3 feat(v2.10): complete AI reflection and counterfactual strategy analysis` |
| 用户文本中的基线 | `5dc7dcb`（与真实 HEAD 不一致）                                                            |
| 本阶段提交    | 无                                                                                  |
| 本阶段 push | 无                                                                                  |
| 本地数据库    | PostgreSQL `127.0.0.1:55432/chargemind`                                            |
| 开工时迁移数   | 22（Phase 1.1 原有）                                                                   |
| 本阶段应用后   | 23（Closure 迁移）                                                                     |

开工时工作区已有未提交的 Phase 1.0/1.1 变更；本阶段没有回滚、重写或覆盖用户已有修改。4 个 V2.9 文档在开工前已经是 `modified`：



```
docs/v29-phase1-audit.md
docs/v29-phase1-progress.md
docs/v29-phase2-1-progress.md
docs/v29-phase2-audit.md
```

这 4 个文档在本阶段**未被写入、未被覆盖、未被暂存**，不计入 Closure 变更。

### 1.2 审计过的真实代码



* `CounterfactualScenario`、`CounterfactualAnalysis` 的 Prisma 模型与迁移；

* `CounterfactualAnalysis.inputFingerprint`、`version`、`attempt`；

* `@@unique([scenarioId, inputFingerprint])`、`@@unique([scenarioId, version])`；

* `counterfactual-engine.ts` 的 `prepareAnalysis`、`persistSuccess`、`markFailed`；

* Phase 1.0 `reflection-engine.ts` 与 Phase 1.1 `counterfactual-engine.ts` 的模型调用参数；

* 模型配置读取与 `maxTokens`、`timeoutMs`；

* 取消 API、任务 / 城市权限、运行中状态；

* 现有 Phase 1.0/1.1/0 验收脚本与真实数据库行数。

## 2. A1：失败重试与唯一约束

### 2.1 审计发现的真实缺陷

原实现存在以下问题：



1. `CounterfactualAnalysis.inputFingerprint` 上有唯一约束；

2. 失败重试或 `forceNewVersion` 时，引擎会写入新的 `inputFingerprint`（使用 `randomUUID()`/ 随机值）来绕过唯一约束；

3. 这会使 “同一确定性输入的指纹” 失去稳定性，无法从指纹判断两次分析是否同一输入；

4. 该做法属于任务明确禁止的 “通过修改 fingerprint、拼接随机数掩盖唯一约束问题”。

### 2.2 修复设计

采用显式的 attempt/version 机制，而不是继续操作 fingerprint：



```
scenarioId + inputFingerprint   → 同一确定性输入的稳定标识（不再唯一）
scenarioId + attempt            → 场景内第几次真实尝试（唯一）
scenarioId + version            → 展示/历史版本号（唯一）
```



* `inputFingerprint` 对同一场景、同一基线、同一替代计划、同一 prompt 版本保持稳定；

* 失败重试创建新的 `attempt` 和新的 `version`；

* `forceNewVersion` 也创建新的 attempt/version，不修改 fingerprint；

* 旧失败记录、旧成功版本全部保留，不覆盖；

* 普通请求优先复用同一 fingerprint 的最近 `completed` 版本；

* 场景行使用 `SELECT ... FOR UPDATE` 锁定，避免并发创建多个 running attempt。

### 2.3 唯一约束迁移

迁移：



```
prisma/migrations/20261214182500_v210_phase11_closure_attempt/migration.sql
```

变更：



* 删除旧的 `CounterfactualAnalysis_scenarioId_inputFingerprint_key`；

* 保留 `CounterfactualAnalysis_scenarioId_version_key`；

* 新增 `CounterfactualAnalysis_scenarioId_attempt_key`；

* 为 `inputFingerprint` 保留普通索引；

* 旧行回填 `attempt = version`。

迁移为 additive / 可控变更；先在本地开发库执行，未触碰生产库。

### 2.4 A1 验收结果

专项脚本：`scripts/verify-v210-phase11-closure.ts`



| 测试                                                       | 结果   |
| -------------------------------------------------------- | ---- |
| 第一次失败创建 attempt=1/version=1                              | PASS |
| 同输入失败后第二次重试创建 attempt=2/version=2                        | PASS |
| 重试不改变 inputFingerprint                                   | PASS |
| 第一次失败记录完整保留                                              | PASS |
| 普通同输入请求复用成功版本，不重复调用模型                                    | PASS |
| `forceNewVersion` 创建 attempt=3/version=3，fingerprint 仍稳定 | PASS |
| 4 个并发 force 只产生 1 次模型调用和 1 个新 attempt                    | PASS |
| 不同场景输入产生不同 fingerprint，attempt 从 1 开始                    | PASS |
| 旧成功 / 失败版本并行保留，未被覆盖                                      | PASS |

专项结果：**19 passed, 0 failed**（A1/A2/A3 合计）。

### 2.5 任务问题的直接回答



1. **第一次分析失败后，第二次重试能否创建新分析记录？**

   能。第二次创建新的 `attempt` 和 `version`，旧失败记录保留。

2. **inputFingerprint 不变时如何处理唯一约束？**

   `inputFingerprint` 不再是唯一键；唯一性由 `[scenarioId, attempt]` 和 `[scenarioId, version]` 分别承担。

3. **普通请求是否错误复用失败记录？**

   不会。普通请求只复用 `status=completed` 的同 fingerprint 版本；失败记录不会被当成成功结果复用。

4. **forceNewVersion 是否会重复调用模型？**

   会按设计新建 attempt/version 并调用一次模型；并发 force 由场景行锁和 running 检查收敛，专项测试 4 个并发只产生 1 次调用。

5. **并发请求是否可能重复消耗模型 Token？**

   同一场景的并发 force 被锁与 running 检查拦截；专项测试通过。不同场景属于独立预算，不做跨场景合并。

6. **失败版本是否永久保留？**

   是。失败记录保留，包含 raw 输出、错误、Token 与延迟字段；测试确认旧失败记录存在。

7. **旧成功版本是否被覆盖？**

   不会。旧版本只保留，不删除、不覆盖；force 产生新版本，旧版本仍可按 version 读取。

## 3. A2：Token 预算治理

### 3.1 修复内容

新增 `src/lib/ai-agent/token-budget.ts`，明确区分：



* `modelMaxTokens`：用户模型配置的硬上限；

* `stageRequestedTokens`：当前阶段希望的输出预算（Phase 1.0/1.1 当前请求 8192）；

* `stageMinimumTokens`：阶段最低可解析预算（当前 1024）；

* `effectiveMaxTokens = min(modelMaxTokens, stageRequestedTokens)`；

* 如果 `effectiveMaxTokens < stageMinimumTokens`，**调用模型前**直接抛出 `MODEL_OUTPUT_BUDGET_TOO_LOW`。

关键原则：



* 只向下取小，绝不把用户配置的 4096 抬高到 8192/12000；

* 配置不足时明确返回错误，不暗中突破；

* 不通过自动重试消耗额外 Token；

* Phase 1.0 与 Phase 1.1 引擎都改用该 helper；

* 普通调查任务（非复盘 / 反事实）的模型参数未被本阶段修改。

### 3.2 配置测试



| 模型配置 maxTokens | 阶段请求 | 有效输出  | 结果                                 |
| -------------- | ---- | ----- | ---------------------------------- |
| 2048           | 8192 | 2048  | PASS，受限                            |
| 4096           | 8192 | 4096  | PASS，受限                            |
| 8192           | 8192 | 8192  | PASS，不受限                           |
| 12000          | 8192 | 8192  | PASS，不抬高                           |
| 512            | 8192 | 调用前拒绝 | PASS，`MODEL_OUTPUT_BUDGET_TOO_LOW` |

专项测试确认：4096 配置下成功结果会记录 `OUTPUT_BUDGET_LIMITED` 类警告，而不是悄悄提升到 8192。

## 4. A3：取消与超时

### 4.1 实现



* 反事实分析支持 `running` 状态；

* 新增 `cancelCounterfactualAnalysis`；

* 新增取消 API：



```
POST /api/agent/tasks/[id]/counterfactual/[scenarioId]/analysis/[analysisId]/cancel
```



* 取消要求 `requireAdmin` + 当前城市；

* 取消写 `status=cancelled`、`validationStatus=cancelled`、`finishedAt` 和审计原因；

* 取消后模型返回不得写入成功结果（`persistSuccess` 检查 running 条件）；

* 重复取消幂等；

* 模型超时仍记为 `failed` / `error`，不伪装成用户取消；

* 并发取消由数据库条件更新收敛。

### 4.2 验收



| 测试                      | 结果   |
| ----------------------- | ---- |
| 主动取消写 cancelled 状态和审计原因 | PASS |
| 并发 / 重复取消幂等             | PASS |
| 取消后模型返回禁止写入成功结果         | PASS |
| 模型超时记为 failed，不伪装成用户取消  | PASS |

专项结果：A3 全部 PASS，包含在 19/19 Closure 中。

## 5. Phase A 回归结果



| 套件            | 命令                                                                 | 结果                   |
| ------------- | ------------------------------------------------------------------ | -------------------- |
| Closure 专项    | `npx tsx --env-file=.env scripts/verify-v210-phase11-closure.ts`   | 19 passed / 0 failed |
| Phase 1.1 服务  | `npx tsx --env-file=.env scripts/verify-v210-phase1-1-services.ts` | 34 passed / 0 failed |
| Phase 1.0 引擎  | `npx tsx --env-file=.env scripts/verify-v210-phase1-engine.ts`     | 24 passed / 0 failed |
| Phase 0       | `npx tsx --env-file=.env scripts/verify-v210-phase0.ts`            | 53 passed / 0 failed |
| Phase 1.1 API | `npx tsx --env-file=.env scripts/verify-v210-phase1-1-api.ts`      | 17 passed / 0 failed |
| Phase 1.0 API | `npx tsx --env-file=.env scripts/verify-v210-phase1-api.ts`        | 14 passed / 0 failed |
| Phase 0.1 API | `npx tsx --env-file=.env scripts/verify-v210-phase01-api.ts`       | 11 passed / 0 failed |

说明：



* 上述测试没有调用真实模型；Phase 1.0/1.1 模型测试使用注入 chat，不消耗用户 Token；

* Phase 1.1 API 测试使用已经存在的真实分析，不重复调用模型；

* 所有测试都连接真实本地 PostgreSQL。

## 6. 数据库变更与保护

### 6.1 迁移

Phase A 仅新增：



```
20261214182500_v210_phase11_closure_attempt
```

执行前已审查 SQL，未使用未经审查的 `prisma migrate dev`。本库存在历史 schema/default drift，禁止直接执行自动生成的破坏性 diff。

### 6.2 备份

Closure 前备份：



```
G:\ChargeMind\.local\backups\v210-phase11-closure-before-20261214-181505.dump
大小：3,925,831 bytes
SHA256：9084B53E0E4A47FCBB2317B0D455E6F15A7F7CD443810F9D1414354A339E55B3
```

该备份早于 Phase 1.1 Closure 迁移与后续 Phase 1.2 迁移，可作为回退点。

### 6.3 Git 工作区保护



* 4 个 V2.9 文档保持原 `modified` 状态；

* 本阶段没有 `git add`、`git commit`、`git push`；

* 没有 reset/checkout/ 覆盖用户已有文件；

* 没有执行生产数据库迁移。

## 7. 已知限制与风险



| 项目                 | 状态               | 说明                         |
| ------------------ | ---------------- | -------------------------- |
| 生产数据库迁移            | NOT TESTED / 未执行 | 按要求仅本地开发库                  |
| 生产部署               | NOT TESTED / 未执行 | 未部署外部生产环境                  |
| 真实模型验收             | NOT TESTED       | 按用户要求不自动调用；本阶段使用注入模型测试     |
| Git 提交 /push       | 未执行              | 任务前部最高优先级要求 “不提交、不 push”   |
| 用户文本 HEAD 与实际 HEAD | 不一致              | 实际为 `5991cf3`，不是 `5dc7dcb` |
| 旧 Phase 1.1 报告     | 未改写              | 作为历史文档保留；本报告记录当前真实状态       |

## 8. 门槛结论

Phase A 的 A1/A2/A3 关键问题全部 PASS，Phase 1.0/1.1 回归通过，未发现仍会阻塞 Phase B 的 P0/P1 缺陷。

**允许进入 Phase B。**