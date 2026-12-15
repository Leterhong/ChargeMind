# ChargeMind V2.9 Phase 1 审计报告：AI 策略决策引擎



* 审计日期：2026-12-14

* 审计范围：AI Agent 页面与接口、需求理解、任务生命周期、工具注册与执行、模型 tool calling、候选 / 证据 / 调查版本、报告生成、前端工作台

* 结论：现有 V2.8 已具备 "真实工具 + 证据 + 可信度 + 报告" 的完整链路，但执行过程是**固定流水线**，缺少显式策略、假设验证、动态调整与结构化风险 / 决策类型。V2.9 在保留既有表与链路的前提下完成了引擎化改造。

## 1. 现状链路（改造前）

### 1.1 入口与页面



| 层    | 位置                                                                   | 现状                                                             |
| ---- | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| 页面   | `src/app/ai-agent/page.tsx`                                          | 渲染 `InvestmentWorkbench`，工作台同时承担需求确认、任务执行展示、候选与报告入口            |
| 工作台  | `src/features/ai-agent/investment-workbench.tsx`                     | 单文件大组件：需求表单、任务列表、计划步骤、工具调用、候选卡片、报告按钮                           |
| 需求理解 | `src/app/api/agent/requirements/understand`、`/api/agent/investigate` | 规则解析 + 可选模型补充；未确认时返回结构化需求与问题，确认后才创建任务                          |
| 任务接口 | `/api/agent/tasks`、`/api/agent/tasks/[id]`                           | 列表与详情；详情包含 plan、toolCalls、evidence、candidates、decision、reports |
| 调查版本 | `src/services/investigation.ts`、`/api/agent/investigations/*`        | 同一投资问题按 revision 递增，保留需求变更、候选生命周期与版本对比                         |

### 1.2 任务生命周期

`startAgentTask`（`src/lib/ai-agent/executor.ts`）：



1. 校验城市、解析 / 归一化需求；

2. 创建或续接 Investigation（revision +1），写入 `AgentTask`（queued）；

3. `setTimeout` 异步执行 `runAgentTask`，HTTP 立即返回 taskId；

4. 有可用模型（`capabilitiesAllowTools`）→ `runModelDrivenTask` 真实 tool calling；

5. 否则走确定性流程：`buildPlan()` 固定 10 步 → 顺序执行工具 → 生成候选 → 汇总决策 → 报告；

6. 取消通过 status 与 `startedAt` 代次校验实现；重试清空候选 / 决策后重跑。

### 1.3 工具与证据



* 工具注册：`src/lib/ai-agent/tools.ts`，14 个工具（数据集、质量、覆盖、密度、竞争、盲区、机会、候选、比较、风险、报告）。

* 每次工具调用写 `AgentToolCall`（参数、结果摘要、来源、耗时、错误）。

* 工具结果写入 `AgentEvidence`（kind/params/summary/algorithmVersion/ 城市），候选、覆盖率、机会评分可回溯到证据 ID。

* 空间分析由 `src/services/spatial-engine-service.ts` 提供真实计算，结果带算法版本与参数。

### 1.4 决策、可信度与报告



* `AgentDecision`：推荐候选、理由、不确定性、证据 ID、固定反向问题、置信度。

* `computeTrust`（`src/lib/ai-agent/trust.ts`）：数据可信度 / 投资决策可信度 / 解释可信度，禁止低质量数据产出高置信度。

* `createAgentReport`（`src/lib/ai-agent/report.ts`）：Markdown 报告 + 章节结构 + 版本链（supersedes），支持 HTML 导出。

* 候选生命周期：`src/services/candidate-lifecycle.ts`，新增 / 持续 / 变化 / 淘汰 / 重新出现，保留历史行。

## 2. 与 V2.9 要求的差距



| 要求        | 改造前现状                                                    | 风险                              |
| --------- | -------------------------------------------------------- | ------------------------------- |
| 策略计划结构化落库 | 只有 `AgentTask.plan` 的步骤 JSON，无目标 / 范围 / 约束 / 停止条件 / 预算字段 | 无法查询、无法审计、无法调整                  |
| 假设验证      | 无假设实体；代表性 / 竞争 / 盲区判断隐含在工具内部                             | "为什么得出这个结论" 不可追溯                |
| 动态调整      | 固定 10 步顺序，覆盖率低也继续算、代表性差也照常推荐                             | 只换工具不换策略，容易放大错误前提               |
| 风险研判      | `counterQuestions` 固定 5 条，风险分散在候选 `risks` 字符串            | 无法逐候选结构化反向质疑，未验证事项不完整           |
| 决策类型      | 只有候选 + 理由 + 置信度                                          | 无法区分 "数据不足 / 需补充调查 / 有条件 / 不推荐" |
| 证据约束      | 决策证据未做服务端归属校验                                            | 存在跨任务 / 跨城市证据混入的可能              |
| 预算        | 仅工具次数 / 模型次数 / 超时                                        | 无轮次、无动态任务上限，预算耗尽时可能留下半成品        |
| 前端呈现      | 只有计划步骤与结论                                                | 看不到假设、调整、风险、决策类型                |
| API       | 无策略 / 假设 / 调整 / 风险 / 决策 / 轨迹接口                           | 前端无法查询，第三方无法复核                  |

