# ChargeMind V2.1 工程审计报告

- 审计对象：`Leterhong/ChargeMind`（Next.js 15 App Router + React 19 + Prisma/PostgreSQL）
- 部署环境：Ubuntu 24.04 / Docker 29.1.3 / Compose 2.40.3，`43.164.0.215:8080`
- 审计方式：逐文件阅读源码 + 真实接口实测 + 容器内运行测试，**不以"代码看起来对"作为完成依据**
- 基线版本：`six_dim_v1`（演示口径）→ 升级后 `six_dim_v2`

状态定义：**已完成** = 有代码 + 有实测证据；**部分完成** = 主体可用但存在明确缺口；**未完成** = 无实现；**存在问题** = 有实现但行为不符合预期；**需要运行验证** = 实现存在但本次未覆盖验证。

---

## 一、逐模块审计结论

### 1. 认证与访问控制

| 项 | 升级前 | 升级后状态 |
|---|---|---|
| 登录入口 | 无（全部页面与 API 直接可访问） | **已完成**：独立 `/login` 页 + `POST /api/auth/login` |
| 会话机制 | 无 | **已完成**：HMAC-SHA256 签名 Cookie（`cm_sess`，HttpOnly/SameSite=Lax，TTL 8h），无状态校验不依赖 DB |
| 全局准入 | 无 | **已完成**：`src/middleware.ts`（Edge）白名单 `/login`、`/api/auth/*`、`/api/health`；API 返回 401 JSON，页面 307 跳转 |
| 路由级二次校验 | 无 | **已完成**：`requireAdmin(req)` 覆盖全部业务 API |
| 登出撤销 | 无 | **已完成**：`AdminSession.revokedAt` 服务端撤销，登出后旧 Cookie 立即 401（实测） |
| 密码存储 | 无 | **已完成**：`scrypt` + `timingSafeEqual`，支持 `ADMIN_PASSWORD` 明文（服务端 env）或预置 `ADMIN_PASSWORD_HASH`；**无默认密码** |
| 登录限流 | 无 | **已完成**：同 IP 10 分钟 5 次，成功即清零；实测第 6 次 429 |

结论：**已完成**。审计留痕写入 `AuditLog`（login.success / login.fail / login.rate_limited / model_config.* / amap_jsapi.*）。

### 2. API 安全（SSRF / 上游调用）

| 项 | 升级前 | 升级后状态 |
|---|---|---|
| 模型 Base URL 校验 | 仅字符串判断 | **已完成**：四关卡（https 强制 / 主机名黑名单 / DNS 后逐 IP 校验 / 自定义 `lookup` 钉住已校验 IP）；不跟随 3xx；60s 超时；响应体 2MB 上限 |
| IPv6 绕过 | 存在（`[::1]`、`::ffff:127.0.0.1` 可绕过） | **已完成**：IPv6 采用保守白名单（仅放行 `2000::/3` 全球单播），实测全部拦截 |
| Key 暴露 | 上游错误体可能回显 | **已完成**：模型调用日志仅记录 `host`，不回显上游响应体；`model-config` 接口任何方法均不回传密钥明文/密文 |
| API 入参校验 | 部分缺失 | **已完成**：全部写接口经 Zod 校验，错误统一 422 |

结论：**已完成**，实测 7 类 SSRF 目标全部拦截、合法 https 目标放行。

### 3. 高德空间数据引擎

| 项 | 升级前 | 升级后状态 |
|---|---|---|
| 分类采集 | 7 类（有编码与口径注释） | **已完成**：扩至 **10 类**，新增 加油站(010100)、教育机构(141200/141201/141202/141203)、运动场馆(080100)；**新编码均先实测确认 typecode 语义再写入**，探测结果中语义不符的候选码（150700、200100 等）已弃用 |
| 分页/去重 | 每类 4 页 × 25 条，按 poiId 去重 | **已完成**（未改动，验证有效） |
| 缓存 | `PoiQueryCache` 24h TTL | **已完成** |
| 调用记录 | `ApiCallLog`（参数不含 Key） | **已完成** |
| 数据来源标识 | 无 `sourceMode`，库内样本与实时数据混同 | **已完成**：新增 `sourceMode = amap_webservice / partial_amap / db_sample_fallback`，`queriedCategories` 只记录**真实取数成功**的类别，失败类别一律 `queried=false` |
| 出站网络 | **存在问题**：容器无 IPv6 出口，Node 20+ Happy Eyeballs 先试 AAAA 导致全部 `ETIMEDOUT` | **已完成**：新增服务端专用 `src/lib/http-client.ts`（只查 A 记录 + 钉住 IPv4），实测 `HTTP 200 infocode 10000` |
| 空间指标 | 500m/1km/2km 环、最近站距、各类密度 | **已完成** |

