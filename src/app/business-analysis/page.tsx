import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { SupplyChart } from "@/features/dashboard/supply-chart";
import { PoiCategoryChart } from "@/features/business-analysis/category-chart";
import { PoiDetailsTable } from "@/features/business-analysis/poi-details-table";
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
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle>库内需求锚点结构</CardTitle>
            <CardDescription>阶段0真实样本（深圳·科技园片区），按业务类别聚合</CardDescription>
          </CardHeader>
          <CardContent className="flex min-h-0 flex-1 flex-col">
            <PoiCategoryChart counts={Object.fromEntries(byCategory)} className="min-h-64 w-full flex-1" />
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

      <PoiDetailsTable
        pois={pois.map((p) => ({ id: p.id, name: p.name, category: p.category, adcode: p.adcode, address: p.address, source: p.source }))}
      />
    </div>
  );
}
