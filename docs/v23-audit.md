# ChargeMind V2.3 审计报告：全国城市体系建设

> 审计对象：V2.2（commit `04189d8`）实际代码与运行环境（`43.164.0.215`，容器 `chargemind-web-1` / `chargemind-db-1`）。
> 原则：所有接口结论均来自**真实调用**，不凭文档记忆；未验证的项明确标注。

---

## 0. 结论速览

| 维度 | 现状 | V2.3 需要补的量 |
|---|---|---|
| 行政区划体系 | **没有**。只有 `src/config/cities.ts` 写死 3 个城市 | 全国 34 省 / 416 市 / 3615 区县 + 边界 |
| 城市选择 | 一个 `<select>` 下拉，硬编码 3 项，只挂在总览页与选址页 | 全局级联选择器 + 搜索 + 收藏 + 最近 |
| 地图 | 单点业务地图（POI/候选/圆/网格/路线），**无行政边界、无下钻** | 全国→省→市→区四级视图 |
| 城市数据集 | **无 `CityDataset` 概念**，只有即时 `count()` 统计 | 数据集状态机 + 采集任务 + 完整度 |
| 城市数据隔离 | V2.2 已做到查询层过滤（22 处），但**依据是 3 个硬编码 key** | 隔离依据换成 adcode，且支持 400+ 城市 |
| 采集 | 只有"周边 1km 实时取数"（`aroundByCategory`），无任务化能力 | 任务表 + 可恢复 runner + 网格分片 |

**核心判断**：V2.2 的城市隔离逻辑是对的，但城市标识体系是"3 个硬编码 key"，全国化必须先把标识体系换成 adcode。这是本版最大的一处结构性改造，也是最大风险点（见第 9 节）。

---

## 1. 现状审计（逐项，含文件位置）

### 1.1 数据模型

| 表 | 城市相关字段 | 问题 |
|---|---|---|
| `Poi` | `adcode String?`（可空）、`cityKey String?`（可空） | adcode 未约束；cityKey 值域是 3 个 key |
| `Candidate` | `cityKey String`（V2.2 已 NOT NULL）、`adcode String?` | 同上 |
| `Report` | `cityKey String?` | 同上 |
| `SupplySnapshot` | `cityKey String?` | 同上 |
| `Simulation` | **无** | 情景模拟未记城市（只能通过 candidate 间接推） |
| `AgentToolCall` | **无** | Agent 执行记录没存分析城市 |
| 空间分析结果 | **无表** | 覆盖/盲区/可达性是即时计算，不落库、无版本 |
| `ApiCallLog` | **无** | 采集日志无法按城市统计 |

`schema.prisma` 里没有任何行政区划表，也没有 `CityDataset`、`CollectionTask`。

### 1.2 城市标识与解析（`src/lib/city.ts`、`src/config/cities.ts`）

- 城市列表写死在 `CITIES` 数组（3 项），`cityKey` 为 `shenzhen|chengdu|hangzhou`。
- `cityFromAdcode()` 用**前缀匹配**硬编码 3 条：`4403→shenzhen`、`5101→chengdu`、`3301→hangzhou`。全国 416 市无法这样维护。
- `cityFromCoords()` 用"最近城市中心"兜底，只有 3 个中心点 → 在其他城市地图选点会**误落到深圳/成都/杭州**。这是全国化后必须处理的错误来源。
- `isValidCityKey()` 只认 3 个 key，其余一律回落 `DEFAULT_CITY_KEY = "shenzhen"` —— 正是验收标准第 7 条（"没有数据的城市不会错误使用深圳数据"）要防的行为。

### 1.3 城市上下文（`src/lib/city-context.ts`、`api/city/switch`）

- 事实来源是 Cookie `cm_city`，服务端 `getCurrentCityKey()` 读取。**这个机制本身是正确的，V2.3 沿用**。
- 但 `resolveCityKeyFromCookie()` 对非法值静默回落深圳 → 全国化后必须改为"回退到明确可用状态"并提示，不能无声替用户换城市。

### 1.4 前端选择器（`src/components/layout/city-switcher.tsx`）

