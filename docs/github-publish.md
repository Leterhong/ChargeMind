# GitHub 仓库展示配置

## 仓库基本信息

- **仓库名**：`ChargeMind`
- **展示名**：电策（ChargeMind）
- **Description**：城市充电基础设施智能选址与投资决策平台｜全国城市数据、空间分析、AI 策略调查、后台采集 Worker
- **Website**：`https://chargemind.lethehong.top`
- **License**：MIT（见根目录 `LICENSE`）
- **默认分支**：`main`

## 建议设置的 Topics

```text
nextjs
typescript
postgresql
prisma
gis
amap
charging-stations
site-selection
spatial-analysis
ai-agent
```

## Social Preview

GitHub 仓库 Settings → Social preview 上传：

```text
docs/assets/brand/social-preview.png
```

尺寸 1280×640，包含原创吉祥物“策策”和中文品牌“电策”。

## 仓库首页展示

`README.md` 已包含：

- 中文品牌、原创吉祥物与项目定位；
- 产品能力截图 `docs/assets/readme/dashboard.png`；
- 技术栈徽章、核心能力概览与文档导航；
- 数据来源与高德 API 合规声明；
- MIT LICENSE、贡献指南与安全策略；
- 文档索引指向架构、部署、环境变量、配置、数据口径与阶段记录。

## GitHub Pages 说明

本项目为 Next.js 全栈应用（API Routes + PostgreSQL + 后台 Worker），不能直接作为静态站点部署到 GitHub Pages。

- GitHub 仓库链接用于开源展示、代码阅读与赛事提交；
- 在线演示需部署到云服务器（见 `docs/deploy-docker.md`）或 Serverless + 托管 PostgreSQL；
- GitHub 仓库本身不包含生产数据库、API Key 或高德 POI 全量导出。

## 发布前检查

```bash
git status
git ls-files | Select-String -Pattern '^\.env$'   # 应为空
# 确认无真实 API Key / 管理员密码 / 数据库转储入库
npm run typecheck
npm run build
```

## 安全策略

- 仓库根目录 `SECURITY.md` 说明漏洞报告与安全边界；
- 不提交 `.env`、API Key、生产数据库和未脱敏用户数据；
- 采集必须遵守高德开放平台的授权、配额和速率限制。
