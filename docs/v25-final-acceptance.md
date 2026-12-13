# ChargeMind V2.5 最终验收报告：AI 智能选址与投资决策智能体

> 验收日期：2026-12-13　版本：V2.5（基线 V2.4 `7a947b7`）
> 代码提交：`90114f8` 及后续验收修复；线上 `http://43.164.0.215:8080`（`chargemind-web-1`）
> 方式：源码审计 + 真实 PostgreSQL + HTTP API + 真实 Chromium 操作 + 服务本机并发测试；**未使用 Mock 城市数据冒充真实分析**。
> 测试环境：深圳 4972 个充电站、2037 条需求 POI（amap_cache）；成都 0 条。

---

## 0. 结论摘要

**达到 V2.5 正式验收标准（有条件通过）。**

- AI 选址智能体**真实调用 V2.4 空间分析工具**：一次任务 10 次工具调用（数据集/质量/覆盖/密度/竞争/盲区/机会/候选/比较/报告），证据链 9 条，全部可回溯到 `SpatialAnalysisResult.id`；
- 深圳真实数据产出 3 个候选区域，机会分与 V2.4 结果逐项一致（Top1 53.7 = 53.7）；
- 成都数据不足时**拒绝生成候选**，明确说明原因并生成说明报告；
- 取消/重试、多轮需求合并、跨城 403、报告追溯、密钥脱敏均已实测；
- 条件：真实模型供应商连接/原生工具调用探测尚未用真实 Key 验证（E 类）；需求 POI 空间偏置仍在（E/D 类）；多用户体系未建设（当前单管理员架构）。

---

## 1. V2.5 功能完成情况

| # | 功能 | 状态 | 证据 |
|---|---|---|---|
| 1 | 开发前审计 | ✅ | `docs/v25-audit.md` |
| 2 | 模型配置扩展（超时/Token/工具声明/能力备注） | ✅ | `ModelConfig` + `/api/model-config` + 设置页 |
| 3 | 模型连接测试 / 工具调用能力探测 | ✅ 已开发；⚠ 未用真实 Key 验证 | `/api/model-config/test`；不存在配置 404，不自动调用 |
| 4 | 自然语言需求理解 | ✅ | 预算 100 万、3 个、住宅+商业 全部提取；缺预算/数量追问 |
| 5 | 多轮需求修改 | ✅ | "预算改 80、优先办公" → 预算 80、数量 3/城市保留 |
| 6 | 结构化需求确认与来源标注 | ✅ | explicit/context/default 逐项显示，确认后才建任务 |
| 7 | 任务规划与执行 | ✅ | 10 步任务、进度 100%，失败步骤显示原因 |
| 8 | 工具注册中心（14 个） | ✅ | `get_city_*` 5 + `analyze_*` 5 + 候选 4（含 compare） |
| 9 | V2.4 五类空间分析接入 | ✅ | 工具证据 source=`SpatialAnalysisResult`，结果 ID 可查 |
| 10 | 候选筛选与比较 | ✅ | 3 个候选；不凑数（成都 0） |
| 11 | 决策与不确定性 | ✅ | 推荐 #1，3 条不确定性，禁止收益承诺 |
| 12 | 证据链 | ✅ | 9 条 `AgentEvidence`，含来源/城市/参数/算法版本 |
| 13 | 决策报告 + HTML/PDF 导出 | ✅ | 13 章节、9 条证据；导出含免责声明 |
| 14 | AI 工作台（三栏） | ✅ | 历史任务/对话/需求卡/步骤/工具/候选/地图/报告/质量 |
| 15 | 地图联动 | ✅ | 3 个候选色块、点击候选切换地图中心 |
| 16 | 任务取消/重试 | ✅ | 服务本机：running 20% → cancelled；无候选/报告；重试成功 3 候选 |
| 17 | 数据质量评估 | ✅ | 代表性 low（500m 占用 1.6%、头部 30%）；候选置信度强制降级 |
| 18 | 重复设施识别 | ✅ | 近似 1594 对、同名异坐标 3 对；只标记不删除 |
| 19 | 多城市权限 | ✅ | 成都提深圳 422；跨城读任务 403；列表按城市隔离 |
| 20 | 数据库迁移 0008 | ✅ | migrate status up to date，schema diff 0 |

