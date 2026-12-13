# ChargeMind V2.4 最终验收报告（独立复核）

> 验收时间：2026-12-13　验收对象：V2.4（`a79cb95` + 本次验收修复提交）
> 环境：本地 Windows + PostgreSQL 17.10（端口 55432）；线上 `http://43.164.0.215:8080`（Docker，容器 `chargemind-web-1` / `chargemind-db-1`）
> 方式：读源码 + 真实查库 SQL + HTTP API + 独立算法交叉验证 + 真实 Chromium 操作；**未使用模拟数据冒充真实结果**。
> 结论标记：**A 已开发且测试通过 / B 已开发但未验证 / C 测试失败 / D 尚未开发 / E 受第三方限制**

---

## 0. 最终结论（先说结果）

**ChargeMind V2.4 达到"可交付"标准，但只能判定为「有条件通过」，尚未达到"无条件正式验收"。**

- 核心引擎、缓存、API、导出、迁移、页面均**真实运行通过**；
- 本次独立验收**发现并修复了 3 个真实缺陷**（1 个 P0 评分方向错误、1 个 P1 数据归属缺口、1 个 P1 重任务阻塞事件循环），修复后已重新验证；
- 仍有 **3 项 B 类（已开发但未充分验证）** 和若干 D/E 类限制，详见第 8 节；
- **必须修复后再申请"无条件验收"的问题见第 9 节**。

---

## 1. 此前声称完成的 8 项任务逐项核实

| # | 任务 | 代码文件 | 核心实现 | 实际测试命令 | 结果 | 判定 | 尚存问题 |
|---|---|---|---|---|---|---|---|
| 1 | 空间基础计算 | `src/lib/spatial-engine/geo.ts`、`config.ts` | GCJ02/WGS84/BD09 转换、校验、haversine、点面关系、bbox、`PointIndex` 均匀网格索引 | `npx tsx scripts/spatial-engine-tests.ts`；独立脚本 `independent-checks.mts` | 19/19；标准向量误差 <1e-8，往返 0.00m，京沪距离 1067.3km | **A** | 未引入 PostGIS/geometry（D 类，非本版要求） |
| 2 | 多半径覆盖 | `coverage.ts` | 并集覆盖（最近站 ≤ 半径）、重叠（≥2 站）、未覆盖、面积=格网数×cell²、主导覆盖设施 | 同上 + `verify-v24-engine.ts` | 并集面积与解析值差 **1.3%**；重叠 0.215km²；服务器 4972 站 / 1km 覆盖 16% | **A** | 面积为格网采样近似；`facilityCoverage` 是"主导覆盖格网数"口径 |
| 3 | POI 密度 | `density.ts` | 9 类需求权重、格网聚合、demandProxy/demandIndex、热点排序 | 同上 + API | 2037 条需求 POI / 20 热点；分类计数与权重可复算 | **A** | 需求代理指标，非真实需求；空间偏置（见第 3 节） |
| 4 | 竞争分析 | `competition.ts` | 各半径数量/密度、最近 5 站、覆盖重叠采样 | 同上 | 1km 58 站；密度与重叠比例在 0~1 | **A** | 无枪数/功率/价格/运营，仅空间分布（E 类数据限制） |
| 5 | 服务盲区 | `blindspots.ts` | 盲区判定、潜力分级（高/中/低/数据不足）、分位阈值 | `spatial-engine-tests`（受控用例） | 受控用例分级正确；**真实数据 6508 个盲区全部"数据不足"（高/中/低=0）** | **A（算法）/ B（真实分级）** | 需求 POI 空间覆盖不足，真实数据无法展示高/中/低 |
| 6 | 投资机会评分 | `opportunity.ts` | 需求/供给缺口/竞争/完整度加权、A/B/C、置信度、公式、不可评估清单 | 独立复算 + API + 浏览器 | 复算 66.1 vs 66.0；真实 Top1 = B 级 51.6（最近站 104m，缺口 10/100） | **A（修复后）** | 本轮发现 **P0 供给缺口方向写反**，已修复并复测 |
| 7 | 缓存与任务 | `spatial-engine-service.ts`、迁移 0007 | cacheKey（版本+网格上限+城市+参数+数据指纹）唯一、upsert、任务表、去重/取消/重试 | `verify-v24-engine`、API 套件、专项脚本 | 同参命中同 id；异参新 id；数据变化新 key；并发重复提交同 id；失败任务重试成功 | **A（缓存/去重/重试）** | **取消仅验证了终态拒绝**，运行中取消未观测到（B） |
| 8 | 导出 | `export/route.ts`、service | CSV（BOM+口径注释）、GeoJSON（properties.limitations） | API 套件（读原始字节） | CSV BOM `EF BB BF`、含 `radiusM/口径`；GeoJSON `FeatureCollection` + limitations；不存在 id 404 | **A** | 密度 CSV 限 2000 非空格（防超大响应） |