结论：**已完成**。这是本次最关键的一处"看起来有代码、实际一条数据都取不到"的隐性故障。

### 4. 六维评分引擎

| 项 | 升级前 | 升级后状态 |
|---|---|---|
| 模型版本 | `six_dim_v1` | **已完成**：`six_dim_v2` |
| 权重 | 不保证和为 1 | **已完成**：`normalizeWeights()` 强制归一 100%，负数/非法值忽略，全 0 抛错 |
| 缺失数据 | 部分维度缺省按 0 参与 | **已完成**：`evaluable=false` + `normalized=null`，权重按可评估维度重新归一；**缺失绝不当 0 分，也不当满分** |
| "取数为 0" vs "取数失败" | 未区分 | **已完成**：用 `queriedCategories` 区分；实测"住宅 0 个"→ 可评估 0 分，"未取数"→ 不可评估 |
| POI 去重 | 实时与库内可能重复计数 | **已完成**：按 POI ID 统一去重，实时优先、库内补漏 |
| 可解释性 | 仅总分 | **已完成**：每维度携带 `raw`（原始指标）、`evidence`（来源与口径）、`missingReason` |
| 建设可行性 | 未纳入 | **已完成**：电力/租期/消防台账，任一硬约束不满足记 0 分，未回填则不可评估 |
| 敏感性分析 | 无 | **已完成**：见情景模拟模块 |
| 可复算 | 权重与维度落库 | **已完成**：`DecisionScore` 保存 `model / weights / dimensions / total / evaluableWeight / batchId / rank` |

结论：**已完成**。

### 5. Agent 核心工作流

| 项 | 升级前 | 升级后状态 |
|---|---|---|
| 需求锚点与候选位置 | **存在问题**：候选位置直接取锚点坐标，可达性"起终点相同" | **已完成**：步骤 4 从周边真实 POI 提取住宅/办公/商业/枢纽最近主体作为**需求锚点**；步骤 7 候选改为**覆盖缺口格网中心**且与区域锚点距离 ≥ 200m，不足时确定性派生东/北 600m 位 |
| 道路可达性方向 | 方向错误/未实测 | **已完成**：方向固定为「需求锚点 → 候选位置」，直线 < 30m 跳过并记入 `accessNotes`，实测结果真实进入可达性维度 |
| 工具链 | 8 个工具 | **已完成**（未增减），`route_plan` 与 `candidate_score(anchors)` 已打通 |
| 多步骤执行与记录 | 有步骤但无逐步落库 | **已完成**：11 步，`AgentToolCall` 记录入参/摘要/证据/来源/是否模拟/耗时 |
| 结论可信度 | 固定值 | **已完成**：按工具失败数、平均完整度、是否含模拟数据确定性分级，并给出理由 |
| 端到端实测 | 步骤 4/5/7/9 全部 failed | **已完成**：11/11 步骤 done，0 工具失败，置信度 high，可达性 3/3 候选实测成功 |

结论：**已完成**。

### 6. 空间覆盖盲区识别

升级前：仅有单阈值（≤800m 记覆盖）的覆盖统计，且阈值硬编码，无盲区清单。

升级后：**已完成** —— `coverageBlindspots()` 支持 500/1000/3000m 三档服务半径，输出覆盖率、盲区格网数、平均最近站距、按缺口深度降序的盲区格网清单（含 `gapScore`），并强制携带 `caliber` 与 4 条 `limitations`（直线距离口径、样本即下限、不含枪数/排队、阈值非业务标准）。

### 7. 多方案情景模拟

