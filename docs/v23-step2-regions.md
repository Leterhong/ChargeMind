# V2.3 第 2 步：全国行政区划体系（数据源 / 模型 / 导入 / 验证）

> 执行时间：2026-12-12　环境：`43.164.0.215` 容器 `chargemind-web-1` / `chargemind-db-1`
> 所有计数与体积均为**真实数据库查询与真实上游调用**结果，未使用任何模拟数据。

---

## 1. 数据源：高德行政区划接口（`/v3/config/district`）

### 1.1 实测事实（决定了整个设计）

| 探测项 | 实测结果 |
|---|---|
| 全量三级 | `keywords=中国&subdistrict=3` → 1 次请求拿到全部层级，约 472 KB，**32–54 s** |
| 响应子级字段 | **`districts`**（`subdistrict` 只是请求参数，两者不同名） |
| `level` 取值 | `country / province / city / district / street` |
| 省级 | **34**（31 大陆省级 + 香港 810000 / 澳门 820000 / 台湾 710000，三者均为 `level=province`） |
| 市级 | 树第二级 416 个，其中 **`level=city` 的是 390 个**；差的 26 个是**港澳辖区**（香港 18 + 澳门 8），它们直接挂在特别行政区下，**港澳没有地级市层** |
| 区县 | **3213** |
| 边界 | `extensions=all` 只返回**被请求层级本身**的 polyline，子级为空 → 区县边界必须逐个 adcode 请求 |
| 边界体积 | 深圳市 79,004 字符 / 3,796 点；广东省 518,792 字符；南山区 15,782 |
| 边界格式 | `lng,lat;lng,lat|...`（多段用 `|`），GCJ02 |
| 错误码 | `status=0 info=INVALID_USER_KEY infocode=10001`（仅此码经过实测确认，其余一律透传原始 info） |

### 1.2 三条必须容忍的"数据怪癖"（都已在代码中处理）

1. **镇街级 adcode 不唯一**：高德对"不设区的地级市"把镇街 adcode 直接沿用地级市码 —— 中山 23 个镇街全是 `442000`、东莞 32 个全是 `441900`、嘉峪关 5 个全是 `620200`。
   → 首次导入直接报错 `ON CONFLICT DO UPDATE command cannot affect row a second time`（真实错误，不是猜测）。处置：**本版只到区县，跳过 street 428 条**，并对 adcode 去重。
2. **直辖市不是 city**：北京 110000 / 上海 310000 / 天津 120000 / 重庆 500000 都是 `level=province`，其下级是「北京城区 110100 / 重庆城区 500100 / 重庆郊县 500200」这类拆分单元（`level=city`）。
   → 若不处理：① 用户选"北京"会被判为非法城市；② **北京坐标会被归到最近的河北城市（廊坊）** —— 这是会直接算错业务数据的错误。处置：直辖市白名单 + 逐级归并规则。
3. **港澳台数据受限**：有区划，但 `citycode` 为 `1852/1853/1886`（与大陆 `0xx` 体系不同），POI/边界覆盖弱。
   → 入库但标 `dataConfidence=partial` + `unsupportedReason`，**不视为可选城市、不纳入正式分析**，界面明示。

---

## 2. 数据模型（迁移 `0004_v23_national_regions`）

新增 5 张表，仅加表/加列、不删不改：

| 模型 | 作用 | 关键设计 |
|---|---|---|
| `AdministrativeRegion` | 全国区划主数据（3638 条） | `adcode` 主键；名称非唯一键；`level/parentAdcode` 支持级联；`dataConfidence` 标注受限地区；`deprecatedAt` 支持失效而不删除 |
| `RegionBoundary` | 边界单独存表 | 省级单条可达 0.5 MB，故**不塞进主表**；`boundaryRef` 引用 |
| `CityDataset` | 城市独立数据集 | `@@unique(cityAdcode, businessType)` —— 结构上禁止城市间共享 |
| `CollectionTask` | 采集任务 | 分片进度 + 心跳 + `errorSummary`，可恢复可重试 |
| `AnalysisRun` | 空间分析留痕 | 记录 `cityAdcode` + `datasetVersion`，回答"这次分析用的哪城哪版数据" |

现有表补列：`Poi.datasetVersion / collectedFromTask`、`Candidate.districtAdcode`、`Simulation.cityKey`、`AgentToolCall.cityKey`、`ApiCallLog.cityKey / taskId`。

---

## 3. 导入机制（`prisma/seed-regions.ts` + `services/region.ts`）

- **一次上游调用**完成省/市/区建库（不是 4065 次逐个请求）。
- **幂等**：以 `adcode` 为冲突键 upsert（`Prisma.sql` 参数化，400 条/批），重复导入不产生重复记录、不报错。
- **失效而非删除**：命中时 `deprecatedAt = NULL / enabled = true`；库内不再出现的旧码不会被自动删除（避免历史数据失联）。
- **拼音/首字母**：`pinyin-pro`（devDependency）+ 多音字覆盖表（重庆/厦门/长沙/长春/长治/六安/丽水/亳州/乐山/蚌埠）；首字母始终由拼音库生成（多音字不影响首字母），**基于简称**生成 → `深圳 → shenzhen / sz`（而非全称的 `shenzhenshi / szs`）。
- 脚本支持 `--probe`：只打印拼音样本与上游连通性，不写库。

