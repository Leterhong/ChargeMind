# V2.4 空间智能分析引擎：算法与接口说明

> 版本：`spatial_v1`　代码：`src/lib/spatial-engine/`（纯算法）+ `src/services/spatial-engine-service.ts`（数据/缓存/任务）
> 原则：所有结果都来自**库内真实 POI + 城市数据集 + 行政区划**；不调用高德、不消耗配额、不生成虚构数据。

---

## 1. 分层

| 层 | 文件 | 职责 |
|---|---|---|
| 基础 | `geo.ts` | 坐标系与转换、校验、haversine、点面关系、bbox、空间索引 `PointIndex` |
| 网格 | `grid.ts` | 按城市边界 bbox（或中心估算）生成方形格网；超上限自动放大 |
| 覆盖 | `coverage.ts` | 多半径覆盖并集、重叠、未覆盖、面积估算 |
| 密度 | `density.ts` | 格网分类计数、加权需求代理、热点排序 |
| 竞争 | `competition.ts` | 半径计数/密度/最近设施/覆盖重叠采样 |
| 盲区 | `blindspots.ts` | 盲区识别 + 潜力分级（可配置） |
| 机会 | `opportunity.ts` | 加权机会评分、置信度、公式与风险 |
| 配置 | `config.ts` | 算法版本、默认半径/网格/权重/阈值 |
| 服务 | `services/spatial-engine-service.ts` | 装载城市数据、数据指纹、缓存、任务、落库、导出 |

引擎不访问数据库；服务层不实现算法 —— 便于单元测试与复用。

---

## 2. 坐标系与距离

- 库内与高德数据：**GCJ02**；WGS84 / BD09 只作为显式输入，转换后才参与计算。
- `wgs84ToGcj02` / `gcj02ToWgs84`（3 次迭代反解）/ `gcj02ToBd09` / `bd09ToGcj02`。
- 距离：`haversineM`（R=6371008.8m），**禁止**用经纬度差值代替米。
- 非法坐标（NaN/越界）显式拒绝；落在分析 bbox 外的 POI 不入格网（计数并写入 limitations）。
- 点面关系：`pointInRing`（射线法）/ `pointInBoundary`（多段=多个外环，适配岛屿）。

---

## 3. 格网与性能

- 默认 500m；可选 250/500/1000。城市 bbox 来自 `RegionBoundary`（缓存命中时），否则按中心 ± 12km 估算并标记 `scopeSource=estimated`。
- 单次分析格网上限 **12000**；超过则按 1.25 倍放大 cellM，并在结果的 `grid.cellM` 中返回**实际**尺寸（不会静默按 500m 计算）。
- 最近站搜索上限收敛为 `min(max(2×半径, 2000), 10000)`：只需判断"是否在服务半径内"，避免`半径×6` 导致全城桶扫描（实测 5km 半径会让 Node 事件循环阻塞 11s）。
- `radiusM` 上限 **3000**（API/服务双重校验），与 500/1k/2k/3k 的业务口径一致。
- `PointIndex`：把设施按 ≈500m 桶分组的均匀网格索引，查询只看邻近桶，避免 O(格网×设施) 全量扫描（深圳市 4500+ 站、7000+ 格仍可秒级完成）。

---

## 4. 多半径覆盖

对每个格网中心：

- `covered` = 最近设施距离 ≤ 半径（**并集**：任意一个站覆盖即算覆盖）；
- `overlap` = 半径内设施数 ≥ 2（重叠，面积由格网采样估算）；
- `uncovered` = 半径内无设施。

输出每个半径的 `coverageRatio / overlapRatio / coveredAreaM2 / overlapAreaM2`，
另有 `facilityCoverage`（该设施是最近站的格网数，**不是**它的覆盖圈全部格网）。

**面积口径**：`格网数 × cellM²` 的采样估算，不是圆面积相加，也不是精确并集面积；cell 越小越接近。

---

## 5. POI 密度（需求代理）

`demandProxy = Σ count(category) × weight(category)`，权重：

| 类别 | 权重 | 类别 | 权重 |
|---|---|---|---|
| 住宅小区 residential | 1.00 | 商业综合体 mall | 0.90 |
| 办公楼宇 office | 1.00 | 交通枢纽 transit_hub | 0.95 |
| 消费场景 consumption | 0.60 | 教育机构 education | 0.60 |
| 运动场馆 sports | 0.50 | 停车场 parking | 0.45 |
| 加油站 gas_station | 0.35 | 充电站 charging_station | 不计入需求 |

`demandIndex = demandProxy / 本次最大 demandProxy × 100`（**本次分析内相对值**，跨城市/跨参数不可比）。
热点 = 非空格网按 demandProxy 降序前 20。

---

## 6. 竞争分析

- 各半径内设施数、`densityPerKm2 = 数量 / (πr²/1e6)`；
- 最近 5 个设施及距离；
- 覆盖重叠采样：以目标点为中心、maxR 为半径的方框内按 250m 采样，统计"被 ≥2 站覆盖"占"被覆盖"的比例。

**限制（固定输出）**：无枪数、功率、可用率、价格、运营状态；只反映空间分布，不代表真实服务能力或市场份额。

