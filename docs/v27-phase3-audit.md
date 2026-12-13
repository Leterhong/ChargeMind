# ChargeMind V2.7 Phase 3 审计：候选生命周期与跨版本匹配

> 审计日期：2026-12-13　基线：V2.7 Phase 2 + 地图专项
> 结论：现有候选有“版本内记录”，没有“跨版本身份”；不能直接做可靠的 V1/V2 对比，需要新增身份/匹配/变更表，不能在 AgentCandidate 上猜测回填。

## 1. 现有数据模型

| 模型 | 关键字段 | 现状 |
|---|---|---|
| `AgentTask` | investigationId, parentTaskId, revision, rawInput, requirement, mode, modelConfigId, dataFingerprint, status | Phase 1/2 已有版本链；dataFingerprint 目前通常为 null |
| `AgentCandidate` | id, taskId, rank, name, centerLng, centerLat, cellM, score, grade, confidence, metrics, coverage, competition, strengths, risks, aiJudgement, evidenceId | **没有 candidateKey/lifecycle/identity**；每次任务新建行 |
| `AgentEvidence` | taskId, kind, source, summary, algorithmVersion | 按 task 归属；候选 evidenceId 不是候选级证据外键 |
| `AgentDecision` | taskId unique, recommendedCandidateId, rationale, uncertainty, evidenceIds, modelNarrative | 按任务；推荐指向本任务候选 id |
| `Investigation` | currentRevision, tasks, revisions | 版本链已有 |
| `AgentRequirementRevision` | investigationId, revision, changedFields, changeSummary | 需求变化已有，可用于原因分类 |
| `Report` | taskId, version, supersedesId | 已绑定任务/版本 |

## 2. 候选生成/保存流程

确定路径：
- 确定性：`executor.ts` 工具循环中，`candidates` artifact 逐条 `prisma.agentCandidate.create`；
- 模型：`model-runner.ts` 解析 final JSON 后逐条 `prisma.agentCandidate.create`；
- 两处都只写当前 `taskId`，没有旧候选查询/匹配；`retry`/`cancel` 会删除当前任务候选；
- 报告在候选/决策之后创建。

### 识别到的问题

1. **同一地理位置在不同 Revision 会重复创建 AgentCandidate 记录**（预期，因为按版本保存），但没有稳定业务 key 把它们串起来。
2. **没有可靠的跨版本候选唯一标识**；`id` 是版本内记录 id，`name`/坐标都不是可靠身份。
3. 候选空间对象是**正方形网格**：`centerLng/centerLat/cellM`；没有单独 Polygon 边界字段。可稳定推导 bbox，但无法表达复杂 AOI。
4. 能区分部分变化来源：`AgentRequirementRevision.changedFields` 可以支持需求变化；`dataFingerprint` 字段存在但通常为空，当前无法可靠区分数据更新。
5. 旧候选不会被覆盖（按 task 保存），但**没有生命周期/淘汰关系**；不匹配的旧候选目前只是“消失”。
6. 候选 `evidenceId` 可指向当前任务证据，但没有跨版本证据对比；不能假设同一 candidateKey 的证据自动继承。
7. 历史候选（Phase 1/2 产生）没有 candidateKey，必须保守处理；不能按坐标猜测批量回填。

## 3. 匹配可行性

- 每个候选有 center + cellM，可计算**距离**和**正方形重叠率**；
- 候选没有“类型/业务属性”字段，可用 cellM、districtName、requirement categories 辅助；
- 同一 Investigation 的 revision 关系可靠（investigationId/revision/parentTaskId）；
- 名称不可作为匹配主依据（同名不同位置/同位置不同名都可能）。
- 结论：**可以**用确定性空间匹配 + 置信度，D 类原因不足时标 unknown。

## 4. 历史兼容策略

- 新增表/字段全部 nullable 或带默认值；旧候选 `candidateKey=null`、`lifecycle=null`；
- 不批量回填旧候选身份；
- 只有新任务（有 investigationId）在成功后建立身份；
- 旧报告/旧候选/旧任务不修改；
- 跨 Investigation 只按 investigationId 匹配，绝不按坐标跨调查关联。

## 5. 本阶段开发边界

实现：
- CandidateIdentity / CandidateMatch / CandidateChange 表；
- 服务端确定性匹配、生命周期、变化计算；
- 比较 API、候选轨迹 API、AI 解释 API；
- AI 工作台版本对比/地图生命周期色/报告对比章节；
- 测试与迁移，不重写 V2.4/V2.6/地图。

不做：
- 人工“确认匹配”工作流（Phase 3 只展示 pending，保留后续确认字段/接口边界）；
- 复杂 AOI/多边形匹配、拆分/合并 UI；
- 证据继承/失效（Phase 4）；
- 多用户/权限。

## 6. 审计结论

Phase 3 **需要新增数据层**，但不能把“候选记录”当“候选身份”。采用：
- `CandidateIdentity`（调查内稳定身份，candidateKey 唯一）；
- `CandidateMatch`（版本间匹配依据/置信度/状态）；
- `CandidateChange`（结构化变化与原因分类）。
旧数据不猜测；新数据在任务成功、候选落库后事务计算。
