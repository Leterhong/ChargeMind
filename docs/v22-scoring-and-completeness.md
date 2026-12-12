# V2.2 六维评分与数据完整度

对应任务书第四、第六项：修复"部分类别失败被补零"，并把**权重 / 数据完整度 / 可评估比例 / 可信度**四件事拆开。

---

## 1. 修复：子类目部分失败不再补零

### 修复前（`decision-engine.ts`）

```ts
const demandQueried = queried.has("residential") || queried.has("office");  // 或关系
const office = m.rings1km["office"]?.subjects ?? 0;                        // 缺失 → 0
```

`residential` 成功、`office` 失败时：维度判为**可评估**，且 office 按 0 参与计算 → 因缺数据而惩罚候选。`commercial`（mall + consumption）同构。

### 修复后

维度声明所需输入，**全部到齐才可评估**；部分到齐时：

```json
{
  "key": "demand",
  "evaluable": false,
  "normalized": null,
  "partial": true,
  "provisionalScore": 25.0,          // 仅展示，绝不进入总分
  "missingReason": "类别未成功取数：office",
  "inputs": { "required": ["residential","office"], "available": ["residential"], "missing": ["office"] },
  "evidence": "仅取到 residential，缺少 office；按口径不合并计算（参考分 25 不进入总分）"
}
```

同样处理 `commercial`（`mall` + `consumption`）。

**既不惩罚也不虚增**：部分数据不产生计入分，只给参考值；总分只由完整可评估维度加权。

### "查询成功但为 0" 的处理（区分三种状态）

| 情形 | 字段 | 处理 |
|---|---|---|
| 查询成功、结果 0 条（竞争维度） | `chargingWithin500 = 0` | `evaluable=true`、`normalized=100` —— 周边确实没有竞品，这是有效的 0 值 |
| 查询成功、结果 0 条（覆盖维度） | `nearestChargingM = null` | `evaluable=false`、`partial=true`、`provisionalScore=100` —— "没有站"无法用"最近距离"量化，不强行换算成分 |
| 查询失败 / 未查询 | `queried=false` | `evaluable=false`，`missingReason` 说明，`inputs.missing` 列出缺失类别 |

---

## 2. 四个概念分离

| 概念 | 字段 | 定义 | 与权重关系 |
|---|---|---|---|
| 评分权重 | `weights` | 归一后权重（和恒为 1） | 就是它本身 |
| 数据完整度 | `dataCompleteness.ratio` | **实际采集项 / 应有项**（7 项） | **无关** |
| 可评估维度比例 | `evaluableRatio` | 可评估维度数 / 6 | 无关 |
| 评分可信度 | `confidence` + `confidenceReason` | 由前三者与"部分取数维度数"分级 | 无关 |

应有数据项（`REQUIRED_DATA_ITEMS`，共 7）：

```
residential · office · mall · consumption · charging_station · driving_route · feasibility
```

> 注意：`evaluableWeight`（可评估维度的权重和）仍保留，但它表示**评分覆盖度**，不再被当作"数据完整度"使用。

### 候选数据状态（`dataCompleteness.status`）

| 状态 | 判定 | 是否参与排名 |
|---|---|---|
| `complete` | `ratio ≥ 0.85` 且核心三维（需求/覆盖/竞争）全部可评估 | 是 |
| `partial` | `0.5 ≤ ratio < 0.85`，或核心维度缺一 | 是（附风险提示） |
| `insufficient` | `ratio < 0.5`，或核心维度可评估 ≤1 | **否**（`rank = null`，仅展示参考分） |

`participatesInRanking(out)` 供路由与 Agent 工具共用；排名只会分配给 `complete / partial`。

### 可信度分级

| 级别 | 条件 |
|---|---|
| high | `ratio ≥ 0.85` 且可评估维度 ≥5 且无部分取数 |
| medium | `ratio ≥ 0.5` 且可评估 ≥3 且部分取数 ≤2 |
| low | 其余（结论仅作方向参考） |

---

## 3. 涉及文件

| 文件 | 变更 |
|---|---|
| `src/services/decision-engine.ts` | `DimensionResult` 增 `inputs/partial/provisionalScore`；新增 `REQUIRED_DATA_ITEMS`、`computeDataCompleteness`、`assessConfidence`、`evaluateCandidate`、`participatesInRanking`；`EngineOutput` 增四要素 |
| `src/app/api/decision/score/route.ts` | 改用 `evaluateCandidate`；`CandidateMetrics.completeness` 改为采集项比例（不再是 sourceMode 启发式）；排名排除 `insufficient` |
| `src/services/agent-tools.ts` | `candidate_score` 同步；排名排除数据不足候选；证据文案改用数据完整度/可信度 |
| `src/services/scenario.ts` | 改用 `evaluateCandidate` |
| `src/services/spatial-analysis.ts` | 每类输出 `status/source/fromCache/fetchedAt/count` |
| `scripts/unit-tests.ts` | 新增 8 个 V2.2 用例 |

## 4. 测试结果（真实执行）

`npx tsx scripts/unit-tests.ts` → **26/26 通过**，其中 V2.2 新增：

| 用例 | 断言要点 | 结果 |
|---|---|---|
| residential 成功 / office 失败 | demand 不可评估、`partial=true`、有参考分、`missing` 含 office | ✓ |
| office 成功 / residential 失败 | 方向对称 | ✓ |
| mall 成功 / consumption 失败 | commercial 不可评估 + 参考分 | ✓ |
| 充电站成功但 0 条 | competition = 100（有效 0 值）；coverage 不可量化（参考 100） | ✓ |
| 全部类别成功 | 六维可评估、完整度 1.0、状态 complete、可信度 high | ✓ |
| 多维失败 | 状态 insufficient、`participatesInRanking=false`、完整度 <0.5 | ✓ |
| 改权重 | 完整度与可评估比例不变、总分变化 | ✓ |
| 完整度口径 | 采集 2 项 / 应有 7 项 ≈ 0.286 | ✓ |

线上实测（3 个候选，`refreshMetrics=false`）：数据完整度 71%、可评估比例 67%、可信度 medium —— 缺 `driving_route` 与 `feasibility` 两项，与实际数据状况一致。

## 5. 已知局限

- 7 项"应有数据"是当前模型依赖项的枚举，未来新增维度需同步维护 `REQUIRED_DATA_ITEMS`。
- 阈值（0.85 / 0.5）为业务规则，尚未用大量真实项目标定；已通过单元测试锁定行为，改动需同步更新测试与文档。
- `insufficient` 候选仍会写入 `DecisionScore`（保留证据），只是 `rank=null`，历史批次不受影响。
