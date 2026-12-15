# ChargeMind 参赛版阶段三交付报告：策略闭环与真实执行整合

- 项目：ChargeMind —— 首席策略家（Chief Strategist）
- 阶段：参赛版阶段三「Strategy Loop & Real Execution Integration」
- 日期：2026-12-15
- 分支：`main`
- HEAD：`5991cf316bef86804d0b00cc35fe94b66e52d644`
- 结论：**PASS（核心策略闭环与真实只读执行验收通过；异常矩阵 18/20 完整、1 项部分、1 项未端到端，已单独披露）**

---

## 1. 总体结论

阶段三完成了三件核心事情：

1. 把 V2.10 的 **Reflection / Counterfactual / Approval / Execution / Outcome / Learning** 六个模块整合进现有 `/ai-agent` 工作台，作为底部第五个工作区“策略闭环”，没有破坏 Stage 1、Stage 2 的地图、候选点、证据、假设和调查时间线。
2. 通过真实管理员会话，对真实历史深圳任务完成了一次 **人工审批 + 真实只读工具执行**：20 个计划步骤、20 次真实调用，全部 `ok`，全部 `isSimulated=false`。
3. 执行后由现有服务层生成 **Outcome、Effectiveness 和 candidate Learning**，前端按真实 ID 链路展示，未把工具调用成功说成策略有效，未把候选经验说成已验证经验。

本阶段没有新建第二套 Orchestrator，没有新建第二套工具注册表，没有重写 V2.10 后端引擎，没有新增数据库表，没有新增 Prisma Migration，没有部署线上环境，没有 commit，没有 push。

---

## 2. Git 状态

| 项目 | 状态 |
|---|---|
| Branch | `main` |
| HEAD | `5991cf316bef86804d0b00cc35fe94b66e52d644` |
| 工作区 | dirty，包含 Stage 0/1/2/3 的未提交改动 |
| Stage 3 新增文件 | `src/features/ai-agent/strategy-loop-panel.tsx`、`scripts/verify-v210-phase3-loop.ts` |
| Stage 3 修改文件 | `src/features/ai-agent/investment-workbench.tsx`；`src/lib/agent/execution/strategy-approval.ts` 的 DTO 只读字段 |
| Migration | Stage 3 未新增；仓库中仍存在 Stage 1/2 已创建但未提交的 migration 目录 |
| Commit | 无 |
| Push | 无 |
| 部署 | 无；仅本地生产构建 `http://127.0.0.1:3000` |

说明：`prisma/schema.prisma` 在 `git status` 中显示为 modified，但这是 Stage 1/2 已有改动；阶段三没有新增字段、没有新增表、没有执行 migration。

`investment-workbench.tsx` 相对 HEAD 的累计 diff 为 `397 insertions / 136 deletions`，其中包含 Stage 1/2 未提交部分，无法在不提交的前提下拆出纯 Stage 3 diff。

---

## 3. 功能完成情况

### 3.1 策略反思 Reflection

**状态：完成。**

- 接入真实 Phase 1.0 API：
  - `GET /api/agent/tasks/[id]/reflection?engine=ai`
  - `GET /api/agent/tasks/[id]/reflection/[reflectionId]`
  - `GET /api/agent/tasks/[id]/reflection/context`
  - `POST /api/agent/tasks/[id]/reflection`（仅按钮主动触发）
- 展示：反思摘要、策略问题、证据质量、假设判断、决策依据、数据缺口、改进建议。
- 展示：模型、调用时间、Token 输入/输出；当前真实 v3 为 `42998 / 4189`。
- 状态区分：completed、failed、validation_failed、superseded 等。
- 页面加载只读 GET，不自动触发模型；没有自动重试；无模型配置时显示错误，不伪装成功。

真实 UI 验证结果：`hasSummary / hasStrategyIssue / hasEvidenceQuality / hasHypothesis / hasDecisionBasis / hasGap / hasRecommendation / hasToken` 全部为 true。

### 3.2 反事实策略 Counterfactual

**状态：完成。**

- 接入真实 Phase 1.1 API：
  - 场景列表、场景详情、分析详情、分析版本。
- 支持查看历史场景、替代调查计划、方案指标比较、AI 定性分析、改进建议、风险、证据依据和限制。
- 明确区分 `observed / planned / estimated / unknown`。
- 工具 `available` 只表示注册可用，文档和 UI 均明确“不代表已经执行”。
- 没有对节省时间、成本、成功率等无法量化指标自行估算；无法量化的保持 unknown。

