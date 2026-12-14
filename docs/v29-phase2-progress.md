# ChargeMind V2.9 Phase 2 实施进度：AI 自主策略推理与动态调查

- 实施日期：2026-12-14
- 范围：AI 参与策略制定、AI 提出假设、证据驱动动态调整、V2.6/V2.9 路径统一、AI 反向复核、AI 工作台、预算与安全、真实场景测试、回归测试
- 状态：**代码与结构验收通过；真实模型链路未验证**（本机无可用模型 Key，仅有 3 条 `ssrf-probe` 配置，真实调用 1 次失败）
- 不包含：全国城市数据采集、Phase 3、任何虚构经营数据/车流/订单/收益预测

## 1. 审计发现

审计详见 `docs/v29-phase2-audit.md`。核心问题：

1. Phase 1 策略、H1–H7 假设、工具顺序、停止条件全部由 `buildSeeds` 规则生成，模型无参与入口。
2. Phase 1 模型风险复核是自由文本，无原始输出、无 Zod、无证据校验、无预算计数，也不能影响决策类型。
3. V2.6 `runModelDrivenTask` 完全绕过策略引擎：只有 4 步 `plan` 模板，不建 StrategyPlan/假设，工具调用不进入假设验证，`AgentDecision.decisionType` 未赋值（默认落 `insufficient_data`），决策证据未做归属校验。
4. `StrategyAdjustment` 只有 `modelCall` 布尔，无法区分规则/模型/人工，也没有审核与执行结果。
5. 预算只有任务级 4 项，缺少策略/假设/调整/复核分项预算与单次超时。

## 2. 架构变化

统一为一条受约束链路，两条执行路径都必须经过：

`StrategyPlan → StrategyTask → InvestigationHypothesis → AgentToolCall → AgentEvidence → StrategyAdjustment → RiskAssessment → AgentDecision → Report`

- AI 只产出建议（策略/假设/调整/反向复核），不写数据库、不执行 SQL/Shell、不能调用未注册工具。
- 服务端负责：身份/城市校验、任务与版本、工具白名单与参数校验、证据归属、假设状态、依赖/重复/循环检查、分项预算、超时/取消、决策类型、报告持久化。
- 确定性路径保留为 fallback；模型路径不再另建一套结构。

## 3. AI 实际参与了哪些策略工作

| 能力 | 入口 | 模型输出 | 服务端处理 |
| --- | --- | --- | --- |
| 策略制定 | S1 完成后 `adviseStrategy` | 目标、重点、假设、任务、优先级、停止条件、不确定事项 | Zod + 语义校验；合法部分写计划，`plan.source=model_assisted` |
| 假设提出 | S2/S3 后 `adviseHypotheses` | hypothesis/rationale/requiredEvidence/validationCriteria/relatedHypothesisIds/priority/uncertainty | 分配 H8+ 编号，不改变已有假设状态 |
| 动态调整 | 关键任务后 `adviseAdjustment` | continue / prioritize_hypothesis / insert_task / reprioritize / skip_task / request_data / terminate | 证据、工具、依赖、重复、上限、范围校验；批准后建 M1+ 任务或改优先级/跳过 |
| 反向复核 | S9 后 `challengeDecision` | challenge/关联假设/支持与反对证据/缺失证据/severity/suggestedAction | 逐条校验证据与假设；高严重度有效挑战可下调决策类型 |
| 模型工具选择 | V2.6 Tool Calling | 每轮工具名与参数 | 每次调用映射为 `StrategyTask(proposedBy=model)` + `StrategyAdjustment(source=model)`，执行后写证据 |

模型调用全部写入 `StrategyModelCall`：输入摘要、原始输出、解析结果、校验结果、是否采纳、错误、Token、耗时、超时；不保存 API Key，不保存完整系统提示词。

## 4. 新增策略建议机制

- `src/services/strategy-advisor.ts`
  - `STRATEGY_PROPOSAL`、`HYPOTHESIS_PROPOSAL`、`ADJUSTMENT_PROPOSAL`、`CHALLENGE_PROPOSAL` 四组 Zod schema。
  - `adviseStrategy`：拒绝重复假设/重复任务、未知依赖、数据不足时新增候选任务、任务总数 >18、优先级目标不存在。
  - `adviseHypotheses`：不修改已有假设状态；新假设统一 `source=model`。
  - `adviseAdjustment`：拒绝伪造/跨城市证据、重复证据+动作、关键任务跳过、循环/重复任务、超预算、超范围。
  - `challengeDecision`：伪造证据或不存在假设的挑战整条剔除，保留拒绝原因。
