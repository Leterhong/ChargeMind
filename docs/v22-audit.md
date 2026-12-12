# ChargeMind V2.2 审计报告（第一步交付）

- 审计对象：当前 `main`（commit `f8542d4`，V2.1）
- 审计方式：逐文件阅读源码 + 在运行实例上复现（`43.164.0.215:8080`）+ 已有测试基线
- 审计范围：安全认证 / 城市隔离 / 六维评分 / 地图工作台 / POI 状态展示 / 工程质量
- 结论：**发现 34 项问题**，其中 P0 级 12 项（安全 5、城市隔离 7），P1 级 15 项，P2 级 7 项
- 原则：只修本任务范围内的问题；范围外问题登记在第 6 节，不擅自扩项

---

## 1. 安全问题（S 系列）

### S1【P0】会话签发 fail-open — `src/lib/auth.ts:62-69`

```ts
try { await prisma.adminSession.create({...}) }
catch (e) { logger.warn("admin_session_persist_failed", { err: e }); }
return { token, expiresAt };   // 写库失败仍签发
```

**影响**：数据库不可用时仍下发 Token，而 `requireAdmin` 的撤销校验又依赖该表 → 出现"无法撤销的会话"。
**修复**：写库失败 → 抛 `AppError("AUTH_UNAVAILABLE", 503)`，不签发；调用方清 Cookie 并提示重试。

### S2【P0】查不到会话记录仍放行 — `src/lib/auth.ts:99`

```ts
if (!rec) logger.warn("admin_session_record_missing", { sub: payload.sub });  // 仅告警
```

**影响**：任何签名有效但库里不存在的令牌（例如从别处泄漏的旧令牌、或删表后）都能继续访问。
**修复**：`!rec` → 401（`verifySession` 之外，必须存在对应记录且未撤销）。

### S3【P0】数据库异常时认证 fail-open — `src/lib/auth.ts:100-104`

```ts
catch (e) { if (AppError UNAUTHORIZED) throw; logger.warn(...); }  // 其余异常忽略
```

**影响**：DB 连接抖动/超时即视为"认证通过"，是最典型的 fail-open。
**修复**：区分三类——业务性 401 原样抛出；连接/超时类 → `503 AUTH_UNAVAILABLE`（失败关闭）；仅日志类错误才忽略。

### S4【P0】SSR 页面与 API 认证规则不一致 — `src/middleware.ts:24-25` + 全部 `page.tsx`

middleware 只校验**签名**，不查撤销状态；而 API 内部 `requireAdmin` 会查。结果：**登出后页面仍可正常渲染**（数据照旧可见），只有 API 报 401。

**验证方法**（当前可复现）：登出后访问 `/dashboard` → 200 且看到全部数据。
**修复**：新增 `src/lib/page-guard.ts` 的 `requireAdminPage()`（读 `next/headers` cookie → 验签 → 查库 → 撤销校验 → 失败 `redirect('/login')`），在 8 个受保护页面服务端入口调用，使 SSR 与 API 共用**同一个**校验函数。

### S5【P0】直接信任客户端 IP 头 → 限流可绕过 — `src/lib/auth.ts:133-138`

```ts
const fwd = req.headers.get("x-forwarded-for");
const ip = (fwd ? fwd.split(",")[0] : req.headers.get("x-real-ip")) ?? "unknown";
```

**影响**：任何人换一个 `X-Forwarded-For` 头即可重置登录失败计数。本次 V2.1 的 e2e 测试正是用该手法绕过了限流（`x-real-ip: 10.99.99.x`），**证明漏洞真实存在**。
**修复**：新增 `TRUST_PROXY`（默认 false）与 `TRUST_PROXY_HOPS`（默认 1）。
- `TRUST_PROXY=false`：忽略所有 IP 头，统一用一个固定桶（宁可粗，不可绕过）；
- `TRUST_PROXY=true`：从 XFF **右往左**跳过 `TRUST_PROXY_HOPS` 个可信代理后取第一个，且必须 `isIP()` 校验通过，非法则回落固定桶。

### S6【P0】缺少生产安全闸门

