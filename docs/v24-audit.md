# ChargeMind V2.4 开发审计报告（统一空间智能分析引擎）

> 审计日期：2026-12-13　审计对象：V2.3（`5a68a95`）实际代码与线上库（`43.164.0.215`，`chargemind-web-1`）
> 原则：先读代码再下结论；所有计数/行为均来自实际文件与真实运行，未凭记忆。

---

## 1. 结论速览

| 维度 | 现状 | V2.4 需要补的量 |
|---|---|---|
| 空间基础 | 只有一处 `haversineM`（`services/scoring.ts`）+ 城市坐标归属的私有实现；坐标全部按 GCJ02 使用，**没有坐标系抽象** | 统一 `spatial-engine/geo`：坐标系枚举、GCJ02/WGS84/BD09 转换、合法性校验、点/边界关系、网格索引 |
| 覆盖分析 | `coverageAnalysis` 固定 800 m 阈值、O(格网×站点) 全量循环；无并集/重叠面积 | 多半径、并集覆盖、重叠格网、未覆盖格网、面积估算（格网采样，非圆面积相加） |
| 盲区 | `coverageBlindspots` 支持 500/1000/3000 三档，仅按"离最近站距离"排序 | 潜力分级（需求代理 × 覆盖缺口 × 数据完整度）、可配置规则、数据不足单列 |
| 密度 | 无。商圈分析只做分类计数（`business-analysis`） | 网格密度、多网格尺寸、热点排序、类别权重、来源/更新时间 |
| 竞争 | `competitionDistance` 只做候选↔站点距离；`competitor-analysis` 是候选×站点矩阵 | 半径内数量/密度/重叠、竞争密集区、与需求 POI 的空间关系，并声明"仅空间分布" |
| 机会评分 | 无 | 需求代理/供给/竞争/覆盖缺口/数据完整度加权评分 + 置信度 + 公式与风险提示 |
| 任务与缓存 | 只有 `CollectionTask`（采集专用）；`AnalysisRun` 只留痕不存结果 | 通用 `SpatialAnalysisTask`/`SpatialAnalysisResult`，缓存键含城市+数据指纹+参数+算法版本 |
| 数据库 | 无 PostGIS（迁移中无 `CREATE EXTENSION postgis`/geometry 列），POI 有 `cityKey/category` 索引 | 新增 3 张空间分析表；不假设 PostGIS，继续用 PG + 应用层网格计算 |
| API | `/api/spatial/{nearby,coverage,competition,search}` 分散且口径不一 | 统一 `/api/spatial/analysis|tasks|results|export`，旧接口保留兼容 |
| UI | 选址地图（AmapView）支持 POI/候选/圆/覆盖格网；竞品页有盲区面板 | 在 `/competitor-analysis` 扩展统一工作台（控制区/图层/结果），不新建重复页面 |
| 安全配置 | 设置页**明文回显** JSAPI Key 与 securityJsCode | 接口只返回脱敏 hint；页面只显示"已配置" |

---

## 2. 已有能力（可复用，不重写）

| 能力 | 位置 | 说明 |
|---|---|---|
| 球面距离 | `services/scoring.ts:haversineM` | 已用 6371008.8 m 半径，算法正确；V2.4 收口到引擎并保留 re-export |
| 城市上下文 | `lib/city-context.ts`、`lib/city.ts` | Cookie `cm_city` = 市级 adcode；`resolveCity` 全国可用；港澳台受限继承 |
| 城市数据集 | `services/city-dataset.ts` | `recordCount/categoryCounts/sourceSummary/lastCollectedAt`，可作为**数据指纹** |
| 分析留痕 | `AnalysisRun` | 已有 cityAdcode/datasetVersion/params/summary，可继续写入 |
| 采集任务范式 | `services/collection.ts` | DB 任务表 + 进程内 runner + 心跳 + 取消 + 重试；V2.4 复用同一模式 |
| 地图组件 | `components/map/amap-view.tsx` | 已支持 markers/圆/覆盖格网/路线/定位；只需新增"任意色阶格网"图层 |
| 旧覆盖/盲区 | `services/spatial-analysis.ts` | 结果结构（cells/rings/meta/limitations）可被新引擎兼容输出 |
| 边界数据 | `RegionBoundary` + `/api/regions/boundary` | 可用于计算城市分析范围（bbox），避免"矩形硬编码" |

---

## 3. 已发现的问题（V2.4 必须处理）