真实 UI 验证结果：场景、比较结论、observed/unknown、服务端替代计划、风险/限制全部出现。

### 3.3 人工审批 Approval

**状态：完成。**

- 接入真实 Phase 1.2 审批 API：
  - 列表、详情、创建、批准、拒绝、取消、执行计划预览。
- 审批绑定并展示：
  - `taskId`
  - `cityAdcode`
  - `scenarioId`
  - `analysisId`
  - `analysisVersion`
  - `analysisFingerprint`
  - `baselineFingerprint`
  - `alternativePlanHash`
  - `alternativePlanSnapshot`
  - `executionLimits`
- 服务端在创建审批、决策、创建执行时再次校验版本、指纹、快照和 hash；前端参数不能绕过。
- 过期、失效、快照不匹配时显示明确状态/错误。
- 支持批准、拒绝、取消；显示审批人、审批时间、审批状态。

为了展示审批绑定的计划快照，本阶段在 `toStrategyApprovalDto` 中新增只读字段：

```ts
alternativePlanSnapshot: row.alternativePlan,
```

该字段来自原有 `alternativePlan` JSON，不新增数据库列，不修改审批校验逻辑。

### 3.4 策略执行 Execution

**状态：完成。**

- 接入真实 Phase 1.2 执行 API：
  - 创建执行、执行、取消、列表、详情。
- 展示已批准计划和实际执行步骤。
- 每一步展示：工具名、真实参数、开始/结束时间、状态、结果摘要、错误信息。
- 展示计划步骤和实际调用的差异：成功、失败、跳过、取消、未执行。
- 真实调用显示“真实调用”，模拟调用显示“模拟，非真实”。
- 明确提示：`StrategyExecutionCall` 是独立账本，不写入原调查的 `AgentToolCall`、`AgentEvidence`、`StrategyTask`，也不自动改变原决策。
- 执行前服务端校验审批状态、计划 hash、快照 hash、工具注册表和 Zod 参数；不可执行计划直接阻止，不猜测修复。

真实 UI 验证结果：Execution ID、计划步骤、实际执行调用、20 次调用、真实调用 20 / 模拟 0、独立账本提示全部出现。

### 3.5 执行结果评估 Outcome

**状态：完成。**

- 接入真实 Outcome / Effectiveness API。
- 展示：执行完成状态、实际步骤数、成功/失败/取消/跳过数、实际执行耗时、计划与实际差异、可确认改善、无法验证指标、后续建议。
- 严格遵守口径：
  - `observed`：真实执行记录直接计算；
  - `planned`：批准计划中明确记录；
  - `unknown`：无法通过真实数据确认。
- 不把工具调用成功等同于策略有效；不把耗时下降等同于商业价值；不把候选点增加等同于投资收益改善；不把 POI 数量等同于市场需求。

真实结果：20 次实际调用、20 次成功、0 失败、0 跳过、0 取消；`evidenceProduced / decisionSupportChanges / hypothesisValidationChanges / newRisks` 均为 `unknown`；Effectiveness 为 `no_measurable_improvement`。

### 3.6 学习记录 Learning

**状态：完成。**

- 接入真实 Learning API：
  - 列表、详情。
- 展示学习来源、执行记录、结果、策略经验、学习状态、人工确认边界、适用范围和限制。
- 状态如实显示：
  - `candidate`：候选经验；
  - `validated`：经过验证的经验。
- 当前真实记录为 `candidate`，没有强行生成 `validated`，没有自动训练或修改模型权重。
- UI 明确提示：“validated 需要真实效果验证”“不得把候选经验称为已验证最佳策略”。

真实 UI 验证结果：候选经验、Learning ID、适用范围、验证边界、真实 Learning ID 全部出现。

---

## 4. 真实执行记录

### 4.1 真实任务与链路

