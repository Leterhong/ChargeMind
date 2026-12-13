# ChargeMind V2.3 测试报告（真实执行结果）

> 执行日期：2026-12-12 ~ 2026-12-13（Asia/Shanghai）
> 执行环境：
> - **本地**：Windows 11 + Node 24 + 独立 PostgreSQL 17.10（端口 55432，全新库，迁移 0001→0006 全量应用）
> - **服务器**：`43.164.0.215`（Docker Compose，`chargemind-web-1` / `chargemind-db-1`，公网 `http://43.164.0.215:8080`）
> - **浏览器**：ego-lite（Chromium）真实操作线上站点，截图存于 `docs/assets/v23/`
> 原则：以下数字全部来自真实终端输出与真实页面操作，未使用任何模拟数据。

---

## 1. 总览

| 套件 | 本地 | 服务器 | 说明 |
|---|---|---|---|
| TypeScript 严格检查 | **0 错误** | — | `npx tsc --noEmit`（src + scripts 均在检查范围） |
| 生产构建 | **成功** | **成功** | `npm run build` / `docker compose build web` |
| 单元测试 | **26/26** | **26/26** | 评分、盲区、完整度四概念等回归 |
| 行政区划验收 | **26/26** | **26/26** | 含真实边界、直辖市、港澳台受限继承 |
| 区划增量更新与失效标记 | **12/12** | **12/12** | 真实导入 2 次（旧码失效、幂等、拼音/搜索不受损） |
| 城市数据集验收 | **10/10** | **10/10** | 369 可分析城市、三城隔离、完整度口径 |
| 迁移统计检查 | **全部通过** | **全部通过** | 4 组一致性断言 + 异常清单 |
| 采集任务验收（缓存命中） | — | **13/13** | 120 单元、99 缓存命中、21 条 10045 失败可追溯 |
| 采集任务（无缓存真实采集） | 受配额限制 | 部分完成 | 盐田区 432 单元：29 成功 / 478 次 upsert / 144 失败（10045），后取消 |
| 端到端验收 | **40/40** | **40/40** | 认证、SSRF、限流、城市隔离、V2.3 页面/Agent/采集校验 |
| 浏览器交互验收 | — | **9 项通过** | 登录、搜索切换、刷新恢复、最近/收藏、369 列表、边界、地图定位、采集面板、省下钻 |

---

## 2. 本地环境（全新库）

### 2.1 初始化

```
prisma migrate deploy  → 0001/0002/0003/0004/0005/0006 全部应用
prisma/seed-regions.ts → country 1 / province 34 / city 390 / district 3213 = 3638，重复 adcode 组数 0
prisma/seed.ts         → seed_done pois=7 candidates=2
```

### 2.2 验收脚本（真实执行）

```
scripts/verify-v23-region.ts          → 通过 26，失败 0
scripts/verify-v23-region-update.ts   → 通过 12，失败 0
scripts/verify-v23-dataset.ts         → 通过 10，失败 0
scripts/verify-v23-migration.ts       → 迁移统计检查全部通过
scripts/unit-tests.ts                 → 通过 26，失败 0
scripts/e2e-tests.mjs                 → 通过 40，失败 0
```

关键明细：

- 区划：3638 条；港澳台 3 省 `partial` 且带原因；**台湾 20 市继承受限**（710400 → partial）；
  `440300→深圳市`、旧键 `shenzhen→440300`、区县 `440305→440300`、`110100→110000`、
  `500100→500000`；名称/拼音/首字母/adcode 四类搜索；搜索「台北」返回 0 条；
  广东省 21 市；东莞无区县；四级祖先链；**深圳边界 79,004 字符 / 3,796 点，二次命中缓存**。
- 增量/失效：植入旧码 999999 → 全量导入后 `enabled=false + deprecatedAt` 且**未删除**；
  再次导入 `deprecated=0`、总数不变、adcode 无重复；`datasetVersion` 更新、拼音 `shenzhen/sz` 与搜索不受影响。
- 数据集：深圳 7 POI / 2 候选；成都/杭州 `not_started`；唯一约束生效；
  **可分析城市 369**（385 − 台湾 20 + 4 直辖市），无直辖市拆分单元；
  完整度只统计注册表 10 类（受控写入 `industrial_park` 后仍为 0 且被标注）。
- 迁移：所有非空 `cityKey` 均为 6 位 adcode；候选与 adcode 归属一致；深圳数据无外省 adcode；
  无法归属的 `AgentToolCall` / `ApiCallLog` 保持 NULL 并列出。

### 2.3 本地采集（配额边界实测）

