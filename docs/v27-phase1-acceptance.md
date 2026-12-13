# ChargeMind V2.7 Phase 1 验收报告

> 阶段：Investment Investigation & Revision Infrastructure（投资调查与版本基础设施）
> 日期：2026-12-13
> 基线：`origin/main` = `d7b3d15`（V2.6）；本次开发提交见 `git log`
> 环境：本地 PostgreSQL 17（55432）+ 线上 `http://43.164.0.215:8080`
> 测试标签：**A 本地自动化通过 / B 本地真实数据库通过 / C 线上真实环境通过 / D 尚未验证**
> 本阶段只做调查体系，不包含 Phase 2+ 的模型需求解析、候选生命周期、证据继承、版本对比。

---

## 1. 实际修改文件清单

| 文件 | 改动 |
|---|---|
| `prisma/schema.prisma` | 新增 `Investigation`、`AgentRequirementRevision`；`AgentTask` 增加 investigation/parent/revision/rawInput/requirementVersion/datasetVersion/dataFingerprint；`Report` 增加 taskId/version/supersedes |
| `prisma/migrations/0010_v27_investigation/migration.sql` | 新表、字段、索引、外键、报告归属安全回填 |
| `prisma/migrations/0011_v27_revision_task_unique/migration.sql` | 补 `AgentRequirementRevision.taskId` 唯一索引（schema diff 发现后新增） |
| `src/services/investigation.ts` | 调查创建、事务内版本号生成（行锁）、parent 链、需求 diff、详情/列表/版本分页 |
| `src/lib/ai-agent/requirements.ts` | 新增 `diffRequirements()`（预算/数量/场景/半径/区县/约束/说明） |
| `src/lib/ai-agent/executor.ts` | 任务创建改走 `createTaskVersion`；保存 rawInput；返回 investigation/revision/parent；任务详情返回版本/报告历史/变更 |
| `src/lib/ai-agent/report.ts` | 报告绑定 taskId/version，`supersedesId` 指向上一份；报告基本信息加入调查/版本/原始输入 |
| `src/app/api/agent/investigate/route.ts` | 支持 `investigationId`、`rawInput`；服务端生成 revision |
| `src/app/api/agent/investigations/route.ts` | GET 调查列表 / POST 创建调查 |
| `src/app/api/agent/investigations/[id]/route.ts` | 调查详情（版本 + 报告 + 变更记录） |
| `src/app/api/agent/investigations/[id]/revisions/route.ts` | 版本列表分页 |
| `src/app/api/reports/[id]/route.ts` | 返回 taskId/version/supersedesId（legacy 为 null） |
| `src/app/ai-agent/page.tsx` | 加载调查列表、未归档任务、未关联报告 |
| `src/features/ai-agent/investment-workbench.tsx` | 左栏调查/版本/legacy；原始需求、变更摘要；报告历史入口 |
| `scripts/verify-v27-investigation.ts` | 数据模型/并发/报告版本/legacy 测试 |
| `scripts/verify-v27-api.mjs` | 调查/版本/分页/并发/越权 HTTP 测试 |
| `docs/v27-phase1-acceptance.md` | 本报告 |
| `docs/assets/v27/*.png` | 线上 UI 截图 |

未修改：V2.4 空间引擎、14 个工具、DeepSeek Tool Calling、确定性降级、取消/重试/预算/证据链。

---

## 2. 数据库模型变化

### 新增 `Investigation`

`id, title, cityAdcode, cityName, status, rootRequirement, currentRevision, createdAt, updatedAt`；索引 `(cityAdcode, updatedAt)`。

### 新增 `AgentRequirementRevision`

`id, investigationId, taskId（唯一，nullable）, revision, previousRequirement, currentRequirement, changedFields, changeSummary, createdAt`；
唯一约束 `(investigationId, revision)`；索引 `(investigationId, revision)`。

### `AgentTask` 扩展

`investigationId, parentTaskId, revision（默认0）, rawInput, requirementVersion, datasetVersion, dataFingerprint`；
唯一约束 `(investigationId, revision)`；索引 `(investigationId,revision)`、`parentTaskId`。
历史任务：investigationId 为 null，revision=0，保留原状。

### `Report` 扩展

