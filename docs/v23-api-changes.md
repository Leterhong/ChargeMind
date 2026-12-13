# V2.3 API 接口说明（全国城市体系）

> 版本：V2.3（2026-12）　基线：V2.2
> 通用约定：所有接口都需要管理员会话（Cookie `cm_session`）；响应统一为
> `{ ok: true, data }` 或 `{ ok: false, error: { code, message, detail } }`；
> 错误码：`INVALID_INPUT` 422 / `NOT_FOUND` 404 / `NOT_CONFIGURED` 409 /
> `UPSTREAM_ERROR` 502 / `UNAUTHORIZED` 401。

---

## 1. 新增接口

### 1.1 `GET /api/regions` —— 行政区划查询（城市选择器唯一数据源）

| 参数 | 说明 |
|---|---|
| `level=province` | 省级列表（34 条） |
| `parent=<adcode>&cities=1` | 该省下**可选城市**（直辖市返回自身，自动剔除「北京城区/重庆郊县」等拆分单元） |
| `parent=<adcode>&level=district` | 区县列表；直筒子市（东莞/中山/嘉峪关/儋州）返回空数组 |
| `q=<关键词>` | 名称 / 拼音 / 首字母 / adcode 前缀搜索，`limit` 1–50（默认 20） |
| `adcode=<6位>` | 单条行政区划 + 完整祖先链（面包屑） |

响应示例（搜索结果）：

```json
{ "ok": true, "data": { "items": [
  { "adcode": "330100", "name": "杭州市", "shortName": "杭州", "level": "city",
    "parentAdcode": "330000", "centerLng": 120.15, "centerLat": 30.28,
    "dataConfidence": "full", "provinceName": "浙江省", "isMunicipality": false }
] } }
```

### 1.2 `GET /api/regions/boundary` —— 真实行政边界（GCJ02）

| 参数 | 说明 |
|---|---|
| `adcode` | 必填，6 位 |
| `refresh=1` | 跳过缓存强制回源（用于判断上游是否真的没有边界） |

```json
{ "ok": true, "data": {
  "adcode": "440300", "level": "city",
  "polyline": "113.8,22.4;113.9,22.5|...", "pointCount": 3796, "byteSize": 79004,
  "fromCache": true, "fetchedAt": "2026-12-13T...", "available": true,
  "error": null, "reason": null
} }
```

口径：`available=false + error=null` 表示上游确认无该层级边界（如部分港澳辖区）；
`available=false + error!=null` 表示**请求失败**（网络/配额），两者不得混为一谈。

### 1.3 `POST /api/city/switch` / `GET /api/city/switch` —— 切换与查询当前城市

请求：`{ "cityKey": "440300" }`（兼容旧业务键 `shenzhen|chengdu|hangzhou`）。
校验：必须能在行政区划表中解析为「地级市或直辖市」，否则 422；港澳台（前缀 71/81/82）
返回 422「数据受限，仅可浏览行政区划，不能作为分析城市」。
副作用：写 Cookie `cm_city=<6位市级 adcode>`；调用方随后 `router.refresh()`。

响应：

```json
{ "ok": true, "data": {
  "cityKey": "440300", "cityName": "深圳市", "provinceName": "广东省",
  "hasData": true, "poiCount": 7, "candidateCount": 2,
  "missing": ["尚无该城市充电站 POI：覆盖/盲区/竞争分析不可计算"]
} }
```

### 1.4 `GET /api/city/datasets` —— 城市数据集

- 无参数：全国概览 `{ items: CityDatasetRow[], totals: { totalCities, totalPoi, byStatus } }`；
  城市集合 = **369**（385 个地级市 − 台湾 20 市 + 4 个直辖市；排除 5 个直辖市拆分单元与港澳台），
  未建立数据集时 `status=not_started / recordCount=0`，不会用其他城市数据填充。
  港澳台（adcode 前缀 71/81/82）只可浏览区划/边界，不进入可分析城市清单。
- `?cityAdcode=440300`：单城市数据集（无快照时即时按库内真实数据统计并返回）。

`POST /api/city/datasets`：`{ "cityAdcode": "440300" }` 重算并落库。

```json
{ "ok": true, "data": { "dataset": {
  "cityAdcode": "440300", "businessType": "charging", "status": "partial",
  "recordCount": 4495, "candidatesCount": 14, "completeness": 0.4,
  "categoryCounts": { "charging_station": 3430, "...": 0 },
  "sourceSummary": { "amap_webservice": 3400, "amap_cache": 1095 },
  "missingCategories": ["education"], "unknownCategories": ["industrial_park", "metro_station"],
  "lastCollectedAt": "2026-12-12T14:00:00.000Z"
} } }
```

