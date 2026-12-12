import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { SupplyChart } from "@/features/dashboard/supply-chart";
import { CATEGORY_LABELS, PoiCategoryChart } from "@/features/business-analysis/category-chart";
import { CityDataNotice } from "@/components/city-data-notice";

export const dynamic = "force-dynamic";

export default async function BusinessAnalysisPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const [pois, snapshots] = await Promise.all([
    prisma.poi.findMany({ where: { cityKey }, orderBy: { category: "asc" } }),
    prisma.supplySnapshot.findMany({ where: { cityKey }, orderBy: { collectedAt: "desc" } }),
  ]);
  const byCategory = new Map<string, number>();
  for (const p of pois) byCategory.set(p.category, (byCategory.get(p.category) ?? 0) + 1);

  return (
    <div className="space-y-4 p-5">
      <CityDataNotice cityKey={cityKey} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>库内需求锚点结构</CardTitle>
            <CardDescription>阶段0真实样本（深圳·科技园片区），按业务类别聚合</CardDescription>
          </CardHeader>
          <CardContent>
            <PoiCategoryChart counts={Object.fromEntries(byCategory)} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>1km 围栏供给快照</CardTitle>
            <CardDescription>
              {snapshots[0] ? `${snapshots[0].areaName} · ${snapshots[0].collectedAt.toISOString().slice(0, 10)}` : "暂无快照"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {snapshots[0] ? (
              <>
                <SupplyChart counts={snapshots[0].categoryCounts as Record<string, number>} />
                {snapshots[0].note && <p className="mt-2 text-xs text-ink-muted">{snapshots[0].note}</p>}
              </>
            ) : (
              <div className="py-8 text-center text-sm text-ink-muted">运行 npm run db:seed 导入阶段0快照</div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>POI 明细（{pois.length} 条）</CardTitle>
          <CardDescription>
            全部来自阶段0真实调用结果；坐标 GCJ02。扩大样本请在设置页配置 Web 服务 Key 后使用取数接口。
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>类别</th>
                <th>行政区</th>
                <th>来源</th>
              </tr>
            </thead>
            <tbody>
              {pois.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>
                    <Badge tone={p.category === "charging_station" ? "red" : p.category === "metro_station" ? "blue" : "teal"}>
                      {CATEGORY_LABELS[p.category] ?? p.category}
                    </Badge>
                  </td>
                  <td>{p.adcode ?? "—"}</td>
                  <td className="text-xs text-ink-muted">{p.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}