- `<select>` + 3 个 `<option>`，无省份、无搜索、无区县、无收藏、无最近。
- 只挂在两处：`dashboard/page.tsx:51`、`features/site-selection/workbench.tsx:519`。其余 6 个页面**完全没有城市切换入口**。
- `topbar.tsx:40-41` 硬编码 `V2.1 · 安全管理版` 与 `深圳 · 科技园片区（阶段0样本）` —— 与实际当前城市无关，切换城市后 UI 不一致。

### 1.5 地图（`src/components/map/amap-view.tsx`、`src/lib/amap-loader.ts`）

- 支持：多图层、候选/POI 标记、信息窗、分析圆、覆盖网格、路线、外部定位（`focusPoint`）。
- 不支持：行政边界（Polygon）、区域下钻、点击行政区域回调、层级视图。
- `AMapNS` 类型里没有 `Polygon` / `DistrictSearch`。
- 边界一旦引入，当前"图层全量重建"的同步策略需要避开大体积多边形反复重建。

### 1.6 页面与导航

- 8 个受保护页面全部通过 `requireAdminPage()`（V2.2），其中 6 个页面有 `getCurrentCityKey()` 过滤，但**没有城市切换入口**，用户切城市得回总览页。
- `config/navigation.ts` 无"全国城市"入口。

### 1.7 采集能力（`src/services/amap-poi.ts`）

- 已有：`aroundByCategory`（分类周边检索，最多 4 页 × 25 = 100 条/次，按 poiId 去重）、缓存（`PoiQueryCache`，TTL 24h）、调用日志（`ApiCallLog`）、五态与来源分离（V2.2）、IPv4 钉住的服务端 HTTP 客户端（V2.1 修复）。
- 缺：按城市（adcode）而非单点周边采集；网格切分；任务化；可恢复；计数统计。
- `searchText(keywords, city)` 已支持 `city` + `citylimit=true`（V2.2 实测可用），可作为城市级检索入口。

---

## 2. 高德行政区划接口实测结论（真实调用，非文档臆测）

调用环境：容器内 `getJson` → `https://restapi.amap.com/v3/config/district`，Key 为服务端 `AMAP_WEBSERVICE_KEY`。

### 2.1 关键实测数据

| 探测项 | 结果 |
|---|---|
| `keywords=中国&subdistrict=3` | **一次请求拿到全部三级**：省级 34 / 地级市 416 / 区县 3615，响应 472 KB，耗时 **54 秒** |
| 响应子级字段名 | **`districts`**（请求参数叫 `subdistrict`，响应子级叫 `districts`——首次探测踩错，已纠正） |
| `level` 取值 | `country` / `province` / `city` / `district` / `street` |
| 省级数量 | **34**：31 个大陆省级 + 香港(810000) + 澳门(820000) + 台湾(710000)，三者 `level=province` |
| 港澳台下钻 | 香港 18 子级、澳门 8 子级、台湾 20 子级，`citycode` 分别为 `1852/1853/1886`（与大陆 `0xx` 体系不同） |
| 名称搜索 | `keywords=杭州` → `330100 杭州市 level=city`；`成都` → `510100`；`深圳` → `440300` |
| `extensions=all` | 返回 `polyline`，如深圳 79,004 字符、6 段、首段 19 点，格式 `lng,lat;lng,lat|...` |
| **边界只给请求层级本身** | `keywords=440300&subdistrict=1&extensions=all`：深圳市有 polyline，**9 个下辖区 polyline 全为 0** → 区县边界必须逐个 adcode 请求 |
| 边界体积 | 广东省 518,792 字符；深圳市 79,004；南山区 15,782 |
| 直筒子市 | 东莞(441900) 32 个 `street`、中山(442000) 23 个、嘉峪关(620200) 5 个 → **这些"地级市"下没有 `district` 层级** |
| 错误 Key | `status=0 info=INVALID_USER_KEY infocode=10001` |

### 2.2 由实测直接推导的三条设计约束

