# ChargeMind V2.7 开发前审计报告

> 审计日期：2026-12-13
> 审计基线：`origin/main` = `d7b3d15e87a4f0071b3cf917737caec0e614117`（V2.6 真实验收提交）；工作区干净，审计期间未修改业务代码、未执行迁移。
> 线上：`http://43.164.0.215:8080`
> 重要说明：本报告只做审计与方案建议，**未开始 V2.7 功能开发**。
> 结论标签：
> **A 已有代码实现 / B 已有测试验证 / C 仅有代码无真实验证 / D 尚未实现 / E 受第三方限制**
> 一个结论可以同时带多个标签。

---

## 1. 审计范围与当前运行事实

| 项目 | 事实 | 标签 |
|---|---|---|
| 代码基线 | `d7b3d15`，工作区干净；V2.6 已推送 | A |
| 迁移 | 0001–0009 已应用；0009 为 V2.6 模型能力/任务可信度字段 | A/B |
| 城市数据 | `CityDataset` 仅 5 行：深圳 7011（90%）、广州 5、珠海 2、成都 0、杭州 0 | A |
| POI | 仅 3 个城市有 POI；深圳 4972 充电站 + 2039 需求 POI（其中 2 条 stage0） | A |
| 需求 POI 空间 | **2039 条全部位于南山区 bbox（113.917–113.973, 22.505–22.572）**；区县覆盖 1 个 | A |
| 需求 POI 质量 | 500m 格网占用 1.6%、头部 30% 集中、1594 对近似重复、7 组同名同坐标 | A/B（V2.6 真实输出） |
| 边界 | `RegionBoundary` 仅 6 条；深圳仅 2 条，区县边界只有南山区 | A |
| Agent 历史 | 40 个任务、78 条候选、286 条证据、340 条工具调用、57 份报告 | A |
| 模型 | 10 个 ModelConfig **全部 enabled**；其中 **9 个 `ssrf-probe` 测试残留**；1 个 DeepSeek 真实配置 | A |
| 真实模型 | DeepSeek `deepseek-chat` 已跑通深圳/成都/预算耗尽；JSON 模式不支持 | B/E |
| 用户体系 | 只有 `AdminSession`，无 User 表、无 userId/ownerId；单管理员 | A/D |

---

## 2. 当前 V2.6 实际架构

```
用户输入
 → /api/agent/investigate
    ├─ 未确认：parseRequirement（确定性正则）+ mergeRequirement → 返回需求/追问
    └─ 已确认：startAgentTask → AgentTask(queued)
         → runAgentTask
            ├─ 有 modelConfigId + capabilities.toolsUsable
            │   → runModelDrivenTask：LLM Tool Calling 循环（最多 N 轮）
            │      模型选工具 → runTool（zod/城市/预算/重复校验）
            │      → 执行 V2.4 空间分析 → 真实结果回传模型 → 最终 JSON
            └─ 否则/首次失败 → 确定性 10 步（mode=fallback/deterministic）
         → AgentCandidate / AgentDecision / AgentEvidence / Report
         → 服务端四级可信度
 → 工作台轮询 /api/agent/tasks/{id}
```

关键事实：

- 模型驱动与确定性共用 V2.5 的 14 个工具；模型只拿到工具 Schema，不能访问 DB。
- 模型最终输出经 `judgementSchema`（zod）校验；报告只使用服务端 `AgentEvidence`。
- 任务在进程内执行，单副本；`recoverStaleAgentTasks` 会把 10 分钟未更新的 queued/running 标记失败。
- 旧 `/api/agent/chat`（SSE + `agent-orchestrator`）仍存在，与新 `/ai-agent` 工作台是两套入口。

---

## 3. 关键代码文件与职责