---

## 7. 盲区分级

服务半径 R（默认 1000m）。盲区 = 最近设施距离 > R 或搜索上限内无站。

| 等级 | 规则（可配置） |
|---|---|
| `insufficient` 数据不足 | 城市数据完整度 < 30% **或** 该格网 demandProxy = 0（"没采到 POI"不等于"没需求"） |
| `high` 高潜力 | 可评估盲区中 demandProxy 分位 ≥ 66% |
| `medium` 中潜力 | 分位 ≥ 33% |
| `low` 低潜力 | 分位 < 33% |

返回 `summary`（各等级数量 + 盲区总数/格网总数）、前 100 个盲区（含原因）、分级配置与口径；
**低完整度城市不会产出高/中/低分级**，全部标"数据不足"。

---

## 8. 机会评分

```
score = 100 × ( w_d·demandScore + w_s·supplyGapScore + w_c·competitionScore + w_p·completenessScore )
```

| 指标 | 计算 | 默认权重 |
|---|---|---|
| demandScore | `demandProxy / maxProxy × 100` | 0.35 |
| supplyGapScore | `min(100, nearest/R × 100)`（越近越小；无站 → 100） | 0.30 |
| competitionScore | `(1 - min(1, 半径内站数 / 8)) × 100` | 0.20 |
| completenessScore | 城市数据完整度 × 100 | 0.15 |

- 权重归一化（和=1）；支持 API 传入 `wDemand/wSupply/wCompetition/wCompleteness` 或 `params.weights`。
- 等级：A ≥ 70、B ≥ 50、C < 50（可配置）。
- 置信度：完整度 ≥ 80% high；≥ 50% medium；否则 low。
- **不可评估**：完整度 < 30%、无设施数据、格网 demandProxy = 0 → 进 `notEvaluable`，**不参与排名、不按 0 分补**。
- 每条区域输出 4 条 `reasons` 与 3+ 条 `risks`；结果携带 `formula` 与 `weights`。
- 明确声明：机会评分是选址辅助，不代表投资收益/回本周期/真实需求。

---

## 9. 缓存与任务

- 数据指纹：`algorithmVersion + city + datasetVersion + 实时 POI 数 + lastCollectedAt + 设施数/需求数 + bbox`。
- 缓存键：`sha256(version + gridLimit + city + kind + 归一化参数 + 指纹)`；存 `SpatialAnalysisResult.cacheKey`（唯一）。
- 数据更新（新增/删除 POI、重新采集）→ 指纹变化 → 缓存键变化 → 自然失效，不需要手工清缓存。
- `force=1`：跳过缓存读取，`upsert` 同一条结果并返回 `cached=false`。
- 后台任务：`SpatialAnalysisTask`（queued/running/succeeded/failed/cancelled），同一缓存键的排队/运行任务会复用；支持重试（失败任务从 queued 重新执行）。
- **取消语义（如实）**：取消在计算**前后**检查；单次分析是同步 CPU 任务（典型 <2s），无法中途打断。终态任务取消返回 422。若后续引入 worker/分片，可支持真正的运行中取消。
- 并发/重复：`cacheKey` 唯一 + `findFirst` 去重（并发重复提交实测返回同一 task id）。

---

## 10. API

| 方法/路径 | 说明 |
|---|---|
| `GET /api/spatial/analysis?kind=&radiusM=&gridM=&radii=&lng=&lat=&categories=&force=` | 同步分析（带缓存），只能分析当前城市 |
| `POST /api/spatial/tasks` | 创建异步任务 `{kind, params:{radiusM,gridM,radii,categories,target,weights}}` |
| `GET /api/spatial/tasks?kind=&status=` | 当前城市任务列表 |
| `GET/POST/DELETE /api/spatial/tasks/{id}` | 详情 / 重试 / 取消 |
| `GET /api/spatial/results/{id}` | 结果详情（payload 平铺 + id） |
| `GET /api/spatial/export?resultId=&format=csv\|geojson` | 导出（CSV 带 BOM 与口径注释；GeoJSON 含 properties.limitations） |
| `GET /api/spatial/opportunities` | 当前城市最近一次机会结果（含落库区域与公式/权重/限制） |

城市权限：所有接口 `requireCurrentCity` —— 传入与 Cookie 不同的 `cityAdcode` → **403**。
错误格式沿用统一 `{ ok:false, error:{ code,message,detail } }`；参数非法 422、不存在 404、未登录 401。

---

## 11. 数据来源与限制（固定展示）

- POI：库内已采集的高德数据（`amap_webservice` / `amap_cache` / `stage0_verified_sample`）；
  需求类 POI 可用 `scripts/backfill-demand-pois.ts` 从**已缓存的真实高德响应**回填（不新增请求）。
- 边界：`RegionBoundary`（高德 district polyline，GCJ02）。
- 城市数据集：`CityDataset`（recordCount/完整度/最后采集时间）。
- 不包含：车辆流量、充电订单、人口、枪数/功率/价格/运营状态 —— 因此所有"需求/竞争/机会"均为空间代理指标。