### 1.5 采集任务

| 方法/路径 | 说明 |
|---|---|
| `GET /api/collect/tasks?cityAdcode=440300` | 任务列表（最近 50 条），先惰性执行 `recoverInterrupted()` |
| `POST /api/collect/tasks` | 创建任务：`{ cityAdcode, districtAdcode?, categories[] }`（1–20 个注册表类别） |
| `GET /api/collect/tasks/{id}` | 任务详情（进度/计数/失败明细/心跳） |
| `POST /api/collect/tasks/{id}` | 重试：`interrupted` 从游标续跑；`failed/partial/cancelled` 从 0 幂等重跑 |
| `DELETE /api/collect/tasks/{id}` | 取消（排队/运行中）；runner 在下一单元前停止并把状态保持为 `cancelled` |

创建时校验：城市必须存在；`districtAdcode` **必须属于该城市**（禁止跨城采集污染）；
港澳台（`dataConfidence != full`）拒绝创建 —— 上述违规统一返回 **422 INVALID_INPUT**（不是 500）。

任务字段：

```json
{ "id": "...", "cityAdcode": "440300", "districtAdcode": "440305",
  "categories": ["charging_station"], "status": "partial",
  "totalUnits": 432, "doneUnits": 411, "failedUnits": 21, "cursor": 432,
  "poiUpserted": 3430, "cacheHits": 99, "requestCount": 431,
  "errorSummary": [{ "unit": 9, "category": "charging_station", "reason": "高德 Web 服务调用失败（10045）" }],
  "attempts": 1, "heartbeatAt": "...", "startedAt": "...", "finishedAt": "..." }
```

状态机：`queued → running → succeeded | partial | failed | interrupted | cancelled`。

### 1.6 新增页面路由

| 路由 | 说明 |
|---|---|
| `/cities` | 全国城市数据中心：全国概览（覆盖城市/已建数据集/采集中/失败/POI 总量）+ 城市列表（省份筛选、名称与 adcode 搜索、状态筛选、排序）+ 行政区划地图 |
| `/cities/[adcode]` | 城市详情：面包屑、真实边界地图、数据集状态与完整度、POI 分类统计、来源分布、遗留类别、**采集管理（创建/进度/失败原因/重试/取消）**、数据受限提示 |

---

## 2. 变更接口（行为变化）

| 接口 | V2.2 | V2.3 |
|---|---|---|
| `POST /api/city/switch` | 只认 3 个硬编码 key，非法值静默回落深圳 | 认全国 adcode；无法解析 → 422，不静默换城 |
| `POST /api/agent/chat` | 从提示词里匹配 3 个城市名，未命中回落深圳 | 以 Cookie 当前城市为准；提示词点名**其他**城市 → 明确拒绝并提示先切换 |
| `POST /api/reports` / 报告工具 | `Report.cityKey` 可空 | 报告必须绑定城市；工具缺 `cityKey` 且无 `candidateId` 时**报错**，不再默认深圳 |
| `GET /api/pois`、`/api/candidates`、覆盖/盲区/竞争/情景/评分 | 按 3 个 key 过滤 | 按 6 位市级 adcode 过滤，全国通用 |

---

## 3. 数据库变更（迁移 0004–0006）

| 迁移 | 内容 |
|---|---|
| `0004_v23_national_regions` | 新增 `AdministrativeRegion` / `RegionBoundary` / `CityDataset` / `CollectionTask` / `AnalysisRun`；业务表补列 `Poi.datasetVersion, collectedFromTask`、`Candidate.districtAdcode`、`Simulation.cityKey`、`AgentToolCall.cityKey`、`ApiCallLog.cityKey, taskId`；`cityKey` 旧值精确迁移为 adcode |
| `0005_v23_backfill_city` | `Simulation.cityKey` 由候选继承；无法判断的保持 NULL |
| `0006_v23_collection_cursor` | `CollectionTask.cursor`（断点续跑游标） |

---

## 4. 数据源与配额

- 行政区划：高德 `/v3/config/district`（一次 `keywords=中国&subdistrict=3` 建库）。
- 边界：同一接口 `extensions=all`，**只返回请求层级自身**的 polyline，故按需拉取并缓存。
- POI：`/v3/place/around`（2500m 网格 × 类别分片，最多 4 页 × 25 条/片），24h 缓存。
- 实测配额边界：连续采集会触发 `infocode=10045 USER_ABROAD_DAILY_QUERY_OVER_LIMIT`，
  该失败会如实写入 `errorSummary`，不做静默重试或伪造数据。
