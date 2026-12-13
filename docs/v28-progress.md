# V2.8 进度 / 中断恢复

## 当前状态

- 阶段：Phase 4A 主体完成；4B/4C 基础结构完成，真实采集被高德日配额 10045 阻塞。
- 当前分支：main
- 最近提交：see `git log -1`
- Migration：0013_v28_collection_worker 已本地应用；待线上应用。
- Worker：新增独立 `worker` service；本地真实采集测试已触发 10045，任务被置 waiting_quota。
- 安全：未删除历史数据；未启动全国采集；未绕过配额。

## 已完成

- 审计/架构/roadmap
- Schema：Worker/Checkpoint/Attempt/Log/Quota/Snapshot/PoiChange/Schedule + CollectionTask lease 字段 + Poi 原始/失效字段
- Worker 独立进程 + SKIP LOCKED + 租约/心跳/过期回收 + 暂停/恢复 API
- Checkpoint/Attempt 写入；配额 60/min、5000/day（保护阈值）；10045/429 暂停
- POI 幂等 upsert、rawPayload/fingerprint/lastSeenAt/status/PoiChange
- Snapshot + quality（基础）
- 调度表/Worker 到期创建任务
- 全国城市清单已有 369 级别 + 质量字段/过滤
- 采集面板 Worker/配额/暂停恢复基础 UI

## 未完成/阻塞

- 4B/4C 真实多城市采集：高德 Key 10045 `USER_ABROAD_DAILY_QUERY_OVER_LIMIT`，不能伪造数据。
- 全国地图按采集状态着色。
- 区县覆盖率/坐标异常/重复率完整质量指标。
- 自动补采规则 UI / 调度管理 UI。
- 4A 真实采集入库测试（同样被配额阻塞）；Worker 状态机/租赁/暂停恢复可用本地无 API 测试。

## 下一步

1. 配额恢复后，先用一个小城市/区县、1-2 类别做真实采集；
2. 验证 Worker 重启恢复、暂停恢复、重复 upsert；
3. 完成 4B 质量指标/UI；
4. 完成 4C 自动补采/调度 UI；
5. 生成 4A/4B/4C 验收文档并部署。

## 安全中断

可安全中断：所有任务状态在 DB，Worker 租约 5m，重启后自动回收；不要清空 POI/历史报告。
