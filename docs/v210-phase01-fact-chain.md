# V2.10 阶段 0.1：策略证据归因闭环补丁

## 1. 最终结论

本阶段完成了策略事实链的显式归因闭环：

```text
StrategyPlan
  → StrategyTask (taskType: investigation / synthesis / validation / review)
  → AgentToolCall
  → AgentEvidence (attributionStatus / attributionReason)
  → EvidenceHypothesisRelation (supporting / opposing / not_used / inconclusive)
  → InvestigationHypothesis
  → DecisionHypothesis (supports_decision / opposes_decision / risk_constraint / not_adopted / inconclusive)
  → AgentDecision
  → DecisionRevision (decisionHypotheses 快照)
```

结论：**通过（仅限阶段 0.1；未进入 V2.10 阶段 1）**。

- 新任务可以准确回答：某个策略任务调用了什么工具、产生了哪些证据、证据与哪些假设存在何种关系、哪些假设实际参与最终决策、哪些证据直接或间接影响决策。
- 历史数据没有被猜测回填。901 条既有证据全部标记为 `legacy_unknown`；旧决策/旧假设缺少关系时返回 `legacy_unknown` 或 `unresolved`，不伪装为 `complete`。
- 真实 DeepSeek 策略运行 `cmxmyf0pz0002ez4gtlbawgo7` 的事实链完整性为 `complete`；M1/M2 声明假设 H8/H11 的证据均没有被强行归入声明假设。

## 2. Git 基线与提交

- 阶段 0 基线：`a377962 feat(v2.10): build deterministic reflection foundation`
- 阶段 0.1 提交：`cb88f6a feat(v2.10): complete strategy evidence attribution chain`
- 分支：`main`
- 远端：`https://github.com/Leterhong/ChargeMind.git`
- 本阶段新增迁移：`0020_v210_fact_chain`
- 提交前工作区中用户原有 4 个 V2.9 文档保持未暂存、未覆盖：
  - `docs/v29-phase1-audit.md`
  - `docs/v29-phase1-progress.md`
  - `docs/v29-phase2-1-progress.md`
  - `docs/v29-phase2-audit.md`

> 说明：`cb88f6a` 已成功推送到 `origin/main`（`71fb6ee..cb88f6a`）。此前 GitHub 443 连接失败已排除；本阶段没有改写 `a377962` 或更早历史。

## 3. 审计发现与根因

### 3.1 审计对象

`StrategyPlan`、`StrategyTask`、`AgentToolCall`、`AgentEvidence`、`InvestigationHypothesis`、`AgentDecision`、`StrategyAdjustment`、`DecisionRevision`、`StrategyReflection`、`ReflectionFinding`，以及：

- `src/services/strategy-engine.ts`
- `src/services/strategy-advisor.ts`
- `src/lib/ai-agent/model-runner.ts`
- `src/lib/ai-agent/executor.ts`
- `src/services/decision-history.ts`

### 3.2 阶段 0 的真实缺口

以真实任务 `cmxmwjgvf0002ezz4uio6z5hj`（`model_assisted`）为例：

- 13 个 StrategyTask、15 次 AgentToolCall、15 条 AgentEvidence、14 个 InvestigationHypothesis、1 个 AgentDecision。
- 15/15 工具调用与 15/15 证据都有 `strategyTaskId`，任务归属本身正确。
- 但 2/15 证据没有任何假设引用；7 个假设（H8–H14）没有任何证据。
- 最终决策只保存 3 条 `evidenceIds`，没有记录实际采用/未采用的假设。
- 只能通过证据 ID 交集推测 H1/H2/H6，不能证明它们实际参与决策。

### 3.3 M1 动态任务错配根因

不是测试数据问题，而是写入链路与归因模型缺失：

1. `strategy-advisor.ts` 的 `insert_task` 接受模型建议的 `hypothesisCode`（如 H10），创建 `StrategyTask`；该 code 只是模型声明，并未证明工具输出能验证它。
2. `strategy-engine.ts` 执行 M1 的工具后，只按 `current.hypothesisCode` 更新声明假设；`evaluateHypothesis("H10")` 对模型新增假设没有可执行规则，返回“未知假设”，不带证据。
3. 同时，`toolEvidence` 是全局 Map；后续固定的 H1–H7 复核（以及 `model-runner.ts` 的 `runHypothesisChecks(["H1"..."H7"])`）会再次按工具 key 取证据，导致 M1 的 blindspot 证据被 H5 引用，而 M1 声明的 H10 仍然没有证据。
4. 最终决策只写 `evidenceIds`，没有 `DecisionHypothesis`，因此无法回答“H10 是否参与决策”。

