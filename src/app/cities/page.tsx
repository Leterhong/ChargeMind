import { requireAdminPage } from "@/lib/page-guard";
import { getPageConfig } from "@/services/page-data";
import { listAllCityDatasets } from "@/services/city-dataset";
import { CityDatacenter } from "@/features/cities/city-datacenter";
import { RegionExplorer } from "@/features/regions/region-explorer";

export const dynamic = "force-dynamic";

export const metadata = { title: "全国城市 · ChargeMind" };

export default async function CitiesPage() {
  await requireAdminPage();
  const [cfg, datasets] = await Promise.all([getPageConfig(), listAllCityDatasets()]);

  const totals = datasets.reduce(
    (acc, r) => {
      acc.byStatus[r.status] = (acc.byStatus[r.status] ?? 0) + 1;
      acc.totalPoi += r.recordCount;
      return acc;
    },
    { totalPoi: 0, byStatus: {} as Record<string, number> },
  );

  return (
    <div className="space-y-4 p-5">
      <div>
        <h1 className="text-lg font-semibold text-ink">全国城市数据中心</h1>
        <p className="text-xs text-ink-muted">行政区划覆盖、城市数据集现状与采集任务；所有数字来自真实数据库</p>
      </div>

      <CityDatacenter
        datasets={datasets.map((d) => ({
          cityAdcode: d.cityAdcode,
          cityName: d.cityName,
          provinceName: d.provinceName,
          status: d.status,
          recordCount: d.recordCount,
          completeness: d.completeness,
          lastCollectedAt: d.lastCollectedAt,
          qualityLevel: d.qualityLevel,
          qualityUpdatedAt: d.qualityUpdatedAt,
        }))}
        totals={{ totalCities: datasets.length, totalPoi: totals.totalPoi, byStatus: totals.byStatus }}
      />

      <div>
        <h2 className="mb-2 text-sm font-semibold text-ink">行政区划地图（全国 → 省 → 市 → 区县）</h2>
        <RegionExplorer jsapiKey={cfg.jsapiKey} securityCode={cfg.securityCode} />
      </div>
    </div>
  );
}