---

## 2. 13 项重点验证（逐条实测）

| # | 验证项 | 实测方法与结果 | 判定 |
|---|---|---|---|
| 1 | 坐标转换 | 标准向量 `eviltransform`：WGS84(31.1774276,121.5272106) → GCJ02(31.1753039836,121.5315418592)，**误差 <1e-8**；天安门 WGS84→GCJ02 偏移 179.4m（方向合理）；GCJ02→WGS84 往返 **0.00m**；BD09 往返 <1e-5° | **A** |
| 2 | Haversine | 1° 纬度 = 111,195m（解析 111,194.9）；北京—上海 **1067.3km**（公开值约 1067km，+0.03%） | **A** |
| 3 | 覆盖并集/重叠/未覆盖 | 两站 600m、半径 500m：解析并集 1.347km² vs 引擎格网 1.365km²（**差 1.3%**）；重叠 0.215km²；并集 < 两圆简单相加；未覆盖 = 总格−覆盖格（恒等） | **A** |
| 4 | 网格密度 | 服务器 2037 条需求 POI、20 热点；分类计数与加权可复算；空网格 demandProxy=0；9 类权重与寄存器一致 | **A** |
| 5 | 竞争/盲区分级 | 竞争：1km 58 站、密度>0、重叠比例 0~1；盲区：受控用例可产出高/中/低/数据不足；**真实数据全为数据不足**（无需求格网被判低潜力的规则生效） | **A/B** |
| 6 | 机会评分与解释 | 用返回的 metrics 独立复算 score（66.1 vs 66.0，分项四舍五入内）；每条含 4 条理由、3 条风险、公式与权重；真实 Top1 B 51.6、缺口 10/100（方向正确） | **A** |
| 7 | 低完整度拒绝高置信度 | 切成成都（完整度 0%）：机会 `areas=0`、全部 `notEvaluable`；受控用例完整度 0.1 → 0 机会区域；盲区低完整度全部 insufficient | **A** |
| 8 | 多城市隔离 | 成都 POI 0、候选 0、机会 0；跨城评分 422；跨城结果读取/导出 **403**；数据修复后广州 5 / 珠海 2 / 深圳 7011 | **A** |
| 9 | 缓存唯一与失效 | DB 有 `SpatialAnalysisResult_cacheKey_key` 唯一索引；同参第二次 `cached=true` 同 id；异参新 id；新增 POI 后缓存键变化（service 测试）；force 更新同一条 | **A** |
| 10 | 后台任务重复/取消/重试 | 并发两次 POST → **同 id**；失败任务重试 → queued→succeeded（含 resultId）；**取消**：对 succeeded 返回 422；重任务 1.8s 内完成，**运行中取消未观测到** | **A（去重/重试）/ B（取消）** |
| 11 | API 权限与 403 | 未登录 401；非法 kind 422；`cityAdcode=510100` 而当前深圳 → **403**；任务越权创建 403；跨城结果读/导出 403 | **A** |
| 12 | CSV/GeoJSON | 原始字节校验 BOM；CSV 含口径注释与半径表；GeoJSON `FeatureCollection` + limitations；不存在的 resultId 404 | **A** |
| 13 | 地图/切城/空态/错误态 | 浏览器：机会/密度/盲区分析均渲染地图色阶格网；切成都后工作台显示 0 完整度/0 设施；错误态（API 422）由统一错误提示承载，但浏览器未实际触发 | **A（地图/切城/空态）/ B（错误态）** |

