# ChargeMind V2.1 API 变更说明

所有接口统一响应：成功 `{ ok: true, data }`，失败 `{ ok: false, error: { code, message, detail? } }`。
自 V2.1 起**全部业务接口必须携带管理员会话 Cookie**（`cm_sess`），未登录返回 401（页面走 307 跳转）。

---

## 一、新增接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/login` | 管理员登录（5 次/10 分钟/IP 限流；成功清零计数） |
| POST | `/api/auth/logout` | 登出并**服务端撤销**会话（`AdminSession.revokedAt`） |
| GET | `/api/auth/me` | 当前会话状态与过期时间 |
| GET/POST/PATCH/DELETE | `/api/settings/amap` | 高德 **Web 端 JS API** 运行时配置（存 `AppSetting` 键 `amap_jsapi`；返回 `source: db / env / none`） |
| GET | `/api/reports/[id]/export` | 报告导出：返回自包含 HTML（A4 打印样式）；`?download=1` 触发下载 |

## 二、行为升级（路由保留，语义变化）

| 方法 | 路径 | 变更 |
|---|---|---|
| GET | `/api/spatial/coverage` | 新增 `blindspots` 字段（500/1000/3000m 三档）；新增查询参数 `spanM`、`cellM`、`radii`；未知参数被忽略 |
| POST | `/api/decision/scenario` | **完全重构**：旧入参 `{ scenario: "commercial_center" \| ... }`（构造模拟数据）已废弃；新入参见下；GET 返回四套预设定义 |
| POST | `/api/simulation` | 改为基于 `six_dim_v2` 的单候选情景：入参 `{ candidateId, excludeCompetitorIds, weights }`（`weights` 为六维 key 的配比，可为任意非负值，自动归一）；返回新增 `dimensions`、`evaluableWeight`、`modelVersion`、`adjustments` |
| GET | `/api/simulation` | 列表字段不变；新增 DELETE 支持按 `id` 删除单条记录 |
| POST | `/api/reports` | 报告正文改由 `buildReportContent()` 生成：7 个章节、证据链、六维公式表、缺失清单、免责声明；`content.modelVersion` 固定为 `six_dim_v2` |
| GET | `/api/reports` | 新增 `?id=` 查询单份报告；列表新增 `modelVersion`、`hasEvidence`；新增 DELETE |
| POST | `/api/model-config` | 保存前调用 `assertSafeUrl()` 做 SSRF 拦截；`protocol` 为**必填**枚举 `openai_chat_completions`；响应不含任何密钥明文/密文 |
| POST | `/api/decision/score` | 权重经 `normalizeWeights()` 归一；`model` 返回 `six_dim_v2`；`caliberNote` 更新；`completeness` 按 `sourceMode` 分级（1 / 0.85 / 0.6） |
| POST | `/api/agent/chat` | 编排器 11 步；新增需求锚点提取与"锚点→候选"可达性实测；结论置信度按失败工具数/完整度/模拟成分确定性分级 |

### `/api/decision/scenario` 新入参

```jsonc
{
  "candidateIds": ["cand_1", "cand_2"],          // 2~6 个真实候选
  "presetKeys": ["A_balanced", "B_demand_first", "C_gap_first", "D_feasibility_first"],
  "adjustments": {
    "excludeCompetitorIds": ["B0FFxxxx"],        // 假设移除竞品（列表来自库内 charging_station）
    "addCompetitors": [{ "lng": 113.95, "lat": 22.53, "label": "假设新增" }],
    "serviceRadiusM": 500
  },
  "sensitivityDeltaPoints": 10                   // 权重扰动幅度（百分点），1~30
}
```

响应关键字段：`presets[]`、`matrix[]`（候选×策略，含 `rankShiftVsBaseline`）、`byPreset[]`、`winnersByPreset[]`、`consistentWinner`、`sensitivity[]`（含 `presetRange`、`rows[6]`、`conclusion`）、`adjustments[]`（每条带 `hypothetical`）、`isSimulated`、`simulationNotice`。

## 三、鉴权覆盖范围

`requireAdmin(req)` 已覆盖全部业务路由（含 `dashboard`、`pois`、`candidates`、`candidates/batch`、`supply`、`scores`、`spatial/*`、`decision/*`、`simulation`、`reports`、`call-logs`、`settings/amap`、`model-config`、`agent/*`）。

公开白名单（middleware 级）：`/login`、`/api/auth/login`、`/api/auth/me`、`/api/health`。

## 四、错误码

| code | HTTP | 含义 |
|---|---|---|
| `UNAUTHORIZED` | 401 | 未登录 / 密码错误 / 会话已撤销 |
| `RATE_LIMITED` | 429 | 触发限流（`detail.retryAfterS`） |
| `BLOCKED_TARGET` | 400 | SSRF 防护拦截（内网/保留地址/重定向/非 https） |
| `INVALID_INPUT` | 422 | Zod 校验失败（`message` 含字段路径） |
| `NOT_CONFIGURED` | 409 | 功能所需配置缺失（如未配置高德 Web 服务 Key） |
| `NOT_FOUND` | 404 | 资源不存在 |
| `UPSTREAM_ERROR` | 502 | 上游调用失败（`detail` 含 `infocode` / `networkCode` / `httpStatus`） |
| `INTERNAL_ERROR` | 500 | 未知错误（响应脱敏，详情看服务端日志） |

## 五、兼容性说明

- 旧前端若仍按 `POST /api/decision/scenario { scenario: "..." }` 调用，会得到 422；页面已迁移至新面板（候选×策略矩阵）。
- `/api/simulation` 旧入参 `weights: { competition, nearestDistance }` 仍被接受，但按六维 key 解释——`nearestDistance` 不再存在，会被忽略，`competition` 生效。建议前端改用六维 key。
- `/api/decision/score` 的 `weights` 仍要求六维完整对象（`z.object` 全字段），未传则用默认权重。