| 文件 | 职责 | 审计结论 |
|---|---|---|
| `src/lib/ai-agent/requirements.ts` | 确定性需求解析、多轮合并、确认归一化 | 正则/关键词实现；**没有模型解析** |
| `src/lib/ai-agent/model-runner.ts` | 模型 Tool Calling 循环、预算、校验、研判落库 | 真实 DeepSeek 已跑通 |
| `src/lib/ai-agent/model-tools.ts` | 14 个工具的模型 JSON Schema（无 cityAdcode） | 已实现 |
| `src/lib/ai-agent/capabilities.ts` | 六项能力探测 | 真实探测通过 5/6 |
| `src/lib/ai-agent/trust.ts` | 服务端四级可信度 | 已实现并真实验证 |
| `src/lib/ai-agent/executor.ts` | 任务生命周期、确定性 10 步、取消/重试/代次 | 已实现 |
| `src/lib/ai-agent/tools.ts` | 14 个工具、zod、城市校验、证据元数据 | 已实现 |
| `src/lib/ai-agent/report.ts` | 报告章节、AI 研判/可信度/证据清单 | 已实现；原始需求依赖 `requirement.notes` |
| `src/services/data-quality.ts` | 500m 占用、头部集中、重复识别 | 已实现；仅评估，不改数据 |
| `src/lib/ai-agent/llm.ts` | OpenAI 兼容 tools 调用、usage | 已实现 |
| `prisma/schema.prisma` | AgentTask/Evidence/Candidate/Decision/Report | 见第 5 节缺口 |
| `src/features/ai-agent/investment-workbench.tsx` | 三栏工作台、历史、候选、地图、报告 | 只能加载单个任务，无版本对比 |
| `src/app/api/agent/tasks/*` | 列表/详情/取消/重试 | 无对比、无续调查 API |

---

## 4. 六个审计方向

### 4.1 原始自然语言需求理解

**已有实现**

- `parseRequirement()` 用确定性规则提取城市、预算、候选数量、半径、类别、区县（`requirements.ts:156`）。
- 预算/数量缺失会追问，不擅自猜测；城市不匹配 422 要求先切城。
- `mergeRequirement()` 支持多轮只覆盖明确字段；`normalizeConfirmedRequirement()` 服务端再校验城市/数值范围。
- 前端允许用户编辑确认；报告逐项标注 explicit/context/default。

**问题与缺口**

1. **模型没有参与需求解析**：`/api/agent/investigate` 调用 `parseRequirement`，模型只在任务执行阶段接收结构化 JSON；模型看不到原始输入。标签：**A（确定性实现）/ D（模型解析未实现）**。
2. **原始输入未持久化到任务**：`AgentTask` 没有 `rawInput` 字段；`ChatMessage` 虽有原文，但报告只读 `requirement.notes`（`report.ts:59`）。而 `requirements.ts:213-215` 只在“超充/快充/换电”关键词命中时写 `notes`，所以多数报告显示“用户未填写补充说明”。标签：**A（缺陷）**。
3. 字段覆盖有限：投资场景只靠关键词；建设目标/设施类型默认充电站；“预算”只支持“万元”表述；复杂条件（如“排除已有大型站”“优先地铁 500m 内”）无法结构化。标签：**A（部分）/ D**。
4. 模型解析缺失导致：模型无法纠正规则误提取（例如区县简称误匹配、预算单位歧义）；但服务端校验仍在。标签：**A/D**。

**目标差距**：允许模型理解原文，但必须由服务端校验城市/预算/数量/权限；当前只完成“服务端校验”，未完成“模型理解”。**A（部分）/D**

### 4.2 多轮持续调查能力

**已有实现**

- `ChatSession` / `ChatMessage` 记录会话；`AgentTask.conversationId` 关联会话。
- `/api/agent/investigate` 支持 `previousRequirement` → `mergeRequirement`，保留未修改字段。
- 任务取消/重试/代次校验；预算记录。
- V2.6 真实模型任务可取消（V2.5 本机测试 6/6）。

**问题与缺口**