| 项目 | 值 |
|---|---|
| 任务 ID | `cmxmyf0pz0002ez4gtlbawgo7` |
| 任务 | 深圳市 500 万元新能源汽车充电站选址 |
| 城市编码 | `440300` |
| Reflection ID | `cmxmzl4nq0001ezu01wielkb7`（v3，completed，validation ok） |
| Counterfactual Scenario ID | `cmxn1ptf20001ezr8g0nca4jq`（`investigation_order`，调整调查顺序） |
| Counterfactual Analysis ID | `cmxn1wtlr0001ezmsm3vcwx40`（v4，completed，validation ok） |
| Approval ID | `cmxobzzcl002nezm873i2qqef`（approved） |
| Execution ID | `cmxobzzfz002rezm85tpeokin`（completed，attempt 1） |
| Plan Hash | `339c58a0a7a4e64d81a63a0b4117f666e53517592d63862c5275271f4611f93b` |
| Outcome ID | `cmxoc00rq003yezm8p1ifet1e`（observed） |
| Effectiveness ID | `cmxoc00rz0040ezm8ne15u0lb`（no_measurable_improvement） |
| Learning Record ID | `cmxoc00sc0042ezm8obugigen`（candidate） |

### 4.2 审批绑定

| 字段 | 值 |
|---|---|
| 审批状态 | `approved` |
| 申请人 | `admin` |
| 审批人 | `admin` |
| 审批时间 | `2026-12-15T06:39:30.010Z` |
| Analysis Version | `4` |
| Analysis Input Fingerprint | `67f555ca916b14d7632a638650f921dcc678c8a4a90401c3e0607afb2a0bd740` |
| Baseline Fingerprint | `3bd0ee9eed34a314879b45d1ea929ba08d60300cfd47bb8b53d41f1c32ceaf63` |
| Alternative Plan Hash | `6c3aecb678b4f896808bb942a966aa22c2ddc4ce07b8ad1967c571a77ae9570e` |
| 执行限制 | `maxToolCalls=28, maxDurationMs=180000, allowScopeExpansion=false` |

服务端在创建执行时再次校验了 analysis version、analysis fingerprint、baseline fingerprint、alternative plan hash 和计划快照 hash。

### 4.3 执行计划

- 计划任务：15 个 StrategyTask
- 计划步骤：20 步
- 可执行：`executable=true`
- 阻止原因：0
- 工具分布：
  - `get_city_dataset` × 1
  - `get_city_data_quality` × 3
  - `get_city_pois` × 2
  - `analyze_density` × 4
  - `analyze_coverage` × 1
  - `analyze_competition` × 2
  - `analyze_blindspots` × 1
  - `analyze_opportunities` × 1
  - `search_candidate_areas` × 1
  - `compare_candidate_areas` × 2
  - `get_candidate_risks` × 2

所有步骤均通过真实工具注册表和 Zod 参数校验。

### 4.4 执行结果

| 指标 | 值 |
|---|---|
| 执行状态 | `completed` |
| 实际调用次数 | 20 |
| 成功 | 20 |
| 失败 | 0 |
| 跳过 | 0 |
| 取消 | 0 |
| 真实调用 | 20 |
| 模拟调用 | 0 |
| 调用耗时求和 | 1346 ms |
| 墙钟耗时 | 约 1640 ms（`06:39:30.121` → `06:39:31.761`） |
| 任务状态前/后 | `succeeded / succeeded` |

执行前后原调查链路计数：

| 表 | 执行前 | 执行后 |
|---|---:|---:|
| `AgentToolCall` | 20 | 20 |
| `AgentEvidence` | 20 | 20 |
| `StrategyTask` | 15 | 15 |
| `StrategyExecution` | 0 | 1 |
| `StrategyLearningRecord` | 0 | 1 |

原决策仍为 `further_investigation`，没有被本次策略执行自动改写。

### 4.5 Outcome / Effectiveness

Outcome 状态：`observed`。

实际指标：

- `toolCalls = 20`（observed）
- `successfulToolCalls = 20`（observed）
- `failedToolCalls = 0`（observed）
- `skippedToolCalls = 0`（observed）
- `cancelledToolCalls = 0`（observed）
- `duplicateCalls = 6`（observed）
- `durationMs = 1346`（observed）
- `evidenceProduced = unknown`
- `decisionSupportChanges = unknown`
- `hypothesisValidationChanges = unknown`
- `newRisks = unknown`

Effectiveness 结果：`no_measurable_improvement`。

原因：

- 实际工具调用 20，基线 20，批准计划 20，没有调用数量变化；
- 成功调用中仍有 6 次完全重复调用。

这不是“策略失败”，也不是“策略有效”，而是当前真实执行数据不足以证明可测改善。

### 4.6 Learning 记录