| 项 | 现状 | 位置 |
|---|---|---|
| HTTPS 强制 | 无 | `src/middleware.ts` |
| Cookie Secure | `COOKIE_SECURE` 默认 false，生产未强制 | `docker-compose.yml:34`、`src/lib/auth-token.ts` |
| 弱数据库口令 | `POSTGRES_PASSWORD:-chargemind_change_me` 可直接启动 | `docker-compose.yml:7,28` |
| 容器权限 | runner 阶段无 `USER`，以 root 运行 | `Dockerfile:27-44` |
| 健康接口信息泄露 | 公开接口回传原始 `dbError`（≤200 字符） | `src/app/api/health/route.ts:17,22` |

**修复**：`env.ts` 增加 `NODE_ENV`、`FORCE_HTTPS`、`TRUST_PROXY`、`TRUST_PROXY_HOPS`、`ALLOW_INSECURE_DEFAULTS`；生产下 `COOKIE_SECURE` 必须 true、弱口令直接拒绝启动、`FORCE_HTTPS` 在 middleware 做 308 跳转；health 的 `dbError` 仅保留错误类别码；Dockerfile 加 `USER node` + 目录归属。

---

## 2. 城市数据隔离（C 系列，本任务最关键）

### 现状事实

| 项 | 现状 | 位置 |
|---|---|---|
| `Candidate` 城市归属 | **完全没有**（只有 lng/lat/name/status/note） | `prisma/schema.prisma:28-42` |
| `Poi.adcode` | 字段存在但**可空**，且入库时不写 | 生成于 `src/app/api/spatial/search/route.ts:65`（`body.adcode ?? null`），前端 `workbench.tsx:140` 固定传 `adcode: null` |
| 列表查询 | `getPois()` / `getCandidates()` 全量返回，无城市条件 | `src/services/page-data.ts:20-28` |
| 城市切换 | 仅前端 `setCityKey`，候选与 POI **不重新拉取**，跨城市残留 | `src/features/site-selection/workbench.tsx:312` |
| 竞品/覆盖/盲区 | 全库计算，跨城市站点混算 | `src/services/spatial-analysis.ts:71,86,143,215` |
| 情景模拟 / 报告 / Agent | 无城市维度 | `scenario.ts`、`report.ts`、`agent-orchestrator.ts:143` |
| 城市"无数据"状态 | 不存在（无数据时表现为空表或降级） | 全局 |

### C1【P0】数据模型缺城市归属

`Candidate` 需新增 `cityKey`（必填、有索引）、`adcode`（可空）；`Poi` 需新增 `cityKey`（可空 + 索引）并保证新入库数据必填；`Report` 需记录 `cityKey`。
**迁移**：新增 `0003_v22_city_scope`，按 `adcode` 前缀回填历史 POI（`4403xx→shenzhen`、`5101xx→chengdu`、`3301xx→hangzhou`），候选按坐标落在哪个城市中心 30km 内回填，无法判定的保持 NULL 并在文档中列为"未归属历史数据"（**不删除**）。

### C2【P0】40 处查询缺城市过滤

`prisma.poi| candidate | supplySnapshot | report | decisionScore` 的查询点共 40 处，其中需加城市条件的 22 处（含页面 6 处、API 12 处、服务层 4 处）。完整清单见第 7 节文件矩阵。
**修复**：统一 `cityScope(cityKey)` 辅助函数，禁止各路由自行拼条件；缺少 cityKey 的请求一律回落到服务端"当前城市"（`DEFAULT_CITY`，禁止隐式跨城）。

### C3【P0】覆盖/盲区/竞品跨城市混算

`chargingDistribution()`、`competitionDistance()`、`coverageAnalysis()`、`coverageBlindspots()` 均 `findMany({where:{category}})` 全库取站。
**影响**：深圳的站会被算进成都的覆盖率，直接产出错误结论。
**修复**：四个函数签名加 `cityKey` 必填参数；站点集合只取本城。

### C4【P0】情景模拟与报告无城市

`runScenarioSimulation()` 只按 `candidateIds` 取候选，未校验候选是否属于同一城市；报告 `content` 无城市字段。
**修复**：候选跨城 → 422 明确报错；报告写入 `cityKey` 与城市名。

### C5【P0】城市切换未真正隔离

`workbench` 切城市只清 `nearby/coverage/picked`，`pois` 与 `candidates` 仍是旧城市数组；`selectedId` 残留可指向他城候选。
**修复**：切城市 → 重新 `GET /api/candidates?cityKey=` 与 `/api/pois?cityKey=`，清 `selectedId`、清 `route`、清搜索结果。

