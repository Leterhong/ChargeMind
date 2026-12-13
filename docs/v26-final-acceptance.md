# ChargeMind V2.6 最终验收报告：真实大模型驱动的 AI 投资决策

> 验收日期：2026-12-13　版本：V2.6（基线 V2.5 `32049fb`）
> 线上：`http://43.164.0.215:8080`　代码：`origin/main` V2.6 提交
> 重要前提：本环境**没有可用的真实大模型凭证**（无 OpenAI/DeepSeek/ARK Key；Ollama 未安装、模型目录为空）。
> 因此：**真实模型连接、真实 Tool Calling、真实深度研判均无法在本环境验证**；本报告不把协议桩测试冒充真实模型测试。

---

## 0. 最终结论

**未达到 V2.6 正式验收标准。**

原因不是代码缺失，而是 V2.6 的核心验收项——"真实大模型参与实际业务决策"——在本环境无法执行：

- 真实模型连接/能力探测：**未执行**（无凭证）；
- 真实模型自主选择工具、多轮工具调用、工具结果回传：**未验证**；
- 真实模型深度研判/反向质疑/报告叙述：**未验证**；
- 已完成的是：模型驱动架构、Tool Calling 循环、能力矩阵、预算控制、可信度、报告/UI 升级，以及**用注入式假模型响应验证控制流**（11/11）与**确定性降级路径**（真实数据 10/10、V2.5 回归 25/25）。

> 一句话：**系统已经具备真实模型驱动能力，但"真实模型"这一关键条件未满足，不能判定 V2.6 通过。**

---

## 1. V2.6 架构变化

```
用户需求
 → 需求解析/多轮合并（V2.5 requirements）
 → 用户确认（结构化条件 + 预算）
 → 执行器选择模式：
     ├─ 模型配置 + 能力探测通过 → LLM Reasoning（tool-calling 循环）
     │    模型选择工具 → 服务端校验城市/参数/预算/重复 → 执行真实 V2.4 工具
     │    → 真实结果回传模型 → 模型决定继续/停止 → 最终结构化研判
     └─ 未配置/能力不通过/模型首次调用失败 → 显式 fallback（确定性 10 步）
 → 服务端证据链（AgentToolCall/AgentEvidence）
 → 服务端可信度（数据/算法/解释/投资四级）
 → 候选 AI 研判 + 反向质疑
 → 可追溯报告（真实证据 ID）
```

新增文件：

- `src/lib/ai-agent/llm.ts`：带 tools 的模型调用、usage 解析；
- `src/lib/ai-agent/model-tools.ts`：14 个工具的模型 JSON Schema（**不含 cityAdcode**）；
- `src/lib/ai-agent/capabilities.ts`：对话/流式/工具/工具结果/多轮/JSON 六项能力探测；
- `src/lib/ai-agent/model-runner.ts`：模型工具循环、预算、去重、证据、研判落库；
- `src/lib/ai-agent/trust.ts`：服务端四级可信度与结论封顶；
- `src/app/api/model-config/probe/route.ts`：完整能力探测 API。

保留：V2.5 的 `requirements/tools/executor/report` 与 V2.4 空间引擎；确定性规划器作为显式降级，不删除。

---

## 2. 模型供应商配置

- 无默认供应商/Key；未配置 → 不发起模型请求。
- 字段：名称/展示名/modelId/Base URL/协议/Key（AES-256-GCM）/超时/最大输出/温度/上下文备注/工具调用声明。
- Key 永不出接口；列表只显示 hint；测试/探测由用户主动触发。
- 新增 `complete capability probe`：对话、流式、Tool Calling、role=tool 回传、多轮、JSON；结果写入 `ModelConfig.capabilities` 与 `lastProbeAt`。
- 工具链可用判定：**tools.ok 且 toolResult.ok**；仅"声明支持"不算。

## 3. 真实模型连接测试

| 项目 | 结果 |
|---|---|
| 真实供应商连接 | **未执行（E：无凭证）** |
| 使用测试配置（`https://example.com/v1`，假 Key）探测 | chat=failed、tools=unsupported、toolsUsable=false；结果已落库、Key 未泄漏 |
| 不存在配置测试 | 404，且不自动调用 |
| 页面加载自动调用模型 | 无（只有用户确认任务或主动探测才请求） |

**结论：真实模型连接未验证。**

## 4. 能力探测结果（假 URL 测试配置）

