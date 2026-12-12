import { requireAdminPage } from "@/lib/page-guard";
import { getPageConfig } from "@/services/page-data";
import { RegionExplorer } from "@/features/regions/region-explorer";

export const dynamic = "force-dynamic";

export const metadata = { title: "全国城市地图 · ChargeMind" };

export default async function CitiesPage() {
  await requireAdminPage();
  const cfg = await getPageConfig();

  return (
    <div className="space-y-4 p-5">
      <div>
        <h1 className="text-lg font-semibold text-ink">全国城市地图</h1>
        <p className="text-xs text-ink-muted">全国 → 省 → 市 → 区县 逐级下钻；省/市/区边界为高德真实数据（GCJ02），按需加载并缓存</p>
      </div>
      <RegionExplorer jsapiKey={cfg.jsapiKey} securityCode={cfg.securityCode} />
    </div>
  );
}
