import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { ReportsPanel } from "@/features/decision-reports/panel";
import { CityDataNotice } from "@/components/city-data-notice";
import { cleanReportContent } from "@/lib/version";
import { currentVisitorId } from "@/lib/visitor";
import { ownerScope } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export default async function DecisionReportsPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  const session = await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const visitorId = await currentVisitorId();
  const [reports, candidates] = await Promise.all([
    prisma.report.findMany({ where: { cityKey, ...ownerScope(session, visitorId) }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.candidate.findMany({ where: { cityKey }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
  ]);
  return (
    <div className="space-y-4 p-5">
      <CityDataNotice cityKey={cityKey} />
      <ReportsPanel
        candidates={candidates}
        initialReports={reports.map((r) => ({
          id: r.id,
          title: r.title,
          candidateId: r.candidateId,
          content: cleanReportContent(r.content as Record<string, unknown>),
          status: r.status,
          createdAt: r.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
