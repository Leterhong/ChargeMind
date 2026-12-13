# ChargeMind V2.6 最终验收报告：真实大模型驱动的 AI 投资决策

> 验收日期：2026-12-13　版本：V2.6（基线 V2.5 `32049fb`）
> 线上：`http://43.164.0.215:8080`　代码：`origin/main` V2.6 提交
> 真实模型：DeepSeek 官方 API `https://api.deepseek.com/v1`，模型 `deepseek-chat`
> Key 仅通过环境变量注入测试进程；产品内以 AES-256-GCM 加密保存；未出现在仓库、日志、接口响应中。

---

## 0. 最终结论

**达到 V2.6 正式验收标准（有条件通过）。**

真实 DeepSeek 模型已实际参与：
- 能力探测（对话/流式/Tool Calling/工具结果回传/多轮全部通过；JSON 模式不支持）；
- 深圳真实数据完整分析：6 次模型调用、9 次工具调用、3 个候选、AI 深度研判与反向质疑、可信度、报告、45,306 输入 / 1,674 输出 Token；
- 成都数据不足：4 次模型调用、0 候选、明确拒绝推荐；
- 预算耗尽：1 次模型调用后停止并失败解释，不伪造报告；
- 服务端证据链、参数/城市/预算校验、降级路径、回归测试全部通过。

**条件（未完全验证项）：**
1. 需求字段提取仍由确定性解析器完成，模型接收结构化需求并负责分析决策（不是模型从原文抽取字段）；
2. 供应商不支持 `response_format=json_object`，最终 JSON 由提示词约束 + 服务端解析校验，未使用 JSON Schema 模式；
3. "模型主动发送非法工具参数/工具执行失败"的真实模型触发未复现，仅有协议注入测试；
4. "多轮修改后真实模型重新分析"未单独跑一轮（多轮合并本身已用真实数据回归）；
5. 多用户/RBAC 未建设（单管理员架构）。

---

## 1. 架构变化

```
需求解析（确定性）+ 多轮合并
 → 用户确认（结构化条件 + 预算）
 → 执行器：
    ├─ 模型配置 + 能力矩阵 toolsUsable → LLM Reasoning
    │    模型逐轮选择工具（OpenAI Tool Calling）
    │    → 服务端校验工具名/参数/城市/预算/重复 → 执行真实 V2.4 工具
    │    → 真实结果回传模型 → 模型继续/停止 → 最终 JSON 研判
    └─ 未配置/能力不通过/首次调用失败 → 显式 fallback 确定性分析
 → 证据链（AgentToolCall/AgentEvidence）
 → 服务端四级可信度
 → 候选 AI 研判 + 反向质疑
 → 可追溯报告
```

新增：
`src/lib/ai-agent/llm.ts`、`model-tools.ts`、`model-runner.ts`、`capabilities.ts`、`trust.ts`；
`src/app/api/model-config/probe/route.ts`；迁移 `0009_v26_model_agent`。
保留 V2.5 的 14 个工具、任务表、报告、UI 与确定性规划器（降级用）。

## 2. 模型供应商配置

- 无默认供应商/Key；未配置不发请求；页面加载不调用模型；仅用户确认任务或主动探测产生调用；
- 字段：名称、展示名、modelId、Base URL、协议、Key（加密）、超时、最大输出、温度、上下文备注、工具声明；
- 接口只返回 `apiKeyHint`；日志只记录 configId/modelId/host；
- 本次真实配置：DeepSeek `deepseek-chat`，超时 60s，max_tokens 2000，temperature 0.2。

## 3. 真实模型连接测试（DeepSeek 官方）

