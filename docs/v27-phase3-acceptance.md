# ChargeMind V2.7 Phase 3 验收报告

> 阶段：Candidate Lifecycle & Cross-Revision Intelligence
> 日期：2026-12-13　线上：http://43.164.0.215:8080
> 基线：V2.6 / V2.7 Phase 1 / Phase 2 / 地图专项
> 结论：**有条件通过**（核心闭环通过；人工确认 pending 匹配、数据更新归因的端到端验证仍有限）

## A. 本地自动化通过

| 测试 | 通过/总数 | 失败 |
|---|---:|---:|
| TypeScript `tsc --noEmit` | 0 错误 | 0 |
| 生产构建 | 成功 | 0 |
| 项目单测 | 26/26 | 0 |
| 空间算法 | 19/19 | 0 |
| 空间服务 | 11/11 | 0 |
| Phase 1 数据/报告 | 18/18 | 0 |
| Phase 3 候选生命周期（本地真实 DB） | **14/14** | 0 |

Phase 3 覆盖：同位置自动匹配、同名远距离不匹配、中等置信度 pending、一对一防重复、V1 建身份、相同位置跨版本稳定 key、评分变化、新候选、旧候选保留、淘汰、重新激活、轨迹、不同 Investigation 同坐标不共享 key、finalize 幂等。

## B. 本地真实数据库通过

| 项目 | 结果 |
|---|---|
| 数据库 | PostgreSQL 17（本地 55432） |
| Migration | **0012_phase3_candidate_lifecycle**；共 12 个迁移 |
| `prisma migrate status` | up to date |
| schema diff | **No difference detected** |
| 新增表 | CandidateIdentity、CandidateMatch、CandidateChange |
| AgentCandidate 扩展 | candidateKey/identityId/lifecycle/matchConfidence/matchStatus |
| 历史候选 | candidateKey/lifecycle 保持 NULL，**未回填** |
| 事务 | finalize 使用 `SELECT ... FOR UPDATE` + 唯一约束；幂等 |
| 旧候选 | 只更新 identity 状态，不覆盖旧 AgentCandidate/证据/报告 |

## C. 线上真实环境通过

### C1. Phase 3 API：14/14

| 用例 | 结果 |
|---|---|
| 创建调查 + V1（真实空间分析） | 通过；3 个候选均建立 key/new |
| V2 预算修改后重跑 | 通过；3 个候选保持相同 key（active） |
| 对比 API V1→V2 | 通过；hasPrevious/hasIdentity/summary 正确 |
| V3 改为 3000m/办公/交通枢纽 | 通过；新增 2、变化 1、淘汰 2 |
| V2→V3 对比 | 通过；变化记录非空 |
| V3 报告包含“跨版本候选变化”章节 | 通过（17 章节） |
| 候选轨迹 API | 通过；返回历史/变化 |
| 未配置模型解释 | 通过；source=deterministic |
| 真实模型解释 | 通过；source=model，仅引用结构化变化 |
| 跨城对比 | 403 |
| 三版报告均存在 | 通过（历史未覆盖） |

### C2. 浏览器 E2E

- 加载 V3 任务，显示 candidateKey、lifecycle、历史轨迹入口；
- 点击“对比上一版本”：显示 V2→V3 摘要、变化列表、原因/决策影响；
- 地图显示生命周期颜色：new 绿、changed 橙、eliminated 红（上一版淘汰候选 ×）、pending 灰；
- 点击“AI 解释变化”：真实 DeepSeek 返回模型解释（source=model）；
- 历史轨迹显示版本/评分/等级/变化；
- 截图：`docs/assets/v27/phase3/01-compare.png`、`02-ai-explain.png`、`03-history.png`。

### C3. 回归

| 套件 | 结果 |
|---|---|
| V2.5 Agent | 25/25 |
| V2.2–V2.4 e2e | 40/40 |
| V2.7 Phase 1 API | 14/14 |
| Phase 1 数据/报告 | 18/18 |
| Phase 3 生命周期 | 14/14 |
| 地图专项 | 9/9 API + 浏览器（前序） |
| 安全 | 跨城 403、管理员、Key 不返回 |

## D. 尚未验证

