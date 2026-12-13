# ChargeMind V2.7 Phase 2 验收报告

> 阶段：AI 自然语言投资需求理解 + 全站 UI/UX 优化
> 日期：2026-12-13
> 线上：http://43.164.0.215:8080
> 基线：V2.7 Phase 1（`99ea5c5`）+ V2.6
> 结论：**通过**（剩余未验证项见 D，不阻塞 Phase 2 完成）
> 本文严格区分真实模型、Mock/单元、线上真实环境；未把未验证项写成通过。

---

## A. 本地自动化通过

| 测试 | 通过/总数 | 失败 | 说明 |
|---|---:|---:|---|
| TypeScript `tsc --noEmit` | 0 错误 | 0 | 全部源码 |
| 生产构建 `npm run build` | 成功 | 0 | Next.js 15 |
| 项目单测 `unit-tests.ts` | 26/26 | 0 | |
| 空间算法 `spatial-engine-tests.ts` | 19/19 | 0 | 未改空间算法 |
| 空间服务 `verify-v24-engine.ts` | 11/11 | 0 | |
| AI 需求 Schema/服务端校验 `verify-v27-phase2-ai-schema.ts` | 9/9 | 0 | 合法 JSON、非法预算类型、缺 summary、区县类型、超范围预算、未知类别/区县 |
| Phase 1 数据/版本/报告 `verify-v27-investigation.ts` | 18/18 | 0 | 含并发版本、并发报告 |

**A 合计：83/83 通过（不含构建/类型检查）。**

## B. 本地真实数据库通过

| 项目 | 结果 |
|---|---|
| 数据库 | PostgreSQL 17（本地 55432） |
| Migration | 0010、0011 已应用；共 11 个迁移 |
| `prisma migrate status` | Database schema is up to date |
| 本地 schema diff | No difference detected |
| 版本并发 | 5 并发 revision `[4,5,6,7,8]` 唯一连续 |
| 报告并发 | 同一任务并发生成报告版本 `[1,2,3,4]` 唯一；行锁修复前可能撞唯一键 |
| 不同调查隔离 | 第二调查 Version=1，不影响第一调查 |
| 历史任务兼容 | investigationId=null / revision=0 可查询 |
| legacy 报告 | taskId=null 可访问 |

## C. 线上真实环境通过

### C1. 真实模型需求理解（DeepSeek V3 / deepseek-chat）

模型配置为线上已配置的供应商（Key 加密存储，不返回前端），使用真实 `chat/completions`，**不是 Mock**。

`verify-v27-phase2-ai.mjs`：**16/16 通过**。

| 用例 | 结果 |
|---|---|
| 简单需求：深圳、100 万、3 个区域、住宅/商业 | 预算 100、数量 3、source=model |
| 复杂组合：500 万、新能源保有量、设施不足、交通便利、避开饱和商圈、发展潜力 | 预算 500；constraints 5 条；assumptions/warnings 分离 |
| 缺预算 | budgetWan=null；missing 提示预算，不猜测 |
| 跨城市（成都输入，当前深圳） | 422，提示先切城 |
| 未选择模型 | 409 |
| 规则解析降级 | source=deterministic，model=null |
| AI 理解但不确认 | 调查版本 0→0，不创建任务 |
| 人工修改预算 500→123 后确认 | V1 保存 123，rawInput 完整 |
| 多轮 V2：预算 800、南山区 | V2 继承数量 3，预算 800，区县南山区 |
| V2 关联关系 | 同 investigationId，revision=2，parent=V1 |
| V2 变更记录 | 预算 123→800；区县未指定→南山区；限制条件保留/追加 |
| 模型失败（假 Base URL/Key） | 502，不创建任务 |

> 说明：DeepSeek 当前配置 JSON Mode 探测为 unsupported；实现使用普通文本输出 + 服务端 JSON 提取 + Zod 校验，未宣称 JSON Mode。

### C2. Phase 1/原有 API 回归

| 套件 | 结果 |
|---|---|
| V2.7 Phase 1 API（调查/版本/并发/404/403/分页） | 14/14 |
| V2.5 Agent（真实数据） | 25/25 |
| V2.6 Tool Calling 协议 | 11/11 |
| 14 工具/权限 | 12/12 |
| 取消/重试 | 6/6 |
| V2.4 API | 19/19 |
| V2.2–V2.4 e2e | 40/40（首次 39/1，失败项为一次网络 fetch failed；重启后完整重跑 40/40，未改测试口径） |

