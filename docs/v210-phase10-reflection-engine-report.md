# ChargeMind V2.10 Phase 1.0 — AI 策略复盘引擎交付报告

> 范围：Phase 1.0「真正的 AI 策略复盘」后端实现与验收。
> 本阶段仅完成复盘引擎、持久化、API、真实模型验证与回归；**未进入 Phase 1 后续阶段，未创建提交，未 push Git**。

## 1. 结论

Phase 1.0 后端主链路已经完成并跑通：

```text
确定性事实快照（只读数据库）
  → 受预算/超时约束的用户配置模型调用
  → JSON 解析 + Zod 结构校验
  → 事实一致性校验
  → findings 与完整审计字段事务落库
```

- 真实 DeepSeek Chat 已成功生成一次可审计的 AI 复盘：`cmxmzl4nq0001ezu01wielkb7`，`status=completed`，`validationStatus=ok`。
- 该复盘包含 4 条 findings，输入 42,998 tokens、输出 4,189 tokens、延迟 15,371 ms，模型为 `DeepSeek Chat`，provider host 为 `api.deepseek.com`。
- 事实快照、模型调用、校验、持久化、HTTP API 和 Phase 0/0.1 回归均已验证。
- 本地迁移 `0021` 已应用；迁移前备份已落盘。
- 当前工作区没有 Phase 1.0 提交；4 个用户 V2.9 文档未被修改或覆盖。

## 2. 起点与边界

### 2.1 起点

| 项目 | 值 |
|---|---|
| 项目根 | `G:\ChargeMind` |
| 分支 / HEAD | `main` / `5dc7dcb` |
| Phase 0.1 主提交 | `cb88f6a feat(v2.10): complete strategy evidence attribution chain` |
| Phase 0.1 之后文档提交 | `ebb3858`、`134b371`、`5dc7dcb` |
| 本地数据库 | PostgreSQL `127.0.0.1:55432/chargemind` |
| 迁移数量 | 21 |
| Phase 1.0 迁移 | `prisma/migrations/0021_v210_phase10_reflection/migration.sql` |

### 2.2 本阶段只做什么

- 复用 Phase 0/0.1 已经建立的策略事实链：`StrategyPlan → StrategyTask → AgentToolCall → AgentEvidence → InvestigationHypothesis → AgentDecision`。
- 新增 AI 复盘事实快照、结构化输出协议、严格事实校验、模型调用审计和 API。
- 保持 Phase 0 确定性复盘完全兼容。

### 2.3 本阶段不做什么

- 不做前端复盘工作台。
- 不修改历史提交 `a377962` 或 Phase 0.1 基线。
- 不猜测回填历史证据—假设关系。
- 不进入 Phase 1 后续阶段。
- 不提交、不 push Git。
- 不覆盖 4 个用户 V2.9 文档：
  - `docs/v29-phase1-audit.md`
  - `docs/v29-phase1-progress.md`
  - `docs/v29-phase2-1-progress.md`
  - `docs/v29-phase2-audit.md`

## 3. 架构与调用链

### 3.1 代码分层

| 层 | 文件 | 职责 |
|---|---|---|
| 事实快照 | `src/lib/agent/reflection/reflection-context.ts` | 只读真实表，构建确定性 `ReflectionContext`，生成稳定指纹 |
| 输出协议 | `src/lib/agent/reflection/reflection-schema.ts` | Zod 定义 11 个复盘区块和 findings 结构 |
| 系统提示词 | `src/lib/agent/reflection/reflection-system-prompt.ts` | 事实边界、输出长度、JSON 协议、禁止事项 |
| 事实校验 | `src/lib/agent/reflection/reflection-validator.ts` | ID 归属、决策不可改写、历史未知、关系一致性、工具/数字校验 |
| 复盘引擎 | `src/lib/agent/reflection/reflection-engine.ts` | 预算检查、并发锁、模型调用、解析、校验、事务持久化、版本管理 |
| 持久化 DTO | `src/services/strategy-reflection.ts` | 扩展 ReflectionDto/findings 映射，兼容确定性复盘 |
| API | `src/app/api/agent/tasks/[id]/reflection/**` | 读取、生成、事实快照、单次详情 |

