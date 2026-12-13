# V2.8 4A 设计/测试/验收

## 设计
- 独立 `worker` 容器执行 `scripts/collection-worker.ts`，不依赖 Next.js 请求或浏览器。
- PostgreSQL 队列：`CollectionTask` + `SKIP LOCKED` 原子领取、`workerId/leaseUntil` 5 分钟租约、20s 心跳、过期回收。
- `CollectionCheckpoint`（taskId/unitIndex/page/status/error）、`CollectionAttempt`、`CollectionLog`。
- `DataSourceQuota` 分钟/日窗口 + disabledUntil；默认 60/min、5000/day 为保护阈值，非官方账号额度；10045/429 进入 waiting_quota。
- 暂停/恢复/取消 API；Worker 优雅退出；服务器重启由租约回收。
- POI 按 poiId upsert；rawPayload/fingerprint/lastSeenAt/status；PoiChange 记录新增/更新/重新激活。

## 实测（2026-12-13 线上）
- `CollectionWorker` 心跳 running，Queue API 200。
- 通过 API 创建深圳南山 `charging_station` 任务：432 单元；Worker 领取 running；首个 API 返回高德 `10045 USER_ABROAD_DAILY_QUERY_OVER_LIMIT` → 任务 `waiting_quota`、failedUnits=1、lastError 正确，未伪造入库。
- 暂停 200、恢复 200，状态 queued。
- 未完成：Worker 强杀/重启恢复、重复 upsert、真实入库（均被配额阻塞）。
- 结论：4A **有条件通过**（状态机/独立 Worker/配额保护真实生效；真实采集未完成）。