| 字段 | 值 |
|---|---|
| Learning ID | `cmxoc00sc0042ezm8obugigen` |
| 标题 | 策略执行经验 cmxn1wtl |
| 状态 | `candidate` |
| validationStatus | `candidate` |
| confidence | `observed_execution` |
| businessScenario | `site_selection` |
| executionId | `cmxobzzfz002rezm85tpeokin` |
| approvalId | `cmxobzzcl002nezm873i2qqef` |

当前记录是候选经验，不是已验证最佳策略；没有自动训练，没有修改模型权重。

---

## 5. 测试结果

### 5.1 自动化与 API 测试

| 测试 | 类型 | 结果 |
|---|---|---|
| `npm run typecheck` | TypeScript Strict | 通过 |
| `npm run build` | Next.js 生产构建 | 通过 |
| `scripts/verify-v210-phase3-loop.ts` | Stage 3 HTTP API + 纯函数/工具异常 + 真实 DB 只读 | 28 PASS / 0 FAIL / 1 PARTIAL / 1 NOT_COVERED |
| `scripts/verify-v210-phase12-api.ts` | Phase 1.2 HTTP API + 真实 PG | 23/23 PASS（在最终真实审批创建前的空审批槽运行） |
| `scripts/verify-v210-phase12.ts` | Phase 1.2 服务层 | 53/53 PASS |
| `scripts/verify-v210-phase1-engine.ts` | Phase 1.0 反思引擎 | 24/24 PASS |
| `scripts/verify-v29-strategy.ts` | V2.9 策略引擎 | 37/37 PASS |
| `scripts/verify-v29-phase2-engine.ts` | Phase 2 空间智能引擎 | 9/9 PASS |
| `scripts/verify-v29-phase2-spatial.ts` | Phase 2 空间 API | 29/29 PASS |
| `npm run test:unit` | 单元测试 | 26/26 PASS |

说明：

- Phase 1.2 服务层 53 项中包含使用注入 `toolRunner` 的部分成功、全失败、取消、并发执行用例；这些是 **服务层 Mock/故障注入测试**，不作为 Stage 3 真实执行证据。
- Phase 1.0 引擎 24 项包含注入模型返回的成功、校验失败、模型失败等用例；这些是 **服务层模型注入测试**，不是真实模型调用。
- V2.9 / Phase 2 引擎测试中的模型输出为注入，工具与数据为真实；脚本自身已标注。
- Stage 3 的 30 个检查项中，B13、B15 的边界见 5.3。

### 5.2 真实链路验证

真实链路 10 项全部 PASS：

- Reflection 列表/详情/上下文；
- Counterfactual 场景/分析/版本；
- Approval 绑定字段与计划快照；
- Approved Plan 真实工具/Zod 计划；
- Execution 20 次真实调用、0 模拟；
- Outcome observed 与 unknown 口径；
- Learning candidate 与真实 execution/approval 来源；
- 原调查链路计数未变化。

真实执行记录只认：

`cmxobzzfz002rezm85tpeokin`

### 5.3 异常场景矩阵

| 编号 | 场景 | 结果 | 证据/说明 |
|---|---|---|---|
| B01 | 未配置模型 | PASS | 无模型任务 POST 返回 409 `NOT_CONFIGURED`，反思行数不变 |
| B02 | 模型调用失败 | PASS | `normalizeModelError` 分类为 `MODEL_NETWORK(502)` / `MODEL_TIMEOUT`；未发起真实模型请求 |
| B03 | Token 预算不足 | PASS | `MODEL_OUTPUT_BUDGET_TOO_LOW(422)`，不自动提高预算 |
| B04 | 无反事实场景 | PASS | Stage 2 任务返回 `scenarios=[]` |
| B05 | 反事实分析未完成 | PASS | `validation_failed` 版本审批被 422 拒绝 |
| B06 | 审批快照过期 | PASS | 过期审批 → `expired`；创建执行 409 |
| B07 | 审批被拒绝 | PASS | `rejected`；创建执行 409 |
| B08 | 审批被取消 | PASS | `cancelled`；创建执行 409 |
| B09 | 审批超时 | PASS | 短 TTL 审批到期后 → `expired` |
| B10 | 工具不存在 | PASS | 计划 `executable=false`，提示“不存在于真实工具注册表” |
| B11 | 工具参数不合法 | PASS | `runTool("search_candidate_areas", {count:99})` 被 Zod 拒绝 |
| B12 | 工具依赖关系不合法 | PASS | 删除重复任务计划被阻止：“S9 依赖 S8，但依赖不在批准计划中” |
| B13 | 执行中取消 | PARTIAL | 已完成执行取消被拒绝（409/422）；真正运行中取消未端到端复现，原因见第 6 节 |
| B14 | 工具执行失败 | PASS | 真实 `runTool` 缺少机会分析结果时失败，未写入执行记录 |
| B15 | 部分成功 | NOT_COVERED（Stage 3 HTTP 层） | 未在线上真实链路制造部分成功；Phase 1.2 服务层已用注入 runner 覆盖 `partially_completed`，不作为真实执行证明 |
| B16 | 重复执行 | PASS | 重复 create 返回原执行，`created=false`；重复 run `executed=false`，调用数仍 20 |
| B17 | 并发审批/执行 | PASS | 两个并发 approve 最终状态 `approved`；未产生双重执行 |
| B18 | 跨任务访问 | PASS | HTTP 403 |
| B19 | 跨城市访问 | PASS | 深圳任务在广州会话下 HTTP 403；已切回深圳 |
| B20 | 结果指标未知 | PASS | `evidenceProduced / decisionSupportChanges / hypothesisValidationChanges = unknown` |