### 3.2 一次 AI 复盘的执行顺序

1. `buildReflectionContext` 读取任务、计划、策略任务、工具调用、证据、假设、调整、当前决策、决策历史。
2. 计算 `inputFingerprint`（SHA-256，排除 `generatedAt`）。
3. 校验：
   - 任务必须已结束（不是 `queued/running`）；
   - 任务必须有 `modelConfigId`；
   - 模型必须启用且协议为 `openai_chat_completions`；
   - 上下文大小不超过 160,000 字符；
   - 估算输入 token 不超过任务 `maxInputTokens`。
4. 在事务中锁 `AgentTask` 行，创建或复用 `ai_reflection` 行。
5. 调用真实 `chatWithTools`，注入系统提示词和 `deterministic_json_context`。
6. 解析 JSON → Zod 校验 → `validateReflectionOutput` 事实校验。
7. 只有全部通过才写入 `ReflectionFinding`；失败保留原始输出、结构化中间结果、错误和 token/latency。
8. 成功版本写入审计字段；如果它替代了旧的成功版本，旧版本标记 `superseded`，不删除。

## 4. 数据模型与迁移

### 4.1 `StrategyReflection` 扩展

新增字段：

| 字段 | 用途 |
|---|---|
| `engine` | `deterministic` / `ai`，默认 `deterministic`；老数据不回填 |
| `inputSnapshot` | 模型实际使用的确定性事实快照 |
| `inputFingerprint` | 事实输入稳定指纹；同输入幂等 |
| `structuredResult` | 通过校验的结构化输出 |
| `rawModelOutput` | 模型原始输出，最多保留 30,000 字符用于审计 |
| `modelConfigId` / `modelProvider` / `modelName` | 模型配置与审计来源 |
| `promptVersion` | `v210-phase1.0-reflection-v1` |
| `inputTokens` / `outputTokens` / `latencyMs` | 资源审计 |
| `validationStatus` | `pending` / `ok` / `validation_failed` / `error` / `cancelled` |
| `validationErrors` | 校验错误与 warning |
| `errorMessage` | 失败原因 |
| `startedAt` / `finishedAt` | 调用时间边界 |

新增索引：`[taskId, engine, status]`。

### 4.2 `ReflectionFinding` 扩展

新增：

`title`、`description`、`relatedTaskIds`、`relatedHypothesisCodes`、`relatedDecisionRevisionIds`、`factualBasis`、`confidence`、`limitation`。

原有 `evidenceIds` 继续保存证据 ID；DTO 同时提供语义更清晰的 `relatedEvidenceIds` 别名。

### 4.3 迁移

`prisma/migrations/0021_v210_phase10_reflection/migration.sql`：

- 只做 `ADD COLUMN` 和 `CREATE INDEX`；
- 不 `DROP`、不改写、不回填历史行；
- 历史确定性复盘的 `engine` 自动取默认值 `deterministic`。

迁移前备份：

```text
G:\ChargeMind\.local\backups\v210-phase10-before-20261214-155440.dump
3,723,194 bytes
SHA256 9AD550BD0D1C404ED649DCA632B4A0BF1697EA1E83A2939316A0421824AEA957
```

## 5. 确定性事实快照

### 5.1 数据来源

`reflection-context.ts` 从真实表读取：

- `AgentTask`、`Investigation`；
- `StrategyPlan`、`StrategyTask`、`StrategyAdjustment`；
- `AgentToolCall`、`AgentEvidence`；
- `EvidenceHypothesisRelation`；
- `InvestigationHypothesis`；
- `AgentDecision`、`DecisionHypothesis`、`DecisionRevision`；
- `StrategyModelCall`（只读审计统计）。

### 5.2 关键约束

- 证据与假设的关系只从 `EvidenceHypothesisRelation` 读取，**不根据 `evidenceIds` 数组猜测**。
- 决策与假设的关系只从 `DecisionHypothesis` 读取。
- 历史证据保持 `legacy_unknown`；`unattributable/pending/inconclusive/not_used` 原样保留。
- `timeliness`、`spatialCoverage`、`sourceCredibility` 没有可靠来源时显式写 `unknown`，不拿采集时间或推测值补齐。
- `generatedAt` 只用于展示，不参与指纹；同一事实输入两次构建得到相同 `inputFingerprint`。
- 大字段使用有界 preview，但 ID、状态、关键计数不删除。