1. **每次确认都创建新的独立 `AgentTask`**：没有 `parentTaskId`/`rootTaskId`/`investigationId`；同一投资问题的多次调查无法在数据层关联。标签：**D**。
2. **没有版本/需求快照链**：`AgentTask.requirement` 只存最终 JSON；没有 `requirementVersion`、变更前后 diff、变更人/时间。标签：**D**。
3. **没有证据继承/失效机制**：新任务重新调用全部工具；旧任务证据不参与，也不会被标记“已被新需求取代”；不存在“只重跑受影响分析”。标签：**D**。
4. **模型看不到历史会话**：`buildMessages()` 只给当前结构化需求，不给上一轮工具结果/结论/用户修改历史；无法“根据新证据修正之前判断”。标签：**D**。
5. 去重只针对 `queued/running` 且同 conversation + 同 requirement hash；已完成任务不会被复用。标签：**A（有限）**。
6. 旧结果不会混入新任务（因为没有引用），但也无法比较“旧结论被推翻”。标签：**D**。

**目标差距**：需要“调查（Investigation）→ 版本（Revision）→ 证据（Evidence）”三级模型，而不是“任务列表”。**D**

### 4.3 数据质量与空间代表性

**已有实现**

- `assessDataQuality()`：500m 格网占用、头部 5% 集中度、区县覆盖、缓存检索中心数、数据集完整度、`sufficient` 闸门。
- `detectDuplicateFacilities()`：<30m 近似重复、同名异坐标、精确重复；只标记不删除。
- 模型/报告强制展示代表性低并降级。

**真实数据事实（线上 DB）**

| 指标 | 值 |
|---|---|
| 深圳充电站 | 4972 |
| 深圳需求 POI | 2039（其中 `amap_cache` 2037） |
| 需求 POI 分布 | **全部在南山区**（经度 113.917–113.973，纬度 22.505–22.572） |
| 区县覆盖 | **1 个**（南山区） |
| 500m 格网占用 | **1.6%** |
| 头部 5% 格网集中度 | **30%** |
| 近似重复设施 | **1594 对**（<30m，不同 poiId） |
| 同名同坐标 | **7 组** |
| 城市数据集 | 深圳 7011 条 / 类别完整度 90%；广州 5、珠海 2；成都/杭州 0 |
| 全国可分析城市 | 369（V2.3），但**只有 3 个城市有 POI 数据** |
| 区县边界 | 深圳仅南山区有边界；其余 8 区无 `boundaryRef` |

**问题与缺口**

1. **需求 POI 只覆盖南山区**：这不是“空间偏置”而是“单区采样”；任何“全深圳”机会结论都不可外推。标签：**A（已披露）/ E（受采集范围限制）**。
2. 500m 占用 1.6% 与头部 30% 说明大量区域没有需求样本；模型已降级，但产品尚无法让用户“按区县/网格查看覆盖缺口”。标签：**A（评估）/ D（覆盖可视化与采集计划）**。
3. 1594 对近似重复没有进入计算口径：机会密度/竞争计数仍按原始 poiId，可能高估；当前只提示。标签：**A（识别）/ D（去重或敏感性分析）**。
4. 数据完整度 90% 是**类别覆盖**，不是空间覆盖；报告已注明，但用户容易误解。标签：**A（披露）**。
5. 全国数据：369 可分析城市中只有深圳具备可用数据；`CityDataset` 仅 5 行。标签：**A（现状）/ E（配额）**。
6. 高德配额：需求 POI 主要来自站点周边缓存；全城均匀采集受配额限制（V2.4 约 100 次/日量级）。标签：**E**。
7. 区县归属：候选区县用“最近区县中心”近似（`districtBasis=nearest_district_center_approx`），不是点面边界；深圳仅南山区有边界。标签：**A（近似）/ D（真实点面）**。

**目标差距**：先解决“数据能代表什么”的可视化与采集计划，再谈全城结论。**D/E**

### 4.4 候选区域动态验证

**已有实现**

- 候选由 V2.4 机会区域筛选（`search_candidate_areas`），每条 `AgentCandidate` 保存指标、优势/风险/调查建议、AI 研判。
- 候选与任务/证据关联：`AgentCandidate.taskId`、`evidenceId`。
- 模型可比较候选（`compare_candidate_areas`）。

**问题与缺口**

