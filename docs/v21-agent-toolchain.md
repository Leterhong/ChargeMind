# ChargeMind V2.1 Agent 工具链说明

核心约束：Agent 的**规划器是确定性规则实现**（无模型也能跑完全流程），模型只在用户显式勾选解读且已配置 Key 时才被调用，用于生成"业务解读"这一自然语言层，**不参与任何取数、计算与排序**。

---

## 一、执行流程（11 步）

| 步 | 名称 | 实现要点 |
|---|---|---|
| 1 | 理解任务与提取城市/区域 | `parseTask()` 确定性解析，命中 `CITIES` 配置；失败不猜测坐标 |
| 2 | 生成分析计划 | 固定 11 步，显式告知数据通路（实时优先 / 无 Key 降级并标注） |
| 3 | 定位区域锚点 | `place_search` 取首个有效 POI；失败则回落库内匹配或**已验证**焦点区 |
| 4 | 周边 POI 与需求锚点 | `nearby_search` 十类统计；并从真实 POI 提取住宅/办公/商业/枢纽**最近主体**作为需求锚点 |
| 5 | 充电竞争设施 | `charging_query` 实时取数；仅未配置 Key 时降级库内样本并标注 |
| 6 | 区域覆盖统计 | `area_stats` 6×6 格网，输出覆盖数与缺口 TOP |
| 7 | 生成候选位置 | 取**覆盖缺口格网中心**，且与区域锚点直线距离 ≥ **200m**；不足时按确定性规则派生东/北 600m 位 |
| 8 | 道路可达性 | `route_plan`，方向固定为「**需求锚点 → 候选位置**」；直线 <30m 跳过并记 `accessNotes` |
| 9 | 六维评分 | `candidate_score(anchors)`：每个候选对最多 3 个需求锚点逐一实测驾车，结果真实进入可达性维度 |
| 10 | 多方案对比 | `compare_candidates`：总分/设施/竞争/完整度/优势/风险（规则推导，非 AI） |
| 11 | 结论与证据 | 置信度按"失败工具数 / 平均完整度 / 是否含模拟成分"确定性分级并给出理由 |

### 1.1 关键修正：候选位置与需求锚点必须分离

**修复前的问题**：候选位置直接取区域锚点坐标，导致可达性分析的起终点完全相同（距离 0），可达性维度要么失真、要么恒满分；业务上等同于"在自己的位置上建站再问自己有多远"。

**修复后**：

- 候选来自「覆盖缺口格网中心」（与充电站最远的位置，业务上也确实是最该补桩的位置）；
- 候选与区域锚点保持 ≥200m 距离，杜绝退化为同一点；
- 可达性起点改为**真实需求点**（住宅/写字楼/商场/枢纽的最近主体），终点为候选。

实测：`accessibility` 维度 `evaluable=true`，`raw.anchors=3`，`avgDrivingSeconds=491`，`evidence` 中列出 3 个真实锚点名（华润隆地、深业幸福家托育、乐洲Lifejoy商场）。

---

## 二、八个工具

| # | 工具名 | 标签 | 入参（Zod） | 真实实现 |
|---|---|---|---|---|
| 1 | `place_search` | 地点搜索 | `keywords`(1-80), `city`(1-30) | `/v3/place/text`，返回 poiId/坐标/类别 |
| 2 | `nearby_search` | 周边POI搜索 | `lng`, `lat`, `radii`(1-3 个, 100-5000) | 十类 `place/around` + 多半径分环 |
| 3 | `charging_query` | 充电站查询 | `lng`, `lat`, `radiusM`(100-5000) | 充电站三类实时检索；**仅 Key 未配置**时降级库内样本并标注来源 |
| 4 | `route_plan` | 道路路径规划 | `origin`/`destination`（"lng,lat"） | `/v3/direction/driving`（strategy=0），空结果抛错不伪造 |
| 5 | `area_stats` | 区域空间统计 | `centerLng`,`centerLat`,`spanM`,`cellM` | 格网覆盖分析，输出缺口格网 TOP |
| 6 | `candidate_score` | 候选位置评分 | `candidateIds`(1-6), `weights?`, `refreshMetrics`, `anchors?`(≤3) | 取数→快照→六维→归一→排名，可达性多锚点实测 |
| 7 | `compare_candidates` | 多方案比较 | `candidateIds`(2-4) | 读最近评分与快照，规则推导优势/风险 |
| 8 | `report_generate` | 决策报告生成 | `title`, `candidateId?` | 调 `buildReportContent()` 生成含证据链报告并落库 |

工具统一返回 `{ summary, data, evidence[], sources[], isSimulated }`；**失败直接抛错，由编排器如实上报**，不返回"看起来成功"的空结果。

---

## 三、执行记录与可追溯

每次工具调用写入 `AgentToolCall`：`tool / args / status(ok\|error) / resultSummary / evidence / sources / isSimulated / durationMs / sessionId`。
失败也会记录（`status=error`），便于事后核对"当时到底哪个工具挂了、入参是什么"。

会话与消息存 `ChatSession` / `ChatMessage`；结论消息的 `payload` 含 `confidence`、`confidenceReason`、`evidence`、`sources`、`anySimulated`、`candidateIds`。

---

## 四、结论可信度分级（确定性）

```
初始：high
有工具失败                    → medium（理由：N 个工具失败（列表））
平均完整度 < 0.8              → medium（理由：平均完整度 x%）
平均完整度 < 0.5 或 失败≥3 或 无评分 → low
含模拟数据成分                → low
否则理由：全部工具成功且完整度 ≥80%
```

置信度会连同理由一起输出，前端与报告都必须展示，避免"一句话结论"。

---

## 五、模型使用边界

| 场景 | 行为 |
|---|---|
| 用户未勾选 AI 解读 | 完全不发起模型调用（无网络请求） |
| 勾选但未配置模型 | 明确提示"未配置模型：跳过 AI 解读"，不自动选默认供应商 |
| 勾选且已配置 | 仅发送结论/排名/失败项/模拟标记 JSON，要求"不得编造数据中不存在的数字、不得把模拟描述为真实、必须提示演示口径" |
| 模型调用失败 | 输出"AI 解读失败（原因），不影响上述数据结论" |

没有任何内置供应商、默认 Key 或自动调用路径；Key 仅存服务端（AES-256-GCM），任何接口不回传明文/密文。

---

## 六、实测记录

任务「深圳南山科技园是否适合建设充电站」：11/11 步骤 done、0 工具失败、置信度 high、可达性 3/3 候选实测成功，推荐 75.1 / 63.0 / 62.1 分。
修复前同一任务步骤 4/5/7/9 全部 failed（高德取数超时），可达性维度不可评估。

详见 `docs/v21-test-report.md`。