| # | 问题 | 证据 | 影响 |
|---|---|---|---|
| A1 | 固定 800 m 覆盖阈值写死 | `spatial-analysis.ts:269` | 无法按 500/800/1000/2000/3000 多口径比较 |
| A2 | O(格网×站点) 全量距离循环 | `coverageAnalysis` 每格 `Math.min(...comps.map(...))` | 深圳 4514 站 × 777 格 ≈ 350 万次/次分析；放大到网格 250 m 会卡住 |
| A3 | 没有覆盖并集/重叠概念 | 仅统计"最近距离 ≤ 阈值" | 无法回答"两个站覆盖圈重叠多少、实际新增覆盖多少" |
| A4 | 距离实现重复 | `scoring.ts` 与 `lib/city.ts` 各一份 haversine | 口径漂移风险 |
| A5 | 无坐标系抽象 | 全库默认 GCJ02，但没有任何显式校验/转换 | 外部 WGS84/BD09 数据一旦接入就会悄悄偏 500 m+ |
| A6 | 盲区无潜力分级 | `coverageBlindspots` 只按 `gapScore` 排序 | 无法区分"偏远无人区"与"高需求但没桩" |
| A7 | 密度/热点缺失 | 商圈分析只有分类计数 | 无法做网格化需求代理 |
| A8 | 竞争只有距离 | `competitionDistance`、竞品矩阵 | "最近站数量"容易被误读为竞争强度 |
| A9 | 无机会评分 | 不存在 | V2.4 重点功能缺失 |
| A10 | 无分析结果缓存/任务 | `AnalysisRun` 只记摘要 | 重复分析浪费算力；大范围分析无法异步/取消 |
| A11 | 无导出 | 无 | 盲区/机会结果无法交付给业务方 |
| A12 | 设置页回显密钥 | 截图 + `api/settings/amap` GET 返回明文 | 安全与合规问题 |

---

## 4. 数据与性能约束（实测）

- 深圳库内真实 POI：**4514**（`charging_station 4512`，含 2 条遗留类别），来自 `amap_cache/amap_webservice`。
- 城市边界 bbox 下 500 m 格网约 **600–800 格**；250 m 约 **2400–3200 格**（按深圳 bbox 估算）。
- 若直接用 O(格网×站点)：250 m + 4514 站 ≈ **1000 万+ 次**距离计算，单请求不可接受。
- **方案**：均匀网格空间索引（把站点按 ~500 m 桶分组，查询时只看 3×3 桶），把每次最近邻查询降到常数级；
  纯应用层实现，不引入 PostGIS（库内未安装，且当前数据量不需要）。
- 高德配额：POI 查询约 100 次/日即触发 `10045`；V2.4 分析全部基于**库内已采集数据**，不再额外消耗配额。

---

## 5. 计划修改/新增文件

```
src/lib/spatial-engine/
  geo.ts           坐标系、校验、距离、方位、点面关系、bbox、网格索引
  grid.ts          网格生成（按城市 bbox / 中心半径）、格网面积
  coverage.ts      多半径覆盖、并集/重叠/未覆盖、设施级统计
  density.ts       分类密度、加权需求代理、热点排序
  competition.ts   半径竞争统计、密度、重叠、候选↔设施关系
  blindspots.ts    盲区识别 + 潜力分级（可配置规则）
  opportunity.ts   机会评分（权重/缺失数据/置信度/公式）
  config.ts        默认参数、权重、算法版本
  types.ts         公共类型
  index.ts         统一出口
prisma/schema.prisma + migrations/0007_v24_spatial/
  SpatialAnalysisTask / SpatialAnalysisResult / SpatialOpportunityArea
src/services/spatial-engine-service.ts
  城市数据装载、数据指纹、缓存、任务 runner、结果落库
src/app/api/spatial/analysis/route.ts       同步分析（带缓存）
src/app/api/spatial/tasks/route.ts、[id]/route.ts
src/app/api/spatial/results/[id]/route.ts
src/app/api/spatial/export/route.ts
src/features/spatial/spatial-workbench.tsx  工作台（挂到 /competitor-analysis）
src/components/map/amap-view.tsx            新增 spatialCells 色阶格网图层
scripts/spatial-engine-tests.ts             算法单测（真实运行）
scripts/verify-v24-api.ts                   API/缓存/隔离验收
docs/v24-*.md                               审计/算法/API/测试/验收
```

**说明**：`/site-selection` 继续承担"选点/评分"工作台；V2.4 的统一空间分析工作台扩展在
`/competitor-analysis`（该页已有竞争矩阵与盲区面板），不新建重复页面。

---

## 6. 风险与处置

| 风险 | 处置 |
|---|---|
| 网格采样面积是近似值 | 明确标注"格网采样估算，cell 越小越准"，不宣称等于真实圆面积 |
| POI 密度 ≠ 充电需求 | 所有输出字段命名 `demandProxy`，并在 UI/导出中固定展示 limitations |
| 数据不足城市产生假高分 | 完整度门控：低于阈值 → `evaluable=false`，不进排名 |
| 缓存脏读 | 缓存键含 `dataFingerprint`（datasetId/recordCount/lastCollectedAt）+ 算法版本 + 参数哈希 |
| 大网格阻塞 | 网格索引 + 上限（城市级 250 m 最多 4000 格）+ 任务模式 |
| 旧接口破坏 | `/api/spatial/coverage|competition|nearby` 保留，内部逐步切到引擎 |