---

## 3. 2037 条需求 POI 专项审计（真实 SQL）

| 审计项 | 结果 |
|---|---|
| 数量与来源 | 需求 POI **2039** = `amap_cache` **2037** + `stage0_verified_sample` 2（industrial_park/metro_station）；`source=amap_cache` 的 `collectedAt` 分布在 **2026-12-12 14:59–17:32（北京时）**，即缓存抓取时间，不是回填时间 |
| 是否真的来自缓存 | 用 SQL 展开 `PoiQueryCache.payload->'pois'` 取 id 集合：2039 条需求 POI 中 **2038 条命中缓存 id**；未命中的 1 条为 stage0 人工样本。**2037 条 amap_cache 全部可追溯到缓存响应** |
| 城市归属 | 全部 `cityKey=440300`；`adcode` 前缀均为 `4403`（深圳）；修复前有 7 条跨市界站点（广州南沙 5 / 珠海 2）被记为深圳，已用缓存 `cityname/adname` 纠正（现深圳 7011、广州 5、珠海 2，越界 0） |
| 类别 | office 550 / consumption 498 / residential 371 / parking 322 / education 117 / sports 82 / mall 65 / transit_hub 32；抽样 typecode 与注册表逐码一致（120201/050100/120300/150900/141200/080100/060100/150200） |
| 坐标合法性 | 全库 `invalid=0`；修复后深圳无 bbox 外记录（修复前 7 条）；无 NaN/越界 |
| 重复 | `id` 主键无重复；**name+5 位坐标重复 7 组（14 条）**，均为充电站、不同 AMap poiId（平台重复点位），会轻微放大计数 |
| 质量口径（重要） | 这批需求 POI 来自**以站点/候选为中心的周边检索缓存**，空间上高度聚集在已覆盖区域；数量多 ≠ 覆盖全城，也 ≠ 数据质量高。城市"完整度 90%"是**类别覆盖**，不是空间覆盖率 |

---

## 4. 迁移 0007 与数据库一致性

| 检查 | 结果 |
|---|---|
| 迁移应用 | `prisma migrate status` → **Database schema is up to date**；`_prisma_migrations` 中 0001~0007 全部 applied，无 rollback |
| 结构一致性 | `prisma migrate diff --from-url $DATABASE_URL --to-schema-datamodel prisma/schema.prisma --exit-code` → **No difference detected，EXIT=0** |
| 表/索引 | `SpatialAnalysisTask` / `SpatialAnalysisResult` / `SpatialOpportunityArea` 存在；`SpatialAnalysisResult_cacheKey_key` 为 UNIQUE；`(cityAdcode,kind)`、`createdAt` 等索引存在 |
| 迁移遗漏 | 无。迁移只新增表/索引，不改旧结构 |
| 对原有功能影响 | V2.3 回归 e2e **40/40**（迁移后复跑）；`/cities`、采集、评分、报告均正常 |

---

## 5. 实际运行记录

| 检查 | 命令 | 结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 错误**（exit 0） |
| ESLint | 查找 `.eslintrc*` / `eslint.config.*` / package.json script | **未配置**，按"项目已配置时"的要求不执行（非失败） |
| 项目单元测试 | `npx tsx scripts/unit-tests.ts` | **26/26** |
| 空间算法单测 | `npx tsx scripts/spatial-engine-tests.ts` | **19/19**（新增供给缺口方向断言后仍通过） |
| 引擎服务层（真实库） | `npx tsx scripts/verify-v24-engine.ts` | **11/11**（本地；服务器同为 11/11） |
| API 测试（HTTP） | `npx tsx scripts/verify-v24-api.ts` | **19/19**（服务器；一次因本机网络 `fetch failed` 重跑后全绿，属链路抖动） |
| 本地构建 | `npm run build` | **成功** |
| 服务器构建/部署 | `docker compose build/up` | **成功**，health=200 |
| V2.3 回归 | `node scripts/e2e-tests.mjs` | **40/40** |
| 浏览器 | ego-lite 真实操作 | 设置脱敏、机会/密度/盲区渲染、切成都空态均通过（截图 `docs/assets/v24/`） |