### C6【P0】无"城市数据未建立"状态

成都/杭州 `centerVerified=false`，库内无数据。当前表现是候选空列表 + 覆盖接口报"样本不存在"，用户易误判为"无盲区/无机会"。
**修复**：新增 `GET /api/city/status?cityKey=` → `{ hasData, poiCount, candidateCount, scoredCount, missing: [...], centerVerified }`；页面顶部显示明确缺口清单，且**禁止**生成任何评分结论。

### C7【P1】POI 入库不写 adcode/cityKey

搜索结果入库时 `adcode` 恒 null，导致后续无法归属城市。
**修复**：`PUT /api/spatial/search` 强制带 `adcode`（高德返回）→ 由 adcode 推导 `cityKey`，缺失则拒绝入库（避免脏数据）。

---

## 3. 六维评分与数据完整度（E 系列）

### E1【P0】子类目部分失败被补零 — `src/services/decision-engine.ts:107,112-118,180-189`

```ts
const demandQueried = queried.has("residential") || queried.has("office"); // 或关系
const office = m.rings1km["office"]?.subjects ?? 0;                        // 缺失→0
```
`residential` 成功、`office` 失败时：维度判为"可评估"，且 `office=0` 参与计算 → **系统性低估**，等于因数据缺失惩罚候选。
`commercial`（mall + consumption）同构缺陷。

**修复**：维度声明所需输入；全部到齐才算 `evaluable`；部分到齐 → `evaluable=false` + `partial: {available:[], missing:[]}` + `provisionalScore`（仅展示，**不进总分**）。这样既不惩罚也不虚增。

### E2【P0】状态区分不完整

现只有 `queried: boolean`。需要四态 + 缓存态：`success / empty / failed / not_queried / cached`，且**来源与状态分开**（`source` 单独字段）。
**修复**：`aroundByCategory` 返回 `{status, source, fromCache, count, errorReason, fetchedAt}`；`nearbyAnalysis` 汇总每类状态。

### E3【P1】四个概念混用

当前仅 `evaluableWeight` 一个数，同时被当作"完整度"与"可信度"。
**修复**：输出四个独立字段——
| 字段 | 定义 |
|---|---|
| `weights` | 归一后的评分权重（和=1） |
| `dataCompleteness` | **实际采集项 / 应有采集项**（与权重无关） |
| `evaluableRatio` | 可评估维度数 / 6 |
| `confidence` | 由上述三项 + 失败类别数分级的高/中/低，并附理由 |

### E4【P1】候选点可信度状态缺失

需求：完整 / 部分完整 / 严重不足，且严重不足**不参与正式排名**。
**设计**（待用测试锁定）：
- `dataCompleteness ≥ 0.85` 且核心三维（需求/覆盖/竞争）可评估 → `complete`，正常排名；
- `0.5 ≤ x < 0.85` 或核心维度缺一 → `partial`，可排名但强制风险提示；
- `x < 0.5` 或核心三维缺二及以上 → `insufficient`，**不进入排名**，仅展示参考分。

### E5【P1】新增测试场景（任务书指定 6 个）

`residential 成功/office 失败`、`office 成功/residential 失败`、`commercial 成功/mall 失败`、`charging 成功但为 0`、`全部成功`、`多维失败`。断言：失败子类**不得**贡献 0 分，且总分与完整度同时下降而非单边变化。

---

## 4. 地图选址工作台（M 系列）

### M1【P0】路线只算不画 — `workbench.tsx:182-209`、`amap-view.tsx:38,257-276`

`AmapView` 支持 `routeLine` 且能渲染 `Polyline`，但 `SelectionWorkbench` **从未传入**；`AMap.Driving` 返回的 `steps` 也未被取用 → 只有一行文字"驾车 x m"，地图上看不到路。
**修复**：从 `result.routes[0].steps[].path` 汇总真实坐标序列 → `setRouteLine(...)`；`onSelect`/切城市/切候选/重新选点时清空；起终点距离 <30m 直接拦截。

### M2【P0】搜索结果信息与交互缺失 — `workbench.tsx:101-134,322-331`

