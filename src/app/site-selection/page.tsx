import { requireAdminPage } from "@/lib/page-guard";
import { getPageConfig, getSiteSelectionPois, getCandidates, getCityContext } from "@/services/page-data";
import { getCurrentCityKey } from "@/lib/city-context";
import { SelectionWorkbench } from "@/features/site-selection/workbench";

export const dynamic = "force-dynamic";

export default async function SiteSelectionPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const [config, poiData, candidates, ctx] = await Promise.all([
    getPageConfig(),
    getSiteSelectionPois(cityKey),
    getCandidates(cityKey),
    getCityContext(cityKey),
  ]);
  return (
    <SelectionWorkbench
      initialPois={poiData.sample}
      initialPoiCounts={poiData.counts}
      initialCandidates={candidates}
      jsapiKey={config.jsapiKey}
      securityCode={config.securityCode}
      webserviceConfigured={config.webserviceConfigured}
      cityKey={cityKey}
      cityName={ctx.city.name}
      cityCenter={ctx.city.center}
      cityZoom={ctx.city.zoom}
      cityStatus={ctx.status}
    />
  );
}