1. **没有稳定候选标识**：`AgentCandidate.id` 是每次任务新建的 cuid；没有 `candidateKey`（如 city+cell/geohash）或跨任务唯一键。78 条候选只对应 **18 个唯一坐标**，同一位置在多任务重复出现但无法关联。标签：**D**。
2. **没有候选版本/生命周期**：无 `status`（发现/验证中/已否决/已立项）、`lastVerifiedAt`、`version`；无法“新数据到来后重新评分”。标签：**D**。
3. **候选证据指针不可靠**：模型路径把 `evidenceId` 设为“最后一条证据”（`model-runner.ts:445`），可能是 compare 而非该候选的机会/详情证据；审计/追溯会出现歧义。标签：**A（缺陷）**。
4. **没有重新评分/变化对比**：无 revalidate API；无“旧候选 vs 新候选”diff。标签：**D**。
5. **没有结论推翻机制**：新任务不会使旧候选失效，也不会记录“之前推荐、后被新证据否定”。标签：**D**。

**目标差距**：候选需要稳定 key + 版本 + 状态 + 证据引用，才能形成“发现→分析→验证→决策”的生命周期。**D**

### 4.5 历史调查与版本对比

**已有实现**

- `AgentTask` 保存需求 JSON、模式、预算、Token、可信度、报告 id。
- `AgentEvidence` 保存来源、sourceId、算法版本、参数摘要。
- `AgentToolCall` 保存每次工具/模型来源、参数、状态、耗时。
- 报告可重新生成，旧 `Report` 行保留（57 份报告 / 36 个有报告任务）。

**问题与缺口**

1. **`Report` 没有 `taskId`**：只有 `candidateId/cityKey/content`；`AgentTask.reportId` 只指向最新报告。重新生成后旧报告成为“无任务归属”的孤儿，无法在历史中列出/对比。标签：**A（缺陷）**。
2. **没有调查/版本模型**：无 `Investigation`、`revision`、`parentTaskId`；无法把“同一投资问题”的多次任务串起来。标签：**D**。
3. **没有需求/数据版本快照**：任务没有 `rawInput`、`requirementVersion`、`datasetVersion`、`dataFingerprint`；证据只有 `sourceId` 间接指向 `SpatialAnalysisResult`，报告未逐项展示数据指纹。标签：**D（部分）**。
4. **没有对比 API/UI**：无法比较两个任务的候选排序、分数变化、预算/场景变化；没有“为什么变化”的解释。标签：**D**。
5. **没有决策变更记录**：`AgentDecision` 每任务一条，无历史；无法追踪“上次推荐 #1、这次 #3”。标签：**D**。

**目标差距**：需要“调查根 + 版本 + 变更原因 + diff”四件套。**D**

### 4.6 现有系统稳定性

**已有实现与验证**

- 迁移 0001–0009 已应用；`migrate diff=0`。
- API/Agent/取消/重试/预算/Token/报告/权限均有测试（V2.6 报告：25/25、19/19、40/40、11/11 等）。
- 真实 DeepSeek 深圳/成都/预算耗尽已跑通；模型参数/城市/证据有服务端校验。
- 任务在进程内单副本运行；10 分钟僵死任务标记失败。
- 前端工作台三栏、地图、报告预览可用。

**问题与风险**

1. **测试残留污染生产模型列表**：10 个 ModelConfig 全部 enabled，其中 9 个 `ssrf-probe`（e2e 测试创建，未清理）；用户模型选择器会显示这些配置，选中会降级。标签：**A（缺陷）**。
2. **两套 Agent 入口**：旧 `/api/agent/chat`（SSE、`agent-orchestrator`）与新 `/ai-agent` 并存；旧页面/旧工具链可能造成语义分叉。标签：**A（技术债）**。
3. **单副本进程内执行**：模型调用/空间计算阻塞同一 Node 进程；模型任务最长 5 分钟，取消无法中断进行中的 HTTP 请求（只能在轮次间停止）。标签：**A（限制）**。
4. **任务列表无分页/无筛选**：`limit` 最大 50；历史多时 UI 只展示前 20。标签：**A（限制）**。
5. **报告历史不可见**：57 份报告多数无法从任务历史访问（见 4.5）。标签：**A（缺陷）**。
6. **无用户隔离**：单管理员；所有会话/任务/报告对唯一管理员可见，不存在跨用户隔离，也尚未支持团队。标签：**D**。
7. **无独立模型调用审计表**：只有任务级 tokens/modelCalls 与工具调用；没有每次 LLM 请求的 prompt/response/usage/延迟审计（隐私与成本追踪不足）。标签：**D**。