### C3. 浏览器真实操作（Chromium / ego-browser）

完整流程实测：

1. 打开 Dashboard（城市投资态势、数据质量、最近调查、最近报告）；
2. 打开 AI 投资调查；
3. 输入复杂深圳需求；
4. 点击“AI 理解需求”（真实模型）；
5. 查看 AI 结果（字段来源、不确定项、假设、提醒）；
6. 手动把预算从 500 改为 600，候选数量 3；
7. 确认并开始调查；
8. 任务完成（模型自主工具调用/报告）；
9. 查看调查版本 V1；
10. 第二轮输入“预算 800 万，优先南山区”，再次 AI 理解；
11. 确认创建 V2（同一调查，parent=V1）；
12. 查看 V2 变更记录、旧 V1 仍在；
13. 打开报告预览（证据链/可信度）；
14. 导航 7 个其他页面均正常。

结果：`version V1=true, completed=true, aiJudge=true, budget600=true`；V2 `version=true, leftV1=true, leftV2=true, change=true`；`report=true`；7 个页面全部加载。

其他浏览器验证：

| 项 | 结果 |
|---|---|
| AI 理解取消 | “取消理解”可见；8 秒后无 AI 结果、无调查版本；仅 1 次请求 |
| 首次进入 AI 页 | 不再自动跳到底部，需求输入区可见 |
| 1366×900 | 无横向溢出；三栏 `260/446/380`，右栏可见 |
| 1440×900 | 无横向溢出；三栏 `260/520/380` |
| 1920×900 | 无横向溢出；三栏 `280/940/420` |
| 390×844 窄屏 | Dashboard/AI 无横向溢出（单列堆叠） |
| 顶栏/导航 | V2.7 · 投资调查；AI 投资调查；品牌副标题更新 |

### C4. 迁移/数据一致性

- 线上 11 个迁移，`migrate status` up to date；
- `migrate diff` = 0；
- 历史 57 份报告仍在；迁移时精确关联 36、unlinked 21（Phase 1 记录）；Phase 2 未改历史报告归属；
- 当前报告 63（39 linked / 24 unlinked），增加来自后续真实任务；未删除历史；
- 测试调查/测试模型配置已清理，当前 3 个 Phase 1 调查、1 个 DeepSeek 配置。

## D. 尚未验证

| 项 | 原因/边界 |
|---|---|
| 真实供应商返回非法 JSON/超范围值 | 供应商不受控；已用 Zod/构造非法 payload 单测 9 项覆盖，未伪装成真实模型失败 |
| 真实模型超时 | 仅用错误 Base URL/Key 验证 502；未人为制造 60s 超时 |
| 20+ 并发版本/报告压测 | 本地 5 并发、线上 2 并发、报告 2 并发通过；未做高负载 |
| 移动端抽屉导航 | 390px 无横向溢出，但仍沿用窄侧栏，未重做移动端导航 |
| 模型理解成本/时延基准 | 单次约 2–10s（本次实测），未做长期 p95/成本统计 |
| 确认按钮双击 | AI 理解双击已实测仅 1 请求；确认按钮有 ref+disabled，但未做专门双击压测 |

## 1. 本次 Git 提交

Phase 2 主要提交（本地 `main`）：

| 提交 | 内容 |
|---|---|
| `d4d10ea` | AI 需求理解服务/API/前端 + Dashboard/全局 UI |
| `1a5cb2d` | 去重、UI 审计、设计 Token |
| `09bbe03` | 默认模型选择（不自动调用） |
| `237ebcf` | 修复嵌套 main 导致右栏裁切 |
| `ceb0837` | 确认传 investigationId/rawInput、报告行锁、AI 结果布局 |
| `81765fa` | AI 取消、首次不自动滚动、UI 变更记录 |
| `6c08e72` | 版本徽标、重复提交保护 |
| `待提交` | Phase 2 验收文档与截图 |

> 远程推送：本会话期间 GitHub 多次 `Connection was reset`；若仍未推送，最新提交只在本地，需网络恢复后 `git push origin main`。线上部署使用本地 `git archive`，已包含代码。

## 2. 修改文件清单

