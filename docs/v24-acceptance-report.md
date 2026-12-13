# ChargeMind V2.4 验收报告（统一空间智能分析引擎）

> 验收日期：2026-12-13　版本：V2.4　基线：V2.3（`5a68a95`）
> 代码：`47fd6c5`/`90d36cc`/（边界绘制修复）等提交；部署：`http://43.164.0.215:8080`（容器 `chargemind-web-1`）
> 验收方式：算法单测 + 服务层真实查库 + HTTP API + **真实浏览器操作**（ego-lite / Chromium）+ 真实数据回填
> 状态标记：✅已开发并验证 / 🟡已开发待验证 / ⛔未完成 / 🔒受第三方限制

---

## 1. 本版本完成的功能

| 功能 | 状态 | 说明 |
|---|---|---|
| 空间基础计算 | ✅ | 坐标系（GCJ02/WGS84/BD09）识别与转换、合法性校验、haversine、点面关系、bbox、均匀网格索引 |
| 多半径覆盖 | ✅ | 500/800/1000/2000/3000（可自定义），并集覆盖、重叠格网、未覆盖格网、面积估算 |
| POI 密度 | ✅ | 9 类需求 POI 加权密度、250/500/1000 网格、热点排序、分类统计、来源/时间 |
| 竞争分析 | ✅ | 多半径设施数、密度、最近设施、覆盖重叠采样；固定输出"仅空间分布"限制 |
| 服务盲区 | ✅ | 半径可配、潜力分级（高/中/低/数据不足）、原因与配置随结果返回 |
| 投资机会 | ✅ | 需求/供给缺口/竞争/完整度加权评分、A/B/C 分级、置信度、公式、风险与不可评估清单 |
| 缓存与任务 | ✅ | 数据指纹 + 参数 + 算法版本缓存；异步任务（去重/取消/重试/结果落库） |
| 导出 | ✅ | CSV（BOM + 口径注释）/ GeoJSON（含 limitations） |
| 工作台 UI | ✅ | 在 `/competitor-analysis` 扩展：五类分析切换、半径/网格、地图色阶格网、结果表、图例、加载/错误/空态、导出；**浏览器实测五类分析均可渲染** |
| 设置页密钥脱敏 | ✅ | 接口只返回 `configured + 脱敏 hint`；页面只显示"已配置（Key 2d43…2974）"，输入框为空；显式保存/清除；**浏览器实测** |
| 需求数据准备 | ✅ | `backfill-demand-pois.ts` 从**已缓存真实高德响应**回填需求 POI（不发新请求） |
| 测试 | ✅ | 算法 19/19、服务层 11/11、API 19/19（本地 + 服务器） |

---

## 2. 新增/修改文件

**新增（引擎）**：`src/lib/spatial-engine/{types,geo,grid,config,coverage,density,competition,blindspots,opportunity,index}.ts`

**新增（服务/接口）**：`src/services/spatial-engine-service.ts`、`src/lib/spatial-api-helpers.ts`、
`src/app/api/spatial/{analysis,tasks,tasks/[id],results/[id],export,opportunities}/route.ts`

**新增（UI/脚本/文档）**：`src/features/spatial/spatial-workbench.tsx`、
`scripts/{spatial-engine-tests,verify-v24-engine,verify-v24-api,backfill-demand-pois}.ts`、
`docs/{v24-audit,v24-spatial-engine,v24-acceptance-report}.md`

**修改**：`prisma/schema.prisma`（3 张表）、`prisma/migrations/0007_v24_spatial/`、
`src/components/map/amap-view.tsx`（spatialCells 图层 + Polygon 格网）、
`src/app/competitor-analysis/page.tsx`（工作台 + 矩阵限量渲染）、
`src/app/api/settings/amap/route.ts` + `src/features/settings/amap-jsapi-card.tsx`（密钥脱敏）、
`src/services/city-dataset.ts`（DatasetStats.datasetVersion）、`package.json`、`README.md`。

---

## 3. 数据库变更（迁移 `0007_v24_spatial`）

| 表 | 用途 | 关键字段/索引 |
|---|---|---|
| `SpatialAnalysisTask` | 异步分析任务 | cityAdcode/kind/params/status/progress/cacheKey/dataFingerprint/resultId/error；索引 (cityAdcode,kind)、status、cacheKey |
| `SpatialAnalysisResult` | 分析结果与缓存 | `cacheKey UNIQUE`、result JSONB、completeness、algorithmVersion、dataFingerprint；索引 (cityAdcode,kind)、createdAt |
| `SpatialOpportunityArea` | 机会区域物化 | resultId、centerLng/Lat、score/grade/confidence、metrics/reasons/risks；索引 resultId、(cityAdcode,grade) |

未引入 PostGIS（库内未安装，迁移中无 geometry）；采用 **PG + 应用层网格索引**，符合"不假设 PostGIS 存在"的要求。

