import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { haversineM } from "@/services/scoring";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { DistanceChart } from "@/features/competitor-analysis/distance-chart";
import { BlindspotPanel } from "@/features/coverage/blindspot-panel";
import { CityDataNotice } from "@/components/city-data-notice";

export const dynamic = "force-dynamic";

export default async function CompetitorAnalysisPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const [competitors, candidates] = await Promise.all([
    prisma.poi.findMany({ where: { cityKey, category: "charging_station" }, orderBy: { name: "asc" } }),
    prisma.candidate.findMany({ where: { cityKey }, orderBy: { createdAt: "asc" } }),
  ]);

  const matrix = candidates.map((c) => ({
    candidate: c,
    dists: competitors.map((p) => ({
      poi: p,
      distanceM: Math.round(haversineM(c.lng, c.lat, p.lng, p.lat)),
    })),
  }));

  const focus = candidates[0] ?? { lng: 113.9535, lat: 22.5355 };

  return (
    <div className="space-y-4 p-5">
      <CityDataNotice cityKey={cityKey} />
      <Card>
        <CardHeader>
          <CardTitle>候选 × 竞品距离矩阵（球面直线距离）</CardTitle>
          <CardDescription>
            竞品为阶段0核对过的 {competitors.length} 站样本，非 1km 围栏全量；驾车绕行距离需配置 Web 服务 Key 后调用路径接口。
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th className="min-w-[200px]">竞品站</th>
                {candidates.map((c) => (
                  <th key={c.id}>{c.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {competitors.map((p, pi) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  {matrix.map((row) => {
                    const d = row.dists[pi]?.distanceM ?? 0;
                    return (
                      <td key={row.candidate.id}>
                        <Badge tone={d <= 500 ? "red" : d <= 1000 ? "amber" : "teal"}>{d} m</Badge>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-ink-muted">红 ≤500m（直接竞争）· 黄 ≤1km · 绿 &gt;1km。距离阈值仅为演示口径。</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>最近竞品距离对比</CardTitle>
          <CardDescription>各候选到最近竞品样本的直线距离</CardDescription>
        </CardHeader>
        <CardContent>
          <DistanceChart
            rows={matrix.map((row) => ({
              name: row.candidate.name,
              nearest: row.dists.length ? Math.min(...row.dists.map((d) => d.distanceM)) : 0,
              within500: row.dists.filter((d) => d.distanceM <= 500).length,
            }))}
          />
        </CardContent>
      </Card>

      <BlindspotPanel defaultLng={focus.lng} defaultLat={focus.lat} />
    </div>
  );
}