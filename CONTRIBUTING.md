# 贡献指南

## 开发流程

1. Fork 并创建功能分支；
2. 修改前先阅读相关设计/验收文档；
3. 保持 TypeScript 严格检查、生产构建和测试可复现；
4. 涉及数据库结构变化时新增 Migration，不修改已应用的历史迁移；
5. 不提交 `.env`、API Key、生产数据库转储或未脱敏数据；
6. 涉及数据口径、算法或采集策略变更时同步更新文档和测试。

## 数据与第三方服务

- 高德 POI/地图数据必须遵守高德开放平台授权和配额；
- 不允许通过更换 IP、伪造身份或无限重试绕过配额；
- 测试真实采集前确认当前账号配额，失败必须如实记录，不得伪造数据。

## 本地检查

```bash
npm run typecheck
npm run build
npm run test:unit
npm run test:spatial
npm run verify:agent
```