---

### 4.7 功能清单（按完成度）

**已完成且有真实测试**
- 真实模型 Tool Calling、动态工具选择、工具结果回传（DeepSeek 深圳/成都/预算耗尽）。**A/B**
- 服务端四级可信度、数据不足拒绝推荐、预算/Token、报告与证据链。**A/B**
- 任务取消/重试/代次、城市/参数/工具校验、V2.5/V2.4 回归。**A/B**
- 需求规则解析、多轮合并、确认与服务端校验。**A/B**

**部分完成**
- 需求理解：字段提取可用，但模型不参与、原始文本未存、复杂条件丢失。**A（部分）/D**
- 数据质量：代表性/重复已量化，但未去重、未做区县/格网覆盖 UI、未扩面。**A（部分）/D/E**
- 候选：能产生/比较/研判，但无稳定 ID、无版本、无重评。**A（部分）/D**
- 报告：内容完整，但无 taskId/version，历史报告孤儿。**A（缺陷）**

**未完成**
- Investigation/Revision、证据继承/失效、版本对比、候选生命周期、revalidate API、多用户/RBAC、按区县采集计划。**D**

**存在缺陷**
- 78 条候选仅 18 个唯一坐标；`Report` 无 taskId；模型候选 `evidenceId` 取最后一条证据；原始输入未落任务；9 个测试模型配置 enabled；旧 `/api/agent/chat` 与新工作台并存。**A（缺陷）**

---

## 5. 当前数据库结构与建议调整

### 5.1 现状（与 V2.7 相关）

- `AgentTask`：conversationId、cityAdcode、requirement JSON、status、plan、budget、trust、reportId、model*、tokens；**无 parent/root/rawInput/version/datasetVersion**。
- `AgentEvidence`：taskId、toolCallId、kind、source、sourceId、city、algorithmVersion、params、summary；**无 datasetVersion/dataFingerprint**。
- `AgentCandidate`：taskId、rank、坐标、score、metrics、aiJudgement、evidenceId；**无 candidateKey/version/status/lastVerifiedAt**。
- `AgentDecision`：taskId unique、rationale、uncertainty、evidenceIds；**无 revision**。
- `Report`：title、candidateId、cityKey、content；**无 taskId/version**。
- `ChatSession/ChatMessage`：无 userId。
- `SpatialAnalysisResult`：有 dataFingerprint/algorithmVersion/params；`SpatialOpportunityArea` 有 districtAdcode 但基本为空。

### 5.2 建议新增/调整（仅建议，未执行迁移）

| 变更 | 目的 | 优先级 |
|---|---|---|
| `Investigation`（id, city, title, rootRequirement, createdAt, ownerId?） | 同一投资问题根 | P0 |
| `AgentTask.investigationId`, `parentTaskId`, `revision`, `rawInput`, `requirementVersion`, `datasetVersion`, `dataFingerprint` | 版本链、追溯 | P0 |
| `AgentRequirementRevision`（taskId, diff JSON, changedFields, reason, createdAt） | 需求变更记录/对比 | P0 |
| `AgentCandidate.candidateKey`（city+cell/geohash）、`version`、`status`（discovered/verifying/rejected/selected）、`lastVerifiedAt`、`sourceOpportunityId` | 候选生命周期 | P0 |
| `AgentCandidateEvidence`（candidateId, evidenceId, relation: opportunity/coverage/competition/detail） | 候选证据精确引用，替代单一 evidenceId | P0 |
| `Report.taskId`, `Report.version`, `Report.supersedesId` | 报告归属与版本 | P0 |
| `AgentModelCall`（taskId, round, model, promptTokens, completionTokens, latency, status, error） | 成本/延迟审计（不存 prompt 内容） | P1 |
| `AgentDecision.revision` / `AgentDecisionHistory` | 决策变更记录 | P1 |
| `User`/`ownerId`（若 V2.7 支持多用户） | 会话/任务/报告隔离 | P1（若需要） |
| `CityDataCoverage`（city, district, grid, demandCount, sampled, lastCollectedAt） | 数据覆盖可视化与采集计划 | P1 |