---

## 6. 本轮验收发现并修复的问题

| 级别 | 问题 | 证据 | 修复 | 复测 |
|---|---|---|---|---|
| **P0** | 机会评分"供给缺口"方向写反：离站越近缺口越高 | 真实 Top1 最近 104m 却给缺口 90/100；独立检查失败 | 改为 `min(100, nearest/R×100)`；补方向性单测 | Top1 改为缺口 10/100、分数 51.6；engine 19/19、service 11/11、API 19/19 |
| **P1** | 4974 条 POI 无 adcode；7 条跨市界站点记到深圳 | SQL：`null_adcode=4974`、`sz_outside_bbox=7` | 新增 `repair-poi-attribution.ts`，从缓存 cityname/adname 反查区划表补齐/纠正 | `null_adcode=0`、`sz_outside_bbox=0`；深圳 7011 / 广州 5 / 珠海 2；数据集已重算 |
| **P1** | 重任务（radius 5000、grid 250）阻塞 Node 事件循环 11.2s，取消请求被 ECONNRESET | 任务 11.2s 完成；取消连接重置 | 搜索上限收敛为 `min(max(2R,2000),10000)`；`radiusM` 上限 3000 | 同参数重任务 **1.8s**；并发健康检查最大延迟 750ms；API 19/19 |

---

## 7. 仍未修复/未验证的问题（必须如实登记）

| 级别 | 问题 | 影响 | 建议优先级 |
|---|---|---|---|
| B | 盲区潜力分级在真实数据上全部为"数据不足"，高/中/低为 0 | 功能无法在真实城市展示"高潜力盲区" | 高（数据扩面 + 分级阈值复核） |
| B | 任务"运行中取消"未实测（分析 1.8s 内完成，取消到达时已 succeeded） | 取消路径只验证了终态拒绝 422 | 中（可用强制慢任务或 worker 化验证） |
| B | 机会区域受需求 POI 空间偏置影响（缓存查询集中在站点周边），易在已覆盖区产生机会 | 机会排序的"城市级代表性"不足 | 高（需求 POI 按区县/网格均匀采集） |
| B | 前端"分析失败"错误态未在浏览器实际触发 | API 422 已验证，UI 错误条未实测 | 低 |
| P2 | 7 组同名同坐标充电站（不同 poiId）会轻微放大计数 | 密度/覆盖统计偏差很小 | 中（增加去重规则） |
| P2 | 结果表无 TTL/归档；单副本 runner；机会区域未落区县；热力为格网色阶 | 长期运行与精细化限制 | 低/中 |
| D | PostGIS、连续插值热力图、多副本 worker、区县点面归属 | 未开发（当前不阻塞核心） | 视 V2.5 |
| E | 高德 POI 配额（约 100 次/日即耗尽）、JSAPI Key、真实车流/订单/人口/枪数数据 | 需求扩面与真实需求评估受限 | 需外部资源 |

---

## 8. A–E 分类汇总

### A. 已开发且测试通过
- 空间基础（坐标系/距离/校验/索引）
- 多半径覆盖（并集/重叠/未覆盖/面积）
- 网格 POI 密度（9 类权重/热点）
- 竞争分析（空间统计口径）
- 机会评分（P0 修复后；公式/权重/置信度/不可评估）
- 缓存唯一性与数据变化失效
- 任务去重、失败任务重试
- CSV/GeoJSON 导出
- API 鉴权/越权 403/参数校验
- 迁移 0007 与 Schema 一致性
- 工作台地图色阶、城市切换、空态
- 设置页密钥脱敏、POI 归属修复

