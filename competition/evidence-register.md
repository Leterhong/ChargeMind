# 参赛证据清单

> 规则：每项能力必须能同时回答“页面在哪、API/服务是什么、数据从哪来、怎么测过、还差什么”。没有证据的能力不写成“已完成”。

## 0. 证据分级

- **A 真实业务记录**：真实 PostgreSQL 记录，可在页面/API 复核。
- **B 真实只读执行**：管理员审批后，走真实工具注册表与 Zod 的执行。
- **C 自动化/注入测试**：服务层/引擎测试，真实数据库或注入模型/工具结果。
- **D 计划/推断**：尚未由真实数据证明。

## 1. 能力证据总表

| # | 能力 | 对应页面 | 对应 API / 服务 | 真实数据来源 | 测试证据 | 当前限制 |
|---|---|---|---|---|---|---|
| 1 | 需求理解 | `/ai-agent` 调查目标与需求确认 | `POST /api/agent/requirements/understand`；`src/lib/ai-agent/requirement-ai.ts` | 真实任务需求文本；Phase 1 报告记录 DeepSeek 真实理解任务 `cmxo47bx40006ezusr83ezetb` | Phase 1 报告真实模型验收；规则兜底单测 | 本次最终验收未重新调用模型；真实理解记录以历史为准 |
| 2 | 调查规划 | `/ai-agent` 策略与决策 | `strategy-engine`、`strategy-advisor`、`StrategyTask` | 任务 `cmxmyf0pz0002ez4gtlbawgo7`：15 个 StrategyTask；5 次真实策略模型调用 | V2.9 策略 37/37；真实任务 5 次模型调用全部服务端校验 | 模型输出可能被拒绝/降级；不是所有任务都有真实模型调用 |
| 3 | 动态工具调用 | `/ai-agent` 证据与工具、时间线 | `src/lib/ai-agent/tools.ts` 的 `TOOL_DEFS`；`runTool`；`AgentToolCall` | 任务 `cmxmyf0pz...`：20 次 AgentToolCall、20 条 AgentEvidence | Phase 2 空间 API 29/29；Stage 3 API 28 PASS；真实调用 20/20 | 工具只读；执行预算有限；不是任意工具都能调用 |
| 4 | 假设验证 | `/ai-agent` 策略与决策 | `InvestigationHypothesis`、`EvidenceHypothesisRelation` | 任务 `cmxmyf0pz...`：11 个假设（3 supported / 5 inconclusive / 3 rejected） | Phase 1.2 服务层 53/53；V2.9 策略 37/37 | 假设状态依赖证据；不保证每个假设都能得出结论 |
| 5 | 风险挑战 | `/ai-agent` 策略与决策 | `challengeReview`、`AgentDecision` | 任务 `cmxmyf0pz...`：5 条质疑，4 条 high；质疑 ID 属于 `cmxmyfpfd0071ez4gopdwzpch` | Stage 3 API 覆盖决策与质疑读取；真实记录可复核 | 质疑由模型提出，可能漏掉风险；不是形式化验证 |
| 6 | 空间分析 | `/ai-agent` 地图 | `GET /api/map/context`；`src/lib/ai-agent/spatial-context.ts` | 深圳 3 个南山候选；需求/竞争/覆盖/盲区/机会五类分析 | Phase 2 空间 API 29/29；真实候选坐标核对 | 数据质量 low；部分证据无坐标；地图依赖高德 JSAPI |
| 7 | 候选—证据—假设联动 | `/ai-agent` 地图 / 右侧详情 / 时间线 | 同一 `map/context` + `strategy-read` | 20 条证据；155 条证据-假设关系（40 supporting / 92 opposing / 23 not_used） | 浏览器验收：候选点击、证据详情、时间线打开均通过；1280/1440 无横向溢出 | 无坐标证据只能提示不可定位；不是所有对象都能上图 |
| 8 | 任务切换 / 城市隔离 | `/ai-agent` 左栏、顶部城市选择器 | `GET /api/agent/tasks/[id]`；`map/context`；`requireAdmin` + 城市 Cookie | 真实任务城市 440300；切换城市后跨城市任务应 403 | 浏览器任务切换后旧 Learning ID 不出现；API 权限/城市隔离测试 | 城市切换会刷新页面；历史任务可能同名，需要看任务 ID |
| 9 | 策略反思 | `/ai-agent` → 策略闭环 → 策略反思 | `POST/GET /api/agent/tasks/[id]/reflection`；`src/lib/agent/reflection/*` | Reflection `cmxmzl4nq0001ezu01wielkb7`，v3，completed，validation ok；DeepSeek Chat，42998/4189 tokens，15371 ms | Phase 1.0 引擎 24/24；真实记录复核 | 本次不重新调用模型；v1/v2 曾 validation_failed，保留历史版本 |
| 10 | 反事实分析 | `/ai-agent` → 策略闭环 → 反事实 | `.../counterfactual/*`；`counterfactual-engine.ts` | Scenario `cmxn1ptf20001ezr8g0nca4jq`；Analysis `cmxn1wtlr0001ezmsm3vcwx40`，v4，completed，validation ok，`potentially_improved` | Phase 1.2 API 23/23；服务层 53/53；真实分析 v4 | DB `modelName` 为空，不推断具体模型；潜在改善不等于已验证收益 |
| 11 | 人工审批 | `/ai-agent` → 策略闭环 → 人工审批 | `.../approval/*`；`strategy-approval.ts` | Approval `cmxobzzcl002nezm873i2qqef`，approved，admin；maxToolCalls=28，maxDurationMs=180000，allowScopeExpansion=false | Stage 3 API 覆盖创建/批准/拒绝/取消/重复审批；真实审批记录 | 并发审批 `changed` 标记可能双 true（已知限制） |
| 12 | 真实只读执行 | `/ai-agent` → 策略闭环 → 真实执行 | `.../execution/*`；`strategy-execution.ts`；`strategy-execution-plan.ts` | Execution `cmxobzzfz002rezm85tpeokin`，completed，20/20 `ok_real`，`isSimulated=false`，1346 ms | Stage 3 API 28 PASS；真实执行 20/20；执行前后计数不变 | 执行中取消未完成 HTTP 层 E2E；部分成功未在 HTTP 层真实制造 |
| 13 | 结果评估 | `/ai-agent` → 策略闭环 → 结果评估 | `StrategyOutcome`、`StrategyEffectiveness` | Outcome `cmxoc00rq003yezm8p1ifet1e` observed；Effectiveness `cmxoc00rz0040ezm8ne15u0lb` `no_measurable_improvement` | Stage 3 API 覆盖 outcome/effectiveness 读取；真实结果 | 证据增量/决策改变/假设变化/新风险均为 unknown；不能证明商业收益 |
| 14 | 候选学习 | `/ai-agent` → 策略闭环 → 学习记录 | `.../learning`；`strategy-learning.ts` | Learning `cmxoc00sc0042ezm8obugigen`，candidate，confidence `observed_execution` | Stage 3 API 覆盖 learning 读取；真实记录 | 仍是 candidate；未 validated；未自动训练；不能称为最佳策略 |
| 15 | 模型配置安全 | `/settings`（配置页）；`/ai-agent` 模型选择 | `GET/POST /api/model-config`；`src/lib/ai-agent/llm.ts` | DTO 仅 `apiKeyHint`；服务端 AES 加密；无明文/密文返回 | 代码审计；页面加载无自动模型调用 | 本次未做真实模型连通性测试；不消耗 Token |
| 16 | 空态 / 错误态 / 数据不足 | `/ai-agent` 各面板 | 各读取 API 的 4xx/5xx；前端 `error/missing/loading` | 三个被阻止分析：`cmxn23k8r0001ez0gah5j19yv`、`cmxn21vyx0001ezv485drcbh0`、`cmxn1zo2b0001ez0snnzqiq93` | 浏览器错误态验收；Stage 3 异常矩阵 | 不保证所有异常都有独立页面；部分为横幅提示 |
| 17 | 历史数据完整性 | `/ai-agent` 左栏、报告 | 只读查询；决策追加保护 | 63 个历史调查、多个历史报告；真实链路记录仍在 | 执行前后计数 `AgentToolCall 20→20`、`AgentEvidence 20→20`、`StrategyTask 15→15` | 历史测试任务造成同名报告，属于历史数据，不删除 |
| 18 | Git / 部署状态 | 无页面 | `git status`、`git rev-parse` | `main`，HEAD `5991cf3...`，dirty；无 commit/push/deploy | 最终验收 Git 审计 | 未部署线上；不能宣称线上验收 |