- `src/services/strategy-evidence.ts`：`validateEvidenceIds(taskId, cityAdcode, ids)` 统一证据归属校验，规则与模型共用。

## 5. 服务端审核机制

- 所有模型输出先 JSON 提取，再 Zod；失败写 `status=invalid` + `accepted=false`。
- 语义校验失败写 `StrategyAdjustment(status=rejected, validationResult.errors)`，不执行。
- 工具参数最终由 `runTool` 的 zod schema 再校验一次；模型无权指定 `cityAdcode`。
- 同一证据 + 同一动作不可重复触发；同一工具 + 参数在模型路径有缓存去重。
- 模型建议 schema 不包含 `scope/constraints/cityAdcode`；Zod 会剥离未知字段，计划范围与约束始终由服务端锁定（测试 M）。
- 决策类型只由 `decideFromEvidence` 计算；模型建议不能直接指定 `recommended` 等类型。

## 6. V2.6 与 V2.9 路径统一情况

`src/lib/ai-agent/model-runner.ts` 已改造：

- 创建 `StrategyPlan(driver=model_tools, source=model)` 与 H1–H7。
- 每次模型工具调用创建 `StrategyTask(proposedBy=model, strategyId=T*)` 与 `StrategyAdjustment(source=model, trigger=model_tool_call)`。
- 工具成功后写 `AgentToolCall(source=model)` + `AgentEvidence`，并立即用同一套 `evaluateHypothesis` 更新假设。
- 结束前创建 S9（风险）与 S10（决策），由服务端 `assessCandidateRisks` + `decideFromEvidence` 生成 `decisionType/conditions/nextActions/riskAssessment`。
- 决策证据经 `validateEvidenceIds`；AI 反向复核写入 `AgentDecision.challengeReview`。
- 模型主循环每轮写 `StrategyModelCall(purpose=model_tool_step)`；最终报告统一包含策略、假设、调整、风险、反向复核章节。
- 模型不可用/首轮失败仍抛 `ModelFallbackError`，由执行器回退确定性路径；已落库证据不删除。

## 7. 数据库迁移

- `0015_v29_phase2_ai_strategy`
  - StrategyPlan：`driver/modelConfigId/maxStrategyCalls/maxHypothesisCalls/maxAdjustmentCalls/strategyCalls/hypothesisCalls/adjustmentCalls/modelInputTokens/modelOutputTokens/modelTimeoutMs`
  - StrategyTask：`proposedBy/rationale/modelCallId/adjustmentId`
  - InvestigationHypothesis：`rationale/relatedHypothesisIds/priority/modelCallId`
  - StrategyAdjustment：`source/status/validationResult/executionResult/modelCallId`
  - AgentDecision：`challengeReview`
  - 新表 `StrategyModelCall`
- `0016_v29_phase2_challenge_budget`
  - StrategyPlan：`maxChallengeCalls/challengeCalls`（避免反向复核与调整建议共用预算）
- 均为新增列/表，未删除既有结构；已在本地 PostgreSQL 55432 执行 `prisma migrate deploy`。

## 8. API 改动

新增：

- `GET /api/agent/tasks/[id]/strategy/model-calls`：AI 调用审计（原始输出、校验、采纳、Token、耗时）。

扩展：

- `GET /api/agent/tasks/[id]/strategy`：新增 `driver`、分项预算/计数、Token、`modelCalls[]`、`challengeReview`。
- `/strategy/adjustments`：新增 `source/status/validationResult/executionResult/modelCallId`。
- `/strategy/hypotheses`：新增 `rationale/relatedHypothesisIds/priority/modelCallId`。
- `/strategy/trace`：调整事件区分规则/AI/人工与批准/拒绝/执行状态。

## 9. 前端改动

`src/features/ai-agent/strategy-panels.tsx`：

- 新增「AI 协作」Tab：AI 建议/审核列表、模型原始输出展开、调整前后快照、校验拒绝原因、执行结果、触发证据。
- 策略面板：任务显示「AI 建议」徽标与提出依据；调整显示来源与审核状态；预算显示四项调用计数与 Token。
- 假设验证：模型提出的假设显示「AI 提出」与理由。
- 最终决策：展示 AI 反向复核条目、严重度、关联假设、有效证据数、被拒绝挑战数。
- 保持浅色科技风（白/浅灰/科技蓝/少量财富绿），未新增大面积紫色或装饰动画。

## 10. 真实模型调用次数

- 真实模型调用：**1 次尝试，0 次成功**。
  - 使用库内启用配置（`ssrf-probe`，`gpt-4o-mini`，`https://api.openai.com/v1`）调用 `chatWithTools`，21s 后失败：`模型服务调用失败`。
  - 环境变量 `ARK_API_KEY` 直连火山方舟 4 个模型均返回 401（历史探测，见 Phase 1 记录）。
