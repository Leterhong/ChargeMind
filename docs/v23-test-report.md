# ChargeMind V2.3 测试报告（真实执行结果）

> 执行日期：2026-12-12 ~ 2026-12-13（Asia/Shanghai）
> 执行环境：
> - **本地**：Windows 11 + Node 24.23 + 独立 PostgreSQL 17.10 实例（端口 55432，全新库，迁移 0001→0006 全量应用）
> - **服务器**：`43.164.0.215`（Ubuntu 24.04，Docker Compose，`chargemind-web-1` / `chargemind-db-1`，公网 `http://43.164.0.215:8080`）
> 原则：以下数字全部来自真实终端输出，未使用任何模拟或补写数据。

---

## 1. 总览

| 套件 | 本地 | 服务器 | 说明 |
|---|---|---|---|
| TypeScript 严格检查 | **0 错误** | — | `npx tsc --noEmit`（src + scripts 均在检查范围） |
| 生产构建 | **成功** | **成功** | `npm run build` / `docker compose build web` |
| 单元测试 | **26/26** | **26/26** | V2.1/V2.2 回归（评分、盲区、完整度四概念） |
| 行政区划验收 | **24/24** | **24/24** | 含真实边界拉取与缓存命中 |
| 城市数据集验收 | **10/10** | **10/10** | 三城隔离、完整度口径、389 城市 |
| 迁移统计检查 | **全部通过** | **全部通过** | 4 组一致性断言 + 异常清单 |
| 采集任务验收 | 受配额限制（见 3.6） | **13/13** | 服务器命中缓存，真实入库 3430 条 |
| 端到端验收 | **38/38** | **38/38** | 含 V2.3 页面/上下文/Agent 用例 |

---

## 2. 本地环境（全新库）

### 2.1 初始化

```
prisma migrate deploy  → 0001/0002/0003/0004/0005/0006 全部应用
prisma/seed-regions.ts → country 1 / province 34 / city 390 / district 3213 = 3638，重复 adcode 组数 0
prisma/seed.ts         → seed_done pois=7 candidates=2
```

### 2.2 验收脚本

```
scripts/verify-v23-region.ts     → 通过 24，失败 0
scripts/verify-v23-dataset.ts    → 通过 10，失败 0
scripts/verify-v23-migration.ts  → 迁移统计检查全部通过
scripts/unit-tests.ts            → 通过 26，失败 0
scripts/e2e-tests.mjs            → 通过 38，失败 0
```

关键明细：

- 区划：国 1 / 省 34 / 市 390 / 区县 3213；港澳台 3 个地区 `partial` 且带原因；
  `440300→深圳市`、旧键 `shenzhen→440300`、区县 `440305→440300`、`110100→110000`、
  `500100→500000`、港澳拒绝、远海坐标拒绝归属；
  名称/拼音/首字母/adcode 四类搜索；广东省 21 市；东莞无区县；四级祖先链；
  **深圳边界 79,004 字符 / 3,796 点真实入库，第二次命中缓存**。
- 数据集：深圳 7 POI / 2 候选（完整度 10%）、成都/杭州 `not_started`；
  唯一约束生效（重复刷新仍 1 条）；389 个可选城市、无直辖市拆分单元；
  **受控用例**：临时写入非注册表类别 `industrial_park` 后完整度仍为 0、该类别被标注为 unknown 且数据不删。
- 迁移：所有非空 `cityKey` 均为 6 位 adcode；候选与 adcode 归属一致；深圳数据中无外省 adcode；
  无法归属的 `AgentToolCall`/`ApiCallLog` 保持 NULL 并列出（本地新库为 0/243 条）。
- 端到端：见第 4 节。

### 2.3 本地采集（配额边界实测）

本地全新库没有 POI 缓存，高德账号当日配额已接近耗尽：

```
任务 totalUnits=432（无区划边界时按中心 ± 估算范围），执行到 cursor=140 时
doneUnits=59 / failedUnits=81 / poiUpserted=5，失败原因全部为
infocode=10045 USER_ABROAD_DAILY_QUERY_OVER_LIMIT
```

结论：**失败原因被如实记录**，但"整城成功采集"在本地无法完成。
该项改在服务器用已有缓存复验（见 3.6），属第三方配额限制，不是代码缺陷。

---

## 3. 服务器环境（升级部署后）

### 3.1 部署

```
git archive HEAD → scp → 解包（保留 .env）→ docker builder prune（回收 5.76 GB）
docker compose build web → " web  Built" → up -d --force-recreate web
entrypoint: migrations applied / administrative regions: 3638 (skip import) / starting on :3000
/api/health = 200，容器 healthy
```

### 3.2 回归

```
unit-tests.ts            → 26/26
verify-v23-region.ts     → 24/24
verify-v23-dataset.ts    → 10/10（深圳 4495 POI，来源分布 amap_cache 2563 / amap_webservice 1930 / stage0 2）
verify-v23-migration.ts  → 全部通过
e2e-tests.mjs            → 38/38（BASE=http://43.164.0.215:8080）
```

### 3.3 采集任务（真实执行，命中 24h 缓存）

```
[1] 南山区网格 120 个（估算=false，使用真实边界）
[2] 任务创建 totalUnits=120
[3] 最终状态=partial  doneUnits=99/120  failedUnits=21
    poiUpserted=3430  cacheHits=99  requestCount=120
[4] 深圳 POI 4495 → 4495（幂等，无重复）；成都 0（隔离）
[4.5] 失败原因可追溯：21 条 errorSummary，首条「高德 Web 服务调用失败（10045）」
[4.6] 中断任务重试：status=succeeded cursor=120/120，attempts=1，口径说明未丢
[5] recoverInterrupted 可运行
== 结果：通过 13，失败 0 ==
```

