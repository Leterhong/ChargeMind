# ChargeMind V2.8 Roadmap / 状态

| 阶段 | 内容 | 代码 | 真实验证 | 状态 |
|---|---|---|---|---|
| 4A | 独立 Worker、租约、SKIP LOCKED、检查点、配额、暂停/恢复、日志 | 已完成 | 部分（上游配额阻塞，无法跑真实采集） | 有条件通过 |
| 4B | 全国城市、区县/网格、分类、质量档案、全国 UI | 基础完成（全国城市清单、质量字段、城市详情） | 未完成真实多城市采集（10045） | 阻塞 |
| 4C | 快照、增量、疑似失效、自动补采、调度 | 基础完成（快照/PoiChange/调度表/Worker 计划） | 未完成（依赖 4B 真实数据） | 阻塞 |

## 恢复入口

1. 读 `docs/v28-progress.md`；
2. 检查 `git status` / `git log`；
3. `npx prisma migrate status`；
4. 检查 `docker compose ps` 的 web/worker；
5. 查询 `CollectionTask` 的 waiting_quota/failed；
6. 配额恢复后由 Worker 自动领取，或管理员重试。

## 未完成

- 4B 真实多城市采集（配额 10045）
- 4B 全国地图按城市采集状态着色（当前行政区地图未绑定采集状态）
- 4B 区县覆盖率/坐标异常/重复率完整质量指标
- 4C 自动补采规则 UI、数据变更前后完整内容对比、调度管理 UI
- 分区/分页极限压力测试
