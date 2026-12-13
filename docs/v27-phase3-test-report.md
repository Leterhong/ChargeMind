# ChargeMind V2.7 Phase 3 测试报告

> 日期：2026-12-13
> 环境：本地 PostgreSQL 17（55432）、线上 `http://43.164.0.215:8080`
> 分类：A 本地自动化 / B 本地真实数据库 / C 线上真实环境 / D 未验证

## A. 本地自动化

| 测试 | 命令 | 结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | 0 错误 |
| 构建 | `npm run build` | 成功 |
| 单测 | `scripts/unit-tests.ts` | 26/26 |
| 空间算法 | `scripts/spatial-engine-tests.ts` | 19/19 |
| 空间服务 | `scripts/verify-v24-engine.ts` | 11/11 |
| Phase 1 数据 | `scripts/verify-v27-investigation.ts` | 18/18 |
| Phase 3 生命周期 | `scripts/verify-v27-phase3.ts` | 14/14 |

Phase 3 单测明细：
1. 同位置候选自动匹配（confidence 0.9602, auto）
2. 名称相同但距离远 → 不匹配
3. 中等置信度 → pending（0.7611）
4. 一个旧候选最多自动匹配一个新候选
5. V1 创建身份/new
6. finalize 幂等
7. 相同候选跨版本保持 key
8. 偏移候选 changed
9. 新候选 new
10. 旧 AgentCandidate 行保留 + identity eliminated
11. 淘汰后重新出现 → reactivated
12. 对比服务 summary=[changed1, eliminated1, reactivated1]
13. 轨迹 V1/V3
14. 不同 Investigation 同坐标不共享 key

## B. 本地真实数据库

- PostgreSQL 17，`prisma migrate deploy` 应用 0012；12 个迁移；
- `prisma migrate status`：up to date；
- `prisma migrate diff`：No difference detected；
- 数据表：CandidateIdentity/CandidateMatch/CandidateChange；
- 历史 AgentCandidate `candidateKey/lifecycle = NULL`，未回填；
- finalize 事务：行锁 + 唯一约束；幂等重跑返回 already_finalized。

## C. 线上真实环境

### C1. Phase 3 API（14/14）

| # | 用例 | 结果 |
|---|---|---|
| 1 | 创建调查 | 201 |
| 2 | V1 成功 + 3 候选 | 3 个 key/new |
| 3 | V1 key/lifecycle | 全部 new |
| 4 | V2 预算变化后重跑 | 3 个 key 不变/active |
| 5 | V1→V2 对比 | hasPrevious/hasIdentity true |
| 6 | 对比版本号 | V1→V2 |
| 7 | V3 成功 | succeeded |
| 8 | V3 报告跨版本章节 | 章节存在（17 章节） |
| 9 | V2→V3 变化 | new2/changed1/eliminated2 |
| 10 | 候选轨迹 | 200，有 history |
| 11 | 确定性解释 | source=deterministic |
| 12 | 真实模型解释 | source=model |
| 13 | 跨城 | 403 |
| 14 | 三版报告均存在 | 3 份，未覆盖 |

### C2. 浏览器

- V3 任务详情：candidateKey/lifecycle 显示；
- “对比上一版本”：V2→V3 卡片、六类计数、变化列表、原因/决策影响；
- “AI 解释变化”：真实 DeepSeek 返回模型解释；
- “历史轨迹”：版本/评分/等级/变化；
- 地图：候选 lifecycle 色 + 淘汰候选 × 标记；
- 截图：`docs/assets/v27/phase3/01-compare.png`、`02-ai-explain.png`、`03-history.png`。

### C3. 回归

| 套件 | 结果 |
|---|---|
| V2.5 Agent | 25/25 |
| V2.2–V2.4 e2e | 40/40 |
| Phase 1 API | 14/14 |
| Phase 1 数据/报告 | 18/18 |
| Phase 3 生命周期 | 14/14 |
| 地图专项 | 9/9 API + 浏览器（前序） |

### C4. 线上迁移

- 0012 已应用；`CandidateIdentity/CandidateMatch/CandidateChange` 可查询；
- 历史 57 报告/历史候选未删除；
- 当前测试调查已清理，保留 Phase 1 历史调查。

## D. 尚未验证

| 项 | 原因 |
|---|---|
| pending 匹配确认/拒绝 | 本阶段仅展示 pending；未做操作 API/UI |
| 受控“仅数据更新”归因 | 线上测试主要混合需求/数据变化；无独立城市数据替换实验 |
| 拆分/合并确认 | 算法防一对多自动合并；无拆分/合并 UI |
| 20+ 并发 finalize | 未压测 |
| 历史候选回填 | 设计禁止猜测回填 |
| 模型解释的事实性 | 模型只读结构化数据；不保证措辞完全准确，caveats 提示 |

## 失败记录

- 一次 Phase 3 API 测试在 V1 后遇到公网连接 reset（`UND_ERR_SOCKET`）；未修改测试口径，给请求加重试后完整重跑 14/14。
- 一次本地 Phase 3 生命周期测试在清理阶段遇到 PostgreSQL `ConnectionReset`，重启数据库后完整重跑 14/14。
- 无功能断言失败。
