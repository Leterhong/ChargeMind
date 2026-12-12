# V2.2 修改文件清单

本轮相对 V2.1（commit f8542d4）的变更。

## 新增文件
```
.github/workflows/ci.yml
docs/v22-audit.md
docs/v22-changeset.md
docs/v22-city-isolation.md
docs/v22-map-and-poi-status.md
docs/v22-scoring-and-completeness.md
docs/v22-security-fixes.md
docs/v22-test-report.md
package-lock.json
prisma/migrations/0003_v22_city_scope/migration.sql
src/app/api/city/switch/route.ts
src/components/layout/city-switcher.tsx
src/lib/city-context.ts
src/lib/city.ts
src/lib/cookie-options.ts
src/lib/page-guard.ts
src/services/city-status.ts
```

## 修改文件
```
.env.example
.gitignore
Dockerfile
README.md
docker-compose.yml
prisma/schema.prisma
prisma/seed.ts
scripts/e2e-tests.mjs
scripts/unit-tests.ts
src/app/ai-agent/page.tsx
src/app/api/agent/run/route.ts
src/app/api/auth/login/route.ts
src/app/api/candidates/batch/route.ts
src/app/api/candidates/route.ts
src/app/api/dashboard/route.ts
src/app/api/decision/compare/route.ts
src/app/api/decision/scenario/route.ts
src/app/api/decision/score/route.ts
src/app/api/health/route.ts
src/app/api/pois/route.ts
src/app/api/reports/route.ts
src/app/api/scores/route.ts
src/app/api/simulation/route.ts
src/app/api/spatial/coverage/route.ts
src/app/api/spatial/search/route.ts
src/app/api/supply/route.ts
src/app/business-analysis/page.tsx
src/app/competitor-analysis/page.tsx
src/app/dashboard/page.tsx
src/app/decision-reports/page.tsx
src/app/scenario-simulation/page.tsx
src/app/settings/page.tsx
src/app/site-selection/page.tsx
src/components/map/amap-view.tsx
src/features/site-selection/workbench.tsx
src/lib/amap-loader.ts
src/lib/auth-token.ts
src/lib/auth.ts
src/lib/env.ts
src/middleware.ts
src/services/agent-orchestrator.ts
src/services/agent-tools.ts
src/services/amap-poi.ts
src/services/decision-engine.ts
src/services/page-data.ts
src/services/report.ts
src/services/scenario.ts
src/services/spatial-analysis.ts
src/types/index.ts
```