**根因结论：**

- 动态任务声明的假设 ≠ 该任务证据实际验证的假设。
- 全局 `toolEvidence` + 固定 H1–H7 规则会跨任务重新分配证据。
- 模型新增假设缺少可执行判定规则。
- 决策缺少显式假设参与关系。

## 4. 架构变化

### 4.1 新增 `EvidenceHypothesisRelation`

字段：

- `id`
- `evidenceId`
- `hypothesisId`
- `relationType`：`supporting` / `opposing` / `not_used` / `inconclusive` / `legacy_unknown`
- `reason`
- `source`：`rule` / `model` / `human` / `legacy`
- `createdAt` / `updatedAt`

约束：

- `@@unique([evidenceId, hypothesisId])`，同一证据对同一假设只有一条当前关系；重复写入使用 upsert，幂等。
- 证据或假设删除时级联删除关系；历史由 DecisionRevision 快照保留，不依赖关系表永久存在。
- 关系写入前校验证据属于当前 `taskId` / `strategyPlanId` / `strategyTaskId` / `cityAdcode`，假设属于当前 `planId` / `taskId`。

### 4.2 新增 `DecisionHypothesis`

字段：

- `id`
- `decisionId`
- `hypothesisId`
- `usageType`：`supports_decision` / `opposes_decision` / `risk_constraint` / `not_adopted` / `inconclusive`
- `rationale`
- `evidenceIds`
- `source`
- `createdAt` / `updatedAt`

约束：

- `@@unique([decisionId, hypothesisId])`。
- 当前计划中的每个假设都会得到显式 usage；未进入 `decideFromEvidence` 判定分支的假设写 `not_adopted`，而不是省略。
- `supports_decision` / `opposes_decision` / `risk_constraint` 必须能追溯到 `EvidenceHypothesisRelation` 的显式 supporting/opposing 关系；仅凭假设对象里的 evidenceIds 数组或证据 ID 交集不足以写入。

### 4.3 证据归因状态

`AgentEvidence` 新增：

- `attributionStatus`：`attributed` / `not_used` / `inconclusive` / `unattributable` / `pending` / `legacy_unknown`
- `attributionReason`
- `attributedAt`

规则：

- 新证据创建后，必须由 `evidence-attribution.ts` 写入关系并更新状态。
- 没有可匹配假设时，必须写 `unattributable` 和具体原因，不能停留在 `pending`。
- 历史迁移前的全部证据统一为 `legacy_unknown`，不补关系。

### 4.4 任务类型

`StrategyTask.taskType`：

- `investigation`：必须有工具执行和证据归因。
- `synthesis`：可以消费已有证据，不要求自己产生工具调用；S9/S10 使用此类型。
- `validation`：必须引用假设与证据。
- `review`：必须记录风险与依据。

迁移按既有 `strategyId` 确定性分类：S9/S10 → `synthesis`，其余历史任务 → `investigation`。这不改变任何业务结果。

## 5. 数据模型与关系图

```text
AgentTask
  ├─ StrategyPlan
  │    ├─ StrategyTask (taskType)
  │    │    ├─ AgentToolCall
  │    │    └─ AgentEvidence ──< EvidenceHypothesisRelation >── InvestigationHypothesis
  │    └─ InvestigationHypothesis ──< DecisionHypothesis >── AgentDecision
  └─ DecisionRevision (decisionSnapshot + hypothesisStates + decisionHypotheses 快照)
```

关键点：

- `AgentEvidence.strategyTaskId` 与 `AgentToolCall.strategyTaskId` 是任务归属，不是假设归属。
- 假设归属只由 `EvidenceHypothesisRelation` 表达。
- 决策使用假设只由 `DecisionHypothesis` 表达。
- `DecisionRevision.decisionHypotheses` 保存决策更新/删除前的假设关系快照；新版本不覆盖旧版本。

## 6. 迁移说明

迁移文件：`prisma/migrations/0020_v210_fact_chain/migration.sql`

执行前备份：

- 文件：`G:\ChargeMind\.local\backups\v210-phase01-before-20261214-151240.dump`
- 大小：3,518,560 bytes
- SHA256：`4D65BB6FC02778CAB469377EEAC7AEA557D3A034BB29391ACD446C929CCB96B1`

执行：

```bash
npx prisma migrate deploy
```

迁移结果：

- 20 个迁移全部应用。
- `StrategyTask`：802 `investigation` + 162 `synthesis`。
- `AgentEvidence`：901 条全部 `legacy_unknown`。
- `EvidenceHypothesisRelation`：0。
- `DecisionHypothesis`：0。

保护措施：