1. **行政区划主数据可以 1 次请求全量建库**（54 秒 / 472 KB），不需要 4065 次逐个请求 —— 配额友好。
2. **边界必须按需加载**：全量 3615 个区县边界需 3615 次请求、估算 40–60 MB，不可在导入时一次性拉取。策略：省级预拉（34 次，约 5–8 MB）+ 市/区县在用户浏览该城市时拉取并缓存。
3. **不能假设"市一定有区县"**：建模与采集分片必须容忍 `district` 缺失（直筒子市），否则东莞/中山会采集不到数据。

### 2.3 配额与授权（如实说明）

- 未能获取该账号在高德控制台的**确切日配额**（无控制台凭据）。实测单次三级全量可成功，说明接口本身可用。
- 因此方案按"**请求数最小化**"设计：全量主数据 1 次；边界仅省级预拉 + 按需；POI 采集用网格分片并受任务的并发/上限约束。
- 高德 Web 服务 Key 的商用授权范围需由账号方确认；本版不引入新供应商，不改现有 Key 接入方式。

---

## 3. 核心架构决策（需领导确认，见第 11 节）

### 3.1 城市标识：`cityKey` 统一为市级 adcode

| 方案 | 说明 | 评价 |
|---|---|---|
| **A（推荐）** | `cityKey` 列名保留，**值改为 6 位市级 adcode**（`440300`），旧值 `shenzhen` 由解析层兼容映射 | 单一标识、与行政区划表天然对应、不改列名不破坏索引；代价是一次数据迁移 + Cookie 旧值兼容 |
| B | 保留 `shenzhen` 语义，另加 `cityAdcode` 列 | 两套标识并存，长期技术债；V2.2 已被 `cityKey: undefined` 静默失效坑过一次 |
| C | 新增独立 `cityAdcode` 并废弃 `cityKey` | 改动面最大，22 处查询 × 多表 |

选 A 的理由：全国 416 市中，只有 3 个有"漂亮英文 key"，其余城市无法起名，硬造 key 会引入映射表这一层新的不一致来源。adcode 是国家标准，天然唯一。

兼容做法：
- `resolveCityKey(input)`：接受 `440300` / `shenzhen` / `深圳`，统一归一为 adcode；解析不到 → 明确报错，不静默回落。
- Cookie `cm_city` 旧值 `shenzhen` 仍可解析（映射），下次切换时写入 adcode。
- 迁移用 SQL 精确 UPDATE，不改列类型，可回滚。

### 3.2 边界存储：引用表 + 按需拉取

`AdministrativeRegion.boundaryRef` 指向 `RegionBoundary.adcode`，边界文本单独存表（省级单条最大 518 KB，放主表会让区划列表查询变慢）。

### 3.3 采集执行：数据库任务表 + 可恢复 runner（不引入 Redis）

- 任务表 `CollectionTask` 记录分片进度（`totalUnits / doneUnits / failedUnits`）。
- 进程内 runner 按"网格 × 类别"逐片处理，每片写库 upsert（`Poi.id` = 高德 poiId，天然幂等）。
- `heartbeatAt` 心跳；进程重启后把 `running` 且心跳超时的任务标记 `interrupted`，支持重试继续（已完成的 `doneUnits` 不重做）。
- 单副本 Docker 部署下这是最简可靠方案；多副本需要 Redis/队列，属于范围外（记录在风险）。

### 3.4 采集分片口径

现有 `aroundByCategory` 单点最多 100 条（4 页 × 25）。全城采集必须切分：

- 分片单位：**2500 m 网格 × POI 类别**（与盲区分析 3 km/500 m 口径同源，便于交叉解释）。
- 城市网格数按 `AdministrativeRegion` 的中心与面积估算（或按市界外包框切格）。
- 直筒子市用"市 × 类别 × 网格"，不依赖区县。

---

## 4. 数据库设计建议

### 4.1 新增模型