### B. 已开发但未验证
- 盲区潜力分级（真实数据全为数据不足；仅受控用例验证）
- 任务运行中取消（仅验证终态拒绝）
- 机会区域的城市级代表性（需求 POI 空间偏置）
- 前端错误态（API 已验证，UI 未实际触发）
- 连续插值热力图（当前为格网色阶）

### C. 测试失败
- 无遗留失败项。发现过的 3 个失败（P0 方向错误、P1 数据归属、P1 事件循环阻塞）均已修复并复测通过；首次 API 套件 1 次 `fetch failed` 属本机网络抖动，重跑 19/19。

### D. 尚未开发
- PostGIS/geometry 空间索引
- 区域级（区县）机会归属
- 结果 TTL/归档
- 多副本任务 worker
- 连续热力图（AMap.HeatMap）

### E. 受第三方服务限制
- 高德 POI 配额（需求 POI 扩面）
- 高德 JSAPI Key/授权
- 真实车流、订单、人口、枪数/功率/价格/运营数据（缺失 → 只能做空间代理）

---

## 9. 是否达到正式验收标准？

**判定：有条件通过（Conditional Pass），尚未达到"无条件正式验收"。**

理由：
1. 核心功能（引擎、缓存、API、导出、迁移、页面）**真实运行通过**，且关键算法有独立交叉验证；
2. 验收中发现的 **P0/P1 缺陷已修复并复测**（供给缺口方向、数据归属、事件循环阻塞）；
3. 但 **B 类 3 项**（真实数据盲区分级、运行中取消、机会代表性）尚未达到"已验证"标准，属于功能价值与可靠性层面的缺口；
4. 数据侧仍有 7 组重复点位与需求 POI 空间偏置，影响分析解释但不影响系统正确性。

### 必须修复（申请无条件验收前）
| 优先级 | 问题 | 验收标准 |
|---|---|---|
| **P0** | 需求 POI 空间扩面（按区县/网格均匀采集） | 至少 1 个城市能产出真实的高/中/低潜力盲区（非全部 insufficient） |
| **P0** | 任务运行中取消 | 用可观测的慢任务验证 queued/running → cancelled，且结果不落库 |
| **P1** | 机会区域代表性 | 需求数据覆盖与机会区域相关性有说明；补充区县归属或抽样复核 |
| **P1** | 同名同坐标去重 | 给出重复判定规则并落到统计/分析（不影响 poiId 幂等） |
| **P2** | 前端错误态、结果 TTL、热力图、worker | 纳入 V2.5 |

---

## 10. 复现命令

```bash
# 静态与单测
npx tsc --noEmit
npx tsx scripts/unit-tests.ts              # 26/26
npx tsx scripts/spatial-engine-tests.ts    # 19/19
npx tsx scripts/verify-v24-engine.ts       # 11/11（需本地库）

# API / 回归（对运行中的服务）
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 npx tsx scripts/verify-v24-api.ts   # 19/19
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/e2e-tests.mjs          # 40/40

# 数据审计（服务器）
docker exec -i chargemind-db-1 psql -U chargemind -d chargemind < audit-v24.sql

# 迁移一致性（服务器）
docker exec chargemind-web-1 npx prisma migrate status
docker exec chargemind-web-1 sh -c 'npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code'

# 数据修复（仅必要时）
npx tsx scripts/repair-poi-attribution.ts          # 预演
npx tsx scripts/repair-poi-attribution.ts --apply  # 写库
```

---

### 附：本次验收使用的关键证据
- 服务器数据：POI 7018（深圳 7011 / 广州 5 / 珠海 2），需求 POI 2037（amap_cache）+2 stage0，完整度 90%，adcode 空值 0。
- 机会：20 个可评估区域（Top1 B 51.6，最近 104m，缺口 10/100），50 个不可评估单列。
- 盲区：6508/7772 为盲区，全部"数据不足"（高/中/低=0）。
- 截图：`docs/assets/v24/01-settings-masked.png`、`02-opportunity.png`、`03-density.png`、`04-blindspots.png`、`05-chengdu-empty.png`。
