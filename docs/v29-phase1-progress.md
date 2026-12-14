# ChargeMind V2.9 Phase 1 实施进度：AI 策略决策引擎

- 实施日期：2026-12-14
- 范围：阶段一（策略计划 / 任务调度 / 假设验证 / 动态调整 / 风险研判 / 证据驱动决策 / UI 与接口 / 测试 / 文档）
- 状态：**已实现并通过验收**（正常、数据不足、反向质疑、动态调整、预算异常、证据一致性、并发与权限）

## 1. 交付清单

### 1.1 数据模型（迁移 `0014_v29_strategy_engine`）

| 表/字段 | 用途 |
| --- | --- |
| `StrategyPlan` | 每个任务唯一的策略计划：目标、范围、约束、调查重点、停止条件、预期产物、预算、轮次、状态、阻塞原因 |
| `StrategyTask` | 可执行策略任务：编号、目标、关联假设、所需工具、依赖、优先级、状态、成功标准、停止条件、证据、耗时 |
| `InvestigationHypothesis` | 调查假设：验证条件、计划/已执行工具、支持/反对证据、结论、可信度、未解决事项 |
| `StrategyAdjustment` | 调整记录：轮次、触发类型、原因、调整前后计划快照、触发证据 |
| `AgentDecision` 新字段 | `decisionType`、`conditions`、`riskAssessment`、`nextActions`、`strategyPlanId` |

迁移只做新增，未删除既有索引或修改既有默认值。

### 1.2 服务端引擎

- `src/services/strategy-engine.ts`
  - 计划生成：7 条假设（H1 数据充足性、H2 需求代表性、H3 供给缺口、H4 竞争可进入、H5 盲区真实性、H6 候选差异、H7 未验证假设）+ 10 个基础策略任务。
  - 执行循环：按依赖与优先级调度；每步校验取消/超时/工具预算；工具失败记录并降级，不伪装成功。
  - 假设判定：只用真实 artifacts 与证据 ID；证据不足一律 `inconclusive`。
  - 动态调整：
    - H2 被否定 → 插入 `S2b`（500m 细格网 + 全类别）复核集中度；
    - 候选半径内站点 ≥8 或最近站 <300m → 插入 `S4b` 点级竞争复核；
    - 工具全失败 → 记录调整并把结论可信度降级；
    - H1 被否定 → 跳过 S2–S8，直接进入数据不足决策。
  - 风险研判：逐候选输出优势、劣势、结构化风险（数据充分性/代表性/POI 集中/现有覆盖/竞争/边界/关键数据缺失/未验证假设）、反向证据、未验证事项、不建议原因。
  - 决策：`recommended / conditional / further_investigation / not_recommended / insufficient_data`，条件与后续行动显式输出；决策证据经过归属校验。
  - 预算：轮次默认 3（1–6）、工具 18（6–30）、时长 3 分钟（1–10），耗尽即失败，不生成候选/报告。
  - 并发：原子抢占运行权，重复启动被拒。
- `src/services/strategy-read.ts`：只读 DTO、进度统计、时间线轨迹。

### 1.3 API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/agent/tasks/[id]/strategy` | 策略详情（计划/任务/假设/调整/决策/轨迹/进度） |
| POST | `/api/agent/tasks/[id]/strategy` | 创建/重建策略并执行（运行中拒绝、已完成不重复跑、失败/取消可重试） |
| GET | `/api/agent/tasks/[id]/strategy/progress` | 执行进度 |
| GET | `/api/agent/tasks/[id]/strategy/hypotheses` | 假设列表与验证结论 |
| GET | `/api/agent/tasks/[id]/strategy/adjustments` | 调整历史 |
| GET | `/api/agent/tasks/[id]/strategy/risk` | 风险研判 |
| GET | `/api/agent/tasks/[id]/strategy/decision` | 最终决策 |
| GET | `/api/agent/tasks/[id]/strategy/trace` | 完整调查轨迹（时间线） |
| GET | `/api/agent/investigations/[id]/strategy` | 调查最新版本的策略详情 |

所有接口要求管理员会话，并校验任务/调查属于当前城市。

### 1.4 前端

- 新增 `src/features/ai-agent/strategy-panels.tsx`，嵌入 AI 工作台任务详情：
  - 策略面板：目标、范围、约束、重点、停止条件、预算使用、任务状态、调整记录；
  - 调查过程：时间线（策略/任务/工具/假设/调整/决策）；
  - 假设验证：状态、可信度、结论、支持/反对证据数、未解决事项；
  - 风险研判：整体风险、逐候选优势/劣势/风险/未验证事项、反向质疑；
  - 最终决策：决策类型、依据、前置条件、后续行动、证据、模型复核（仅解释）。
