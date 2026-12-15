# ChargeMind V2.9 Phase 2 审计：AI 自主策略推理与动态调查



* 审计日期：2026-12-14

* 审计对象：V2.9 Phase 1 策略引擎、V2.6 模型 Tool Calling、任务 / 证据 / 决策结构、预算与取消机制、AI 工作台

* 说明：本文记录的是 **Phase 2 改造前** 的代码现状；改造结果、迁移、API/UI 与测试见 `docs/v29-phase2-progress.md`。

* 结论：Phase 1 建立了可落库的确定性策略闭环，但模型仍被隔离在策略之外；V2.6 模型路径完全绕过策略计划与假设验证，且 `AgentDecision.decisionType` 未赋值会落到默认 `insufficient_data`。Phase 2 必须先统一结构，再开放模型参与策略。

## 1. 策略生成现状

`src/services/strategy-engine.ts`：



* 策略由 `buildSeeds(requirement)` 纯规则生成：H1–H7 七条假设 + S1–S10 十个任务，依赖 / 优先级 / 成功标准 / 停止条件全部硬编码。

* 计划在 `runStrategyTask` 开始时创建，重试时删除旧计划（级联任务 / 假设 / 调整）。

* S1 先跑 `get_city_dataset` + `get_city_data_quality`；H1 被否定则跳过 S2–S8，进入 `insufficient_data`。

* 动态调整只有两条规则：H2 否定 → S2b（细格网密度复核）；候选半径站点 ≥8 或最近站 <300m → S4b（候选点竞争复核）。

* 决策由 `decideFromEvidence` 按信任等级、H2/H6 状态与分数映射五种类型。

结论：策略框架可复用，但模型没有参与目标、假设、优先级、工具选择与停止条件的制定。

## 2. 假设生成与判定



* 假设完全由规则生成（`buildSeeds` 内 H1–H7）。

* 判定由 `evaluateHypothesis(code, ctx, toolEvidence)` 读取真实 artifacts 与证据 ID，输出 supported/rejected/inconclusive。

* 模型完全没有提出假设的入口，也不能修改验证条件；`InvestigationHypothesis.source` 字段虽存在，但从未写入 `model`。

* 假设没有 rationale、relatedHypothesisIds、priority，无法表达依赖关系与优先级。

## 3. 模型风险复核现状

Phase 1 `runStrategyTask` 结尾的可选模型复核：



* 输入：城市名、`decisionType`、`confidence`、全部假设（code/status/conclusion）、`risk` 对象、`trust.investment`，截断 12000 字符。

* 调用：`chatWithUserModel`，无工具、无 JSON 结构约束、无 token 记录。

* 输出：自由文本（提示词要求 3 条以内），直接写入 `AgentDecision.modelNarrative`，追加到任务摘要。

* 缺少：原始输出与校验记录、证据 ID 校验、风险结构、失败原因、调用预算计数。

* 模型复核无法反向影响决策类型（仅展示）。

## 4. V2.6 模型自主工具调用现状

`src/lib/ai-agent/model-runner.ts`：



* 入口：`executor.runAgentTask` 发现 `capabilitiesAllowTools(cfg.capabilities)` 即调用 `runModelDrivenTask`。

* 循环：最多 `budget.maxModelCalls`（默认 6）轮；每轮真实调用 `chatWithTools`；模型返回 tool\_calls，服务端校验工具名、参数对象、城市字段、重复工具 + 参数缓存、工具预算，然后执行 `runTool` 并写 `AgentToolCall`/`AgentEvidence`。

* 最终模型输出 `judgementSchema` JSON（summary/candidates/overallRisks/confidence）；服务端按真实指标与 trust 生成候选、推荐与决策，报告由服务端生成。

* 预算：模型调用 6、工具 16、输入 Token 80000、总时长 3 分钟；有超时与取消代次校验。

* 缺口：


  * 不创建 `StrategyPlan`/`StrategyTask`/`InvestigationHypothesis`；

  * `plan` 只是 4 步模板，不是策略；

  * 工具调用不进入假设验证；

  * 决策未写 `decisionType`、`conditions`、`riskAssessment`、`nextActions`，默认落到 `insufficient_data`；

  * 决策证据未做归属校验；

  * 模型失败时无策略记录可追溯。

## 5. 两条执行路径的结构差异