- 未 DROP 任何业务表。
- 未修改 0018/0019 历史迁移。
- 未删除证据、决策、候选、调查或报告。
- 未回填任何证据—假设关系。
- 仅本地开发库 `127.0.0.1:55432/chargemind`；未连接生产数据库，未执行生产迁移。

## 7. 代码变化

新增：

- `src/services/evidence-attribution.ts`
- `src/services/decision-attribution.ts`
- `src/services/strategy-fact-chain.ts`
- `src/services/strategy-fact-chain-validator.ts`
- `src/app/api/agent/tasks/[id]/strategy/fact-chain/route.ts`
- `scripts/verify-v210-phase01.ts`
- `scripts/verify-v210-phase01-api.ts`

修改：

- `prisma/schema.prisma`
- `prisma/migrations/0020_v210_fact_chain/migration.sql`
- `src/services/strategy-engine.ts`
- `src/services/strategy-advisor.ts`
- `src/services/strategy-read.ts`
- `src/services/decision-history.ts`
- `src/lib/ai-agent/model-runner.ts`

## 8. API 示例

`GET /api/agent/tasks/[id]/strategy/fact-chain`

权限：沿用 `requireAdmin()`；按当前城市上下文校验任务、策略计划、策略任务归属。

返回结构（真实字段，示例值截取）：

```json
{
  "taskId": "cmxmyf0pz0002ez4gtlbawgo7",
  "strategyPlanId": "cmxmyf0q70004ez4g...",
  "integrity": {
    "status": "complete",
    "totalTasks": 15,
    "linkedToolCalls": 20,
    "linkedEvidence": 20,
    "attributedEvidence": 17,
    "linkedHypotheses": 9,
    "decisionHypotheses": 11,
    "legacyUnknown": 0,
    "unattributed": 0,
    "issues": []
  },
  "tasks": [
    {
      "strategyTaskId": "cmxmyfiru001xez4g7dv6b42s",
      "strategyId": "M1",
      "taskType": "investigation",
      "status": "completed",
      "declaredHypothesisCode": "H8",
      "toolCalls": [
        { "id": "...", "tool": "get_city_dataset", "status": "ok", "evidenceIds": ["..."] }
      ],
      "evidence": [
        {
          "evidenceId": "cmxmyflah002rez4gslu28o02",
          "attributionStatus": "attributed",
          "relations": [
            { "hypothesisCode": "H8", "relationType": "not_used", "reason": "..." },
            { "hypothesisCode": "H1", "relationType": "supporting", "reason": "..." },
            { "hypothesisCode": "H2", "relationType": "opposing", "reason": "..." }
          ],
          "decisionImpact": { "direct": true, "indirect": false, "decisionId": "...", "reason": "直接进入 AgentDecision.evidenceIds" }
        }
      ],
      "hypotheses": [
        { "code": "H8", "status": "inconclusive", "decisionUsage": "not_adopted" }
      ],
      "decisionImpact": { "direct": true, "indirect": false, "decisionId": "...", "reason": "..." }
    }
  ],
  "decisions": [
    {
      "decisionId": "...",
      "decisionType": "further_investigation",
      "evidenceIds": ["..."],
      "hypothesisRelations": [
        { "hypothesisCode": "H1", "usageType": "supports_decision", "evidenceIds": ["..."] },
        { "hypothesisCode": "H2", "usageType": "opposes_decision", "evidenceIds": ["..."] },
        { "hypothesisCode": "H8", "usageType": "not_adopted", "evidenceIds": ["..."] }
      ]
    }
  ],
  "unusedEvidence": [
    { "evidenceId": "...", "strategyTaskId": "...", "reason": "仅用于调查，未进入当前决策的直接证据或 DecisionHypothesis.evidenceIds" }
  ],
  "unresolved": []
}
```

读接口的能力：

- 按 StrategyTask 查看工具调用与证据。
- 查看每条证据的假设关系与归因状态。
- 查看假设状态、声明假设、实际关系。
- 查看决策显式使用/未采用的假设。
- 区分直接证据、通过 DecisionHypothesis 的间接证据、未参与决策的证据。
- 区分历史 `legacy_unknown`、`unattributable`、`pending`、`inconclusive`。
- 所有查询限制在当前任务、城市、策略计划内。

## 9. M1 修复前后对比

### 修复前（历史任务 `cmxmwjgvf0002ezz4uio6z5hj`）

- M1 `cmxmwjxh9001lezz48cyvjc3b` 声明 H10。
- 3 条证据：
  - `cmxmwk0hx0029ezz47sx8bn5i` 实际被 H5 引用；
  - `cmxmwk0k5002dezz46vnjexzg` 无假设引用，但进入决策；
  - `cmxmwk0mo002hezz4avcgk2qg` 无假设引用。
