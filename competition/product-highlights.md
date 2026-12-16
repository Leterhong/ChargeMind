# 产品创新点

> 原则：每一项创新都必须能落到代码、真实记录或可复现测试。没有证据的能力不写成“已完成”。

## 创新一：从“问答式 AI”到“自主策略智能体”

**普通问答**：用户问“深圳哪里适合建充电站”，模型直接给几个地名和理由。

**ChargeMind**：先把目标转成结构化需求，再生成调查计划，调用真实工具，形成证据，验证假设，最后才给决策类型。决策可以是 `further_investigation`，而不是被迫给出“推荐”。

**代码落点**

- 需求理解：`src/app/api/agent/requirements/understand/route.ts`、`src/lib/ai-agent/requirement-ai.ts`
- 任务分发与主链路：`src/lib/ai-agent/executor.ts`
- 策略规划：`src/services/strategy-engine.ts`、`src/services/strategy-advisor.ts`
- 工具注册表：`src/lib/ai-agent/tools.ts` 的 `TOOL_DEFS`
- 策略读取：`src/services/strategy-read.ts`

**真实证据**

- 深圳任务 `cmxmyf0pz0002ez4gtlbawgo7`：15 个 `StrategyTask`、20 个 `AgentToolCall`、20 条 `AgentEvidence`。
- 该任务有 5 次真实策略模型调用（DeepSeek Chat）：strategy、hypothesis、adjustment×2、challenge，全部 `accepted=true`、`validationResult.ok=true`。记录位于 `StrategyModelCall`，不是前端伪造。
- 最终决策 `further_investigation`，不是“为了好看”强行推荐。

**边界**

- 这是“受控自主”：AI 可以提出计划和调整，但工具调用受预算、工具注册表、Zod 参数和城市边界约束。
- 不宣称 AI 可以替代投资人拍板。

---

## 创新二：从“静态分析”到“动态调查”

**普通 BI**：指标和图表是固定的，用户自己决定下一步看什么。

**ChargeMind**：调查过程中根据证据动态插入任务、调整优先级、跳过或替换工具。每次调整都保留触发原因、验证结果和执行结果。

**代码落点**

- 调整生成与校验：`src/services/strategy-advisor.ts`、`src/services/strategy-engine.ts`
- 调整记录：`StrategyAdjustment`
- 时间线读取：`src/services/strategy-read.ts`
- 前端时间线：`src/features/ai-agent/investigation-timeline.tsx`

**真实证据**

- 任务 `cmxmyf0pz0002ez4gtlbawgo7` 有 4 条 `StrategyAdjustment`，全部 `executionResult.state=executed`。
- 其中 M1/M2 由真实模型建议触发，服务端校验后执行；S2b/S4b 为规则/证据驱动的调整。
- 调整摘要包含真实工具结果，例如“密度分析：369 条需求 POI”“竞争分析：500m 25 站 / 1000m 64 站 / 2000m 213 站”。

**边界**

- 动态调整不等于无限自主：预算、最大工具调用、最大模型调用、城市范围都由服务端限制。
- 不是所有调整都由模型发起；规则调整与模型建议在 UI 上应区分来源。

---

## 创新三：从“普通地图”到“空间证据智能”

**普通地图**：把点画在地图上，点与结论之间没有证据链。

**ChargeMind**：地图是空间证据工作台。候选点、证据、假设、策略调整、时间线事件之间可双向定位；没有坐标的城市级证据明确提示“不可定位”，不伪造位置。

**代码落点**

- 空间上下文 API：`src/app/api/map/context/route.ts`
- 空间类型：`src/lib/ai-agent/spatial-context.ts`
- 地图组件：`src/features/ai-agent/spatial-map-workbench.tsx`
- 候选 rail：`src/features/ai-agent/spatial-candidate-rail.tsx`
- 详情面板：`src/features/ai-agent/spatial-detail-panel.tsx`
- 证据浏览器：`src/features/ai-agent/spatial-evidence-explorer.tsx`
- 数据钩子：`src/features/ai-agent/use-spatial-context.ts`

**真实证据**