---

## 4. 新增 API（统一错误格式，全部需管理员登录）

| 方法/路径 | 说明 |
|---|---|
| `GET /api/spatial/analysis` | 同步分析（kind=coverage/density/competition/blindspots/opportunity，带缓存） |
| `POST /api/spatial/tasks` | 创建异步任务（同缓存键排队/运行任务复用） |
| `GET /api/spatial/tasks`、`GET/POST/DELETE /api/spatial/tasks/{id}` | 列表 / 详情 / 重试 / 取消 |
| `GET /api/spatial/results/{id}` | 结果详情（payload 平铺） |
| `GET /api/spatial/export?resultId=&format=csv\|geojson` | 导出 |
| `GET /api/spatial/opportunities` | 最近一次机会结果（含落库区域） |

城市权限：所有接口只允许当前城市；传入其他 `cityAdcode` → **403**（实测）。参数非法 422、不存在 404、未登录 401。

---

## 5. 空间算法说明

详见 `docs/v24-spatial-engine.md`。要点：

- 覆盖是**并集**（格网中心到最近设施 ≤ 半径），面积为格网采样估算，**不是圆面积相加**；
- 密度是**需求代理**（9 类权重），`demandIndex` 仅在本次分析内可比；
- 竞争只反映空间分布（无枪数/功率/价格/运营）；
- 盲区"数据不足"优先：完整度 <30% 或格网无需求数据 → 不评潜力；
- 机会评分缺失数据不按 0 计、完整度不足不参与排名。

---

## 6. 评分公式与权重

```
score = 100 × (0.35·demandScore + 0.30·supplyGapScore + 0.20·competitionScore + 0.15·completenessScore)
```

| 指标 | 计算 |
|---|---|
| demandScore | demandProxy / 本次最大 × 100 |
| supplyGapScore | `min(100, nearest / R × 100)`（越近缺口越小；无站 → 100） |
| competitionScore | (1 − min(1, 半径内站数/8)) × 100 |
| completenessScore | 城市数据完整度 × 100 |

等级 A ≥70 / B ≥50 / C <50；置信度 high ≥80% / medium ≥50% / low；权重可通过 API 覆盖（自动归一）。

---

## 7. 真实数据来源

| 数据 | 来源 | 规模（服务器） |
|---|---|---|
| 充电设施 | 库内 `Poi`（amap_webservice / amap_cache） | **4972** 个充电站 |
| 需求 POI | 从**已缓存的高德真实响应**回填（`amap_cache`） | **2037** 条（住宅 371 / 办公 550 / 商业 65 / 交通 32 / 停车 322 / 消费 498 / 教育 117 / 运动 82） |
| 城市边界 | `RegionBoundary`（高德 district，GCJ02） | 深圳 3,796 点 |
| 数据集版本 | `CityDataset`（recordCount/完整度/最后采集） | 深圳 7011 POI / 完整度 90% |

**分析过程不调用高德、不消耗配额**；需求回填只读取已缓存响应，未虚构数据。

---

## 8. 测试执行结果（真实运行）

| 套件 | 本地 | 服务器 | 说明 |
|---|---|---|---|
| TypeScript | **0 错误** | — | src + scripts |
| 生产构建 | **成功** | **成功** | `npm run build` / Docker |
| 算法单测 `spatial-engine-tests` | **19/19** | **19/19** | 坐标系往返/距离/点面/格网索引/覆盖并集/密度/竞争/盲区分级/机会评分/参数归一 |
| 服务层 `verify-v24-engine` | **11/11** | **11/11** | 五类分析/缓存命中/force/数据变化失效/城市隔离/受限城市/参数 |
| API `verify-v24-api` | **19/19** | **19/19** | 鉴权/越权/五类/缓存/导出/任务/无数据城市/机会接口/设置脱敏 |
| V2.3 回归 e2e | 40/40 | **40/40** | 页面/城市隔离/Agent/限流（V2.4 部署后复跑） |
| 浏览器 | 设置脱敏 ✅、工作台五类分析 ✅ | 同上 | 真实 Chromium 操作线上站点 |

关键真实数字（服务器）：覆盖 4972 站、1km 覆盖率 16%、重叠格 1112；密度 2037 条需求 POI、20 热点；机会 20 个（A 级存在）、不可评估 50；竞争 1km 58 站；盲区 6508 个（当前需求数据集中在已覆盖区，故高/中/低为 0，全部标"数据不足"——按规则不硬评）。

**验收期间发现并修复的真实缺陷**：

