# ChargeMind V2.7 地图架构

> 地图引擎：**高德 JS API 2.0（保留）**；不引入 Leaflet、Mapbox 或第二套瓦片。
> 核心组件：`src/features/ai-agent/spatial-map-workbench.tsx`
> 图层管理：`src/lib/map/layer-manager.ts`
> 数据接口：`GET /api/map/context?taskId=`

## 1. 技术选型与底图

| 项 | 选择 |
|---|---|
| 引擎 | 高德 JSAPI 2.0，`webapi.amap.com/maps?v=2.0` |
| 底图 | 高德官方 `amap://styles/whitesmoke`（浅色专业底图） |
| Key | 沿用设置页/DB 加密的 JSAPI Key + 安全密钥；不硬编码 |
| 覆盖物 | Polygon / Circle / Marker / MassMarks；需求点用 MassMarks 而非 2000+ Marker |
| 未使用 | Leaflet、百度/腾讯底图、未经授权的高德内部瓦片 URL |
| 合规 | 行政区只绘制高德返回的 polyline；不自行绘制国界/南海诸岛 |

**为什么不用 Leaflet**：现有高德 Key、白名单、安全配置、行政区边界、PlaceSearch/Driving 插件都已工作；本次需求全部可由 JSAPI 2.0 原生覆盖物满足，引入第二套引擎只会增加坐标/Key/合规/回归成本。

## 2. 数据流

```
AgentTask (taskId = 调查版本)
  ├─ /api/map/context?taskId=  → 版本校验 + 候选 bbox + POI + 计数/质量
  ├─ /api/regions/boundary?adcode= → 行政区 polyline（按需）
  └─ task.candidates / task.requirement.radiusM → AOI / 分析圆 / 候选 marker
        ↓
SpatialMapWorkbench
  ├─ loadAmap(jsapiKey, securityCode)（只初始化一次）
  ├─ MapLayerManager（每层独立 overlay/group）
  └─ 图层：AOI / 边界 / 候选 / 充电站 / 竞争 / 需求 / 100/500/1000/3000/实际半径 / 覆盖
```

### `/api/map/context`

- `requireAdmin` + 当前城市校验；task.cityAdcode 必须等于当前城市；
- 读取该 task 候选与 `data_quality` 证据；
- 候选外扩 5km bbox，查询该城市充电站/需求 POI；按最近候选排序后每类最多 800 个点（计数返回库内总数/截断）；
- 坐标只做合法性过滤（有限数值、经纬度值域），**不修改原始库值**；
- 返回 `coordinateSystem: "GCJ02"`、`investigationId`、`revision`、`radiusM`、`quality`。
- 无候选的历史版本返回 `hasSpatialData:false`，前端显示“该版本无空间结果”，不使用当前版本冒充。

## 3. 图层清单

| ID | 图层 | 实现 | 数据来源 | 点击 |
|---|---|---|---|---|
| aoi | 调查范围 AOI | Polygon（候选凸包/缓冲区） | 该版本候选点推导 | 说明“推导，不是报批红线” |
| district | 行政区边界 | Polygon（多环） | `/api/regions/boundary` | 不拦截设施 |
| candidates | 候选区域 | Marker（DOM pin，选中放大） | task.candidates | 选中候选 + 候选信息 |
| charging | 已有充电站 | **MassMarks**（灰点） | `/api/map/context` | 名称/类别/来源 |
| competition | 同品类竞争设施 | MassMarks（橙点，选中候选 3km 内） | context 子集 | 名称/距离/来源 |
| demand | 需求 POI | **MassMarks**（青点） | context | 名称/类别/来源/代理口径 |
| ring100 | 100m 分析范围 | Circle | 选中候选 + 固定 100m | 不拦截（几何层） |
| ring500 | 500m | Circle | 选中候选 | 不拦截 |
| ring1000 | 1km | Circle | 选中候选 | 不拦截 |
| ring3000 | 3km | Circle | 选中候选 | 不拦截 |
| ringActual | 实际评分半径 | Circle | task.requirement.radiusM | 不拦截 |
| coverage | 数据覆盖格网 | Polygon（500m 有站格网） | 已加载充电站推导 | 不拦截 |