- 真实任务 3 个候选点均位于深圳南山区，坐标来自空间分析结果，不是随机数；`Math.random` 仅用于模型 tool call id 兜底，不参与坐标生成。
- 20 条证据覆盖 dataset、data_quality、density、competition、coverage、blindspots、opportunities、candidates、risks 等类型。
- 证据与假设之间有 155 条显式关系：40 supporting、92 opposing、23 not_used（全库统计）。
- 浏览器验收：候选点击、地图定位、证据详情、时间线事件打开均通过；1280×800 与 1440×1000 无横向溢出。

**边界**

- 当前真实任务的 20 条证据没有直接 `lng/lat` 字段，地图通过候选关联定位；城市级/无坐标证据明确不定位。
- 地图底图为高德 JSAPI，离线/无 Key 时地图可能不可用；此时 DOM 证据与列表仍可作为降级证据。

---

## 创新四：从“单次决策”到“反事实策略比较”

**普通 AI**：给一个方案，最多再给一段“建议”。

**ChargeMind**：把替代调查方案建模为反事实场景，比较基线、计划和估计指标；明确区分 `observed / planned / estimated / unknown`；不能量化的指标保持 unknown。

**代码落点**

- 场景与分析：`src/lib/agent/counterfactual/counterfactual-scenario.ts`、`src/lib/agent/counterfactual/counterfactual-engine.ts`
- API：`src/app/api/agent/tasks/[id]/counterfactual/*`
- 前端：`src/features/ai-agent/strategy-loop-panel.tsx` 的“反事实”模块

**真实证据**

- 真实任务有 4 个反事实场景：调整调查顺序、删除重复任务、补齐证据缺口、数据不足。
- 最终用于审批的分析：`cmxn1wtlr0001ezmsm3vcwx40`，v4，`completed`，`validationStatus=ok`，`comparisonResult=potentially_improved`。
- 分析记录保留 input fingerprint、替代计划、风险与限制；没有把“潜在改善”写成“已证明改善”。

**边界**

- “潜在改善”是分析结论，不是执行后已验证的收益。
- 反事实工具 `available` 只表示注册可用，不代表已经执行。

---

## 创新五：从“AI 建议”到“人工审批和真实执行”

**普通 Agent**：模型说“我已执行”，实际上可能只是生成了一段文本。

**ChargeMind**：AI 只能提出替代方案；执行必须由管理员审批。审批绑定 task、city、scenario、analysis 版本、analysis fingerprint、baseline fingerprint、alternative plan hash、计划快照和执行限制。服务端在创建执行、运行执行时再次校验，前端参数不能绕过。

**代码落点**

- 审批：`src/lib/agent/execution/strategy-approval.ts`
- 执行计划：`src/lib/agent/execution/strategy-execution-plan.ts`
- 执行引擎：`src/lib/agent/execution/strategy-execution.ts`
- API：`src/app/api/agent/tasks/[id]/counterfactual/[scenarioId]/approval/*`、`.../execution/*`
- 前端：`strategy-loop-panel.tsx` 的“人工审批”“真实执行”模块

**真实证据**

- 审批 `cmxobzzcl002nezm873i2qqef`：`approved`，审批人 `admin`，`allowScopeExpansion=false`，`maxToolCalls=28`。
- 执行 `cmxobzzfz002rezm85tpeokin`：`completed`，20 次调用全部 `ok_real`，`isSimulated=false`，调用耗时合计 1346 ms。
- 执行没有写入原调查的 `AgentToolCall`、`AgentEvidence`、`StrategyTask`；原决策仍是 `further_investigation`。
- 浏览器中显示“真实调用 20 / 模拟 0”，并明确“独立账本，不回写原调查”。

**边界**

- 真实执行是**只读调查工具**执行，不是投资、建设、资金或交易动作。
- 执行成功只证明工具与流程可运行，不证明策略带来商业收益。
- 执行中取消未完成 HTTP 层端到端复现；部分成功只在服务层注入测试覆盖。

---

## 创新六：从“工具执行”到“结果评估与候选学习”

**普通 Agent**：执行完就结束，最多说“已完成”。

**ChargeMind**：执行后生成 Outcome、Effectiveness 和 Learning。Observed 指标直接来自执行账本；无法确认的指标保持 unknown；学习记录默认 candidate，不自动训练、不自动升级。

**代码落点**

- Outcome / Effectiveness：`src/lib/agent/execution/strategy-execution.ts`
- Learning：`src/lib/agent/execution/strategy-learning.ts`
- API：`.../execution/[executionId]/outcome`、`/api/agent/tasks/[id]/learning`
- 前端：`strategy-loop-panel.tsx` 的“结果评估”“学习记录”