```
任务 totalUnits=432（无区划边界时按中心 ± 估算范围），执行到 cursor=140 时
doneUnits=59 / failedUnits=81 / poiUpserted=5，失败原因全部为
infocode=10045 USER_ABROAD_DAILY_QUERY_OVER_LIMIT
```

结论：**失败原因被如实记录**；"整城成功采集"在本地无法完成，属第三方配额限制（见 3.6）。

---

## 3. 服务器环境（升级部署后）

### 3.1 部署

```
git archive HEAD → scp → 解包（保留 .env）→ docker builder prune（每次回收约 5.8 GB）
docker compose build web → " web  Built" → up -d --force-recreate web
entrypoint: migrations applied / administrative regions: 3638 (skip import) / starting on :3000
/api/health = 200，容器 healthy
```

### 3.2 回归（全部真实执行）

```
unit-tests.ts                 → 26/26
verify-v23-region.ts          → 26/26
verify-v23-dataset.ts         → 10/10（深圳 4514 POI；来源 amap_cache 2377 / amap_webservice 2135 / stage0 2）
verify-v23-migration.ts       → 全部通过
verify-v23-region-update.ts   → 12/12
verify-v23-collect.ts         → 13/13（120 单元，99 缓存命中，21 条 10045，重试 120/120、attempts=1）
e2e-tests.mjs                 → 40/40（BASE=http://43.164.0.215:8080）
```

### 3.3 采集任务（无缓存真实采集 + 取消）

盐田区 440308 × 充电站（432 单元，无缓存）：

```
进度：doneUnits=29 / failedUnits=144 / poiUpserted=478
失败原因：高德 Web 服务调用失败（10045）——账号当日配额耗尽（真实边界）
取消：DELETE /api/collect/tasks/{id} → 200，runner 在下一分片前停止，状态保持 cancelled
数据集：采集结束后强制重算 → status=partial（4514 POI），不再卡在 collecting
```

### 3.4 数据集状态

| cityAdcode | status | recordCount | candidatesCount | completeness |
|---|---|---|---|---|
| 440300 深圳 | partial | 4514 | 14 | 0.10 |
| 510100 成都 | not_started | 0 | 0 | 0 |
| 330100 杭州 | not_started | 0 | 0 | 0 |

### 3.5 API 证据（真实请求）

```
page /cities             → 200 rendered
page /cities/440300      → 200 rendered
page /cities/510100      → 200 rendered
GET /api/city/datasets   → totalCities=369 totalPoi=4514 byStatus={partial:1, not_started:368}
dataset 440300           → recordCount=4514 status=partial completeness=0.1
tasks 440300             → 多条任务；cancelled/succeeded/partial 与失败原因均可查
search 杭州              → adcode=330100
搜索 台北                → 0 条（受限地区不进入选择器）
广东省可选城市            → 21
boundary 440300          → available=true pointCount=3796 fromCache=true
北京市(直辖市)            → ["110000"]（返回自身，不出现"北京城区"）
东莞区县(直筒子市)        → 0（明确空态）
switch 999999            → 422 INVALID_INPUT
switch 710400            → 422（数据受限）
采集 440300 + 区县 510104 → 422（跨城区县被拒绝）
```

### 3.6 端到端（服务器）

40/40，其中 V2.3 专项：

- 8 个业务页面 + `/cities` 全部 200；
- `/cities` 概览 **369 城**、深圳行、无港澳台；
- 切到成都：页面显示成都、无深圳残留、**地图中心=成都行政区划中心 104.066301/30.572961**、空态提示；
- 无效 Cookie `999999`：200 且提示"城市已回退"；
- 受限城市 710400：422；
- AI Agent 跨城任务：拒绝并提示先切换；
- 采集跨城区县/受限城市：422（不消耗配额）。

### 3.7 浏览器交互验收（ego-lite 真实操作）

| # | 操作 | 结果 | 截图 |
|---|---|---|---|
| 1 | 管理员登录 → 总览 | 深圳 4495/4493/14/12，配置状态全"就绪" | `assets/v23/01-dashboard-shenzhen.png` |
| 2 | 顶栏选择器搜索「杭州」→ 点选 | 页面切到杭州（adcode 330100），显示"尚未建立数据"空态 | — |
| 3 | 刷新页面 | 仍为杭州（Cookie 恢复），非默认深圳 | — |
| 4 | 重新打开选择器 | 最近使用=杭州市、收藏=杭州市（显示名称，非 adcode） | `assets/v23/02-city-selector-recent-fav.png` |
| 5 | 省→市级联 + 区县 | 广东省 21 市；深圳市 9 区；点"定位"切到南山区所属城市 | — |
| 6 | `/cities` | 覆盖城市 369、共 369 个城市、无台北/台中 | `assets/v23/03-cities-369.png` |
| 7 | `/cities/440300` | 真实边界多边形（主体+岛屿）自动缩放完整显示 | `assets/v23/04-city-boundary.png` |
| 8 | `/site-selection` | 地图瓦片正常，中心为杭州（切城后地图跟随） | `assets/v23/05-site-selection-hangzhou.png` |
| 9 | 城市详情采集面板 | 创建任务（777 分片）→ 进度轮询 → 取消；失败原因列显示"10045 共 144 条失败明细" | `assets/v23/06-collection-panel.png` |
| 10 | 区划地图下钻 | 全国 → 广东省（边界绘制），侧栏列出广东省城市 | 见下 |