索引建议：`AgentTask(investigationId, createdAt)`、`AgentTask(parentTaskId)`、`AgentCandidate(candidateKey, version)`、`Report(taskId, createdAt)`、`AgentEvidence(taskId, kind)`。

---

## 6. 当前 API 与建议新增 API

### 当前

- `POST /api/agent/investigate`：解析/合并/确认建任务（支持 budget/modelConfigId）。
- `GET /api/agent/tasks?limit`：当前城市任务列表（最多 50）。
- `GET/DELETE/POST /api/agent/tasks/{id}`：详情/取消/重试。
- `GET /api/agent/tools`：工具清单。
- `POST /api/model-config/probe`、`/test`：能力探测。
- `GET /api/reports/{id}`、`/export`：报告与导出。
- 旧 `/api/agent/chat`、`/api/agent/history`、`/api/agent/sessions`。

### 建议新增

| API | 用途 | 优先级 |
|---|---|---|
| `POST /api/agent/investigations` | 创建调查根（同一投资问题） | P0 |
| `POST /api/agent/investigations/{id}/tasks` | 新版本调查（继承有效证据/失效旧结论） | P0 |
| `GET /api/agent/investigations/{id}` | 调查详情 + 版本列表 + 当前推荐 | P0 |
| `GET /api/agent/investigations/{id}/compare?from=&to=` | 版本对比（需求/候选/分数/证据变化） | P0 |
| `POST /api/agent/tasks/{id}/revalidate` | 数据更新后重跑候选评分 | P1 |
| `GET/PATCH /api/agent/candidates/{id}` | 候选状态/人工复核 | P1 |
| `GET /api/cities/{adcode}/data-coverage` | 区县/格网覆盖与缺口 | P1 |
| `POST /api/cities/{adcode}/collection-plan`（需用户确认/配额） | 按区县/网格补充采集建议 | P1/E |
| `GET /api/agent/tasks/{id}/evidence` | 证据分页与筛选 | P2 |

---

## 7. 前端页面与交互调整建议

保持 V2.5/V2.6 三栏布局，不重做：

1. **左侧**：从“任务列表”升级为“调查列表（按 Investigation 分组）”，展开显示版本 v1/v2/v3；点击版本加载对应任务；旧报告可访问。
2. **中间**：
   - 需求卡增加“原始输入”折叠区（显示用户原话）+ 结构化字段 + 变更 diff（上一版 → 本版）；
   - 新增“调查版本条”：当前版本/历史版本选择、对比按钮；
   - 候选卡增加生命周期状态（发现/验证中/已否决/已立项）与“相比上一版变化”（排名/分数/证据）；
   - 报告区增加“版本历史”与“重新生成”入口。
3. **右侧**：
   - 数据覆盖面板：区县覆盖、500m 格网占用、头部集中、重复点位；地图上显示“有样本/无样本”格网（不伪造边界）；
   - 候选地图增加“旧版本候选”对比图层/切换；
   - 模型状态/预算/Token/可信度保留。
4. **对比视图**：新增“版本对比”抽屉/页面，表格式展示需求变化、候选排序变化、关键指标变化、原因摘要；不把机会评分写成收益。
5. **采集计划**：明确显示“数据不足/未采集区域”，采集需用户确认，不在后台自动消耗配额。

---

## 8. V2.7 技术风险

| 风险 | 说明 | 等级 |
|---|---|---|
| 需求模型解析误提取 | 模型可能把预算/数量/城市解析错；必须服务端二次校验+用户确认 | 高 |
| 旧证据污染新结论 | 若继承证据但数据已变化，可能用过期结果；必须带 dataFingerprint/版本校验 | 高 |
| 候选重复/身份漂移 | 78 条候选仅 18 个坐标；无稳定 key，重跑会产生重复候选 | 高 |
| 数据代表性低 | 需求仅南山区；全城结论不可外推；必须限制结论范围 | 高 |
| 模型成本/延迟 | 多轮调查会累积 Token；需要调查级预算与缓存 | 中 |
| 报告归属/版本 | Report 无 taskId，重新生成后不可追溯 | 高 |
| 测试残留 | 9 个 ssrf-probe 配置 enabled，污染生产 UI | 中 |
| 单副本/阻塞 | 模型/空间计算在 Node 进程内；长任务与并发能力有限 | 中 |
| 单管理员 | 无多用户隔离；若 V2.7 面向团队需补 User/RBAC | 高（若需求） |
| 第三方配额 | 高德配额限制全城需求采集；不可伪造数据 | 高 |

