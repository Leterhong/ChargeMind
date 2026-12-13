# ChargeMind V2.3 变更记录（全国城市体系建设）

> 版本：V2.3　基线：V2.2（commit `79a7177`）　日期：2026-12
> 提交序列：`08ddce7`（第 2 步）→ `56f700a`（第 3 步）→ `77a157d`（第 4 步）→ `0843227`（第 5 步）→ `94c7c9e`（第 6 步）→ `c9856b6`（第 7 步）→ `12df17b`（第 8 步）→ `3c5df24`（第 9 步）→ 第 10 步（测试/部署/验收，本次）

---

## 1. 数据模型（`prisma/schema.prisma` + 迁移 0004–0006）

| 新增模型 | 关键约束 | 作用 |
|---|---|---|
| `AdministrativeRegion` | `adcode` 主键；名称非唯一；`level/parentAdcode` 级联 | 全国 3638 条区划（国 1 / 省 34 / 市 390 / 区县 3213） |
| `RegionBoundary` | `adcode` 主键；polyline GCJ02 | 边界单独存表（省级单条 0.5 MB，不塞主表） |
| `CityDataset` | `@@unique(cityAdcode, businessType)` | 城市独立数据集，结构上禁止共享 |
| `CollectionTask` | 分片进度 + cursor + 心跳 + errorSummary | 可恢复、可重试的采集任务 |
| `AnalysisRun` | `cityAdcode + kind + datasetVersion` | 空间分析留痕 |

业务表补列：`Poi.datasetVersion/collectedFromTask`、`Candidate.districtAdcode`、
`Simulation.cityKey`、`AgentToolCall.cityKey`、`ApiCallLog.cityKey/taskId`。

`cityKey` 值域由 `shenzhen|chengdu|hangzhou` 精确迁移为 `440300|510100|330100`；
无法识别的值保持原样/NULL，不猜测、不删除（异常清单见 `verify-v23-migration.ts`）。

## 2. 城市上下文与选择器

- `src/lib/city.ts` 重写：adcode 权威、区县上溯、直辖市白名单归并、省级停止上溯、
  坐标归属 120 km 阈值、**取消静默回落深圳**。
- `src/lib/city-context.ts`：Cookie `cm_city` 归一为市级 adcode；
  V2.3 第 10 步补**存在性校验**——格式合法但库中不存在/已失效时回退默认城市并给出原因，
  不再让页面 500；删除未使用的 `resolveCityKeyFromCookie`（静默回落入口）。
- `src/components/layout/city-selector.tsx`：省→市→区级联、名称/拼音/首字母/adcode 搜索、
  最近使用、收藏、当前城市；挂到顶栏，删除 dashboard/选址页的重复下拉。
- `src/services/city-status.ts` / `page-data.ts`：区划未导入或城市码不存在时返回零数据状态 +
  修复指引（不 500），保证首次部署可用。

## 3. 全国地图与边界

- `services/amap-district.ts` + `services/region.ts`：district 接口封装、边界缓存、
  错误码透传；`/api/regions/boundary` 区分 `available=false`（上游无边界）与 `error`（请求失败）。
- `components/map/region-map.tsx` + `features/regions/region-explorer.tsx`：
  全国→省→市→区县下钻、面包屑、返回上级、按层级懒加载边界。
- **第 10 步修复**：选址工作台此前用 `config/cities.ts` 的 3 城查找中心，未命中回落到深圳，
  导致选其他城市时地图仍定位深圳、PlaceSearch 仍按"深圳"检索。
  现改为由服务端传入行政区划表中心与层级缩放（`cityCenter` / `cityZoom`），
  `CITIES` 仅保留"阶段0已验证焦点区"这一演示增强。

## 4. 城市数据集与采集

- `services/city-dataset.ts`：按库内真实数据统计 recordCount/candidatesCount/categoryCounts/
  sourceSummary/missingCategories/unknownCategories/completeness；状态机；
  `refreshDataset(force)` 支持采集结束时按事实重算（不再卡在 `collecting`）。
- 完整度口径修正：只统计注册表内 10 类，历史遗留类别（`industrial_park`/`metro_station`）
  单列 `unknownCategories` 如实标注、不删数据。
- `services/collection.ts`：
  - 网格（2500m）× 类别分片、分页、限频（约 3.8 QPS）、幂等 upsert、心跳；
  - **第 10 步修复/增强**：
    1. 重试语义拆分——`interrupted` 从游标续跑；`failed/partial/cancelled` 从 0 幂等重跑
       （失败单元可能分散在游标之前）；
    2. `attempts` 双计数修复（只由 processTask 入口 +1）；
    3. 失败明细与"网格估算"说明项在续跑/重试时**不再被覆盖丢失**；
    4. 取消生效：runner 每单元前检查 `cancelled`，不再把取消覆盖成成功；
    5. 网格计算失败（区划缺失）明确置 `failed`，不再永远卡 `running`；
    6. `districtAdcode` 必须属于该城市，禁止"按 A 城区县采集、标成 B 城"。
- `prisma/seed.ts`：**fresh install 真 bug 修复**——种子 `cityKey` 由旧键 `shenzhen`
  改为 `440300`，并为 7 条 POI 补 `cityKey`、供给快照补 `cityKey`。
  此前"先 seed 后迁移"被 0004 回填掩盖，新库先迁移后 seed 会导致所有 POI/候选查不到。

## 5. 业务数据城市关联与页面接入

