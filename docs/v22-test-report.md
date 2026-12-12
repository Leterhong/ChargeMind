# V2.2 自动化测试报告（真实执行）

- 环境：`43.164.0.215` / 容器 `chargemind-web-1`（Node 22 / Next 15.5.29 / 非 root uid=1000）
- 执行时间：2026-12-12
- 结果：**单元 26/26 通过；端到端 33/33 通过；页面 8/8 = 200；TypeScript 0 错误；Docker 构建 exit 0**

---

## 1. 单元测试 `scripts/unit-tests.ts`

命令：`docker exec chargemind-web-1 npx tsx scripts/unit-tests.ts` → 退出码 0。

| 分组 | 用例数 | 结果 |
|---|---|---|
| [1] 距离计算 | 3 | ✓ |
| [2] 权重归一（含全 0 抛错、负数忽略） | 4 | ✓ |
| [3] 缺失数据不默认满分 | 4 | ✓ |
| [4] 指标快照去重（实时/库内按 ID） | 2 | ✓ |
| [5] 覆盖盲区（多半径真实调用） | 3 | ✓ |
| [6] 引擎确定性 | 1 | ✓ |
| [7] 证据链公式字典 | 1 | ✓ |
| **[8] V2.2 子类目部分失败 / 零结果 / 全失败** | **8** | **✓** |

V2.2 新增 8 例明细：

1. residential 成功 / office 失败 → demand 不可评估、`partial=true`、参考分存在、`missing` 含 office
2. office 成功 / residential 失败 → 方向对称
3. mall 成功 / consumption 失败 → commercial 不可评估 + 参考分
4. 充电站成功但 0 条 → competition=100（有效 0 值）；coverage 不可量化（参考 100）
5. 全部类别成功 → 六维可评估、完整度 1.0、状态 complete、可信度 high
6. 多维失败 → insufficient + 不参与排名 + 完整度 <0.5
7. 改权重 → 完整度/可评估比例不变、总分变化（四概念分离）
8. 完整度按采集项 → 2/7 ≈ 0.286

## 2. 端到端验收 `scripts/e2e-tests.mjs`

命令：`docker exec -e ADMIN_PASSWORD=*** -e AMAP_BASE=http://127.0.0.1:3000 chargemind-web-1 node scripts/e2e-tests.mjs` → 退出码 0。

| 分组 | 用例数 | 结果 | 关键证据 |
|---|---|---|---|
| [1] 健康/响应头/准入 | 7 | ✓ | health 输出 `security.issues=["cookie_not_secure","https_not_enforced"]`（HTTP 演示部署的如实报告）；`nosniff`/`DENY`/`Referrer-Policy` 齐全；未登录 API 401、页面 307 |
| [2] SSRF | 9 | ✓ | 8 类目标拦截（`BLOCKED_TARGET`/`INVALID_INPUT`），合法 https 保存且不回显 Key |
| [3] 高德取数与状态 | 2 | ✓ | 检索 10 条真实 POI；周边 **10 类**每类都有 `status/source/fromCache` |
| [4] 覆盖盲区 | 1 | ✓ | `cityKey=shenzhen`，三档半径，500m 覆盖率 22% |
| [5] 评分四要素 | 2 | ✓ | 完整度 71% / 可评估比例 67% / 可信度 medium；每维带 `inputs.required`；部分取数带参考分 |
| [6] 情景模拟 | 1 | ✓ | 12 格矩阵，极差 37.6 分 |
| [7] **城市隔离** | 6 | ✓ | 见下表 |
| [8] 报告 | 2 | ✓ | 报告 `city=shenzhen`，7 章节，导出 HTML 含 `@page` |
| [9] 登出撤销 | 2 | ✓ | API 401 + **页面 307**（SSR 与 API 一致） |
| [10] 限流抗伪造 | 1 | ✓ | 8 次错误密码各带不同 `X-Forwarded-For`，第 6 次 429 |

### 城市隔离用例明细

| 用例 | 结果 |
|---|---|
| 切换到成都 → `hasData=false`，缺失 3 项 | ✓ |
| 成都候选列表 0 条，且无任何 `cityKey≠chengdu` 记录 | ✓ |
| 成都 POI 列表 0 条 | ✓ |
| 成都提交深圳候选评分 → 422，消息含"城市" | ✓ |
| 成都覆盖接口 → `blindspots=null` + "本城市尚无充电站 POI…（不是"没有盲区"）" | ✓ |
| 切回深圳 → 候选 14 个恢复 | ✓ |

## 3. TypeScript 检查

`docker exec chargemind-web-1 npx tsc --noEmit` → 无输出（0 错误）。

