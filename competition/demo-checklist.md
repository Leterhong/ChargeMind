# 演示检查清单

> 目标：把“演示失败”的概率降到最低，同时保证不误触发模型、执行或数据修改。

## 一、演示前一天

- [ ] 确认代码版本：分支 `main`，最新提交以 `git log -1` 为准；赛前确认投资测算与竞赛材料已提交。
- [ ] 确认工作区干净或仅有预期的本地材料；不要在现场临时修改代码。
- [ ] 确认数据库可用：本地 PostgreSQL `127.0.0.1:55432/chargemind`。
- [ ] 确认 Migration 状态：`npx prisma migrate status` 显示 “Database schema is up to date!”。
- [ ] 确认真实链路仍存在：运行只读脚本 `npx tsx --env-file=.env .local/query-stage3-final.ts`。
  - [ ] Approval `cmxobzzcl002nezm873i2qqef` 为 `approved`。
  - [ ] Execution `cmxobzzfz002rezm85tpeokin` 为 `completed`，20 次调用，20 次 `ok_real`。
  - [ ] Outcome `cmxoc00rq003yezm8p1ifet1e` 为 `observed`。
  - [ ] Learning `cmxoc00sc0042ezm8obugigen` 为 `candidate`。
  - [ ] 原调查计数仍为 `AgentToolCall=20 / AgentEvidence=20 / StrategyTask=15`。
- [ ] 确认模型配置存在且启用，但**演示前不点击模型测试/探测**。
- [ ] 确认高德 JSAPI Key 可用；如果现场网络受限，准备地图截图作为备选。
- [ ] 确认投资示范案例存在：`npm run db:seed` 后有 `pilot-shenzhen-c1` / `pilot-shenzhen-c2`；演示前不要在线上现场运行 seed，若缺失改用页面“运行测算”回退。

## 二、演示前 30 分钟

### 2.1 构建与服务

如果服务未运行：

```powershell
Set-Location G:\ChargeMind
npm run typecheck
npm run build
npm start
```

- [ ] `npm run typecheck` 通过。
- [ ] `npm run build` 通过。
- [ ] `http://127.0.0.1:3000/api/health` 返回 `database.connected=true`。
- [ ] 浏览器打开 `http://127.0.0.1:3000/login`，登录成功。
- [ ] 城市切换为深圳市（440300）。
- [ ] 打开 `http://127.0.0.1:3000/ai-agent?task=cmxmyf0pz0002ez4gtlbawgo7`。
- [ ] 页面顶部显示“V2.10 策略闭环”。
- [ ] 地图、3 个候选、底部 5 个 tab 都可见。
- [ ] 打开 `http://127.0.0.1:3000/investment-analysis`，确认候选下拉框有候选，已保存案例中有两个示范案例。

### 2.2 只读预检（不触发模型/执行）

- [ ] 点击候选 #1，地图聚焦，右侧详情切换。
- [ ] 点击“策略与决策”，能看到 15 个任务、11 个假设、5 条质疑、`further_investigation`。
- [ ] 点击“调查时间线”，事件能打开右侧详情。
- [ ] 点击“证据与工具”，能看到 20 条证据。
- [ ] 点击“策略闭环”，六个模块按钮都在，顶部链路 ID 不截断。
- [ ] 点击“结果评估”，能看到 `no_measurable_improvement`。
- [ ] 点击“学习记录”，能看到 `candidate`，不是 validated。
- [ ] 在投资测算页点击 `pilot-shenzhen-c2`，确认 NPV、IRR、回收期、利用率情景和敏感性表可见。
- [ ] 在投资测算页点击一次“运行测算”（不保存），确认不调用外部模型、不刷外部接口；不保存也没关系。
- [ ] 浏览器开发者工具 Console 无红色报错。
- [ ] 1280×800 与 1440×1000 分辨率下无横向滚动条（`document.documentElement.scrollWidth === innerWidth`）。

### 2.3 故障回退准备

- [ ] 保存关键截图到本地：地图、候选详情、策略与决策、策略闭环六模块、结果评估、学习记录。
- [ ] 保存投资测算页截图：KPI、现金流图、利用率情景、敏感性表和风险提示。
- [ ] 保存 `query-stage3-final.ts` 的输出文本，评委质疑时可展示真实 ID。
- [ ] 准备离线版材料：本目录 `README.md`、`demo-script.md`、`evidence-register.md`。
- [ ] 准备 `demo-script-5min.md` 与 `pilot-case.md` 作为 5 分钟版和投资案例说明。
- [ ] 如果地图加载失败：明确说“地图依赖高德 JSAPI，当前网络不可用；证据列表与详情仍是真实数据”，不要假装地图正常。
- [ ] 如果页面 500：检查 `.env` 数据库连接、`npm start` 日志；不要在现场执行 Migration 或删除数据。

