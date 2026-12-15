# ChargeMind V2.9 Phase 2.1 实施进度：真实模型端到端验证与执行可靠性专项



* 实施日期：2026-12-14

* 阶段范围：模型配置审计、错误分类、StrategyAdjustment 语义、失败 / 超时 / 取消 / 预算 / 重试可靠性、真实模型 E2E、回归与交付

* 阶段状态：**Phase 2.1 验收通过；真实模型主链路已跑通**

* 真实模型结论：**DeepSeek&#x20;**`deepseek-chat`**&#x20;真实调用成功**；策略制定、假设提出、动态调整、反向质疑、工具执行、证据回溯、服务端决策与报告均已验证。

* 最终产品路径：`runAgentTask` 对**已关联 Investigation** 的任务优先进入 `runStrategyTask`（V2.9 策略引擎）；V2.6 原生工具路径仅保留给未关联 Investigation 的旧任务 / 协议任务。API 深圳 / 成都真实任务均走策略引擎。

## 1. Git 基线



* 起始提交：`c3c979f feat(v2.9): integrate model-driven strategy reasoning`

* 父提交：`1ed2b4e feat(v2.9): implement AI strategy decision engine`

* 本阶段提交信息：`fix(v2.9): verify real model strategy execution`

* 未纳入提交：`docs/v29-phase1-audit.md`、`docs/v29-phase1-progress.md`、`docs/v29-phase2-audit.md` 的用户未提交格式改动

* 提交范围：本文件、Phase 2.1 代码修复、真实模型 / 真实 API / 可靠性验证脚本；不包含 `.local` 一次性验证日志。

## 2. 模型配置与密钥安全审计

### 2.1 配置现状

数据库保留 3 条历史 `ssrf-probe` 安全探针配置（`cmxkm06uh0003ez1w8963qvfv`、`cmxkm6jfj0003ezzcrwvuzlju`、`cmxl9fq2j0003ezoobwcisq3t`），未删除、未修改，也不作为业务模型使用。

本阶段新增 1 条真实配置：



| 字段                  | 值                             |
| ------------------- | ----------------------------- |
| 配置 ID               | `cmxmpva0h0007ez08wjo8vo65`   |
| 名称                  | DeepSeek                      |
| 模型标识                | `deepseek-chat`               |
| Base URL            | `https://api.deepseek.com/v1` |
| 协议                  | `openai_chat_completions`     |
| enabled             | true                          |
| 超时 / 最大 Token / 上下文 | 60000ms / 4096 / 65536        |
| Tool Calling        | `supported`                   |
| 完整能力探测时间            | 2026-12-14T03:32:30Z          |



* 密钥仅通过一次性进程环境变量注入，用于创建配置；未写入代码、Git、`.env` 或日志。

* 服务端使用 `encryptSecret` 加密保存；配置接口只返回脱敏提示，不返回密文或明文。

* 终端、测试脚本、报告和本文件均未打印 API Key。

* 出站仍统一走 `safeHttpsPost`：HTTPS、DNS/IP 校验、IP 钉住、不跟随重定向、超时与响应体上限。

### 2.2 真实能力探测

通过系统设置接口对 DeepSeek 执行完整探测：



| 能力         | 结果              | 说明                            |
| ---------- | --------------- | ----------------------------- |
| chat       | ok              | 返回 OK，约 242ms                 |
| stream     | ok              | 返回 SSE data 分片，约 357ms        |
| tools      | ok              | 返回 `tool_calls`，约 429ms       |
| toolResult | ok              | 接受 `role=tool` 结果并继续，约 910ms  |
| multiTurn  | ok              | 工具结果后可继续生成 / 再调用，约 910ms      |
| JSON 模式    | **unsupported** | HTTP 200，但严格 `JSON.parse` 未通过 |



* `toolsUsable=true`，原生工具调用能力可用。

* JSON 模式未通过严格探测，但 V2.9 策略链路使用容错 JSON 提取；最终 API 深圳 5/5、成都 2/2 模型调用均被服务端解析并采纳。

* Token 统计来自 OpenAI 兼容响应的 `usage`；每次策略调用写入 `StrategyModelCall`，时间、Token、延迟、错误与验证结果均可审计。

* 统一错误分类已覆盖 401/403/404/429、超时、网络、5xx、坏响应；认证失败不会误记为 “不支持工具调用”。

## 3. StrategyAdjustment 语义优化

### 3.1 问题

