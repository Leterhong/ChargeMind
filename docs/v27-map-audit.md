# ChargeMind V2.7 地图专项审计

> 审计日期：2026-12-13　范围：高德 JSAPI 2.0 地图加载、`AmapView`、`RegionMap`、AI 工作台地图、候选/POI/边界坐标、地图数据接口与版本联动。
> 结论：**保留高德 JSAPI 2.0，不引入 Leaflet**；问题是图层管理、真实 POI 图层、版本隔离、坐标校验和交互能力不足，不是地图引擎能力不足。

## 1. 当前技术、版本、加载方式

| 项 | 现状 | 判断 |
|---|---|---|
| 地图引擎 | 高德 JSAPI 2.0，`https://webapi.amap.com/maps?v=2.0&key=...` | 保留 |
| Key/安全密钥 | `AmapView` / `RegionMap` props 来自服务端 `getAmapJsapiSetting()`；设置页/DB 加密 | 不硬编码，保留 |
| 底图 | `mapStyle: "amap://styles/whitesmoke"` | 浅色专业底图，保留 |
| 地图容器 | `amap-view.tsx` 通用业务地图；`region-map.tsx` 行政区地图 | 两套独立实现，存在重复 |
| 插件 | 仅 site-selection 按需加载 `PlaceSearch`/`Driving`；地图覆盖物均为原生 | 保留 |
| 第三方地图 | 无 Leaflet/Mapbox | 不新增 |
| 地图数据接口 | 通用地图点位由调用方拼 props；AI 页只传候选格网；无 POI/设施接口 | 缺口 |
| 坐标系 | 库内高德 POI/边界 GCJ02；空间引擎默认 GCJ02 | 见第 5 节 |

## 2. 地图初始化与 React 生命周期

`AmapView`：
- `useEffect` 加载脚本并 `new AMap.Map`；另一个 `useEffect` 在卸载时 `destroy`。
- 初始化 effect 依赖 `[jsapiKey, securityCode, retryTick]`；重试时**没有先销毁旧地图**，同一容器可能重复挂载（风险）。
- `map.on("click")` 注册后未显式解绑；`destroy` 通常清理，但重试路径不干净。
- 图层全量重建：`layers`/`selectedId` 变化时删除所有 group，重新创建全部 Marker/CircleMarker；大数据量/版本切换会闪烁。
- `map.setFitView(undefined, ...)` 会把所有 overlay 纳入适配；POI 多时视野不可控。
- 无 `ResizeObserver`；侧栏/全屏/窗口变化依赖页面刷新或 AMap 自身。
- 无图层级显示/隐藏 API；`visible` 通过在创建后逐个 `hide()` 实现，但仍创建全部覆盖物。
- 无全屏、恢复视角、图层计数/图例/图层开关 UI。

`RegionMap`：
- 独立初始化/销毁；边界按 `polyline` 分段 Polygon；无重试销毁问题（同样存在）。
- 只用于 `/cities`，本阶段不重写，保留回归。

## 3. 现有覆盖物实现

| 类型 | 现状 | 问题 |
|---|---|---|
| Marker | 候选/选中点（自定义 DOM pin）；普通 POI 为 CircleMarker | 候选/POI 混用；无批量能力 |
| Polygon | 覆盖格网、空间分析色阶格网；`Rectangle` 在 JSAPI 2.0 曾有 NaN 问题，项目注释明确改用 Polygon | 可保留 |
| Circle | `analysisCircle` 单个分析圆 | 只能一个，无多半径/版本半径 |
| Polyline | 路线 | 保留 |
| MassMarks | **未使用** | 4972 充电站 + 2039 需求 POI 若逐个 Marker 会严重卡顿 |
| HeatMap | **未使用** | 需求点无热力表达 |
| 行政区边界 | RegionMap 使用高德 polyline | AI 地图未展示 |
| 调查 AOI | **不存在** | 地图没有调查范围 |
| 数据覆盖 | 仅 spatialCells/coverageCells 调用方传入 | AI 页传的是候选格网，不是数据覆盖 |

## 4. 地图数据接口

- 通用 `/api/pois`：返回当前城市全部 POI（7011 条），无 bbox/limit/分页；适合数据页，不适合地图直接全量渲染。
- `/api/regions/boundary?adcode=...`：真实高德边界 polyline（GCJ02），有缓存/可用性/错误区分。
- `/api/spatial/*`：分析结果/覆盖/机会，不是地图上下文。
- AI 页地图只使用 `task.candidates` 计算格网；**没有设施、需求 POI、竞争、AOI、覆盖图层数据**。
- 无按 `taskId` 版本隔离的地图接口。
- 无请求取消；切换任务/页面可能保留旧响应。

## 5. 坐标系审计（重点）