升级前：**存在问题** —— `/api/decision/scenario` 使用**构造的模拟指标**做推演；`/api/simulation` 使用 v1 的竞争/距离二维权重。

升级后：**已完成** —— 输入改为库内真实候选与真实指标快照；四套预设策略（A 均衡基准 / B 需求优先 / C 空白区优先 / D 落地优先）；输出候选×策略矩阵、名次变化、各策略第一名、跨策略极差、单维权重 ±pp 敏感性（含"名次是否改变"）。任何假设性改动（移除/新增竞品）逐条标注 `hypothetical=true`，并在提示文案中说明"属情景推演而非观测结论"。

### 8. 决策证据链与报告

升级前：**存在问题** —— 报告用 `Score`（v1）的 `caliber/metrics`，无证据链、无来源时间、无模型版本、无导出。

升级后：**已完成** —— `buildEvidenceChain()` 输出 结论→维度→原始指标→来源 四级节点（含公式、阈值、采集时间、缺失原因），并附带上游 `ApiCallLog` 取数记录；报告 `content` 含 7 个章节、六维公式表、缺失清单、免责声明；`/api/reports/[id]/export` 输出自包含 HTML（A4 打印样式），可直接打印为 PDF。

### 9. UI/UX

- **部分完成**：新增「情景模拟」页（四预设矩阵 + 敏感性表）、「覆盖盲区」面板、「报告打印/导出」入口；情景矩阵与盲区面板已按浅色科技蓝体系实现。
- **未做**：全站视觉未整体重绘（Dashboard/选址页保持原设计），仅做功能与信息层级增强。

### 10. 测试与质量

- **已完成**：`scripts/unit-tests.ts`（单元，容器内 `npx tsx` 真实执行）、`scripts/e2e-tests.mjs`（端到端 HTTP 验收，含 SSRF/限流/登出撤销/证据链导出）。
- **部分完成**：无 CI 流水线（未接 GitHub Actions），当前靠手动执行脚本。

---

## 二、阻断级问题的根因记录（避免复发）

1. **高德全量超时**：不是 Key 问题、不是网络策略问题（同容器 wget/curl 正常）。根因是 Node 20+ `autoSelectFamily` 在无 IPv6 出口时先连 AAAA 且不回退。
   - 弯路一：`dns.setDefaultResultOrder("ipv4first")` 单独无效。
   - 弯路二：用 `src/instrumentation.ts` 做进程级修正 → Next 构建直接失败（`node:net` 被编进 Edge/浏览器编译图）。
   - 正解：服务端专用 `http-client.ts`，`dns.lookup(..., { family: 4 })` + 自定义 `lookup` 钉住 IPv4。
2. **`ERR_INVALID_IP_ADDRESS`**：Node 20 会以 `{ all: true }` 调用自定义 `lookup`，回调必须返回**数组**，否则连接层直接报错。`ssrf-guard` 的钉住逻辑同步修正。
3. **静默空数据**：runner 阶段缺 `tsconfig.json` + `src/` 导致种子脚本 `MODULE_NOT_FOUND` 被静默跳过，全站空数据。已在 Dockerfile 补齐并保留 `src`。
4. **`docker compose build` 日志出现 `#12 DONE` 时镜像尚未导出**，此时 `up -d` 会继续用旧镜像。必须等 `naming to docker.io/library/...:latest done` 后 `up -d --force-recreate`。

---

## 三、不破坏既有功能的确认

- 未删除任何既有路由：`/api/*` 全部保留，`/api/simulation`、`/api/decision/scenario` 为**行为升级**而非移除；请求体向后兼容（旧 `weights: {competition, nearestDistance}` 形状仍可用）。
- 未删除任何数据库字段与历史数据；新增字段/表通过迁移文件引入。
- 未把真实 API 改成 Mock：`amap-webservice` / `amap-poi` 仍走真实高德；无 Key 时按 `NOT_CONFIGURED` 显式报错，不返回假数据。
- 9 个页面路由全部保留：`/dashboard`、`/site-selection`、`/competitor-analysis`、`/business-analysis`、`/ai-agent`、`/scenario-simulation`、`/decision-reports`、`/settings`、`/login`。
