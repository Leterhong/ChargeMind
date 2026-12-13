# ChargeMind V2.8 审计

> 审计日期：2026-12-13　范围：现有城市数据集、POI 采集、高德 API 封装、任务/Worker、全国城市页、数据质量。

## 1. 现有实现

- `Poi` 以高德 poiId 为主键；POI 有 cityKey/category/source/datasetVersion/collectedFromTask；没有原始 payload、lastSeenAt、失效状态、变更审计。
- `CityDataset` 记录每城市×业务类型状态、数量、类别完整度；`completeness` 是类别覆盖口径，不是空间覆盖率。
- `CollectionTask` 有城市/区县/类别/cursor/total/done/failed/errorSummary/heartbeat；已有 queued/running/succeeded/partial/failed/interrupted/cancelled。
- 采集实现 `src/services/collection.ts`：
  - 2500m 网格 × 类别；`aroundByCategory` 每单元分页（MAX_PAGES=4，每页25，最多100条/单元）。
  - 任务创建后 `void processTask` 在 **Next.js 进程内**异步执行；不是独立 Worker。
  - 进程内 runner 有 cursor/heartbeat，但无租约、无独立进程、无多 Worker 安全领取。
  - 重试 failed/partial/cancelled 从0重跑；interrupted 从 cursor。
  - upsert 以 poiId 幂等；没有变更审计。
- `recoverInterrupted()` 仅把心跳超时的 running 标记 interrupted，未自动重新领取/恢复。
- 配额：固定 `RATE_LIMIT_MS=260`（约3.8QPS），无持久化配额、429专属暂停、日限额。
- 全国城市页：`listAllCityDatasets` 已使用行政区城市清单（369 左右）左连接 CityDataset，因此“全国城市”列表并非只有5行；但数据质量/采集状态/Worker/配额展示不足。
- 城市详情页有 CollectionPanel，依赖任务列表轮询；没有 Pause/Resume、Worker 状态、配额、检查点。
- 高德封装：Web 服务 Key 仅服务端 env；有缓存/调用日志；`around` 上限4页，密集网格可能漏采。
- 地图/空间引擎：GCJ02；坐标为库内原始值。

## 2. 关键问题

1. **采集依赖 Next.js 进程**：服务器重启/Web 容器重启会中断 runner；任务留在 running，需人工/定时 recover。
2. **无租约/原子领取**：多 Worker（当前没有独立 Worker）无法安全扩展；同一任务可能重复执行。
3. **无检查点表**：只有 cursor；分页/单页失败无法精确续采；无法查看子任务。
4. **无持久配额**：没有分钟/日窗口/等待配额状态；429 会持续重试。
5. **分页上限 4页/100条/单元**：高密度区域漏采；需更大分页或区域拆分。
6. **缺少原始 payload/变更审计/失效标记**：无法区分新增/更新/疑似删除。
7. **数据质量档案未快照化**：不能追溯采集批次前后的质量；无法给 CandidateChange 提供数据版本。
8. **UI 无 Worker/配额/检查点**：无法判断任务是“后台在跑”还是“已死”。
9. **历史数据兼容**：已有 CollectionTask 没有 worker/lease/dataVersion 字段；需 nullable/default 迁移。

## 3. 真实数据现状（审计时）

- 行政区城市约 369；CityDataset 只有少数城市有真实记录（Shenzhen 7011 POI 等）；绝大多数 not_started。
- 当前高德 Web 服务 Key 已出现 **10045 USER_ABROAD_DAILY_QUERY_OVER_LIMIT**，真实大批量采集被上游配额硬阻塞。
- 不能在配额耗尽时伪造完成/数量；必须把任务标记 waiting_quota 并停止请求。

## 4. 改造原则

- 保留 `CollectionTask` 和既有 API/页面，增量扩展；
- 独立 Worker 进程 + PostgreSQL 队列 + SKIP LOCKED 租约；
- 检查点/尝试/日志/配额/快照/变更/调度表；
- 历史任务不删、不覆盖；旧候选/报告不受影响；
- 真实采集失败如实记录；本次 4B/4C 真实验证受配额限制。