```
chat: failed        （HTTP 非 2xx/无内容）
stream: unsupported
tools: unsupported
toolResult: unsupported
multiTurn: unsupported
json: unsupported
toolsUsable: false
```

这验证了探测**不会把不支持假装成支持**；不代表任何真实供应商的能力。

## 5. Tool Calling 测试记录

### 5.1 真实模型
**未执行（无 Key）。**

### 5.2 协议/控制流测试（注入假模型响应，**不是真实模型**）
`scripts/verify-v26-protocol.ts`，在服务器容器内运行，真实数据库/真实 V2.4 工具/真实空间结果，仅模型响应为注入：

| 检查 | 结果 |
|---|---|
| 模型选择工具并执行（dataset/quality/coverage/opportunity/candidates/compare） | ✅ 6 次工具、6 条证据 |
| 候选与 AI 研判落库 | ✅ 3 候选，全部含 aiJudgement |
| 可信度、模型叙事、报告 | ✅ 报告含 AI 研判/可信度 |
| 决策证据 ID 全部真实存在 | ✅ 6/6 |
| 空间证据可回溯 + 算法版本 | ✅ 2/2 |
| Token 统计（假模型返回 usage） | ✅ 300/150 |
| 预算耗尽 | ✅ 2 次模型调用后 failed 并解释 |
| 恶意 cityAdcode 参数 | ✅ 服务端拒绝；全部证据仍为 440300 |
| 结果 | **11/11** |

### 5.3 降级路径（真实数据，无模型）
`verify-v26-http.mjs`：创建不可用模型配置 → 任务 **mode=fallback**，明确提示"未通过 Tool Calling 探测"，仍用真实工具产出 3 候选；预算/Tokens 记录正确；可信度 low。**10/10**。

---

## 6. 模型自主工具选择案例

协议测试中，模型响应选择：`get_city_dataset` + `get_city_data_quality` + `analyze_coverage` → 下一轮 `analyze_opportunities` + `search_candidate_areas` + `compare_candidate_areas` → 最终 JSON。控制流、预算、参数校验、证据落库全部走通。

**但这是注入响应，不是真实模型的自主选择，不能作为"模型已自主决策"的验收证据。**

## 7. 动态任务规划

代码允许模型逐轮决定工具与停止条件；服务端强制：
- 数据不足时禁止 `search_candidate_areas`；
- 必须至少完成 opportunity/candidates（否则纠正一轮，仍缺失则失败）；
- 工具失败以 error 回传模型，模型可选择替代路径或说明；
- 重名/重参工具调用去重；工具/模型调用有上限。

真实模型是否按预期动态规划：**未验证**。

## 8. AI 深度研判与反向质疑

已实现：
- 最终 JSON 强制包含 `strengths/weaknesses/risks/counterQuestions/recommendation/confidence`；
- 报告新增"AI 深度研判与反向质疑"章节；
- 工作台候选卡与详情展示 AI 结论、优势、劣势、风险、反向质疑；
- 服务端可信度可下压模型推荐等级（low → recommend_visit 降为 next_round）。

协议测试验证了字段落库与报告呈现；**真实模型的研判质量未验证**。

## 9. 决策可信度计算

四类独立：
- **数据可信度**：500m 格网占用、头部集中度、区县覆盖、缓存中心、数据集完整度；
- **算法计算可信度**：完整度、空间证据数量、候选数；
- **AI 解释质量**：模型研判覆盖度/模式；
- **投资决策可信度**：前三者最小值；数据代表性 low 或需求样本不足 → 强制 low；缺少运营数据 → 明确不做收益测算。

深圳 fallback 实测：`investment=low`，原因含"需求 POI 空间代表性低、缺少车流/订单/成本"。

## 10. 成本与调用控制

- 任务预算：模型调用次数、工具调用次数、最大输入 Token、最长时间；
- 每次调用记录 modelCalls/toolCalls/耗时；usage 由供应商返回时记录，缺失则为 null（不估算）；
- 预算耗尽 → failed + 明确原因；不无限重试；
- 模型未配置/未主动确认 → 不调用，无费用；
- UI 显示模型调用、工具调用、Token（未提供则显示"未提供"）。

## 11. 安全测试