### 3.4 数据集状态（采集结束后不再卡在 collecting）

| cityAdcode | status | recordCount | candidatesCount | completeness |
|---|---|---|---|---|
| 440300 深圳 | partial | 4495 | 14 | 0.10 |
| 510100 成都 | not_started | 0 | 0 | 0 |
| 330100 杭州 | not_started | 0 | 0 | 0 |

### 3.5 API 证据（真实请求）

```
page /cities             → 200 rendered
page /cities/440300      → 200 rendered
page /cities/510100      → 200 rendered
GET /api/city/datasets   → totalCities=389 totalPoi=4495 byStatus={partial:1, not_started:388}
dataset 440300           → recordCount=4495 status=partial completeness=0.1
tasks 440300             → count=6 latest=succeeded 120/120 failed=0 upserted=100
search 杭州              → adcode=330100
广东省可选城市            → 21
boundary 440300          → available=true pointCount=3796 fromCache=true
北京市(直辖市)            → ["110000"]（返回自身，不出现"北京城区"）
东莞区县(直筒子市)        → 0（明确空态）
switch 999999            → 422 INVALID_INPUT（不静默换城）
```

### 3.6 端到端（服务器）

与本地一致的 38/38，其中 V2.3 专项：

- 8 个业务页面 + `/cities` 全部 200；
- `/cities` 含真实概览与"深圳市"行；
- 切到成都：页面显示成都、SSR 中无深圳候选/POI、**地图中心字段为成都行政区划中心（104.066301 / 30.572961）**、空态提示出现；
- 无效 Cookie `999999`：页面 200 且提示"城市已回退"，不再 500；
- AI Agent 收到"分析成都…"而当前城市为深圳：拒绝并提示先切换。

---

## 4. 16 类必测用例映射

| # | 用例 | 覆盖位置 | 结果 |
|---|---|---|---|
| 1 | 全国行政区划数据导入 | region[1] + seed-regions 输出 | 3638 条，重复 0 |
| 2 | 行政区划代码唯一性 | region[1] `adcode 唯一` | 0 重复组 |
| 3 | 省市区级联 | region[4] 广东省 21 市 / 深圳 9 区 / 东莞 0 区县 | 通过 |
| 4 | 城市名称搜索 | region[4] 杭州 / sz / chengdu / 4403 + API 证据 | 通过 |
| 5 | 城市切换 | e2e[7] 切成都→切深圳；旧键兼容 | 通过 |
| 6 | 城市地图定位 | e2e[9] SSR 中心坐标 = 行政区划中心；边界中心 | 通过（数据链路） |
| 7 | 城市边界加载 | region[5] 79,004 字符 / 3,796 点 + 缓存 | 通过 |
| 8 | 城市数据集创建 | dataset[1][2] 三城各一条 + 唯一约束 | 通过 |
| 9 | 不同城市 POI 隔离 | e2e[7] 成都 0；collect[4] 成都 0 | 通过 |
| 10 | 不同城市候选点隔离 | e2e[7] 成都候选 0、跨城评分 422 | 通过 |
| 11 | 历史数据迁移 | verify-v23-migration（4 组断言 + 清单） | 通过 |
| 12 | 采集任务创建 | collect[2] totalUnits=120 | 通过 |
| 13 | 采集任务失败重试 | collect[4.6] 中断续跑 + attempts=1 | 通过 |
| 14 | 城市数据完整度计算 | dataset[4] 一致性与受控用例 | 通过 |
| 15 | 城市无数据空状态 | e2e[7][9] 成都空态 + 覆盖分析 emptyReason | 通过 |
| 16 | 多城市页面上下文一致性 | e2e[9] 8 页 200 / 无残留 / 回退 / Agent 拒绝 | 通过 |

---

## 5. 未自动化 / 未验证项（如实登记）

| 项 | 原因 | 影响 |
|---|---|---|
| 高德 JSAPI 地图的实际渲染（瓦片、边界描边、下钻点击、缩放动画） | 该环境未配置 JSAPI Key（`.env` 中为空），且未接入浏览器自动化 | 数据链路（中心/边界/层级）已验证，像素级效果未验证 |
| 城市选择器的真实点击/键盘交互 | 未接入浏览器自动化 | 组件逻辑与接口已验证，交互体验未自动化 |
| 行政区划"增量更新/失效"真实场景 | 上游当日未发生区划调整 | upsert/`deprecatedAt`/去重逻辑已实现，缺真实变更样本 |
| 整城全量采集 | 高德账号当日配额（10045） | 已用缓存复验任务机制；全量采集需配额充足时执行 |
| 高德商用授权范围 | 需账号方确认 | 不改变本期接入方式 |

---

## 6. 复现命令

```bash
# 本地
npx prisma migrate deploy && npm run db:seed && npm run db:seed:regions
npm run typecheck && npm run test:unit
npm run verify:regions && npm run verify:datasets && npm run verify:migration
npm run build && npm start & ADMIN_PASSWORD=*** AMAP_BASE=http://127.0.0.1:3000 npm run test:e2e

# 服务器
docker exec chargemind-web-1 npx tsx scripts/unit-tests.ts
docker exec chargemind-web-1 npx tsx scripts/verify-v23-region.ts
docker exec chargemind-web-1 npx tsx scripts/verify-v23-dataset.ts
docker exec chargemind-web-1 npx tsx scripts/verify-v23-collect.ts
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/e2e-tests.mjs
```