- `Simulation.cityKey` 回填（由候选继承）；`AgentToolCall.cityKey`、`ApiCallLog.cityKey/taskId` 新记录写入。
- 覆盖/盲区/竞争/可达性写 `AnalysisRun`（不阻断分析）。
- 8 个业务页面统一 `getCurrentCityKey()`；新增 `CityDataNotice`：
  数据集未建立/不完整/受限时页面顶部明示"已暂停依赖缺失数据的正式分析"。
- **第 10 步修复**：Agent 此前从提示词匹配 3 个城市名，未命中回落深圳，且不读当前城市。
  现改为「当前城市 + 行政区划表」：
  - 默认分析当前城市；
  - 提示词点名其他城市 → 明确拒绝并提示先切换（不允许"页面成都、分析深圳"）；
  - 搜索不可用时降级锚点：库内匹配 > 已验证焦点区 > **城市行政区划中心点**（城市级精度并明确标注），
    不再因为"城市不在 3 城列表"直接终止。
- **第 10 步修复**：报告生成工具缺 `cityKey` 时不再默认深圳，改为从候选继承或直接报错。

## 6. 新增页面/接口

| 路由 | 说明 |
|---|---|
| `/cities` | 全国城市数据中心（概览 + 列表 + 行政区划地图） |
| `/cities/[adcode]` | 城市详情（边界、数据集、分类/来源、采集任务） |
| `GET /api/regions`、`GET /api/regions/boundary` | 区划查询与真实边界 |
| `POST/GET /api/city/switch` | 切换/查询当前城市（adcode 校验 + Cookie） |
| `GET/POST /api/city/datasets` | 全国概览 / 单城数据集 / 重算 |
| `GET/POST /api/collect/tasks`、`GET/POST/DELETE /api/collect/tasks/[id]` | 采集任务全生命周期 |

## 7. 工程与部署

- `package.json` 新增 `db:seed:regions`、`verify:regions|datasets|migration|collect`、`test:unit|e2e`。
- `prisma/region-count.ts` + `docker-entrypoint.sh`：首次启动检测区划表为空时自动导入
  （仅需 1 次上游调用），已有数据则跳过。
- Dockerfile 已含 `--include=dev`（构建期需要 typescript/tailwind，运行期需要 tsx 跑 seed/脚本）。

## 8. 测试与文档

- 新增/更新：`scripts/verify-v23-region.ts`（24）、`verify-v23-dataset.ts`（10）、
  `verify-v23-migration.ts`（统计 + 4 项一致性断言）、`verify-v23-collect.ts`（采集/失败/重试）。
- `scripts/e2e-tests.mjs` 新增 V2.3 段：8 页面 200、全国城市页内容、成都无深圳残留、
  地图中心取自行政区划表、无效 Cookie 回退、Agent 拒绝跨城任务。
- 新增文档：`v23-api-changes.md`、`v23-deploy.md`、`v23-changeset.md`、`v23-test-report.md`、
  `v23-acceptance-report.md`；README 升级到 V2.3。

## 9. 第 10 步验收补充（2026-12-13，真实浏览器操作后发现）

自动化脚本全绿之后，用 ego-lite（Chromium）真实操作线上站点，又修了 7 个只有人点才会暴露的问题：

| # | 问题 | 修复 |
|---|---|---|
| 13 | 最近使用/收藏只显示 adcode；收藏重开后消失（依赖已加载列表） | 存 `{code,name}`；收藏不依赖列表；省份行不可收藏 |
| 14 | 台湾 20 市被当成普通可选城市，可被选为分析城市 | 港澳台 71/81/82 前缀继承 `partial`；选择器/数据集/切换/采集全部拦截（可分析城市 389→369） |
| 15 | 城市详情地图只画出一个小岛，主体边界丢失、缩放错误 | 多段 polyline 每段一个 Polygon，并对全部多边形 `setFitView` |
| 16 | 区划地图下钻后侧栏永久"加载中"，城市列表不出现 | 列表与边界拆成独立防竞态序号（`listSeqRef` / `boundarySeqRef`） |
| 17 | 采集只有 API，没有管理界面（无法创建/看失败原因/重试） | 新增 `features/cities/collection-panel.tsx`，挂到城市详情页 |
| 18 | 采集跨城区县/受限城市返回 500，区县不校验归属 | 服务层校验归属，统一 422；重试成功任务也 422 |
| 19 | "失效行政区划标记"只有字段没有实现 | 导入时把上游已消失的旧码置 `enabled=false + deprecatedAt`（不删除），输出 `deprecated` 统计 |

新增/变更文件：

- `src/components/layout/city-selector.tsx`（最近/收藏条目化、省份不可收藏、打开清空提示）
- `src/lib/city.ts`（`LIMITED_ADCODE_PREFIXES` / `isLimitedAdcode` / 受限继承 / 坐标中心排除）
- `src/lib/region-pinyin.ts`（拼音逻辑抽出，seed 与验收脚本共用）
- `src/services/region.ts`（导入失效标记、选择器搜索过滤受限、`deprecated` 统计）
- `src/services/city-dataset.ts` / `src/lib/city-context.ts` / `src/app/api/city/switch/route.ts`（369 与受限拦截）
- `src/services/collection.ts`（422 校验、重试接口 422、取消生效、`attempts` 单计数、失败明细保留）
- `src/components/map/region-map.tsx`（多段边界 + 自适应缩放）
- `src/features/regions/region-explorer.tsx`（列表/边界独立防竞态）
- `src/features/cities/collection-panel.tsx`（采集管理 UI，新增）
- `scripts/verify-v23-region-update.ts`（新增，12 项）
- `docs/assets/v23/*.png`（7 张真实浏览器验收截图）
- 文档与脚本数字同步（389→369、e2e 40、region 26、dataset 10、region-update 12）。