> 100/500/1000/3000m 是“距离环”用于空间阅读；**不是**四个不同评分结果。实际评分半径单独一层，避免混淆。

## 4. 坐标规则

| 来源 | 坐标系 | 处理 |
|---|---|---|
| 高德 POI（充电站/需求） | GCJ02 | 原样进入地图；渲染前 `isValidLngLat` 过滤 |
| 候选中心 | GCJ02 | 原样；非法候选不显示 |
| 行政边界 | GCJ02 | `parseAmapPolyline` 原样解析多环 |
| WGS84/BD09 显式输入 | 非 GCJ02 | 必须先调用 `toGcj02(p, from)`；本阶段地图数据无此类输入 |
| 数据库 | 不改原值 | 地图层只读 |

禁止：
- 把 GCJ02 再转一次（会造成数百米偏移）；
- 经纬度颠倒（全链路 `[lng, lat]`）；
- 空值/NaN/越界进入 AMap（会抛 `LngLat(NaN)`）。

## 5. 版本隔离

- Map 组件以 `task.id` 为唯一数据键；`useEffect` 内 `AbortController` 取消上一版本 `/api/map/context` 请求。
- 版本切换时 `MapLayerManager.clearAll()`，再按新 task 重新添加；不会保留旧候选/AOI/圆。
- 地图左上角显示 `调查 <investigationId前8位> · V<revision>`。
- 无候选历史版本明确空态；设施/需求 POI 是**当前库内快照**，不是历史时点快照，文档/图例需说明。
- 切换版本后选中候选重置为 null/新版本候选，不跨版本用证据。

## 6. 交互

- 候选列表点击：`selectCandidate(rank)` → `focusToken++` → 地图 `setZoomAndCenter`，右栏候选详情同步；
- 地图候选 marker 点击：`onSelectRank` → 右栏详情/高亮；
- 充电站/竞争/需求点击：InfoWindow（名称、类别、来源/距离、代理口径）；MassMarks + 地图容器 DOM 像素兜底，避免 AOI/分析圆遮挡导致点不中；
- 图层开关：12 个 checkbox + 实时数量；数量为库内总数（截断提示）；总线框/几何层不拦截设施点击（DOM 像素兜底点击设施/需求）；
- 全屏：fixed 覆盖 App Shell，Esc 退出；`resize()`；
- 适配调查数据：`setFitView`；恢复默认视角；图层按钮默认收起，避免遮挡地图；
- 行政区边界按需加载，失败显示原因，不伪装“无边界”。

## 7. 性能设计

- 充电站/需求点用 **MassMarks**，不创建 1562/2039 个 Marker；接口按最近候选截断到每类 800 点；
- 候选仅 3 个 DOM Marker；
- 服务端 bbox 外扩 5km + 每类 5000 上限 + 截断标记；
- 图层独立替换（`MapLayerManager`），选中候选只重建候选/圆/竞争层，不销毁全部；
- 请求 `AbortController`，组件卸载销毁地图/manager/InfoWindow；
- 全屏/布局变化 `resize`，并注册 `ResizeObserver` 监听容器尺寸；
- 窄屏（<768px）侧边栏自动收为图标栏，避免地图被 224px 侧栏挤压；
- 覆盖格网默认关闭，开启时仅绘制 500m 有站格网。

## 8. 数据质量表达

- 地图右下角固定提示：需求 POI 是空间代理，不代表真实市场需求；灰色未覆盖不等于无需求；
- 显示 500m 格网占用率、代表性等级；
- 覆盖层只表示“已加载充电站覆盖格网”，不是全城需求覆盖；
- 不把机会分/地图颜色包装成收益或 ROI。

## 9. 未做/边界

- 没有独立历史时点 POI 快照表：切换历史版本时设施/需求是当前库内数据，已明确标注；
- 没有原始报批 AOI：AOI 由候选点推导，已明确标注；
- 不绘制国界；行政区边界来自高德；
- 不引入 HeatMap 插件：需求点用 MassMarks 保留点击能力；后续可在缩放级别低时切换热力图；
- 不重写 `/site-selection` 的 V2.4 空间工作台地图，保持回归。
