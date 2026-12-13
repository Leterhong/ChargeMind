# V2.8 4B/4C 设计/验收（阻塞）

## 4B 基础
- 全国城市清单已由行政区城市（约369）左连接 CityDataset，非仅5城；城市页有状态/类别完整度/最近采集；新增 qualityLevel 过滤（来自 CityDataSnapshot）。
- 采集仍按城市→区县→2500m 网格→类别；现有 `aroundByCategory` 分页上限4页/100条，密集区仍可能漏采（未完成拆分增强）。
- 分类为现有10类官方编码；未新增未经验证代码。
- 数据质量基础：快照 quality 来自 assessDataQuality；类别完整度≠空间覆盖率。
- **未完成真实多城市采集**：高德 Key `10045 USER_ABROAD_DAILY_QUERY_OVER_LIMIT`，4B 真实验收阻塞。

## 4C 基础
- CityDataSnapshot/ PoiChange / CollectionSchedule 表；Worker 到期创建 queued 任务，仍受配额。
- 快照版本/指纹/质量保存；PoiChange 新增/更新/重新激活；疑似失效标记/自动补采规则/调度 UI 未完成。
- 历史 Investigation/报告未修改；快照/变更可追溯，但真实增量验证阻塞。

## 结论
4B/4C **不通过（阻塞）**：代码基础完成，真实数据采集、全国质量验证、增量/自动补采未执行，不能宣称通过。
