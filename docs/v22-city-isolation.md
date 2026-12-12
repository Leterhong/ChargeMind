# V2.2 城市数据隔离说明

目标：深圳的数据不能参与成都的选址计算，成都的数据也不能参与杭州的竞争分析。

---

## 1. 数据模型变更（迁移 `0003_v22_city_scope`）

| 表 | 新增字段 | 约束 | 说明 |
|---|---|---|---|
| `Poi` | `cityKey` | 可空 + 索引 + `(category, cityKey)` 复合索引 | 由 `adcode` 推导；新入库必填 |
| `Candidate` | `cityKey` | **NOT NULL** + 索引 | 城市归属强制 |
| `Candidate` | `adcode` | 可空 | 来自搜索结果时保留 |
| `SupplySnapshot` | `cityKey` | 可空 + 索引 | 供给快照按城 |
| `Report` | `cityKey` | 可空 + 索引 | 报告绑定城市 |

**只加列、不改类型、不删数据**。回填规则：

1. `Poi`：`adcode` 前缀 `4403→shenzhen`、`5101→chengdu`、`3301→hangzhou`；
2. `Candidate` / `SupplySnapshot`：按坐标到三个城市中心的最近距离回填；
3. `Report`：继承其候选的城市；区域级报告（无候选）保持 NULL，不猜测；
4. 回填后对 `Candidate.cityKey` 执行 `SET NOT NULL`，兜底未归属记录归入 `shenzhen` 并记录在案。

**实测回填结果**：`Poi` 7/7 → shenzhen；`Candidate` 14/14 → shenzhen；`SupplySnapshot` 1/1 → shenzhen；`cityKey IS NULL` 计数 **0**。

---

## 2. 城市上下文：唯一事实来源是 Cookie

`src/lib/city-context.ts`：`cm_city` Cookie，默认 `shenzhen`。

- 页面（SSR）、API、客户端都从同一个 Cookie 取城市 → 不会出现"页面显示深圳、接口按成都算"；
- 切换城市走 `POST /api/city/switch`，写 Cookie 后前端 `router.refresh()`，服务端按新城**重新取数**；
- 因此"切换后继续展示上一个城市数据"在结构上不可能发生（数据不在前端缓存里）。

新增接口：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/city/switch` | `{cityKey}` → 校验 → 写 Cookie → 返回该城 `{hasData, poiCount, candidateCount, scoredCandidateCount, missing[]}` |
| GET | `/api/city/switch?cityKey=` | 查询某城市数据到位情况（不改 Cookie） |

---

## 3. 查询隔离（22 处）

所有数据查询改为 `where: { cityKey }`，关键位置：

| 位置 | 变化 |
|---|---|
| `services/page-data.ts` | `getPois(cityKey)` / `getCandidates(cityKey)` 必传城市 |
| `services/spatial-analysis.ts` | `chargingDistribution(cityKey)`、`coverageAnalysis({...,cityKey})`、`coverageBlindspots({...,cityKey})`、`accessibility` 锚点限同城 |
| `services/scenario.ts` | 候选必须全部属于当前城市，否则 422 |
| `services/report.ts` | 报告写入城市；跨城候选拒绝生成 |
| `api/candidates` | GET 按城返回；POST 校验城市一致 + 15m 重复检测 |
| `api/pois`、`api/supply`、`api/dashboard`、`api/scores` | 全部按城过滤 |
| `api/decision/score` | 整批候选同城校验 + 只取本城充电站 |
| `api/decision/compare` | 跨城对比 → 422 |
| `api/decision/scenario`、`api/simulation` | 传入当前城市，跨城拒绝 |
| `api/reports` | 写入 `cityKey`；列表按城过滤 |
| `api/agent/run`、`agent-orchestrator`、`agent-tools` | 竞争站、库内锚点、覆盖统计、候选写入均带城市 |
| 8 个页面 | 服务端查询全部带 `cityKey` |

---

## 4. 空城市处理（不伪造结论）

`services/city-status.ts` 输出：

```json
{ "hasData": false, "poiCount": 0, "chargingStationCount": 0,
  "candidateCount": 0, "scoredCandidateCount": 0, "reportCount": 0,
  "missing": ["尚无任何 POI 数据…", "尚无该城市充电站 POI：覆盖/盲区/竞争分析不可计算", "尚无候选点…"] }
```

- 切到成都：允许切换，页面顶部显示缺口清单；
- 覆盖接口在无站点时返回 `blindspots: null` + `emptyReason: "本城市尚无充电站 POI，覆盖与盲区均不可计算（不是"没有盲区"）"`；
- 候选/POI 列表为空，**不会**回落到其他城市数据。

---

## 5. 验证结果（真实执行）

| 用例 | 结果 |
|---|---|
| 切换到成都 → 状态 `hasData=false`，缺失 3 项 | ✓ |
| 成都候选列表 0 条，且所有记录 `cityKey=chengdu` | ✓ |
| 成都 POI 列表 0 条 | ✓ |
| 在成都提交深圳候选评分 → 422，错误信息含"城市" | ✓ |
| 成都覆盖接口 → `blindspots=null` + 明确空态原因 | ✓ |
| 切回深圳 → 候选 14 个恢复 | ✓ |

## 6. 已知边界

- 只注册了深圳/成都/杭州三城，`adcode` 前缀映射为硬编码表；新增城市需同时更新 `config/cities.ts` 与 `lib/city.ts::ADCODE_PREFIX`。
- `cityFromCoords` 用最近城市中心判定，位于两城之间的坐标可能被判给较近者；这类记录会在报告中显示城市，便于人工复核。
- 历史区域级报告（无候选、`cityKey` 为 NULL）不会出现在任何城市的报告列表里，属数据完整性取舍，未做猜测性回填。
