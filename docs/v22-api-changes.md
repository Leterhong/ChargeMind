# V2.2 API 变更说明

所有接口仍要求管理员会话；响应统一 `{ok:true,data}` / `{ok:false,error:{code,message,detail?}}`。
V2.2 的主要变化是**城市上下文**与**查询状态字段**。

---

## 1. 新增接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/city/switch` | `{cityKey}` → 校验城市 → 写 `cm_city` Cookie → 返回 `CityStatus` |
| GET | `/api/city/switch?cityKey=` | 查询该城市数据到位情况（不改 Cookie） |

`CityStatus`：

```jsonc
{
  "cityKey": "chengdu", "cityName": "成都", "adcode": "510100", "centerVerified": false,
  "hasData": false, "poiCount": 0, "chargingStationCount": 0,
  "candidateCount": 0, "scoredCandidateCount": 0, "reportCount": 0,
  "missing": ["尚无任何 POI 数据（需先做周边采集）", "…"]
}
```

## 2. 行为变更（路由保留）

| 方法 | 路径 | 变更 |
|---|---|---|
| GET | `/api/health` | **不再回传原始 `dbError`**，改为 `database.errorCode`（如 `P1xxx`/`DB_UNAVAILABLE`）；新增 `security` 块（`production/httpsEnforced/cookieSecure/trustProxy/insecureDefaultsAllowed/issues[]`）；新增强制安全响应头 |
| POST | `/api/auth/login` | 双层限流（全局 20/10min + 单 IP 5/10min）；IP 不再信任可伪造的 `X-Forwarded-For`（`TRUST_PROXY=false` 时统一 `direct` 桶）；生产配置不安全时返回 503 `INSECURE_CONFIG`；会话写库失败返回 503 且不签发 |
| POST | `/api/auth/logout` | 行为不变（服务端撤销），但**页面侧**现在也会立即失效（见 page-guard） |
| GET | `/api/pois` | 只返回当前城市；新增 `cityKey`、`collectedAt` |
| GET | `/api/candidates` | 只返回当前城市；`latestScore` 改为**六维**评分（`total/rank/model/createdAt`）；新增 `dataCompleteness`、`metricsComputedAt`、`cityKey`、`adcode` |
| POST | `/api/candidates` | 新增强制城市归属（`cityKey`/`adcode`/坐标推导）；**同城 15m 去重**：重复时返回 200 + `duplicated:true` + `message`，复用既有候选 |
| POST | `/api/candidates/batch` | 批量写入统一打当前城市；PUT 区域筛选只在本城范围内 |
| GET | `/api/supply`、`/api/dashboard` | 全部按当前城市过滤；dashboard 新增 `city: CityStatus` |
| GET | `/api/scores` | 列表按城市过滤 |
| POST | `/api/decision/score` | **整批候选必须同城且等于当前城市**，否则 422；只取本城充电站；新增每行 `dataCompleteness / dataStatus / dataStatusReason / evaluableRatio / confidence / confidenceReason / ranked`；`insufficient` 候选 `rank=null` 且不出现在 `recommended` |
| POST | `/api/decision/compare` | 跨城对比 → 422；`caliberNote` 更新为 six_dim_v2 且注明本城口径 |
| POST | `/api/decision/scenario` | 传入当前城市；候选不属于当前城市 → 422 |
| POST/GET/DELETE | `/api/simulation` | 传入当前城市；历史列表按城市过滤 |
| POST | `/api/reports` | 报告写入 `cityKey`；候选不属于当前城市 → 422 |
| GET | `/api/reports` | 列表按城市过滤 |
| POST | `/api/spatial/search` | 响应新增 `address` |
| PUT | `/api/spatial/search` | **必须能归属城市**（`adcode` 或坐标推导），否则 422；写入 `adcode` + `cityKey`，响应返回二者 |
| POST | `/api/spatial/nearby` | 每个类目新增 `status / source / fromCache / fetchedAt / count`（五态 + 来源分离） |
| GET | `/api/spatial/coverage` | 新增 `cityKey`、`cityStatus`、`emptyReason`；无站点时返回 `blindspots:null` 而非空结论 |
| POST | `/api/spatial/competition` | 竞争与可达性锚点均限同城 |

## 3. 维度结果结构（`DecisionResult`）扩展

```jsonc
{
  "key": "demand", "label": "潜在需求",
  "normalized": null, "evaluable": false,
  "inputs": { "required": ["residential","office"], "available": ["residential"], "missing": ["office"] },
  "partial": true,
  "provisionalScore": 25,          // 仅展示，不进入总分
  "missingReason": "类别未成功取数：office",
  "evidence": "仅取到 residential，缺少 office；按口径不合并计算"
}
```

## 4. 新增错误码

| code | HTTP | 触发 |
|---|---|---|
| `AUTH_UNAVAILABLE` | 503 | 会话存储不可用 / 会话签发失败 / 数据库异常（失败关闭） |
| `INSECURE_CONFIG` | 503 | 生产环境配置不安全（弱口令、Cookie 非 Secure、未强制 HTTPS） |

## 5. 兼容性

- 路由路径全部保留，无删除。
- 前端如仍按旧字段读取"数据完整度"，应改用 `dataCompleteness`（`evaluableWeight` 现在明确表示**评分覆盖度**）。
- 城市切换由服务端 Cookie 决定，前端**不应**再通过 query 参数传城市；切换后必须刷新页面数据。
