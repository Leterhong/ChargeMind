# ChargeMind V2.7 Phase 3 设计：候选生命周期与跨版本智能对比

## 1. 目标与原则

- 同一 Investigation 内，同一候选区域跨 Revision 保持稳定 `candidateKey`；
- 不同 Investigation 不因坐标相同而关联；
- 匹配由确定性算法完成并保存依据；模型只解释，不改身份/状态/评分；
- 旧候选、旧报告、旧证据不覆盖；
- 无法可靠匹配进入 `pending_review`，不强行合并；
- 历史候选不回填，保守兼容。

## 2. 数据模型

### CandidateIdentity

```
id, investigationId, candidateKey (unique), currentLifecycle,
firstTaskId, firstRevision, lastTaskId, lastRevision,
createdAt, updatedAt
@@index([investigationId, currentLifecycle])
```

`candidateKey = CK-{investigationId前8位}-{hash(center+cellM)}`（首次创建时生成；
匹配沿用旧 key）。key 只在调查内语义，但全局唯一约束。

### AgentCandidate 扩展

```
candidateKey String?        // 历史为 null
identityId String?          // 历史为 null
lifecycle String?           // new/active/changed/eliminated/reactivated/pending_review
matchConfidence Float?
matchStatus String?         // new/matched/pending
@@index([candidateKey])
```

### CandidateMatch

```
id, investigationId, fromTaskId, toTaskId,
fromCandidateId, toCandidateId, candidateKey,
confidence, method, status (auto|pending),
distanceM, overlapRatio, details Json, createdAt
@@unique([toCandidateId])       // 每个新候选最多一个匹配
@@unique([fromCandidateId,toTaskId])
@@index([investigationId,toTaskId])
```

高置信度写 auto；中置信度写 pending，但给新候选**新 key**，避免强行合并。
旧候选可保留多个历史 match 记录（不同 toTaskId），但不允许同 toTaskId 多新候选。

### CandidateChange

```
id, investigationId, candidateKey, fromTaskId?, toTaskId,
changeType (new|active|changed|eliminated|reactivated|pending_review),
before Json?, after Json?, fields Json, summary,
cause (requirement|data|algorithm|model|quality|mixed|unknown),
causeConfidence (high|medium|low), decisionImpact,
evidenceIds Json?, createdAt
@@index([investigationId,toTaskId])
```

## 3. 匹配算法（确定性、可复现）

输入：同一 investigation、当前 task 候选、上一 revision task 候选（均有 key）。

候选空间对象：正方形 `[centerLng±dLng, centerLat±dLat]`，`cellM`。

1. 距离：haversine(center1, center2)。
2. 搜索阈值：`max(300m, 0.75 × max(cellM1, cellM2))`。
3. 重叠率：正方形交集面积 / min(面积1, 面积2)。
4. 距离分：`1 - min(distance / threshold, 1)`。
5. 面积相似：`1 - min(|cellM1-cellM2| / max(...), 1)`。
6. 置信度：`0.55×距离分 + 0.30×重叠率 + 0.15×面积相似`；同 district 加 0.03（仅 tie-break，不因名称匹配）。
7. 高 ≥0.78：自动沿用旧 key；
   中 0.55–0.78：新 key + pending match，旧 identity 置 pending_review；
   低：新 key / 旧候选淘汰。
8. 一对一贪心：按置信度降序，每个旧候选最多被一个新候选自动使用；防止一个旧候选错误匹配多个新候选。
9. 匹配依据存 CandidateMatch（距离/重叠/分数/方法）。
10. 旧 candidateKey 在新版本未匹配 → identity `eliminated` 并记录 change；
    后续版本再次匹配到该 key → `reactivated`。

名称不参与身份判定，只在详情/解释中展示。

## 4. 生命周期计算

- V1：全部 `new`；
- 高置信匹配：
  - 旧 identity 曾 eliminated → `reactivated`
  - 旧 currentLifecycle 为 pending_review → `pending_review`
  - 评分/等级/metrics/risks 有实质变化 → `changed`
  - 否则 `active`