- 任务模式徽标新增"策略引擎"；运行中每 3 秒刷新，失败任务可直接重新生成策略。
- 报告新增「AI 策略计划」「调查假设验证记录」「策略动态调整记录」「风险研判与反向质疑」章节。

## 2. 验收结果

| 脚本 | 覆盖 | 结果 |
| --- | --- | --- |
| `npx tsx scripts/verify-v29-strategy.ts` | 正常/数据不足/反向质疑/动态调整/预算/模型缺失/证据一致性/并发/权限 | **37 通过 / 0 失败** |
| `node scripts/verify-v29-api.mjs` | 9 个策略 API、权限、404、已完成任务不重复执行、页面可达 | **22 通过 / 0 失败** |
| `node scripts/verify-v25-agent.mjs` | V2.5 主链路回归（需求/真实数据/候选/证据/报告/跨城/安全） | **25 通过 / 0 失败** |
| `node scripts/verify-v25-cancel.mjs` | 取消/重试与"取消后不得写成功" | **6 通过 / 0 失败** |
| `npx tsx scripts/verify-v27-phase3.ts` | 候选生命周期/对比/轨迹 | **14 通过 / 0 失败** |
| `npx tsx scripts/spatial-engine-tests.ts` | 空间评分/完整度/参数归一 | **19 通过 / 0 失败** |
| `npx tsx scripts/unit-tests.ts` | 评分/数据完整度/需求解析 | **26 通过 / 0 失败** |
| `npx tsc --noEmit` / `npm run build` | 类型与生产构建 | 通过 |

关键实测输出（深圳真实数据，6969 个充电站 / 796 条需求 POI）：

- 12 次真实工具调用、12 条证据；H1 支持、H2 否定、H3 支持、H4 否定、H6 支持、H7 证据不足；
- 触发 2 次动态调整：`S2b` 细格网集中度复核、`S4b` 候选点竞争复核；
- 决策 `further_investigation`（需求代表性 low、POI 头部集中），3 个候选但**不推荐投资**；
- 成都无数据：`insufficient_data`、0 候选、7 个空间任务跳过、报告解释数据缺口；
- 预算 6 次工具：任务失败、无候选、无报告；模型配置不存在：调查仍成功且 `modelCalls=0`。

## 3. 设计决策

1. **确定性优先**：Phase 1 的策略与假设由服务端规则生成，保证可复现与可审计；模型只做风险复核，不允许改数或写库。
2. **假设必须可反驳**：每个假设都有阈值与证据要求；不满足即 `rejected`/`inconclusive`，禁止"为了推荐而成立"。
3. **决策类型即产品承诺**：`recommended` 只表示"值得进一步考察"；条件、未验证事项与后续行动必须同屏展示。
4. **证据服务端校验**：决策只接受本任务/本城市证据，跨任务证据被拒绝并记录日志。
5. **失败优于假成功**：预算耗尽、工具失败、数据不足都保留真实状态；报告与候选只在证据支持时生成。

## 4. 已知限制

- 收益/回本仍无法计算：未接入车流、订单、枪数/功率/价格、建设与运营成本；报告与决策明确标注。
- 需求代表性依赖 POI 缓存质量，S2b 只能复核集中度，不能替代真实需求数据。
- 模型未参与假设提出与工具选择；Phase 2 可在服务端预算与校验框架内开放。
- 模型驱动的工具调用任务（V2.6 路径）仍按模型自主执行，不生成策略计划；工作台会显示"策略计划尚未生成"。Phase 2 将把模型路径纳入同一策略/假设框架，或在模型调用后还原策略轨迹。
- 工作台面板为只读展示；手动编辑策略/假设需要 Phase 2 的权限与审计设计。
- 迁移脚本未修复历史 drift（`CollectionTask_status_idx` 等），避免影响线上结构。

## 5. 下一阶段建议

1. 接入真实车流/订单与场站运营数据，新增收益与回本假设（必须可验证、可否定）。
2. 模型参与"提出假设 + 建议调整"，所有建议进入 `StrategyAdjustment` 并由服务端校验后才执行。
3. 策略模板复用（按场景/城市等级），支持人工编辑与版本对比。
4. 指标化：假设命中率、调整有效率、决策与后续实际结果对比。
5. 报告增加策略时间线与证据附录（证据 ID、参数、算法版本、生成时间）。

## 6. 复现命令

```bash
# 本地 PostgreSQL（示例端口 55432）
pg_ctl start -D .local/pgdata -o "-p 55432 -c listen_addresses=127.0.0.1"

npx prisma migrate deploy
npx prisma generate
npx tsc --noEmit
npm run build

npx tsx scripts/verify-v29-strategy.ts
npm start            # 另开终端
node scripts/verify-v29-api.mjs
```