**新增**
- `src/lib/ai-agent/requirement-ai.ts`
- `src/app/api/agent/requirements/understand/route.ts`
- `scripts/verify-v27-phase2-ai-schema.ts`
- `scripts/verify-v27-phase2-ai.mjs`
- `docs/v27-ui-audit.md`
- `docs/v27-ui-change-log.md`
- `docs/v27-phase2-acceptance.md`
- `docs/assets/v27/phase2/*.png`

**修改**
- `src/lib/ai-agent/types.ts`（AI 结果类型）
- `src/features/ai-agent/investment-workbench.tsx`（AI 理解/确认/取消/布局/防重/修复 investigationId）
- `src/lib/ai-agent/report.ts`（并发生成报告行锁）
- `src/app/dashboard/page.tsx`（KPI/数据质量/最近调查/报告/最大宽度）
- `src/app/layout.tsx`、`src/app/globals.css`、`src/components/layout/topbar.tsx`、`src/components/layout/sidebar.tsx`、`src/config/navigation.ts`
- `package.json`（测试脚本）
- `README.md`（文档索引）

未修改：V2.4 空间引擎、14 个 Agent 工具、V2.6 Tool Calling 协议、候选生命周期/证据继承。

## 3. 新增 API

### `POST /api/agent/requirements/understand`

仅管理员、仅当前城市、仅用户主动点击；不创建任务、不调用工具。

请求：
```json
{
  "rawInput": "自然语言投资需求",
  "modelConfigId": "已配置模型 id（fallback=true 时可省略）",
  "investigationId": "可选；多轮修改时传入",
  "fallback": false
}
```

响应 `data`：
```json
{
  "requirement": { "...现有 AgentRequirement 字段..." },
  "extractedFields": { "budgetWan": { "value": 500, "source": "explicit", "note": "..." } },
  "uncertainFields": [{ "field": "districts", "reason": "..." }],
  "missingInformation": ["候选区域数量"],
  "clarificationQuestions": ["..."],
  "assumptions": ["..."],
  "summary": "...",
  "warnings": ["..."],
  "source": "model | deterministic",
  "model": { "configId": "...", "displayName": "DeepSeek V3", "modelId": "deepseek-chat" }
}
```

错误：409（未配置/未选择模型）、422（城市不一致/参数越界）、502（模型失败/非 JSON/字段校验失败）。

## 4. 新增数据库字段或 Migration

**Phase 2 没有新增数据库字段或 Migration。**

复用 Phase 1 的 `Investigation`、`AgentRequirementRevision`、`AgentTask.rawInput/requirementVersion/revision/parentTaskId`、`Report.taskId/version/supersedesId`。当前 11 个迁移，schema diff=0。

## 5. AI 需求理解流程

```
用户输入 → 保存 rawInput（前端 state；确认时入库）
  → 用户点击“AI 理解需求”（无自动调用）
  → 载入当前城市 + 已启用模型配置（Key 服务端解密，不下发）
  → 模型只输出 JSON 草案（无工具/无数据库）
  → 服务端 JSON 提取 + Zod 校验
  → 城市/预算/数量/半径/类别/区县校验（非法拒绝，不 clamp）
  → 合并上一版需求（已有调查时；未提及字段继承并标 context）
  → 展示摘要/字段来源/不确定项/缺失/假设/提醒
  → 用户编辑结构化需求（最终以用户为准）
  → 用户点击“确认并开始调查”
  → 事务创建 Investigation Revision + AgentTask（服务端版本号/行锁）
  → 进入现有 Agent 执行流程（工具/证据/报告）
```

**来源区分**：`explicit`（用户明确）/ `inferred`（AI 推断）/ `context`（上版继承）/ `default`（默认）。AI 假设单独展示，不写入用户事实。

## 6. UI 优化前后对比

| 场景 | 之前 | 之后 |
|---|---|---|
| AI 工作台 | 只有规则解析、需求表单 | AI 理解按钮、结果卡、来源/不确定项/假设、取消、规则降级 |
| 三栏 | 240/1fr/360，中栏嵌套 main 导致右栏裁切 | 260/1fr/380；2xl 280/1fr/420；右栏地图可见 |
| Dashboard | 4 KPI、无质量/最近调查 | 6 KPI（需求代理/完整度）、质量卡、最近调查/报告 |
| 全局 | V2.3、AI 助手 | V2.7 投资调查、品牌/导航/metadata、设计 Token |
| 首次进入 | 自动滚到底部 | 停在需求输入区 |

