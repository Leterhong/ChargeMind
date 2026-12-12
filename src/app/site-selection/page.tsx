import { getPageConfig, getPois, getCandidates } from "@/services/page-data";
import { SelectionWorkbench } from "@/features/site-selection/workbench";

export const dynamic = "force-dynamic";

export default async function SiteSelectionPage() {
  const [config, pois, candidates] = await Promise.all([getPageConfig(), getPois(), getCandidates()]);
  return (
    <SelectionWorkbench
      initialPois={pois}
      initialCandidates={candidates}
      jsapiKey={config.jsapiKey}
      securityCode={config.securityCode}
      webserviceConfigured={config.webserviceConfigured}
    />
  );
}