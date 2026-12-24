import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { SupplyChart } from "@/features/dashboard/supply-chart";
import { PoiCategoryChart } from "@/features/business-analysis/category-chart";
import { PoiDetailsTable } from "@/features/business-analysis/poi-details-table";
import { getPoiFacets, listPoiPage } from "@/features/business-analysis/poi-query";
import { CityDataNotice } from "@/components/city-data-notice";

export const dynamic = "force-dynamic";

export default async function BusinessAnalysisPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  // 只取图表需要的分组计数与当前页 20 行；避免把 2.8 万条 POI（含 rawPayload）跨 RSC 序列化。
  const [facets, snapshots, initialPois] = await Promise.all([
    getPoiFacets(cityKey),
    prisma.supplySnapshot.findMany({ where: { cityKey }, orderBy: { collectedAt: "desc" } }),
    listPoiPage({ cityKey, page: 1 }),
  ]);
  const hasPois = initialPois.totalAll > 0;
  const latestSnapshot = snapshots[0];

  return (
    <div className="space-y-4 p-5">
      <CityDataNotice cityKey={cityKey} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle>库内需求锚点结构</CardTitle>
            <CardDescription>
              {hasPois ? "当前城市库内 POI，按业务类别聚合" : "当前城市暂无 POI 数据"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex min-h-0 flex-1 flex-col">
            <PoiCategoryChart counts={facets.categoryCounts} className="min-h-64 w-full flex-1" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>供给盘点快照</CardTitle>
            <CardDescription>
              {latestSnapshot ? `${latestSnapshot.areaName} · ${latestSnapshot.collectedAt.toISOString().slice(0, 10)}` : "暂无供给盘点数据"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {latestSnapshot ? (
              <>
                <SupplyChart counts={latestSnapshot.categoryCounts as Record<string, number>} />
                {latestSnapshot.note && <p className="mt-2 text-xs text-ink-muted">{latestSnapshot.note}</p>}
              </>
            ) : (
              <div className="flex min-h-[236px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-surface-border bg-surface-muted/30 px-4 text-center">
                <p className="text-sm font-medium text-ink">暂无供给盘点快照</p>
                <p className="max-w-md text-xs leading-relaxed text-ink-muted">
                  该城市尚未完成充电站供给采集；前往「全国城市」发起采集任务，完成后这里会显示分类盘点。
                </p>
                <Link
                  href="/cities"
                  className="mt-1 inline-flex h-8 items-center rounded-lg border border-surface-border bg-white px-3 text-[12px] font-medium text-primary-deep transition hover:border-primary/40"
                >
                  前往全国城市采集
                </Link>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <PoiDetailsTable
        initial={initialPois}
        categories={Object.keys(facets.categoryCounts).sort()}
        sources={facets.sources}
      />
    </div>
  );
}
