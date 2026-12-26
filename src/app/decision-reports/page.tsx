import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { ReportsPanel } from "@/features/decision-reports/panel";
import { CityDataNotice } from "@/components/city-data-notice";
import { cleanReportContent } from "@/lib/version";
import { currentOwnerKey } from "@/lib/visitor";
import { ownerScope } from "@/lib/access-control";
import { dedupeCandidatesForDisplay } from "@/services/candidate-display";

export const dynamic = "force-dynamic";

export default async function DecisionReportsPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  const session = await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const ownerKey = await currentOwnerKey();
  const [reports, candidateRows] = await Promise.all([
    prisma.report.findMany({
      where: { cityKey, ...ownerScope(session, ownerKey) },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, title: true, candidateId: true, status: true, createdAt: true },
    }),
    prisma.candidate.findMany({ where: { cityKey }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, lng: true, lat: true, createdAt: true } }),
  ]);
  // Only the active (first) report carries its full body in the initial payload;
  // the other 49 load on click from /api/reports/[id] instead of shipping ~1MB RSC.
  const firstContent = reports[0]
    ? await prisma.report.findUnique({ where: { id: reports[0].id }, select: { content: true } })
    : null;
  const candidates = dedupeCandidatesForDisplay(candidateRows).items.map((c) => ({ id: c.id, name: c.displayName }));
  return (
    <div className="space-y-4 p-5">
      <CityDataNotice cityKey={cityKey} />
      <ReportsPanel
        candidates={candidates}
        initialReports={reports.map((r, index) => ({
          id: r.id,
          title: r.title,
          candidateId: r.candidateId,
          content: index === 0 && firstContent ? cleanReportContent(firstContent.content as Record<string, unknown>) : null,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