![工作台](assets/v25/01-workbench.png)
![结构化需求](assets/v25/02-requirement.png)
![执行过程](assets/v25/03-execution.png)
![候选与地图](assets/v25/04-candidates.png)

---

## 2. AI Agent 架构

```
用户自然语言
  → requirements.ts（规则解析 + 多轮合并 + 明确/推断标注 + 追问）
  → 用户确认（结构化表单）
  → executor.ts（AgentTask 生命周期、10 步确定性规划、超时/取消/重试/代次校验）
  → tools.ts（14 个工具，zod 参数校验、城市校验、证据元数据）
  → V2.4 runSpatialAnalysis（覆盖/密度/竞争/盲区/机会）
  → AgentCandidate / AgentDecision（真实指标 + 优势/风险/待调查）
  → AgentEvidence（来源 ID/城市/参数/算法版本）
  → report.ts（复用 ReportContent/HTML 导出）
  → 工作台三栏（对话/任务/候选/地图/报告）
```

**边界**：模型不接触数据库、不直接执行工具；工具选择与执行由服务端确定性规划器完成。模型仅可选用于需求解析辅助与定性解读（本次未配置真实供应商，因此未启用）。

**文件**：`src/lib/ai-agent/{types,requirements,tools,executor,report}.ts`、`src/services/data-quality.ts`、`src/app/api/agent/*`、`src/features/ai-agent/investment-workbench.tsx`。

---

## 3. 模型供应商配置

- 无默认供应商/默认 Key；未配置不发起任何模型请求。
- 字段：名称、展示名、modelId、Base URL（https）、协议、Key（AES-256-GCM）、超时（3s–120s）、最大输出（128–32000）、工具调用声明、能力备注。
- 接口只返回 `apiKeyHint`，不回传明文/密文；日志只记录 configId/modelId/host。
- 新增测试：`POST /api/model-config/test`（chat / tools）；工具探测只有上游真实返回 `tool_calls` 才标记 supported，否则 unsupported。
- **未验证**：没有用户真实模型 Key，连接测试与工具探测仅验证了"不存在配置 → 404、不自动调用"；这是 E 类第三方依赖。

---

## 4. 工具注册中心（14 个）

| 工具 | 说明 | 底层 |
|---|---|---|
| get_city_dataset | 数据集状态/完整度/更新时间 | CityDataset |
| get_city_data_quality | 需求代表性/重复/风险 | data-quality.ts |
| get_city_facilities | 充电设施数量/样本 | Poi |
| get_city_pois | 需求 POI 分类统计 | Poi |
| get_city_statistics | 综合统计 | Poi/Candidate |
| analyze_coverage | 多半径覆盖 | V2.4 |
| analyze_density | 需求密度 | V2.4 |
| analyze_competition | 竞争分析 | V2.4 |
| analyze_blindspots | 服务盲区 | V2.4 |
| analyze_opportunities | 机会评分 | V2.4 |
| search_candidate_areas | 候选筛选（不凑数） | Opportunity |
| get_candidate_details | 候选详情 | AgentCandidate |
| compare_candidate_areas | 横向比较/推荐 | AgentCandidate |
| get_candidate_risks | 风险/待调查 | AgentCandidate |

参数 zod 校验；城市参数与上下文不一致 → **403**；工具超时 25s；总任务 180s；工具次数上限由 10 步计划约束。

---

## 5. 数据库变更（迁移 0008）