## 三、演示中（严格禁止）

- [ ] **不点击**“发起 AI 复盘”“重新分析”“运行执行”“创建执行”“批准/拒绝”等写操作。
- [ ] 不打开 `/settings` 做模型测试。
- [ ] 不切换城市后再切回，除非需要演示隔离；切换会刷新页面。
- [ ] 不刷新页面除非演示“刷新后任务仍在”（新版已支持 `?task=` 持久化）。
- [ ] 不打开 Prisma Studio 或数据库客户端。
- [ ] 不执行任何 `prisma migrate`、`db:seed`、测试脚本。
- [ ] 不清理历史报告或测试数据。

## 四、演示后

- [ ] 关闭浏览器中的管理员会话，或退出登录。
- [ ] 确认没有因为误点击产生新的 `StrategyApproval` / `StrategyExecution` / `StrategyLearningRecord`。
- [ ] 如产生新记录，记录 ID 并在答辩中说明；不要删除真实记录。
- [ ] 如服务需要继续运行，保留 `npm start` 进程；如不需要，停止本地服务。
- [ ] 保存本次演示的截图与 console 日志，归档到 `.local/ui-acceptance/` 或赛事材料目录。

## 五、现场问答速查

| 评委可能问 | 建议回答 |
|---|---|
| “这是不是写死的演示数据？” | 打开任务 ID、执行 ID、Outcome ID；说明可用只读脚本复核；展示 20 次调用与 20 条证据。 |
| “投资测算的利用率哪来的？” | 示范案例的利用率是显式假设，不是订单实测；真实试点需用当地订单/车流校准。 |
| “C1/C2 的 NPV 能信吗？” | 它是确定性模型的输入输出，不是承诺；页面展示敏感性、保本利用率和“可行性未核实”提示。 |
| “这些是真实客户吗？” | 不是。项目是半真实示范案例 + 真实历史调查记录；真实客户试点尚未发生，正在寻找合作方。 |
| “AI 真的调用了模型吗？” | 展示 5 次 `StrategyModelCall`（DeepSeek Chat，accepted=true）；说明本次演示不重新调用，避免 Token 消耗。 |
| “执行是真的吗？” | 展示 Execution `cmxobzzfz002rezm85tpeokin`，20/20 `ok_real`，`isSimulated=false`；说明是只读工具，不是资金操作。 |
| “策略有效吗？” | 如实回答：当前 `no_measurable_improvement`，20 次 vs 20 次，6 次重复；没有证明商业收益。 |
| “学习记录 validated 了吗？” | 没有，当前是 `candidate`；没有自动训练。 |
| “能自动投资吗？” | 不能，也不做；只做调查策略与只读执行，最终由人审批。 |
| “线上地址？” | 当前未部署线上，只有本地生产构建；不宣称线上验收。 |
| “为什么有重复报告？” | 历史测试/历史任务产生的同名报告；按任务与会话隔离，不参与参赛主链路；不删除真实历史数据。 |

## 六、最小故障处置

| 故障 | 处置 |
|---|---|
| 登录失败 | 检查 `ADMIN_PASSWORD` / `ADMIN_PASSWORD_HASH`；不要重置数据库 |
| 城市不是深圳 | 右上角城市选择器切换深圳；等待刷新 |
| 任务打不开 | 直接用 `?task=cmxmyf0pz0002ez4gtlbawgo7`；确认城市是深圳 |
| 地图空白 | 检查 JSAPI Key / 网络；用候选列表与证据详情继续演示，明确说明地图依赖 |
| 策略闭环为空 | 确认任务 ID 正确；不要误点“发起 AI 复盘”；展示只读预检截图 |
| 页面报错 | 停止演示写操作，切到材料文档与截图；记录错误，不在现场修库 |
| 误点执行 | 立即停止；记录新执行 ID；不要删除记录；答辩中如实说明 |

## 七、演示前最后 60 秒

- [ ] 浏览器只保留一个 `/ai-agent` 标签页。
- [ ] 关闭无关通知、聊天窗口、数据库客户端。
- [ ] 确认投影分辨率与浏览器缩放 100%。
- [ ] 鼠标停在候选 #1 附近，第一句话开始。
- [ ] 记住三句话：**真规划、真证据、真审批；不夸大收益、不冒充 validated、不宣称线上。**