## 3. 改造原则（已执行）



1. **不推倒重写**：保留 `AgentTask/AgentToolCall/AgentEvidence/AgentCandidate/AgentDecision/Report/Investigation` 与所有既有 API；新引擎复用同一套工具、证据与报告链路。

2. **策略是数据**：策略计划、策略任务、假设、调整全部落库，字段化、可查询。

3. **服务端强制**：预算、依赖、证据归属、决策类型映射都在服务端；模型不能直接写库，也不能突破预算。

4. **数据不足优先诚实**：H1 被否定立即停止空间调查，返回 `insufficient_data`，不生成候选、不编造收益。

5. **模型可选、可降级**：无模型或模型不可用时引擎仍可完整运行；模型只做风险复核解释，失败不影响确定性结论。

## 4. 目标架构（已实现）



```
用户确认需求
   └─ AgentTask（queued）
        └─ StrategyPlan（目标/范围/约束/重点/停止条件/预算）
             ├─ StrategyTask S1…S10（依赖/优先级/工具/成功标准/停止条件）
             ├─ InvestigationHypothesis H1…H7（验证条件/支持证据/反对证据/结论）
             └─ 执行循环：
                  证据 → 假设判定 → （必要时）插入 S2b/S4b + 记录 StrategyAdjustment
                  → S9 风险研判（逐候选）→ S10 证据驱动决策
             └─ AgentDecision（decisionType/conditions/riskAssessment/nextActions/evidenceIds）
             └─ Report（含策略/假设/调整/风险章节）
```

核心文件：



* `src/services/strategy-engine.ts`：计划生成、执行循环、假设判定、动态调整、风险研判、决策、证据校验、预算控制。

* `src/services/strategy-read.ts`：只读 DTO 与轨迹组装（详情 / 进度 / 假设 / 调整 / 风险 / 决策 / 轨迹）。

* `src/app/api/agent/tasks/[id]/strategy/**`：7 个查询 / 执行接口；`/api/agent/investigations/[id]/strategy` 提供调查级入口。

* `src/features/ai-agent/strategy-panels.tsx`：工作台 5 个面板（策略 / 过程 / 假设 / 风险 / 决策）。

* `prisma/migrations/0014_v29_strategy_engine`：4 张新表 + `AgentDecision` 5 个新字段。

## 5. 风险与遗留



| 项       | 说明                            | 处理                                                      |
| ------- | ----------------------------- | ------------------------------------------------------- |
| 收益 / 回本 | 仍未接入车流、订单、枪数 / 功率 / 价格、建设运营成本 | 决策与报告明确 "空间代理指标"，不输出收益数字；列为未验证事项                        |
| 需求代表性   | POI 来自检索引擎缓存，存在检索中心偏置         | H2 显式验证；偏置时插入 S2b 细格网复核，并把决策降级为 `further_investigation` |
| 竞争口径    | 只有空间重叠，无运营数据                  | H4 + `missing_key_data` 风险项，不把 "站点少" 等同于 "可盈利"          |
| 模型研判    | 仅做解释，不做工具选择                   | Phase 1 保持确定性可复现；Phase 2 可扩展模型提出假设 / 调整建议（仍需服务端校验）      |
| 数据库漂移   | 线上存在历史索引 / 默认值漂移              | 迁移脚本只做新增，不执行 `migrate diff` 的删除语句                       |

## 6. 验收口径



* 正常调查：策略任务全部有终态、工具 / 证据真实、决策类型合法、报告含策略章节。

* 数据不足：`insufficient_data`、0 候选、调查被停止、给出补充数据行动。

* 反向质疑：代表性 low + H2 否定时不得 `recommended`，风险清单含代表性 / 关键数据缺失。

* 动态调整：H2 否定后出现 S2b 并有调整记录与触发证据；候选竞争密集时出现 S4b。

* 异常：预算耗尽任务失败，不生成候选 / 报告；模型配置缺失不影响确定性调查，也不伪造模型调用。

* 证据一致性：决策证据全部属于本任务 / 本城市；跨任务证据被服务端拒绝。

* 回归：V2.5 主链路、取消 / 重试、候选生命周期、空间引擎、单元测试全部通过。