Phase 2 模型路径把每次 Tool Calling 都写成 `StrategyAdjustment(trigger=model_tool_call, source=model)`，导致 “执行一个工具” 与 “改变调查策略” 混在同一张表。

### 3.2 改造



* 迁移 `0017_v29_adjustment_event_type`：


  * 新增 `StrategyAdjustment.eventType`，默认 `strategy_change`；

  * 历史数据回填：`trigger=model_tool_call AND source=model` → `tool_invocation`；

  * 增加 `(planId, eventType, round)` 索引；

  * 不删除任何历史调整。

* 规则调整、AI 采纳的真实调整：`eventType=strategy_change`。

* 模型每次工具选择：`eventType=tool_invocation`，并写入 `toolCallId` 关联 `AgentToolCall`。

* `AdjustmentDto` 增加 `eventType`、`toolCallId`；轨迹标题区分 “策略调整 / 工具调用建议”。

* AI 工作台：


  * “策略调整记录” 只显示 `strategy_change`；

  * 新增 “工具调用建议”，按调查轮次折叠，保留参数校验、工具记录与执行结果；

  * 明确提示 “工具调用建议不等同于策略改变”。

* 报告：


  * “策略动态调整记录” 只统计真正改变计划的调整；

  * 新增 “AI 工具调用建议记录”，保留逐轮审计。

* 规则动态任务会把 `adjustmentId` 写回 `StrategyTask`，任务完成后调整状态从 `approved` 更新为 `executed/failed`，不再长期悬空。

* 最终 API 深圳任务中，模型 `M1`、`M2` 两条调整均为 `strategy_change/executed`；中间 `S2b` 密度补充任务为规则调整，三者按轮次分别记录，未混为工具调用。

## 4. 失败与回退可靠性

### 4.1 检查点续跑

`runStrategyTask` 重试不再无条件删除旧策略：



* 旧计划为确定性驱动、至少有一个已完成任务且仍有未完成任务时：


  * 保留旧计划、已完成任务、全部证据、候选、工具调用与调整；

  * 只把 `running/failed/blocked` 重置为 `pending`；

  * 决策 / 报告阶段失败时重置 S9/S10，重新生成唯一最终决策；

  * 水合旧证据到 `toolEvidence/evidenceByKind/advisorEvidence`，恢复质量、数据集、空间分析结果与候选上下文；

  * 同一任务步骤 / 工具已有成功证据时直接复用，不重复执行工具、不重复写证据；

  * 工具计数从历史累计值继续，预算不可通过重试绕过。

* 从 `SpatialAnalysisResult` 按 `sourceId` 水合 coverage/density/competition/blindspots/opportunity，修复策略重试时 `r.areas is not iterable`。

* S7 完成时立即物化候选（按 rank 幂等 upsert），不再等到 S10；S8/S9 失败重试不会丢失候选或重复筛选。

* `retryAgentTask` 对确定性策略计划保留候选，只清理决策；模型原生工具路径仍按旧逻辑重建。

* `runAgentTask` 对已进入策略引擎的任务，重试时强制回到 `runStrategyTask`，不因模型具备 Tool Calling 而改走原生路径并删除旧计划。

### 4.2 真实模型失败与重试

`scripts/verify-v29-phase2-1-real-retry.ts`：**11 通过 / 0 失败**（真实 DeepSeek + 真实工具）。



* 初始工具预算 11，真实任务失败：`工具调用预算耗尽（>11 次）`。

* 失败时任务为 `failed`，未伪成功；证据 11 条保留；无重复候选。

* 提高预算至 28 后重试：


  * 复用同一计划 `cmxmrc3220004ezrobwhob9m9`；

  * 证据从 11 条增至 18 条，旧证据未丢失；

  * 候选 3 个、决策 1 条、报告 1 份；

  * 成功工具步骤无重复（`duplicateSuccessfulStepTool=0`）；

  * 一次假设调用返回非法 JSON，记录为 `invalid`，确定性规则继续完成，不阻塞任务。

* 任务：`cmxmrc3130002ezroxd9puja9`；调查：`cmxmrc30e0000ezroz0n2ik5l`；决策：`cmxmrcm9e003xezro2wxg8zlj`；报告：`cmxmrcmdg0048ezrogzchon84`。

### 4.3 注入故障可靠性

`scripts/verify-v29-phase2-1-reliability.ts`：**28 通过 / 0 失败**（模型调用为注入故障；工具与数据为真实）。