### 3.1 实际导入结果（真实计数）

```
country  : 1
province : 34
city     : 390
district : 3213
合计     : 3638
跳过 street: 428（adcode 不唯一）
重复 adcode 组数: 0
数据集版本: 2026-12
```

---

## 4. `cityKey` 值域迁移（V2.2 → V2.3）

`cityKey` 保持列名不变，**值由英文业务键统一为 6 位市级 adcode**：

```sql
UPDATE "Poi" SET "cityKey"='440300' WHERE "cityKey"='shenzhen';  -- 其余两城同理
```

迁移后实测：`Poi` 7 条 → 440300、`Candidate` 14 条 → 440300、`Report` 6 条 → 440300（全部为深圳数据，无跨城误迁）。

**旧值兼容**：`normalizeCityKey()` 接受 `shenzhen|chengdu|hangzhou`，e2e 中刻意保留"切到成都传旧键"的用例，实测归一为 `510100` 成功 —— 旧 Cookie / 旧书签不会失效。

---

## 5. 城市解析规则（`src/lib/city.ts`）

| 规则 | 实现 | 为什么必须这样 |
|---|---|---|
| adcode 为权威 | `resolveCity()` 查区划表 | 全国 416 市无法用英文 key 维护 |
| 区县上溯 | 逐级向上直到 `level=city` | 用户可能从区县进入 |
| 直辖市归并 | 白名单 + 逐级判断"父是直辖市" | 否则北京归到廊坊、重庆城区无法选中 |
| 省级停止上溯 | 到 province 即停 | 否则直辖市会被上溯成"国家"（实测踩过） |
| **不静默回落** | 解析失败返回 `null` / 抛错 | V2.2 的 `isValidCityKey → 深圳` 会把别处数据当深圳数据 |
| 坐标归属阈值 | 最近城市中心 > 120 km → `null` | 否则海上/荒野坐标会被硬归到某个城市 |

---

## 6. 验证结果（全部真实执行）

### 6.1 区划验收 `scripts/verify-v23-region.ts` —— **24/24 通过**

覆盖：四级计数与导入统计一致、adcode 唯一、港澳 partial 且带原因、`440300→深圳市`、旧键 `shenzhen→440300`、区县 `440305→440300`、直辖市 `110000` 可选、`110100→110000`、`500100→500000`、港澳拒绝、不存在码返回 null、深圳坐标→440300、**北京坐标→110000（不落河北）**、远海坐标→null、名称/拼音/首字母/adcode 四类搜索、广东省 21 市、东莞无区县、四级祖先链、**深圳真实边界 79,004 字符 / 3,796 点入库**、二次命中缓存。

### 6.2 回归（未被本次改造破坏）

| 项 | 结果 |
|---|---|
| V2.2 单元测试 | **26/26** |
| V2.2 端到端验收 | **33/33**（含城市隔离、SSRF、限流抗伪造、登出撤销） |
| 页面 | `/dashboard` 等 **8/8 = 200**，登录 200 |
| 容器 | `id -u = 1000`（非 root），`/api/health` = 200 |
| 迁移 | `prisma migrate status` → schema up to date（0001→0004） |

### 6.3 本次修复的真实 bug（不是猜的）

| # | 问题 | 证据 |
|---|---|---|
| 1 | 同批 upsert 主键重复 | 真实报错 `21000 ON CONFLICT DO UPDATE cannot affect row a second time`，根因是 street adcode 沿用市码 |
| 2 | 直辖市被上溯成"国家" | 验收首次运行 `110000 → undefined` |
| 3 | 拆分单元归并未生效 | `110100` 本身 `level=city`，循环未进入 → 归并跳过 |
| 4 | 测试坐标选错 | `(125,45)` 距松原仅约 20 km，`cityFromCoords` 返回 220700 属正确行为，是测试数据错（与 V2.2 POI_B 同类错误） |
| 5 | e2e 断言写死旧 key | 6 处 `cityKey === "shenzhen/chengdu"`，产品返回 adcode 正确，脚本过时 |

---

## 7. 已知限制（如实登记）

1. **港澳台**：有区划、无市级层、POI/边界覆盖弱 → 可选但不可用于正式分析，界面需明示（第 3 步做）。
2. **镇街级未入库**：`street` 共 428 条被跳过（adcode 不唯一）；若后续需要街道级，必须引入复合主键（如 `adcode + name`），属独立改造。
3. **直辖市拆分单元仍在库里**（北京城区等 5 条 `level=city`）：解析层已归并，但选择器的"城市列表"需过滤，第 3 步处理。
4. **边界仅按需**：当前仅深圳已入库；省/市/区县边界在用户浏览时拉取并缓存。
5. **拼音多音字**：覆盖 10 个常见误读城市，其余依赖 `pinyin-pro` 默认读音；错读音只影响拼音搜索，不影响数据。

---

## 8. 下一步（第 3 步：全局城市选择器）

省市区级联 + 名称/拼音/首字母/adcode 搜索 + 最近使用 + 收藏 + 挂到 topbar，并处理港澳与直辖市拆分单元的展示口径。