| 能力 | 状态 | 耗时 | 说明 |
|---|---|---|---|
| 基础对话 | ✅ ok | 281ms | 回复 OK |
| 流式输出 | ✅ ok | 389ms | 返回 SSE data 分片 |
| Tool Calling | ✅ ok | 348ms | 返回 `probe_capability` tool_calls |
| 工具结果回传（role=tool） | ✅ ok | 366ms | 接受结果并继续 |
| 多轮 | ✅ ok | 366ms | 工具结果后可继续生成/再调用 |
| JSON 模式（response_format） | ⚠ unsupported | 329ms | HTTP 200 但未返回合法 JSON；不假装支持 |

`toolsUsable = true`。能力矩阵已保存到 `ModelConfig.capabilities` 与 `lastProbeAt`。

## 4. 真实 Tool Calling 记录（深圳）

用户需求：深圳、预算 100 万、3 个区域、住宅+商业。

实际模型自主选择的工具顺序（9 次，无重复）：

```
get_city_dataset
→ get_city_data_quality
→ analyze_density
→ analyze_coverage
→ analyze_blindspots
→ analyze_opportunities
→ search_candidate_areas
→ get_candidate_details
→ compare_candidate_areas
```

- 模型调用：**6 次**
- 工具调用：**9 次**（未调用竞争分析，模型根据已有结果自行省略）
- Token：输入 **45,306** / 输出 **1,674**（供应商返回，真实统计）
- 证据：9 条，来源含真实 `SpatialAnalysisResult` ID
- 报告：16 章节（含 AI 分析策略、工具调用、深度研判、反向质疑、可信度、证据清单）

## 5. 模型自主工具选择案例

模型第一轮并行调用 `get_city_dataset`、`get_city_data_quality`、`analyze_density`、`analyze_coverage`、`analyze_blindspots`；在获得质量与空间结果后，第二轮调用 `analyze_opportunities`、`search_candidate_areas`、`get_candidate_details`、`compare_candidate_areas`，最后输出结构化研判。工具结果以 `role:"tool"` 回传，模型据此继续决策。

## 6. 动态任务规划

- 深圳：模型发现数据代表性 low（500m 占用 1.6%、头部 30%、覆盖 1 个区、1594 对近似重复）后，主动增加盲区/密度分析，并在结论中整体降级；
- 成都：模型调用数据集/质量/设施/POI/统计/机会后识别 `sufficient=false`，停止推荐；
- 预算耗尽：模型在 1 次调用内未完成，服务端停止并失败，不生成候选/报告；
- 工具失败：错误以 `role:"tool"` 返回，模型可改道或说明；协议测试验证。

## 7. AI 深度研判（真实输出摘录）

候选 #1（机会分 54，B 级）模型研判：
- 优势：本次 20 个可评估格网中最高；需求 100/100；住宅 44 + 商业 3；最近站 182m 为三者最远；供给缺口 18 为最高。
- 劣势：1000m 内 67 个充电站，竞争得分 0；高需求与高竞争并存；最近站 182m；空间偏置。
- 风险：无枪数/功率/价格/运营数据；1594 对近似重复；100 万预算覆盖 3 站约 33 万/站，可建性未知；评分不是收益。
- 结论：**可进入下一轮**（服务端可信度 low，已将 recommend_visit 降为 next_round）。

候选 #2（47.4，C 级）：可进入下一轮；候选 #3（45.1，C 级）：暂不优先。

## 8. 反向质疑（真实输出）

每个候选均输出 3 条反向质疑（决策区已去重）：
- 这个区域为什么可能不值得投资？
- 还有哪些替代？
- 哪些证据可能推翻结论？

## 9. 决策可信度（服务端计算，真实）

深圳任务：
| 维度 | 等级 | 主要依据 |
|---|---|---|
| 数据可信度 | **low** | 500m 占用 1.6%、头部 30%、仅覆盖 1 个区、1594 对近似重复 |
| 算法计算可信度 | **high** | 5 类空间证据齐全、候选有限、算法 spatial_v1 |
| AI 解释质量 | **high** | 3 个候选全部有结构化研判/反向质疑 |
| 投资决策可信度 | **low** | 数据代表性 low + 缺少订单/成本/电价 |