- H10 没有任何证据。
- 最终决策无假设关系，只能按证据交集推测 H1/H2/H6。
- 历史事实链状态：`legacy_unknown`（15 条证据全部 legacy，不补关系）。

### 修复后（真实 DeepSeek 运行 `cmxmyf0pz0002ez4gtlbawgo7`）

M1 `cmxmyfiru001xez4g7dv6b42s` 声明 H8，实际 3 条证据：

| evidenceId | attributionStatus | 显式关系 | 决策影响 |
|---|---|---|---|
| `cmxmyflah002rez4gslu28o02` | `attributed` | H8:not_used, H1:supporting, H2:opposing | 直接证据 |
| `cmxmyflbi0031ez4g474keksf` | `not_used` | H8:not_used | 未进入 |
| `cmxmyfled0037ez4gomieqqww` | `attributed` | H2:opposing, H8:not_used | 未进入 |

M1 的声明假设 H8 没有被强行归入；H8 在最终决策中为 `not_adopted`。M2 声明 H11，同样得到 `H11:not_used` + H1/H2 的实际关系。

真实任务事实链：

- `status = complete`
- 15 个任务、20 次工具调用、20 条证据
- 17 条 `attributed`、3 条 `not_used`
- 9 个假设有实际证据关系
- 11 条 DecisionHypothesis
- `legacyUnknown = 0`、`unattributed = 0`

## 10. 事实链完整性检查结果

`strategy-fact-chain-validator.ts` 检查：

1. 任务必须有合法 `taskType`；S9/S10 必须是 `synthesis`。
2. 调查任务完成时必须有工具调用；综合任务不因无工具判失败。
3. 工具调用必须属于当前 StrategyTask。
4. 证据必须属于当前任务、城市、策略计划和 StrategyTask。
5. 新证据必须有 `attributed` / `not_used` / `inconclusive` / `unattributable` 明确状态；非 `attributed` 必须有原因；`pending` 直接报错。
6. 证据—假设关系必须类型合法、有 reason、假设属于当前计划/任务。
7. `supported` / `rejected` 假设必须有显式证据关系（历史数据降级为 warning）。
8. 决策必须显式记录假设关系；当前计划每个假设都有 usage。
9. 决策假设关系必须有可追溯证据。
10. 历史数据必须标记 `legacy_unknown`，不能伪装成完整关系。

状态：

- `complete`：无错误、无未知。
- `partial`：存在非历史 warning。
- `legacy_unknown`：仅有历史未知或历史缺失。
- `invalid`：存在归属、关系、决策缺失等错误。

真实结果：

- 新 DeepSeek 任务：`complete`，issues 为空。
- 历史任务 `cmxmwjgvf0002ezz4uio6z5hj`：`legacy_unknown`，15 条 legacy、12 条未使用证据，未伪造关系。
- 新确定性策略任务（测试夹具）：`complete`。

## 11. 真实 PostgreSQL 数据验证

- 数据库：PostgreSQL 17，`127.0.0.1:55432`，`chargemind.public`。
- 迁移后：
  - StrategyTask 964（802 investigation / 162 synthesis）
  - AgentEvidence 901（全部 legacy_unknown）
  - EvidenceHypothesisRelation 0
  - DecisionHypothesis 0
- 真实 DeepSeek 运行后（任务 `cmxmyf0pz0002ez4gtlbawgo7`）：
  - 20 条新证据全部有明确归因状态（17 attributed / 3 not_used）
  - 27 条 EvidenceHypothesisRelation（6 supporting / 14 opposing / 7 not_used）
  - 11 条 DecisionHypothesis
  - 0 pending / 0 unattributed / 0 legacy
- 真实 M1/M2：
  - M1 声明 H8：3 条证据均未被强行归入 H8，H8 关系为 `not_used`
  - M2 声明 H11：3 条证据均未被强行归入 H11，H11 关系为 `not_used`

## 12. 历史兼容

- 所有迁移前证据保持 `legacy_unknown`，不补关系。
- 旧假设没有关系时，`supported/rejected` 只产生 legacy warning，不判新任务 invalid。
- 旧决策没有 DecisionHypothesis 时，若同一计划含 legacy 证据，返回 `legacy_unknown`，不自动补关系。
- 旧报告、候选、调查、证据、决策均保留；迁移只新增表和字段。
- 旧任务 `taskType` 按 strategyId 确定性分类，不改变任务执行结果。
- `DecisionRevision` 旧快照保持原样；新快照才包含 `decisionHypotheses`。