```prisma
// 全国行政区划（国家标准 adcode 为唯一权威标识）
model AdministrativeRegion {
  adcode        String   @id            // 6 位国标码
  name          String                  // 全称，如"深圳市"
  shortName     String?                 // 简称，如"深圳"
  pinyin        String?                 // 全拼，用于搜索
  initials      String?                 // 首字母，如"sz"
  level         String                  // country | province | city | district | street
  parentAdcode  String?                 // 上级 adcode（country 为 null）
  centerLng     Float?
  centerLat     Float?
  citycode      String?                 // 高德 citycode（港澳台为 1852/1853/1886）
  /// 边界数据引用（0/1 对 RegionBoundary.adcode）；不把大文本放主表
  boundaryRef   String?
  source        String   @default("amap_district")
  datasetVersion String                  // 区划数据版本（如 2026-12）
  dataConfidence String  @default("full")   // full | partial | unsupported（港澳台等）
  unsupportedReason String?
  enabled       Boolean  @default(true)
  /// 失效标记：行政区划调整后旧码不删除，只置 false（历史数据仍可追溯）
  deprecatedAt  DateTime?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@index([level])
  @@index([parentAdcode])
  @@index([name])
  @@index([pinyin])
}

// 行政区划边界（按需拉取，避免主表膨胀；省级单条约 0.5 MB）
model RegionBoundary {
  adcode     String   @id
  level      String
  format     String   @default("amap_polyline")  // lng,lat;lng,lat|...
  polyline   String                              // 原始边界串（GCJ02）
  pointCount Int
  byteSize   Int
  simplified Boolean  @default(false)
  source     String   @default("amap_district")
  fetchedAt  DateTime @default(now())
}

// 城市独立数据集
model CityDataset {
  id              String   @id @default(cuid())
  cityAdcode      String                        // 市级 adcode
  businessType    String   @default("charging") // 本版仅 charging
  datasetVersion  String   @default("v1")
  status          String   @default("not_started") // not_started|collecting|partial|completed|failed
  recordCount     Int      @default(0)
  categoryCounts  Json?                          // { charging_station: 123, ... }
  completeness    Float    @default(0)           // 0~1，按应有类别覆盖比例
  sourceSummary   Json?                          // { amap_webservice: n, amap_cache: n, ... }
  failedCategories Json?                         // 采集失败的类别与原因
  missingCategories Json?                        // 应采未采类别
  lastCollectedAt DateTime?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  @@unique([cityAdcode, businessType])
  @@index([status])
}

// 采集任务（可恢复、可重试）
model CollectionTask {
  id            String   @id @default(cuid())
  cityAdcode    String
  districtAdcode String?
  businessType  String   @default("charging")
  categories    Json
  status        String   @default("queued") // queued|running|succeeded|partial|failed|interrupted|cancelled
  totalUnits    Int      @default(0)
  doneUnits     Int      @default(0)
  failedUnits   Int      @default(0)
  poiUpserted   Int      @default(0)
  cacheHits     Int      @default(0)
  requestCount  Int      @default(0)
  errorSummary  Json?
  attempts      Int      @default(0)
  heartbeatAt   DateTime?
  startedAt     DateTime?
  finishedAt    DateTime?
  createdAt     DateTime @default(now())

  @@index([cityAdcode, status])
  @@index([status])
}

// 空间分析留痕（覆盖/盲区/竞争/可达性），满足"记录城市与数据集版本"
model AnalysisRun {
  id             String   @id @default(cuid())
  kind           String   // coverage|blindspot|competition|accessibility|nearby
  cityAdcode     String
  datasetVersion String?
  params         Json
  summary        Json
  createdAt      DateTime @default(now())

  @@index([cityAdcode, kind])
  @@index([createdAt])
}
```

### 4.2 现有表补充（只加列，不改不删）

| 表 | 新增列 | 说明 |
|---|---|---|
| `Poi` | `datasetVersion String?`、`collectedFromTask String?` | 追溯来源任务与版本 |
| `Candidate` | `districtAdcode String?` | 区县归属（可选） |
| `Simulation` | `cityKey String?` | 情景模拟分析城市 |
| `AgentToolCall` | `cityKey String?` | Agent 执行时的分析城市 |
| `ApiCallLog` | `cityKey String?`、`taskId String?` | 采集日志按城市/任务统计 |