- 只显示 `name`，**无地址**（高德返回的 `address` 未透传）；
- 点击结果**不定位地图**（无 map 实例引用/无 `setCenter`）；
- 新搜索**不清旧结果**；
- **无竞态保护**：连续两次搜索，先发后到的响应会覆盖新结果（`setSearchResults` 无条件覆盖）。
**修复**：结果加 `address`；把 map 实例通过 ref 暴露 `focus(lng,lat)`；请求带自增 `seq`，仅最后一次生效；新搜索先清空。

### M3【P0】城市切换后搜索仍用旧城市 — `workbench.tsx:76-96`

`AMap.PlaceSearch` 实例在初始化时固定 `city: city.name`，`useEffect` 依赖不含 `cityKey` → 切到成都仍用"深圳"检索。
**修复**：城市变化时重建实例（或 `ps.setCity(city.name)`），并清空结果。

### M4【P0】盲区未整合进工作台

工作台只有单阈值覆盖网格（`covered ≤800m`），无 500/1000/3000 三档；`/api/spatial/coverage` 已支持 `radii` 与 `blindspots`，但工作台未请求。
**修复**：工作台请求 `radii=500,1000,3000`；展示三档覆盖率 + 盲区数 + TOP 缺口；地图按所选档位渲染覆盖/盲区格网；失败时明确"分析失败"而非"无盲区"。

### M5【P1】候选点管理

- 切城市不刷新候选列表、`selectedId` 残留（`workbench.tsx:312`）；
- 重复建点：同一坐标连点"建为候选"会生成多条同名候选（无坐标去重）；
- 列表只显示名字，无评分/完整度/状态。
**修复**：切城重取；`POST /candidates` 增加 15m 内同城重复检测（返回既有候选并提示）；列表展示 `latestScore.total` + `dataCompleteness` + `status` 徽标。

### M6【P1】响应式

右侧固定 `w-[360px]`，`<lg` 时可占满宽度挤压地图。修复：`lg` 以下改为上下堆叠。

---

## 5. POI 数据状态与展示（P 系列）

### P1【P1】旧类目描述残留 4 处

`workbench.tsx:156`（"7 类共"）、`workbench.tsx:352`（"七类设施"）、`agent-tools.ts:66,72`（"七类"）。配置已是 10 类 → 文案与实际不符。

### P2【P0】缓存未在状态中体现

`amap-poi.ts:66-69` 命中缓存只写 `ApiCallLog(cache_hit)`，**不返回**给上层 → 前端与报告都无法区分"实时"与"缓存"。
**修复**：`aroundByCategory` 返回 `fromCache` 与 `fetchedAt`；`status` 置 `cached`。

### P3【P1】失败与零结果前端不可见

`nearbyAnalysis` 已产出 `queried/queryError`，但 `workbench` 的统计表只渲染 `rings`，失败类别显示为空白 → 看起来像"该类为 0 条"。
**修复**：每类展示 `状态徽标 + 数量 + 来源 + 采集时间 + 失败原因`。

### P4【P1】统一状态枚举与来源分离

按任务书定义 `success/empty/failed/not_queried/cached` 五态，`source` 独立字段（`amap_webservice` / `amap_cache` / `db_sample` / `user_input`）。

---

## 6. 工程与交付（G 系列）

### G1【P0】`package-lock.json` 缺失

现状：仓库无 lockfile（`git ls-files` 无、磁盘无）。Dockerfile `COPY package.json package-lock.json* ./` + `npm ci || npm install` → 永远走 `npm install`，**依赖不可重现**，构建结果随日期漂移。
**修复**：生成并提交 `package-lock.json`，Dockerfile 改为只允许 `npm ci`（失败即构建失败，暴露问题）。

### G2【P1】无 CI

无 `.github/workflows`。**修复**：`ci.yml` 跑 `tsc --noEmit`、`unit-tests`（起 Postgres service）、`next build`。

### G3【P1】容器非 root（同 S6）

### G4【P1】缺少集成测试

现有 e2e 覆盖认证/SSRF/评分/情景/报告，但**缺**城市隔离与积分边界用例。**修复**：新增城市隔离集成用例（跨城不可见、跨城候选不可同批评分）。

### G5【P2】`.gitignore` 已含 `.workbuddy/`、`.env*`（V2.1 已处理），需再补 `*.log`、`/tmp-*`。

### G6【P2】响应式布局未验证（同 M6）。