## 13. 测试报告

### 真实 PostgreSQL / 服务层

- `scripts/verify-v210-phase01.ts`：**37 通过 / 0 失败**
  - 证据多对多、supporting/opposing/not_used/inconclusive、幂等、跨任务/跨城市拒绝
  - 决策多假设、无证据拒绝、DecisionRevision 快照
  - M1 H10/H8 声明与实际证据归属
  - 直接/间接/未使用证据
  - S9/S10 synthesis、investigation 伪装拒绝
  - legacy_unknown 兼容
  - 真实确定性策略引擎一次完整运行，事实链 `complete`

- `scripts/verify-v210-phase0.ts`：**53 通过 / 0 失败**（真实 PostgreSQL）
- `scripts/verify-v210-model-association.ts`：**7 通过 / 0 失败**（模型输出注入，工具/数据真实）
- `scripts/verify-v210-api.ts`：**12 通过 / 0 失败**（真实 HTTP）

### HTTP 集成

- `scripts/verify-v210-phase01-api.ts`：**11 通过 / 0 失败**
  - 登录、城市上下文、fact-chain 200
  - task→tool→evidence、evidence→hypothesis、decision→hypothesis
  - 直接/间接影响
  - S9/S10 synthesis
  - 跨城市 403、未登录 401

### V2.5–V2.9 回归

| 套件 | 结果 | 类型 |
|---|---:|---|
| `npm run test:unit` | 26 / 0 | 单元测试（含真实服务层空间计算） |
| `node --env-file=.env scripts/e2e-tests.mjs` | 40 / 0 | 真实 HTTP + 真实高德/数据库 |
| `verify-v25-agent.mjs` | 25 / 0 | 真实 HTTP + 真实工具/数据 |
| `verify-v25-cancel.mjs` | 6 / 0 | 真实 HTTP 取消/重试 |
| `verify-v26-protocol.ts` | 11 / 0 | 注入模型协议 |
| `verify-v27-investigation.ts` | 18 / 0 | 真实 PostgreSQL |
| `verify-v27-phase3.ts` | 14 / 0 | 真实 PostgreSQL |
| `verify-v29-strategy.ts` | 37 / 0 | 真实 PostgreSQL + 真实工具/数据 |
| `verify-v29-phase2-engine.ts` | 9 / 0 | 注入模型 + 真实工具/数据 |
| `verify-v29-phase2-rules.ts` | 14 / 0 | 注入模型 |
| `verify-v29-phase2-path.ts` | 12 / 0 | 注入模型 + 真实工具/数据 |
| `verify-v29-phase2-1-reliability.ts` | 28 / 0 | 注入故障 + 真实工具/数据 |
| `verify-v29-phase2-1-real-model.ts` | 19 / 0 | **真实 DeepSeek**（输入 11,792 / 输出 5,112 tokens） |
| `verify-v29-api.mjs` | 25 / 0 | 真实 HTTP |

### 类型与构建

- `npx tsc --noEmit`：通过
- `npm run build`：通过，包含 `/api/agent/tasks/[id]/strategy/fact-chain`

## 14. 尚未解决问题

1. 模型新增假设（H8–H14 等）仍没有可执行验证规则，只能标记 `not_used` 并说明原因；本阶段不伪造其成立/否定。
2. `validation` / `review` 任务类型已支持枚举与校验，但当前生产种子尚未生成这两类任务；本阶段不做新功能扩展。
3. DecisionHypothesis 的 `evidenceIds` 取自该假设的真实支持/反驳证据；它与 `AgentDecision.evidenceIds`（直接决策证据）不是同一集合，API 已分别表达 direct/indirect。
4. 历史 `DecisionRevision` 中 0019 之前的 7 条快照仍为 NULL，未回填。
5. 前端未新增事实链可视化（本阶段明确禁止开发复盘可视化前端）。

## 15. 尚未验证事项

- 真实模型只验证了一次完整运行（任务 `cmxmyf0pz0002ez4gtlbawgo7`），不代表所有模型/所有城市的统计稳定性。
- 真实模型新增假设的语义正确性未验证；当前只验证“不被强行归入”。
- 生产数据库未连接、未迁移；生产迁移与生产数据验证不在本阶段范围。
- `review` / `validation` 任务只有结构校验测试，没有生产任务样本。
- 未进行前端人工验收；本阶段只交付 API 与后端事实链。

## 16. 是否满足进入 V2.10 阶段 1

**不满足自动进入条件。** 阶段 0.1 已完成并等待项目负责人验收；未开始 AI 复盘、AI 策略评分、自动修正、跨城市知识库、复盘前端或新聊天界面。