- 中置信：新 key `pending_review`，match status pending；
- 新位置：`new`；
- 旧未匹配：`eliminated`；
- 模型不得直接修改状态。

## 5. 变化分析

对同一 key 比较：
- score/grade/confidence
- metrics（需求/供给/竞争/最近设施/覆盖）
- coverage/competition
- risks/strengths 数量与摘要
- aiJudgement
- decision recommended key/decision rationale
- data quality/trust
- evidence count/algorithmVersion

每条 change 保存 before/after/fields/summary/decisionImpact。

### 原因分类

输入：requirement changedFields、前后 dataFingerprint、data quality、evidence algorithmVersion、任务 mode/model。

- 需求字段变化且数据指纹一致 → `requirement`
- 需求未变且数据指纹不同 → `data`
- 数据质量/证据质量变化 → `quality`
- 算法版本变化 → `algorithm`
- 仅模型研判/结论变化 → `model`
- 多因素 → `mixed`
- 信息不足 → `unknown`（默认，不编造）

`dataFingerprint` 在任务成功收尾时由服务端计算（城市数据集版本/POI 数/质量摘要），不依赖模型。

## 6. 服务/API

### 服务 `src/services/candidate-lifecycle.ts`

- `finalizeCandidateLifecycle(taskId)`：事务内匹配/建 identity/写 match/change/更新 task fingerprint。
- `getCandidateComparison(investigationId, city, fromTaskId?, toTaskId?)`
- `getCandidateHistory(investigationId, key, city)`
- `explainCandidateChanges(...)`：仅基于结构化变化调用模型，失败回退确定性摘要。

### API

- `GET /api/agent/investigations/[id]/compare?fromTaskId&toTaskId`
- `GET /api/agent/investigations/[id]/candidates/[key]`
- `POST /api/agent/candidates/explain`（body investigationId/fromTaskId/toTaskId/modelConfigId?）
- `GET /api/agent/tasks/[id]` 增加候选 key/lifecycle。
- 地图 context 增加 lifecycle/key。

权限：管理员 + 当前城市 + investigation 归属；跨调查/跨城 403。

## 7. 事务/并发

- 候选落库在任务执行中完成；`finalizeCandidateLifecycle` 在任务成功收尾前执行，使用 `$transaction`。
- 任务行锁 `SELECT ... FOR UPDATE` 防止同一任务重复 finalize；
- identity `(investigationId,candidateKey)` 唯一；match 唯一约束防重复；
- 并发版本：任务按 revision 串行创建（Phase 1 行锁）；匹配基于 `revision < current` 的上一版本，不依赖任务完成顺序。
- 取消/重试：删除当前任务已有 lifecycle/match/change 后重算；历史版本不动。

## 8. 前端

- 版本对比卡：选择 from/to，显示 summary + 变化列表；
- 候选详情显示 key/生命周期/首见/当前/历史评分/证据/变化原因；
- 地图候选按 lifecycle 着色：new 绿、active 蓝、changed 橙、eliminated 红、pending 灰；比较模式下叠加上一版淘汰候选；
- 报告新增对比章节；无上一版不显示；
- AI 解释按钮仅在用户点击时调用模型；失败显示确定性摘要。

## 9. 报告

在 `createAgentReport` 中读取当前 task 的 CandidateChange：
- 总体变化（新增/持续/变化/淘汰/待确认）；
- 新增/淘汰/风险/数据质量/决策变化；
- 无上一版或历史候选无 key → 明示“无可比数据”，不生成虚假对比。

## 10. 测试

- 匹配算法单测（相同、偏移、重叠、名称相同但远、低置信、拆分/多对一）；
- DB 生命周期测试（V1→V2→V3、淘汰→再激活、并发、不同 investigation）；
- API/浏览器；AI 解释真实/未配置；历史数据不覆盖；地图版本切换；
- 回归 V2.6/V2.7 Phase1/2/地图。