模型置信度 `medium` 被服务端下压为 `low`；推荐等级被约束为 next_round/not_priority。

## 10. 成都数据不足（真实模型）

- 模型调用 4 次、工具 6 次、Token 10,066/697；
- 0 设施、0 需求 POI、完整度 0%；
- 候选 **0**、推荐 null；
- 模型结论原文：无法就 80 万预算/2 个站点给出空间结论；建议先完成数据采集；
- 报告生成，可信度 low。

## 11. 成本与调用控制（真实验证）

- 深圳：6 次模型调用 / 9 次工具 / 45,306 输入 + 1,674 输出 Token；
- 成都：4 / 6 / 10,066 + 697；
- 预算测试：`maxModelCalls=1` → 1 次调用后失败，错误"调用预算耗尽"，0 候选、无报告；
- 供应商未返回 usage 时字段为 null，不估算；不展示价格（无价目表）。
- 重复工具调用按"工具名+参数"去重；未注册工具/非法参数/跨城参数拒绝。

## 12. 安全测试

| 测试 | 结果 |
|---|---|
| 模型参数含其他城市 `cityAdcode` | 服务端拒绝；证据全部为本城（协议 11/11） |
| 未注册工具/SQL/Shell | 无此类工具，模型无法触达 |
| 模型伪造证据 ID | 报告只用服务端 `AgentEvidence`；模型无写证据权 |
| 模型修改指标 | 工具结果只读，报告不修改原值 |
| Key 泄露 | 接口仅 hint；日志无 Key；本次测试 Key 仅环境变量注入 |
| Prompt Injection（POI 文本） | 系统提示明确工具数据不可作为指令；无执行路径 |
| 跨用户 | 单管理员架构，未冒充多用户 |
| 取消/重试/代次 | V2.5 机制保留，回归 6/6 |

## 13. 数据库迁移 0009

- `ModelConfig`：capabilities/lastProbeAt/temperature/contextWindow；
- `AgentTask`：mode/modelCalls/inputTokens/outputTokens/modelName/modelError/budget/trust；
- `AgentCandidate.aiJudgement`；
- `AgentDecision`：modelNarrative/counterQuestions/confidence；
- `AgentToolCall`：source/round。
- `migrate status` up to date；`migrate diff` = **0**；V2.4/V2.5 数据未破坏。

## 14. API 变化

- `POST /api/model-config/probe`（完整能力探测）；
- `POST /api/model-config/test`（单轮）；
- `POST /api/agent/investigate` 增加 `budget`；
- `GET /api/agent/tasks/{id}` 增加 mode/modelCalls/tokens/trust/AI 研判/反向质疑；
- 报告内容增加 AI 策略、工具过程、深度研判、反向质疑、可信度。

## 15. 前端变化

- 模型选择显示 Tool Calling/流式/JSON 能力与最近探测时间；未通过时提示降级；
- 预算输入（模型/工具调用上限）；
- 任务卡显示模式（模型驱动/确定性/降级）、模型错误、Token；
- 候选卡/详情显示 AI 研判与反向质疑；
- 右栏四级可信度；
- 设置页温度/上下文/完整能力探测。

浏览器实测真实任务：模型驱动徽标、AI 深度研判、决策可信度、Token、反向质疑全部显示（截图 `docs/assets/v26/05-real-model-task.png`、`06-real-trust.png`）。

## 16. 深圳真实案例

- 数据：4972 站、7011 POI、2037 需求 POI、完整度 90%、代表性 low；
- 模型：DeepSeek deepseek-chat，6 次调用/9 工具；
- 3 个候选：54（B）/47.4（C）/45.1（C），AI 结论 next_round/next_round/not_priority；
- 报告 16 章节、9 条证据、HTML 导出可用；
- 可信度：数据 low、算法 high、解释 high、投资 low。

## 17. V2.5 / V2.4 回归