---

## 9. V2.7 功能优先级

### P0（必须先做，否则“持续调查”不成立）

1. **Investigation/Revision 模型**：调查根 + 版本链 + 需求快照 + 原始输入。
2. **候选稳定身份与生命周期**：candidateKey、版本、状态、候选证据关联。
3. **报告归属与版本**：Report.taskId/version/supersedes。
4. **数据代表性可视化与范围限制**：按区县/格网展示覆盖；结论标注“仅南山区样本”。
5. **模型需求解析（受控）**：模型提取 → 服务端校验 → 用户确认；保留确定性降级。

### P1

6. 版本对比 API/UI（需求/候选/分数/证据 diff）。
7. 数据更新后的候选重新评分（revalidate）。
8. 调查级 Token/工具预算与缓存复用。
9. 测试配置清理、旧 Agent 入口收敛。
10. 模型调用审计表（不含 prompt 内容）。

### P2

11. 多用户/团队（若产品需要）。
12. 区县边界点面归属（需可靠边界数据）。
13. 采集计划与配额调度（需用户授权）。
14. 报告 PDF 服务端渲染（现有 HTML 打印）。

---

## 10. 建议分阶段开发顺序与验收标准

> 以下仅建议，未开始开发。

### 阶段 1：调查/版本数据模型与原始需求（P0）

- 迁移：Investigation、AgentTask 版本字段、Report.taskId/version、AgentRequirementRevision。
- API：investigations、版本列表、compare 基础。
- UI：左侧调查分组、版本切换、原始输入展示。
- 验收：同一投资问题连续两次调查可关联；报告可回溯 taskId/version；原始输入不再丢失；不破坏 V2.6 任务/报告。

### 阶段 2：模型需求理解（受控）

- 新增模型解析（JSON Schema：city/budget/count/categories/radius/constraints），服务端校验 + 用户确认；失败回退确定性解析。
- 验收：10 条真实语句解析准确率记录；非法城市/预算被拒；模型不可用时降级明确；不自动调用模型。

### 阶段 3：候选生命周期与重新验证

- 迁移 candidateKey/version/status/AgentCandidateEvidence。
- API：revalidate、candidate detail/status、compare。
- 验收：同一格网跨任务复用 candidateKey；数据更新后旧候选标记 superseded + 新评分；78→18 重复可解释。

### 阶段 4：持续调查与证据继承

- 版本调查继承有效证据（按 dataFingerprint 校验）、只重跑失效分析；决策 diff。
- 验收：改预算/场景只重跑受影响工具；旧候选不混入新结果；对比能解释排名变化。

### 阶段 5：数据覆盖与采集计划（受限）

- 区县/格网覆盖面板、采集计划（需用户确认/配额）、重复去重敏感性。
- 验收：深圳用户能看到“仅南山区有需求样本”；采集计划不自动执行；配额不足明确提示。

### 阶段 6：安全与回归

- 清理 test configs、旧 chat 入口、报告孤儿；补测试；全量回归。
- 验收：V2.4/V2.5/V2.6 全部回归通过；无测试残留；无 Key 泄漏。

---

## 11. 第一阶段应修改的代码文件（尚未修改）

