# ChargeMind V2.8 架构

## 1. 总体

```
Next.js Web (8080)
  ├─ /api/collect/tasks       创建/列表/暂停/恢复/取消
  ├─ /api/collect/status      Worker/配额/队列
  └─ /cities, /cities/[adcode] 全国数据中心/采集任务

PostgreSQL (持久化)
  ├─ CollectionTask           任务 + lease + cursor + counters
  ├─ CollectionCheckpoint     单元检查点（unit/page/status）
  ├─ CollectionAttempt        每次执行尝试
  ├─ CollectionLog            执行日志
  ├─ CollectionWorker         Worker 心跳
  ├─ DataSourceQuota          分钟/日配额/禁用窗口
  ├─ CityDataSnapshot         城市数据版本快照 + 质量
  ├─ PoiChange                新增/更新/疑似失效审计
  └─ CollectionSchedule       自动维护计划

独立 Worker (container)
  └─ scripts/collection-worker.ts → runWorkerLoop
       └─ SKIP LOCKED 领取 → processTask → checkpoint/quota/snapshot
```

## 2. 任务状态

`queued → running → succeeded | partial | failed | waiting_quota | paused | cancelled`。
租约 `leaseUntil` 5 分钟，Worker 20s 心跳延期；租约过期自动回 queued，从 cursor/checkpoint 继续。
`paused` 只停止领取/循环，不丢 cursor；`cancelled` 不覆盖历史候选/报告。

## 3. 断点续采

- cursor：稳定序 `网格 × 类别` 的下一单元；
- CollectionCheckpoint：`(taskId,unitIndex,page)`，记录 running/succeeded/failed、错误；
- Worker 重启：租约过期 → queued，processTask 从 cursor 继续；
- 请求级分页仍由 `aroundByCategory` 内部分页；4B 进一步扩展分页/区域拆分。
- 已完成单元不重复执行；POI upsert 按 poiId 幂等。

## 4. 配额

- `DataSourceQuota`：分钟/日窗口、并发限制、disabledUntil；
- 默认 60/min、5000/day（**本地保护阈值，不是高德官方账号额度**），可用 `AMAP_COLLECTION_MINUTE_LIMIT/DAY_LIMIT` 覆盖；
- 429/10045 等 → markQuotaError + task `waiting_quota`，不连续重试；
- 恢复后 Worker 重新领取。
- 禁止多 IP/多账号绕过。

## 5. 幂等/变更

- 主键：高德 poiId；
- 辅助指纹：name+category+lng+lat+source；
- `Poi` 保存 rawPayload/fingerprint/lastSeenAt/status；
- 新增/更新/疑似失效写 PoiChange；**不物理删除**历史 POI；
- 快照：CityDataSnapshot 保存版本、数量、分类、质量、指纹。

## 6. 数据质量

`CityDataSnapshot.quality` 来自 `assessDataQuality`（需求 POI 代表性/500m 占用/头部集中度等）；同时保留 CityDataset 的类别完整度。
明确：类别完整度 ≠ 空间覆盖率；POI 数量 ≠ 真实市场需求。

## 7. 调度

CollectionSchedule：城市/区县/categories/cadence/enabled/nextRunAt；Worker 每次循环创建到期任务（仍走 queued，不直接请求 API），更新 nextRunAt。调度状态持久化，服务器重启后可恢复。

## 8. 部署

docker-compose 新增 `worker` 服务，复用同一镜像，`command: npx tsx scripts/collection-worker.ts`，与 web 共享 DB/Key 环境变量；worker 不依赖浏览器。

## 9. 真实限制

- 当前高德 Key 出现 10045 daily quota over limit；4B/4C 的大规模真实验证被外部配额阻塞；
- 不伪造采集成功；所有任务应停在 waiting_quota；
- 全国批量任务必须管理员显式创建，部署不自动发起。
