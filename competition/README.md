# ChargeMind 参赛材料

> 项目：ChargeMind —— 首席策略家（Chief Strategist）  
> 方向：首席AI应用  
> 版本口径：V2.10 参赛版（Stage 1 / Stage 2 / Stage 3）+ V2.12 投资测算与示范案例 + 邮箱账号<br>
> 材料日期：2026-12-19

## 这套材料回答什么

本目录用于赛事评审、现场演示和技术答辩，不替代项目源码与测试报告。它把“产品是什么、凭什么成立、哪些已经验证、哪些还没有验证”分开讲清楚。

| 文件 | 用途 |
|---|---|
| `project-introduction.md` | 项目背景、问题、定位、用户、能力与场景 |
| `product-highlights.md` | 七项产品创新及对应代码/测试证据 |
| `technical-architecture.md` | 系统架构、Agent 流程、空间流程、审批执行流程、证据关系（Mermaid） |
| `innovation-analysis.md` | 与普通问答、BI、大屏、单点地图工具的差异与创新边界 |
| `demo-script.md` | 5–8 分钟现场演示脚本，含点击位置、展示数据、讲解词与边界 |
| `demo-script-5min.md` | **5 分钟快速演示主线**：真实调查 → 投资测算 → 审批与边界 |
| `demo-video.mp4` | **更新版演示视频（3 分 50.9 秒，1920×1080，30 fps）**：中文配音与烧录字幕；邮箱登录 → 数据可信度 → 深圳调查与不确定性 → 地址补全/输入提示/多模式路径/去重评分/覆盖分析 → 投资测算 → 审批与执行边界 |
| `demo-video.srt` | 更新版视频的中文字幕 sidecar（49 条，已按场景时间轴对齐） |
| `demo-video-v1-1280x800-20261216.mp4` | 旧版演示视频存档（1280×800，约 3 分 53 秒，中文旁白，无字幕流） |
| `demo-video-narration.md` | 更新版视频旁白、时间轴、环境口径与画面要点 |
| `demo-checklist.md` | 演示前、中、后的检查清单与故障回退 |
| `evidence-register.md` | 能力—页面—API—真实数据—测试—限制的证据清单 |
| `pilot-case.md` | **半真实示范案例**：深圳两个候选的空间样本 + 投资测算 + 敏感性 + 真实试点数据清单 |
| `known-limitations.md` | 已知限制、未覆盖测试、未验证事项与合规边界 |
| `符合性声明-电策.docx` | **V2 申报用符合性声明**：作品信息已填，个人身份信息、签名与日期需参赛人本人补充 |
| `README.md` | 阅读顺序、证据分级与快速事实 |

## 更新版演示视频（2026-12-19）

- **规格**：1920×1080、30 fps、H.264 + AAC；中文配音为 Edge TTS `zh-CN-XiaoxiaoNeural`（语速 -5%）；视频内有烧录字幕，另附 `demo-video.srt`。
- **环境口径（不要混用）**：总览与智能选址使用线上生产环境 `chargemind.lethehong.top`；AI 调查任务、投资示范案例、审批/执行/学习记录使用**本地演示库**。生产库当前没有对应的审批/执行/学习记录，因此不能把视频里的闭环当作“线上可复核”。
- **数据口径**：总览数据采集日为 2026-12-19；生产概览的库内 POI 9895、充电站样本 7595、需求 POI 2300、选址候选 14、已评分 12、类别完整度 100%。
- **投资口径**：本地演示的两个 `pilot-shenzhen` 案例为投前假设测算（C2：NPV 58.23 万、IRR 21.7%、回收期 3.99 年；C1：NPV -11.54 万、IRR 4.9%），不是收益承诺，也不是真实客户试点。
- **新增能力**：高德逆地理编码、搜索输入提示、驾车/步行/骑行/公交路径规划；候选同位置去重与一键六维评分；覆盖与盲区分析跟随当前候选或地图选点。
- **视频结尾**已在片尾卡上标注以上混合环境口径与投资边界。

