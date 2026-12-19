import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCityContext, getPageConfig } from "@/services/page-data";
import { haversineM } from "@/services/scoring";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { DistanceChart } from "@/features/competitor-analysis/distance-chart";
import { DistanceMatrix } from "@/features/competitor-analysis/distance-matrix";
import { SpatialWorkbench } from "@/features/spatial/spatial-workbench";
import { CityDataNotice } from "@/components/city-data-notice";

export const dynamic = "force-dynamic";

export default async function CompetitorAnalysisPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const [competitors, candidates, ctx, cfg, facilitySample, facilityTotal] = await Promise.all([
    prisma.poi.findMany({ where: { cityKey, category: "charging_station" }, orderBy: { name: "asc" } }),
    prisma.candidate.findMany({ where: { cityKey }, orderBy: { createdAt: "asc" } }),
    getCityContext(cityKey),
    getPageConfig(),
    prisma.poi.findMany({ where: { cityKey, category: "charging_station" }, select: { id: true, name: true, lng: true, lat: true }, orderBy: { name: "asc" }, take: 600 }),
    prisma.poi.count({ where: { cityKey, category: "charging_station" } }),
  ]);

  // 矩阵只展示一个可读样本：城市充电站可能上万条，全量渲染会产生数万单元格，
  // 浏览器 DOM/AX 树过大导致页面卡顿（验收实测）。完整数据在空间分析工作台里按格网聚合。
  const MATRIX_LIMIT = 40;
  const matrixCompetitors = competitors.slice(0, MATRIX_LIMIT);

  const matrixRows = matrixCompetitors.map((p) => ({
    id: p.id,
    name: p.name,
    distances: candidates.map((c) => Math.round(haversineM(c.lng, c.lat, p.lng, p.lat))),
  }));

  // 最近竞品统计用**全量**站点（不是矩阵样本）
  const nearestRows = candidates.map((c) => {
    let nearest = Infinity;
    let within500 = 0;
    for (const p of competitors) {
      const d = haversineM(c.lng, c.lat, p.lng, p.lat);
      if (d < nearest) nearest = d;
      if (d <= 500) within500 += 1;
    }
    return { name: c.name, nearest: Number.isFinite(nearest) ? Math.round(nearest) : 0, within500 };
  });

  const center: [number, number] = ctx.city.center ?? [113.9535, 22.5355];

  return (
    <div className="space-y-4 p-5">
      <CityDataNotice cityKey={cityKey} />
      <DistanceMatrix
        competitorTotal={competitors.length}
        candidates={candidates.map((c) => ({ id: c.id, name: c.name }))}
        rows={matrixRows}
      />

      <Card>
        <CardHeader>
          <CardTitle>最近竞品距离对比</CardTitle>
          <CardDescription>各候选到最近竞品样本的直线距离</CardDescription>
        </CardHeader>
        <CardContent>
          <DistanceChart rows={nearestRows} />
        </CardContent>
      </Card>

      <SpatialWorkbench
        cityKey={cityKey}
        cityName={ctx.city.name}
        center={center}
        jsapiKey={cfg.jsapiKey}
        securityCode={cfg.securityCode}
        facilitySample={facilitySample}
        facilityTotal={facilityTotal}
      />
    </div>
  );
}