B17 补充：并发审批最终状态一致，但本轮两次 `changed` 旗标可能都为 true（读-改-写不是条件更新）；没有产生双重执行或数据损坏。该行为作为已知并发语义记录，不在本阶段扩大改动去重写审批引擎。

### 5.4 浏览器与布局验收

使用本机 Chrome Headless + CDP，对最终生产构建 `http://127.0.0.1:3000/ai-agent` 做真实交互：

| 检查 | 结果 |
|---|---|
| 历史任务加载 | PASS |
| 打开“策略闭环” | PASS |
| 反思六类信息 + Token | PASS |
| 反事实场景/分析/observed/unknown/替代计划/风险限制 | PASS |
| 审批已批准/审批人/计划快照/fingerprint/执行限制 | PASS |
| 执行 ID/计划/调用/真实调用 20/模拟 0/独立账本 | PASS |
| Outcome ID/成功失败计数/unknown/无可测改善 | PASS |
| Learning candidate/ID/适用范围/验证边界 | PASS |
| 任务切换后旧 Learning ID 不再出现 | PASS |
| 1280×800 横向溢出 | 无（`scrollWidth=1280`） |
| 1440×1000 横向溢出 | 无（`scrollWidth=1440`） |
| 浏览器 console error | 0 |

截图位于 `G:\ChargeMind\.local\ui-acceptance\`：

- `stage3-01-loop-reflection.png`
- `stage3-02-counterfactual.png`
- `stage3-03-approval.png`
- `stage3-04-execution.png`
- `stage3-05-outcome.png`
- `stage3-06-learning.png`
- `stage3-07-1280.png`
- `stage3-07-1440.png`

### 5.5 真实模型调用与真实工具执行的区分

**真实模型调用（历史真实记录，Stage 3 未重新调用）：**

| 记录 | 模型 | Token | 延迟 | 状态 |
|---|---|---|---|---|
| Reflection v3 `cmxmzl4nq0001ezu01wielkb7` | DeepSeek Chat | 42998 / 4189 | 15371 ms | completed，validation ok |
| Counterfactual Analysis v4 `cmxn1wtlr0001ezmsm3vcwx40` | DB `modelName` 为空，不推断具体模型 | 22844 / 6256 | 未在本次报告重新推断 | completed，validation ok |

Stage 3 页面加载没有产生新的模型调用；现有 `StrategyModelCall` 最近 5 条均为 2026-12-14，Stage 3 验收期间没有新的模型调用记录。

**真实只读工具执行（Stage 3 新执行）：**

- Execution `cmxobzzfz002rezm85tpeokin`
- 20 次调用全部走现有服务层、真实工具注册表、真实 Zod 参数校验和 `runTool`
- 20 次全部 `ok`
- 20 次全部 `isSimulated=false`
- 没有注入 `toolRunner`
- 没有虚构工具、没有虚构结果、没有直接 SQL/Shell 写入
- 执行未写入原调查的 `AgentToolCall / AgentEvidence / StrategyTask`

**Mock / 注入测试（不得作为真实执行证明）：**

- Phase 1.2 服务层 53 项中的注入 `toolRunner` 用例；
- Phase 1.0 引擎 24 项中的注入模型用例；
- Phase 2 引擎 9 项中的注入模型输出用例；
- Stage 3 B02/B03 的模型错误/Token 预算纯函数测试。

### 5.6 测试隔离事故与恢复（必须披露）

在运行既有 `verify-v210-phase12-api.ts` 回归时，该脚本会创建并清理同一条真实 analysis 上的审批。由于当时已经存在 Stage 3 真实审批，脚本把真实审批当成自己的测试数据，在 `finally` 清理时删除了首条真实审批，并级联删除了对应的执行、调用、Outcome、Effectiveness 和 Learning。

发现后立即：

1. 核对数据库，确认原调查的 `AgentToolCall=20 / AgentEvidence=20 / StrategyTask=15` 未被影响；
2. 在空审批槽上重新运行 Phase 1.2 API 回归，得到 23/23 PASS；
3. 重新走真实管理员审批和真实只读执行，生成当前最终链路；
4. 给 `verify-v210-phase12-api.ts` 增加“已有审批则中止”的保护，防止再次覆盖 Stage 3 真实记录。

因此，本报告最终真实执行 ID 以第 4 节的新 ID 为准。首条执行链已不存在，不再引用其 ID 作为证据。这是测试隔离缺陷，不是产品执行逻辑失败。

---

## 6. 未完成事项

1. **执行中取消未做线上端到端复现。**
   - 当前执行引擎的 `run` 在一次 HTTP 请求内同步完成，20 个步骤总耗时约 1.6 秒，没有稳定的“运行中”窗口。
   - 已覆盖：已完成执行取消被拒绝、Phase 1.2 服务层 pending 执行取消、取消后不执行。
   - 未覆盖：真实线上执行到一半时并发取消。
   - 报告标记：B13 PARTIAL。

2. **部分成功未在线上真实链路制造。**
   - Phase 1.2 服务层已用注入 `toolRunner` 覆盖 `partially_completed`、全失败、取消、并发等路径。
   - Stage 3 HTTP 异常矩阵没有为了测试而伪造真实执行记录，因此 B15 标记 NOT_COVERED。
   - 真实执行证据只认 20/20 成功的 `cmxobzzfz002rezm85tpeokin`。

3. **Stage 3 没有重新调用真实模型。**
   - 反思使用已经存在且仍有效的 v3 真实记录；反事实使用 v4 真实分析。
   - 这是为了遵守“页面加载不自动调用、用户主动触发、不自动重试、不自动提高 Token 预算”的约束。
   - 如果现场需要演示“重新反思”，可以手动点击“发起 AI 复盘”，但会产生新的 Token 消耗和版本，不建议在正式演示中重复调用。

4. **候选学习尚未 validated。**
   - 当前真实结果 `no_measurable_improvement`，服务端没有生成 validated 的依据。
   - 没有修改服务端逻辑强行生成 validated，也没有自动训练或修改模型权重。

5. **未 commit / 未 push / 未部署。**
   - 按任务约束保留工作区现状。
   - 仓库同时包含 Stage 1/2 的未提交改动，无法提供纯 Stage 3 的干净 diff。

6. **并发审批的 `changed` 旗标可能双 true。**
   - 最终状态一致，未产生双重执行；但审批决策是读-改-写，不是条件更新。
   - 本阶段没有扩大范围重写审批引擎；作为已知并发语义记录。

---

## 7. 参赛演示流程

### 演示前

- 启动本地服务：`npm start`（当前运行于 `http://127.0.0.1:3000`）。
- 使用管理员账号登录。
- 城市切换为深圳市（440300）。
- 选择历史任务：`V1 · 我准备在深圳市投资 500 万元建设新能源汽车充电站…`（任务 `cmxmyf0pz0002ez4gtlbawgo7`）。