| 项 | 说明 |
|---|---|
| pending 匹配的人工确认流程 | 服务端保存 pending match/UI 展示；本阶段没有“确认/拒绝匹配”操作接口 |
| 数据更新 vs 需求变化的端到端归因 | 算法支持 fingerprint/quality/algorithm/model 分类；本次线上测试主要触发 mixed/requirement，未受控制地只更新城市数据 |
| 拆分/合并场景 UI | 匹配算法防止一对多自动合并；未实现拆分/合并确认工作流 |
| 历史候选身份回填 | 按设计不回填；Phase 1/2 旧候选无法跨版本对比 |
| 20+ 并发 finalize | 未做高并发压测；事务行锁/唯一约束已实现 |
| 真实模型解释的事实边界 | 已要求只读结构化变化；模型可能用“mixed”概括多因素，不能替代人工归因 |
| 地图对比全量交互 | 生命周期颜色/淘汰覆盖已验证；未做版本双图层叠加开关 |

## 1. Git 提交

| 提交 | 内容 |
|---|---|
| `e8162ac` | 候选身份/生命周期/匹配/变化/AI 解释/API/UI/报告核心 |
| `f20dedb` | 候选轨迹 UI、地图生命周期色、报告对比、验收脚本 |
| `待提交` | Phase 3 验收/测试文档、截图 |

> 远程推送若网络失败，最新提交仅在本地；线上部署使用本地 archive。验收时以线上构建和 Git 提交核对。

## 2. 修改文件

**新增**
- `prisma/migrations/0012_phase3_candidate_lifecycle/migration.sql`
- `src/services/candidate-lifecycle.ts`
- `src/services/candidate-explain.ts`
- `src/app/api/agent/investigations/[id]/compare/route.ts`
- `src/app/api/agent/investigations/[id]/candidates/[key]/route.ts`
- `src/app/api/agent/candidates/explain/route.ts`
- `scripts/verify-v27-phase3.ts`
- `scripts/verify-v27-phase3-api.mjs`
- `docs/v27-phase3-audit.md` / `design.md` / `acceptance.md` / `test-report.md`

**修改**
- `prisma/schema.prisma`
- `src/lib/ai-agent/executor.ts`、`model-runner.ts`（成功收尾 finalize；retry/cancel 清理）
- `src/lib/ai-agent/types.ts`、`report.ts`
- `src/features/ai-agent/investment-workbench.tsx`
- `src/features/ai-agent/spatial-map-workbench.tsx`
- `package.json`、`README.md`

## 3. 数据表/迁移

- `CandidateIdentity`：调查内稳定身份，candidateKey 唯一，currentLifecycle；
- `CandidateMatch`：跨版本匹配、置信度、距离/重叠、auto/pending；
- `CandidateChange`：before/after/fields/summary、cause/confidence、decisionImpact、evidenceIds；
- `AgentCandidate`：candidateKey/identityId/lifecycle/matchConfidence/matchStatus；
- 历史数据不回填；所有字段 nullable。

## 4. API

- `GET /api/agent/investigations/[id]/compare?fromTaskId&toTaskId`
- `GET /api/agent/investigations/[id]/candidates/[key]`
- `POST /api/agent/candidates/explain`
- `GET /api/agent/tasks/[id]`：候选增加 key/lifecycle/matchConfidence/matchStatus。

## 5. 核心算法

- 正方形候选：距离 + 重叠率 + 面积相似 + 同区县 tie-break；
- 高 ≥0.78 自动沿用 key；中 0.55–0.78 新 key + pending_review；低不匹配；
- 一对一贪心，防止旧候选被重复占用；
- 生命周期：new/active/changed/eliminated/reactivated/pending_review；
- 原因：requirement/data/algorithm/model/quality/mixed/unknown；无法确定 unknown；
- 淘汰不删除旧 AgentCandidate；重新出现可 reactivated；
- 模型只解释，不写库。

## 6. 已知问题

1. pending 匹配只展示，没有“确认匹配”操作；后续需要人工确认 API/UI。
2. 变化原因多为 `mixed`（需求/数据/模型可能同时变化），这是保守结果，不是编造。
3. 历史 Phase 1/2 候选没有 key，不能对比；不做猜测回填。
4. 报告对比章节只读已计算变化；finalize 失败时报告不伪造对比。
5. 20+ 并发 finalize 未压测。
6. 地图对比为生命周期颜色/淘汰覆盖，未做双版本图层并排。

## 7. 结论

**有条件通过。**

核心闭环已完成：稳定 candidateKey（同调查内）、跨版本匹配、生命周期、淘汰/重新激活、变化记录、AI 解释、对比 API、候选轨迹、地图生命周期色、报告章节、历史数据保留。

条件：
- pending 匹配的人工确认流程；
- 受控数据更新下的 cause 归因验证；
- 拆分/合并确认；
- 并发压测。
这些不影响 Phase 3 核心交付，但应在 Phase 4 前补强。