- 新增：`AgentTask`、`AgentEvidence`、`AgentCandidate`、`AgentDecision`；`AgentToolCall` 增加 `taskId/stepIndex/errorMessage`；`ModelConfig` 增加超时/Token/工具能力字段。
- 索引：`(cityAdcode,createdAt)`、`status`、`conversationId`、`taskId`、`(taskId,rank)`、`AgentDecision.taskId` 唯一。
- 迁移已应用；`prisma migrate diff` 输出 **No difference detected（EXIT=0）**；V2.4 数据未破坏（7011 POI / 14 候选保留）。

## 6. 新增 API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/agent/investigate` | 解析/多轮合并（未确认）；确认后创建任务 |
| GET | `/api/agent/tasks` | 当前城市任务列表（含状态/进度/报告） |
| GET | `/api/agent/tasks/{id}` | 任务详情（步骤/工具/候选/证据/决策/质量） |
| DELETE | `/api/agent/tasks/{id}` | 取消（queued/running） |
| POST | `/api/agent/tasks/{id}` | 重试（failed/cancelled） |
| GET | `/api/agent/tools` | 工具清单/可用模型 |
| POST | `/api/model-config/test` | 连接测试 / 工具调用探测 |
| GET | `/api/reports/{id}` | 报告详情（城市校验） |

---

## 7. AI 选址完整演示（深圳，真实数据）

需求："深圳市，预算 100 万元，找三个区域，优先住宅和商业"。

1. 解析：预算 100（用户明确）、数量 3（用户明确）、场景住宅+商业、城市上下文深圳、半径默认 1000；
2. 数据：7011 POI、4972 站、完整度 90%；代表性 **low**（500m 占用 1.6%、头部集中 30%、582 个缓存检索中心）；
3. 五类分析：覆盖 1km 16%、密度 436 条相关需求 POI/20 热点、竞争 1km 58 站、盲区 6508 个（全部数据不足）、机会 20 个；
4. 候选：**3 个**（南山区机会区 #1/#2/#3），机会分 **53.7 / 52.3 / 50.8（B 级）**，置信度因数据代表性低而强制降为 **low**；
5. 推荐：#1，最近站 370m、半径内 56 站；风险明确写"竞争激烈、需求 POI 空间偏置、评分不是收益"；
6. 报告：13 章节、9 条证据、10 次工具调用；HTML 导出含免责声明。

![候选详情与地图](assets/v25/05-map.png)
![报告预览](assets/v25/06-report.png)

## 8. 成都数据不足（真实 0 数据）

- 设施 0 / 需求 POI 0 / 代表性 low → 质量闸门短路；
- 任务 succeeded（流程正常结束），**候选 0、推荐 null**；
- 决策原文："城市数据不足…无法可靠推荐候选区域；系统拒绝在数据不足时生成候选"；
- 仍然生成"数据不足说明报告"，不伪造 3 个候选。

## 9. 多轮修改

- 第一次："预算 100 万、三个区域、住宅+商业"；
- 第二次："预算改成 80 万，优先办公" → 预算 **80**、数量 **3 保留**、城市保留、场景 **office**；
- 证明补充信息不会重置数量/城市，也不会另起无关任务。

## 10. 权限与安全

| 测试 | 结果 |
|---|---|
| 未登录 API | 401 |
| 成都上下文提深圳 | 422 + 提示切换城市 |
| 跨城读取深圳任务 | 403 |
| 任务列表跨城 | 只返回当前城市 |
| 工具参数跨城市（直接调用） | 403 |
| 模型配置列表 | 无 `apiKeyEnc`/明文，仅 hint |
| 不存在模型测试 | 404，不发起调用 |
| 报告城市校验 | 非当前城市 403 |
| 预算/数量缺失 | 追问，不建任务 |
| 数据不足 | 拒绝候选，不伪装成功 |
| 失败任务 | 状态 failed + 错误原因，不写候选/报告 |
| 取消 | 取消后无候选/报告；OOM/重启僵死任务标记失败 |

## 11. 性能

- 深圳完整任务：冷启动约 **2.3s**（10 次工具调用，含 5 次空间分析；缓存放大后 <1s）；
- 页面：三栏工作台、候选地图（1 个 canvas）、报告弹窗；
- 报告内容约 7KB；证据 9 条；无重型前端计算。