- 注入模型输出的结构测试（**不是真实模型**）：
  - 校验规则测试 12 次调用；
  - 引擎 AI 集成测试 5 次调用（策略/假设/调整×2/复核）；
  - 模型路径结构测试 6 次调用（5 次工具选择 + 1 次反向复核）。
- 结论：**AI 策略链路已接通，但真实模型可用性未验证；不得用注入测试宣称真实模型通过。**

## 11. 真实工具调用次数

- Phase 2 新增结构测试：19 次真实工具调用。
  - 引擎 AI 集成测试：14 次（S1 数据 2 次、密度、覆盖、竞争、盲区、机会、候选、模型插入任务等）；
  - 模型路径结构测试：5 次（数据集、质量、机会、候选、比较）。
- 回归测试中的真实工具调用另计（V2.9 Phase 1、V2.5、V2.6 协议、空间测试等）。
- 所有工具调用均写 `AgentToolCall` 与 `AgentEvidence`；未使用 Mock 空间数据。

## 12. 测试通过与失败数量

| 测试 | 结果 |
| --- | --- |
| Phase 2 校验规则（`verify-v29-phase2-rules.ts`） | 14 通过 / 0 失败（注入模型输出，含超时） |
| Phase 2 引擎 AI 集成（`verify-v29-phase2-engine.ts`） | 8 通过 / 0 失败（注入模型输出，真实工具） |
| Phase 2 路径统一（`verify-v29-phase2-path.ts`） | 11 通过 / 0 失败（注入模型输出，真实工具） |
| V2.9 Phase 1 策略验收 | 37 / 0 |
| V2.9 策略 API | 24 / 0 |
| V2.5 Agent E2E | 25 / 0 |
| V2.5 取消与重试 | 6 / 0 |
| V2.6 Tool Calling 协议（注入） | 11 / 0 |
| V2.7 Phase 1 API | 14 / 0 |
| V2.7 Phase 3 候选生命周期 | 14 / 0 |
| 空间算法 | 19 / 0 |
| 单元测试 | 26 / 0 |
| TypeScript `tsc --noEmit` | 通过 |
| Production Build | 通过 |

未执行：

- `verify-v27-phase2-ai.mjs`：脚本要求库内存在启用的 DeepSeek 配置，当前没有，脚本以退出码 2 结束；**未验证**，不计为通过。

## 13. 未验证事项

1. 真实模型（OpenAI 兼容/Tool Calling）下的策略建议、假设、调整、反向复核质量与稳定性。
2. 不同模型的 JSON 遵循率、超时率、Token 消耗与 401/429/5xx 降级表现。
3. 真实模型 Tool Calling 路径的完整端到端（本次仅注入输出验证结构）。
4. V2.7 Phase 2 真实模型需求理解回归（缺 DeepSeek 配置）。
5. 前端在真实模型长输出、超大策略计划下的可用性与折叠性能。

## 14. 遗留问题

1. `chatWithTools` 在 `tools=[]` 时会省略 `tools/tool_choice`，兼容不支持工具列表的模型；仍需在真实供应商上验证。
2. 模型路径每次工具调用都会生成一条 `StrategyAdjustment`，长调查下记录较多；后续可增加 UI 折叠/按轮分组。
3. `StrategyModelCall.rawOutput` 截断 20k 字符，极长输出无法完整审计；后续可按需存对象存储。
4. 模型提出的假设若没有对应工具任务，结束时统一标记 `inconclusive`，不会自动安排验证任务；可作为后续增强。
5. 真实模型配置缺失是本阶段最大验收缺口；用户提供可用 Key/Base URL 后，必须重跑测试 A/B/C/F 并更新真实调用次数。

## 15. 关键文件

- `src/services/strategy-advisor.ts`
- `src/services/strategy-evidence.ts`
- `src/services/strategy-engine.ts`
- `src/services/strategy-read.ts`
- `src/lib/ai-agent/model-runner.ts`
- `src/lib/ai-agent/llm.ts`
- `src/lib/ai-agent/report.ts`
- `src/features/ai-agent/strategy-panels.tsx`
- `src/app/api/agent/tasks/[id]/strategy/model-calls/route.ts`
- `prisma/migrations/0015_v29_phase2_ai_strategy/`
- `prisma/migrations/0016_v29_phase2_challenge_budget/`
- `scripts/verify-v29-phase2-rules.ts`
- `scripts/verify-v29-phase2-engine.ts`
- `scripts/verify-v29-phase2-path.ts`