## 建议阅读顺序

1. **评委快速了解产品**：`project-introduction.md` → `product-highlights.md` → `innovation-analysis.md`。
2. **技术评委核查实现**：`technical-architecture.md` → `evidence-register.md` → `known-limitations.md`。
3. **现场演示人员**：`demo-script.md` → `demo-checklist.md` → `evidence-register.md`。

## 证据分级（必须区分）

本材料把证据分为四级，任何“已完成”的判断都必须能落到具体级别：

| 级别 | 含义 | 示例 |
|---|---|---|
| A. 真实业务记录 | 真实数据库记录，可在页面/API 复核 | 深圳任务 `cmxmyf0pz0002ez4gtlbawgo7` 的 20 次调查工具调用、20 条证据、15 个策略任务 |
| B. 真实只读执行 | 管理员真实审批后，走真实工具注册表与 Zod 校验的执行 | Execution `cmxobzzfz002rezm85tpeokin`，20/20 `ok_real`，`isSimulated=false` |
| C. 自动化/注入测试 | 服务层或引擎测试，使用真实 PostgreSQL 或注入模型/工具结果 | Phase 1.2 服务层 53/53、Phase 1.0 引擎 24/24、Stage 3 API 28 PASS |
| D. 计划/推断 | 尚未由真实数据证明的内容 | “策略能提升商业收益”“候选学习已 validated”均不属于已证明事实 |

**规则：C 级不能冒充 A/B 级；D 级不得写成已完成。**

**补充说明**：`pilot-case.md` 中的投资测算属于“半真实示范案例”——空间候选与 POI 来自深圳阶段0真实样本，利用率/成本/服务费等投资假设由案例显式设定；不是真实客户订单数据，也不属于 A 或 B 级证据。

## 快速事实

- **真实案例城市**：深圳市（adcode `440300`）。
- **真实任务**：`cmxmyf0pz0002ez4gtlbawgo7`，深圳 500 万元充电站选址调查。
- **调查链路**：15 个 `StrategyTask`、20 个 `AgentToolCall`、20 条 `AgentEvidence`、11 个假设（3 supported / 5 inconclusive / 3 rejected）、4 次动态调整、5 条风险质疑（4 条 high）、最终决策 `further_investigation`。
- **真实审批**：`cmxobzzcl002nezm873i2qqef`，`approved`，审批人 `admin`。
- **真实执行**：`cmxobzzfz002rezm85tpeokin`，`completed`，20 次调用全部 `ok_real`，调用耗时合计 1346 ms。
- **结果评估**：`cmxoc00rq003yezm8p1ifet1e`，`observed`；Effectiveness `cmxoc00rz0040ezm8ne15u0lb`，`no_measurable_improvement`。
- **候选学习**：`cmxoc00sc0042ezm8obugigen`，`candidate`，未 validated。
- **当前 Git**：`main`；最新提交以 `git log -1` 为准，演示前确认工作区与线上版本一致。
- **投资测算**：`investment_v1`；输入假设 + 确定性输出；保存为 `InvestmentCase`，访客只能看到自己的案例；深圳示范案例 `pilot-shenzhen-c1` / `pilot-shenzhen-c2` 由 seed 生成。
- **重要口径**：投资测算与示范案例不是真实客户试点；没有真实订单、车流、电价合同、土地/电力/消防踏勘数据，不能宣称真实商业收益。

## 一句话定位

**ChargeMind 不是“会聊天的选址报告生成器”，而是一个在人类审批边界内，能够规划调查、调用真实工具、组织空间证据、验证假设、比较反事实策略，并对执行结果做可追溯评估的 AI 首席策略家。**

## 合规声明

- 本项目不提供自动投资决策、自动资金操作或收益承诺。
- 当前真实执行是**只读调查工具执行**，不是交易、建设或资金动作。
- 当前候选学习是 `candidate`，不是已验证的最佳策略，也没有自动训练模型。
- 未部署线上最终版本前，不宣称已完成线上验收。
