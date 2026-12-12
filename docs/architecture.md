# ChargeMind 架构说明（阶段1）

## 分层

```
页面（App Router, RSC 优先）
  └─ features/* 客户端功能组件（交互状态）
       └─ stores/*（Zustand 单一状态源） + hooks/useApi
            └─ lib/api-client（统一请求层，ApiOk/ApiErr 契约）
服务端 API Routes（src/app/api/*）
  └─ lib/errors（AppError + handleApiError 统一出口）
  └─ services/*（amap-webservice / model-client / scoring / page-data）
       └─ lib/prisma（PostgreSQL） / lib/crypto（AES-256-GCM） / lib/env（zod 校验） / lib/logger
```

## 关键决策

1. **RSC + 客户端岛**：列表/报告等读多页面用服务端组件直查 Prisma；地图、模拟、设置等交互页面为客户端组件，初始数据由服务端页面注入，后续操作走 API。
2. **统一错误契约**：`{ok:true,data}` / `{ok:false,error:{code,message,detail}}`；`NOT_CONFIGURED(409)` 表示功能待配置，前端据此渲染配置指引而非报错弹窗。
3. **模型调用三原则**：无默认供应商；未配置不发起调用；密钥加密存储且任何响应不回传（仅尾4位提示）。
4. **评分可复核**：每次评分把口径（caliber）、权重、指标快照随 Score 落库；模拟把参数与结果落 Simulation。
5. **地图降级**：JSAPI 未配置/加载失败时地图区显示指引与重试，其余功能不受影响；不伪造地图。
6. **数据合规**：开放平台通路（服务端 Web 服务 + 前端 JSAPI）为唯一业务取数通路；千舆平台数据不外带。

## 安全基础（阶段1范围）

- 环境变量 zod 校验、日志脱敏、密钥加密、服务端 Key 隔离；
- API 输入全部 zod 校验（URL/坐标/枚举白名单）；
- 待办：会话鉴权、RBAC、CSRF、速率限制（多用户部署前必须补齐，当前按单用户内网使用设计）。

## 后续阶段挂点

- 硬约束过滤（电力/土地/租期）→ Candidate 扩展字段 + 过滤服务；
- 全量竞品盘点 → Web 服务周边检索分页入库；
- 正式评分模型 → 替换 scoring.ts 的 demo_v0，权重经业务验证后配置化；
- Agent 多步编排 → agent/run 扩展任务图与证据引用。