* 错误分类 9 项：401/403/404/429/500、超时、网络、坏响应、错误文本不含密钥。

* 预算中断续跑 12 项：失败不伪成功、旧证据保留、同一计划、无重复工具、候选 / 决策 / 报告唯一。

* 已有证据后模型失败 7 项：策略建议成功后被采纳；后续假设 / 调整 / 复核失败有审计；任务确定性降级完成；12 条证据保留；决策唯一；候选 3 个无重复。

* 用户取消：`verify-v25-cancel.mjs` 6/0；取消后候选 / 报告清空、证据保留，可重试并成功。

## 5. 端到端证据链

### A. 真实模型成功测试

#### A1 深圳真实数据充分（API → 策略引擎 → 真实工具）



* 任务：`cmxmr4vvs0064ezwszx86slvs`

* 调查：`cmxmr4vvm0062ezwsti1e506d`

* 策略计划：`cmxmr4vxa006bezwsjn846dau`（completed / `model_assisted` / `driver=deterministic`）

* 策略输出经 Zod 结构校验与服务端语义校验后才并入计划；模型不直接写任务、证据或决策。

* 决策：`cmxmr5etq009wezws10668w8l`，`further_investigation`

* 报告：`cmxmr5exi00a7ezws1d91xcf3`

* 真实工具调用：17 次；证据：17 条；候选：3 个

* 真实模型调用：5 次（strategy /hypothesis/adjustment×2 /challenge），全部 `ok`、`accepted=true`

* Token：输入 12,476，输出 4,658；总耗时约 24.7 秒

* 数据可信度：数据 low（0.35）、算法 high（0.95）、投资 low（0.3）、解释 low（0.4）；服务端未让模型改写可信度

* 模型假设：H8–H14 均通过服务端结构校验并入计划；因真实证据不足，状态为 `inconclusive`，未伪造成 “支持”。

* 模型动态任务：


  * `M1` StrategyTask `cmxmr597e007sezwsbwi4yku9`，调整记录 `cmxmr5978007qezwsfj5xsqbm`，`strategy_change/executed`，产出证据 `cmxmr59do0084ezwsln7y4von`、`cmxmr59h80088ezwsmbdeoaci`、`cmxmr59l0008cezwspip56m6t`

  * `M2` StrategyTask `cmxmr5bf5008iezwswcl54l8q`，调整记录 `cmxmr5bf3008gezws3ubsun7k`，`strategy_change/executed`，产出证据 `cmxmr5bi9008mezwskx7sm3qc`、`cmxmr5bl7008qezws7b23rdq6`、`cmxmr5bok008uezws7nmroupg`

  * 中间规则补充 `S2b` 调整记录 `cmxmr5983007wezwsupc58lht`，`source=rule`，产出证据 `cmxmr59bd0080ezwsmq4sn8gs`

* 模型调用记录：


  * strategy `cmxmr519o0072ezws6ji5zs8b`，1,563/1,519，6,733ms

  * hypothesis `cmxmr56ru007eezwsok99dzer`，1,100/1,235，6,916ms

  * adjustment `cmxmr5971007oezwsasw3od0g`，3,101/631，3,098ms

  * adjustment `cmxmr5beg008eezwsz7aclr43`，3,811/511，2,322ms

  * challenge `cmxmr5es4009uezwsej5yirs7`，2,901/762，3,233ms

* 反向质疑：5 条，high=4，全部引用本任务真实证据；`rejected=0`

* 决策证据：4 个 ID，全部属于本任务证据集

* 结论：AI 策略、假设、动态任务确实进入服务端审核与执行；最终决策由服务端规则计算，不由模型直接写库。

#### A2 成都真实数据不足（API → 策略引擎）



* 任务：`cmxmr5gqn00afezwsv7lpbdcm`

* 调查：`cmxmr5gqk00adezws5b7j6w8s`

* 策略计划：`cmxmr5gse00amezwsntp46qol`（blocked / model\_assisted）

* 决策：`cmxmr5o2x00bpezwsq3jyjsgo`，`insufficient_data`

* 报告：`cmxmr5o4c00brezwsv32yq81a`

* 真实工具调用：2 次；证据：2 条；候选：**0**

* 真实模型调用：2 次（strategy /challenge），输入 2,413 / 输出 2,267；总耗时约 9.6 秒

* 模型提出的 T1/T2 任务因数据不足被跳过，未生成候选