### 5.3 真实任务快照

真实任务 `cmxmyf0pz0002ez4gtlbawgo7`：

| 项目 | 值 |
|---|---|
| 城市 | `440300` |
| 策略计划 | `cmxmyf0ra0004ez4g0tkltmcv` |
| 模型配置 | `cmxmpva0h0007ez08wjo8vo65` |
| 最终决策 | `further_investigation` |
| 策略任务 | 15 |
| 工具调用 / 证据 | 20 / 20 |
| 假设 | 11 |
| 调整 | 4 |
| 模型调用 | 5 |
| 决策历史版本 | 1 |
| 快照大小 | 约 102,850 字符 |
| HTTP context 指纹 | `3bd0ee9eed34...`（完整 64 位由 API 返回） |

两次构建指纹一致；历史未知项、时效未知、覆盖未知、可信度未知均保留。

## 6. 模型输出协议与提示词

### 6.1 协议区块

`REFLECTION_OUTPUT_SCHEMA` 强制以下结构：

1. `summary`
2. `objective_review`
3. `strategy_review`
4. `hypothesis_review`
5. `evidence_review`
6. `decision_review`
7. `data_gaps`
8. `findings`
9. `next_investigation_recommendations`
10. `limitations`
11. `model_metadata`

每条 finding 必须包含：

```text
findingCode / category / severity / title / description /
relatedTaskIds / relatedEvidenceIds / relatedHypothesisCodes /
relatedDecisionRevisionIds / factualBasis / confidence / limitation
```

### 6.2 提示词约束

`reflection-system-prompt.ts` 明确要求：

- 只输出 JSON，不输出 Markdown 或解释；
- 只能引用事实快照中的 task/evidence/hypothesis/revision/工具/数字；
- `legacy_unknown` 只能写“无法确认”；
- `inconclusive` 不得写成已验证；
- `not_used` 不得写成影响决策；
- 建议不得写成已执行；
- 不得改写 `decisionType`；
- `validationCapability.status=unavailable` 的假设必须写“当前无法验证”；
- 不把工具调用成功等同于策略有效。

提示词版本：`v210-phase1.0-reflection-v1`。

## 7. 事实校验器

`validateReflectionOutput` 返回 `{ ok, errors, warnings }`。任何 error 都会让复盘进入 `validation_failed`，且不写入 findings。

已实现规则：

| 规则 | 行为 |
|---|---|
| 事实 ID 归属 | finding 引用的 task/evidence/hypothesis/revision 必须存在且属于当前任务 |
| finding 至少一个事实引用 | 空引用直接拒绝 |
| 决策不可改写 | `decision_review.decisionType` 必须等于事实最终决策 |
| 历史未知 | `legacy_unknown` 不得被描述为支持/证实/成立 |
| 未使用证据 | `not_used` 不得被描述为支持最终决策 |
| 不确定证据 | `inconclusive` 不得被描述为已验证 |
| 未归因证据 | `pending/unattributable` 不得被描述为确定结论 |
| 假设状态 | 未 supported 的假设不得写成已验证/成立 |
| 关系一致性 | 一对一 evidence+hypothesis 且声称支持/反对时，关系类型必须匹配 |
| 工具真实性 | 不存在的工具必须标记 `unavailable`；空工具不能标记 `available` |
| 建议不得写成已执行 | 匹配“已执行/已调用/执行成功”等措辞则拒绝 |
| 数字真实性 | finding 的 `factualBasis` 中 ≥100 的数字必须来自事实快照 |
| 假设可验证性 | 无验证规则却 supported/rejected 时给 warning |
| 假设证据一致性 | 状态与显式关系不一致时给 warning |

## 8. 复盘引擎状态、幂等与版本

### 8.1 状态

| 状态 | 含义 |
|---|---|
| `running` | 已创建审计行，模型调用中 |
| `completed` | 结构校验与事实校验通过，findings 已写入 |
| `validation_failed` | JSON、Zod 或事实校验失败；保留原始输出和错误 |
| `failed` | 模型调用/网络/超时/数据库异常等 |
| `superseded` | 被新的成功版本替代；只用于成功历史版本 |