| 维度   | 确定性路径（Phase 1）                 | 模型路径（V2.6）                  |
| ---- | ------------------------------ | --------------------------- |
| 策略计划 | StrategyPlan + StrategyTask    | 4 步 `plan` JSON             |
| 假设   | H1–H7 + 验证                     | 无                           |
| 工具记录 | AgentToolCall(source=strategy) | AgentToolCall(source=model) |
| 证据   | AgentEvidence + 归属校验           | AgentEvidence，无决策校验         |
| 风险   | 结构化 RiskAssessment             | 模型自由文本 + 固定问题               |
| 决策   | 5 类 + 条件 / 后续行动                | 仅 rationale/confidence，类型默认 |
| 调整   | 规则 S2b/S4b + 记录                | 无                           |
| 报告   | 含策略章节                          | 不含策略章节                      |

结论：两条路径只在 `AgentTask/AgentToolCall/AgentEvidence/AgentCandidate/Report` 层面重合，策略与决策结构不统一。

## 6. 模型是否绕过策略引擎

是。`runAgentTask` 先判断模型能力，能力通过即进入 `runModelDrivenTask`，完全跳过 `runStrategyTask`；模型调用也不受策略轮次、假设验证与调整记录约束。Phase 2 要求消除该分叉：模型路径必须创建并推进同一套 StrategyPlan/StrategyTask/InvestigationHypothesis，最终决策由服务端计算。

## 7. StrategyAdjustment 的来源区分

当前字段：round、trigger、reason、beforePlan、afterPlan、triggerEvidenceIds、toolCallId、modelCall（布尔）。



* 无 `source`（model/rule/human）字段，无法区分规则触发与模型建议；

* 无 validationResult /executionResult/status，无法审计 "建议→审核→批准 / 拒绝→执行结果"；

* modelCall 只是布尔，不能关联具体模型调用与原始输出；

* 模型复核（Phase 1）不产生调整记录。

## 8. 预算机制覆盖情况

现有预算：`AgentBudget { maxModelCalls, maxToolCalls, maxInputTokens, maxMinutes }`，在任务级生效。

缺口：



* 无策略生成、假设生成、调整建议、反向复核的分项调用上限与计数；

* 无单次模型调用 token 上限与累计输出 token 记录；

* 无 "同一证据不得重复触发相同调整" 的去重；

* 模型调用超时依赖模型配置 `timeoutMs`，未与调查剩余时间取最小值；

* 新增模型推理无法在不改表的情况下被审计与限额。

## 9. 其他发现



* `StrategyPlan.source` 只有 deterministic，无 model\_assisted 语义。

* `StrategyTask` 无 proposedBy /rationale，无法展示 "AI 为什么建议这项调查"。

* `AgentDecision` 无 challengeReview，AI 反向复核无法结构化保存。

* 工作台只展示 Phase 1 面板，无法展示 AI 建议、审核结论、批准 / 拒绝与执行结果。

* 报告不包含 AI 策略建议与审核记录。

* 现有模型配置（数据库内 3 条 `ssrf-probe`）均未探测、无真实可用 Key；本机 `ARK_API_KEY` 实测返回 401。Phase 2 的真实模型链路需在配置可用 Key 后验证，不能用 Mock 宣称通过。

## 10. Phase 2 改造范围（据此实施）



1. 新增 `StrategyModelCall`：保存每次策略 / 假设 / 调整 / 复核调用的原始输出、解析结果、校验结果、token、耗时、是否采纳。

2. `strategy-advisor.ts`：四类受约束的模型调用 + Zod 结构校验 + 语义校验 + 预算。

3. 扩展策略表字段：分项预算与计数、任务 / 假设来源与理由、调整来源 / 审核 / 执行结果、决策反向复核。

4. 确定性路径：S1 后 AI 策略建议、关键证据后 AI 调整建议、S9 后 AI 反向复核；全部服务端校验后执行。

5. 模型路径：创建同一套策略 / 假设；工具调用映射 StrategyTask；证据进入假设验证；服务端计算风险与决策类型；报告统一。

6. 工作台展示 AI 建议、审核、批准 / 拒绝、执行结果与模型原始输出。

7. 测试：规则校验（非法工具 / 参数 / 预算 / 循环 / 重复 / 跨城证据）、真实模型失败与降级、路径统一、数据不足、全部回归。