截图：
- `docs/assets/v27/phase2/01-dashboard.png`
- `docs/assets/v27/phase2/02-ai-understand.png`
- `docs/assets/v27/phase2/03-v1.png`
- `docs/assets/v27/phase2/04-v2.png`
- `docs/assets/v27/phase2/05-report.png`
- `docs/assets/v27/phase2/06-ai-1366.png` / `07-ai-1440.png` / `08-ai-1920.png`
- 之前：`docs/assets/v27/01-investigations.png`、`02-version-change.png`

## 7. 原有功能回归结果

| 功能 | 结果 |
|---|---|
| 14 个 Agent 工具 | 12/12 工具检查通过（14 个注册） |
| DeepSeek Tool Calling | 协议 11/11；真实 Agent 25/25 |
| 确定性降级 | 规则解析 + 确定性任务通过 |
| 取消/重试 | 6/6 |
| 预算控制 | 保留；模型调用预算默认 10，可调 |
| 候选区域分析 | V2.4 API 19/19；e2e 40/40 |
| 证据链/可信度 | 报告/详情保留；浏览器报告证据链可见 |
| 报告生成/历史报告 | 63 报告；39 关联、24 unlinked；旧报告可访问 |
| 地图交互 | 地图组件未改；右栏地图可见 |
| 城市隔离 | 跨城 403/422、e2e 通过 |
| 管理员权限 | 401/307/429 e2e 通过 |

## 8. 安全检查结果

| 检查 | 结果 |
|---|---|
| API Key 返回前端 | 否；模型配置接口不回显 Key |
| Key 写入日志/原始需求/报告 | 否；新增代码不读取明文 Key，仅调用现有加密服务 |
| 模型访问数据库/执行 SQL/Shell | 否；需求理解无工具、无数据库访问 |
| 模型绕过 14 工具校验 | 否；需求理解与调查执行分离 |
| 未确认自动创建任务 | 否；浏览器/API 均验证“理解不创建版本” |
| 模型自动扩大预算 | 否；越界拒绝，不 clamp |
| 模型覆盖用户已确认条件 | 否；确认以最终表单为准（500→600/123 实测） |
| 跨城市 | 输入点名其他城市 422；调查/任务/报告城市校验 |
| 非法字段/超长文本 | Zod + 服务端长度/范围校验 |
| 数据不足 | 沿用现有空态/质量警告，不生成虚假候选 |
| 权限 | 新增 API `requireAdmin`；审计日志记录 modelConfigId/city/source |

## 9. 已知问题

1. 真实模型可能把“充电站”归类为 `parking`（推断）；UI 标注“AI 推断”，需用户确认。这是模型语义选择，不是数据事实。
2. 多轮约束采用“保留上一版 + 追加新约束”，不会自动推断“删除某条旧约束”；用户可在结构化表单编辑。
3. 需求理解当前非流式，等待 2–10s；无进度百分比。
4. 模型调查执行可能因预算/复杂语义失败；保留规则解析和确定性执行路径，失败不产生虚假报告。
5. 390px 无横向溢出，但移动端仍沿用收窄侧栏，未做抽屉导航（本阶段不扩大范围）。
6. DeepSeek 配置不支持 JSON Mode；使用文本 JSON 提取，未宣称 JSON Mode。

## 10. 后续建议

- Phase 3：candidateKey/生命周期/跨版本候选匹配与对比；
- 需求理解增加流式/取消服务端中止、成本统计；
- 20+ 并发版本/报告压测与连接池参数；
- 移动端导航抽屉/工作台单列体验；
- 对“删除旧约束/替换区域”增加显式 diff 表达，而不是仅追加；
- 将 AI 理解审计日志纳入成本/质量报表。

## 11. 结论

**通过。**

Phase 2 完成标准逐项满足：真实模型理解自然语言、转换为现有 Requirement、服务端严格校验、用户可编辑确认、确认创建正确 Investigation Revision/AgentTask、多轮修改关联同一调查、原始需求与历史版本保留、模型失败可靠降级、AI 工作台核心体验优化、全站公共视觉统一、主要功能无回归、真实测试与报告一致。

D 类未验证项已如实列出，不作为“已验证”宣称；本阶段停止，不进入 Phase 3。