**检查范围已扩大（V2.2 修正）**：原 `tsconfig.json` 的 `exclude` 里显式含 `"scripts"`，导致测试脚本完全不在类型检查范围内。
`scripts/unit-tests.ts` 里三个 `coverageBlindspots()` 调用全都漏了必填的 `cityKey`，tsc 却一路放行，错误只到运行时才暴露。
现已从 `exclude` 移除 `scripts`，`npx tsc --noEmit` 覆盖 `src` + `scripts`，同类漏传在本地即可拦住。

修复过程中的类型问题（已解决，记录以免复发）：
- `SessionPayload` 需从 `auth-token` 导出而非 `auth`；
- Prisma 生成的 `CandidateCreateInput` 新增必填 `cityKey` → `seed.ts` 补字段；
- `progress` 变量 `undefined` 与 `null` 区分（`noUncheckedIndexedAccess`）；
- **`scripts/` 未纳入 tsc** → 单测漏传必填参数未被发现（见下节 CI 首跑失败）。

## 4. 构建与运行

| 项 | 结果 |
|---|---|
| `docker compose build web`（`npm ci` 严格模式） | exit 0，`npm ci` 通过（lockfile 有效） |
| 镜像非 root | `id -u` = 1000 |
| `/api/health` | 200 |
| 页面 8/8 | 全部 200 |
| 数据库迁移 | `0001/0002/0003` 全部 finished |
| 城市回填 | Poi 7/7、Candidate 14/14、SupplySnapshot 1/1 → shenzhen；`cityKey IS NULL` = 0 |

## 5. GitHub Actions CI（已实际运行）

CI 文件 `.github/workflows/ci.yml` 推送后真实执行，**第 1 次运行失败**，已定位修复。

| 项 | 结果 |
|---|---|
| run #1（commit `79a7177`） | **失败**：job「类型检查与单元测试」exit 1；job「生产构建」通过 |
| 失败步骤 | 单元测试（`npx tsx scripts/unit-tests.ts`），tsc 与 `prisma migrate deploy` 均通过 |
| 根因 | 用例「未传站点时回落库内样本」直接查库取真实站点。CI 的 Postgres 是空库（只迁移、未 seed），`coverageBlindspots` 抛 `NOT_FOUND` → 用例失败。容器内能过是因为库里有深圳 7 条站点 |
| 连带发现 | 该调用**漏传必填 `cityKey`**（运行时为 `undefined`，Prisma 会忽略该条件变成全库查询）；本应被 tsc 拦住，但 `tsconfig.json` 的 `exclude` 含 `scripts`，测试脚本不在检查范围 |
| 修复 1 | 用例改为自建 2 条临时站点（独立城市键 `unit_test_city`），断言精确为 `stationCount === 2` / `stationSource === db_sample`，`finally` 清理；另加「换空城市必须拒绝而非伪造无盲区」断言 |
| 修复 2 | `tsconfig.json` 移除 `exclude: scripts`，tsc 现覆盖测试脚本 |
| 修复验证 | 在服务器真实新建空库 `chargemind_ci` → `prisma migrate deploy` → 单测 **26/26 通过**；对照跑修复前写法 → `OLD_CASE_FAILED: 城市 undefined 的充电站样本不存在`，确证即 CI 失败原因；临时库与临时脚本已删除，库内 `ut-*` 残留 = 0 |
| 数据洁癖 | 用例不依赖外部数据、不污染业务城市（`cityKey = unit_test_city`，跑完删除） |

CI 首跑同时暴露的次要提示（不影响功能）：`actions/checkout@v4` 与 `actions/setup-node@v4` 触发 GitHub 的 Node 20 弃用警告，后续可升级到 v5。

## 6. 未执行/未覆盖（如实标注）

| 项 | 状态 |
|---|---|
| 浏览器端交互（点击搜索结果定位、路线绘制视觉效果） | **未自动化**：已实现并通过 SSR 渲染检查，但未做 Playwright E2E（本轮环境无浏览器依赖） |
| 并发/长稳压测 | 未执行 |
| AI 解读链路 | 未执行（需用户自备模型与 Key，按约束不在测试中发起外部调用） |
| 限流跨副本行为 | 未执行（进程内实现，多副本需 Redis） |

## 7. 测试可复现命令

```bash
# 单元
docker exec chargemind-web-1 npx tsx scripts/unit-tests.ts

# 端到端（限流为进程内，重跑前先重启容器）
docker restart chargemind-web-1 && sleep 20
docker exec -e ADMIN_PASSWORD=<口令> -e AMAP_BASE=http://127.0.0.1:3000 \
  chargemind-web-1 node scripts/e2e-tests.mjs

# 类型
docker exec chargemind-web-1 npx tsc --noEmit
```