**真实证据**

- Outcome `cmxoc00rq003yezm8p1ifet1e`：`observed`，20 次实际调用、20 成功、0 失败、0 跳过、6 次重复、1346 ms。
- Effectiveness `cmxoc00rz0040ezm8ne15u0lb`：`no_measurable_improvement`。原因：实际/基线/计划均为 20 次，且成功调用中仍有 6 次完全重复。
- Learning `cmxoc00sc0042ezm8obugigen`：`candidate`，`confidence=observed_execution`，关联真实 execution 与 approval。
- 页面明确提示“候选经验不是已验证最佳策略”。

**边界**

- 当前没有证明商业收益，也没有证明调查效率提升。
- Learning 仍是 candidate；没有自动训练或修改模型权重。
- `evidenceProduced / decisionSupportChanges / hypothesisValidationChanges / newRisks` 均为 unknown，不能包装成“执行产生了新证据”。

---

## 创新七：从“空间评分”到“可复算的投资测算”

**普通 BI / 地图工具**：给出候选点或评分，但不回答“投下去划不划算”；普通 AI 可能直接生成一段 IRR 故事，无法复算。

**ChargeMind**：在同一个候选、同一座城市上，把空间证据接到 CAPEX、OPEX、服务费收入、利用率、NPV、IRR、回收期、保本利用率与单因素敏感性。结果保存为 `InvestmentCase` 时，同时保留输入假设与结果快照，可回溯、可重算。

**代码落点**

- 模型：`src/services/investment-model.ts`（纯确定性函数，`investment_v1`）
- API：`src/app/api/investment/analyze/route.ts`、`src/app/api/investment/cases/route.ts`
- 页面：`src/app/investment-analysis/page.tsx`、`src/features/investment/investment-workbench.tsx`
- 持久化：Prisma `InvestmentCase` + migration `20261216163000_v212_investment_case`
- 演示数据：`prisma/seed.ts` 写入 `pilot-shenzhen-c1` / `pilot-shenzhen-c2`

**证据**

- 默认假设下：总投资 82.6 万元、NPV 40.46 万元、IRR 17.77%、回收期 4.58 年、保本利用率 9.67%/4.03%。
- 深圳半真实示范：C2（利用率假设 13%/6%）NPV 58.23 万元、IRR 21.7%、回收期 3.99 年；C1（9%/4%）NPV -11.54 万元、IRR 4.9%、回收期 8.02 年。
- 单元测试新增投资测算 5 项：可复算、利用率单调性、情景单调性、可行性一票否决、零收入不伪造 IRR。
- 真实浏览器验收：页面可运行测算、渲染 ECharts 现金流图、保存案例并在列表中回载。

**边界**

- 投资测算的规模、服务费、成本与利用率是**假设输入**，不是真实经营数据；`pilot-case.md` 明确标注为半真实示范。
- 可行性台账未核实时只会提示，不会自动当作通过；保本利用率和敏感性用于揭示假设脆弱点，不是收益承诺。
- 真实客户试点尚未发生；需要真实报价、订单/车流、场地方条款校准后，才能说模型有外部有效性。

---

## 创新点与参赛方向对应

| 参赛方向关注点 | ChargeMind 的对应能力 | 证据级别 |
|---|---|---|
| 真 Agent，而不是套壳问答 | 规划、工具、证据、假设、调整、决策 | A/B/C |
| 能处理真实业务问题 | 深圳充电站选址真实任务 | A |
| 有空间智能 | 地图、候选、证据、五类空间分析 | A/B |
| 能反思与比较策略 | Reflection v3、Counterfactual v4 | A |
| 有安全与人工边界 | 审批绑定、hash、只读执行 | A/B/C |
| 能评估结果 | Outcome、Effectiveness、Learning | A/B |
| 能落到投资判断 | 投资测算、现金流、NPV/IRR、敏感性、保本利用率 | 假设驱动 / 可复算 |
| 不夸大 | unknown、candidate、no_measurable_improvement 如实展示 | A |

## 一句话总结

ChargeMind 的创新不在于“多了一个 AI 对话框”，而在于把**调查规划、空间证据、假设验证、反事实比较、人工审批、真实执行、结果评估、候选学习**串成一条可审计的策略闭环，并且敢于把未证明的部分标成 unknown / candidate。