`taskId（nullable）, version（默认1）, supersedesId（nullable）`；
唯一约束 `(taskId, version)`；索引 `(taskId,version)`。
历史报告保留；无法确认的报告 taskId=null，不猜测。

---

## 3. Migration 执行结果

| 项目 | 结果 | 标签 |
|---|---|---|
| 0010_v27_investigation | 本地/线上均 applied | B/C |
| 0011_v27_revision_task_unique | 本地/线上均 applied | B/C |
| `prisma migrate status` | **Database schema is up to date!**（11 migrations） | B/C |
| `prisma migrate diff` | **No difference detected / DIFF_EXIT=0** | B/C |
| 表/索引/外键 | 新表、唯一索引、FK 均存在；迁移仅新增，不改旧列类型 | B/C |
| 锁表风险 | 仅新增列（可空/默认值）与索引；历史 57 报告/40 任务数据量小，迁移快速 | B |
| 回填范围 | 只按 `AgentTask.reportId = Report.id` 精确回填 | B |

**迁移过程中发现并修复**：0010 首次应用后 `migrate diff` 报告缺少 `AgentRequirementRevision.taskId` 唯一索引；新增 0011 补齐，最终 diff=0。未清库、未删除历史记录。

---

## 4. 历史数据迁移结果

迁移前线上：40 个 AgentTask、57 份 Report；其中 36 个任务有 `reportId`。

| 指标 | 结果 | 标签 |
|---|---|---|
| 历史报告总数 | **57（全部保留）** | C |
| 可精确回填 taskId | **36**（36/36 与 task.reportId 对应） | B/C |
| 无法确认归属 | **21**（taskId=null，legacy/unlinked） | B/C |
| 错误绑定 | **0**（未按城市/名称/时间猜测） | B/C |
| 旧任务 investigationId | 保持 null；revision=0 | B/C |
| 历史报告访问 | legacy 报告 GET/HTML 导出实测 200（如 `E2E 验收报告`） | C |

迁移后新增测试任务导致总数变为 61（39 linked / 22 unlinked）；这不是改写历史，57 份历史报告仍在。本阶段测试创建的 API 测试调查已清理，未删除历史报告。

---

## 5. API 接口清单

| 方法 | 路径 | 说明 | 状态 |
|---|---|---|---|
| GET | `/api/agent/investigations?limit&offset` | 当前城市调查列表 + 最近版本 | 新增 / C |
| POST | `/api/agent/investigations` | 创建调查（城市/标题/原始输入/初始需求） | 新增 / C |
| GET | `/api/agent/investigations/{id}` | 详情（版本、报告、需求变更） | 新增 / C |
| GET | `/api/agent/investigations/{id}/revisions?limit&offset` | 版本分页 | 新增 / C |
| POST | `/api/agent/investigate` | 兼容旧调用；新增 investigationId/rawInput；服务端生成 revision/parent | 扩展 / C |
| GET | `/api/agent/tasks/{id}` | 新增 investigationId/revision/rawInput/reports/change | 扩展 / C |
| GET | `/api/reports/{id}` | 新增 taskId/version/supersedesId；legacy null | 扩展 / C |

权限：全部 `requireAdmin`；调查/任务/报告按当前城市隔离；跨城 403；非法 investigationId 404。

---

## 6. 前端变化

保留三栏布局与地图/候选/AI 研判/可信度，仅做必要版本功能：

- **左栏**：调查列表（标题、当前 V、版本列表）；点击版本加载任务；`未归档任务（V2.6 历史）` 继续显示 investigationId=null 的任务；`历史报告（未关联任务）` 保留 legacy 报告入口。
- **中间需求区**：新增“调查版本 Vn”“用户原始需求折叠”“本版本需求变更（字段 + 摘要）”“调查 ID”。
- **报告区**：当前版本报告 + `同一任务历史报告` v1/v2 链接；未关联报告在左栏独立入口。
- 未开发复杂版本对比页面（按阶段要求）。

截图：`docs/assets/v27/01-investigations.png`、`02-version-change.png`、`03-version-panel.png`、`04-report-history.png`。

---

## 7. 自动化测试结果