`cityKey` 值域变更（`shenzhen` → `440300`）在迁移 `0004` 中统一处理，并在报告中输出迁移统计。

### 4.3 迁移 `0004_v23_national_regions`

1. 建 5 张新表 + 索引（含 `@@unique(cityAdcode, businessType)`）。
2. 业务表加列。
3. **不默认归入深圳**：`cityKey` 值映射仅对 `shenzhen/chengdu/hangzhou` 三个明确值做精确 UPDATE；其余 NULL 值**保持 NULL 并写入迁移清单**，不猜。
4. 统计输出：各表命中数 / 未归属数 / 清单文件。

> 注：V2.2 的 `0003` 曾把无法归属的 `Candidate` 兜底为 `shenzhen`（当时为满足 NOT NULL）。V2.3 迁移需**如实输出这批记录的 id 清单**，供人工复核，不掩盖。

---

## 5. 现有代码修改清单

| 文件 | 改动 | 阶段 |
|---|---|---|
| `prisma/schema.prisma` | 新增 5 模型 + 5 处关联列 | 2 |
| `prisma/migrations/0004_v23_national_regions/migration.sql` | 建表 + 回填 + 统计 | 2/6 |
| `prisma/seed-regions.ts`（新） | 行政区划全量导入（1 次 district 调用 + 边界预拉 + 幂等 upsert） | 2 |
| `src/services/amap-district.ts`（新） | district API 封装 + 边界缓存 + 错误码映射 | 2/4 |
| `src/services/region.ts`（新） | 区划查询、按名/拼音/首字母/adcode 搜索、级联、祖先链 | 2/3 |
| `src/lib/city.ts` | **重写**：adcode 为权威，兼容旧 key；`cityFilter()` 语义不变；移除前缀硬编码 | 2/6 |
| `src/config/cities.ts` | 降级为"默认城市常量 + 旧 key 映射表"，不再作为列表来源 | 2 |
| `src/lib/city-context.ts` | Cookie 值归一为 adcode；非法值回退+提示，不静默换城 | 3 |
| `src/app/api/regions/route.ts`（新） | `?q=` 搜索（名称/拼音/首字母/adcode）、`?parent=` 级联 | 3 |
| `src/components/layout/city-selector.tsx`（新） | 省市区级联 + 搜索 + 最近使用 + 收藏 + 当前城市 | 3 |
| `src/components/layout/city-switcher.tsx` | 改为调用新选择器（保留兼容导出） | 3 |
| `src/components/layout/topbar.tsx` | 挂全局选择器；去掉硬编码"深圳·科技园/ V2.1" | 3 |
| `src/components/map/amap-view.tsx` | 新增 `regionPolygon` 绘制、区域点击回调、边界显隐 | 4 |
| `src/lib/amap-loader.ts` | 类型补 `Polygon`、`AMap.event` 等必要声明 | 4 |
| `src/components/map/region-map.tsx`（新） | 全国/省/市/区视图切换、下钻、返回上级、边界懒加载 | 4 |
| `src/services/city-dataset.ts`（新） | 数据集统计、完整度计算、状态机更新 | 5 |
| `src/services/collection.ts`（新） | 任务创建/runner/分片/心跳/恢复/重试 | 7 |
| `src/app/api/collect/tasks/route.ts`、`[id]/route.ts`（新） | 创建、列表、详情、重试、取消 | 7 |
| `src/services/city-status.ts` | 改为读 `CityDataset` + 实时计数交叉校验 | 5 |
| `src/app/api/city/switch/route.ts` | 入参接受 adcode；返回数据集状态与缺口 | 3 |
| `src/app/cities/page.tsx`（新） | 全国城市数据中心（概览 + 列表 + 详情） | 8 |
| `src/config/navigation.ts` | 新增"全国城市"入口 | 8 |
| `src/app/{dashboard,site-selection,business-analysis,competitor-analysis,scenario-simulation,ai-agent,decision-reports}/page.tsx` | 统一城市上下文、切换后清理、空态与暂停分析提示 | 9 |
| `src/features/site-selection/workbench.tsx` | 切城清理选中候选/搜索/路线/分析；选择器接入 | 9 |
| `src/services/spatial-analysis.ts` | 覆盖/盲区/竞争/可达性写 `AnalysisRun` + 数据集版本 | 5/6 |
| `src/services/agent-orchestrator.ts`、`agent-tools.ts` | 城市参数改为 adcode；`AgentToolCall.cityKey` 落库 | 6 |
| `scripts/unit-tests.ts`、`scripts/e2e-tests.mjs` | 新增第 10 节 16 类用例 | 10 |
| `docs/v23-*.md`、`README.md` | 数据源说明、API 说明、验收报告、变更记录 | 10 |

