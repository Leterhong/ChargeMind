# V2.2 地图选址工作台与 POI 状态展示

对应任务书第四（地图）、第五（POI 数据来源与展示）项。

---

## 1. 路径规划：从"只有文字"到"画在图上"

### 修复前

`AmapView` 早已支持 `routeLine` 并能渲染 `Polyline`，但 `SelectionWorkbench` **从未传入该 prop**；`AMap.Driving` 返回的 `steps[].path` 也没被读取。结果：只显示"驾车 2699m / 9 分钟"，地图上没有线。

### 修复后

```ts
const path: Array<[number, number]> = [];
for (const step of first.steps ?? []) {
  for (const pt of step.path ?? []) path.push([pt.getLng(), pt.getLat()]);
}
if (path.length < 2) { flash("err", "高德未返回路线坐标，无法绘制路径（不自行生成）"); return; }
setRouteLine(path);
```

- 坐标**只来自高德返回值**，不做插值、不用直线代替；
- `path.length < 2` 时明确报错，不画假线；
- 起终点距离 < 30m（`MIN_ROUTE_DIST_M`）直接阻止并提示"属同一位置"；
- 清空时机：切换候选、重新选点、切城市、手动"清除路线"按钮。

---

## 2. 地图搜索

| 要求 | 实现 |
|---|---|
| 显示名称与地址 | 搜索结果卡片显示 `name` + `address`（服务端透传高德 `address`，无地址时显示"无地址信息"） |
| 点击定位 | 点击结果 → `focusPoint{token}` → 地图 `setZoomAndCenter(max(zoom,15))` |
| 加入图层 | "加入图层"→ `PUT /api/spatial/search`，返回的城市与当前城市不一致时拒绝并提示 |
| 旧结果清理 | 新搜索**先清空** `searchResults` 再发请求 |
| 城市切换用新城市 | `PlaceSearch` 实例在 `city.name` 变化时重建；服务端检索参数用 `city.name` |
| 防止旧响应覆盖 | `searchSeqRef` 自增序号，回调时比对，非最后一次直接丢弃 |

---

## 3. 盲区分析整合进工作台

- 请求 `GET /api/spatial/coverage?...&radii=500,1000,3000`；
- 三档切换按钮（500/1000/3000m）；
- 显示该档覆盖率、盲区格网数、平均最近站距、最深缺口、站点来源；
- **地图与分析同口径**：格网绘制用 `coverage.cells` 的 `nearestM ≤ 所选半径` 判定，与该档统计完全一致（不另算一套阈值）；
- 无数据时用 `emptyReason` 显示"本城市尚无充电站 POI，覆盖与盲区均不可计算（不是"没有盲区"）"，绝不渲染成"0 盲区"；
- 失败时提示"覆盖分析失败（不是"没有盲区"）"。

---

## 4. 候选点管理

| 要求 | 实现 |
|---|---|
| 切城更新候选 | 服务端重新取数（`router.refresh()`），工作台在 `cityKey` 变化时重置全部本地状态 |
| 列表展示评分/完整度/状态 | 每条显示 `latestScore.total`（未评分显示徽标）+ `完整度 N%` + "部分完整/数据严重不足"标记 |
| 显示评估状态 | 由 `dataCompleteness` 推导 complete/partial/insufficient 文案 |
| 防旧选中残留 | `cityKey` 变化即 `setSelectedId(null)` |
| 修复重复添加 | 后端 15m 同城去重（返回 `duplicated: true` + 既有候选）；前端识别后复用并提示 |

---

## 5. POI 数据状态与来源（五态 + source 分离）

### 后端

```ts
type PoiQueryStatus = "success" | "empty" | "failed" | "not_queried" | "cached";
type PoiQuerySource = "amap_webservice" | "amap_cache" | "db_sample" | "user_input";
```

`aroundByCategory()` 现在返回 `{ pois, pages, deduped, status, source, fromCache, fetchedAt }`：

- 命中缓存 → `fromCache=true`，全部页都命中时 `status="cached"`、`source="amap_cache"`；
- 查询成功但 0 条 → `status="empty"`；
- Key 未配置 → `status="not_queried"`（整批降级）；
- 上游失败 → `status="failed"` + `errorReason`。

`nearbyAnalysis()` 把上述字段按类目透传，并补 `count`（去重后条数）。

### 前端

周边统计表列：**类别 / 状态徽标 / 500m·1km·2km（记录数/主体数）/ 来源 / 采集时间 / 图层开关**。

- 状态徽标：成功（绿）、缓存（蓝）、成功·零结果（灰）、失败（红）+ 失败原因、未查询（黄）；
- 失败/未查询**不显示 0 条**，显示 `—`；
- 表格下方固定说明："成功·零结果表示查询成功但该范围确实没有此类设施；失败/未查询不计为 0，也不参与评分；缓存数据一律标注缓存，不会显示为实时"。

### 文案清理

- 工作台"7 类共"/"七类设施"→ 按 `POI_CATEGORIES.length` 动态显示（当前 10 类）；
- `agent-tools` 工具描述与摘要中的"七类"→ "十类"。

---

## 6. 响应式

- 原布局：右侧固定 `w-[360px]`，窄屏挤压地图；
- 现在：`flex-col lg:flex-row`，`lg` 以下上下堆叠（地图 `min-h-[320px]`），侧栏 `w-full lg:w-[380px]`。

---

## 7. 修改文件

`src/features/site-selection/workbench.tsx`（重写）、`src/components/map/amap-view.tsx`（`focusPoint`）、
`src/lib/amap-loader.ts`（`DrivingStep`）、`src/services/amap-poi.ts`（状态/缓存）、
`src/services/spatial-analysis.ts`（类目状态透传）、`src/app/api/spatial/search/route.ts`（address + 城市归属）、
`src/components/layout/city-switcher.tsx`（新增）。

## 8. 已知限制

- 路径绘制依赖 JSAPI `AMap.Driving` 插件；未配置 JSAPI Key 时只能提示不可用（服务端 Web 服务路径接口仅返回距离/时长，不含坐标序列，故不用于绘制）。
- 缓存 TTL 24h，同参数 24h 内不会重复请求；状态会明确标注"缓存"，因此不会误认为实时。
- 搜索结果"加入图层"只允许加入当前城市（避免把外城 POI 混入本城图层）。