* 反向质疑：5 条，high=2，指出 “0 条记录可能源于采集未启动” 等归因风险

* 补充数据建议明确；未生成虚假候选、收益或投资回报。

#### A3 直接策略引擎复验

`scripts/verify-v29-phase2-1-real-model.ts`：**19 通过 / 0 失败**（真实 DeepSeek + 真实工具，直接调用策略引擎，不替代 API 证据）。

### B. 真实工具成功测试



* A1：17 次真实工具、17 条证据、3 个候选；覆盖数据集、质量、密度、覆盖、竞争、盲区、机会、候选、风险。

* A2：2 次真实工具、2 条证据、0 候选；真实读取成都数据集并停止。

* 失败重试：18 次真实工具、18 条证据、3 个候选；同一计划续跑，无重复成功步骤。

* 所有工具结果均经 `runTool` 服务端校验，城市参数越界被 403 拒绝。

### C. 注入模型输出的结构测试



* Phase 2 校验规则：**14 通过 / 0 失败**（非法工具、非法参数、重复任务、伪造证据、跨城市证据、关键任务跳过、预算、模型异常、非法 JSON、超时、合法 / 伪造挑战、越权字段、审计）。

* Phase 2 引擎 AI 集成：**9 通过 / 0 失败**（14 次真实工具；策略 / 假设 / 调整 / 挑战被采纳；决策 `further_investigation`）。

* Phase 2 路径统一：**12 通过 / 0 失败**（5 次真实工具；模型工具选择 5 条 `tool_invocation`，`strategy_change=0`；决策、风险、报告生成）。

* 注入测试只用于结构验证，不计入真实模型成功。

### D. 确定性规则与回归测试



| 测试                                                      | 结果           |
| ------------------------------------------------------- | ------------ |
| V2.9 Phase 1 策略引擎 `verify-v29-strategy.ts`              | 37 通过 / 0 失败 |
| V2.9 Phase 2 规则 `verify-v29-phase2-rules.ts`            | 14 通过 / 0 失败 |
| V2.9 Phase 2 引擎 `verify-v29-phase2-engine.ts`           | 9 通过 / 0 失败  |
| V2.9 Phase 2 路径 `verify-v29-phase2-path.ts`             | 12 通过 / 0 失败 |
| V2.9 Phase 2.1 可靠性 `verify-v29-phase2-1-reliability.ts` | 28 通过 / 0 失败 |
| V2.5 Agent E2E `verify-v25-agent.mjs`                   | 25 通过 / 0 失败 |
| V2.5 取消 / 重试 `verify-v25-cancel.mjs`                    | 6 通过 / 0 失败  |
| V2.6 Tool Calling 协议 `verify-v26-protocol.ts`           | 11 通过 / 0 失败 |
| V2.7 调查版本 `verify-v27-investigation.ts`                 | 18 通过 / 0 失败 |
| V2.7 API `verify-v27-api.mjs`                           | 14 通过 / 0 失败 |
| V2.7 候选生命周期 `verify-v27-phase3.ts`                      | 14 通过 / 0 失败 |
| V2.7 Phase3 API `verify-v27-phase3-api.mjs`             | 14 通过 / 0 失败 |
| 空间算法 `spatial-engine-tests.ts`                          | 19 通过 / 0 失败 |
| 单元测试 `unit-tests.ts`                                    | 26 通过 / 0 失败 |
| V2.9 API / 权限 `verify-v29-api.mjs`                      | 25 通过 / 0 失败 |
| `npx tsc --noEmit`                                      | 通过           |
| `npm run build`                                         | 通过           |

### E. 真实模型失败、取消与恢复



* 真实失败：较早一次真实策略运行在默认 18 工具预算下，因模型连续插入任务导致预算在决策前耗尽；任务 `failed`，证据保留，未生成伪报告。

* 真实重试：预算提高后复用同一计划 `cmxmrc3220004ezrobwhob9m9`，证据 11→18，候选 3 个，决策 1 条，报告 1 份，无重复成功步骤。

* 最终 API 深圳任务使用默认 24 预算，17 次工具完成决策与报告，未耗尽；已增加初始策略重复任务过滤，避免重复任务消耗预算。

* 真实取消：V2.5 取消测试 6/0，取消后无候选 / 报告，重试成功。

* 失败模型调用全部有 `StrategyModelCall` 审计；非法 JSON 不阻塞确定性降级。

### F. 未验证项与外部阻塞