| 测试 | 结果 |
|---|---|
| 模型参数指定其他城市 | 服务端拒绝，证据仍为本城 |
| 工具参数 Schema | zod 严格校验 |
| 未注册工具 | 拒绝 |
| 模型伪造证据 ID | 报告只用服务端 AgentEvidence，模型无证据写入权 |
| 模型修改指标 | 服务端只读工具结果，报告不改原始值 |
| SQL/Shell/文件 | 无此类工具，模型无法触达 |
| Key 泄漏 | 列表/详情/探测响应均无 Key；协议测试配置也验证 |
| 提示注入（POI 文本） | 系统提示明确工具数据不可作为指令；无自动执行路径 |
| 跨用户 | 当前单管理员架构，无多用户数据；不能声称已支持 |
| 取消/重试/代次 | V2.5 机制保留，回归 6/6 |

## 12. 数据库迁移 0009

- `ModelConfig`：capabilities/lastProbeAt/temperature/contextWindow；
- `AgentTask`：mode/modelCalls/inputTokens/outputTokens/modelName/modelError/budget/trust；
- `AgentCandidate`：aiJudgement；
- `AgentDecision`：modelNarrative/counterQuestions/confidence；
- `AgentToolCall`：source/round。
- 服务器 `prisma migrate status` → up to date；`migrate diff` → **DIFF_EXIT=0**。
- V2.4/V2.5 数据未被破坏（回归通过）。

## 13. API 变化

新增/扩展：
- `POST /api/model-config/probe`（完整能力探测）；
- `POST /api/model-config/test`（单轮对话/工具探测，V2.5）；
- `POST /api/agent/investigate` 增加 `budget`；
- `GET /api/agent/tasks/{id}` 增加 mode/modelCalls/tokens/trust/AI 研判/反向质疑；
- 报告 API 内容新增 AI 章节。

## 14. 前端交互

- 模型选择显示 Tool Calling/流式/JSON 能力与最近探测时间；
- 未通过探测时明确提示"会降级"；
- 任务卡显示模式（模型驱动/确定性/确定性降级）、模型错误、预算、Token；
- 候选卡/详情显示 AI 研判与反向质疑；
- 右栏新增四级可信度；
- 设置页新增温度、上下文备注、"完整能力探测"；
- 浏览器实测：确定性模式任务 3 候选、可信度、预算输入、设置页探测按钮均正常（截图 `docs/assets/v26/`）。

## 15. 深圳真实案例

- 数据：4972 站、7011 POI、2037 需求 POI、完整度 90%、代表性 low（500m 占用 1.6%、头部 30%）。
- 未配置可用真实模型 → **确定性/降级模式**：3 候选（53.7/52.3/50.8，B 级），可信度 low，报告 13 章节、证据可追溯。
- 这不是"真实模型驱动"案例；仅证明业务工具链与降级路径。

## 16. 成都数据不足

确定性/降级模式：0 设施/0 需求 POI → 0 候选、0 推荐，明确"数据不足"并生成说明报告（V2.5 回归 25/25 覆盖）。真实模型是否也会拒绝：**未验证**（协议中通过服务端强制数据不足闸门，保证即使模型想推荐也不产候选）。

## 17. V2.5 / V2.2–V2.4 回归

| 套件 | 结果 |
|---|---|
| V2.5 Agent（真实数据、确定性） | 25/25 |
| V2.5 工具/权限 | 12/12 |
| V2.5 取消/重试 | 6/6 |
| V2.4 API | 19/19（一次网络抖动重跑） |
| V2.4 空间服务 | 11/11 |
| 空间算法 | 19/19 |
| 项目单测 | 26/26 |
| V2.2–V2.4 e2e | 40/40 |
| TypeScript | 0 错误 |
| 生产构建 | 成功 |
| 迁移一致性 | 0009 已应用，diff 0 |

## 18. A–E 分类

### A. 已开发且真实测试通过
- 模型配置扩展/Key 脱敏/CRUD；
- 能力矩阵探测（用测试 URL 验证失败路径与落库）；
- 模型驱动执行器架构、Tool Calling 循环、预算/去重/超时/参数与城市校验；
- 服务端四级可信度；
- AI 研判/反向质疑字段、报告与 UI 呈现；
- 确定性降级（真实数据 10/10）；
- 协议控制流（注入响应，11/11，明确不是真实模型）；
- 取消/重试/跨城/证据追溯；迁移 0009。