1. JSAPI `AMap.Rectangle` 在绘制格网时抛 `Invalid Object: LngLat(lng, NaN)` 导致整页崩溃 → 改为 `AMap.Polygon` 四角格网；
2. 竞品矩阵全量渲染 4972×14 ≈ 7 万单元格导致页面卡顿/AX 超时 → 矩阵限量 40 行，全量交给工作台聚合；
3. 设置页明文回显 JSAPI Key/securityCode → 接口脱敏 + 页面只显示"已配置 + hint"；
4. 缓存键未包含网格上限，配置变更后仍命中旧结果 → 纳入 `gridLimit`；
5. `results/{id}` 返回结构与 `analysis` 不一致 → 统一平铺 payload；
6. **最终独立验收发现 P0**：供给缺口公式方向写反（越近缺口越大）→ 已改为 `min(100, nearest/R×100)`，并补方向性回归测试；
7. **最终独立验收发现 P1**：4974 条 POI 缺 adcode、7 条跨市界站点被记到深圳 → 新增 `repair-poi-attribution.ts` 从缓存响应反查补齐/纠正，已执行（adcode 空值 0、7 条迁回广州/珠海）。

### 浏览器实测（ego-lite / Chromium，线上站点）

| 操作 | 结果 | 截图 |
|---|---|---|
| 打开 `/settings` | 只显示"已配置（Key 2d43…2974 · 安全密钥 0a79…4259）"，输入框为空，页面文本无完整 Key | `assets/v24/01-settings-masked.png` |
| `/competitor-analysis` 自动覆盖分析 | 4972 站 / 数据完整度 90% / 格网 67×116·781m；城市无数据时显示 0 与提示 | — |
| 切换"投资机会" | 20 个可评估机会（A/B/C 级、置信度、指标拆解、理由），50 个不可评估单列；地图显示 A/B/C 色块 | `assets/v24/02-opportunity.png` |
| 切换"需求密度" | 热点表 + 地图色阶格网（2037 条需求 POI） | `assets/v24/03-density.png` |
| 切换"服务盲区" | 分级徽标 + 盲区表 + 地图（当前需求数据集中在已覆盖区，高/中/低为 0，全部标数据不足） | `assets/v24/04-blindspots.png` |
| 城市切换 | 切杭州后工作台显示 0 完整度/0 设施（不借用深圳数据），切回深圳恢复 | — |

![设置页密钥脱敏](assets/v24/01-settings-masked.png)
![投资机会工作台](assets/v24/02-opportunity.png)

---

## 9. 未完成事项

| 项 | 状态 | 说明 |
|---|---|---|
| PostGIS 空间数据库 | ⛔ | 当前数据量下用应用层网格索引即可；如数据量再升一个量级再评估 |
| 行政区级机会归属（districtAdcode） | 🟡 | 机会区域当前只到 city + 格网；区县归属需点面匹配（边界按需加载，未做） |
| 任务取消的"计算中"中断 | 🟡 | 单次分析是同步 CPU，取消在计算前后生效，无法中途打断 |
| 插值热力图（连续色阶） | 🟡 | 当前是格网色阶（choropleth），未接 AMap.HeatMap 插件 |
| 分析结果 TTL 清理 | ⛔ | 结果按 cacheKey 永久保留（可追溯），未做定期清理 |
| 多副本任务 worker | ⛔ | 进程内 runner（与采集任务一致），多副本需拆 worker |

## 10. 第三方 API / 数据限制

- 高德 POI 配额：新增需求数据只能靠已缓存响应回填；进一步扩大需求 POI 覆盖需配额充足时采集（🔒）。
- 高德 JSAPI Key 为前端公开类型；密钥已不再在设置页回显，但地图渲染仍需要它（🔒）。
- 无车辆流量、充电订单、人口、枪数/功率/价格/运营数据 → 需求/竞争/机会均为**空间代理指标**（🔒）。

## 11. 性能与安全风险

- 城市级 500m 格网约 1.9 万格，超过上限自动放大到 ~781m（7772 格）；结果中返回实际 cellM，前端标注。
- 网格索引把 O(格数×设施数) 降到局部查询；服务器 4972 站 × 7772 格分析在秒级完成。
- 导出大结果（密度全量）可能较大；当前 CSV 限制密度导出前 2000 个非空格。
- 缓存表会持续增长，需要后续 TTL/归档策略。
- 城市越权已用 403 拦截；API 不返回任何密钥；设置页脱敏。

## 12. V2.5 建议

1. 需求 POI 覆盖扩面（按城市/区县批量采集 + 配额调度），让盲区潜力分级真正产生高/中/低；
2. 接入区县边界做点面归属，机会区域落到区县/街道；
3. 引入 AMap.HeatMap 或服务端栅格化，提供连续热力图；
4. 结果 TTL + 归档表；把同步分析改为队列 worker，支持多副本；
5. 机会区域支持"人工复核状态"（待考察/已否决/已立项），形成选址闭环；
6. 若接入订单/车流/人口数据，另建 `demand_real` 指标，与当前代理指标严格区分。