## 2. 真实链路 ID 清单

### 2.1 调查任务

- Task：`cmxmyf0pz0002ez4gtlbawgo7`
- 城市：深圳市 `440300`
- 状态：`succeeded`
- 规模：15 StrategyTask / 20 AgentToolCall / 20 AgentEvidence
- 假设：11（3 supported / 5 inconclusive / 3 rejected）
- 调整：4
- 风险质疑：5（4 high）
- 决策：`cmxmyfpfd0071ez4gopdwzpch`，`further_investigation`

### 2.2 策略闭环

| 对象 | ID | 状态 |
|---|---|---|
| Reflection | `cmxmzl4nq0001ezu01wielkb7` | v3, completed, validation ok |
| Scenario | `cmxn1ptf20001ezr8g0nca4jq` | investigation_order |
| Analysis | `cmxn1wtlr0001ezmsm3vcwx40` | v4, completed, potentially_improved |
| Approval | `cmxobzzcl002nezm873i2qqef` | approved, admin |
| Execution | `cmxobzzfz002rezm85tpeokin` | completed, 20/20 ok_real |
| Outcome | `cmxoc00rq003yezm8p1ifet1e` | observed |
| Effectiveness | `cmxoc00rz0040ezm8ne15u0lb` | no_measurable_improvement |
| Learning | `cmxoc00sc0042ezm8obugigen` | candidate |