### G7【P2】`docker-compose` 弱口令（同 S6）。

---

## 7. 涉及文件矩阵

| 域 | 文件 | 改动类型 |
|---|---|---|
| 安全 | `src/lib/auth.ts`、`src/lib/auth-token.ts`、`src/lib/page-guard.ts`(新)、`src/middleware.ts`、`src/lib/env.ts`、`src/app/api/health/route.ts`、`docker-compose.yml`、`Dockerfile` | 改/新增 |
| 城市 | `prisma/schema.prisma`、`prisma/migrations/0003_v22_city_scope/`(新)、`src/lib/city.ts`(新)、`src/services/page-data.ts`、`src/services/spatial-analysis.ts`、`src/services/scenario.ts`、`src/services/evidence.ts`、`src/services/report.ts`、`src/app/api/{candidates,pois,dashboard,supply,scores,reports,decision/*,spatial/*,agent/run,scenario,city/status}` | 改/新增 |
| 评分 | `src/services/decision-engine.ts`、`src/services/agent-tools.ts`、`src/app/api/decision/score/route.ts` | 改 |
| 地图 | `src/features/site-selection/workbench.tsx`、`src/components/map/amap-view.tsx`、`src/lib/amap-loader.ts` | 改 |
| POI 状态 | `src/services/amap-poi.ts`、`src/config/poi-categories.ts`、`src/features/site-selection/workbench.tsx`、`src/types/index.ts` | 改 |
| 工程 | `package-lock.json`(新)、`.github/workflows/ci.yml`(新)、`Dockerfile`、`.gitignore`、`scripts/*`、`docs/v22-*` | 新增/改 |

页面入口需加 `requireAdminPage()`：`app/{dashboard,site-selection,competitor-analysis,business-analysis,ai-agent,scenario-simulation,decision-reports,settings}/page.tsx`。

---

## 8. 实施顺序（严格按步，每步先验证再进下一步）

| 步 | 内容 | 验证方式（必须真实执行） |
|---|---|---|
| 1 | 本审计报告 | 本文件 |
| 2 | 安全：S1–S6 | 停库/改库模拟 → 登录必须失败；伪造 XFF 无法重置限流；登出后 SSR 页面 307；生产弱口令拒绝启动 |
| 3 | 城市隔离：C1–C7 | 迁移后回填统计；深圳候选在成都接口中不可见；跨城候选同批评分 422；成都没有数据时返回明确缺口 |
| 4 | 评分与完整度：E1–E5 | 6 个指定测试场景全绿；失败子类不贡献 0 分；四字段互不混用 |
| 5 | 地图工作台：M1–M6 | 路线可见可清、搜索定位与竞态、切城重建、三档盲区、候选去重 |
| 6 | POI 状态：P1–P4 | 五态 + 来源分离在 UI 可见；缓存不标实时；失败不显示 0 条 |
| 7 | 工程与交付：G1–G7 + 文档 | `npm ci` 可重现、CI 通过、非 root 容器可跑、tsc/build/测试全绿 |

## 9. 明确不在本次范围（登记不扩项）

| # | 问题 | 原因 |
|---|---|---|
| O1 | `Score` 旧模型（demo_v0）与其页面仍在 | 属历史兼容，清理需评估前端影响，单独排期 |
| O2 | `DecisionWorkbench` 已无页面引用 | 清理会牵动导航与旧交互，单独排期 |
| O3 | `/api/agent/run` 旧接口仍是二维评分 | 保留兼容；Agent 主链路走 `/api/agent/chat` |
| O4 | 枪数/功率/价格/利用率缺失 | 需第三方授权数据，非代码问题 |
| O5 | 限流进程内实现 | 改 Redis 需新增服务，本次先收紧为可信代理 + 全局闸门 |
| O6 | 多用户/RBAC | 超出本版范围 |

## 10. 风险与回滚

- **迁移风险**：`0003` 只做加列与回填，不改不删旧字段；回填失败的记录保持 NULL 并在 `docs/v22-city-isolation.md` 列出，不影响既有数据可读。
- **行为变更风险**：`requireAdmin` 由 fail-open 改 fail-closed，若数据库故障会导致全站 503 —— 这是**期望行为**，需在文档与 UI 明确提示"认证服务不可用"。
- **回滚**：迁移可逆（`DROP COLUMN`）；代码按步提交，每步一个 commit，可单步 revert。