### 8.2 幂等

- 同一 `inputFingerprint` 的普通请求，如果已有 `completed`，直接返回该版本，`created=false`。
- `forceNewVersion=true` 创建新版本。
- 同一作用域存在 `running` 时拒绝重复并发，避免重复消耗模型预算。
- `AgentTask` 行锁串行化创建过程。
- 失败/校验失败的同输入重试：**创建新的 attempt 行，不覆盖旧失败审计**；旧失败保持 `validation_failed`。
- 成功新版本只把前一个 `completed` 版本标记 `superseded`，不把失败尝试改成 `superseded`。

### 8.3 输出预算

普通模型配置常见 `maxTokens=4096`。复盘 JSON 包含多个审查区块，4096 会在 JSON 中途截断。引擎对复盘单独使用：

```text
max(8192, 配置 maxTokens) ，上限 12000
```

- 只提高复盘的输出上限；
- 不改变普通任务的模型配置；
- 不改变任务输入 token 预算；
- 输入 token 仍按任务 `maxInputTokens` 检查。

这是本阶段唯一有产品口径影响的实现选择，需在后续产品确认中明确展示“复盘有效输出上限”。

## 9. API

### 9.1 任务级复盘

`GET /api/agent/tasks/[id]/reflection`

- 默认返回最新**确定性**复盘，保持 Phase 0 读取兼容；
- 返回 `reflection`、`versions`、`aiVersions`；
- `?engine=ai` 返回最新 AI 复盘。

`POST /api/agent/tasks/[id]/reflection`

- 空 body / `{}` / `forceNewVersion` / `decisionRevisionId`：默认 AI；
- `engine:"ai"`：显式 AI；
- `engine:"deterministic"`：显式确定性；
- 旧客户端 body 含 `version` 或 `evidenceIds`：走确定性复盘，保护 Phase 0 API。

### 9.2 事实快照

`GET /api/agent/tasks/[id]/reflection/context`

- 返回确定性 `context`、`inputFingerprint`、`selectedDecisionId`、`selectedDecisionRevisionId`；
- 支持 `?decisionRevisionId=...`；
- 不存在的历史版本返回 422；
- 跨城市返回 403；
- 未登录返回 401。

### 9.3 单次复盘详情

`GET /api/agent/tasks/[id]/reflection/[reflectionId]`

- 返回单次复盘及 findings；
- 校验 reflection 属于当前任务与城市；
- 跨任务/跨城市返回 403。

旧调查级接口 `GET/POST /api/agent/investigations/[id]/reflection` 未改，仍为确定性复盘。

## 10. 真实模型验证

### 10.1 配置

- 模型配置：`cmxmpva0h0007ez08wjo8vo65`
- 模型：`DeepSeek Chat`
- 模型标识：`deepseek-chat`
- Provider host：`api.deepseek.com`
- 协议：`openai_chat_completions`
- 真实任务：`cmxmyf0pz0002ez4gtlbawgo7`

### 10.2 三次真实调用

| 版本 | reflection ID | 结果 | 输入/输出 tokens | 延迟 | 原因 |
|---|---|---|---|---|---|
| v1 | `cmxmzjan90001ezyc9bbukjbb` | `validation_failed` | 42,840 / 4,096 | 15,418 ms | 4096 输出上限导致 JSON 截断，`INVALID_JSON` |
| v2 | `cmxmzkdd10001ez1gn4x0ewn4` | `validation_failed` | 42,998 / 4,096 | 14,845 ms | 同上；原始输出尾部停在 JSON 中间 |
| v3 | `cmxmzl4nq0001ezu01wielkb7` | `completed` | 42,998 / 4,189 | 15,371 ms | 输出上限提高后完整 JSON，校验 0 errors / 0 warnings |

v1/v2 的 `rawModelOutput` 分别保留 9,812 / 9,677 字符，`validationErrors` 为 `INVALID_JSON`，未被删除。v2 曾因旧“替换成功版本”逻辑被误标 `superseded`，已按审计语义修正为 `validation_failed`；没有删除或改写其原始输出。

