# 数据来源、合规与模型说明

## 1. 数据来源

| 数据 | 来源 | 说明 |
|---|---|---|
| 全国行政区划/城市中心 | 高德行政区划接口 | 首次部署时通过 `AMAP_WEBSERVICE_KEY` 导入；只保存行政区划元数据 |
| POI / 充电设施 / 住宅 / 商业等 | 高德 Web 服务 API | 通过受控后台采集任务获取；不包含在源码仓库中 |
| 城市边界 | 高德行政区划边界 | 用于地图展示与空间范围采集 |
| 用户投资需求 | 管理员在系统内输入 | 保存在 Investigation / Revision / AgentTask |
| 模型推理结果 | 用户自行配置的模型供应商 | 通过服务端代理调用；模型密钥 AES-256-GCM 加密 |
| 演示种子数据 | `prisma/seed.ts` | 阶段 0 真实调用样本，规模有限，不代表完整城市数据 |

## 2. 不包含在仓库中的数据

- 生产 PostgreSQL 数据库转储；
- 高德 API Key、JSAPI 安全密钥、模型 API Key；
- 从高德获取的全量 POI 明细数据；
- 用户会话、管理员口令及生产审计日志。

开源仓库中的 `docs/assets` 截图包含部分 POI 名称，仅用于展示产品界面形态；如用于对外再分发，请自行确认高德数据授权范围。

## 3. 采集与配额

- 采集由独立 Worker 执行，任务、检查点、租约、配额均持久化在 PostgreSQL；
- 统一数据源配额：`DataSourceQuota` 记录分钟/日使用量，默认保护阈值可通过环境变量 `AMAP_COLLECTION_MINUTE_LIMIT` / `AMAP_COLLECTION_DAY_LIMIT` 调整；
- 高德返回 10045 等配额错误时，任务进入 `waiting_quota` 并停止请求，不伪造数据；
- 禁止通过更换 IP、伪造请求身份、多账号等方式绕过供应商限制；
- 大规模全国采集必须由管理员显式创建任务，不由部署自动触发。

## 4. 数据模型（核心）

- `Poi`：以高德 poiId 为业务主键；保存 name/category/lng/lat/adcode/cityKey/source/rawPayload/fingerprint/status/datasetVersion；
- `CityDataset`：每城市独立统计，类别完整度口径与空间覆盖率分离；
- `CityDataSnapshot`：城市数据版本快照、类别分布、质量档案、数据指纹；
- `PoiChange`：insert / update / reactivated 等变更审计（不物理删除历史记录）；
- `CandidateIdentity` / `CandidateMatch` / `CandidateChange`：候选跨版本身份、匹配与变化；
- `Investigation` / `Revision` / `AgentTask` / `Report`：调查版本与报告历史，不覆盖旧版本。

## 5. 坐标与口径

- 地图与高德数据使用 GCJ-02；
- 入库保留原始坐标与来源，空间计算使用统一坐标规范；
- **类别完整度不等于空间覆盖率**；
- **POI 数量不代表人口、车流、充电订单或设备功率**；
- **机会评分是空间代理指标，不构成投资收益预测**。

## 6. 数据留存与删除

- 历史 Investigation / Report、旧候选和旧 POI 行默认保留；
- 疑似失效通过状态标记而不是物理删除；
- 删除生产数据必须由管理员在明确授权下执行，并备份；
- 本仓库不包含可直接销毁生产数据的脚本。

## 7. 第三方依赖

- 高德开放平台：地图 JSAPI、Web 服务 API、行政区划与 POI 数据；
- 用户自配模型服务（如 DeepSeek）：模型推理；
- 以上服务均有独立服务条款与配额，使用时需遵守各自协议。

## 8. 公共部署的模型费用保护（BYOK）

- 模型配置绑定浏览器匿名访问者 ID（`cm_visitor` Cookie，已做 HMAC 签名防止伪造），其他访问者无法列出、测试或使用；
- 历史全局 ModelConfig 在迁移中保留密文但被禁用，不再作为公共共享 Key；
- 未配置自己的模型时，AI 入口只展示规则解析或明确提示配置，不发起模型调用；
- 更换浏览器/清除 Cookie 后需要在设置页重新配置；
- 调查、任务、会话、报告、模拟记录与空间分析任务按访问者归属隔离：访客只能查看/操作自己创建的数据，管理员可查看全部；访客之间不共享个人工作区。
- 城市共享数据（POI、候选点、可行性台账、评分基准）由管理员维护；访客只读，不能修改共享城市数据。
- 访客通过 `/login` 的 `VISITOR_ACCESS_CODE` 进入；管理员通过 `/admin/login` 使用 `ADMIN_PASSWORD`；普通访客不能访问后台采集和系统设置。