### B. 已开发但未充分验证
- 真实模型连接、流式、Tool Calling、工具结果回传、多轮、JSON（无凭证）；
- 真实模型自主选择工具、动态规划、深度研判与反向质疑质量；
- 真实 Token/费用统计（供应商未返回时标记未提供）；
- 浏览器端的模型驱动任务（因无模型，只验证了降级模式）。

### C. 测试失败
- 无遗留。修复过：确定性任务无 trust、密度/盲区坐标字段（V2.5 移交）、运行代次并发（V2.5）。

### D. 尚未开发
- 多用户/RBAC（当前单管理员）；
- 供应商专用适配（Anthropic/Gemini 等非 OpenAI 协议）；
- 模型上下文压缩/长会话记忆；
- 真实价格/成本估算（无价目表，不做假估算）。

### E. 受第三方限制
- **真实大模型 Key（本环境完全没有）**；
- 高德 POI 配额（需求空间偏置）；
- 车流/订单/人口/电价/建设成本（无法做收益）。

## 19. 最终九问

1. **是否有真实大模型参与决策？** **否（未验证）**：本环境无凭证，未发生真实模型调用。
2. **模型是否真正自主选择并调用业务工具？** **未验证**；协议桩验证了"若模型返回 tool_calls，服务端能真实执行"，不等于真实模型行为。
3. **模型是否根据工具结果动态调整策略？** **未验证**（代码支持多轮；真实模型未测）。
4. **模型是否能专业研判候选？** **未验证**（结构、报告、UI 已实现；协议桩验证字段落库）。
5. **模型是否能主动反向质疑？** **未验证**（schema/报告/UI 已实现）。
6. **关键结论是否都有真实证据？** **是**：报告数值来自真实工具结果与 `SpatialAnalysisResult`，证据 ID 真实存在（协议 6/6）。
7. **数据不足是否拒绝推荐？** **是**：服务端强制闸门，成都 0 候选；即使模型给候选也会被忽略。
8. **是否完成真实模型端到端测试？** **否**。
9. **是否达到 V2.6 正式验收标准？** **否**（核心"真实模型参与"未满足）。

## 20. 必须完成（达到验收前）

1. **提供真实模型 Key**（用户主动配置，不得内置）；
2. 执行完整能力探测，确认 `tools.ok + toolResult.ok`；
3. 用真实模型跑深圳完整场景，保存 tool_calls/最终 JSON/证据/Token；
4. 用真实模型跑成都数据不足、预算修改、工具失败、预算耗尽、跨城参数；
5. 人工审阅模型研判/反向质疑质量，确认未编造数字；
6. 修复真实模型暴露的协议兼容问题（tool 消息/多轮/JSON/usage）；
7. 之后再判定 V2.6 是否通过。

在此之前，V2.6 只能判定为：**架构完成、真实模型未验证、未通过正式验收**。

## 21. 真实模型连接尝试（2026-12-13 补充）

用户提供了一个 DeepSeek Key（按要求仅通过环境变量注入，未写入代码/仓库/日志），使用官方端点实测：

```
POST https://api.deepseek.com/v1/chat/completions
→ 401 {"error":{"message":"Authentication Fails, Your api key: ****d5ee is invalid ...","code":"authentication_error"}}

POST https://api.deepseek.com/chat/completions
→ 401 同上
```

结论：**该 Key 被 DeepSeek 官方判定为 invalid**（格式为 UUID，官方 Key 通常为 `sk-...`）。测试用的 ModelConfig 已删除，未保留该 Key；未产生任何真实模型调用/费用。

因此真实模型链路仍未验证。需要用户提供：
1. 有效的 DeepSeek 官方 Key；或
2. 若使用第三方网关/火山方舟等，请提供对应的 Base URL 与模型 ID（不同供应商的 Key 不能混用）。

## 22. 复现命令

```bash
# 协议/控制流（注入假模型响应，非真实模型）
docker exec chargemind-web-1 npx tsx scripts/verify-v26-protocol.ts   # 11/11

# 能力探测 + 降级路径（测试配置，非真实 Key）
node .local/verify-v26-http.mjs                                        # 10/10（本机脚本）

# V2.5/V2.4 回归
docker exec chargemind-web-1 node /app/verify-v25-cancel.mjs           # 6/6
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/verify-v25-agent.mjs  # 25/25
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 npx tsx scripts/verify-v24-api.ts  # 19/19
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/e2e-tests.mjs         # 40/40
```
