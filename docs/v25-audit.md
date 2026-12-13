# ChargeMind V2.5 开发前审计报告（AI 智能体）

> 审计时间：2026-12-13　基线：V2.4（`a79cb95` + 验收修复 `7a947b7`）
> 原则：先审计、后开发；复用 V2.2–V2.4 能力；不重写空间引擎；不伪造数据。

## 1. 现有技术栈与结构

- Next.js 15 App Router + React 19 + TypeScript strict + Tailwind；Prisma 6 + PostgreSQL；Docker 部署。
- 认证：单管理员 HMAC 会话（`lib/auth.ts`）；城市上下文 Cookie `cm_city`（`lib/city-context.ts`）；港澳台受限。
- 数据：`Poi`（充电/需求）、`CityDataset`、`AdministrativeRegion`/`RegionBoundary`、`Candidate`、`DecisionScore`、`Report`。
- 空间引擎：`src/lib/spatial-engine/`（V2.4，纯函数）；服务 `services/spatial-engine-service.ts`；API `/api/spatial/*`。

## 2. 现有 AI 能力

| 能力 | 现状 | V2.5 复用/改造 |
|---|---|---|
| AI 页面 | `src/app/ai-agent/page.tsx` + `features/ai-agent/workspace.tsx`（SSE 聊天） | 改为投资决策工作台，保留旧聊天组件不删 |
| Agent 编排 | `services/agent-orchestrator.ts`：确定性规则 + 可选模型解读，11 步；工具 `services/agent-tools.ts` | **复用确定性规划/工具结果不伪造的原则**；新增任务化、证据、候选、报告（不重写旧接口） |
| 模型调用 | `services/model-client.ts`：仅 `openai_chat_completions`、SSRF 四关卡、超时 60s 固定、无默认供应商/Key | 扩展超时/最大 Token/工具调用能力探测；保留 SSRF 与加密 |
| 模型配置 | `ModelConfig` + `/api/model-config` CRUD；**无连接测试**、无能力字段 | 加字段（timeout/maxTokens/toolCalling/探测结果）、测试连接与工具探测 API、设置页 UI |
| 决策报告 | `services/report.ts` 由真实记录拼装 + `Report` + HTML 导出 | 复用 `ReportContent`/`renderReportHtml`，AI 报告以真实候选/证据落库 |

## 3. V2.4 能力与复用清单

- `runSpatialAnalysis(city, kind, params)`：覆盖/密度/竞争/盲区/机会，带缓存与数据指纹。
- `getDataset/refreshDataset`：城市数据集状态。
- `SpatialAnalysisResult`：结果 ID/算法版本/参数，可作为证据来源。
- 空间 API：`/api/spatial/analysis|tasks|results|export|opportunities`。
- 报告导出：`/api/reports/[id]/export`（HTML 打印为 PDF）。
- 认证/城市隔离：`requireAdmin`、`getCurrentCityKey`、`requireCity`、403 越权。

## 4. V2.4 遗留问题核查

| 遗留 | 现状（代码/数据） | V2.5 处理 |
|---|---|---|
| 需求 POI 空间偏置 | 需求 POI 来自站点周边缓存；代表性未量化 | 新增 `services/data-quality.ts`：500m 占用率、头部集中度、区县覆盖、缓存中心数；Agent 结果强制提示并降级置信度 |
| 盲区真实分级未验证 | 深圳 6508 盲区全为"数据不足" | 保留状态、不做阈值造假；Agent 报告中如实披露；真实分级仍待扩面（E 类） |
| 运行中任务取消未验证 | V2.4 分析 <2s，取消难命中 | Agent 任务按步骤检查取消；取消后删除候选/决策/报告；专项慢任务测试 |
| 7 组同名同坐标重复 | 仅审计发现，未建规则 | 新增重复识别（精确/近坐标/同名异坐标），**只标记不删除** |
| 前端失败态未验证 | API 有错误，UI 未触发 | 工作台展示失败步骤/错误原因，不伪装成功 |
| 历史安全 | 设置页密钥已脱敏；SSRF/鉴权已修 | 新增接口继续复用 requireAdmin/SSRF；日志不记录 Key |

## 5. 需要修复/补齐的缺口

1. **无任务化 Agent**：现有 Agent 是 SSE 单次执行，没有 `AgentTask` 生命周期、证据、候选、报告。
2. **无工具注册中心**：旧工具绑定评分流程，无法按 V2.4 五类分析独立调用/审计。
3. **无结构化需求确认**：旧解析只提取区域关键词，不区分明确/推断，不追问预算/数量。
4. **无模型能力实测**：`ModelConfig` 无 timeout/maxTokens/tool calling 字段；无法证明供应商是否支持 Function Calling。
5. **报告不可追溯到工具结果**：旧报告是评分证据链，不含 AI 任务证据 ID。
6. **数据质量未进入结论**：V2.4 机会评分不感知需求代表性，Agent 必须显式降级。

## 6. 数据限制（本版不解决，只披露）

- 高德 POI 配额（约 100 次/日）限制需求 POI 全城扩面；当前无法消除空间偏置。
- 无车流、订单、人口、电价、建设成本、枪数/功率/利用率 → 不测算收益/回本。
- 港澳台仅可浏览，不参与分析。
- 单副本部署：任务为进程内执行；重启后僵死任务标记失败（不假装成功）。

## 7. 本版架构决策

- **模型与工具执行分离**：模型只做需求解析/定性解读；工具选择与执行由服务端确定性规划器完成，参数 zod 校验、城市校验、次数/超时限制。
- **证据优先**：每次工具调用落 `AgentToolCall` + `AgentEvidence`；报告只引用真实结果 ID。
- **数据不足拒绝推荐**：质量闸门不通过时短路，输出"数据不足"报告，不生成候选。
- **复用而非重写**：五类分析全部调用 V2.4 `runSpatialAnalysis`；报告复用现有 HTML 导出。