> 浏览器验收期间发现并修复了 4 个只有真实操作才会暴露的问题（见验收报告第 1 节）：
> 最近/收藏只显示 adcode、省份可收藏但不可切换、边界多段只画一个小岛/缩放不对、下钻列表永久"加载中"。

---

## 4. 16 类必测用例映射（+1 项增量更新）

| # | 用例 | 覆盖位置 | 结果 |
|---|---|---|---|
| 1 | 全国行政区划数据导入 | region[1] + seed-regions 输出 | 3638 条，重复 0 |
| 2 | 行政区划代码唯一性 | region[1] `adcode 唯一` | 0 重复组 |
| 3 | 省市区级联 | region[4] 广东 21 市 / 深圳 9 区 / 东莞 0 区县 | 通过 |
| 4 | 城市名称搜索 | region[4] 杭州 / sz / chengdu / 4403 + 浏览器搜索 | 通过 |
| 5 | 城市切换 | e2e[7] + 浏览器操作 + 刷新恢复 | 通过 |
| 6 | 城市地图定位 | e2e[9] SSR 中心坐标 + 浏览器地图中心 | 通过 |
| 7 | 城市边界加载 | region[5] 79,004 字符 / 3,796 点 + 浏览器边界截图 | 通过 |
| 8 | 城市数据集创建 | dataset[1][2] 三城各一条 + 唯一约束 | 通过 |
| 9 | 不同城市 POI 隔离 | e2e[7] 成都 0；collect[4] 成都 0 | 通过 |
| 10 | 不同城市候选点隔离 | e2e[7] 成都候选 0、跨城评分 422 | 通过 |
| 11 | 历史数据迁移 | verify-v23-migration（4 组断言 + 清单） | 通过 |
| 12 | 采集任务创建 | collect[2] + 浏览器面板创建 | 通过 |
| 13 | 采集任务失败重试 | collect[4.6] 中断续跑 + attempts=1 | 通过 |
| 14 | 城市数据完整度计算 | dataset[4] 一致性与受控用例 | 通过 |
| 15 | 城市无数据空状态 | e2e[7][9] + 浏览器杭州空态 | 通过 |
| 16 | 多城市页面上下文一致性 | e2e[9] 8 页 200 / 无残留 / 回退 / Agent 拒绝 | 通过 |
| 17 | 区划增量更新与失效标记 | region-update 12/12 | 通过 |

---

## 5. 未自动化 / 未验证项（如实登记）

| 项 | 原因 | 影响 |
|---|---|---|
| 整城全量采集（全部类别、全部分片成功） | 高德账号当日配额（10045），实测约 100 次周边查询即耗尽 | 机制已验证（缓存复验 120/120；无缓存真实采集 478 次 upsert）；全量需配额充足 |
| 多副本部署下采集 runner | 当前为单副本进程内实现 | 未实现独立 worker（已知限制） |
| 港澳台正式分析 | 数据源覆盖弱，政策上不参与 | 已按"仅浏览"实现，未做 POI 覆盖验证 |
| 视觉回归（响应式/多浏览器） | 未接入视觉基线 | 主流程截图已存档，非像素级回归 |
| 高德商用授权范围 | 需账号方确认 | 不改变本期接入方式 |

---

## 6. 复现命令

```bash
# 本地
npx prisma migrate deploy && npm run db:seed && npm run db:seed:regions
npm run typecheck && npm run test:unit
npm run verify:regions && npm run verify:region-update && npm run verify:datasets && npm run verify:migration
npm run build && npm start & ADMIN_PASSWORD=*** AMAP_BASE=http://127.0.0.1:3000 npm run test:e2e

# 服务器
docker exec chargemind-web-1 npx tsx scripts/unit-tests.ts
docker exec chargemind-web-1 npx tsx scripts/verify-v23-region.ts
docker exec chargemind-web-1 npx tsx scripts/verify-v23-region-update.ts
docker exec chargemind-web-1 npx tsx scripts/verify-v23-dataset.ts
docker exec chargemind-web-1 npx tsx scripts/verify-v23-collect.ts
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/e2e-tests.mjs
```