## 12. V2.2–V2.4 回归

- e2e：**40/40**（页面 200、城市隔离、SSRF、限流、报告、港澳台限制）；
- V2.4 API：**19/19**；空间服务：**11/11**；空间算法：**19/19**；项目单测：**26/26**；
- TypeScript：0 错误；生产构建成功；迁移 diff 0。

---

## 13. 未完成 / 未验证 / 受限（A–E）

### A. 已开发且测试通过
需求解析/追问/多轮合并、结构化确认、14 工具、V2.4 五类分析、候选与比较、证据链、报告与导出、工作台/地图、取消/重试/去重、城市隔离、密钥脱敏、数据质量与重复识别、迁移 0008。

### B. 已开发但未验证
- 真实模型供应商的连接测试与原生 Function Calling 探测（无真实 Key；不存在配置 404 已验证）；
- 模型定性解读（未配置模型，未启用）；
- 多用户会话隔离（当前单管理员架构，无 userId 维度）；
- 区县归属为"最近区县中心"近似，不是点面边界；
- 前端"分析失败"错误态仅通过服务器失败任务验证，浏览器未刻意触发；
- 盲区真实高/中/低分级（深圳仍全部"数据不足"）。

### C. 测试失败
- 无遗留。验收中修复：密度/盲区热点字段 `centerLng→lng`、任务代次并发导致取消后重试重复候选、数据充足性与代表性混淆、密度需求数误用城市 POI 总数、V2.4 半径期望 5000→3000。

### D. 尚未开发
- 多用户账号/RBAC；区县边界点面归属；PostGIS；需求 POI 按区县均匀扩面；连续插值热力图；模型原生工具调用执行（当前安全地用确定性规划）。

### E. 受第三方限制
- 高德 POI 配额（需求空间偏置无法消除）；
- 真实模型 Key/供应商；
- 车流、订单、人口、电价、建设成本、枪数/功率/利用率（无法测算收益）。

---

## 14. 最终六问

1. **AI 是否真正调用了 V2.4 空间分析工具？** 是。五类 `analyze_*` 均执行并落 `SpatialAnalysisResult`，候选机会分与结果逐项一致。
2. **AI 是否能完成多步骤选址分析？** 是。10 步任务、进度 100%、产出 3 个候选与报告。
3. **AI 是否能解释每个候选的推荐依据？** 是。每候选含需求/缺口/竞争/最近站/优势/风险/待调查，报告横向比较。
4. **AI 是否能识别数据不足并拒绝虚假推荐？** 是。成都 0 候选、0 推荐，说明原因并生成说明报告。
5. **决策报告是否可追溯到真实数据？** 是。9 条证据含来源 ID/城市/参数/算法版本；报告"证据清单"逐条列出。
6. **是否达到 V2.5 正式验收标准？** **达到（有条件通过）**：核心链路全部真实验证；条件为 B/E 类（真实模型供应商、多用户、区县边界、需求扩面）。

---

## 15. 复现命令

```bash
# 静态/构建
npx tsc --noEmit
npm run build

# 项目与空间回归
npx tsx scripts/unit-tests.ts            # 26/26
npx tsx scripts/spatial-engine-tests.ts  # 19/19
npx tsx scripts/verify-v24-engine.ts     # 11/11
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 npx tsx scripts/verify-v24-api.ts  # 19/19
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/e2e-tests.mjs         # 40/40

# V2.5
ADMIN_PASSWORD=*** AMAP_BASE=http://43.164.0.215:8080 node scripts/verify-v25-agent.mjs  # 25/25
docker exec chargemind-web-1 node /app/verify-v25-cancel.mjs                             # 6/6（本机并发）
docker exec chargemind-web-1 npx tsx scripts/verify-v25-tools.ts                         # 12/12

# 迁移一致性
docker exec chargemind-web-1 npx prisma migrate status
docker exec chargemind-web-1 sh -c 'npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code'
```