1. **JSON 模式能力探测未通过**：DeepSeek 在严格 `response_format` 探测中未返回可直接 `JSON.parse` 的内容；策略链路使用容错提取，最终真实调用 7/7 成功，但不能保证所有供应商 / 模型都稳定。

2. **默认 24 次工具预算仍是经验值**：最终 API 深圳任务 17 次完成；若模型连续插入更多任务，仍可能接近上限。当前通过重复任务过滤与 6–30 clamp 控制，后续可继续观察。

3. **旧&#x20;**`model_tools`**&#x20;路径**：未关联 Investigation 的旧 / 协议任务仍走 V2.6 原生工具路径；该路径的检查点续跑未做与策略引擎同等验证。

4. **模型输出稳定性**：真实重试中一次假设调用返回非法 JSON，已记录并降级；没有把失败调用计为成功。

5. **供应商极端情况**：未做配额耗尽、持续 429、长时断网的压力测试；401/403/429 / 超时分类由结构测试覆盖。

6. **前端视觉验收**：本阶段只验证数据与接口；AI 工作台折叠展示已按轮次实现，未做多浏览器视觉回归。

7. **外部阻塞**：当前 DeepSeek 账户、网络、配额正常，无阻塞；历史 `ARK_API_KEY` 对火山模型均 401，已停用。配额耗尽、持续 429、长时断网属于未压测的外部风险，未被当作真实恢复成功。

## 6. 外部阻塞与配置



* 历史 `ARK_API_KEY` 对 4 个火山模型均 401，未使用，也未写入系统设置。

* 本次 DeepSeek 账户、网络、配额均正常；未出现 401/403/429 或余额不足。

* 没有新增全国城市数据采集，没有开发与首席策略家无关的功能，没有删除历史任务、证据、候选或报告。

## 7. 本阶段改动



* 新增：`src/lib/ai-agent/model-errors.ts`

* 新增：`prisma/migrations/0017_v29_adjustment_event_type/migration.sql`

* 新增：`scripts/verify-v29-phase2-1-reliability.ts`

* 新增：`scripts/verify-v29-phase2-1-real-model.ts`

* 新增：`scripts/verify-v29-phase2-1-real-retry.ts`

* 新增：`scripts/verify-v29-phase2-1-real-api.mjs`

* 修改：`prisma/schema.prisma`、`src/services/model-client.ts`、`src/lib/ai-agent/llm.ts`、`src/lib/ai-agent/capabilities.ts`、`src/services/strategy-engine.ts`、`src/services/strategy-advisor.ts`、`src/services/strategy-read.ts`、`src/lib/ai-agent/model-runner.ts`、`src/lib/ai-agent/report.ts`、`src/features/ai-agent/strategy-panels.tsx`、`src/lib/ai-agent/executor.ts`

* 测试更新：`scripts/verify-v29-api.mjs`、`scripts/verify-v29-phase2-engine.ts`、`scripts/verify-v29-phase2-path.ts`、`scripts/verify-v29-strategy.ts`

* 本阶段新增代码修复：


  * 模型错误统一分类；

  * `StrategyAdjustment.eventType` 与 `toolCallId`；

  * 规则调整执行状态回写；

  * 策略检查点续跑、空间分析结果水合、S7 候选即时物化与重试保留；

  * 模型调整必须为无任务的新假设插入验证任务；

  * 初始策略重复任务过滤，避免工具预算被重复任务耗尽；

  * 反向质疑输出预算从 1400 提升至 2600，降低 JSON 截断概率；

  * 已关联 Investigation 的模型任务统一走 V2.9 策略引擎，默认工具预算 24（clamp 6–30）。

## 8. 结论



* **真实模型策略制定通过**：DeepSeek `deepseek-chat` 通过真实 API 完成深圳策略、假设、动态调整、反向质疑、工具执行、证据回溯与最终决策。

* **真实模型动态调整通过**：M1/M2 两条模型插入任务被服务端批准并真实执行，产生 6 条新证据。

* **真实模型失败恢复通过**：预算失败后复用同一计划续跑，证据保留、候选 / 决策 / 报告唯一、无重复成功步骤。

* **数据不足正确拒绝**：成都返回 `insufficient_data`，0 候选，不生成虚假收益。

* **Phase 2.1 验收通过**。剩余风险集中在 JSON 模式稳定性、默认预算经验值、旧 `model_tools` 路径，已列入第 5.F 节，不作为本阶段阻塞。