### 10.3 成功复盘的关键结论

v3 summary 指出：

- 15 个任务、20 次工具调用全部成功，最终决策 `further_investigation` 与证据基本匹配；
- 需求代表性 low、H2 被否定、H4 竞争偏高、H5 盲区全部为数据不足，支持不直接推荐；
- H8/H9/H10/H11 四个模型假设没有服务端验证规则；
- M1/M2 任务虽执行，但证据为 `not_used`，去偏未真正落地；
- S8 与 T1 重复执行 `compare_candidate_areas` 与 `get_candidate_risks`；
- 机会评分与竞争分口径存在矛盾，未被解释。

4 条 findings：

| code | 标题 | 严重度 | 事实依据 |
|---|---|---|---|
| `FINDING_1` | 四个模型假设无验证规则，去偏未落地 | high | `validationCapability.status=unavailable`；M1/M2 证据 `not_used` |
| `FINDING_2` | 候选比较任务重复执行 | medium | 两任务工具调用与 resultSummary 一致 |
| `FINDING_3` | 竞争分 0 与竞争证据矛盾 | high | `compare_candidate_areas` 摘要竞争分 0；`analyze_competition` 500m 25 站/1000m 64 站 |
| `FINDING_4` | 最终决策与证据匹配 | medium | `decisionType=further_investigation`；rationale 引用需求代表性 low 与空间偏置 |

## 11. 测试与验收

### 11.1 测试矩阵

| 测试 | 结果 | 说明 |
|---|---|---|
| Phase 0 数据库回归 `verify-v210-phase0.ts` | 53 / 0 | 决策归档、指标、复盘、策略执行 |
| Phase 0 模型关联 `verify-v210-model-association.ts` | 7 / 0 | 模型输出为注入，工具与数据真实 |
| Phase 0.1 事实链 `verify-v210-phase01.ts` | 37 / 0 | 证据—假设—决策关系、历史未知、跨城市 |
| Phase 0.1 API `verify-v210-phase01-api.ts` | 11 / 0 | fact-chain、完整性、权限 |
| Phase 0 API `verify-v210-api.ts` | 12 / 0 | 确定性复盘 API 兼容 |
| Phase 1 服务层 `verify-v210-phase1-engine.ts` | 24 / 0 | 真实 PostgreSQL；模型调用为注入；测试后清理 |
| Phase 1 HTTP API `verify-v210-phase1-api.ts` | 14 / 0 | 真实任务、真实 AI 复盘、权限、幂等 |
| 项目单元测试 `npm run test:unit` | 26 / 0 | 原有评分/覆盖/公式 |
| `npx tsc --noEmit` | 通过 | 无类型错误 |
| `npm run build` | 通过 | 生产构建成功，新路由已出现在构建清单 |

### 11.2 Phase 1 服务层覆盖

`verify-v210-phase1-engine.ts` 覆盖：

- 快照稳定性与未知项保留；
- 合法输出完成、审计字段落库、findings 事实依据；
- 同输入幂等；
- `forceNewVersion` 新版本与旧版本 `superseded`；
- 不存在 evidenceId；
- 非 JSON；
- schema 不完整；
- 模型调用异常；
- 失败重试生成新 attempt，不覆盖旧失败审计；
- AI 改写决策类型；
- 指定决策历史版本；
- `not_used` 证据被写成支持；
- 虚构工具；
- 虚构数字；
- 跨任务详情读取；
- 历史 `legacy_unknown` 不被写成确认；
- 无 `modelConfigId` 历史任务拒绝 AI 复盘。

测试任务 `cmxmy8f3e0002ezv4jz8xf8p1` 使用真实数据库与真实事实链，模型调用通过注入 `chat` 完成；测试结束后该任务 AI 复盘行数为 0，未污染真实任务。

### 11.3 Phase 1 API 覆盖

- context 200，指纹 64 位，20 条证据，决策 `further_investigation`；
- 时效/覆盖/可信度显式未知；
- 默认 GET 仍为确定性复盘；
- `?engine=ai` 返回真实 completed AI 复盘；
- 模型审计字段、4 条 findings、详情读取；
- `POST {}` 幂等返回同一 completed 版本，`created=false`；
- 非法决策历史版本 422；
- 跨城市 context/detail 403；
- 未登录 401。