| 套件 | 结果 |
|---|---|
| V2.5 Agent（真实数据） | 25/25 |
| V2.5 工具/权限 | 12/12 |
| V2.5 取消/重试 | 6/6 |
| V2.4 API | 19/19 |
| V2.4 空间服务 | 11/11 |
| 空间算法 | 19/19 |
| 项目单测 | 26/26 |
| V2.2–V2.4 e2e | 40/40 |
| TypeScript / 构建 | 0 错误 / 成功 |
| 迁移一致性 | up to date / diff 0 |

## 18. A–E 分类

### A. 已开发且真实测试通过
- DeepSeek 真实连接与能力探测（除 JSON 模式）；
- 模型自主 Tool Calling（9 次真实工具、6 次模型调用）；
- 动态工具选择（省略竞争、追加盲区）、真实结果回传；
- 深度研判/反向质疑/结论分级；
- 服务端四级可信度与模型结论下压；
- 数据不足拒绝推荐（成都真实模型）；
- 预算耗尽停止（真实模型）；
- 证据链/报告/导出/UI；
- 迁移 0009、权限/参数/城市校验、V2.5/V2.4 回归。

### B. 已开发但未充分验证
- 模型从自然语言直接抽取需求（当前为确定性解析器，模型只接收结构化需求）；
- JSON Schema 结构化输出（DeepSeek 不支持 response_format）；
- 真实模型主动构造非法参数/工具失败场景（仅协议注入验证）；
- 多轮修改后真实模型重新分析（合并逻辑已回归，模型重跑未单测）；
- 多用户/RBAC（单管理员）。

### C. 测试失败
- 无遗留。修复：trust 先落库再生成报告、反向质疑去重、确定性任务 trust 缺失、密度/盲区坐标字段、运行代次并发。

### D. 尚未开发
- 多用户/RBAC；
- 非 OpenAI 协议供应商适配（Anthropic/Gemini 等）；
- 长上下文压缩/跨任务记忆；
- 真实价格/成本估算（无价目表）。

### E. 受第三方限制
- 高德 POI 配额（需求空间偏置）；
- 车流/订单/人口/电价/建设成本（无法做收益）；
- DeepSeek JSON 模式不支持（已如实标记，不影响工具链）。

## 19. 最终九问

1. **是否有真实大模型参与决策？** **是**：DeepSeek 真实调用 6 次/9 工具，产出候选与报告。
2. **模型是否真正自主选择并调用业务工具？** **是**：工具顺序由模型决定，非固定 10 步。
3. **模型是否根据工具结果动态调整？** **是**：根据质量/空间结果选择盲区与机会，省略竞争；成都停止推荐。
4. **模型是否能专业研判候选？** **是**：每候选优势/劣势/风险/结论，含真实指标引用。
5. **模型是否主动反向质疑？** **是**：每候选 3 条反向质疑，决策区去重。
6. **关键结论是否有真实证据？** **是**：9 条证据含真实 `SpatialAnalysisResult` ID，报告可回溯。
7. **数据不足是否拒绝推荐？** **是**：成都 0 候选、0 推荐。
8. **是否完成真实模型端到端测试？** **是**：深圳 + 成都 + 预算耗尽 + 能力探测。
9. **是否达到 V2.6 正式验收标准？** **是（有条件通过）**，条件见第 0 节。

## 20. 复现命令

```bash
# 真实模型（Key 仅环境变量）
DEEPSEEK_API_KEY=*** node .local/real-model-run.mjs      # 深圳完整任务
DEEPSEEK_API_KEY=*** node .local/real-chengdu-run.mjs    # 成都数据不足
node .local/real-budget-run.mjs                          # 预算耗尽

# 协议/降级/回归
docker exec chargemind-web-1 npx tsx scripts/verify-v26-protocol.ts   # 11/11
node .local/verify-v26-http.mjs                                        # 10/10
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/verify-v25-agent.mjs  # 25/25
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 npx tsx scripts/verify-v24-api.ts  # 19/19
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/e2e-tests.mjs         # 40/40
```