### 步骤 1：目标与调查

展示：

- 顶部“首席策略家 / 空间智能工作台”。
- 地图、候选点 #1/#2/#3、证据、调查时间线。
- 说明：AI 不是直接给结论，而是先理解目标、规划调查、调用工具、形成证据。

### 步骤 2：打开策略闭环

点击底部“策略闭环”。

展示顶部链路：

`复盘 cmxmzl4n → 场景 cmxn1ptf → 分析 cmxn1wtl → 审批 cmxobzzc → 执行 cmxobzzf → 经验 cmxoc00s`

说明：六个阶段用真实数据库 ID 串起来，不是前端临时拼接。

### 步骤 3：策略反思

默认打开“策略反思”。

展示：

- 真实 Reflection ID、Task ID、DeepSeek Chat、调用时间、Token 42998/4189、校验 ok。
- 复盘摘要、策略问题、证据质量、假设判断、决策依据、数据缺口、改进建议。
- 说明：这是历史真实模型复盘，页面加载不会自动调用模型；按钮才会主动触发。

### 步骤 4：反事实方案

点击“反事实”，点击“调整调查顺序”。

展示：

- 场景 `cmxn1ptf...`，分析 v4。
- 比较结论“潜在改善”。
- 服务端替代计划、observed/unknown、风险和限制。
- 说明：替代计划是“计划中的改变”，不是已经验证的改善；工具 available 不等于已执行。