---

## 6. 实施顺序（与任务书十步对齐）

| 步 | 内容 | 完成后必须验证 |
|---|---|---|
| 1 | 本审计报告 | 报告经确认 |
| 2 | 区划模型 + 导入机制（34/416/3615 真实入库） | `SELECT level, count(*)` 与实测一致；重复导入不产生重复 adcode |
| 3 | 全局城市选择器（省市区级联、搜索、最近、收藏） | 搜"杭州"能选中 330100；刷新后恢复；失效值有明确提示 |
| 4 | 全国地图 + 边界（真实 polyline） | 深圳界可绘；点省下钻；返回上级；区县边界按需加载 |
| 5 | 城市数据集（`CityDataset` + 完整度） | 三城各一条数据集；无数据城市 status=not_started |
| 6 | 业务数据城市关联 + 历史迁移 | 迁移统计输出；未归属清单存在；跨城不混算 |
| 7 | 采集任务（创建/状态/计数/失败原因/重试） | 真实发起一次小范围采集并成功；失败任务可重试 |
| 8 | 全国城市数据中心页面 | 概览数字全部来自 DB，零数据时显示 0/暂无 |
| 9 | 8 个业务页面接入统一上下文 | 切城后无旧城市残留（候选/搜索/路线/分析） |
| 10 | 测试 + 构建 + 部署 + 验收报告 | 16 类用例真实运行；镜像重建；10 项验收逐项给证据 |

---

## 7. 10 项验收标准映射

| # | 验收项 | 实现点 | 验证方式 |
|---|---|---|---|
| 1 | 可搜索并选择全国省/市/区县 | `region.ts` 搜索 + `city-selector.tsx` 级联 | e2e：搜"杭州"→330100；按省→市→区逐级取 |
| 2 | 地图能定位到选中城市 | 选择器→`POST /api/city/switch`→地图 `setZoomAndCenter` | 切换后读取地图中心与 DB 中心差 < 50m |
| 3 | 地图能展示真实行政区划边界 | `RegionBoundary` 真实 polyline → `AMap.Polygon` | DB 中存在 adcode 边界且前端渲染成功 |
| 4 | 刷新后可恢复当前城市 | Cookie `cm_city`（adcode） | 刷新后 `getCurrentCityKey()` 值不变 |
| 5 | 每城市独立数据集 | `CityDataset`（unique cityAdcode+businessType） | 三城各一条，recordCount 各自独立 |
| 6 | 深圳/成都/杭州数据完全隔离 | 查询层 `cityKey` 过滤（V2.2 已建，改值域后复验） | 各城插入互异测试记录后交叉查询为 0 |
| 7 | 无数据城市不会用深圳数据 | `resolveCityKey` 不静默回落 + 空态横幅 + 暂停正式分析 | 选一个空城市：POI=0、候选=0、评分接口拒绝 |
| 8 | 可对指定城市发起 POI 采集 | `CollectionTask` + runner | 真实创建任务并跑完，`poiUpserted>0` |
| 9 | 可查看任务进度与失败原因 | 任务详情接口 + 页面 | 失败任务有 `errorSummary` 与失败类别 |
| 10 | 所有业务页面遵循当前城市上下文 | 8 页统一 `getCurrentCityKey()` + 切换清理 | 逐页切换后核对无旧城数据 |

---

## 8. 测试计划（16 类用例，真实运行）