| 数据 | 存储/来源 | 坐标系 | 证据 |
|---|---|---|---|
| 高德 POI（充电站/需求） | `Poi.lng/lat`，`source=amap_webservice` / `amap_cache` | **GCJ02** | 高德 Web 服务返回；V2.4 引擎默认 GCJ02；无 WGS84 字段 |
| 候选区域 | `AgentCandidate.centerLng/Lat`，空间引擎输出 | **GCJ02** | `config.ts` 默认 `coordinateSystem: "GCJ02"`；输入来自 GCJ02 POI |
| 行政区边界 | `RegionBoundary.polyline`（高德 District） | **GCJ02** | 高德边界；`parseAmapPolyline` 原样解析 |
| 历史数据 | 旧任务候选/证据 | **GCJ02** | 同一引擎/同一采集源；无坐标系统字段需要迁移 |
| 地图组件接收 | `[lng, lat]` 数组 | **GCJ02** | 直接传给 AMap；组件不做隐式转换 |
| WGS84/BD09 | `lib/spatial-engine/geo.ts` 显式输入 | 需转换 | `toGcj02(p, from)`；`wgs84ToGcj02`/`bd09ToGcj02` |
| 经度/纬度顺序 | 全部 `[lng, lat]` | 固定 | 代码/接口均使用 lng 在前 |

结论：
- **库内坐标与高德地图同为 GCJ02，正常渲染不做二次转换**，避免重复偏移。
- 只有显式标注 WGS84/BD09 的输入才调用 `toGcj02`；当前地图数据接口声明 `coordinateSystem: "GCJ02"`。
- 新增地图组件在渲染边界过滤 `NaN/±Infinity/经纬度越界`，非法点不进入 AMap（避免 `LngLat(NaN)` 崩溃）。
- 不修改数据库原始坐标；坐标转换使用现有 `geo.ts`，未复制算法。

## 6. 地图与 Investigation/Revision 关系

- Phase 1/2 已保存每个 `AgentTask` 的候选、证据、报告；`taskId` 唯一对应一个 revision。
- 地图原先只显示当前加载 task 的候选，**没有版本标识**；切换 V1/V2 时若组件未重新挂载可能残留旧图层。
- 历史版本没有独立的 AOI/设施快照表；本次采用：
  - 候选/AOI/半径由该版本 task 的候选与 requirement 生成；
  - 设施/需求 POI 按该版本候选 bbox 从当前城市库内取（**不是历史时点快照**），明确标注“当前库内 POI，不是历史时点快照”；
  - 没有候选的历史版本显示“该版本无空间结果”，不使用当前版本冒充。
- 明确当前地图对应的 `investigationId` 与 `revision`。

## 7. 性能问题

1. 4972 充电站 + 2039 需求 POI 若逐点 CircleMarker，创建/缩放/销毁成本高。
2. 每次 `layers/selectedId` 变化全量重建所有覆盖物；选中一个候选会重建全部点。
3. 无 bbox/limit 的地图接口；全城 POI 直出。
4. 无 MassMarks/聚合/热力；无缩放级别降采样。
5. 地图实例重复初始化（重试路径）。
6. 无 ResizeObserver/全屏 resize。
7. 无请求取消/版本隔离。

## 8. 视觉与交互问题

- AI 页地图高度仅 224px，右栏 360px，地图过小。
- 无图例/图层开关/要素数量；用户不知道地图上是什么。
- 无候选点击→地图定位/高亮；无候选列表→地图双向联动。
- 无全屏/恢复默认视角/适配调查范围。
- 无行政区边界、AOI、设施/需求/竞争/覆盖图层。
- 需求 POI 数据质量限制未在地图内表达。
- 无版本徽标；地图可能混用不同版本数据。

## 9. 风险与边界

| 风险 | 处理 |
|---|---|
| 地图数据被当作真实市场需求 | 图例/说明明确“需求 POI 是空间代理；未覆盖 ≠ 无需求” |
| AOI 被当作报批红线 | 标注“由候选点推导，不是原始报批边界” |
| 历史版本设施是当前快照 | 明确“当前库内 POI，不是历史时点快照”；不声称历史快照 |
| 大量点卡顿 | MassMarks + bbox + 5000 上限；计数显示库内总数/截断提示 |
| 坐标误用 | 统一 GCJ02 + 渲染前校验 + 不修改库值 |
| 高德 Key/白名单 | 保留现有 loader/Key/安全密钥，不硬编码、不改域名配置 |
| 地图合规 | 只画高德返回的行政区 polyline，不自行绘制国界；沿用现有合规约束 |

## 10. 本阶段实际修改范围

1. 新增 `/api/map/context?taskId=`：版本隔离、bbox、POI 合法过滤、计数/截断/质量。
2. 新增 `MapLayerManager`：图层独立替换/显隐/清理/计数。
3. 新增 `SpatialMapWorkbench`：12 个图层、MassMarks、候选/设施/需求点击、AOI、行政边界、米制圆、覆盖格网、图例、全屏、适配/恢复、版本徽标、请求取消、Resize。
4. AI 工作台接入新地图，候选列表/地图双向联动。
5. 补充坐标/地图 API 测试与文档。
6. **不修改**：V2.4 空间引擎、14 个 Agent 工具、V2.6 Tool Calling、数据库坐标原值；不引入 Leaflet。