| 测试 | 结果 | 标签 |
|---|---|---|
| `verify-v27-investigation.ts`（数据/并发/报告/legacy） | **17/17** | A/B |
| `verify-v27-api.mjs`（HTTP 调查/版本/分页/跨城/非法 ID/并发） | **14/14** | C |
| 并发版本 revision（本地 5 并发） | `[4,5,6,7,8]` 唯一连续 | A/B |
| 并发版本 revision（线上 2 并发） | `[3,4]` 唯一 | C |
| 报告重新生成 | v1 → v2，旧报告保留，supersedes 正确，task.reportId 指向 v2 | A/B |
| legacy 报告 | taskId=null，GET/export 200 | C |
| 原始输入 | V1/V2/V3 rawInput 均保存 | A/B/C |
| 变更字段 | V2 `budgetWan` 100→150 被识别 | A/B/C |
| TypeScript | 0 错误 | A |
| 生产构建 | 成功 | A |

---

## 8. V2.6 回归测试结果

| 套件 | 结果 | 标签 |
|---|---|---|
| V2.5 Agent（真实数据） | **25/25** | C |
| V2.6 Tool Calling 协议 | **11/11** | C |
| V2.5 工具/权限 | **12/12** | C |
| V2.5 取消/重试 | **6/6** | C |
| V2.4 API | **19/19** | C |
| V2.4 空间服务 | **11/11** | A/B |
| 空间算法 | **19/19** | A |
| 项目单测 | **26/26** | A |
| V2.2–V2.4 e2e | **40/40** | C |
| 迁移一致性 | up to date / diff 0 | C |

未修改 DeepSeek 调用、14 工具、确定性降级、取消/重试、证据链；回归未发现破坏。

---

## 9. 历史报告兼容情况

- 36 份通过 `AgentTask.reportId` 精确关联的报告已回填 `taskId`、`version=1`；
- 21 份无法确认的报告 `taskId=null`，UI 在“历史报告（未关联任务）”中保留入口；API 详情/导出仍可访问；
- 旧任务 `investigationId=null`、`revision=0`，以“未归档任务”显示；
- 新报告 `taskId/version/supersedesId` 正确；旧报告不被覆盖/删除；
- 未按城市/候选名/创建时间猜测绑定；无错误绑定。

---

## 10. 未完成项（本阶段刻意不做）

- 模型直接理解原始自然语言需求（Phase 2）；
- candidateKey / 候选生命周期 / 跨版本匹配（Phase 3）；
- 证据继承/失效/候选重评（Phase 3–4）；
- 历史版本指标对比页面（Phase 4）；
- 数据采集计划、多用户/RBAC、全国扩面（后续）。

## 11. 风险与后续建议

| 风险 | 说明 | 建议 |
|---|---|---|
| 报告并发版本冲突 | `(taskId,version)` 唯一；并发重新生成可能唯一键冲突（当前未重试） | 下一阶段加重试/事务冲突处理 |
| UI 新建下一版本 | API 已测（14/14）；浏览器只验证了加载/变更/报告历史，未点击“确认并分析”创建下一版 | Phase 2 前补浏览器路径测试 |
| 高并发 | 本地 5 并发、线上 2 并发通过；未做 20+ 压测 | 后续压测行锁/连接池 |
| 历史 legacy | 21 份报告永久 taskId=null（按设计） | UI 继续保留入口 |
| 旧任务未归档 | 40 个旧任务 investigationId=null | 不猜测回填；后续可人工归档 |
| 测试数据 | API 测试调查已清理；V2.5 回归产生少量真实分析历史 | 可接受 |
| 迁移 0010+0011 | 两次迁移；后续发布可 squash | 不修改已应用迁移 |

---

## 12. 结论

**有条件通过。**

Phase 1 的目标全部完成：调查根、事务化版本号、parent 链、原始输入、需求变更记录、报告 taskId/version/supersedes、历史报告安全回填、调查/版本 API、左栏调查/版本 UI、任务详情版本信息、回归测试。

条件（非阻塞 Phase 1 交付，但需后续补强）：
1. 同一任务并发重新生成报告的唯一键冲突未做自动重试；
2. 浏览器未实际点击“确认并分析”创建下一版本（API 已 14/14 验证，UI 代码已实现）；
3. 20+ 并发版本创建未压测。

本阶段到此停止，不开始 Phase 2。