### 步骤 5：人工审批

点击“人工审批”。

展示：

- 已批准、审批人 admin、审批时间。
- 审批绑定计划快照。
- Analysis Version 4、Analysis Fingerprint、Baseline Fingerprint、Alternative Plan Hash。
- 执行限制 `maxToolCalls=28 / maxDurationMs=180000 / allowScopeExpansion=false`。
- 说明：前端不能改这些绑定；服务端会再次校验，防止绕过。

### 步骤 6：真实执行

点击“真实执行”。

展示：

- Execution ID `cmxobzzfz002rezm85tpeokin`。
- 计划 20 步，实际调用 20，真实调用 20，模拟 0，成功 20，失败 0。
- 展开“实际执行调用”，展示每一步工具名、参数、开始/结束时间、结果摘要。
- 说明：这 20 次是真实只读工具调用，`isSimulated=false`；没有注入 runner；没有写原调查链路。

### 步骤 7：结果评估

点击“结果评估”。

展示：

- Outcome `cmxoc00rq003yezm8p1ifet1e`。
- 实际 20、成功 20、失败 0、跳过 0。
- 实际耗时、计划/实际差异、6 次重复调用。
- “尚无法验证”的指标：证据增量、决策支持、假设复核、新风险。
- 结论 `no_measurable_improvement`。
- 说明：工具执行成功不等于策略有效；本次没有证明商业收益改善。

### 步骤 8：候选学习

点击“学习记录”。

展示：

- Learning ID `cmxoc00sc0042ezm8obugigen`。
- 状态“候选经验”。
- 来源 Execution / Approval。
- 适用条件：深圳、`site_selection`、`investigation_order`、需要人工审批。
- 不适用条件：其他城市、未知数据、没有真实执行。
- 说明：这是 candidate，不是 validated；没有自动训练模型。

### 步骤 9：任务切换与隔离

切换到另一个深圳任务，再打开策略闭环。

展示：旧 Learning ID 不再出现，模块重置，不串任务、不串城市。

### 演示时必须说明的边界

- 调查结论仍是 `further_investigation`，没有因为执行而自动升级为推荐。
- 执行没有写入原调查证据，因此不能宣称“执行后已经改变原决策”。
- 20 次调用与基线 20 次相同，且有 6 次重复，不能宣称调查效率或商业价值提升。
- Learning 是 candidate，不是已验证最佳策略。

---

## 8. 最终验收结论

ChargeMind 在本阶段形成了完整的、可演示、可审计的 AI 策略闭环：

1. **理解目标**：真实任务、城市、约束、调查计划。
2. **调查问题**：15 个 StrategyTask、20 次历史真实工具调用、20 条证据。
3. **验证假设与风险**：假设判断、反向复核、决策依据、数据缺口。
4. **生成策略与反思**：Reflection v3 真实模型复盘。
5. **反事实比较**：Scenario + Analysis v4，替代计划与风险限制。
6. **人工审批**：真实管理员审批，绑定版本、指纹、计划快照和 hash。
7. **真实执行**：20 次真实只读工具调用，全部成功，全部非模拟。
8. **结果评估**：Outcome observed，Effectiveness `no_measurable_improvement`，未知指标不伪造。
9. **候选学习**：candidate 经验，来源可追溯，未强行 validated。

**最终判定：PASS（核心策略闭环与真实执行验收通过）。**

需要同时记住：

- 真实证据链是存在的，但“策略有效”尚未被证明；
- 候选学习是真实生成的，但不是已验证最佳策略；
- 执行成功是工具层面的成功，不是商业投资收益的证明；
- 执行中取消和线上部分成功仍是测试覆盖边界，已在第 6 节列明。

本阶段到此停止，不进入 Stage 4，不新增版本开发任务。