行政区划导入 / adcode 唯一性 / 省市区级联 / 名称与拼音搜索 / 城市切换 / 地图定位 / 边界加载 / 数据集创建 / POI 隔离 / 候选隔离 / 历史迁移 / 任务创建 / 任务重试 / 完整度计算 / 空状态 / 多页面上下文一致性。

其中 13 项可在容器内脚本完成（tsx + 真实 DB），地图与页面交互 3 项用 HTTP + SSR 内容断言 + 真实接口调用；浏览器像素级验证标注为"未自动化"（延续 V2.2 的诚实口径）。

---

## 9. 风险清单

| # | 风险 | 影响 | 处置 |
|---|---|---|---|
| R1 | `cityKey` 值域从 `shenzhen` 改为 `440300` | Cookie 旧值、历史数据、测试断言、API 契约全部涉及 | 解析层兼容旧值；迁移精确 UPDATE；e2e 同时验证新旧两种入参 |
| R2 | 全量区县边界需 3615 次请求、40–60 MB | 配额浪费、DB 膨胀 | 省级预拉 + 市/区县按需；`pointCount` 超阈值时简化 |
| R3 | 港澳台：有区划但 POI/边界覆盖弱，`citycode` 为 1852/1853/1886 | 误称"已完整支持" | 入库但标 `dataConfidence=partial/unsupported` + `unsupportedReason`，界面明示；不纳入正式分析 |
| R4 | 直筒子市（东莞/中山/嘉峪关/儋州）无 district | 采集分片、区县选择器空态 | 建模容忍 district 缺失；采集按"市 × 类别 × 网格"；选择器给"该市不设区县"提示 |
| R5 | 单次三级全量 54 秒 / 472 KB | 放 HTTP 请求会超时 | 只走独立导入脚本；接口只做按 adcode 的增量与搜索 |
| R6 | 采集 runner 为进程内实现 | 重启中断 | 心跳 + `interrupted` 状态 + 断点续跑（`doneUnits` 不重做） |
| R7 | 高德配额未知 | 大批量采集可能被限流 | 任务级并发上限 + 请求间隔 + 失败退避 + 缓存优先；页面显示剩余额度估算（基于 `ApiCallLog` 计数，不虚构官方额度） |
| R8 | 边界渲染性能 | 省界 518 KB 多边形卡顿 | 只在当前层级绘制；缩放分级懒加载；必要时入库简化版 |
| R9 | V2.2 遗留：`Simulation`/`AgentToolCall` 无城市；空间分析不落库 | 无法回答"这次分析用的哪个城市的数据" | 本版补列 + `AnalysisRun` 表 |
| R10 | 验收标准第 7 条 vs 现有 `DEFAULT_CITY_KEY` 回落 | 静默用深圳数据 | 移除静默回落；改为"回退到明确可用状态 + 提示" |

---

## 10. V2.2 遗留问题评估（不擅自扩大范围）

| 项 | 对 V2.3 影响 | 本版处理 |
|---|---|---|
| 限流为进程内实现 | 无（单副本） | 记录，不改 |
| 无 Redis/队列 | 影响采集任务实现方式 | 用 DB 任务表替代（第 3.3 节） |
| `Score` 旧模型冗余 | 无 | 记录，不改 |
| `DecisionWorkbench` 冗余组件 | 无 | 记录，不改 |
| `/api/agent/run` 旧接口 | 需补城市字段 | 本版补齐 adcode |
| 枪数/功率数据缺失 | 影响评分口径，不影响城市体系 | 记录，不改 |
| 无 RBAC | 采集任务属管理员操作 | 沿用 `requireAdmin`，不引入 RBAC |

---

## 11. 需领导确认的三个决策点

1. **城市标识**：`cityKey` 值统一改为 6 位市级 adcode（推荐），还是保留 `shenzhen` 语义另加列？
2. **边界策略**：省级预拉入库 + 市/区县按需加载（推荐），还是全量预灌（多耗约 3615 次请求）？
3. **港澳台**：入库但标记"数据受限、不纳入正式分析"（推荐），还是完全排除在区划体系之外？

确认后按第 6 节顺序从第 2 步开始实施。每个阶段独立提交，阶段内先验证再进入下一步。