| 文件 | 计划改动 |
|---|---|
| `prisma/schema.prisma` | Investigation、AgentTask 版本/原始输入、Report.taskId、RequirementRevision |
| `prisma/migrations/0010_*` | 对应迁移（需评审后执行） |
| `src/lib/ai-agent/executor.ts` | 创建/关联 investigation、保存 rawInput、版本号 |
| `src/lib/ai-agent/requirements.ts` | 需求快照/diff 生成（不改变现有校验） |
| `src/lib/ai-agent/report.ts` | 用 rawInput；报告关联 task/version |
| `src/app/api/agent/investigate/route.ts` | 接收 investigationId/rawInput；返回版本信息 |
| `src/app/api/agent/tasks/*` | 列表按 investigation 分组；详情返回版本 |
| `src/features/ai-agent/investment-workbench.tsx` | 调查分组/版本切换/原始输入 |
| `scripts/verify-v27-*.ts` | 新阶段验收脚本 |

---

## 12. 受第三方/数据限制的能力

| 能力 | 限制 | 标签 |
|---|---|---|
| 全城需求 POI 采集 | 高德配额（约 100 次/日量级）；当前仅南山区样本 | E |
| 全国城市数据 | 369 可分析城市中仅 3 个有 POI；其余 `not_started` | E |
| 真实车流/订单/人口 | 未接入；无法做真实需求/收益 | E |
| 电价/建设/运营成本 | 未接入；不得输出 ROI/回本 | E |
| 区县边界 | 深圳仅南山区有 boundary；其余区无边界，不能伪造 | E/D |
| 模型 JSON Schema | DeepSeek 不支持 `response_format`；靠提示词+服务端校验 | E |
| 多用户 | 当前单管理员，无 User/RBAC | D |
| 模型调用中断 | 进行中的 HTTP 请求无法真正 abort；只在轮次间停止 | C/A |

---

## 13. 最值得优先解决的 5 个问题

1. **需求 POI 只有南山区样本**（2039 条全部在南山区、500m 占用 1.6%、仅 1 个区、1594 对近似重复）：任何“深圳全城”机会结论不可外推。**A（现状）/E（配额）**
2. **没有 Investigation/Revision 数据模型**：任务彼此独立，无法持续调查、继承有效证据、失效旧结论、比较版本。**D**
3. **候选没有稳定身份/生命周期**：78 条候选仅 18 个唯一坐标，无 candidateKey/version/status/revalidate。**D/A（缺陷）**
4. **原始自然语言需求丢失且模型不参与解析**：`AgentTask` 无 rawInput；报告只读 `requirement.notes`；模型只看结构化字段。**A（缺陷）/D**
5. **报告无 taskId/version + 测试模型配置污染**：57 份报告多数无法归属；9 个 `ssrf-probe` enabled 出现在模型选择器。**A（缺陷）**

---

## 14. 审计结论摘要

- V2.6 的真实模型链路、工具调用、证据、可信度、报告、预算控制**已经可用**，回归测试充分（真实 DeepSeek 深圳/成都/预算耗尽 + V2.5/V2.4 e2e）。
- 但 V2.7 的“持续调查”目前**没有数据模型支撑**：任务彼此独立、无调查根/版本、无证据继承/失效、候选无稳定身份、报告无 taskId、历史不可对比。
- 数据侧最严重：需求 POI **全部在南山区**（1.6% 格网占用、1 个区、1594 对近似重复），因此当前“深圳全城机会”结论不可外推；全国数据几乎为空。
- 安全/运维侧：9 个测试模型配置仍 enabled；旧 `/api/agent/chat` 与新工作台并存；单副本进程内执行；单管理员无隔离。
- 建议 V2.7 先做“调查/版本/候选身份/报告归属”四个 P0，再做模型需求理解与版本对比；数据扩面受配额限制，必须先可视化再采集。

---

### 附：本次审计用到的关键证据

- `git`：`d7b3d15`，工作区干净。
- DB 只读查询：40 tasks / 78 candidates / 286 evidence / 340 tool calls / 57 reports；ModelConfig 10 enabled（9 ssrf-probe）；CityDataset 5 行（深圳 7011、广州 5、珠海 2、成都/杭州 0）。
- 需求 POI：2039 条全部南山区（113.917–113.973, 22.505–22.572），distinct adcode=1。
- RegionBoundary：6 条，深圳 2 条；区县 boundary 仅南山区。
- V2.6 真实验收：DeepSeek 深圳 6 次模型调用/9 工具/3 候选；成都 0 候选；预算耗尽 failed。