### 2.3 真实模型调用

- 主任务 `cmxmyf0pz...`：5 次 `StrategyModelCall`（DeepSeek Chat）：strategy、hypothesis、adjustment×2、challenge；全部 `accepted=true`，`validationResult.ok=true`。
- Phase 1 真实任务 `cmxo47bx40006ezusr83ezetb`：5 次模型调用，3 accepted / 2 rejected；说明服务端会拒绝不合格模型输出。
- 本次最终验收**没有**新增模型调用，不消耗 Token。

### 2.4 测试证据

| 测试 | 结果 | 性质 |
|---|---|---|
| `npm run typecheck` | PASS | C |
| `npm run build` | PASS | C |
| Stage 3 API/异常 | 28 PASS / 1 PARTIAL（B13 执行中取消）/ 1 NOT_COVERED（B15 HTTP 部分成功）/ 0 FAIL | C |
| Phase 1.2 API | 23/23（独立克隆库 `chargemind_phase12_test`） | C |
| Phase 1.2 服务层 | 53/53（独立克隆库；含注入 runner 的部分成功/全失败/取消/并发） | C |
| Phase 1.0 引擎 | 24/24 | C |
| V2.9 策略 | 37/37 | C |
| Phase 2 引擎 | 9/9 | C |
| Phase 2 空间 API | 29/29 | C |
| 单元测试 | 26/26 | C |
| 浏览器真实交互 | 六模块全部 true，consoleErrors=[]，1280/1440 无横向溢出 | B/C |
| 真实执行只读检查 | 20/20 `ok_real`，`isSimulated=false`，计数不变 | A/B |

## 3. 评审现场可复核的最小证据包

如果评委只给 2 分钟核查，按顺序展示：

1. **任务页**：`/ai-agent?task=cmxmyf0pz0002ez4gtlbawgo7`，15 任务 / 20 调用 / 20 证据。
2. **策略与决策**：11 假设 / 4 调整 / 5 质疑 / `further_investigation`。
3. **策略闭环**：六个模块的真实 ID。
4. **真实执行**：`cmxobzzfz002rezm85tpeokin`，20/20 `ok_real`，`isSimulated=false`。
5. **结果评估**：`no_measurable_improvement`，unknown 字段。
6. **学习记录**：`candidate`，不是 validated。
7. **Git**：dirty，无 commit/push/deploy。

## 4. 不能写成“已完成”的内容

- “策略已证明能提升商业收益” — 没有证据。
- “候选学习已 validated” — 实际是 candidate。
- “线上验收完成” — 未部署线上。
- “执行改变了原决策” — 原决策仍是 `further_investigation`。
- “执行产生了新证据” — `evidenceProduced` 为 unknown。
- “所有异常都已覆盖” — B13 PARTIAL、B15 NOT_COVERED。
- “并发审批完全一致” — changed 标记可能双 true。