## 12. 已知限制与待确认

### 12.1 复盘输出上限

复盘使用 8192–12000 输出 token，而普通模型配置常见 4096。这是为了完整 JSON 的必要偏离；输入预算不变。需要产品确认：

- UI 是否显示“复盘有效输出上限”；
- 是否允许用户在模型配置中单独设置复盘输出上限；
- 是否将 8192 作为所有复盘模型的硬下限。

### 12.2 历史任务没有模型配置

历史任务 `modelConfigId` 为空时，AI 复盘返回 409，不自动选择默认模型。当前系统没有默认供应商，这是有意的安全行为。若产品希望“可选模型”，需要单独设计选择器与权限。

### 12.3 POST 兼容策略

新 POST 默认 AI；旧客户端携带 `version` 或 `evidenceIds` 时仍走确定性复盘。该策略保护了 Phase 0 API 测试，但意味着“空 body”语义从确定性变为 AI。前端接入时应显式传 `engine`，避免歧义。

### 12.4 失败版本与版本链

失败重试现在创建新的 attempt 行，旧失败不会被覆盖；版本号会包含失败 attempt。前端展示版本历史时需要区分：

- `completed` 成功版本；
- `validation_failed` / `failed` 失败审计；
- `superseded` 仅代表成功版本被更新版本替代。

### 12.5 仍然是未知的事实

- 数据更新时效：无统一 `dataUpdatedAt`；
- 空间覆盖比例：只有部分证据含 coverage；
- 来源可信度：`AgentEvidence` 没有可信度评分；
- 历史证据关系：保持 `legacy_unknown`，不猜测回填。

这些未知在快照和提示词中显式保留，AI 不得用推测补齐。

### 12.6 未做

- 前端 AI 复盘面板；
- 复盘结果的人工确认/驳回流程；
- 跨任务批量复盘；
- Phase 1 后续阶段；
- Git 提交与 push。

## 13. 变更文件

新增：

```text
prisma/migrations/0021_v210_phase10_reflection/migration.sql
src/lib/agent/reflection/reflection-context.ts
src/lib/agent/reflection/reflection-schema.ts
src/lib/agent/reflection/reflection-system-prompt.ts
src/lib/agent/reflection/reflection-validator.ts
src/lib/agent/reflection/reflection-engine.ts
src/app/api/agent/tasks/[id]/reflection/context/route.ts
src/app/api/agent/tasks/[id]/reflection/[reflectionId]/route.ts
scripts/verify-v210-phase1-api.ts
scripts/verify-v210-phase1-engine.ts
docs/v210-phase10-reflection-engine-report.md
```

修改：

```text
prisma/schema.prisma
src/services/strategy-reflection.ts
src/app/api/agent/tasks/[id]/reflection/route.ts
```

未触碰（用户已有修改，本阶段未暂存）：

```text
docs/v29-phase1-audit.md
docs/v29-phase1-progress.md
docs/v29-phase2-1-progress.md
docs/v29-phase2-audit.md
```

## 14. 审计查询示例

```sql
SELECT id, version, status, "validationStatus", "modelProvider", "modelName",
       "promptVersion", "inputTokens", "outputTokens", "latencyMs",
       "inputFingerprint", "errorMessage", "createdAt", "finishedAt"
FROM "StrategyReflection"
WHERE "taskId" = 'cmxmyf0pz0002ez4gtlbawgo7'
  AND kind = 'ai_reflection'
ORDER BY version;
```

```sql
SELECT code, title, kind, severity, confidence, "factualBasis"
FROM "ReflectionFinding"
WHERE "reflectionId" = 'cmxmzl4nq0001ezu01wielkb7'
ORDER BY code;
```

## 15. 停止状态

Phase 1.0 到此停止。

- 未创建 Phase 1.0 commit；
- 未 push；
- 未进入后续阶段；
- 未覆盖用户 V2.9 文档；
- 生产构建与本地服务已使用最终代码重启（`next start -p 3000`）；
- 如需进入下一阶段，需先确认第 12 节的产品口径。