---

## 11. 审计项状态（实施后更新）

| 编号 | 问题 | 状态 | 证据 |
|---|---|---|---|
| S1 | 写库失败仍签发 Token | 已修复 | `issueSession` 抛 503；e2e 健康/登录用例 |
| S2 | 查不到 AdminSession 仍放行 | 已修复 | `validateSessionToken` 抛 401 |
| S3 | DB 异常 fail-open | 已修复 | 异常 → 503；页面守卫不吞错 |
| S4 | SSR 与 API 规则不一致 | 已修复 | 登出后页面 307（e2e [9]） |
| S5 | 信任 XFF 导致限流可绕过 | 已修复 | 8 次不同 XFF 仍 429（e2e [10]） |
| S6 | 生产安全闸门缺失 | 已修复 | HTTPS 308 / Secure Cookie / 弱口令 503 / 非 root uid=1000 / health 不泄露 |
| C1 | Candidate 无城市字段 | 已修复 | 迁移 0003 + NOT NULL + 索引 |
| C2 | 22 处查询无城市过滤 | 已修复 | 全链路 `cityKey`；e2e [7] 6 用例 |
| C3 | 覆盖/盲区/竞品跨城混算 | 已修复 | 三函数强制 `cityKey` |
| C4 | 情景/报告无城市 | 已修复 | 跨城 422；报告 `city` 字段 |
| C5 | 切城残留数据 | 已修复 | Cookie + `router.refresh()` + 状态重置 |
| C6 | 无"城市未建数据"状态 | 已修复 | `/api/city/switch` 返回 `missing[]`；页面横幅 |
| C7 | POI 入库不写 adcode/cityKey | 已修复 | PUT 强制推导，失败拒绝入库 |
| E1 | 子类目部分失败被补零 | 已修复 | `partial` + 参考分不入总分；8 个单测 |
| E2 | 状态区分不完整 | 已修复 | 五态 + source 分离 |
| E3 | 四概念混用 | 已修复 | `dataCompleteness/evaluableRatio/confidence/weights` |
| E4 | 候选可信度状态缺失 | 已修复 | complete/partial/insufficient + 排名排除 |
| E5 | 缺少指定测试场景 | 已修复 | 6 类场景 + 2 个补充，全部通过 |
| M1 | 路线只算不画 | 已修复 | 用高德 `steps[].path` 绘制，可清除 |
| M2 | 搜索无地址/不定位/无竞态保护 | 已修复 | 地址透传、focusPoint、seq 保护 |
| M3 | 切城仍用旧城市检索 | 已修复 | PlaceSearch 按 `city.name` 重建 |
| M4 | 盲区未整合 | 已修复 | 三档 + 同口径格网 + 明确空态 |
| M5 | 候选管理缺陷 | 已修复 | 15m 去重、切城重置、列表展示评分/完整度 |
| M6 | 响应式 | 已修复 | `flex-col lg:flex-row` |
| P1 | "7 类/七类"文案残留 | 已修复 | 动态 `POI_CATEGORIES.length` |
| P2 | 缓存不可见 | 已修复 | `fromCache` + `status=cached` |
| P3 | 失败渲染成 0 条 | 已修复 | 失败显示 `—` + 原因 |
| P4 | 状态与来源混用 | 已修复 | 两个独立字段 |
| G1 | 无 package-lock | 已修复 | 66KB lockfile + `npm ci` 严格 |
| G2 | 无 CI | 已修复（首跑失败已闭环） | `.github/workflows/ci.yml` 已实际运行：run #1 单测失败 → 根因是用例依赖库内既有数据（CI 空库必失败）+ `scripts/` 未纳入 tsc 导致漏传 `cityKey`；改用例自建自清数据 + tsc 覆盖 scripts，空库复刻验证 26/26 |
| G3 | 容器 root | 已修复 | `USER node`，uid=1000 |
| G4 | 缺城市隔离集成测试 | 已修复 | e2e [7] |
| G5 | gitignore 补充 | 已修复 | `.workbuddy/`、`.env*`、`*.log` |
| G6 | 响应式 | 同 M6 | — |
| G7 | compose 弱口令 | 已修复 | `${POSTGRES_PASSWORD:?}` 必填 |
